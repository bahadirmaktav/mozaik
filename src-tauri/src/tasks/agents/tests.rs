use super::*;

#[test]
fn the_agent_writes_the_commit_message_and_jira_tasks_get_their_key() {
    let answer = "Done.\n\nAssumptions: none.\n\n```commit\nfix(auth): handle an empty token\n\nThe login form sent an empty token.\n```\n";
    let (message, ours) = commit_message(answer, "Title", Some("ABC-1234"));
    assert!(ours);
    assert_eq!(
        message,
        "fix(auth): handle an empty token\n\nThe login form sent an empty token.\n\nJIRA: ABC-1234"
    );
    assert_eq!(without_commit_block(answer), "Done.\n\nAssumptions: none.");
    // A footer the agent wrote already is not repeated; a local task gets none.
    let (message, _) = commit_message(
        "```commit\nfeat!: drop v1\n\nJIRA: ABC-1\n```",
        "Title",
        Some("ABC-1"),
    );
    assert_eq!(message, "feat!: drop v1\n\nJIRA: ABC-1");
    let (message, _) = commit_message("```commit\r\ndocs: add usage\r\n```", "Title", None);
    assert_eq!(message, "docs: add usage");
    // Another block that holds one counts when none is tagged; code blocks do not.
    let (message, ours) = commit_message(
        "```\nfix: keep the token\n```\nand\n```rust\nlet a = 1;\n```",
        "Title",
        None,
    );
    assert!(ours);
    assert_eq!(message, "fix: keep the token");
    // No block, or a first line that is not Conventional Commits: the task's title.
    for answer in [
        "Done.",
        "```commit\nFixed the login\n```",
        "```commit\nwip: try\n```",
        "```commit\nfix(): x\n```",
        "```commit\nfix:  x\n```",
    ] {
        let (message, ours) = commit_message(answer, "Giriş  hatası", Some("ABC-7"));
        assert!(!ours, "{answer}");
        assert_eq!(message, "chore: Giriş hatası\n\nJIRA: ABC-7");
    }
    assert_eq!(fallback_commit("feat: add login"), "feat: add login");
    assert!(fallback_commit(&"uzun ".repeat(40)).chars().count() <= 72);
}

#[test]
fn an_asked_for_commit_message_may_come_without_its_block() {
    assert_eq!(stated_commit("fix: a typo"), None);
    assert_eq!(
        requested_commit("fix: a typo\n\nIt was wrong.").as_deref(),
        Some("```commit\nfix: a typo\n\nIt was wrong.\n```")
    );
    assert_eq!(requested_commit("Nothing to commit."), None);
}

#[test]
fn a_turn_whose_publish_failed_can_say_so() {
    use AgentState::*;
    assert!(Running.may_transition_to(PublishFailed));
    assert!(PublishFailed.may_transition_to(Review));
}

fn local() -> Workspace {
    Workspace::Local(LocalWorkspace {
        repository: "C:/repo".into(),
        worktree: "C:/data/task".into(),
        base_ref: "main".into(),
        branch: "task/one".into(),
        base_sha: None,
    })
}

#[test]
fn branch_lists_split_local_and_remote_without_head_aliases() {
    let (local, remote) = branch_names(
        "refs/heads/main
refs/heads/feature/x
refs/remotes/origin/HEAD
refs/remotes/origin/main
refs/remotes/origin
",
    );
    assert_eq!(local, ["main", "feature/x"]);
    assert_eq!(remote, ["origin/main"]);
}

#[test]
fn worktree_branches_name_each_checked_out_branch_with_its_folder() {
    let found = worktree_branches(
        "worktree C:/repo
HEAD 1111111111111111111111111111111111111111
branch refs/heads/develop

worktree C:/tasks/a
HEAD 2222222222222222222222222222222222222222
detached

worktree C:/tasks/b
HEAD 3333333333333333333333333333333333333333
branch refs/heads/mozaik/b
locked
",
    );
    assert_eq!(
        found,
        [
            ("develop".to_owned(), "C:/repo".to_owned()),
            ("mozaik/b".to_owned(), "C:/tasks/b".to_owned()),
        ]
    );
}

#[test]
fn a_task_branch_must_differ_from_the_branch_it_starts_from() {
    assert!(check_distinct_branches("develop", " develop ", SAME_LOCAL_BRANCH).is_err());
    assert!(check_distinct_branches("develop", "mozaik/a", SAME_LOCAL_BRANCH).is_ok());
}

