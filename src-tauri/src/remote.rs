//! Remote targets (decision 058): IDE projects on a Linux container, later an SSH host,
//! through the `mozaik-remote` agent. A remote file's path in the renderer is
//! `mozaik-remote://<target>/<absolute POSIX path>`; the file commands send such paths to the
//! target's agent and decode text here, with the same rules as local files.
//!
//! Nothing connects on its own: a target exists only after the user's attach, and its
//! connection ends with its agent, a disconnect or the application.
pub mod cmake;
pub mod ctest;
pub mod debug;
mod docker;
pub mod files;
mod framed;
pub mod git;
pub mod lsp;
pub mod search;
mod tar;
pub mod terminal;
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

static TARGETS: LazyLock<Mutex<HashMap<String, Arc<Target>>>> = LazyLock::new(Default::default);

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

/// The agent binary for `arch` shipped with Mozaik; in a development build, the one
/// `node scripts/remote-agent.mjs` left in the target folder.
fn agent_binary(app: &tauri::AppHandle, arch: &str) -> Result<PathBuf, String> {
    use tauri::Manager;
    let relative = PathBuf::from("remote-agent")
        .join(arch)
        .join("mozaik-remote");
    if let Ok(resources) = app.path().resource_dir() {
        let shipped = resources.join(&relative);
        if shipped.is_file() {
            return Ok(shipped);
        }
    }
    #[cfg(debug_assertions)]
    {
        let built = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(&relative);
        if built.is_file() {
            return Ok(built);
        }
    }
    Err(format!(
        "This Mozaik build has no remote agent for {arch} Linux targets"
    ))
}

/// The ends of a started agent, until the handshake decides what it is.
struct Started {
    child: Child,
    connection: Connection,
}

fn start(mut child: Child) -> Result<Started, String> {
    let stdout = child.stdout.take().ok_or("The agent has no output")?;
    let stdin = child.stdin.take().ok_or("The agent has no input")?;
    Ok(Started {
        child,
        connection: Connection::new(stdout, stdin),
    })
}

/// Why a started agent did not answer: the transport's own message, when it gave one.
fn failure(mut child: Child) -> String {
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
    } = start(docker::start(&container, &ident)?)?;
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
mod tests {
    use super::*;

