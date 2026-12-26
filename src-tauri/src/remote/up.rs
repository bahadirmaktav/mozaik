//! Dev Containers: Open Folder in Container (decision 058). A local project's
//! `devcontainer.json` becomes a container Mozaik builds and starts with the user's Docker,
//! labelled with the folder so it is found again. The renderer confirms what the plan shows
//! (risky options, lifecycle commands) with the config's digest; a config changed since is
//! refused instead of run.
use super::{
    devcontainer::{self, Image, Plan},
    docker,
};
use crate::ide::cmake::jobs::JobEvent;
use serde::Serialize;
use std::path::PathBuf;
use tauri::ipc::Channel;

/// The command a created container keeps running, so it stays up between attaches.
const KEEP: &str =
    "echo Container started; trap 'exit 0' TERM; while sleep 1000 & wait $!; do :; done";

struct Found {
    local: String,
    config: PathBuf,
    digest: String,
    plan: Plan,
}

fn found(root: &str) -> Result<Found, String> {
    let local = crate::ide::project::root(root)?;
    let config = [".devcontainer/devcontainer.json", ".devcontainer.json"]
        .iter()
        .map(|name| local.join(name))
        .find(|path| path.is_file())
        .ok_or("This project has no .devcontainer/devcontainer.json")?;
    let bytes = files_core::bytes(&config)?;
    let text = String::from_utf8(bytes).map_err(|_| "devcontainer.json is not UTF-8")?;
    let plan = devcontainer::plan(&local, &config, &text)?;
    Ok(Found {
        local: crate::ide::git::plain(&local)
            .to_string_lossy()
            .into_owned(),
        config,
        digest: files_core::digest(text.as_bytes())[..16].to_owned(),
        plan,
    })
}