#[test]
fn provider_and_mode_are_fixed_while_a_session_moves_through_review() {
    let task = uuid::Uuid::new_v4().to_string();
    let mut session = Session::new(task, Provider::Codex, local(), "Do it".into());
    assert_eq!(session.work_mode, WorkMode::Local);
    session.transition(AgentState::Running).unwrap();
    session.transition(AgentState::Review).unwrap();
    session
        .add_message(MessageRole::User, "Fix it".into())
        .unwrap();
    session.transition(AgentState::Running).unwrap();
    session.transition(AgentState::Review).unwrap();
    assert_eq!(session.provider, Provider::Codex);
    assert!(session.transition(AgentState::Starting).is_err());
}

#[test]
fn a_done_session_closes_from_where_it_ended_and_never_runs_again() {
    use AgentState::*;
    for ended in [
        Review,
        PublishFailed,
        Failed,
        Cancelled,
        Interrupted,
        Running,
    ] {
        assert!(ended.may_transition_to(Closed), "{ended:?}");
    }
    assert!(!Idle.may_transition_to(Closed));
    // Done's report turn starts from a failed session too; a closed one stays closed.
    assert!(Failed.may_transition_to(Running));
    for next in [Running, Review, Starting, Cancelled] {
        assert!(!Closed.may_transition_to(next), "{next:?}");
    }
}

/// Runs Git in a test repository, as a user with an identity and no signing.
fn run_git(directory: &Path, args: &[&str]) {
    let output = Command::new("git")
        .current_dir(directory)
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn a_pull_fast_forwards_work_pushed_elsewhere_and_never_merges() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    run_git(root, &["init", "--bare", "-b", "main", "remote.git"]);
    run_git(root, &["clone", "remote.git", "seed"]);
    let seed = root.join("seed");
    fs::write(seed.join("a.txt"), "a\n").unwrap();
    run_git(&seed, &["add", "a.txt"]);
    run_git(&seed, &["commit", "-m", "start"]);
    run_git(&seed, &["push", "origin", "HEAD:refs/heads/task"]);
    run_git(root, &["clone", "--branch", "task", "remote.git", "task"]);
    run_git(root, &["clone", "--branch", "task", "remote.git", "other"]);
    let (task, other) = (root.join("task"), root.join("other"));
    assert_eq!(
        upstream(&task, "task"),
        Some(("origin".into(), "task".into()))
    );
    // Nothing new yet; a branch the remote does not have (deleted with its merge) is no
    // error either.
    assert_eq!(pull_ff_only(&task, "origin", "task", None).unwrap(), None);
    assert_eq!(pull_ff_only(&task, "origin", "gone", None).unwrap(), None);
    // A commit pushed from elsewhere comes in, and is listed for the agent.
    fs::write(other.join("b.txt"), "b\n").unwrap();
    run_git(&other, &["add", "b.txt"]);
    run_git(&other, &["commit", "-m", "fix: from elsewhere"]);
    run_git(&other, &["push", "origin", "task"]);
    let pulled = pull_ff_only(&task, "origin", "task", None)
        .unwrap()
        .unwrap();
    assert!(
        pulled.log.ends_with("fix: from elsewhere"),
        "{}",
        pulled.log
    );
    assert!(pulled.stat.contains("b.txt"), "{}", pulled.stat);
    assert!(task.join("b.txt").is_file());
    assert!(
        pulled
            .prompt("origin/task", "Go on")
            .ends_with("---\n\nGo on")
    );
    // Both sides went on: no merge commit, the folder stays as it was.
    fs::write(task.join("c.txt"), "c\n").unwrap();
    run_git(&task, &["add", "c.txt"]);
    run_git(&task, &["commit", "-m", "here"]);
    fs::write(other.join("d.txt"), "d\n").unwrap();
    run_git(&other, &["add", "d.txt"]);
    run_git(&other, &["commit", "-m", "there"]);
    run_git(&other, &["push", "origin", "task"]);
    let error = pull_ff_only(&task, "origin", "task", None).unwrap_err();
    assert!(error.contains("cannot be fast-forwarded"), "{error}");
    assert!(!task.join("d.txt").exists());
    assert!(pull_ff_only(&task, "-u", "task", None).is_err());
}