    /// A real container, run by hand: start one (`docker run -d --name probe alpine:3 sleep
    /// 600`), build the agent (`node scripts/remote-agent.mjs`), then
    /// `MOZAIK_TEST_CONTAINER=probe cargo test remote::tests -- --ignored --test-threads=1`
    /// (the tests share the container's connection).
    #[test]
    #[ignore = "needs Docker and a running container"]
    fn container_attach_install_and_files() {
        let name = std::env::var("MOZAIK_TEST_CONTAINER").expect("MOZAIK_TEST_CONTAINER");
        let listed = docker::containers().unwrap();
        let container = listed.iter().find(|c| c.name == name).expect("running");
        let info = || docker::inspect(&container.id).unwrap();
        let agent = std::fs::read(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("target/remote-agent")
                .join(&info().arch)
                .join("mozaik-remote"),
        )
        .unwrap();
        // A build of the agent never copied before is reported missing, not run.
        let mut other = agent.clone();
        other.extend(b"another build");
        assert!(matches!(attach(info(), &other), Ok(Attached::NeedsAgent)));
        docker::install(&container.id, &agent).unwrap();
        let Attached::Connected { target, .. } = attach(info(), &agent).unwrap() else {
            panic!("the agent did not answer after its copy");
        };
        let folder = address(&target, "/tmp/mozaik-test");
        let file = format!("{folder}/a.txt");
        let save = |text: &str, revision: Option<String>| {
            files::save(
                &file,
                &crate::files::SaveRequest {
                    path: Some(file.clone()),
                    text: text.into(),
                    revision,
                    bom: false,
                    ending: "crlf".into(),
                    encoding: "windows-1254".into(),
                    name: "a.txt".into(),
                    excluded_paths: vec![],
                },
            )
        };
        let _ = target_mkdir(&target, "/tmp/mozaik-test");
        let first = save("şiş\n", None).unwrap();
        // Read as the save wrote it: a short legacy text alone could pass for another code page.
        let turkish = crate::files::encoding("windows-1254").unwrap();
        let read = files::read(&file, Some(turkish)).unwrap();
        assert_eq!(
            (read.text.as_str(), read.ending.as_str()),
            ("şiş\n", "crlf")
        );
        assert_eq!(read.revision, first.revision);
        assert!(save("stale\n", None).is_err());
        let listing = files::listing(&folder, false).unwrap();
        assert!(listing.entries.iter().any(|e| e.name == "a.txt"));
        assert_eq!(files::folder(&folder).unwrap(), folder);
        // The Explorer's changes: create, rename without replacing, no Trash, delete.
        use tauri::async_runtime::block_on;
        let made = block_on(crate::directory::create_entry(
            folder.clone(),
            "b.txt".into(),
            false,
        ));
        assert_eq!(made.unwrap().path, format!("{folder}/b.txt"));
        block_on(crate::directory::create_entry(
            folder.clone(),
            "d".into(),
            true,
        ))
        .unwrap();
        assert!(
            block_on(crate::directory::rename_entry(
                format!("{folder}/b.txt"),
                "a.txt".into()
            ))
            .is_err()
        );
        let renamed = block_on(crate::directory::rename_entry(
            format!("{folder}/b.txt"),
            "c.txt".into(),
        ));
        assert_eq!(renamed.unwrap().name, "c.txt");
        let bare = block_on(crate::operations::without_trash(vec![format!(
            "{folder}/d"
        )]))
        .unwrap();
        assert_eq!(bare.len(), 1);
        files::delete(&format!("{folder}/d")).unwrap();
        files::delete(&format!("{folder}/c.txt")).unwrap();
        let names: Vec<_> = files::listing(&folder, false)
            .unwrap()
            .entries
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, ["a.txt"]);
        // Quick open, search and replace run on the target.
        let note = format!("{folder}/note.md");
        let (connection, at) = (
            super::target(&target).unwrap(),
            location(&note).unwrap().unwrap(),
        );
        connection
            .connection
            .replace(at.path, None, b"alpha beta\nbeta\n")
            .unwrap();
        let listed = search::files(&folder, &[], false).unwrap();
        assert_eq!(listed.files, ["a.txt", "note.md"]);
        let query: crate::ide::project::Query = serde_json::from_str(r#"{"text":"beta"}"#).unwrap();
        let found = serde_json::to_value(search::search(&folder, &query, &[]).unwrap()).unwrap();
        assert_eq!(found["files"][0]["path"], note.as_str(), "{found}");
        assert_eq!(found["files"][0]["matches"].as_array().unwrap().len(), 2);
        let revision = found["files"][0]["revision"].as_str().unwrap().to_owned();
        let targets: Vec<crate::ide::project::Target> =
            serde_json::from_value(serde_json::json!([{"path": note, "revision": revision}]))
                .unwrap();
        let replaced =
            serde_json::to_value(search::replace(&folder, &query, "gamma", &targets).unwrap())
                .unwrap();
        assert_eq!(replaced[0]["error"], serde_json::Value::Null, "{replaced}");
        assert_eq!(
            files::read(&note, None).unwrap().text,
            "alpha gamma\ngamma\n"
        );
        let stale =
            serde_json::to_value(search::replace(&folder, &query, "delta", &targets).unwrap())
                .unwrap();
        assert!(stale[0]["error"].is_string());
        // A watched folder reports a file written outside Mozaik.
        let (heard, changes) = std::sync::mpsc::channel();
        connection
            .connection
            .on_changes(move |paths| drop(heard.send(paths)));
        let watch = connection.connection.watch("/tmp/mozaik-test").unwrap();
        container_sh("echo x > /tmp/mozaik-test/outside.txt").unwrap();
        let changed = changes
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
        assert!(
            changed.iter().any(|p| p == "/tmp/mozaik-test/outside.txt"),
            "{changed:?}"
        );
        connection.connection.unwatch(watch).unwrap();
        // A shell on a terminal in the project folder, as the IDE's Terminal view starts it.
        let (sender, events) = std::sync::mpsc::channel();
        let shell = super::target(&target).unwrap();
        let size = mozaik_remote::message::Size { cols: 80, rows: 24 };
        let (process, _) = shell
            .connection
            .spawn(
                mozaik_remote::message::Program::Shell,
                "/tmp/mozaik-test",
                Some(size),
                move |e| drop(sender.send(e)),
            )
            .unwrap();
        shell
            .connection
            .input(process, b"echo \"in-$(pwd)\"; exit 4\n")
            .unwrap();
        let mut output = Vec::new();
        let exit = loop {
            match events
                .recv_timeout(std::time::Duration::from_secs(10))
                .unwrap()
            {
                mozaik_remote::client::Event::Output(bytes) => output.extend(bytes),
                exit => break exit,
            }
        };
        assert!(String::from_utf8_lossy(&output).contains("in-/tmp/mozaik-test"));
        assert_eq!(
            exit,
            mozaik_remote::client::Event::Exited {
                code: Some(4),
                signal: None
            }
        );
        remote_disconnect(target.clone()).unwrap();
        assert_eq!(files::read(&file, None).unwrap_err(), DISCONNECTED);
    }

