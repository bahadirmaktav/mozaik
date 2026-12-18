use super::*;

fn store() -> (tempfile::TempDir, Tasks) {
    let directory = tempfile::tempdir().unwrap();
    let tasks = Tasks::new(directory.path().to_path_buf());
    (directory, tasks)
}
fn titles(document: &Document, status: Status) -> Vec<String> {
    document
        .ordered(status)
        .iter()
        .map(|id| {
            document
                .tasks
                .iter()
                .find(|t| &t.id == id)
                .unwrap()
                .title
                .clone()
        })
        .collect()
}
fn id(document: &Document, title: &str) -> String {
    document
        .tasks
        .iter()
        .find(|t| t.title == title)
        .unwrap()
        .id
        .clone()
}
fn labels(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| n.to_string()).collect()
}

#[test]
fn labels_are_trimmed_unique_and_validated() {
    let (_dir, tasks) = store();
    let document = tasks.snapshot().unwrap();
    assert!(document.tasks.is_empty());
    assert_eq!(document.preferences.selection, Selection::All);
    let (document, _) = tasks
        .update(|d| d.create_task(&labels(&[" Work ", "Work", "work"]), Status::Todo, "t"))
        .unwrap();
    assert_eq!(document.tasks[0].labels, ["Work", "work"], "case is kept");
    for bad in [
        labels(&[""]),
        labels(&["  "]),
        labels(&["a\nb"]),
        vec!["x".repeat(81)],
        (0..51).map(|n| n.to_string()).collect(),
    ] {
        assert!(
            tasks
                .update(move |d| d.create_task(&bad, Status::Todo, "x"))
                .is_err()
        );
    }
    let t = document.tasks[0].id.clone();
    let (document, _) = tasks
        .update(move |d| {
            d.update_task(
                &t,
                TaskPatch {
                    labels: Some(labels(&["Home"])),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(document.tasks[0].labels, ["Home"]);
}

#[test]
fn agent_settings_are_kept_per_label_and_survive_a_reload() {
    let (_dir, tasks) = store();
    let defaults = AgentDefaults {
        mode: "local".into(),
        provider: "claude".into(),
        repository: Some("C:/repo".into()),
        branch: Some("feature/{task}".into()),
        ..Default::default()
    };
    let kept = defaults.clone();
    let (document, _) = tasks
        .update(move |d| d.remember_agent(labels(&["Work", " ", "Home"]), kept))
        .unwrap();
    let map = &document.preferences.agent_defaults;
    assert_eq!(map.keys().collect::<Vec<_>>(), ["Home", "Work"]);
    assert_eq!(map["Work"], defaults);
    assert_eq!(
        tasks.snapshot().unwrap().preferences.agent_defaults["Home"],
        defaults
    );
    let bad = AgentDefaults {
        provider: "sh".into(),
        ..defaults
    };
    assert!(
        tasks
            .update(move |d| d.remember_agent(labels(&["Work"]), bad))
            .is_err()
    );
}

#[test]
fn a_selected_label_must_exist_and_falls_back_to_all() {
    let (_dir, tasks) = store();
    let (document, _) = tasks
        .update(|d| d.create_task(&labels(&["Work"]), Status::Todo, "t"))
        .unwrap();
    assert!(
        tasks
            .update(|d| d.select(Selection::Label("Home".into())))
            .is_err()
    );
    let (selected, _) = tasks
        .update(|d| d.select(Selection::Label("Work".into())))
        .unwrap();
    assert_eq!(
        selected.preferences.selection,
        Selection::Label("Work".into())
    );
    // The last task with the label loses it: the next load shows All.
    let t = document.tasks[0].id.clone();
    tasks
        .update(move |d| {
            d.update_task(
                &t,
                TaskPatch {
                    labels: Some(Vec::new()),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(
        tasks.snapshot().unwrap().preferences.selection,
        Selection::All
    );
    let (document, _) = tasks.update(|d| d.select(Selection::Unlabeled)).unwrap();
    assert_eq!(document.preferences.selection, Selection::Unlabeled);
}

#[test]
fn tasks_append_with_medium_priority_and_need_a_title() {
    let (_dir, tasks) = store();
    for title in ["one", "two", "three"] {
        tasks
            .update(|d| d.create_task(&[], Status::Todo, title))
            .unwrap();
    }
    let (document, _) = tasks
        .update(|d| d.create_task(&[], Status::Done, "  done  "))
        .unwrap();
    assert_eq!(titles(&document, Status::Todo), ["one", "two", "three"]);
    assert!(
        document
            .tasks
            .iter()
            .all(|t| t.priority == Priority::Medium)
    );
    assert_eq!(titles(&document, Status::Done), ["done"]);
    assert!(
        tasks
            .update(|d| d.create_task(&[], Status::Todo, "  "))
            .is_err()
    );
    let one = id(&document, "one");
    assert!(
        tasks
            .update(|d| d.update_task(
                &one,
                TaskPatch {
                    title: Some(" ".into()),
                    ..Default::default()
                }
            ))
            .is_err()
    );
    let (document, _) = tasks
        .update(|d| {
            d.update_task(
                &one,
                TaskPatch {
                    status: Some(Status::Done),
                    priority: Some(Priority::High),
                    description_markdown: Some("**x**".into()),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(
        titles(&document, Status::Done),
        ["done", "one"],
        "status change appends"
    );
    assert!(document.created_at_ok());
}

#[test]
fn moving_changes_status_and_order_but_never_the_labels() {
    let (_dir, tasks) = store();
    for (label, title) in [("", "a"), ("Work", "b"), ("", "c"), ("Work", "d")] {
        let names = if label.is_empty() {
            Vec::new()
        } else {
            labels(&[label])
        };
        tasks
            .update(move |d| d.create_task(&names, Status::Todo, title))
            .unwrap();
    }
    let document = tasks.snapshot().unwrap();
    let (a, b, d) = (id(&document, "a"), id(&document, "b"), id(&document, "d"));
    // With the Work label selected only b and d are visible: drop d before b.
    let (document, _) = tasks
        .update(|doc| doc.move_task(&d, Status::Todo, Some(&b), None))
        .unwrap();
    assert_eq!(titles(&document, Status::Todo), ["a", "d", "b", "c"]);
    let (document, _) = tasks
        .update(|doc| doc.move_task(&a, Status::InReview, None, None))
        .unwrap();
    assert_eq!(titles(&document, Status::InReview), ["a"]);
    assert_eq!(titles(&document, Status::Todo), ["d", "b", "c"]);
    let (document, _) = tasks
        .update(|doc| doc.move_task(&b, Status::InReview, None, Some(&a)))
        .unwrap();
    assert_eq!(titles(&document, Status::InReview), ["a", "b"]);
    let moved = document.tasks.iter().find(|t| t.id == b).unwrap();
    assert_eq!(moved.labels, ["Work"], "labels are unchanged");
    assert!(
        tasks
            .update(|doc| doc.move_task(&a, Status::Done, Some("gone"), None))
            .is_err(),
        "a stale anchor changes nothing"
    );
    assert_eq!(tasks.snapshot().unwrap(), document);
    let (document, _) = tasks.update(move |d| d.delete_task(&a)).unwrap();
    assert_eq!(document.tasks.len(), 3);
}

#[test]
fn clear_done_deletes_only_confirmed_tasks_still_done() {
    let (_dir, tasks) = store();
    for (status, title) in [
        (Status::Done, "a"),
        (Status::Done, "b"),
        (Status::Done, "c"),
        (Status::Todo, "d"),
    ] {
        tasks
            .update(move |d| d.create_task(&[], status, title))
            .unwrap();
    }
    let document = tasks.snapshot().unwrap();
    let (a, b, d) = (id(&document, "a"), id(&document, "b"), id(&document, "d"));
    // b was reopened after the user confirmed; c was not confirmed.
    let reopened = b.clone();
    tasks
        .update(move |doc| doc.move_task(&reopened, Status::Todo, None, None))
        .unwrap();
    let ids = vec![a, b, d, "gone".into()];
    let (document, cleared) = tasks.update(move |doc| Ok(doc.clear_done(&ids))).unwrap();
    assert_eq!(cleared, 1);
    assert_eq!(titles(&document, Status::Done), ["c"]);
    assert_eq!(titles(&document, Status::Todo), ["d", "b"]);
}

#[test]
fn documents_round_trip_and_bad_files_are_never_overwritten() {
    let (dir, tasks) = store();
    tasks
        .update(|d| d.create_task(&[], Status::InReview, "kept"))
        .unwrap();
    let saved = tasks.snapshot().unwrap();
    assert_eq!(saved.schema_version, 3);
    assert_eq!(
        Tasks::new(dir.path().to_path_buf()).snapshot().unwrap(),
        saved
    );
    let file = dir.path().join("tasks.json");
    assert!(fs::read_to_string(&file).unwrap().contains("\"in_review\""));
    // A temporary file left by an interrupted save is ignored.
    fs::write(dir.path().join(".tmpABC123"), b"{\"partial").unwrap();
    assert_eq!(tasks.snapshot().unwrap(), saved);

    for bad in [
        b"{\"schemaVersion\":3,\"tasks\":[".as_slice(),
        b"{\"tasks\":[]}",
        b"{\"schemaVersion\":3,\"revision\":1,\"tasks\":[{\"id\":\"x\"}],\"preferences\":{}}",
        b"{\"schemaVersion\":1,\"tasks\":[]}",
        b"{\"schemaVersion\":4,\"tasks\":[]}",
    ] {
        fs::write(&file, bad).unwrap();
        let error = tasks.snapshot().unwrap_err();
        assert!(error.contains("left unchanged"), "{error}");
        assert!(
            tasks
                .update(|d| d.create_task(&[], Status::Todo, "New"))
                .is_err()
        );
        assert_eq!(fs::read(&file).unwrap(), bad);
    }
    assert!(tasks.snapshot().unwrap_err().contains("newer Mozaik"));
}

#[test]
fn version_1_lists_become_labels_and_the_old_file_is_kept() {
    let (dir, tasks) = store();
    let v1 = br#"{"schemaVersion":1,"revision":4,
            "lists":[{"id":"inbox","name":"Inbox","system":true},{"id":"l","name":"Work","system":false}],
            "tasks":[
              {"id":"a","listId":"l","title":"a","descriptionMarkdown":"","status":"in_progress",
               "priority":"high","orderKey":3,"createdAt":"","updatedAt":""},
              {"id":"b","listId":"inbox","title":"b","descriptionMarkdown":"","status":"todo",
               "priority":"low","orderKey":0,"createdAt":"","updatedAt":""},
              {"id":"c","listId":"gone","title":"c","descriptionMarkdown":"","status":"todo",
               "priority":"low","orderKey":1,"createdAt":"","updatedAt":""}],
            "preferences":{"selectedListId":"l"}}"#;
    let file = dir.path().join("tasks.json");
    fs::write(&file, v1).unwrap();
    let document = tasks.snapshot().unwrap();
    assert_eq!(document.schema_version, 3);
    let labels: Vec<_> = document.tasks.iter().map(|t| t.labels.clone()).collect();
    assert_eq!(labels, [vec!["Work".to_string()], vec![], vec![]]);
    assert_eq!(
        document.preferences.selection,
        Selection::Label("Work".into())
    );
    assert_eq!(fs::read(&file).unwrap(), v1, "reading changes nothing");

    let (document, _) = tasks.update(|_| Ok(())).unwrap();
    assert_eq!(document.revision, 5);
    assert_eq!(fs::read(dir.path().join("tasks-v1.json")).unwrap(), v1);
    let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved["schemaVersion"], 3);
    assert!(saved.get("lists").is_none() && saved["tasks"][0].get("listId").is_none());

    // The Inbox selected becomes No label.
    fs::write(
        &file,
        br#"{"schemaVersion":1,"lists":[],"tasks":[],"preferences":{"selectedListId":"inbox"}}"#,
    )
    .unwrap();
    assert_eq!(
        tasks.snapshot().unwrap().preferences.selection,
        Selection::Unlabeled
    );
    tasks.update(|_| Ok(())).unwrap();
    assert_eq!(
        fs::read(dir.path().join("tasks-v1.json")).unwrap(),
        v1,
        "the first backup is kept"
    );
}

#[test]
fn version_2_drops_the_mirrored_jira_board_but_keeps_agent_work() {
    let (dir, tasks) = store();
    let worked = "0b6c1c1e-8f4e-4a43-9a52-4d5f0c1f2a01";
    let mirrored = "0b6c1c1e-8f4e-4a43-9a52-4d5f0c1f2a02";
    let agents = dir.path().join("task-agents");
    fs::create_dir_all(&agents).unwrap();
    fs::write(agents.join(format!("{worked}.json")), b"{}").unwrap();
    let v2 = format!(
        r#"{{"schemaVersion":2,"revision":7,
            "tasks":[
              {{"id":"local","labels":["Work"],"title":"local","descriptionMarkdown":"mine",
               "status":"in_progress","priority":"high","orderKey":4,"createdAt":"","updatedAt":""}},
              {{"id":"{worked}","labels":["backend"],"title":"Worked","descriptionMarkdown":"JIRA text",
               "status":"in_progress","priority":"medium","orderKey":0,"createdAt":"","updatedAt":"",
               "jira":{{"origin":"https://j","key":"MOZ-1","url":"https://j/browse/MOZ-1",
                 "statusId":"3","statusName":"In Progress","priorityId":"2","priorityName":"High",
                 "descriptionWiki":"JIRA *text*","updated":"u","onBoard":true,
                 "timeTracking":{{"timeSpent":"1h"}}}}}},
              {{"id":"{mirrored}","labels":[],"title":"Mirrored","descriptionMarkdown":"",
               "status":"todo","priority":"medium","orderKey":1,"createdAt":"","updatedAt":"",
               "jira":{{"origin":"https://j","key":"MOZ-2","url":"https://j/browse/MOZ-2"}}}}],
            "preferences":{{"selection":{{"kind":"label","name":"Work"}},
              "jiraSelection":{{"kind":"all"}},"mode":"jira"}},
            "jiraBoard":{{"origin":"https://j","boardId":7,"columns":[],"priorities":[],"refreshedAt":""}}}}"#
    );
    let file = dir.path().join("tasks.json");
    fs::write(&file, &v2).unwrap();
    let document = tasks.snapshot().unwrap();
    assert_eq!(document.tasks.len(), 2, "the mirrored copy goes");
    assert_eq!(titles(&document, Status::InProgress), ["local", "Worked"]);
    let kept = document.tasks.iter().find(|t| t.id == worked).unwrap();
    assert_eq!(
        kept.description_markdown, "",
        "JIRA's description is the issue's"
    );
    assert_eq!(kept.labels, ["backend"]);
    let jira = kept.jira.as_ref().unwrap();
    assert_eq!(jira.description_markdown, "JIRA text");
    assert_eq!(
        (jira.key.as_str(), jira.status_name.as_str()),
        ("MOZ-1", "In Progress")
    );
    assert!(!jira.missing);
    assert_eq!(
        document.preferences.selection,
        Selection::Label("Work".into())
    );

    tasks.update(|_| Ok(())).unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join("tasks-v2.json")).unwrap(),
        v2
    );
    let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved["schemaVersion"], 3);
    assert!(saved.get("jiraBoard").is_none());
    assert!(saved["preferences"].get("mode").is_none());
    assert!(saved["tasks"][1]["jira"].get("timeTracking").is_none());
}

fn issue(key: &str, summary: &str) -> ImportedIssue {
    ImportedIssue {
        jira: JiraIssue {
            origin: "https://jira.example.com".into(),
            key: key.into(),
            url: format!("https://jira.example.com/browse/{key}"),
            description_markdown: format!("About {key}"),
            status_name: "Open".into(),
            priority_name: "Major".into(),
            updated: "1".into(),
            missing: false,
        },
        summary: summary.into(),
        labels: Vec::new(),
        priority: Priority::Medium,
    }
}
fn task<'a>(document: &'a Document, id: &str) -> &'a Task {
    document.tasks.iter().find(|t| t.id == id).unwrap()
}

#[test]
fn jira_issues_are_added_once_and_only_their_prompt_and_column_change() {
    let (_dir, tasks) = store();
    tasks
        .update(|d| d.create_task(&[], Status::Todo, "local"))
        .unwrap();
    let (document, one) = tasks
        .update(|d| {
            d.add_jira_issue(
                ImportedIssue {
                    labels: labels(&["backend", "", "backend"]),
                    priority: Priority::High,
                    ..issue("MOZ-1", "One")
                },
                Status::Todo,
            )
        })
        .unwrap();
    assert_eq!(titles(&document, Status::Todo), ["local", "One"]);
    let added = task(&document, &one);
    assert_eq!(added.labels, ["backend"]);
    assert_eq!(added.priority, Priority::High);
    assert_eq!(added.description_markdown, "");
    assert_eq!(
        added.jira.as_ref().unwrap().description_markdown,
        "About MOZ-1"
    );
    let error = tasks
        .update(|d| d.add_jira_issue(issue("MOZ-1", "Again"), Status::Done))
        .unwrap_err();
    assert!(error.contains("already on the board"), "{error}");

    for patch in [
        TaskPatch {
            title: Some("Mine".into()),
            ..Default::default()
        },
        TaskPatch {
            priority: Some(Priority::Low),
            ..Default::default()
        },
        TaskPatch {
            labels: Some(Vec::new()),
            ..Default::default()
        },
        TaskPatch {
            description_markdown: Some("Mine".into()),
            ..Default::default()
        },
    ] {
        let t = one.clone();
        let error = tasks.update(move |d| d.update_task(&t, patch)).unwrap_err();
        assert!(error.contains("are JIRA's"), "{error}");
    }
    let t = one.clone();
    let (document, _) = tasks
        .update(move |d| {
            d.update_task(
                &t,
                TaskPatch {
                    status: Some(Status::InReview),
                    agent_prompt: Some(Some("Fix it this way".into())),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    let moved = task(&document, &one);
    assert_eq!(
        (moved.status, moved.agent_prompt.as_deref()),
        (Status::InReview, Some("Fix it this way"))
    );
    // `null` forgets the user's prompt; a patch without it keeps it.
    let patch = |json: &str| serde_json::from_str::<TaskPatch>(json).unwrap();
    let t = one.clone();
    let kept = tasks
        .update(move |d| d.update_task(&t, patch(r#"{"status":"in_review"}"#)))
        .unwrap()
        .0;
    assert!(task(&kept, &one).agent_prompt.is_some());
    let t = one.clone();
    let forgot = tasks
        .update(move |d| d.update_task(&t, patch(r#"{"agentPrompt":null}"#)))
        .unwrap()
        .0;
    assert_eq!(task(&forgot, &one).agent_prompt, None);
    let t = one.clone();
    let (document, _) = tasks
        .update(move |d| d.move_task(&t, Status::Done, None, None))
        .unwrap();
    assert_eq!(titles(&document, Status::Done), ["One"]);
    // Clear Done and Delete take JIRA cards off the board like local ones.
    let ids = vec![one.clone()];
    let (document, cleared) = tasks.update(move |d| Ok(d.clear_done(&ids))).unwrap();
    assert_eq!(cleared, 1);
    assert_eq!(document.tasks.len(), 1);
}

#[test]
fn a_refresh_updates_jira_fields_and_marks_missing_issues() {
    let (_dir, tasks) = store();
    let (document, _) = tasks
        .update(|d| {
            d.add_jira_issue(issue("MOZ-1", "One"), Status::InProgress)?;
            d.add_jira_issue(issue("MOZ-2", "Two"), Status::Todo)?;
            d.add_jira_issue(
                ImportedIssue {
                    jira: JiraIssue {
                        origin: "https://other".into(),
                        ..issue("MOZ-3", "Other").jira
                    },
                    ..issue("MOZ-3", "Other")
                },
                Status::Todo,
            )
        })
        .unwrap();
    let one = id(&document, "One");
    let t = one.clone();
    tasks
        .update(move |d| {
            d.update_task(
                &t,
                TaskPatch {
                    agent_prompt: Some(Some("prompt".into())),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    let mut keys = tasks
        .snapshot()
        .unwrap()
        .jira_keys("https://jira.example.com");
    keys.sort();
    assert_eq!(keys, ["MOZ-1", "MOZ-2"]);
    let (document, _) = tasks
        .update(move |d| {
            d.refresh_jira_issues(
                "https://jira.example.com",
                &keys,
                vec![ImportedIssue {
                    labels: labels(&["ui"]),
                    jira: JiraIssue {
                        status_name: "In Review".into(),
                        ..issue("MOZ-1", "").jira
                    },
                    ..issue("MOZ-1", "One renamed")
                }],
            );
            Ok(())
        })
        .unwrap();
    let renamed = task(&document, &one);
    assert_eq!(renamed.title, "One renamed");
    assert_eq!(renamed.labels, ["ui"]);
    assert_eq!(renamed.status, Status::InProgress, "the column is Mozaik's");
    assert_eq!(
        renamed.agent_prompt.as_deref(),
        Some("prompt"),
        "the prompt stays"
    );
    assert_eq!(renamed.jira.as_ref().unwrap().status_name, "In Review");
    let two = document.tasks.iter().find(|t| t.title == "Two").unwrap();
    assert!(two.jira.as_ref().unwrap().missing);
    let other = document.tasks.iter().find(|t| t.title == "Other").unwrap();
    assert!(!other.jira.as_ref().unwrap().missing, "another origin");
}

#[test]
fn agent_work_moves_its_card_but_never_into_or_out_of_done() {
    let (_dir, tasks) = store();
    let (document, _) = tasks
        .update(|d| {
            d.create_task(&[], Status::Todo, "a")?;
            d.create_task(&[], Status::Todo, "b")?;
            d.create_task(&[], Status::Done, "done")
        })
        .unwrap();
    let (a, done) = (id(&document, "a"), id(&document, "done"));
    let (document, moves) = tasks
        .update(|d| {
            Ok([
                d.agent_moved(&a, Status::InProgress),
                d.agent_moved(&a, Status::InProgress),
                d.agent_moved(&done, Status::InProgress),
                d.agent_moved(&done, Status::InReview),
                d.agent_moved("gone", Status::InReview),
                d.agent_moved(&a, Status::Done),
            ])
        })
        .unwrap();
    assert_eq!(moves, [true, false, false, false, false, false]);
    assert_eq!(titles(&document, Status::InProgress), ["a"]);
    assert_eq!(titles(&document, Status::Todo), ["b"]);
    let (document, _) = tasks
        .update(|d| Ok(d.agent_moved(&a, Status::InReview)))
        .unwrap();
    assert_eq!(titles(&document, Status::InReview), ["a"]);
    let (document, _) = tasks
        .update(|d| Ok(d.agent_moved(&a, Status::InProgress)))
        .unwrap();
    assert_eq!(titles(&document, Status::InProgress), ["a"], "a follow-up");
    let t = a.clone();
    let (document, _) = tasks.update(move |d| d.complete_agent_work(&t)).unwrap();
    assert_eq!(titles(&document, Status::Done), ["a", "done"], "on top");
}

#[test]
fn failed_writes_are_reported_and_keep_the_previous_file() {
    let (dir, tasks) = store();
    tasks
        .update(|d| d.create_task(&[], Status::Todo, "kept"))
        .unwrap();
    let file = dir.path().join("tasks.json");
    let before = fs::read(&file).unwrap();
    let mut permissions = fs::metadata(&file).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&file, permissions.clone()).unwrap();
    let error = tasks
        .update(|d| d.create_task(&[], Status::Todo, "lost"))
        .unwrap_err();
    assert!(error.starts_with("Tasks were not saved"), "{error}");
    assert_eq!(fs::read(&file).unwrap(), before);
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(&file, permissions).unwrap();
}

#[test]
fn overlong_jira_text_is_cut_with_a_note() {
    let (_dir, tasks) = store();
    let (document, _) = tasks
        .update(|d| {
            let mut long = issue("MOZ-9", &"y".repeat(MAX_TITLE + 5));
            long.jira.description_markdown = "x".repeat(MAX_DESCRIPTION + 10);
            d.add_jira_issue(long, Status::Todo)
        })
        .unwrap();
    let task = &document.tasks[0];
    assert_eq!(task.title.chars().count(), MAX_TITLE);
    let description = &task.jira.as_ref().unwrap().description_markdown;
    assert_eq!(description.chars().count(), MAX_DESCRIPTION);
    assert!(description.ends_with("the full text is in JIRA._"));
}

#[test]
fn timestamps_are_rfc3339_utc() {
    let stamp = now();
    assert_eq!(stamp.len(), 20, "{stamp}");
    assert!(stamp.ends_with('Z') && stamp.as_bytes()[10] == b'T');
    assert!(stamp.as_str() > "2024-01-01");
}

impl Document {
    fn created_at_ok(&self) -> bool {
        self.tasks
            .iter()
            .all(|t| t.created_at.len() == 20 && t.updated_at >= t.created_at)
    }
}
#[test]
fn agent_work_only_reorders_by_hand_and_a_task_keeps_its_start_choices() {
    let (_dir, tasks) = store();
    let (document, _) = tasks
        .update(|d| {
            d.create_task(&[], Status::Todo, "agent")?;
            d.create_task(&[], Status::Todo, "plain")?;
            d.create_task(&[], Status::Todo, "other")
        })
        .unwrap();
    let (agent, plain, other) = (
        id(&document, "agent"),
        id(&document, "plain"),
        id(&document, "other"),
    );
    // Once the agent stopped, what only changes the column is the user's.
    for (work, status, allowed) in [
        (AgentWork::Settled, Status::InProgress, true),
        (AgentWork::Settled, Status::InReview, true),
        (AgentWork::Settled, Status::Done, false),
        (AgentWork::Stopped, Status::InProgress, true),
        (AgentWork::Stopped, Status::InReview, false),
    ] {
        let t = agent.clone();
        let moved = tasks.update(move |d| d.check_manual_move(&t, status, work));
        assert_eq!(moved.is_ok(), allowed, "{work:?} {status:?}");
    }
    // While it works: no column change by hand, in any direction.
    for status in [Status::InProgress, Status::InReview, Status::Done] {
        let t = agent.clone();
        let error = tasks
            .update(move |d| d.check_manual_move(&t, status, AgentWork::Fixed))
            .unwrap_err();
        assert_eq!(error, AGENT_MOVES);
    }
    // Reordering within its column stays the user's, as every move of a plain task.
    let (t, o) = (agent.clone(), other.clone());
    tasks
        .update(move |d| {
            d.check_manual_move(&t, Status::Todo, AgentWork::Fixed)?;
            d.move_task(&t, Status::Todo, Some(&o), None)
        })
        .unwrap();
    let t = plain.clone();
    tasks
        .update(move |d| {
            d.check_manual_move(&t, Status::Done, AgentWork::None)?;
            d.move_task(&t, Status::Done, None, None)
        })
        .unwrap();
    // The details' Start work choices are kept with the task, and `null` forgets them.
    let patch = |json: &str| serde_json::from_str::<TaskPatch>(json).unwrap();
    let t = agent.clone();
    let (document, _) = tasks
            .update(move |d| {
                d.update_task(
                    &t,
                    patch(
                        r#"{"agentStart":{"mode":"remote","provider":"claude","projectId":7,"targetBranch":"main","branch":"mozaik/agent"}}"#,
                    ),
                )
            })
            .unwrap();
    let start = task(&document, &agent).agent_start.clone().unwrap();
    assert_eq!(
        (
            start.mode.as_str(),
            start.project_id,
            start.branch.as_deref()
        ),
        ("remote", Some(7), Some("mozaik/agent"))
    );
    let t = agent.clone();
    let error = tasks
        .update(move |d| {
            d.update_task(
                &t,
                patch(r#"{"agentStart":{"mode":"ssh","provider":"claude"}}"#),
            )
        })
        .unwrap_err();
    assert_eq!(error, "Unknown agent settings");
    let t = agent.clone();
    let (document, _) = tasks
        .update(move |d| d.update_task(&t, patch(r#"{"agentStart":null}"#)))
        .unwrap();
    assert_eq!(task(&document, &agent).agent_start, None);
}