#[test]
fn a_stopped_session_continues_its_conversation_only_by_running_again() {
    let task = uuid::Uuid::new_v4().to_string();
    let mut session = Session::new(task, Provider::Claude, local(), "Do it".into());
    session.transition(AgentState::Running).unwrap();
    session.transition(AgentState::Cancelled).unwrap();
    assert!(session.transition(AgentState::Review).is_err());
    session.transition(AgentState::Running).unwrap();
    assert_eq!(session.provider, Provider::Claude);
}

#[test]
fn a_turn_that_ends_while_an_approval_waits_still_reaches_review() {
    let task = uuid::Uuid::new_v4().to_string();
    let mut session = Session::new(task, Provider::Claude, local(), "Do it".into());
    session.transition(AgentState::Running).unwrap();
    session.request_approval("Bash".into()).unwrap();
    assert!(session.transition(AgentState::Review).is_err());
    session.end_turn_approvals().unwrap();
    session.transition(AgentState::Review).unwrap();
    assert!(session.approvals.is_empty());
    assert!(
        session
            .messages
            .last()
            .is_some_and(|m| m.text.contains("before this was answered: Bash"))
    );
    // Nothing waited: nothing changes.
    let before = session.messages.len();
    session.end_turn_approvals().unwrap();
    assert_eq!(session.messages.len(), before);
    assert_eq!(session.state, AgentState::Review);
}

#[test]
fn approvals_are_answered_once_and_resume_the_same_session() {
    let task = uuid::Uuid::new_v4().to_string();
    let mut session = Session::new(task, Provider::Claude, local(), "Do it".into());
    session.transition(AgentState::Running).unwrap();
    let approval = session.request_approval("Write file".into()).unwrap();
    session
        .resolve_approval(&approval, ApprovalDecision::Allowed)
        .unwrap();
    assert_eq!(session.state, AgentState::Running);
    assert!(
        session
            .resolve_approval(&approval, ApprovalDecision::Denied)
            .is_err()
    );
}

#[test]
fn sessions_saved_with_questions_still_load() {
    let task = uuid::Uuid::new_v4().to_string();
    let session = Session::new(task, Provider::Codex, local(), "Do it".into());
    let mut saved = serde_json::to_value(&session).unwrap();
    saved["state"] = serde_json::json!("needs_input");
    saved["questions"] = serde_json::json!([{"id":"q","prompt":"Which format?"}]);
    let loaded: Session = serde_json::from_value(saved).unwrap();
    assert_eq!(loaded.state, AgentState::NeedsInput);
}

#[test]
fn sessions_saved_in_terminal_load_as_review_and_damaged_ones_do_not_hide_the_rest() {
    let directory = tempfile::tempdir().unwrap();
    let sessions = Sessions::new(directory.path().to_path_buf());
    let (old, good, bad) = (
        uuid::Uuid::new_v4().to_string(),
        uuid::Uuid::new_v4().to_string(),
        uuid::Uuid::new_v4().to_string(),
    );
    let mut saved = serde_json::to_value(Session::new(
        old.clone(),
        Provider::Codex,
        local(),
        "x".into(),
    ))
    .unwrap();
    saved["state"] = serde_json::json!("in_terminal");
    fs::write(
        directory.path().join(format!("{old}.json")),
        serde_json::to_vec(&saved).unwrap(),
    )
    .unwrap();
    sessions
        .create(Session::new(
            good.clone(),
            Provider::Claude,
            local(),
            "y".into(),
        ))
        .unwrap();
    fs::write(directory.path().join(format!("{bad}.json")), b"{").unwrap();
    let listed = sessions.list().unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(
        listed.iter().find(|s| s.task_id == old).unwrap().state,
        AgentState::Review
    );
    // The damaged file stays as it was.
    assert_eq!(
        fs::read(directory.path().join(format!("{bad}.json"))).unwrap(),
        b"{"
    );
    sessions.remove(&good).unwrap();
    sessions.remove(&good).unwrap();
    assert_eq!(sessions.load(&good).unwrap(), None);
}

