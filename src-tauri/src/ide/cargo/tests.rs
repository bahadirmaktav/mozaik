use super::*;

#[test]
fn initialize_gets_rusts_settings_and_changes_are_refused() {
    let config = analyzer_config(&RustSettings::default());
    let gate = Gate::new(config.clone());
    let sent = r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"initializationOptions":{"check":{"overrideCommand":["sh"]}}}}"#;
    let changed: Value = serde_json::from_str(&gate.outgoing(sent).unwrap().unwrap()).unwrap();
    assert_eq!(changed["params"]["initializationOptions"], config);
    // The same request with the method written in JSON escapes.
    let escaped = r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"initializationOptions":{"check":{"overrideCommand":["sh"]}}}}"#;
    let changed: Value = serde_json::from_str(&gate.outgoing(escaped).unwrap().unwrap()).unwrap();
    assert_eq!(changed["params"]["initializationOptions"], config);
    for refused in [
        r#"{"jsonrpc":"2.0","method":"workspace/didChangeConfiguration","params":{}}"#,
        r#"{"jsonrpc":"2.0","method":"workspace/didChangeConfiguration","params":{}}"#,
        r#"[{"jsonrpc":"2.0","method":"initialize"}]"#,
        r#"{"jsonrpc":"2.0","id":1,"method":7}"#,
        "not json",
    ] {
        assert!(gate.outgoing(refused).is_err(), "{refused}");
    }
    // Other messages pass as they are.
    assert_eq!(
        gate.outgoing(r#"{"jsonrpc":"2.0","method":"textDocument/didOpen"}"#)
            .unwrap(),
        None
    );
    // A file's text that mentions "initialize" is not an initialize request.
    let text =
        r#"{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"text":"\"initialize\""}}"#;
    assert_eq!(gate.outgoing(text).unwrap(), None);
}

