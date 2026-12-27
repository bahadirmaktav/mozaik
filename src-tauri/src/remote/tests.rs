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
        serde_json::from_value(serde_json::json!([{"path": note, "revision": revision}])).unwrap();
    let replaced =
        serde_json::to_value(search::replace(&folder, &query, "gamma", &targets).unwrap()).unwrap();
    assert_eq!(replaced[0]["error"], serde_json::Value::Null, "{replaced}");
    assert_eq!(
        files::read(&note, None).unwrap().text,
        "alpha gamma\ngamma\n"
    );
    let stale =
        serde_json::to_value(search::replace(&folder, &query, "delta", &targets).unwrap()).unwrap();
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

/// Open Folder in Container with the user's Docker, run by hand:
/// `cargo test remote::tests::dev_container -- --ignored`. It makes a temporary project,
/// its containers and an image tagged `mozaik-dev-…`, and removes them at the end.
#[test]
#[ignore = "needs Docker"]
fn dev_container_is_made_found_again_and_rebuilt() {
    use crate::remote::up::{devcontainer_command, devcontainer_plan, devcontainer_up};
    use tauri::async_runtime::block_on;
    let quiet = || tauri::ipc::Channel::new(|_| Ok(()));
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("hello app");
    std::fs::create_dir_all(project.join(".devcontainer")).unwrap();
    std::fs::write(project.join("main.c"), "int main(void) { return 0; }\n").unwrap();
    let config = project.join(".devcontainer/devcontainer.json");
    std::fs::write(
        &config,
        "{ // an image Docker pulls\n \"image\": \"alpine:3\",\n \"postCreateCommand\": \"touch /tmp/created\",\n}",
    )
    .unwrap();
    let root = project.to_string_lossy().into_owned();
    let plan = serde_json::to_value(block_on(devcontainer_plan(root.clone())).unwrap()).unwrap();
    let digest = plan["digest"].as_str().unwrap().to_owned();
    assert_eq!(plan["postCreate"], "touch /tmp/created");
    let up = |rebuild: bool, digest: &str| {
        serde_json::to_value(
            block_on(devcontainer_up(
                root.clone(),
                digest.into(),
                rebuild,
                quiet(),
            ))
            .unwrap(),
        )
        .unwrap()
    };
    let first = up(false, &digest);
    assert_eq!(first["created"], true, "{first}");
    assert_eq!(first["workspace"], "/workspaces/hello app");
    let container = first["container"].as_str().unwrap().to_owned();
    let inside = |script: &str, id: &str| {
        std::process::Command::new("docker")
            .args(["exec", id, "sh", "-c", script])
            .status()
            .unwrap()
            .success()
    };
    // The project folder is mounted where the workspace is.
    assert!(inside("test -f '/workspaces/hello app/main.c'", &container));
    // Opened again, the same container is found.
    let again = up(false, &digest);
    assert_eq!(
        (again["created"].clone(), again["container"].clone()),
        (false.into(), container.clone().into())
    );
    let code = block_on(devcontainer_command(
        root.clone(),
        digest.clone(),
        container.clone(),
        "postCreate".into(),
        quiet(),
    ));
    assert_eq!(code.unwrap(), Some(0));
    assert!(inside("test -f /tmp/created", &container));
    // A changed config is never run on an old confirmation; Rebuild makes a new container.
    std::fs::write(
        project.join(".devcontainer/Dockerfile"),
        "FROM alpine:3\nRUN echo built > /built\n",
    )
    .unwrap();
    std::fs::write(&config, r#"{"build": {"dockerfile": "Dockerfile"}}"#).unwrap();
    assert!(
        block_on(devcontainer_up(
            root.clone(),
            digest.clone(),
            false,
            quiet()
        ))
        .is_err()
    );
    let plan = serde_json::to_value(block_on(devcontainer_plan(root.clone())).unwrap()).unwrap();
    assert_eq!(plan["existing"]["current"], false);
    let rebuilt = up(true, plan["digest"].as_str().unwrap());
    let fresh = rebuilt["container"].as_str().unwrap().to_owned();
    assert_ne!(fresh, container);
    assert!(inside("test -f /built", &fresh));
    let image = format!(
        "mozaik-dev-{}",
        &files_core::digest(
            crate::ide::git::plain(&crate::ide::project::root(&root).unwrap())
                .to_string_lossy()
                .as_bytes()
        )[..12]
    );
    for args in [vec!["rm", "-f", &fresh], vec!["rmi", "-f", &image]] {
        let _ = std::process::Command::new("docker").args(args).status();
    }
}

/// Remote - SSH against an OpenSSH server in a container, with a password asked through
/// askpass, run by hand after `cargo build` (askpass runs `target/debug/mozaik`):
/// `docker run -d --name ssh -p 2222:22 alpine:3 sh -c "apk add openssh && ssh-keygen -A &&
/// adduser -D dev && echo dev:secret | chpasswd && /usr/sbin/sshd -D -o PasswordAuthentication=yes"`,
/// then `MOZAIK_TEST_SSH=dev@127.0.0.1:2222 cargo test remote::tests::ssh -- --ignored`.
#[test]
#[ignore = "needs an SSH server"]
fn ssh_asks_through_askpass_copies_the_agent_once_and_connects() {
    use crate::remote::{askpass::Ask, connect::attach, ssh::TEST_OPTIONS};
    let spec = std::env::var("MOZAIK_TEST_SSH").expect("MOZAIK_TEST_SSH");
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    std::fs::write(&config, "").unwrap();
    *TEST_OPTIONS.lock().unwrap() = [
        "-F".into(),
        config.to_string_lossy().into_owned(),
        "-o".into(),
        format!(
            "UserKnownHostsFile={}",
            dir.path().join("known_hosts").display()
        ),
        "-o".into(),
        "PubkeyAuthentication=no".into(),
    ]
    .to_vec();
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let program = manifest.join("target/debug").join(if cfg!(windows) {
        "mozaik.exe"
    } else {
        "mozaik"
    });
    assert!(program.is_file(), "run cargo build first");
    let asked = Arc::new(Mutex::new(Vec::new()));
    let heard = asked.clone();
    let ask: Ask = Arc::new(move |prompt, secret| {
        heard.lock().unwrap().push((prompt.to_owned(), secret));
        Some(if secret { "secret" } else { "yes" }.into())
    });
    let agents = |arch: &str| {
        Ok(manifest
            .join("target/remote-agent")
            .join(arch)
            .join("mozaik-remote"))
    };
    let first = attach(&spec, false, &program, ask.clone(), agents).unwrap();
    assert!(matches!(first, Attached::NeedsAgent));
    let questions = asked.lock().unwrap().clone();
    assert!(
        questions
            .iter()
            .any(|(p, secret)| p.contains("yes/no") && !secret),
        "{questions:?}"
    );
    assert!(
        questions
            .iter()
            .any(|(p, secret)| p.contains("password") && *secret),
        "{questions:?}"
    );
    let Attached::Connected { target, folder, .. } =
        attach(&spec, true, &program, ask.clone(), agents).unwrap()
    else {
        panic!("not connected");
    };
    // One connection: the host key and the password were asked once, the copy confirmed on it.
    let questions = asked.lock().unwrap().clone();
    let passwords = questions
        .iter()
        .filter(|(p, _)| p.contains("password"))
        .count();
    assert_eq!(passwords, 1, "{questions:?}");
    assert_eq!(folder, "/home/dev");
    let name = format!("hello-{}.txt", uuid::Uuid::new_v4().simple());
    let file = address(&target, &format!("/home/dev/{name}"));
    files::save(
        &file,
        &crate::files::SaveRequest {
            path: Some(file.clone()),
            text: "over ssh\n".into(),
            revision: None,
            bom: false,
            ending: "lf".into(),
            encoding: "UTF-8".into(),
            name: name.clone(),
            excluded_paths: vec![],
        },
    )
    .unwrap();
    assert_eq!(files::read(&file, None).unwrap().text, "over ssh\n");
    files::delete(&file).unwrap();
    remote_disconnect(target.clone()).unwrap();
    // The agent stays: the next connection copies nothing.
    let again = attach(&spec, false, &program, ask, agents).unwrap();
    assert!(matches!(again, Attached::Connected { .. }));
    remote_disconnect(target).unwrap();
    TEST_OPTIONS.lock().unwrap().clear();
}
