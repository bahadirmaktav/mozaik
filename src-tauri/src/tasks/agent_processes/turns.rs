//! A turn's end: the card's move, the commit and push, the JIRA report.
use super::*;

pub(crate) fn update(
    app: &tauri::AppHandle,
    task_id: &str,
    change: impl FnOnce(&mut Session) -> Result<(), String>,
) -> Result<Session, String> {
    // Windows get the session's view, and only when it changed: Codex reports every item's
    // start and end, often with the same activity.
    let mut before = None;
    let (session, changed) = app.state::<Sessions>().update(task_id, |session| {
        before = Some(session.state);
        change(session)
    })?;
    let view = terminals::view(app, session);
    if changed {
        let _ = app.emit("task-agent-changed", &view);
        if before != Some(view.state) {
            move_card(app, task_id, view.state);
        }
    }
    Ok(view)
}

/// Agent work moves its card (decision 040): running to In Progress, a turn's end (Review)
/// to In Review. A card that cannot move, or a failed save, leaves the agent work as it is.
pub(super) fn move_card(app: &tauri::AppHandle, task_id: &str, state: AgentState) {
    let to = match state {
        AgentState::Running => crate::tasks::Status::InProgress,
        AgentState::Review => crate::tasks::Status::InReview,
        _ => return,
    };
    let moved = app
        .state::<Tasks>()
        .update(|document| Ok(document.agent_moved(task_id, to)));
    if let Ok((document, true)) = moved {
        let _ = app.emit("tasks-changed", document);
        if to == crate::tasks::Status::InProgress {
            let app = app.clone();
            let task_id = task_id.to_owned();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = crate::tasks::jira::move_to_in_progress(&app, &task_id).await {
                    let _ = update(&app, &task_id, |session| {
                        session.add_message(
                            MessageRole::System,
                            format!("JIRA was not moved to In Progress: {error}"),
                        )?;
                        Ok(())
                    });
                }
            });
        }
    }
}

/// Removes a task's process from the list if it is still this one (a follow-up may have
/// started another since); false when it no longer was: a turn's end, Stop or Done ended it,
/// or a follow-up replaced it.
pub(super) fn forget_process(
    app: &tauri::AppHandle,
    task_id: &str,
    running: &Arc<Running>,
) -> bool {
    if let Ok(mut processes) = app.state::<AgentProcesses>().running.lock()
        && processes
            .get(task_id)
            .is_some_and(|current| Arc::ptr_eq(current, running))
    {
        processes.remove(task_id);
        return true;
    }
    false
}

/// The task's process ended its output before its turn ended: the session is interrupted,
/// with the exit status and the end of its error output as the reason.
pub(super) fn interrupted(app: &tauri::AppHandle, task_id: &str, running: &Running) {
    let status = running.child.lock().ok().and_then(|mut child| {
        // The output can end before the process does (it closed it); wait a moment only.
        for _ in 0..20 {
            match child.try_wait() {
                Ok(Some(status)) => return Some(status.to_string()),
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
                Err(_) => return None,
            }
        }
        None
    });
    // The error output is read by its own thread, which ends with the process.
    std::thread::sleep(std::time::Duration::from_millis(200));
    let errors = running
        .errors
        .lock()
        .map(|text| text.trim().to_owned())
        .unwrap_or_default();
    let mut note = match status {
        Some(status) => format!("The agent's process ended before its turn did ({status})."),
        None => "The agent's output ended before its turn did.".to_owned(),
    };
    if !errors.is_empty() {
        note.push_str("\n\n");
        note.push_str(&errors);
    }
    if app
        .state::<Sessions>()
        .load(task_id)
        .ok()
        .flatten()
        .is_some_and(|session| session.closing)
    {
        note.push_str("\n\nNo comment was added in JIRA.");
        close_reported(app, task_id, note);
        return;
    }
    let _ = update(app, task_id, |session| {
        if !matches!(
            session.state,
            AgentState::Starting
                | AgentState::Running
                | AgentState::NeedsInput
                | AgentState::NeedsApproval
        ) {
            return Ok(());
        }
        session.add_message(MessageRole::System, note)?;
        session.transition(AgentState::Interrupted)
    });
}

/// The next line of a provider's output, read as bytes so one that is not UTF-8 is kept
/// (with replacement characters) instead of ending the reading. False at the end.
pub(super) fn next_line(reader: &mut impl BufRead, line: &mut String) -> bool {
    let mut bytes = Vec::new();
    match reader.read_until(b'\n', &mut bytes) {
        Ok(0) | Err(_) => false,
        Ok(_) => {
            line.push_str(&String::from_utf8_lossy(&bytes));
            true
        }
    }
}

