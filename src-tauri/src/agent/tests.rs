use super::history::{
    check_title, project_name, summary, title_line, titles, transcript, typed_text,
};
use super::*;

#[test]
fn checks_the_renderers_values() {
    assert!(check_id("agent-3").is_ok());
    assert!(check_id("").is_err());
    assert!(check_id("a b").is_err());
    assert!(check_mode("acceptEdits").is_ok());
    assert!(check_mode("bypassPermissions").is_err());
    assert!(check_session("not-a-uuid").is_err());
    assert_eq!(
        check_session("0F8FAD5B-D9CB-469F-A165-70867728950E").unwrap(),
        "0f8fad5b-d9cb-469f-a165-70867728950e"
    );
}

#[test]
fn builds_claudes_arguments_from_the_choices() {
    let args = chat_args("id", false, "plan", Some("opus"), Some("high"));
    let joined = args.join(" ");
    assert!(joined.contains("--permission-mode plan --session-id id"));
    assert!(joined.ends_with("--model opus --effort high"));
    assert!(
        chat_args("id", true, "default", None, None).ends_with(&["--resume".into(), "id".into()])
    );
}

#[test]
fn cuts_long_tool_results_only() {
    let long = "é".repeat(MAX_RESULT);
    let mut user =
        json!({"type":"user","message":{"content":[{"type":"tool_result","content":long}]}});
    trim_results(&mut user);
    let cut = user
        .pointer("/message/content/0/content")
        .unwrap()
        .as_str()
        .unwrap();
    assert!(cut.len() < MAX_RESULT + 20 && cut.ends_with("(cut)"));
    let mut said = json!({"type":"assistant","message":{"content":[{"type":"text","text":long}]}});
    trim_results(&mut said);
    assert_eq!(
        said.pointer("/message/content/0/text")
            .unwrap()
            .as_str()
            .unwrap()
            .len(),
        long.len()
    );
}

#[test]
fn names_a_folder_as_claude_does() {
    assert_eq!(
        project_name(Path::new(r"C:\Workspace\AppDev\Mozaik\Repos\mozaik")),
        "C--Workspace-AppDev-Mozaik-Repos-mozaik"
    );
    assert_eq!(project_name(Path::new("/home/a/my.app")), "-home-a-my-app");
}

#[test]
fn titles_a_conversation_by_the_first_typed_message() {
    let lines = [
        r#"{"type":"user","isMeta":true,"message":{"content":"<command-name>/login</command-name>"}}"#,
        r#"{"type":"user","cwd":"/w","message":{"content":[{"type":"text","text":"Fix the build\nmore"}]}}"#,
    ];
    let (title, cwd) = summary(lines.iter().map(|line| line.to_string()));
    assert_eq!(title.as_deref(), Some("Fix the build"));
    assert_eq!(cwd.as_deref(), Some("/w"));
    let tool = json!({"type":"user","message":{"content":[{"type":"tool_result","content":"x"}]}});
    assert_eq!(typed_text(&tool), None);
}

#[test]
fn shows_the_main_conversation_again() {
    let lines = [
        r#"{"type":"user","message":{"content":"hi"}}"#,
        r#"{"type":"assistant","isSidechain":true,"message":{"content":[]}}"#,
        r#"{"type":"summary","summary":"x"}"#,
        r#"not json"#,
        r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}"#,
    ];
    let kept = transcript(lines.iter().map(|line| line.to_string()));
    assert_eq!(kept.len(), 2);
    assert_eq!(kept[1]["type"], "assistant");
}

#[test]
fn takes_the_users_name_before_claudes_title() {
    let lines = [
        r#"{"type":"ai-title","aiTitle":"Old title","sessionId":"x"}"#,
        r#"{"type":"user","message":{"content":"mentions -title\" in text"}}"#,
        r#"{"type":"custom-title","customTitle":"Release work","sessionId":"x"}"#,
        r#"{"type":"ai-title","aiTitle":"Newer title","sessionId":"x"}"#,
    ];
    let (custom, generated) = titles(lines.iter().map(|line| line.to_string()));
    assert_eq!(custom.as_deref(), Some("Release work"));
    assert_eq!(generated.as_deref(), Some("Newer title"));
}

#[test]
fn names_a_conversation_as_claudes_rename_does() {
    assert!(check_title("  ").is_err());
    assert!(check_title("two\nlines").is_err());
    assert!(check_title(&"x".repeat(201)).is_err());
    assert_eq!(check_title(" Release ").unwrap(), "Release");
    let line = title_line("id-1", "Say \"hi\"");
    assert!(line.ends_with('\n'));
    let value: Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(value["type"], "custom-title");
    assert_eq!(value["customTitle"], "Say \"hi\"");
    assert_eq!(value["sessionId"], "id-1");
}