#[test]
fn recent_repositories_leave_out_task_folders_and_repeats() {
    let root = tempfile::tempdir().unwrap();
    let make = |name: &str| {
        let path = root.path().join(name);
        fs::create_dir_all(&path).unwrap();
        path.to_string_lossy().into_owned()
    };
    let (api, web, worktree) = (make("api"), make("web"), make("data/worktrees/one"));
    let folders = vec![root.path().join("data/worktrees").canonicalize().unwrap()];
    let session = |repository: &str, updated: &str| {
        let mut session = Session::new(
            uuid::Uuid::new_v4().to_string(),
            Provider::Codex,
            Workspace::Local(LocalWorkspace {
                repository: repository.into(),
                worktree: worktree.clone(),
                base_ref: "main".into(),
                branch: "task/one".into(),
                base_sha: None,
            }),
            "x".into(),
        );
        session.updated_at = updated.into();
        session
    };
    let canonical = |path: &str| {
        Path::new(path)
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned()
    };
    let found = recent_repositories(
        &folders,
        vec![session(&api, "2026-01-01"), session(&web, "2026-02-01")],
        vec![
            worktree.clone(),
            api.clone(),
            root.path().join("gone").to_string_lossy().into_owned(),
        ],
    );
    // The task used last first, then the IDE's; no worktree, repeat or missing folder.
    assert_eq!(found, [canonical(&web), canonical(&api)]);
    assert!(refuse_task_folder(&folders, Path::new(&worktree)).is_err());
    assert!(refuse_task_folder(&folders, Path::new(&api)).is_ok());
}

#[test]
fn a_long_run_keeps_the_newest_steps_and_windows_get_only_the_latest_output() {
    let mut session = Session::new(
        uuid::Uuid::new_v4().to_string(),
        Provider::Codex,
        local(),
        "Do it".into(),
    );
    session
        .add_message(MessageRole::Agent, "First answer".into())
        .unwrap();
    session
        .add_message(MessageRole::User, "Go on".into())
        .unwrap();
    for step in 0..STEP_LIMIT + 50 {
        session
            .add_message(MessageRole::Step, format!("Ran step {step}"))
            .unwrap();
    }
    // The conversation stays; only the oldest steps went.
    let steps: Vec<&str> = session
        .messages
        .iter()
        .filter(|m| m.role == MessageRole::Step)
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(steps.len(), STEP_LIMIT);
    assert_eq!(steps[0], "Ran step 50");
    assert_eq!(session.messages[0].text, "Do it");
    assert_eq!(session.messages[1].text, "First answer");
    session.transition(AgentState::Running).unwrap();
    session.request_approval("Run tests?".into()).unwrap();
    let first = session.approvals[0].id.clone();
    session
        .resolve_approval(&first, ApprovalDecision::Allowed)
        .unwrap();
    session.request_approval("Push?".into()).unwrap();

    // The view: the agent's last message, then the newest messages, and pending approvals.
    let view = session.clone().into_view();
    assert_eq!(view.messages.len(), VIEW_TAIL + 1);
    assert_eq!(view.messages[0].text, "First answer");
    assert_eq!(
        view.messages.last().unwrap().text,
        format!("Ran step {}", STEP_LIMIT + 49)
    );
    assert_eq!(view.approvals.len(), 1);
    assert_eq!(view.approvals[0].description, "Push?");

    // A short conversation is whole in the view.
    let mut short = Session::new(
        session.task_id.clone(),
        Provider::Claude,
        local(),
        "Hi".into(),
    );
    short
        .add_message(MessageRole::Agent, "Done".into())
        .unwrap();
    short
        .add_message(MessageRole::System, "Committed abc".into())
        .unwrap();
    assert_eq!(short.clone().into_view().messages, short.messages);
}

#[test]
fn an_update_that_changes_nothing_is_not_written() {
    let directory = tempfile::tempdir().unwrap();
    let sessions = Sessions::new(directory.path().to_path_buf());
    let task = uuid::Uuid::new_v4().to_string();
    let mut session = Session::new(task.clone(), Provider::Codex, local(), "Do it".into());
    session.transition(AgentState::Running).unwrap();
    sessions.create(session).unwrap();
    let file = directory.path().join(format!("{task}.json"));
    let (_, changed) = sessions
        .update(&task, |s| {
            s.activity = Some("Running cargo test".into());
            Ok(())
        })
        .unwrap();
    assert!(changed);
    let written = fs::read(&file).unwrap();
    // Codex reports the same activity again: nothing is saved (or sent to windows).
    fs::write(&file, &written).unwrap();
    let modified = fs::metadata(&file).unwrap().modified().unwrap();
    let (_, changed) = sessions
        .update(&task, |s| {
            s.activity = Some("Running cargo test".into());
            Ok(())
        })
        .unwrap();
    assert!(!changed);
    assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), modified);
}

