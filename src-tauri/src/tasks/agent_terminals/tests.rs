use super::*;
use serde_json::json;

#[test]
fn the_prompt_is_never_read_as_an_option() {
    let options = AgentOptions {
        model: Some("opus".into()),
        effort: Some("high".into()),
        profile: None,
        folder: false,
    };
    let args = claude_args("id", true, &options, Some("--help"));
    assert_eq!(args[..2], ["--session-id", "id"]);
    assert_eq!(args[args.len() - 2..], ["--", "--help"]);
    let args = claude_args("id", false, &options, None);
    assert_eq!(args[..2], ["--resume", "id"]);
    assert!(!args.contains(&"--".to_owned()));

    let args = codex_args(Some("id"), &options, Some("-c x=1"));
    assert_eq!(args[0], "resume");
    assert_eq!(args[args.len() - 3..], ["--", "id", "-c x=1"]);
    assert!(args.contains(&"model_reasoning_effort=\"high\"".to_owned()));
    let args = codex_args(None, &options, Some("Task"));
    assert_eq!(args[0], "--sandbox");
    assert_eq!(args[args.len() - 2..], ["--", "Task"]);
}

#[test]
fn claude_turns_are_read_from_its_conversation() {
    let said = json!({"type":"assistant","message":{"content":[
            {"type":"thinking","thinking":"…"},{"type":"text","text":"Done"}]}});
    assert_eq!(claude_turn(&said), Some(Turn::Said("Done".into())));
    let tool = json!({"type":"assistant","message":{"content":[{"type":"tool_use"}]}});
    assert_eq!(claude_turn(&tool), Some(Turn::Working));
    let subagent = json!({"type":"assistant","isSidechain":true,"message":{"content":"x"}});
    assert_eq!(claude_turn(&subagent), None);
    let stopped = json!({"type":"user","message":{"content":[
            {"type":"text","text":"[Request interrupted by user for tool use]"}]}});
    assert_eq!(claude_turn(&stopped), Some(Turn::Interrupted));
    let end = json!({"type":"system","subtype":"turn_duration","durationMs":5});
    assert_eq!(
        claude_turn(&end),
        Some(Turn::Ended {
            ok: true,
            answer: None
        })
    );
    assert_eq!(
        claude_turn(&json!({"type":"system","subtype":"away_summary"})),
        None
    );
}

#[test]
fn codex_turns_are_read_from_its_conversation() {
    let event = |payload: Value| codex_turn(&json!({"type":"event_msg","payload":payload}));
    assert_eq!(event(json!({"type":"task_started"})), Some(Turn::Working));
    assert_eq!(
        event(json!({"type":"task_complete","error":null,"last_agent_message":"Done"})),
        Some(Turn::Ended {
            ok: true,
            answer: Some("Done".into())
        })
    );
    assert_eq!(
        event(json!({"type":"turn_aborted"})),
        Some(Turn::Interrupted)
    );
    assert_eq!(
        codex_turn(&json!({"type":"response_item","payload":{"type":"task_complete"}})),
        None
    );
}

#[test]
fn conversation_files_are_found_and_read_by_whole_lines() {
    let home = tempfile::tempdir().unwrap();
    let id = "01a284ab-647c-7560-a4d1-d89ff0c3aaaa";
    let day = home.path().join("sessions/2026/12/17");
    fs::create_dir_all(&day).unwrap();
    let file = day.join(format!("rollout-2026-12-17T10-00-00-{id}.jsonl"));
    let folder = home.path().join("work").to_string_lossy().into_owned();
    let meta = json!({"type":"session_meta","payload":{"id":id,"cwd":folder}});
    fs::write(&file, format!("{meta}\n{{\"type\":\"ev")).unwrap();
    assert_eq!(codex_file(home.path(), id), Some(file.clone()));
    assert_eq!(codex_started_in(&file, &folder).as_deref(), Some(id));
    assert_eq!(codex_started_in(&file, "elsewhere"), None);

    let mut tail = Tail::new(file.clone(), false);
    assert_eq!(tail.lines().len(), 1);
    use std::io::Write;
    let mut more = fs::OpenOptions::new().append(true).open(&file).unwrap();
    more.write_all(b"ent_msg\"}\n").unwrap();
    assert_eq!(tail.lines(), vec![json!({"type":"event_msg"})]);
    assert!(tail.lines().is_empty());

    let project = home.path().join("projects/some-project");
    fs::create_dir_all(&project).unwrap();
    assert_eq!(claude_file(home.path(), id), None);
    fs::write(project.join(format!("{id}.jsonl")), "").unwrap();
    assert!(claude_file(home.path(), id).is_some());
}

#[test]
fn a_pasted_instruction_cannot_leave_the_paste() {
    assert_eq!(
        pasted("a\r\nb\x1b[201~\x03c"),
        "\x1b[200~a\nb[201~c\x1b[201~"
    );
}

#[test]
fn kept_output_is_bounded_and_cut_between_characters() {
    let mut output = Output::default();
    for _ in 0..3 {
        output.add(&"ğ".repeat(KEPT_OUTPUT / 2));
    }
    assert!(output.text.len() <= KEPT_OUTPUT * 5 / 4);
    assert!(output.text.chars().all(|c| c == 'ğ'));
}
