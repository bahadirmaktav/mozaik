//! Remote targets (decision 058): IDE projects on a Linux container, later an SSH host,
//! through the `mozaik-remote` agent. A remote file's path in the renderer is
//! `mozaik-remote://<target>/<absolute POSIX path>`; the file commands send such paths to the
//! target's agent and decode text here, with the same rules as local files.
//!
//! Nothing connects on its own: a target exists only after the user's attach, and its
//! connection ends with its agent, a disconnect or the application.
pub mod askpass;
pub mod cmake;
pub mod connect;
pub mod ctest;
pub mod debug;
mod devcontainer;
mod docker;
pub mod files;
mod framed;
pub mod git;
pub mod lsp;
pub mod search;
mod ssh;
mod tar;
pub mod terminal;
pub mod up;
pub mod watching;

use mozaik_remote::client::Connection;
use serde::Serialize;
use std::{
    collections::HashMap,
    io::Read,
    path::PathBuf,
    process::Child,
    sync::{Arc, LazyLock, Mutex},
};

pub const SCHEME: &str = "mozaik-remote://";

/// A remote path taken apart: the target's id and the absolute path on it.
#[derive(Debug, PartialEq)]
pub struct Location<'a> {
    pub target: &'a str,
    pub path: &'a str,
}

fn valid_target(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// `None` for a local path; an error for a remote path that is not well formed.
pub fn location(path: &str) -> Option<Result<Location<'_>, String>> {
    let rest = path.strip_prefix(SCHEME)?;
    let (target, path) = match rest.find('/') {
        Some(slash) => (&rest[..slash], &rest[slash..]),
        None => (rest, "/"),
    };
    Some(if !valid_target(target) || path.contains('\0') {
        Err(format!("Not a valid remote location: {path}"))
    } else {
        Ok(Location { target, path })
    })
}

pub fn address(target: &str, path: &str) -> String {
    format!("{SCHEME}{target}{path}")
}

/// The last part of a POSIX path, as a file's or folder's name.
pub fn name(path: &str) -> String {
    path.trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|n| !n.is_empty())
        .unwrap_or("/")
        .to_owned()
}

pub struct Target {
    pub label: String,
    pub connection: Connection,
    child: Mutex<Child>,
}