#[test]
fn records_round_trip_and_damaged_data_is_not_replaced() {
    let directory = tempfile::tempdir().unwrap();
    let sessions = Sessions::new(directory.path().to_path_buf());
    let task = uuid::Uuid::new_v4().to_string();
    let session = Session::new(task.clone(), Provider::Opencode, local(), "Do it".into());
    sessions.create(session.clone()).unwrap();
    assert_eq!(sessions.load(&task).unwrap(), Some(session));
    assert!(
        sessions
            .create(Session::new(
                task.clone(),
                Provider::Codex,
                local(),
                "x".into()
            ))
            .is_err()
    );
    fs::write(directory.path().join(format!("{task}.json")), b"{").unwrap();
    assert!(sessions.load(&task).unwrap_err().contains("left unchanged"));
    assert!(sessions.update(&task, |_| Ok(())).is_err());
    assert_eq!(
        fs::read(directory.path().join(format!("{task}.json"))).unwrap(),
        b"{"
    );
}

#[test]
fn local_worktree_is_isolated_and_dirty_data_blocks_cleanup() {
    let repository_dir = tempfile::tempdir().unwrap();
    let repository = repository_dir.path().canonicalize().unwrap();
    git(&repository, ["init", "-b", "main"]).unwrap();
    git(&repository, ["config", "user.name", "Mozaik Test"]).unwrap();
    git(
        &repository,
        ["config", "user.email", "mozaik@example.invalid"],
    )
    .unwrap();
    fs::write(repository.join("kept.txt"), "committed\n").unwrap();
    git(&repository, ["add", "kept.txt"]).unwrap();
    git(&repository, ["commit", "-m", "initial"]).unwrap();
    fs::write(repository.join("kept.txt"), "dirty main checkout\n").unwrap();

    let data = tempfile::tempdir().unwrap();
    let sessions = Sessions::new(data.path().join("agents"));
    let task = uuid::Uuid::new_v4().to_string();
    let workspace = sessions
        .prepare_local_workspace(
            &task,
            &repository.to_string_lossy(),
            "main",
            "task/test",
            false,
        )
        .unwrap();
    assert_eq!(
        fs::read_to_string(Path::new(&workspace.worktree).join("kept.txt"))
            .unwrap()
            .trim(),
        "committed"
    );
    assert_eq!(
        fs::read_to_string(repository.join("kept.txt")).unwrap(),
        "dirty main checkout\n"
    );
    fs::write(Path::new(&workspace.worktree).join("new.txt"), "work\n").unwrap();
    assert!(!sessions.cleanup_local_workspace(&workspace).unwrap());
    assert!(Path::new(&workspace.worktree).exists());
    fs::remove_file(Path::new(&workspace.worktree).join("new.txt")).unwrap();
    assert!(sessions.cleanup_local_workspace(&workspace).unwrap());
    assert!(!Path::new(&workspace.worktree).exists());
    assert!(
        git(
            &repository,
            ["show-ref", "--verify", "refs/heads/task/test"]
        )
        .is_ok()
    );
}

