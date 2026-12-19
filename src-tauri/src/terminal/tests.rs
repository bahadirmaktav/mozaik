use super::*;

#[test]
fn agents_are_known_names_run_by_the_shell_which_stays_open() {
    assert!(serde_json::from_str::<Agent>("\"claude\"").is_ok());
    assert!(serde_json::from_str::<Agent>("\"codex\"").is_ok());
    assert_eq!(
        serde_json::from_str::<Agent>("\"opencode\"").unwrap(),
        Agent::Opencode
    );
    assert!(serde_json::from_str::<Agent>("\"/bin/sh\"").is_err());
    let args = |program: &str, agent| agent_args(program, &agent_command(agent, None).unwrap());
    assert_eq!(args("cmd.exe", Agent::Opencode), ["/k", "opencode"]);
    assert_eq!(args("cmd.exe", Agent::Claude), ["/k", "claude"]);
    assert_eq!(args("/usr/bin/fish", Agent::Codex), ["-C", "codex"]);
    assert_eq!(
        args("/bin/bash", Agent::Codex),
        ["-i", "-c", "codex; exec \"$0\" -i"]
    );
    // Command Prompt must not find a `claude.bat` in the project before `PATH`. Shell ids are
    // the system's own paths, so a Windows path is only one on Windows.
    let guard = Some(("NoDefaultCurrentDirectoryInExePath".into(), "1".into()));
    assert_eq!(agent_env("cmd.exe"), guard);
    #[cfg(windows)]
    assert_eq!(agent_env(r"C:\Windows\System32\cmd.exe"), guard);
    assert_eq!(agent_env("/bin/bash"), None);
}

#[test]
fn an_agent_starts_or_continues_a_conversation_only_by_its_uuid() {
    let id = "0B7D5A0E-8c1f-4f6e-9a55-1d2c3b4a5f60";
    let command = |agent, id: Option<&str>, resume| {
        let conversation = Conversation {
            entry: String::new(),
            id: id.map(str::to_owned),
            resume,
        };
        agent_command(agent, Some(&conversation)).map(|words| words.join(" "))
    };
    let plain = id.to_lowercase();
    assert_eq!(
        command(Agent::Claude, Some(id), false).unwrap(),
        format!("claude --session-id {plain}")
    );
    assert_eq!(
        command(Agent::Claude, Some(id), true).unwrap(),
        format!("claude --resume {plain}")
    );
    assert_eq!(command(Agent::Codex, None, false).unwrap(), "codex");
    assert_eq!(
        command(Agent::Codex, Some(id), true).unwrap(),
        format!("codex resume {plain}")
    );
    assert_eq!(command(Agent::Codex, None, true).unwrap(), "codex resume");
    assert!(command(Agent::Claude, Some("x; calc"), true).is_err());
    let words = ["claude".to_owned(), "--resume".into(), plain.clone()];
    assert_eq!(
        agent_args("cmd.exe", &words),
        ["/k", "claude", "--resume", &plain]
    );
}

/// Shows the variable does what `agent_env` relies on: with it, Command Prompt no longer
/// runs a script of the current folder by its bare name.
#[cfg(windows)]
#[test]
fn command_prompt_skips_the_current_folder_with_the_agent_variable() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("probe-agent.bat"), "@echo FROM-FOLDER\r\n").unwrap();
    let run = |guard: bool| {
        let mut command = std::process::Command::new("cmd.exe");
        command
            .args(["/d", "/c", "probe-agent"])
            .current_dir(dir.path())
            .env_remove("NoDefaultCurrentDirectoryInExePath");
        if let Some((name, value)) = agent_env("cmd.exe").filter(|_| guard) {
            command.env(name, value);
        }
        String::from_utf8_lossy(&command.output().unwrap().stdout).into_owned()
    };
    assert!(run(false).contains("FROM-FOLDER"));
    assert!(!run(true).contains("FROM-FOLDER"));
}
use std::cell::{Cell, RefCell};
use std::time::Instant;

#[test]
fn project_terminals_start_only_in_existing_absolute_folders() {
    let folder = std::env::temp_dir();
    assert_eq!(project_directory(folder.to_str().unwrap()).unwrap(), folder);
    assert!(project_directory("relative/folder").is_err());
    assert!(project_directory(folder.join("mozaik-missing-folder").to_str().unwrap()).is_err());
    let file = folder.join("mozaik-terminal-file.txt");
    std::fs::write(&file, "x").unwrap();
    assert!(project_directory(file.to_str().unwrap()).is_err());
    std::fs::remove_file(file).unwrap();
}