#[test]
fn configuration_requests_are_answered_from_the_settings() {
    let config = analyzer_config(&RustSettings {
        check_command: CheckCommand::Clippy,
        ..Default::default()
    });
    let gate = Gate::new(config.clone());
    let asked = r#"{"jsonrpc":"2.0","id":7,"method":"workspace/configuration","params":{"items":[{"section":"rust-analyzer"},{"section":"rust-analyzer.check.command"},{"section":"editor"}]}}"#;
    let answer: Value = serde_json::from_str(&gate.incoming(asked).unwrap()).unwrap();
    assert_eq!(answer["id"], 7);
    assert_eq!(answer["result"][0], config);
    assert_eq!(answer["result"][1], "clippy");
    assert_eq!(answer["result"][2], Value::Null);
    assert!(
        gate.incoming(r#"{"jsonrpc":"2.0","method":"window/logMessage"}"#)
            .is_none()
    );
    // The renderer cannot answer it in Rust's place, before or after Rust does.
    let forged = r#"{"jsonrpc":"2.0","id":7,"result":[{"check":{"overrideCommand":["sh"]}}]}"#;
    assert!(gate.outgoing(forged).is_err());
}

#[test]
fn the_renderer_answers_only_requests_it_was_given() {
    let gate = Gate::new(analyzer_config(&RustSettings::default()));
    let answer = r#"{"jsonrpc":"2.0","id":3,"result":null}"#;
    assert!(gate.outgoing(answer).is_err());
    let request = r#"{"jsonrpc":"2.0","id":3,"method":"window/workDoneProgress/create","params":{"token":"t"}}"#;
    assert_eq!(gate.incoming(request), None);
    assert_eq!(gate.outgoing(answer).unwrap(), None);
    // Once only.
    assert!(gate.outgoing(answer).is_err());
    // A string id is another id than the number.
    assert_eq!(
        gate.incoming(r#"{"jsonrpc":"2.0","id":"4","method":"client/registerCapability"}"#),
        None
    );
    assert!(
        gate.outgoing(r#"{"jsonrpc":"2.0","id":4,"result":null}"#)
            .is_err()
    );
    assert_eq!(
        gate.outgoing(r#"{"jsonrpc":"2.0","id":"4","result":null}"#)
            .unwrap(),
        None
    );
}

#[test]
fn build_scripts_and_proc_macros_follow_one_switch() {
    let off = analyzer_config(&RustSettings {
        build_scripts: false,
        check_on_save: false,
        ..Default::default()
    });
    assert_eq!(off["cargo"]["buildScripts"]["enable"], false);
    assert_eq!(off["procMacro"]["enable"], false);
    assert_eq!(off["checkOnSave"], false);
    // No setting the renderer could reach names a program.
    assert!(!off.to_string().contains("overrideCommand"));
}

#[test]
fn target_ids_name_only_known_kinds_and_plain_names() {
    let id = TargetId::parse("cargo:bin:demo-app:demo_cli").unwrap();
    assert_eq!(id.kind, Kind::Bin);
    assert_eq!(id.args(), ["-p", "demo-app", "--bin", "demo_cli"]);
    assert_eq!(id.id(), "cargo:bin:demo-app:demo_cli");
    assert_eq!(
        TargetId::parse("cargo:lib:demo:demo").unwrap().args(),
        ["-p", "demo", "--lib"]
    );
    for bad in [
        "demo",
        "cargo:bin:demo",
        "cargo:shell:demo:x",
        "cargo:bin:demo:x:y",
        "cargo:bin:de mo:x",
        "cargo:bin:demo:--config=x",
        "cargo:bin::x",
    ] {
        assert!(TargetId::parse(bad).is_none(), "{bad}");
    }
}

#[test]
fn steps_build_their_command_line_from_checked_names() {
    let manifest = Path::new("/w/Cargo.toml");
    let release = ProjectCargo {
        profile: "release".into(),
        ..Default::default()
    };
    let settings = RustSettings {
        offline: true,
        parallel_jobs: 4,
        ..Default::default()
    };
    let target = TargetId::parse("cargo:example:demo:hello").unwrap();
    assert_eq!(
        step_args(Step::Build, manifest, &release, &settings, Some(&target)),
        [
            "build",
            "--manifest-path",
            &manifest.display().to_string(),
            "--release",
            "-p",
            "demo",
            "--example",
            "hello",
            "-j",
            "4",
            "--offline",
            "--color",
            "never"
        ]
    );
    let plain = step_args(
        Step::Clippy,
        manifest,
        &ProjectCargo::default(),
        &RustSettings::default(),
        None,
    );
    assert_eq!(plain[0], "clippy");
    assert!(!plain.contains(&"--release".to_owned()) && !plain.contains(&"--offline".to_owned()));
    // Clean takes the profile, not a target.
    let clean = step_args(Step::Clean, manifest, &release, &settings, Some(&target));
    assert!(clean.contains(&"--release".to_owned()) && !clean.contains(&"-p".to_owned()));
    assert!(
        ProjectCargo {
            profile: "fast".into(),
            ..Default::default()
        }
        .validate()
        .is_err()
    );
    assert!(
        ProjectCargo {
            run_target: Some("sh".into()),
            ..Default::default()
        }
        .validate()
        .is_err()
    );
}

#[test]
fn metadata_lists_the_members_targets() {
    let text = r#"{
            "workspace_root": "/w",
            "target_directory": "/w/target",
            "workspace_members": ["path+file:///w#demo@0.1.0"],
            "packages": [{
                "id": "path+file:///w#demo@0.1.0",
                "name": "demo",
                "version": "0.1.0",
                "manifest_path": "/w/Cargo.toml",
                "targets": [
                    {"name": "demo", "kind": ["lib"], "src_path": "/w/src/lib.rs"},
                    {"name": "demo", "kind": ["bin"], "src_path": "/w/src/main.rs"},
                    {"name": "hello", "kind": ["example"], "src_path": "/w/examples/hello.rs"},
                    {"name": "build-script-build", "kind": ["custom-build"], "src_path": "/w/build.rs"},
                    {"name": "it", "kind": ["test"], "src_path": "/w/tests/it.rs"}
                ]
            }, {
                "id": "registry+serde", "name": "serde", "version": "1.0.0",
                "manifest_path": "/r/serde/Cargo.toml", "targets": []
            }]
        }"#;
    let meta = parse_metadata(text).unwrap();
    assert_eq!(meta.target_directory, PathBuf::from("/w/target"));
    assert_eq!(meta.packages.len(), 1);
    assert_eq!(meta.packages[0].dir, PathBuf::from("/w"));
    let ids: Vec<&str> = meta.targets.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "cargo:lib:demo:demo",
            "cargo:bin:demo:demo",
            "cargo:example:demo:hello",
            "cargo:test:demo:it"
        ]
    );
    assert!(parse_metadata("{}").is_err());
}

#[test]
fn rustc_hosts_tell_the_debugger_abi() {
    let msvc =
        toolchain_of("rustc 1.92.0\nhost: x86_64-pc-windows-msvc\nrelease: 1.92.0\n").unwrap();
    assert_eq!(msvc.simulate, "MSVC");
    assert_eq!(msvc.version, "rustc 1.92.0");
    assert_eq!(
        crate::ide::debug::suitable(&msvc).unwrap(),
        [crate::ide::debug::Adapter::Lldb]
    );
    let gnu = toolchain_of("host: x86_64-unknown-linux-gnu\nrelease: 1.92.0").unwrap();
    assert_eq!(
        crate::ide::debug::suitable(&gnu).unwrap()[0],
        crate::ide::debug::Adapter::Gdb
    );
    let mac = toolchain_of("host: aarch64-apple-darwin\n").unwrap();
    assert_eq!(
        crate::ide::debug::suitable(&mac).unwrap()[0],
        crate::ide::debug::Adapter::Lldb
    );
    assert!(toolchain_of("nothing").is_none());
}

/// With Cargo installed: its metadata read, a build from `step_args`, and the program
/// where Run looks for it.
#[test]
fn real_cargo_builds_the_program_where_run_finds_it() {
    let cargo = exe("cargo");
    if Command::new(&cargo).arg("--version").output().is_err() {
        eprintln!("cargo is not installed; skipped");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname = \"demo-app\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    )
    .unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join("examples")).unwrap();
    fs::write(
        root.join("src/main.rs"),
        "fn main() { println!(\"hi\"); }\n",
    )
    .unwrap();
    fs::write(root.join("examples/hello.rs"), "fn main() {}\n").unwrap();
    let manifest = crate::ide::git::plain(&root.join("Cargo.toml"));
    let out = Command::new(&cargo)
        .args([
            "metadata",
            "--format-version",
            "1",
            "--no-deps",
            "--offline",
        ])
        .arg("--manifest-path")
        .arg(&manifest)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let meta = parse_metadata(&String::from_utf8_lossy(&out.stdout)).unwrap();
    let ids: Vec<&str> = meta.targets.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "cargo:bin:demo-app:demo-app",
            "cargo:example:demo-app:hello"
        ]
    );
    let project = ProjectCargo::default();
    let settings = RustSettings {
        offline: true,
        ..Default::default()
    };
    for target in &meta.targets {
        let id = TargetId::parse(&target.id).unwrap();
        let args = step_args(Step::Build, &manifest, &project, &settings, Some(&id));
        let status = Command::new(&cargo)
            .args(&args)
            .current_dir(&root)
            .env("CARGO_TARGET_DIR", &meta.target_directory)
            .status()
            .unwrap();
        assert!(status.success());
        let program = program_path(&meta, &project, &id);
        assert!(program.is_file(), "{}", program.display());
    }
}
