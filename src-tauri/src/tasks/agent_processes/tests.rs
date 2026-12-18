use super::*;

#[test]
fn a_line_that_is_not_utf8_does_not_end_the_reading() {
    let mut reader = BufReader::new(&b"{\"a\":1}\n\xff\xfe bad\n{\"type\":\"result\"}\n"[..]);
    let mut lines = Vec::new();
    let mut line = String::new();
    while next_line(&mut reader, &mut line) {
        lines.push(std::mem::take(&mut line));
    }
    assert_eq!(lines.len(), 3);
    assert!(lines[1].contains("bad"));
    assert_eq!(lines[2].trim(), "{\"type\":\"result\"}");
}

#[test]
fn the_end_of_a_process_error_output_is_kept() {
    let mut child = Command::new("git")
        .no_window()
        .arg("--no-such-option")
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let tail = error_tail(&mut child);
    child.wait().unwrap();
    for _ in 0..50 {
        if !tail.lock().unwrap().is_empty() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(tail.lock().unwrap().contains("no-such-option"));
}

#[test]
fn a_question_asked_anyway_gets_no_answer_for_each_id() {
    let params = json!({"questions":[
        {"id":"module","question":"Which module?","options":[{"label":"A","description":""}]},
        {"id":"name","question":"Which name?","options":null}
    ]});
    assert_eq!(
        codex_no_answers(&params),
        json!({"answers":{
            "module":{"answers":[NO_ANSWER]},
            "name":{"answers":[NO_ANSWER]}
        }})
    );
    assert_eq!(codex_no_answers(&json!({})), json!({"answers":{}}));
}

#[test]
fn codex_paths_leave_out_the_store_aliases_only() {
    let kept = without_app_aliases(
        [
            r"C:\Windows\System32",
            r"C:\Users\me\AppData\Local\Microsoft\WindowsApps",
            r"C:\Users\me\AppData\Local\Microsoft\windowsapps\Microsoft.PowerShell_x",
            r"C:\Program Files\Git\cmd",
        ]
        .map(std::path::PathBuf::from)
        .into_iter(),
    );
    assert_eq!(
        kept,
        [r"C:\Windows\System32", r"C:\Program Files\Git\cmd"].map(std::path::PathBuf::from)
    );
    assert!(CODEX_TASK_CONFIG.contains(&"features.computer_use=false"));
}

#[test]
fn claude_profiles_are_the_used_folders_beside_its_own() {
    let home = tempfile::tempdir().unwrap();
    for used in [".claude/projects", ".claude2/projects", "work/projects"] {
        std::fs::create_dir_all(home.path().join(used)).unwrap();
    }
    std::fs::create_dir(home.path().join(".claude-empty")).unwrap();
    std::fs::write(home.path().join(".claude.json"), "{}").unwrap();
    let default = home.path().join(".claude");
    let found: Vec<_> = claude_profiles(home.path(), Some(&default))
        .into_iter()
        .map(|profile| (profile.name, profile.is_default))
        .collect();
    assert_eq!(
        found,
        [(".claude".to_owned(), true), (".claude2".to_owned(), false)]
    );
    let second = home.path().join(".claude2");
    assert_eq!(
        claude_home_in(home.path(), ".claude2").unwrap(),
        ClaudeHome {
            folder: second.clone(),
            variable: Some(second)
        }
    );
    // Claude's own folder is named by no variable at all.
    assert_eq!(
        claude_home_in(home.path(), ".claude").unwrap().variable,
        None
    );
    for refused in ["", "..", "work", ".claude-empty", ".claude/../work"] {
        assert!(claude_home_in(home.path(), refused).is_err(), "{refused}");
    }
}

#[test]
fn an_npm_shim_starts_the_executable_it_runs() {
    use std::fs;
    let root = tempfile::tempdir().unwrap();
    let (npm, native) = (root.path().join("npm"), root.path().join("native"));
    let bin = npm.join("node_modules").join("opencode-ai").join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir_all(&native).unwrap();
    fs::write(bin.join("opencode.exe"), b"").unwrap();
    fs::write(
            npm.join("opencode.cmd"),
            "@ECHO off\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe\"   %*\r\n",
        )
        .unwrap();
    // A Node shim, a shim reaching outside its folder and a missing target are not used.
    fs::write(
        npm.join("codex.cmd"),
        "\"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
    )
    .unwrap();
    fs::write(npm.join("claude.cmd"), "\"%dp0%\\..\\claude.exe\" %*\r\n").unwrap();
    fs::write(native.join("claude.exe"), b"").unwrap();
    let dirs = || [npm.clone(), native.clone()].into_iter();
    assert_eq!(
        windows_program(dirs(), "opencode"),
        Some(bin.join("opencode.exe"))
    );
    assert_eq!(windows_program(dirs(), "codex"), None);
    assert_eq!(
        windows_program(dirs(), "claude"),
        Some(native.join("claude.exe"))
    );
}

#[test]
fn claude_cannot_ask_and_is_told_to_decide_itself() {
    let args = claude_args("id", false, &AgentOptions::default());
    let at = |name: &str| args.iter().position(|arg| arg == name).unwrap();
    assert_eq!(args[at("--disallowedTools") + 1], "AskUserQuestion");
    assert_eq!(args[at("--append-system-prompt") + 1], AUTONOMY);
}

#[test]
fn model_and_effort_are_names_and_empty_keeps_the_provider_default() {
    assert_eq!(
        agent_options(Provider::Codex, Some(" ".into()), Some(String::new())).unwrap(),
        AgentOptions::default()
    );
    let picked = agent_options(
        Provider::Claude,
        Some("opus[1m]".into()),
        Some("high".into()),
    )
    .unwrap();
    assert_eq!(picked.model.as_deref(), Some("opus[1m]"));
    assert_eq!(picked.effort.as_deref(), Some("high"));
    assert!(agent_options(Provider::Opencode, Some("anthropic/claude".into()), None).is_ok());
    for model in ["--dangerous", "a b", "x;rm", "-m"] {
        assert!(
            agent_options(Provider::Claude, Some(model.into()), None).is_err(),
            "{model}"
        );
    }
    assert!(agent_options(Provider::Claude, None, Some("--max".into())).is_err());
    assert!(agent_options(Provider::Opencode, None, Some("high".into())).is_err());
}

#[test]
fn agent_actions_become_short_steps() {
    let command = json!({"type":"commandExecution","command":"npm test","exitCode":1});
    assert_eq!(codex_step(&command).unwrap(), "Ran npm test (exit 1)");
    let edit = json!({"type":"fileChange","changes":[{"path":"src/a.ts"},{"path":"b.md"}]});
    assert_eq!(codex_step(&edit).unwrap(), "Changed src/a.ts, b.md");
    assert!(codex_step(&json!({"type":"reasoning"})).is_none());
    assert_eq!(
        codex_activity(&json!({"type":"commandExecution","command":"cargo build"})).unwrap(),
        "Running cargo build"
    );
    assert_eq!(
        claude_step("Edit", &json!({"file_path":"src/main.rs"})),
        "Edit: src/main.rs"
    );
    assert_eq!(claude_step("TodoWrite", &json!({})), "TodoWrite");
    let long = claude_step("Bash", &json!({"command": "x".repeat(400)}));
    assert_eq!(long.chars().count(), 300);
    assert!(!step_text("a\nb".into()).contains('\n'));
}

#[test]
fn claude_gets_the_model_and_effort_as_separate_arguments() {
    let options = AgentOptions {
        model: Some("sonnet".into()),
        effort: Some("max".into()),
        profile: None,
        folder: false,
    };
    let args = claude_args("id", false, &options);
    assert_eq!(
        args[args.len() - 4..],
        ["--model", "sonnet", "--effort", "max"]
    );
    assert!(!claude_args("id", false, &AgentOptions::default()).contains(&"--model".to_owned()));
    let resumed = claude_args("id", true, &AgentOptions::default());
    let at = resumed.iter().position(|arg| arg == "--resume").unwrap();
    assert_eq!(resumed[at + 1], "id");
    assert!(!resumed.contains(&"--session-id".to_owned()));
    let mode = args
        .iter()
        .position(|arg| arg == "--permission-mode")
        .unwrap();
    assert_eq!(args[mode + 1], "auto");
}

#[test]
fn provider_model_lists_keep_what_their_pickers_show() {
    let codex = codex_model_list(&json!({"data":[
        {"id":"a","model":"gpt-a","displayName":"GPT A","hidden":false,"isDefault":true,
         "defaultReasoningEffort":"medium",
         "supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]},
        {"id":"h","model":"hidden","displayName":"H","hidden":true}
    ]}));
    assert_eq!(
        codex,
        [AgentModel {
            id: "gpt-a".into(),
            label: "GPT A".into(),
            efforts: vec!["low".into(), "high".into()],
            default_effort: Some("medium".into()),
            is_default: true,
        }]
    );
    let opencode = opencode_model_list("anthropic/claude-x\nnot a model\nopenai/gpt-y\n\n");
    assert_eq!(
        opencode.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["anthropic/claude-x", "openai/gpt-y"]
    );
}

#[test]
fn open_code_event_fields_accept_documented_and_wrapped_shapes() {
    let direct = json!({"type":"permission.asked","properties":{"sessionID":"s","id":"p"}});
    let wrapped = json!({"data":{"type":"session.text.delta","properties":{"delta":"hello"}}});
    assert_eq!(
        event_value(&direct, "sessionID").and_then(Value::as_str),
        Some("s")
    );
    assert_eq!(
        event_value(&wrapped, "delta").and_then(Value::as_str),
        Some("hello")
    );
}