#[test]
fn the_prompt_script_goes_to_powershell_encoded() {
    // Shell ids are the system's own paths: Windows paths are tried on Windows only.
    #[cfg(windows)]
    {
        assert!(powershell(r"C:\Program Files\PowerShell\7\pwsh.exe"));
        assert!(powershell(
            r"C:\Windows\System32\WindowsPowerShell\v1.0\PowerShell.exe"
        ));
        assert!(!powershell(r"C:\Windows\System32\cmd.exe"));
    }
    assert!(powershell("pwsh.exe"));
    assert!(powershell("PowerShell.exe"));
    assert!(!powershell("cmd.exe"));
    assert!(powershell("/usr/bin/pwsh"));
    assert!(!powershell("/bin/bash"));
    assert_eq!(base64(b""), "");
    assert_eq!(base64(b"f"), "Zg==");
    assert_eq!(base64(b"fo"), "Zm8=");
    assert_eq!(base64(b"foo"), "Zm9v");
    assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    // UTF-16LE as PowerShell expects: "a❯" is 61 00 6F 27.
    assert_eq!(prompt_args("a\u{276f}")[2], "YQBvJw==");
    assert_eq!(prompt_args("x")[..2], ["-NoExit", "-EncodedCommand"]);
}

#[test]
fn utf8_stream_joins_split_characters_and_replaces_invalid_bytes() {
    let mut stream = Utf8Stream::default();
    let bytes = "aé€😀".as_bytes();
    let mut text = String::new();
    for byte in bytes {
        text.push_str(&stream.push(&[*byte]));
    }
    assert_eq!(text, "aé€😀");
    assert_eq!(stream.push(b"x\xffy"), "x\u{fffd}y");
    assert_eq!(stream.push(&"€".as_bytes()[..2]), "");
    assert_eq!(stream.finish(), "\u{fffd}");
    assert_eq!(stream.finish(), "");
}

#[test]
fn flow_blocks_until_acknowledged_and_releases_on_close() {
    let flow = Arc::new(Flow::default());
    assert!(flow.reserve(HIGH_WATER));
    let waiting = flow.clone();
    let blocked = thread::spawn(move || waiting.reserve(10));
    thread::sleep(Duration::from_millis(50));
    assert!(!blocked.is_finished());
    flow.ack(HIGH_WATER);
    assert!(blocked.join().unwrap());

    assert!(flow.reserve(HIGH_WATER));
    let waiting = flow.clone();
    let blocked = thread::spawn(move || waiting.reserve(10));
    thread::sleep(Duration::from_millis(50));
    flow.close();
    assert!(!blocked.join().unwrap());
}

#[test]
fn invalid_ids_sizes_and_foreign_windows_are_rejected() {
    let sessions = TerminalSessions::default();
    let (shells, _) = available_shells();
    let shell = &shells[0];
    let home = std::env::temp_dir();
    assert!(
        sessions
            .start("main", "../x", shell, &home, 80, 24, |_| {})
            .is_err()
    );
    let id = uuid::Uuid::new_v4().to_string();
    assert!(
        sessions
            .start("main", &id, shell, &home, 0, 24, |_| {})
            .is_err()
    );
    assert!(sessions.write("main", &id, "x").is_err());
    assert!(sessions.resize("main", &id, 80, 24).is_err());
    sessions.close("main", &id).join().unwrap();
}

#[test]
fn shells_are_detected_with_a_system_default() {
    let (shells, system) = available_shells();
    assert!(!shells.is_empty());
    let system = system.expect("a default shell");
    assert!(shells.iter().any(|s| s.id == system));
    assert_eq!(shell(Path::new("/usr/bin/zsh")).name, "Zsh");
    assert_eq!(
        shell(Path::new("/opt/microsoft/powershell/7/pwsh")).args,
        vec!["-NoLogo"]
    );
}

fn quick_shell() -> Shell {
    let (shells, _) = available_shells();
    let name = if cfg!(windows) { "cmd" } else { "sh" };
    shells
        .into_iter()
        .find(|s| {
            Path::new(&s.id)
                .file_stem()
                .is_some_and(|stem| stem.eq_ignore_ascii_case(name))
        })
        .expect("a basic shell")
}
fn collect(
    events: &mpsc::Receiver<TerminalEvent>,
    until: impl Fn(&str, bool) -> bool,
) -> (String, bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    let (mut text, mut exited) = (String::new(), false);
    while !until(&text, exited) && Instant::now() < deadline {
        match events.recv_timeout(Duration::from_millis(200)) {
            Ok(TerminalEvent::Data { data }) => text.push_str(&data),
            Ok(TerminalEvent::Exit { .. }) => exited = true,
            Err(_) => (),
        }
    }
    (text, exited)
}