#[test]
fn maps_the_modes_to_codexs_policy_and_sandbox() {
    assert_eq!(codex::policy("default")["approvalPolicy"], "untrusted");
    assert_eq!(codex::policy("plan")["sandbox"], "read-only");
    assert_eq!(codex::policy("auto")["approvalsReviewer"], "auto_review");
    assert_eq!(codex::request_key(&json!(7)), "7");
    assert_eq!(codex::request_key(&json!("a")), "a");
}

#[test]
fn keeps_every_session_in_its_place() {
    use super::recents::{opened, recent, remembered, tidy_title, titles};
    let list = vec![recent("a", "A"), recent("b", "B")];
    let list = remembered(list, recent("b", "B2"), true, Some(true));
    assert_eq!(titles(&list), ["A", "B2"]);
    let list = remembered(list, recent("a", "A2"), false, None);
    assert_eq!(titles(&list), ["A2", "B2"]);
    // Used again without saying, it stays open; closed, it stays in the list.
    let list = remembered(list, recent("b", "B2"), true, None);
    assert_eq!(opened(&list), [false, true]);
    let list = remembered(list, recent("b", "B2"), false, Some(false));
    assert_eq!(opened(&list), [false, false]);
    let list = remembered(list, recent("c", "C"), false, None);
    assert_eq!(titles(&list), ["A2", "B2", "C"]);
    assert_eq!(tidy_title("  first\nsecond"), "first");
    assert_eq!(tidy_title(" \t "), "Untitled conversation");
}

#[test]
fn a_new_session_is_the_last_of_its_folder() {
    use super::recents::{grouped, recent_in, remembered, titles};
    // A list ordered by last use, as it was written before.
    let list = grouped(vec![
        recent_in("/w", "w1", 9),
        recent_in("/a", "a1", 8),
        recent_in("/w", "w2", 7),
    ]);
    assert_eq!(titles(&list), ["w1", "w2", "a1"]);
    let list = remembered(list, recent_in("/w", "w3", 10), true, None);
    let list = remembered(list, recent_in("/n", "n1", 11), true, None);
    assert_eq!(titles(&list), ["w1", "w2", "w3", "a1", "n1"]);

    // A full list loses the one used longest ago, wherever it is.
    let full = (0..200u64)
        .map(|i| recent_in("/w", &format!("s{i}"), if i == 50 { 1 } else { i + 2 }))
        .collect();
    let list = remembered(full, recent_in("/w", "new", 999), true, None);
    assert_eq!(list.len(), 200);
    assert!(!titles(&list).contains(&"s50"));
    assert_eq!(titles(&list).last(), Some(&"new"));
}

#[test]
fn sends_pasted_pictures_as_each_agent_takes_them() {
    let png = Picture {
        media_type: "image/png".into(),
        data: "iVBORw0KGgo=".into(),
    };
    assert!(check_pictures(std::slice::from_ref(&png)).is_ok());
    let svg = Picture {
        media_type: "image/svg+xml".into(),
        ..png.clone()
    };
    assert!(check_pictures(&[svg]).is_err());
    let bad = Picture {
        data: "not base64!".into(),
        ..png.clone()
    };
    assert!(check_pictures(&[bad]).is_err());
    assert!(check_pictures(&vec![png.clone(); 9]).is_err());

    let claude = claude::message("What is this?", std::slice::from_ref(&png));
    assert_eq!(
        claude
            .pointer("/message/content/0/source/media_type")
            .unwrap(),
        "image/png"
    );
    assert_eq!(
        claude.pointer("/message/content/1/text").unwrap(),
        "What is this?"
    );
    let codex = codex::input("", &[png]);
    assert_eq!(codex.as_array().unwrap().len(), 1);
    assert_eq!(codex[0]["url"], "data:image/png;base64,iVBORw0KGgo=");
    // A picture in a line is never cut.
    let mut line = json!({"type":"user","message":{"content":[{"type":"image","source":{"data":"A".repeat(MAX_RESULT + 10)}}]}});
    trim_results(&mut line);
    assert_eq!(
        line.pointer("/message/content/0/source/data")
            .unwrap()
            .as_str()
            .unwrap()
            .len(),
        MAX_RESULT + 10
    );
}

#[test]
fn runs_only_the_commands_codexs_protocol_has() {
    let compact = codex::command_request("t", "compact", "mozaik-command-1").unwrap();
    assert_eq!(compact["method"], "thread/compact/start");
    let review = codex::command_request("t", "review", "mozaik-command-2").unwrap();
    assert_eq!(review["params"]["target"]["type"], "uncommittedChanges");
    assert!(codex::command_request("t", "shell", "x").is_none());
}