impl Drop for Target {
    fn drop(&mut self) {
        // The agent ends when its stdin closes; this only reaps the transport process.
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub(super) static TARGETS: LazyLock<Mutex<HashMap<String, Arc<Target>>>> =
    LazyLock::new(Default::default);

pub const DISCONNECTED: &str = "The remote target is not connected; reconnect it to continue";

/// The connected target of `id`; a closed connection is dropped and reported.
pub fn target(id: &str) -> Result<Arc<Target>, String> {
    let mut targets = TARGETS.lock().map_err(|e| e.to_string())?;
    match targets.get(id) {
        Some(target) if !target.connection.is_closed() => Ok(target.clone()),
        Some(_) => {
            targets.remove(id);
            Err(DISCONNECTED.into())
        }
        None => Err(DISCONNECTED.into()),
    }
}

/// The agent binary for `arch` shipped with Mozaik (`tauri.remote.conf.json` puts it in the
/// resources); in a development build first the one `node scripts/remote-agent.mjs` left in the
/// target folder, so a stale copy in the debug resources never hides a fresh build.
pub(super) fn agent_binary(app: &tauri::AppHandle, arch: &str) -> Result<PathBuf, String> {
    use tauri::Manager;
    let relative = PathBuf::from("remote-agent")
        .join(arch)
        .join("mozaik-remote");
    #[cfg(debug_assertions)]
    {
        let built = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(&relative);
        if built.is_file() {
            return Ok(built);
        }
    }
    if let Ok(resources) = app.path().resource_dir() {
        let shipped = resources.join(&relative);
        if shipped.is_file() {
            return Ok(shipped);
        }
    }
    Err(format!(
        "This Mozaik build has no remote agent for {arch} Linux targets"
    ))
}

/// The ends of a started agent, until the handshake decides what it is.
pub(super) struct Started {
    pub(super) child: Child,
    pub(super) connection: Connection,
}

pub(super) fn start(mut child: Child) -> Result<Started, String> {
    let stdout = child.stdout.take().ok_or("The agent has no output")?;
    let stdin = child.stdin.take().ok_or("The agent has no input")?;
    Ok(Started {
        child,
        connection: Connection::new(stdout, stdin),
    })
}

/// Why a started agent did not answer: the transport's own message, when it gave one.
pub(super) fn failure(mut child: Child) -> String {
    let _ = child.kill();
    let _ = child.wait();
    let mut text = String::new();
    if let Some(stderr) = child.stderr.take() {
        let _ = stderr.take(4096).read_to_string(&mut text);
    }
    match text.trim() {
        "" => "The remote agent did not start".into(),
        text => format!("The remote agent did not start: {text}"),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum Attached {
    /// The agent is not on the target yet; copying it needs the user's confirmation.
    NeedsAgent,
    Connected {
        target: String,
        label: String,
        /// Where the folder choice starts: the container's working folder or the home.
        folder: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    pub target: String,
    pub label: String,
}

/// Containers running now, for the Attach list.
#[tauri::command]
pub async fn remote_containers() -> Result<Vec<docker::Container>, String> {
    blocking(docker::containers).await
}

/// Connects to a running container's agent. Copies nothing: when the agent is missing the
/// renderer asks the user and calls `remote_install`.
#[tauri::command]
pub async fn remote_attach(app: tauri::AppHandle, container: String) -> Result<Attached, String> {
    blocking(move || {
        let info = docker::inspect(&container)?;
        let agent = std::fs::read(agent_binary(&app, &info.arch)?).map_err(|e| e.to_string())?;
        let attached = attach(info, &agent)?;
        // Its watched folders' changes reach the windows as local ones do.
        if let Attached::Connected { target, .. } = &attached {
            watching::report(&app, target)?;
        }
        Ok(attached)
    })
    .await
}

/// Starts `agent` in the container and registers the target when it answers.
fn attach(info: docker::Info, agent: &[u8]) -> Result<Attached, String> {
    let target = format!("container-{}", &info.id[..12]);
    let label = format!("Container: {}", info.name);
    // A container already connected keeps its connection: its terminals and sessions go on.
    if let Ok(live) = self::target(&target) {
        let folder = [info.working_dir.clone()]
            .into_iter()
            .find(|f| f.starts_with('/'))
            .unwrap_or_else(|| "/".into());
        drop(live);
        return Ok(Attached::Connected {
            target,
            label,
            folder,
        });
    }
    let container = info.id.clone();
    let ident = docker::ident(agent);
    let Started {
        mut child,
        connection,
    } = start(docker::start(
        &container,
        &ident,
        info.remote_user.as_deref(),
    )?)?;
    let hello = match connection.hello() {
        Ok(hello) => hello,
        Err(_) => {
            drop(connection);
            return match child.wait().ok().and_then(|s| s.code()) {
                // `docker exec` could not run the agent: it is not there yet.
                Some(126 | 127) => Ok(Attached::NeedsAgent),
                _ => Err(failure(child)),
            };
        }
    };
    let folder = [info.working_dir, hello.home.unwrap_or_default()]
        .into_iter()
        .find(|f| f.starts_with('/'))
        .unwrap_or_else(|| "/".into());
    let connected = Arc::new(Target {
        label: label.clone(),
        connection,
        child: Mutex::new(child),
    });
    TARGETS
        .lock()
        .map_err(|e| e.to_string())?
        .insert(target.clone(), connected);
    Ok(Attached::Connected {
        target,
        label,
        folder,
    })
}

/// Copies Mozaik's agent into the container, after the user confirmed it.
#[tauri::command]
pub async fn remote_install(app: tauri::AppHandle, container: String) -> Result<(), String> {
    blocking(move || {
        let info = docker::inspect(&container)?;
        let agent = std::fs::read(agent_binary(&app, &info.arch)?).map_err(|e| e.to_string())?;
        docker::install(&container, &agent)
    })
    .await
}

/// The connected targets, so a reloaded window can tell which remote projects still work.
#[tauri::command]
pub fn remote_targets() -> Result<Vec<Connected>, String> {
    let targets = TARGETS.lock().map_err(|e| e.to_string())?;
    Ok(targets
        .iter()
        .filter(|(_, t)| !t.connection.is_closed())
        .map(|(id, t)| Connected {
            target: id.clone(),
            label: t.label.clone(),
        })
        .collect())
}

/// Ends a target's connection; its agent exits when its input closes.
#[tauri::command]
pub fn remote_disconnect(target: String) -> Result<(), String> {
    TARGETS.lock().map_err(|e| e.to_string())?.remove(&target);
    Ok(())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests;