/// Collects the end of a process's error output (the last few thousand characters) on its
/// own thread, which also keeps the pipe from filling.
pub(super) fn error_tail(child: &mut Child) -> Arc<Mutex<String>> {
    const KEEP: usize = 4000;
    let tail = Arc::new(Mutex::new(String::new()));
    if let Some(mut stderr) = child.stderr.take() {
        let kept = tail.clone();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            while let Ok(size) = stderr.read(&mut buffer) {
                if size == 0 {
                    break;
                }
                if let Ok(mut text) = kept.lock() {
                    text.push_str(&String::from_utf8_lossy(&buffer[..size]));
                    let extra = text.chars().count().saturating_sub(KEEP);
                    if extra > 0 {
                        let cut = text.char_indices().nth(extra).map_or(0, |(i, _)| i);
                        text.drain(..cut);
                    }
                }
            }
        });
    }
    tail
}

/// The turn ended: what it changed is committed (and published) and the task waits in Review.
/// An agent in a terminal stays there for the user's next words; a background one ends first.
///
/// A turn that changed files but gave no commit message is asked for one first (with `ask`,
/// once), and ends when that answer does.
pub(crate) fn complete_turn(
    app: &tauri::AppHandle,
    task_id: &str,
    ok: bool,
    summary: String,
    ask: bool,
) {
    if app.state::<AgentTerminals>().live(task_id) {
        terminals::turn_ended(app, task_id);
    } else {
        let _ = end_process(app, task_id);
    }
    if app
        .state::<Sessions>()
        .load(task_id)
        .ok()
        .flatten()
        .is_some_and(|session| session.closing)
    {
        finish_report(app, task_id, ok, &summary);
        return;
    }
    let asked = terminals::asked_commit(app, task_id);
    // A failed answer to the request for a commit message does not fail the work before it.
    if !ok && asked.is_none() {
        let _ = update(app, task_id, |session| {
            session.end_turn_approvals()?;
            session.transition(AgentState::Failed)
        });
        return;
    }
    let Some(current) = app.state::<Sessions>().load(task_id).ok().flatten() else {
        return;
    };
    // Without a repository there is nothing to commit: the files in the folder are the result.
    if let Workspace::Folder(workspace) = &current.workspace {
        let note = crate::tasks::agents::files_note(&workspace.folder);
        let _ = update(app, task_id, |session| {
            session.end_turn_approvals()?;
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary.clone());
            }
            session.add_message(MessageRole::System, note.clone())?;
            session.transition(AgentState::Review)
        });
        return;
    }
    let task = app
        .state::<Tasks>()
        .snapshot()
        .ok()
        .and_then(|document| document.tasks.into_iter().find(|task| task.id == task_id));
    let title = task
        .as_ref()
        .map(|task| task.title.clone())
        .unwrap_or_else(|| format!("Task {}", &task_id[..8.min(task_id.len())]));
    let jira = task.as_ref().and_then(|task| task.jira.as_ref());
    let summary = match asked {
        Some(first) => match crate::tasks::agents::requested_commit(&summary) {
            Some(commit) => format!("{first}\n\n{commit}"),
            None => first,
        },
        None => {
            if ask
                && crate::tasks::agents::stated_commit(&summary).is_none()
                && crate::tasks::agents::has_changes(current.workspace.folder())
                && terminals::ask_commit(app, task_id, &summary)
            {
                return;
            }
            summary
        }
    };
    // The agent writes the commit message (`AUTONOMY`); Mozaik runs the commit, as the
    // agent's sandbox keeps `.git` read-only. A JIRA task's key goes in as a footer.
    let (message, from_agent) =
        crate::tasks::agents::commit_message(&summary, &title, jira.map(|jira| jira.key.as_str()));
    let fallback_note = (!from_agent).then(|| {
        format!(
            "The agent gave no Conventional Commits message; changes are committed as \"{}\".",
            message.lines().next().unwrap_or_default()
        )
    });
    let summary = crate::tasks::agents::without_commit_block(&summary);
    if let Workspace::Remote(mut workspace) = current.workspace.clone() {
        let (summary, written) = crate::tasks::agents::split_merge_request(&summary);
        // The description is only used until the merge request exists; a later turn without
        // one keeps what an earlier turn wrote.
        if written.is_some() || workspace.merge_request_description.is_none() {
            workspace.merge_request_description =
                Some(crate::tasks::agents::merge_request_description(
                    written.as_deref(),
                    &summary,
                    jira.map(|jira| (jira.key.as_str(), jira.url.as_str())),
                ));
        }
        let pushed_before = workspace.pushed_sha.clone();
        let published = tauri::async_runtime::block_on(crate::tasks::gitlab::publish(
            &app.state::<GitLab>(),
            &mut workspace,
            &title,
            &message,
        ));
        let _ = update(app, task_id, |session| {
            session.end_turn_approvals()?;
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary.clone());
            }
            // A new commit was pushed in this turn.
            if let Some(note) = &fallback_note
                && published.is_ok()
                && workspace.pushed_sha != pushed_before
            {
                session.add_message(MessageRole::System, note.clone())?;
            }
            session.workspace = Workspace::Remote(workspace);
            match published {
                Ok(published) => {
                    if !published.committed {
                        session.add_message(
                            MessageRole::System,
                            "The agent completed without repository changes.".into(),
                        )?;
                    }
                    if let Some(note) = published.note {
                        session.add_message(MessageRole::System, note)?;
                    }
                    session.transition(AgentState::Review)
                }
                Err(ref error) => {
                    session.publish_error = Some(error.clone());
                    session.transition(AgentState::PublishFailed)
                }
            }
        });
    } else if let Workspace::Local(workspace) = current.workspace.clone() {
        // A failed commit keeps the changes in the worktree; Done then keeps it too.
        let note = match app
            .state::<Sessions>()
            .commit_local_turn(&workspace, &message)
        {
            Ok(Some(sha)) => match &fallback_note {
                Some(fallback) => format!("Committed {sha} to {}. {fallback}", workspace.branch),
                None => format!("Committed {sha} to {}.", workspace.branch),
            },
            Ok(None) => "The agent completed without uncommitted changes.".into(),
            Err(error) => format!("Commit failed: {error}. The changes are kept in the worktree."),
        };
        let _ = update(app, task_id, |session| {
            session.end_turn_approvals()?;
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary);
            }
            session.add_message(MessageRole::System, note)?;
            session.transition(AgentState::Review)
        });
    }
}

