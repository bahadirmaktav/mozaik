use super::*;
use std::sync::mpsc;

#[test]
fn rust_programs_get_lldb_its_pretty_printers() {
    let commands = rust_lldb_commands(Path::new("C:\\rust lib\\etc"));
    assert_eq!(
        commands,
        [
            r#"command script import "C:/rust lib/etc/lldb_lookup.py""#,
            r#"command source -s 0 "C:/rust lib/etc/lldb_commands""#,
        ]
    );
    let plan = Plan {
        program: PathBuf::from("/w/target/debug/demo"),
        args: vec![],
        cwd: PathBuf::from("/w"),
        env: vec![],
        init_commands: commands.clone(),
    };
    let request = launch_request(Adapter::Lldb, 2, &plan);
    assert_eq!(request["arguments"]["initCommands"], json!(commands));
    let plain = Plan {
        init_commands: vec![],
        ..plan
    };
    assert!(
        launch_request(Adapter::Lldb, 2, &plain)["arguments"]
            .get("initCommands")
            .is_none()
    );
}

#[test]
fn only_ui_requests_and_expression_contexts_pass() {
    assert!(allowed(r#"{"type":"request","command":"continue","arguments":{}}"#).is_ok());
    for bad in [
        r#"{"type":"request","command":"launch","arguments":{"program":"/bin/sh"}}"#,
        r#"{"type":"request","command":"attach","arguments":{}}"#,
        r#"{"type":"response","command":"runInTerminal"}"#,
        r#"{"type":"request","command":"evaluate","arguments":{"expression":"shell ls","context":"repl"}}"#,
        r#"{"type":"request","command":"evaluate","arguments":{"expression":"x"}}"#,
        "not json",
    ] {
        assert!(allowed(bad).is_err(), "{bad}");
    }
    for context in ["hover", "clipboard"] {
        let request = format!(
            r#"{{"type":"request","command":"evaluate","arguments":{{"expression":"x","context":"{context}"}}}}"#
        );
        assert!(allowed(&request).is_ok(), "{context}");
    }
}

#[test]
fn variables_expand_and_unknown_ones_are_errors() {
    let folders = Folders {
        workspace: Path::new("/w"),
        source: Path::new("/w/src"),
        build: Path::new("/w/build"),
    };
    assert_eq!(
        expand("${workspaceFolder}/a ${sourceDir} ${buildDir}", &folders).unwrap(),
        format!(
            "{}/a {} {}",
            Path::new("/w").display(),
            Path::new("/w/src").display(),
            Path::new("/w/build").display()
        )
    );
    assert_eq!(expand("plain", &folders).unwrap(), "plain");
    assert!(expand("${cwd}", &folders).unwrap_err().contains("${cwd}"));
    assert!(expand("${env:}", &folders).is_err());
    assert!(expand("${workspaceFolder", &folders).is_err());
}

#[test]
fn debug_json_is_strict_and_versioned() {
    let file = parse_config(
            r#"{"version":1,"targets":{"app":{"args":["--config","c.json"],"cwd":"${workspaceFolder}","env":{"MODE":"dev"}}}}"#,
        )
        .unwrap();
    assert_eq!(file.targets["app"].args.as_ref().unwrap().len(), 2);
    assert!(
        parse_config(r#"{"version":2}"#)
            .unwrap_err()
            .contains("version 2")
    );
    assert!(parse_config(r#"{"version":1,"targets":{"app":{"program":"x"}}}"#).is_err());
    assert!(parse_config(r#"{"version":1,"targets":{"app":{"env":{"A=B":"c"}}}}"#).is_err());
    assert!(parse_config("{").unwrap_err().contains(CONFIG));
    // Written back without the fields a target leaves to Run.
    let text = serde_json::to_string(&TargetConfig {
        args: Some(vec!["a".into()]),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(text, r#"{"args":["a"]}"#);
}

#[test]
fn the_compiler_comes_from_cmakes_record() {
    let dir = tempfile::tempdir().unwrap();
    let files = dir.path().join("CMakeFiles").join("3.31.0");
    fs::create_dir_all(&files).unwrap();
    assert_eq!(toolchain(dir.path()), None);
    fs::write(
        files.join("CMakeCCompiler.cmake"),
        "set(CMAKE_C_COMPILER \"/usr/bin/cc\")\nset(CMAKE_C_COMPILER_ID \"GNU\")\n",
    )
    .unwrap();
    assert_eq!(toolchain(dir.path()).unwrap().id, "GNU");
    fs::write(
            files.join("CMakeCXXCompiler.cmake"),
            "set(CMAKE_CXX_COMPILER \"C:/LLVM/bin/clang++.exe\")\nset(CMAKE_CXX_COMPILER_ID \"Clang\")\nset(CMAKE_CXX_COMPILER_VERSION \"19.1.0\")\nset(CMAKE_CXX_SIMULATE_ID \"\")\n",
        )
        .unwrap();
    let chain = toolchain(dir.path()).unwrap();
    assert_eq!(
        (chain.id.as_str(), chain.version.as_str()),
        ("Clang", "19.1.0")
    );
    assert_eq!(suitable(&chain).unwrap(), [Adapter::Lldb, Adapter::Gdb]);
    // CMake's `/` become the platform's separators, so a folder joined to it is one path.
    if cfg!(windows) {
        assert_eq!(native("C:/LLVM/bin"), PathBuf::from(r"C:\LLVM\bin"));
    }
    assert_eq!(
        compilers(dir.path()),
        [native("C:/LLVM/bin/clang++.exe"), native("/usr/bin/cc")]
    );
    let gnu = Toolchain {
        id: "GNU".into(),
        ..Default::default()
    };
    assert_eq!(suitable(&gnu).unwrap()[0], Adapter::Gdb);
    let msvc = Toolchain {
        id: "MSVC".into(),
        ..Default::default()
    };
    assert!(suitable(&msvc).unwrap_err().contains("MSVC"));
    let clang_cl = Toolchain {
        id: "Clang".into(),
        simulate: "MSVC".into(),
        ..Default::default()
    };
    assert_eq!(suitable(&clang_cl).unwrap(), [Adapter::Lldb]);
}

fn launch(dir: &Path) -> cmake::RunLaunch {
    cmake::RunLaunch {
        program: dir.join("app"),
        args: vec!["run-arg".into()],
        cwd: dir.to_owned(),
        env: vec![("KIT".into(), "1".into())],
        source: dir.to_owned(),
        build: dir.join("build"),
    }
}
#[test]
fn debug_json_overrides_run_field_by_field() {
    let dir = tempfile::tempdir().unwrap();
    let none = plan(launch(dir.path()), None, dir.path()).unwrap();
    assert_eq!(none.args, ["run-arg"]);
    assert!(none.env.iter().any(|(k, v)| k == "KIT" && v == "1"));
    // The program inherits Mozaik's environment (GDB replaces it with this list).
    assert!(none.env.iter().any(|(k, _)| same_name(k, "PATH")));
    fs::create_dir(dir.path().join("data")).unwrap();
    let config = TargetConfig {
        args: Some(vec!["${buildDir}".into()]),
        cwd: Some("data".into()),
        env: Some(BTreeMap::from([("KIT".into(), "2".into())])),
    };
    let both = plan(launch(dir.path()), Some(&config), dir.path()).unwrap();
    assert_eq!(both.args, [dir.path().join("build").display().to_string()]);
    assert_eq!(both.cwd, dir.path().join("data"));
    assert_eq!(both.env.iter().filter(|(k, _)| k == "KIT").count(), 1);
    assert!(both.env.iter().any(|(k, v)| k == "KIT" && v == "2"));
    let missing = TargetConfig {
        cwd: Some("nowhere".into()),
        ..Default::default()
    };
    assert!(plan(launch(dir.path()), Some(&missing), dir.path()).is_err());
    let request = launch_request(Adapter::Lldb, 7, &both);
    assert_eq!(request["seq"], 7);
    assert!(
        request["arguments"]["env"][0]
            .as_str()
            .unwrap()
            .contains('=')
    );
    assert!(launch_request(Adapter::Gdb, 7, &both)["arguments"]["env"]["KIT"] == "2");
}

#[test]
fn one_session_at_a_time_and_foreign_windows_are_rejected() {
    let adapters = DebugAdapters::default();
    let dir = tempfile::tempdir().unwrap();
    assert!(
        adapters
            .send(
                "main",
                "missing",
                r#"{"type":"request","command":"threads"}"#
            )
            .is_err()
    );
    lock(&adapters.sessions).insert("other".into(), Adapter::Gdb);
    let error = adapters
        .start(
            "main",
            &uuid::Uuid::new_v4().to_string(),
            Adapter::Gdb,
            Path::new("gdb"),
            &[],
            &[],
            dir.path(),
            |_| (),
        )
        .unwrap_err();
    assert!(error.contains("already running"));
}

/// Debugs a real program with this machine's GDB when it has DAP support: line,
/// conditional, hit count breakpoints and a logpoint, a pretty-printed vector, the
/// program's output and its exit.
#[test]
fn gdb_debugs_a_program_when_installed() {
    let Some(gdb) = kits::find_on(&kits::path_of(&[]), "gdb") else {
        eprintln!("gdb is not installed; skipped");
        return;
    };
    let Some(gxx) = kits::find_on(&kits::path_of(&[]), "g++") else {
        eprintln!("g++ is not installed; skipped");
        return;
    };
    if check(Adapter::Gdb, &gdb).is_err() {
        eprintln!("gdb has no DAP support; skipped");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let dir = crate::ide::git::plain(&dir.path().canonicalize().unwrap());
    let source = dir.join("main.cpp");
    fs::write(
            &source,
            "#include <cstdio>\n#include <vector>\nint add(int a, int b) {\n  int sum = a + b;\n  return sum;\n}\nint main(int argc, char** argv) {\n  std::vector<int> values{1, 2, 3};\n  int total = 0;\n  for (int v : values) total = add(total, v);\n  std::printf(\"total %d args %d\\n\", total, argc);\n  return 0;\n}\n",
        )
        .unwrap();
    let program = dir.join(if cfg!(windows) { "app.exe" } else { "app" });
    let mut compile = Command::new(&gxx);
    // As a kit does: the compiler folder first on PATH (its own DLLs), for g++ and the program.
    let mut paths = vec![gxx.parent().unwrap().to_owned()];
    paths.extend(env::split_paths(&kits::path_of(&[])));
    let path = env::join_paths(paths)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    compile.env("PATH", &path);
    compile.args(["-g", "-O0", "-o"]).arg(&program).arg(&source);
    kits::hide_window(&mut compile);
    let built = compile.output().unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );

    let adapters = DebugAdapters::default();
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::channel::<Value>();
    adapters
        .start(
            "main",
            &id,
            Adapter::Gdb,
            &gdb,
            &[],
            &[("PATH".into(), path.clone())],
            &dir,
            move |event| {
                if let LspEvent::Message { data } = event {
                    let _ = sender.send(serde_json::from_str(&data).unwrap());
                }
            },
        )
        .unwrap();
    let send = |value: Value| adapters.send("main", &id, &value.to_string()).unwrap();
    let wait = |test: &dyn Fn(&Value) -> bool| loop {
        let message = receiver.recv_timeout(Duration::from_secs(30)).unwrap();
        if test(&message) {
            return message;
        }
    };
    send(
        json!({"seq":1,"type":"request","command":"initialize","arguments":{"adapterID":"gdb","linesStartAt1":true,"columnsStartAt1":true,"pathFormat":"path"}}),
    );
    let init = wait(&|m| m["command"] == "initialize");
    assert_eq!(init["body"]["supportsLogPoints"], true);
    let plan = Plan {
        program: program.clone(),
        args: vec!["a b".into()],
        cwd: dir.clone(),
        env: {
            let mut all: Vec<_> = env::vars().collect();
            overlay(&mut all, [("PATH".into(), path.clone())]);
            all
        },
        init_commands: Vec::new(),
    };
    adapters
        .launch("main", &id, &launch_request(Adapter::Gdb, 2, &plan))
        .unwrap();
    send(
        json!({"seq":3,"type":"request","command":"setBreakpoints","arguments":{
            "source":{"path":source.display().to_string()},
            "breakpoints":[{"line":4,"hitCondition":"1"},{"line":10,"condition":"total > 100"},{"line":11,"logMessage":"total is {total}"}]}}),
    );
    wait(&|m| m["command"] == "setBreakpoints");
    send(json!({"seq":4,"type":"request","command":"configurationDone"}));
    let stopped = wait(&|m| m["event"] == "stopped");
    assert_eq!(stopped["body"]["reason"], "breakpoint");
    send(
        json!({"seq":5,"type":"request","command":"stackTrace","arguments":{"threadId":stopped["body"]["threadId"]}}),
    );
    let trace = wait(&|m| m["command"] == "stackTrace");
    let frames = trace["body"]["stackFrames"].as_array().unwrap();
    assert_eq!(frames[0]["name"], "add");
    assert_eq!(frames[0]["line"], 4);
    send(
        json!({"seq":6,"type":"request","command":"evaluate","arguments":{"expression":"values","frameId":frames[1]["id"],"context":"hover"}}),
    );
    let values = wait(&|m| m["command"] == "evaluate");
    assert!(
        values["body"]["result"]
            .as_str()
            .unwrap()
            .contains("length 3")
    );
    // GDB ignores that many hits (the renderer sends N - 1 to stop on the Nth): the second
    // call, where a is 1.
    send(
        json!({"seq":7,"type":"request","command":"evaluate","arguments":{"expression":"a","frameId":frames[0]["id"],"context":"watch"}}),
    );
    assert_eq!(wait(&|m| m["command"] == "evaluate")["body"]["result"], "1");
    send(
        json!({"seq":8,"type":"request","command":"continue","arguments":{"threadId":stopped["body"]["threadId"]}}),
    );
    // Once its ignore count is used up the breakpoint stops on every call: continue to the
    // end, collecting the logpoint and the program output.
    let (mut log, mut out, mut stops) = (String::new(), String::new(), 0);
    let code = loop {
        let m = receiver.recv_timeout(Duration::from_secs(30)).unwrap();
        match (m["event"].as_str(), m["body"]["category"].as_str()) {
            (Some("stopped"), _) => {
                stops += 1;
                send(
                    json!({"seq":10 + stops,"type":"request","command":"continue","arguments":{"threadId":m["body"]["threadId"]}}),
                );
            }
            (Some("output"), Some("console")) => log += m["body"]["output"].as_str().unwrap(),
            (Some("output"), _) => out += m["body"]["output"].as_str().unwrap(),
            (Some("exited"), _) => break m["body"]["exitCode"].clone(),
            _ => {}
        }
    };
    assert_eq!(code, 0);
    assert_eq!(stops, 1, "the third call stops once more");
    assert!(log.contains("total is 6"), "{log}");
    assert!(out.contains("total 6 args 2"), "{out}");
    // The renderer cannot start another program in the session.
    let launch = json!({"seq":9,"type":"request","command":"launch","arguments":{}});
    assert!(adapters.send("main", &id, &launch.to_string()).is_err());
    adapters.close_all();
}

/// With Cargo and lldb-dap installed: a Cargo program (PDB debug information with
/// Windows' MSVC toolchain) debugged through the launch request Mozaik builds, with
/// Rust's pretty-printer commands first (an LLDB without Python only reports them).
#[test]
fn lldb_debugs_a_cargo_program_when_installed() {
    let Some(lldb) = Adapter::Lldb
        .programs()
        .iter()
        .find_map(|name| kits::find_on(&kits::path_of(&[]), name))
    else {
        eprintln!("lldb-dap is not installed; skipped");
        return;
    };
    let cargo = if cfg!(windows) { "cargo.exe" } else { "cargo" };
    if Command::new(cargo).arg("--version").output().is_err() {
        eprintln!("cargo is not installed; skipped");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let dir = crate::ide::git::plain(&dir.path().canonicalize().unwrap());
    fs::create_dir_all(dir.join("src")).unwrap();
    fs::write(
        dir.join("Cargo.toml"),
        "[package]\nname = \"dbgdemo\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    )
    .unwrap();
    let source = dir.join("src").join("main.rs");
    fs::write(
            &source,
            "fn add(a: i32, b: i32) -> i32 {\n    let sum = a + b;\n    sum\n}\nfn main() {\n    let items = vec![1, 2, 3];\n    let total: i32 = items.iter().fold(0, |t, v| add(t, *v));\n    println!(\"total {total}\");\n}\n",
        )
        .unwrap();
    let mut build = Command::new(cargo);
    build
        .args(["build", "--offline", "--color", "never"])
        .current_dir(&dir);
    kits::hide_window(&mut build);
    let built = build.output().unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let program = dir.join("target").join("debug").join(if cfg!(windows) {
        "dbgdemo.exe"
    } else {
        "dbgdemo"
    });
    let sysroot = Command::new(if cfg!(windows) { "rustc.exe" } else { "rustc" })
        .args(["--print", "sysroot"])
        .output()
        .unwrap();
    let scripts = PathBuf::from(String::from_utf8_lossy(&sysroot.stdout).trim())
        .join("lib")
        .join("rustlib")
        .join("etc");

    let adapters = DebugAdapters::default();
    let id = uuid::Uuid::new_v4().to_string();
    // A message, or the adapter's exit with its last error lines.
    let (sender, receiver) = mpsc::channel::<Result<Value, String>>();
    adapters
        .start(
            "main",
            &id,
            Adapter::Lldb,
            &lldb,
            &[],
            &[],
            &dir,
            move |event| {
                let _ = sender.send(match event {
                    LspEvent::Message { data } => Ok(serde_json::from_str(&data).unwrap()),
                    LspEvent::Exit { code, log } => Err(format!("exit code {code:?}: {log}")),
                });
            },
        )
        .unwrap();
    let send = |value: Value| adapters.send("main", &id, &value.to_string()).unwrap();
    let next = || match receiver.recv_timeout(Duration::from_secs(60)) {
        Ok(event) => event,
        Err(e) => Err(format!("no message ({e})")),
    };
    let wait = |test: &dyn Fn(&Value) -> bool| loop {
        match next() {
            Ok(message) if test(&message) => return message,
            Ok(_) => continue,
            Err(exit) => {
                adapters.close_all();
                panic!("{} stopped: {exit}", lldb.display())
            }
        }
    };
    send(
        json!({"seq":1,"type":"request","command":"initialize","arguments":{"adapterID":"lldb","linesStartAt1":true,"columnsStartAt1":true,"pathFormat":"path"}}),
    );
    // An lldb-dap that cannot start (an LLVM whose LLDB lacks the Python DLL it was built
    // with, as on CI's Windows image) is not one that can debug: skipped, with the reason.
    loop {
        match next() {
            Ok(message) if message["command"] == "initialize" => break,
            Ok(_) => continue,
            Err(exit) => {
                adapters.close_all();
                eprintln!("{} cannot start ({exit}); skipped", lldb.display());
                return;
            }
        }
    }
    let plan = Plan {
        program,
        args: vec![],
        cwd: dir.clone(),
        env: env::vars().collect(),
        init_commands: rust_lldb_commands(&scripts),
    };
    adapters
        .launch("main", &id, &launch_request(Adapter::Lldb, 2, &plan))
        .unwrap();
    wait(&|m| m["event"] == "initialized");
    send(
        json!({"seq":3,"type":"request","command":"setBreakpoints","arguments":{
            "source":{"path":source.display().to_string()},
            "breakpoints":[{"line":2}]}}),
    );
    let set = wait(&|m| m["command"] == "setBreakpoints");
    assert_eq!(set["body"]["breakpoints"][0]["verified"], true, "{set}");
    send(json!({"seq":4,"type":"request","command":"configurationDone"}));
    let stopped = wait(&|m| m["event"] == "stopped");
    assert_eq!(stopped["body"]["reason"], "breakpoint");
    send(
        json!({"seq":5,"type":"request","command":"stackTrace","arguments":{"threadId":stopped["body"]["threadId"]}}),
    );
    let trace = wait(&|m| m["command"] == "stackTrace");
    let frames = trace["body"]["stackFrames"].as_array().unwrap();
    assert!(
        frames[0]["name"].as_str().unwrap().contains("add"),
        "{trace}"
    );
    assert_eq!(frames[0]["line"], 2);
    send(
        json!({"seq":6,"type":"request","command":"evaluate","arguments":{"expression":"b","frameId":frames[0]["id"],"context":"watch"}}),
    );
    let b = wait(&|m| m["command"] == "evaluate");
    assert_eq!(b["body"]["result"], "1", "{b}");
    send(
        json!({"seq":7,"type":"request","command":"disconnect","arguments":{"terminateDebuggee":true}}),
    );
    wait(&|m| m["command"] == "disconnect");
    adapters.close_all();
}