#[test]
fn interactive_shell_runs_commands_and_reports_exit() {
    let sessions = TerminalSessions::default();
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    sessions
        .start(
            "main",
            &id,
            &quick_shell(),
            &std::env::temp_dir(),
            80,
            24,
            move |event| {
                let _ = lock(&sender).send(event);
            },
        )
        .unwrap();
    assert!(sessions.write("other", &id, "x").is_err());
    sessions.resize("main", &id, 100, 30).unwrap();
    if cfg!(windows) {
        // ConPTY asks for the cursor position at startup; xterm.js answers it in the app.
        collect(&events, |text, _| text.contains("\x1b[6n"));
        sessions.write("main", &id, "\x1b[1;1R").unwrap();
    }
    // The expected text differs from the echoed input, so it proves the shell ran it.
    let (command, expected) = if cfg!(windows) {
        ("set /a 6*7+1000\r", "1042")
    } else {
        ("echo mozaik-$((6*7))\r", "mozaik-42")
    };
    sessions.write("main", &id, command).unwrap();
    let (text, _) = collect(&events, |text, _| text.contains(expected));
    assert!(text.contains(expected), "missing command output: {text:?}");
    sessions.write("main", &id, "exit 3\r").unwrap();
    let (_, exited) = collect(&events, |_, exited| exited);
    assert!(exited, "shell exit was not reported");
    sessions.close("main", &id).join().unwrap();
    sessions.close("main", &id).join().unwrap();
    assert!(sessions.write("main", &id, "x").is_err());
}

#[test]
fn closing_terminates_a_running_shell_and_window_cleanup_closes_all() {
    let sessions = TerminalSessions::default();
    let (sender, events) = mpsc::channel();
    let sender = Arc::new(Mutex::new(sender));
    let ids: Vec<_> = (0..3).map(|_| uuid::Uuid::new_v4().to_string()).collect();
    for (index, id) in ids.iter().enumerate() {
        let sender = sender.clone();
        let window = if index == 2 { "other" } else { "main" };
        sessions
            .start(
                window,
                id,
                &quick_shell(),
                &std::env::temp_dir(),
                80,
                24,
                move |event| {
                    if matches!(event, TerminalEvent::Exit { .. }) {
                        let _ = lock(&sender).send(event);
                    }
                },
            )
            .unwrap();
    }
    sessions.close("main", &ids[0]).join().unwrap();
    assert!(events.recv_timeout(Duration::from_secs(10)).is_ok());
    sessions.close_window("main");
    assert!(events.recv_timeout(Duration::from_secs(10)).is_ok());
    assert!(sessions.write("other", &ids[2], "x").is_ok());
    sessions.close_all();
    assert!(events.recv_timeout(Duration::from_secs(10)).is_ok());
    assert!(lock(&sessions.sessions).is_empty());
}

/// Every real shell of this computer that can report its folder does, at the start and after
/// `cd`, through the same pseudoterminal the app uses.
#[test]
fn shells_report_their_folder_with_each_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("first-folder");
    std::fs::create_dir_all(first.join("second-folder")).unwrap();
    let (shells, _) = available_shells();
    let mut checked = 0;
    for mut shell in shells {
        if powershell(&shell.id) {
            shell.args.extend(prompt_args(REPORT_FOLDER));
        } else if let Some(variable) = folder_env(&shell.id) {
            shell.env.push(variable);
        } else {
            continue;
        }
        checked += 1;
        let sessions = TerminalSessions::default();
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, events) = mpsc::channel();
        let sender = Mutex::new(sender);
        sessions
            .start("main", &id, &shell, &first, 200, 24, move |event| {
                let _ = lock(&sender).send(event);
            })
            .unwrap();
        // The report's own text: the folder's name right before its closing quote or escape.
        let reported = |text: &str, name: &str| {
            text.split("\x1b]9;9;").skip(1).any(|rest| {
                let end = rest.find(['\x1b', '\x07']).unwrap_or(rest.len());
                rest[..end].trim_matches('"').ends_with(name)
            })
        };
        // The shell's line editor asks where the cursor is (`ESC[6n`) and waits for the answer,
        // on Windows at the start and on Linux before each prompt and typed line; the
        // terminal view gives it, so the test answers every question it has not answered yet.
        let (seen, answered) = (RefCell::new(String::new()), Cell::new(0));
        let wait_for = |name: &str| {
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                let asked = seen.borrow().matches("\x1b[6n").count();
                for _ in answered.get()..asked {
                    sessions.write("main", &id, "\x1b[1;1R").unwrap();
                }
                answered.set(asked);
                if reported(&seen.borrow(), name) || Instant::now() >= deadline {
                    break;
                }
                if let Ok(TerminalEvent::Data { data }) =
                    events.recv_timeout(Duration::from_millis(200))
                {
                    seen.borrow_mut().push_str(&data);
                }
            }
            let text = seen.borrow().clone();
            assert!(reported(&text, name), "{}: {text:?}", shell.name);
        };
        wait_for("first-folder");
        sessions.write("main", &id, "cd second-folder\r").unwrap();
        wait_for("second-folder");
        sessions.close("main", &id).join().unwrap();
    }
    assert!(checked > 0);
}