/// The end of the turn Done started (decision 047): the agent's answer is the report that
/// goes to the JIRA issue, then the session closes. A failed turn sends nothing.
pub(super) fn finish_report(app: &tauri::AppHandle, task_id: &str, ok: bool, answer: &str) {
    let key = app
        .state::<Tasks>()
        .snapshot()
        .ok()
        .and_then(|document| document.tasks.into_iter().find(|task| task.id == task_id))
        .and_then(|task| task.jira)
        .map(|jira| jira.key);
    let report = crate::tasks::agents::without_commit_block(answer);
    let note = match (ok, &key) {
        (false, _) => "The agent's report turn failed; no comment was added in JIRA.".to_owned(),
        (true, None) => "The task is no longer a JIRA task; the report was not sent.".to_owned(),
        (true, Some(key)) => {
            match tauri::async_runtime::block_on(crate::tasks::jira::send_report(app, key, &report))
            {
                Ok(()) => format!("Added a comment to {key} in JIRA."),
                Err(error) => format!("No comment was added in JIRA: {error}"),
            }
        }
    };
    close_reported(app, task_id, note);
}

/// After the report turn, with or without its comment: the issue goes to the status Settings
/// name for Done and the session closes.
pub(super) fn close_reported(app: &tauri::AppHandle, task_id: &str, mut note: String) {
    let jira = app.state::<Tasks>().snapshot().is_ok_and(|document| {
        document
            .tasks
            .iter()
            .any(|task| task.id == task_id && task.jira.is_some())
    });
    if jira
        && let Err(error) =
            tauri::async_runtime::block_on(crate::tasks::jira::move_to_done(app, task_id))
    {
        note.push_str(&format!(" JIRA was not moved to Done: {error}"));
    }
    let _ = update(app, task_id, |session| session.end_turn_approvals());
    let _ = close_session(app, task_id, Some(note));
}

/// How long the report turn may take. Nobody watches a Done task, so an agent that hangs or
/// waits for an answer must not keep its session open.
pub(super) const REPORT_LIMIT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Ends the report turn that just started once it passes `REPORT_LIMIT`.
pub(super) fn limit_report(app: &tauri::AppHandle, task_id: &str) {
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .ok()
        .and_then(|items| items.get(task_id).cloned());
    // Gone already: the turn ended.
    let Some(running) = running else { return };
    let running = Arc::downgrade(&running);
    let (app, task_id) = (app.clone(), task_id.to_owned());
    std::thread::spawn(move || {
        std::thread::sleep(REPORT_LIMIT);
        let Some(running) = running.upgrade() else {
            return;
        };
        // Whoever takes the process off the list ends the turn.
        if !forget_process(&app, &task_id, &running) {
            return;
        }
        if let Ok(mut child) = running.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        close_reported(
            &app,
            &task_id,
            format!(
                "The agent did not write the comment in {} minutes; none was added in JIRA.",
                REPORT_LIMIT.as_secs() / 60
            ),
        );
    });
}

