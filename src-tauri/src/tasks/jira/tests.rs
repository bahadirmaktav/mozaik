use super::*;
use serde_json::json;

#[test]
fn jira_origins_and_issue_keys_reject_credentials_and_path_tricks() {
    assert_eq!(
        valid_origin("https://jira.example.com/").unwrap(),
        "https://jira.example.com"
    );
    assert!(valid_origin("https://user:token@jira.example.com").is_err());
    assert_eq!(issue_key("MOZ-123").unwrap(), "MOZ-123");
    assert!(issue_key("../MOZ-1").is_err());
    assert_eq!(key_query(" moz-12 ").as_deref(), Some("MOZ-12"));
    for not_a_key in ["MOZ", "12-3", "MOZ-", "MOZ-1a", "fix the-bug", "A\"-1"] {
        assert_eq!(key_query(not_a_key), None, "{not_a_key}");
    }
}

#[test]
fn issues_keep_jira_fields_with_markdown_and_a_priority_level() {
    let issue = parse_issue(
            "https://jira.example.com",
            &json!({"key":"MOZ-7","fields":{"summary":"Fix it","description":"h2. Why\n*now*",
                "labels":["backend",7,"ui"],"updated":"2026-11-30T10:00:00.000+0000",
                "priority":{"id":"2","name":"Critical"},
                "status":{"id":"10001","name":"In Review","statusCategory":{"key":"indeterminate"}}}}),
        )
        .unwrap();
    assert_eq!(issue.jira.url, "https://jira.example.com/browse/MOZ-7");
    assert_eq!(issue.summary, "Fix it");
    assert_eq!(issue.jira.description_markdown, "## Why\n**now**");
    assert_eq!(issue.jira.status_name, "In Review");
    assert_eq!(issue.jira.priority_name, "Critical");
    assert_eq!(issue.priority, Priority::High);
    assert_eq!(issue.jira.updated, "2026-11-30T10:00:00.000+0000");
    assert_eq!(issue.labels, ["backend", "ui"]);
    let bare = parse_issue(
        "https://j",
        &json!({"key":"A-1","fields":{"summary":"x","description":null}}),
    )
    .unwrap();
    assert_eq!(bare.jira.description_markdown, "");
    assert_eq!(bare.priority, Priority::Medium);
    assert!(parse_issue("https://j", &json!({"key":"../A","fields":{"summary":"x"}})).is_none());
    assert_eq!(priority(" Trivial "), Priority::Low);
    assert_eq!(priority("Major"), Priority::Medium);
}

#[test]
fn searches_quote_the_users_text_and_keep_to_their_open_issues() {
    assert_eq!(
        search_jql("  "),
        "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC"
    );
    assert_eq!(
        search_jql("login \"bug\" (crash) OR x = y"),
        "assignee = currentUser() AND resolution = Unresolved AND text ~ \"login bug crash OR x = y\" ORDER BY updated DESC"
    );
    assert_eq!(
        search_jql("\\\"\""),
        "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC"
    );
    let result = parse_result(&json!({"key":"MOZ-1","fields":{"summary":"One",
            "status":{"name":"Open"},"priority":{"name":"High"},"labels":["a"]}}))
    .unwrap();
    assert_eq!(
        result,
        JiraSearchResult {
            key: "MOZ-1".into(),
            summary: "One".into(),
            status_name: "Open".into(),
            priority_name: "High".into(),
            labels: vec!["a".into()],
        }
    );
}

#[test]
fn jira_errors_carry_its_messages() {
    let message = jira_error(
        StatusCode::BAD_REQUEST,
        br#"{"errorMessages":["You must specify a resolution"],"errors":{"labels":"bad"}}"#,
    );
    assert_eq!(
        message,
        "JIRA answered 400 Bad Request: You must specify a resolution; labels: bad"
    );
    assert_eq!(
        jira_error(StatusCode::UNAUTHORIZED, b""),
        "JIRA refused the token (401)"
    );
}

#[test]
fn old_connections_default_to_no_workflow_writes_and_statuses_are_trimmed() {
    let config: Config =
        serde_json::from_value(json!({"origin":"https://jira.example.com"})).unwrap();
    assert!(!config.done_comment);
    assert_eq!(
        (config.in_progress_status, config.done_status),
        (None, None)
    );
    // The one choice an older Mozaik kept becomes a comment (a work log is no longer
    // offered), and is not written. Its work log fields are ignored.
    for (old, comment) in [("comment", true), ("worklog", true), ("none", false)] {
        let config = serde_json::from_value::<Config>(json!({
            "origin":"https://jira.example.com","doneAction":old,
            "doneWorklog":true,"worklogTime":"1h"
        }))
        .unwrap()
        .migrated();
        assert_eq!(config.done_comment, comment);
        assert!(
            serde_json::to_value(&config)
                .unwrap()
                .get("doneAction")
                .is_none()
        );
    }
    assert_eq!(
        valid_status(Some("  Done ".into()), "Done"),
        Ok(Some("Done".into()))
    );
    assert_eq!(valid_status(Some(" ".into()), "Done"), Ok(None));
    assert!(valid_status(Some("x".repeat(101)), "Done").is_err());
}

#[test]
fn statuses_are_listed_once_in_jiras_order() {
    assert_eq!(
        parse_statuses(&json!([
            {"name":"Done","statusCategory":{"key":"done"}},
            {"name":"To Do","statusCategory":{"key":"new"}},
            {"name":"In Progress","statusCategory":{"key":"indeterminate"}},
            {"name":"in progress","statusCategory":{"key":"indeterminate"}},
            {"name":"Code Review","statusCategory":{"key":"indeterminate"}},
            {"name":" "}
        ])),
        ["Done", "To Do", "In Progress", "Code Review"]
    );
}