#[test]
fn opencode_sessions_modes_and_parts() {
    use super::opencode::{parts, permissions};
    assert_eq!(
        check_session("ses_d32202443ffePTQXYGrti1lycq").unwrap(),
        "ses_d32202443ffePTQXYGrti1lycq"
    );
    for bad in ["ses_", "ses_a/b", "ses_../x", "ses_a b"] {
        assert!(check_session(bad).is_err(), "{bad}");
    }
    assert_eq!(permissions("default")["bash"], "ask");
    assert_eq!(permissions("plan")["edit"], "deny");
    assert_eq!(permissions("auto")["edit"], "allow");
    let picture = Picture {
        media_type: "image/png".into(),
        data: "iVBORw0KGgo=".into(),
    };
    let sent = parts("What is this?", std::slice::from_ref(&picture));
    assert_eq!(sent[0], json!({"type":"text","text":"What is this?"}));
    assert_eq!(sent[1]["url"], "data:image/png;base64,iVBORw0KGgo=");
    assert_eq!(parts("", &[picture]).len(), 1);
}

#[test]
fn reads_claudes_default_model_and_effort() {
    use super::recents::claude_defaults;
    let settings = json!({
        "model": "claude-opus-5-5",
        "effortLevel": "high",
        "modelSettings": {"claude-opus-5-5": {"effortLevel": "medium"}}
    });
    let found = serde_json::to_value(claude_defaults(&settings)).unwrap();
    assert_eq!(found, json!({"model":"claude-opus-5-5","effort":"medium"}));
    let found = serde_json::to_value(claude_defaults(&json!({"effortLevel":"low"}))).unwrap();
    assert_eq!(found, json!({"model":null,"effort":"low"}));
    let found = serde_json::to_value(claude_defaults(&json!({"model":"a\nb"}))).unwrap();
    assert_eq!(found["model"], Value::Null);
}

#[test]
fn builds_claudes_control_requests_only_for_a_named_server() {
    use claude::{Control, control_for};
    let toggle = control_for("mozaik-mcp-change", Control::McpDisable, Some("serena")).unwrap();
    assert_eq!(
        toggle["request"],
        json!({"subtype":"mcp_toggle","serverName":"serena","enabled":false})
    );
    assert_eq!(toggle["request_id"], "mozaik-mcp-change");
    let status = control_for("mozaik-mcp-status", Control::McpStatus, None).unwrap();
    assert_eq!(status["request"], json!({"subtype":"mcp_status"}));
    assert!(control_for("x", Control::McpReconnect, None).is_err());
    assert!(control_for("x", Control::McpEnable, Some("a\nb")).is_err());
    assert!(control_for("x", Control::McpEnable, Some(&"a".repeat(300))).is_err());
}

#[test]
fn reads_a_profiles_account_from_claudes_auth_status() {
    let account = auth::account(
        ".claude2",
        r#"{"loggedIn":true,"authMethod":"claude.ai","email":"a@b.c","subscriptionType":"pro"}"#,
    );
    assert!(account.logged_in);
    assert_eq!(account.email.as_deref(), Some("a@b.c"));
    assert_eq!(account.plan.as_deref(), Some("pro"));
    let out = auth::account(".claude", r#"{"loggedIn":false,"authMethod":"none"}"#);
    assert!(!out.logged_in);
    assert_eq!(out.email, None);
    assert!(!auth::account(".claude", "not json").logged_in);
}

#[test]
fn reads_a_folders_branch_from_its_repository() {
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    let inner = repo.join("src/deep");
    fs::create_dir_all(&inner).unwrap();
    fs::create_dir_all(repo.join(".git/worktrees/fix")).unwrap();
    let head = |file: &str, text: &str| fs::write(repo.join(".git").join(file), text).unwrap();
    head("HEAD", "ref: refs/heads/feat/agent\n");
    assert_eq!(branch::branch(&repo).as_deref(), Some("feat/agent"));
    assert_eq!(branch::branch(&inner).as_deref(), Some("feat/agent"));
    // A detached commit by its short id.
    head("HEAD", "0123456789abcdef0123456789abcdef01234567\n");
    assert_eq!(branch::branch(&repo).as_deref(), Some("0123456"));
    head("HEAD", "ref: refs/heads/.invalid\n");
    assert_eq!(branch::branch(&repo), None);
    // A worktree's `.git` is a file that names its folder, here by a relative path.
    let tree = dir.path().join("tree");
    fs::create_dir(&tree).unwrap();
    fs::write(tree.join(".git"), "gitdir: ../repo/.git/worktrees/fix\n").unwrap();
    head("worktrees/fix/HEAD", "ref: refs/heads/fix\n");
    assert_eq!(branch::branch(&tree).as_deref(), Some("fix"));
}