/// Ends a Done task's session: its folder goes when it is clean (and, for a clone, pushed),
/// otherwise, or when that cannot be told, it stays with Cleanup Required; then the session is
/// Closed and nothing continues it. Returns whether the folder was removed, and why not.
pub(super) fn close_session(
    app: &tauri::AppHandle,
    task_id: &str,
    note: Option<String>,
) -> Result<(bool, Option<String>), String> {
    let session = app
        .state::<Sessions>()
        .load(task_id)?
        .ok_or("That task has no agent session")?;
    let (removed, warning) = match &session.workspace {
        // Its files are the task's result, not a checkout left to clean up.
        Workspace::Folder(workspace) => {
            let kept = !app.state::<Sessions>().cleanup_folder(workspace)?;
            let note = || crate::tasks::agents::files_note(&workspace.folder);
            (true, kept.then(note))
        }
        Workspace::Local(workspace) => {
            match app.state::<Sessions>().cleanup_local_workspace(workspace) {
                Ok(true) => (true, None),
                Ok(false) => (
                    false,
                    Some("The local worktree could not be verified as clean and was preserved for manual cleanup.".to_owned()),
                ),
                Err(error) => (false, Some(format!("The worktree was kept: {error}"))),
            }
        }
        Workspace::Remote(workspace) => {
            match app.state::<GitLab>().remove_clean_clone(task_id, workspace) {
                Ok(cleanup) => (cleanup.removed, cleanup.warning),
                Err(error) => (false, Some(format!("The clone was kept: {error}"))),
            }
        }
    };
    update(app, task_id, |session| {
        if let Some(note) = note {
            session.add_message(MessageRole::System, note)?;
        }
        session.closing = false;
        session.cleanup_required = !removed;
        session.transition(AgentState::Closed)
    })?;
    Ok((removed, warning))
}

/// The task's branch is pulled (`--ff-only`) before an instruction and on Done, so work pushed
/// from elsewhere is there: a clone's from GitLab, a local worktree's from its upstream if it
/// has one. Returns where it came from and what came.
pub(super) fn pull_task_branch(
    workspace: &Workspace,
) -> Result<Option<(String, crate::tasks::agents::Pulled)>, String> {
    use crate::tasks::agents::{pull_ff_only, upstream};
    match workspace {
        Workspace::Remote(workspace) => pull_ff_only(
            std::path::Path::new(&workspace.cache_path),
            "origin",
            &workspace.source_branch,
            Some(crate::tasks::gitlab::GIT_PROTOCOLS),
        )
        .map(|pulled| pulled.map(|pulled| (format!("origin/{}", workspace.source_branch), pulled))),
        Workspace::Local(workspace) => {
            let folder = std::path::Path::new(&workspace.worktree);
            let Some((remote, branch)) = upstream(folder, &workspace.branch) else {
                return Ok(None);
            };
            pull_ff_only(folder, &remote, &branch, None)
                .map(|pulled| pulled.map(|pulled| (format!("{remote}/{branch}"), pulled)))
        }
        Workspace::Folder(_) => Ok(None),
    }
}

/// What Done asks of a JIRA task's agent: read the work, write the report, change nothing.
pub(super) fn report_prompt(key: &str, workspace: &Workspace) -> String {
    let (branch, base, request) = match workspace {
        Workspace::Folder(_) => {
            return comment_prompt(
                key,
                "what you did in this session and the files in this folder",
            );
        }
        Workspace::Local(workspace) => (
            workspace.branch.clone(),
            workspace
                .base_sha
                .clone()
                .unwrap_or_else(|| workspace.base_ref.clone()),
            String::new(),
        ),
        Workspace::Remote(workspace) => (
            workspace.source_branch.clone(),
            workspace
                .base_sha
                .clone()
                .unwrap_or_else(|| format!("origin/{}", workspace.target_branch)),
            match &workspace.merge_request_url {
                Some(url) => format!(
                    ", and its merge request {url} ({}, into {})",
                    workspace
                        .merge_request_state
                        .as_deref()
                        .unwrap_or("state unknown"),
                    workspace.target_branch
                ),
                None => String::new(),
            },
        ),
    };
    comment_prompt(
        key,
        &format!(
            "the commits on branch {branch} since {base} (`git log {base}..HEAD`, `git diff {base} HEAD`){request}, including commits made outside this session"
        ),
    )
}

fn comment_prompt(key: &str, work: &str) -> String {
    format!(
        "The user marked this task Done. Do not change any files in this turn.\n\nReview the work done for JIRA issue {key}: {work}. Then write a comment for {key} for the people following the issue, all of it in the language the issue's title and description are written in. It has two parts and no other headings or sections. First a short summary of what was done and why, in plain sentences with no heading. Then one `h3.` heading that says \"Changes\" in the comment's language (`h3. Değişiklikler` in Turkish) and a * bullet list of the changes made. Do not add sections for open items or verification. Write it in JIRA wiki markup ({{{{monospace}}}} for code), without a commit block, and answer with that text only."
    )
}