/// A command as the user reads it: a shell line as written, an array joined.
fn shown(commands: &[Vec<String>]) -> Option<String> {
    let lines: Vec<String> = commands
        .iter()
        .map(|argv| match argv.as_slice() {
            [sh, c, line] if sh == "/bin/sh" && c == "-c" => line.clone(),
            argv => argv
                .iter()
                .map(|a| {
                    if a.contains(' ') {
                        format!("\"{a}\"")
                    } else {
                        a.clone()
                    }
                })
                .collect::<Vec<_>>()
                .join(" "),
        })
        .collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Existing {
    running: bool,
    /// Made from the config as it is now.
    current: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    name: String,
    config: String,
    digest: String,
    risky: Vec<String>,
    ignored: Vec<String>,
    post_create: Option<String>,
    post_start: Option<String>,
    existing: Option<Existing>,
}

/// What Open Folder in Container would do, for the renderer to show and confirm.
#[tauri::command]
pub async fn devcontainer_plan(root: String) -> Result<Summary, String> {
    blocking(move || {
        let found = found(&root)?;
        let existing = docker::made_for(&found.local)?.map(|made| Existing {
            running: made.running,
            current: made.config == found.digest,
        });
        Ok(Summary {
            name: found.plan.name.clone(),
            config: found.config.display().to_string(),
            risky: found.plan.risky.clone(),
            ignored: found.plan.ignored.clone(),
            post_create: shown(&found.plan.post_create),
            post_start: shown(&found.plan.post_start),
            digest: found.digest,
            existing,
        })
    })
    .await
}

fn confirmed(root: &str, digest: &str) -> Result<Found, String> {
    let found = found(root)?;
    if found.digest != digest {
        return Err("devcontainer.json changed since it was shown; run the command again".into());
    }
    Ok(found)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Up {
    container: String,
    created: bool,
    started: bool,
    workspace: String,
}

/// Builds and starts the project's container, or starts the one made before; with
/// `rebuild`, the one made before is removed first (the renderer asked).
#[tauri::command]
pub async fn devcontainer_up(
    root: String,
    digest: String,
    rebuild: bool,
    events: Channel<JobEvent>,
) -> Result<Up, String> {
    blocking(move || {
        let found = confirmed(&root, &digest)?;
        let say = |text: String| {
            let _ = events.send(JobEvent::Output { text: text + "\n" });
        };
        let plan = &found.plan;
        let existing = docker::made_for(&found.local)?;
        if let Some(made) = &existing {
            if rebuild {
                say(format!("[rebuild] Removing container {}", &made.id[..12]));
                docker::remove(&made.id)?;
            } else {
                if !made.running {
                    say(format!("[start] Starting container {}", &made.id[..12]));
                    docker::start_container(&made.id)?;
                }
                return Ok(Up {
                    container: made.id.clone(),
                    created: false,
                    started: !made.running,
                    workspace: plan.workspace.clone(),
                });
            }
        }
        for name in &plan.ignored {
            say(format!(
                "[info] {name} in devcontainer.json is not used by Mozaik"
            ));
        }
        let image = match &plan.image {
            Image::Pull(name) => name.clone(),
            Image::Build {
                dockerfile,
                context,
                args,
                target,
            } => {
                let tag = format!(
                    "mozaik-dev-{}",
                    &files_core::digest(found.local.as_bytes())[..12]
                );
                let mut build = vec![
                    "build".into(),
                    "-f".into(),
                    dockerfile.clone(),
                    "-t".into(),
                    tag.clone(),
                ];
                for (key, value) in args {
                    build.extend(["--build-arg".into(), format!("{key}={value}")]);
                }
                if let Some(target) = target {
                    build.extend(["--target".into(), target.clone()]);
                }
                build.push(context.clone());
                say(format!("[build] docker {}", build.join(" ")));
                if docker::stream(&build, &say)? != Some(0) {
                    return Err("The image build failed; see Output → Dev Containers".into());
                }
                tag
            }
        };
        let mut run: Vec<String> = vec![
            "run".into(),
            "-d".into(),
            "--label".into(),
            format!("mozaik.local_folder={}", found.local),
            "--label".into(),
            format!("mozaik.config={}", found.digest),
        ];
        if let Some(user) = &plan.remote_user {
            run.extend(["--label".into(), format!("mozaik.remote_user={user}")]);
        }
        run.extend(plan.run.iter().cloned());
        run.extend([
            "--entrypoint".into(),
            "/bin/sh".into(),
            image,
            "-c".into(),
            KEEP.into(),
        ]);
        say(format!("[run] docker {}", run.join(" ")));
        let container = docker::run(&run)?;
        say(format!("[run] Container {} is running", &container[..12]));
        Ok(Up {
            container,
            created: true,
            started: true,
            workspace: plan.workspace.clone(),
        })
    })
    .await
}

/// Runs the confirmed `postCreateCommand` or `postStartCommand` in the container, as its
/// `remoteUser` in the workspace folder; the first failing command stops the rest.
#[tauri::command]
pub async fn devcontainer_command(
    root: String,
    digest: String,
    container: String,
    which: String,
    events: Channel<JobEvent>,
) -> Result<Option<i32>, String> {
    blocking(move || {
        let found = confirmed(&root, &digest)?;
        let commands = match which.as_str() {
            "postCreate" => &found.plan.post_create,
            "postStart" => &found.plan.post_start,
            _ => return Err("Unknown lifecycle command".into()),
        };
        let say = |text: String| {
            let _ = events.send(JobEvent::Output { text: text + "\n" });
        };
        let mut code = Some(0);
        for argv in commands {
            let mut args = vec!["exec".to_owned()];
            if let Some(user) = &found.plan.remote_user {
                args.extend(["-u".into(), user.clone()]);
            }
            args.extend(["-w".into(), found.plan.workspace.clone(), container.clone()]);
            if !container.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Not a container id".into());
            }
            args.extend(argv.iter().cloned());
            say(format!(
                "[{which}] {}",
                shown(std::slice::from_ref(argv)).unwrap_or_default()
            ));
            code = docker::stream(&args, &say)?;
            if code != Some(0) {
                break;
            }
        }
        say(format!(
            "[{which}] Finished with exit code {}",
            code.map_or("?".into(), |c| c.to_string())
        ));
        Ok(code)
    })
    .await
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}