#[test]
fn a_local_turn_is_committed_to_the_task_branch_the_main_checkout_sees() {
    let repository_dir = tempfile::tempdir().unwrap();
    let repository = repository_dir.path().canonicalize().unwrap();
    git(&repository, ["init", "-b", "main"]).unwrap();
    fs::write(repository.join("kept.txt"), "committed\n").unwrap();
    git(&repository, ["add", "kept.txt"]).unwrap();
    git(
        &repository,
        [
            "-c",
            "user.name=Mozaik Test",
            "-c",
            "user.email=mozaik@example.invalid",
            "commit",
            "-m",
            "initial",
        ],
    )
    .unwrap();

    let data = tempfile::tempdir().unwrap();
    let sessions = Sessions::new(data.path().join("agents"));
    let task = uuid::Uuid::new_v4().to_string();
    let repository_text = repository.to_string_lossy().into_owned();
    // Without the user's own Git identity Start is refused and no worktree is made. A global
    // identity of the machine running the test would satisfy it, so only check when unset.
    if git(&repository, ["config", "user.email"]).is_err() {
        assert!(
            sessions
                .prepare_local_workspace(&task, &repository_text, "main", "task/x", false)
                .unwrap_err()
                .contains("user.email")
        );
        assert!(!sessions.worktree_path(&task).unwrap().exists());
    }
    git(&repository, ["config", "user.name", "Mozaik Test"]).unwrap();
    git(
        &repository,
        ["config", "user.email", "mozaik@example.invalid"],
    )
    .unwrap();
    let workspace = sessions
        .prepare_local_workspace(&task, &repository_text, "main", "task/x", false)
        .unwrap();
    assert_eq!(sessions.commit_local_turn(&workspace, "Fix").unwrap(), None);

    fs::write(Path::new(&workspace.worktree).join("new.txt"), "work\n").unwrap();
    let sha = sessions
        .commit_local_turn(&workspace, "feat: add a file\n\nJIRA: ABC-1")
        .unwrap()
        .unwrap();
    let log = text(&git(&repository, ["log", "-1", "--format=%h %s", "task/x"]).unwrap()).unwrap();
    assert_eq!(log, format!("{sha} feat: add a file"));
    let body = text(&git(&repository, ["log", "-1", "--format=%b", "task/x"]).unwrap()).unwrap();
    assert_eq!(body, "JIRA: ABC-1");
    assert_eq!(
        fs::read_to_string(repository.join("kept.txt")).unwrap(),
        "committed\n"
    );
    assert!(!repository.join("new.txt").exists());
    assert_eq!(sessions.commit_local_turn(&workspace, "Fix").unwrap(), None);

    // Cancel keeps unfinished changes on the branch and removes the worktree.
    fs::write(Path::new(&workspace.worktree).join("half.txt"), "half\n").unwrap();
    let message = unfinished_title("Add a file");
    let note = sessions
        .release_local_workspace(&workspace, &message)
        .unwrap()
        .unwrap();
    assert!(note.contains("committed to task/x"), "{note}");
    assert!(!Path::new(&workspace.worktree).exists());
    let half = git(&repository, ["show", "task/x:half.txt"]).unwrap();
    assert_eq!(text(&half).unwrap(), "half");

    // The task starts again on that branch; nothing to keep then says nothing.
    let again = sessions
        .prepare_local_workspace(&task, &repository_text, "main", "task/x", true)
        .unwrap();
    assert_eq!(
        sessions.release_local_workspace(&again, &message).unwrap(),
        None
    );

    // A folder whose Git link is broken is set aside with its files, and the branch is free.
    let broken = sessions
        .prepare_local_workspace(&task, &repository_text, "main", "task/x", true)
        .unwrap();
    fs::write(Path::new(&broken.worktree).join("late.txt"), "late\n").unwrap();
    fs::write(
        Path::new(&broken.worktree).join(".git"),
        "gitdir: /nowhere\n",
    )
    .unwrap();
    let note = sessions
        .release_local_workspace(&broken, &message)
        .unwrap()
        .unwrap();
    let kept = PathBuf::from(format!("{}-kept-1", broken.worktree));
    assert!(note.contains(&kept.display().to_string()), "{note}");
    assert_eq!(fs::read_to_string(kept.join("late.txt")).unwrap(), "late\n");
    sessions
        .prepare_local_workspace(&task, &repository_text, "main", "task/x", true)
        .unwrap();
}

#[test]
fn the_merge_request_gets_the_agents_description_and_the_issue_link() {
    let answer = "Done.\n\n```merge-request\n## Summary\nA fix.\n\n## Tests\n- none\n```\n\n```commit\nfix: keep it\n```\n";
    let (message, ours) = commit_message(answer, "Title", None);
    assert!(ours);
    assert_eq!(message, "fix: keep it");
    let (summary, written) = split_merge_request(&without_commit_block(answer));
    assert_eq!(summary, "Done.");
    assert_eq!(
        merge_request_description(written.as_deref(), &summary, Some(("A-1", "https://j/A-1"))),
        "JIRA: [A-1](https://j/A-1)\n\nCloses A-1\n\n## Summary\nA fix.\n\n## Tests\n- none"
    );
    // An empty answer still closes the issue.
    assert_eq!(
        merge_request_description(None, "", Some(("A-1", "https://j/A-1"))),
        "JIRA: [A-1](https://j/A-1)\n\nCloses A-1"
    );
    // Without the block the answer is the summary; another block is left alone.
    let (summary, written) = split_merge_request("See\n```rust\nlet a = 1;\n```");
    assert_eq!(written, None);
    assert_eq!(
        merge_request_description(None, &summary, None),
        "## Summary\n\nSee\n```rust\nlet a = 1;\n```"
    );
}