    /// CMake in a container with `cmake`, `make` and `g++` (`docker run -d --name build
    /// alpine:3 sleep 900`, `docker exec build apk add cmake make g++`), run by hand:
    /// `MOZAIK_TEST_CONTAINER=build cargo test remote::tests -- --ignored --test-threads=1`.
    #[test]
    #[ignore = "needs Docker and a running container with CMake"]
    fn cmake_configures_lists_targets_and_builds_in_a_container() {
        let name = std::env::var("MOZAIK_TEST_CONTAINER").expect("MOZAIK_TEST_CONTAINER");
        let container = docker::containers()
            .unwrap()
            .into_iter()
            .find(|c| c.name == name)
            .expect("running");
        let info = docker::inspect(&container.id).unwrap();
        let agent = std::fs::read(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("target/remote-agent")
                .join(&info.arch)
                .join("mozaik-remote"),
        )
        .unwrap();
        docker::install(&container.id, &agent).unwrap();
        let Attached::Connected { target, .. } = attach(info, &agent).unwrap() else {
            panic!("the agent did not answer");
        };
        target_mkdir(&target, "/tmp/mozaik-cmake").unwrap();
        let connection = &super::target(&target).unwrap().connection;
        let lists = b"cmake_minimum_required(VERSION 3.20)\nproject(hello CXX)\nadd_executable(hello main.cpp)\nenable_testing()\nadd_test(NAME says_hi COMMAND hello)\nadd_test(NAME fails COMMAND false)\n";
        connection
            .replace("/tmp/mozaik-cmake/CMakeLists.txt", None, lists)
            .unwrap();
        connection
            .replace(
                "/tmp/mozaik-cmake/main.cpp",
                None,
                b"#include <cstdio>\nint main() { std::puts(\"hi\"); }\n",
            )
            .unwrap();
        let root = address(&target, "/tmp/mozaik-cmake");
        let place = cmake::place_with(&root, &Default::default()).unwrap();
        let output = Arc::new(Mutex::new(String::new()));
        let shown = output.clone();
        let sink: Arc<dyn Fn(crate::ide::cmake::jobs::JobEvent) + Send + Sync> =
            Arc::new(move |crate::ide::cmake::jobs::JobEvent::Output { text }| {
                shown.lock().unwrap().push_str(&text)
            });
        let step = |step| cmake::run_at(&place, &root, step, None, sink.clone()).unwrap();
        let configured = step(crate::ide::cmake::Step::Configure);
        let log = output.lock().unwrap().clone();
        assert_eq!(configured.finished.code, Some(0), "{log}");
        let targets = configured.info.targets.clone().expect("a code model");
        let hello = targets.iter().find(|t| t.name == "hello").expect("hello");
        assert_eq!(hello.kind, "EXECUTABLE");
        let artifact = hello.artifact.clone().unwrap();
        assert!(artifact.starts_with(&root), "{artifact}");
        assert!(configured.info.compile_commands);
        let built = step(crate::ide::cmake::Step::Build);
        let log = output.lock().unwrap().clone();
        assert_eq!(built.finished.code, Some(0), "{log}");
        let program = location(&artifact).unwrap().unwrap().path.to_owned();
        assert!(connection.stat(&program).unwrap().is_some(), "{log}");
        // The built program runs on a terminal, as Run starts it; a source file never does.
        use mozaik_remote::{client::Event, message::Program};
        let (sender, events) = std::sync::mpsc::channel();
        let size = mozaik_remote::message::Size { cols: 80, rows: 24 };
        let run = Program::Target {
            path: program.clone(),
            args: vec!["an argument".into()],
        };
        connection
            .spawn(run, "/tmp/mozaik-cmake", Some(size), move |e| {
                drop(sender.send(e))
            })
            .unwrap();
        let mut shown = Vec::new();
        let exit = loop {
            match events
                .recv_timeout(std::time::Duration::from_secs(10))
                .unwrap()
            {
                Event::Output(bytes) => shown.extend(bytes),
                exit => break exit,
            }
        };
        assert!(String::from_utf8_lossy(&shown).contains("hi"));
        assert!(matches!(exit, Event::Exited { code: Some(0), .. }));
        let source = Program::Target {
            path: "/tmp/mozaik-cmake/main.cpp".into(),
            args: vec![],
        };
        assert!(connection.spawn(source, "/tmp", None, |_| {}).is_err());
        // CTest lists the tests with the target they run, and runs one by name.
        let tests = ctest::tests_at(&place, &root).unwrap();
        let names: Vec<_> = tests.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["says_hi", "fails"]);
        assert_eq!(tests[0].target.as_deref(), Some("hello"));
        let one = ctest::run_at(&place, &root, Some(vec!["says_hi".into()]), sink.clone());
        assert_eq!(one.unwrap().code, Some(0));
        let all = ctest::run_at(&place, &root, None, sink.clone()).unwrap();
        assert_ne!(all.code, Some(0));
        assert!(output.lock().unwrap().contains("fails"));
        debug_session(&root, &program);
        language_server(&root, &place.build);
        source_control(&root);
        remote_disconnect(target).unwrap();
    }

    /// A GDB session on the built program: a breakpoint by its remote path, the stop there
    /// with the frame's path given back as a remote one, then the end of the program.
    fn debug_session(root: &str, program: &str) {
        use serde_json::{Value, json};
        let (sender, events) = std::sync::mpsc::channel();
        debug::start("debug-test", root, false, move |e| drop(sender.send(e))).unwrap();
        let next = |kind: &str, name: &str| loop {
            let crate::ide::lsp::LspEvent::Message { data } = events
                .recv_timeout(std::time::Duration::from_secs(20))
                .unwrap()
            else {
                panic!("GDB ended before {name}");
            };
            let value: Value = serde_json::from_str(&data).unwrap();
            if value["type"] == kind && (value["event"] == name || value["command"] == name) {
                break value;
            }
        };
        let send = |value: Value| debug::send("debug-test", &value.to_string()).unwrap();
        send(json!({"seq": 1, "type": "request", "command": "initialize",
            "arguments": {"adapterID": "gdb", "pathFormat": "path"}}));
        next("response", "initialize");
        debug::launch_with("debug-test", 2, program, &[], "/tmp/mozaik-cmake").unwrap();
        let source = format!("{root}/main.cpp");
        send(
            json!({"seq": 3, "type": "request", "command": "setBreakpoints",
            "arguments": {"source": {"path": source}, "breakpoints": [{"line": 2}]}}),
        );
        // GDB may hold it pending until the program loads; the stop below is what counts.
        let set = next("response", "setBreakpoints");
        assert_eq!(set["success"], true, "{set}");
        send(json!({"seq": 4, "type": "request", "command": "configurationDone"}));
        let stopped = next("event", "stopped");
        assert_eq!(stopped["body"]["reason"], "breakpoint", "{stopped}");
        let thread = stopped["body"]["threadId"].clone();
        send(json!({"seq": 5, "type": "request", "command": "stackTrace",
            "arguments": {"threadId": thread}}));
        let trace = next("response", "stackTrace");
        assert_eq!(
            trace["body"]["stackFrames"][0]["source"]["path"],
            source.as_str(),
            "{trace}"
        );
        // `repl` evaluation stays refused, as in a local session.
        let repl = json!({"seq": 6, "type": "request", "command": "evaluate",
            "arguments": {"expression": "shell id", "context": "repl"}});
        assert!(debug::send("debug-test", &repl.to_string()).is_err());
        send(json!({"seq": 7, "type": "request", "command": "continue",
            "arguments": {"threadId": thread}}));
        next("event", "exited");
        debug::stop("debug-test");
    }

    /// clangd with the build folder's compilation database: an unknown name in an opened
    /// file comes back as a diagnostic of that file's remote URI.
    fn language_server(root: &str, build: &str) {
        use serde_json::{Value, json};
        let (sender, events) = std::sync::mpsc::channel();
        let args = vec![format!("--compile-commands-dir={build}")];
        lsp::start_with("lsp-test", root, args, move |e| drop(sender.send(e))).unwrap();
        let send = |value: Value| lsp::send("lsp-test", &value.to_string()).unwrap();
        let root_uri = format!("{root}/");
        let file = format!("{root}/main.cpp");
        send(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"processId": null, "rootUri": root_uri, "capabilities": {}}}));
        send(json!({"jsonrpc": "2.0", "method": "initialized", "params": {}}));
        send(
            json!({"jsonrpc": "2.0", "method": "textDocument/didOpen", "params": {
            "textDocument": {"uri": file, "languageId": "cpp", "version": 1,
                "text": "int main() { return not_declared(); }\n"}}}),
        );
        let diagnostics = loop {
            let crate::ide::lsp::LspEvent::Message { data } = events
                .recv_timeout(std::time::Duration::from_secs(30))
                .unwrap()
            else {
                panic!("clangd ended");
            };
            let value: Value = serde_json::from_str(&data).unwrap();
            if value["method"] == "textDocument/publishDiagnostics" {
                break value;
            }
        };
        assert_eq!(diagnostics["params"]["uri"], file.as_str(), "{diagnostics}");
        let text = diagnostics["params"]["diagnostics"].to_string();
        assert!(text.contains("not_declared"), "{text}");
        lsp::stop("lsp-test");
    }

    /// The test's folder, empty: through a throwaway `docker exec`, since Mozaik itself
    /// creates no folders on a target yet.
    fn target_mkdir(_target: &str, path: &str) -> Result<(), String> {
        container_sh(&format!("rm -rf {path} && mkdir -p {path}"))
    }

    /// A shell command in the test's container, outside Mozaik (setting up a repository).
    fn container_sh(script: &str) -> Result<(), String> {
        let name = std::env::var("MOZAIK_TEST_CONTAINER").map_err(|e| e.to_string())?;
        let status = std::process::Command::new("docker")
            .args(["exec", &name, "sh", "-c", script])
            .status()
            .map_err(|e| e.to_string())?;
        status
            .success()
            .then_some(())
            .ok_or(format!("{script} failed"))
    }

    /// Source Control on the project: states, the committed text, stage, unstage, discard and
    /// the log, through the IDE's own Git commands.
    fn source_control(root: &str) {
        use crate::ide::git::*;
        use serde_json::Value;
        use tauri::async_runtime::block_on;
        container_sh(
            "cd /tmp/mozaik-cmake && git init -q && git add CMakeLists.txt main.cpp \
             && git -c user.email=t@t -c user.name=t commit -qm first \
             && echo '// changed' >> main.cpp",
        )
        .unwrap();
        let file = format!("{root}/main.cpp");
        let status = || serde_json::to_value(block_on(git_status(root.into())).unwrap()).unwrap();
        let change = |status: &Value| {
            status["changes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["path"] == file.as_str())
                .cloned()
        };
        let first = status();
        assert_eq!(first["root"], root, "{first}");
        let changed = change(&first).expect("main.cpp changed");
        assert_eq!(changed["unstaged"], "M", "{changed}");
        assert_eq!(changed["staged"], Value::Null, "{changed}");
        let head = block_on(git_head_text(file.clone())).unwrap().unwrap();
        assert!(head.contains("puts") && !head.contains("changed"));
        block_on(git_stage(root.into(), vec![file.clone()])).unwrap();
        assert_eq!(change(&status()).unwrap()["staged"], "M");
        block_on(git_unstage(root.into(), vec![file.clone()])).unwrap();
        assert_eq!(change(&status()).unwrap()["staged"], Value::Null);
        block_on(git_discard(root.into(), vec![file.clone()])).unwrap();
        assert!(change(&status()).is_none());
        // A path outside the repository or with `..` is never a pathspec.
        let outside = format!("{root}/../etc/passwd");
        assert!(block_on(git_stage(root.into(), vec![outside])).is_err());
        let log = serde_json::to_value(block_on(git_log(root.into(), 0, 10)).unwrap()).unwrap();
        assert_eq!(log.as_array().unwrap().len(), 1, "{log}");
    }

    #[test]
    fn locations_name_a_target_and_an_absolute_path() {
        assert_eq!(location("C:\\work\\a.txt"), None);
        assert_eq!(location("/home/me/a.txt"), None);
        assert_eq!(
            location("mozaik-remote://container-0123456789ab/work/a.txt"),
            Some(Ok(Location {
                target: "container-0123456789ab",
                path: "/work/a.txt"
            }))
        );
        assert_eq!(location("mozaik-remote://box").unwrap().unwrap().path, "/");
        assert!(location("mozaik-remote://Box/a").unwrap().is_err());
        assert!(location("mozaik-remote://../a").unwrap().is_err());
        assert!(location("mozaik-remote://box/a\0b").unwrap().is_err());
        assert_eq!(address("box", "/w/a"), "mozaik-remote://box/w/a");
        assert_eq!(name("/w/a.txt"), "a.txt");
        assert_eq!(name("/w/dir/"), "dir");
        assert_eq!(name("/"), "/");
    }
}
