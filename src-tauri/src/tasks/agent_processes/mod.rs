//! The task agents' lifecycle: starts, instructions, a turn's end, Stop and Done. The agent
//! itself runs in a terminal (`task_agent_terminals.rs`, decision 048); the structured
//! protocols here serve OpenCode's events and the background turn that writes the JIRA report.
mod launch;
mod models;
mod output;
#[cfg(test)]
mod tests;

pub(crate) use launch::*;
pub(crate) use models::*;
mod turns;

pub(crate) use turns::*;

use output::*;

use crate::background::NoWindow;
use crate::{
    directory::blocking,
    tasks::Tasks,
    tasks::agent_terminals::{self as terminals, AgentTerminals},
    tasks::agents::{
        AUTONOMY, AgentState, MessageRole, Provider, Session, Sessions, StartChoices,
        TERMINAL_AUTONOMY, Workspace,
    },
    tasks::gitlab::GitLab,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{Emitter, Manager, State};

/// Saved as given when the start is scheduled (`task_schedules.rs`), so it is also written.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartLocalRequest {
    pub(crate) task_id: String,
    pub(crate) provider: Provider,
    pub(crate) repository: String,
    pub(crate) base_ref: String,
    pub(crate) branch: String,
    pub(crate) existing_branch: bool,
    pub(crate) prompt: String,
    /// What the user added to the prompt, kept with the session for its details.
    #[serde(default)]
    extra_prompt: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    /// Claude's profile folder in the home folder, such as `.claude2`.
    #[serde(default)]
    profile: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRemoteRequest {
    pub(crate) task_id: String,
    pub(crate) provider: Provider,
    project_id: u64,
    pub(crate) target_branch: String,
    pub(crate) source_branch: String,
    pub(crate) prompt: String,
    /// What the user added to the prompt, kept with the session for its details.
    #[serde(default)]
    extra_prompt: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    /// Claude's profile folder in the home folder, such as `.claude2`.
    #[serde(default)]
    profile: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionResult {
    completed: bool,
    cleanup_required: bool,
    workspace_removed: bool,
    /// The agent writes the JIRA report; its session closes when that turn ends.
    reporting: bool,
    warning: Option<String>,
}

#[tauri::command]
pub async fn task_agent_start_local(
    app: tauri::AppHandle,
    mut request: StartLocalRequest,
) -> Result<Session, String> {
    blocking(move || {
        if request.prompt.trim().is_empty() {
            return Err("The agent prompt cannot be empty".into());
        }
        if app.state::<Sessions>().load(&request.task_id)?.is_some() {
            return Err("That task already has an agent session".into());
        }
        crate::tasks::agents::refuse_task_folder(
            &crate::tasks::agents::task_folders(&app),
            std::path::Path::new(&request.repository),
        )?;
        if !request.existing_branch {
            crate::preferences::check_task_branch(&app, request.branch.trim())?;
        }
        let choices = StartChoices {
            model: request.model.clone(),
            effort: request.effort.clone(),
            extra_prompt: request.extra_prompt.take(),
            profile: picked_profile(request.provider, request.profile.take())?,
        };
        agent_options(
            request.provider,
            request.model.take(),
            request.effort.take(),
        )?;
        let workspace = app.state::<Sessions>().prepare_local_workspace(
            &request.task_id,
            &request.repository,
            &request.base_ref,
            &request.branch,
            request.existing_branch,
        )?;
        let session = Session::new(
            request.task_id,
            request.provider,
            Workspace::Local(workspace.clone()),
            request.prompt,
        );
        begin(&app, session, choices).inspect_err(|_| {
            let _ = app.state::<Sessions>().cleanup_local_workspace(&workspace);
        })
    })
    .await
}

#[tauri::command]
pub async fn task_agent_start_remote(
    app: tauri::AppHandle,
    mut request: StartRemoteRequest,
) -> Result<Session, String> {
    if request.prompt.trim().is_empty() {
        return Err("The agent prompt cannot be empty".into());
    }
    crate::tasks::agents::check_distinct_branches(
        &request.target_branch,
        &request.source_branch,
        crate::tasks::agents::SAME_REMOTE_BRANCH,
    )?;
    crate::preferences::check_task_branch(&app, request.source_branch.trim())?;
    if app.state::<Sessions>().load(&request.task_id)?.is_some() {
        return Err("That task already has an agent session".into());
    }
    let choices = StartChoices {
        model: request.model.clone(),
        effort: request.effort.clone(),
        extra_prompt: request.extra_prompt.take(),
        profile: picked_profile(request.provider, request.profile.take())?,
    };
    agent_options(
        request.provider,
        request.model.take(),
        request.effort.take(),
    )?;
    let workspace = app
        .state::<GitLab>()
        .prepare_remote(
            &request.task_id,
            request.project_id,
            &request.target_branch,
            &request.source_branch,
        )
        .await?;
    let task_id = request.task_id.clone();
    let session = Session::new(
        request.task_id,
        request.provider,
        Workspace::Remote(workspace),
        request.prompt,
    );
    // Starting a provider can wait for its server: off the async runtime's threads.
    let started = {
        let app = app.clone();
        blocking(move || begin(&app, session, choices)).await
    };
    started.inspect_err(|_| app.state::<GitLab>().discard_clone(&task_id))
}

/// Saves the new session and opens its agent's terminal with the task's prompt. When that
/// fails the session goes again (the caller removes its folder).
fn begin(
    app: &tauri::AppHandle,
    mut session: Session,
    choices: StartChoices,
) -> Result<Session, String> {
    let task_id = session.task_id.clone();
    session.start = Some(choices);
    if session.provider == Provider::Claude {
        session.provider_session_id = Some(uuid::Uuid::new_v4().to_string());
    }
    session.transition(AgentState::Running)?;
    let session = app.state::<Sessions>().create(session)?;
    if let Err(error) = terminals::open(app, &session, None) {
        let _ = app.state::<Sessions>().remove(&task_id);
        let _ = app.emit("task-agent-removed", &task_id);
        return Err(error);
    }
    move_card(app, &task_id, AgentState::Running);
    app.state::<Sessions>()
        .load(&task_id)?
        .map(|session| terminals::view(app, session))
        .ok_or_else(|| "That task has no agent session".into())
}

/// Whether closing this window would end running agents: only the last window's close does.
/// Rust counts the windows, so the renderer needs no window-listing permission.
#[tauri::command]
pub fn task_agents_active(
    window: tauri::Window,
    processes: State<'_, AgentProcesses>,
    open: State<'_, AgentTerminals>,
) -> bool {
    (open.any_busy() || processes.reporting()) && window.app_handle().webview_windows().len() <= 1
}

#[tauri::command]
pub fn task_agent_open_merge_request(
    sessions: State<'_, Sessions>,
    task_id: String,
) -> Result<(), String> {
    let session = sessions
        .load(&task_id)?
        .ok_or("That task has no agent session")?;
    let Workspace::Remote(workspace) = session.workspace else {
        return Err("Local work has no merge request".into());
    };
    let url = workspace
        .merge_request_url
        .ok_or("That task has no merge request")?;
    let parsed =
        reqwest::Url::parse(&url).map_err(|_| "The stored merge request URL is invalid")?;
    let origin = reqwest::Url::parse(&workspace.gitlab_origin)
        .map_err(|_| "The stored GitLab origin is invalid")?;
    if parsed.scheme() != origin.scheme()
        || parsed.host_str() != origin.host_str()
        || parsed.port_or_known_default() != origin.port_or_known_default()
    {
        return Err("The merge request URL does not match the configured GitLab origin".into());
    }
    open::that_detached(url).map_err(|error| format!("No application could open GitLab: {error}"))
}

/// The last window's close asked the user first (App's close handler): Stop Agents and Exit.
#[tauri::command]
pub fn task_agents_stop_all(app: tauri::AppHandle, processes: State<'_, AgentProcesses>) {
    terminals::close_all(&app);
    processes.stop_all();
}

#[tauri::command]
pub async fn task_agent_follow_up(
    app: tauri::AppHandle,
    task_id: String,
    text: String,
) -> Result<Session, String> {
    // Starting a provider again waits for its handshake: never on the main thread.
    tauri::async_runtime::spawn_blocking(move || follow_up(&app, &task_id, &text))
        .await
        .map_err(|error| error.to_string())?
}

/// The next instruction in the same session (Continue, or a program's): pasted into the
/// agent's terminal, or, when that is closed, given to one opened again on the saved
/// conversation. A stopped (cancelled) session continues the same way.
fn follow_up(app: &tauri::AppHandle, task_id: &str, text: &str) -> Result<Session, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("The follow-up cannot be empty".into());
    }
    let current = app
        .state::<Sessions>()
        .load(task_id)?
        .ok_or("That task has no agent session")?;
    if current.state == AgentState::Closed || current.closing {
        return Err("The task is Done; its agent session is closed".into());
    }
    if !matches!(
        current.state,
        AgentState::Review | AgentState::Interrupted | AgentState::Cancelled | AgentState::Failed
    ) {
        return Err("Instructions can be sent once the agent's turn has ended".into());
    }
    let done = app
        .state::<Tasks>()
        .snapshot()?
        .tasks
        .iter()
        .any(|task| task.id == task_id && task.status == crate::tasks::Status::Done);
    if done {
        return Err("The task is Done; its agent session is closed".into());
    }
    // A merged merge request ends the work: only Finish is left (decision 047). Its state is
    // read now; when GitLab cannot be reached the last known state counts.
    let mut current = current;
    if let Workspace::Remote(workspace) = &mut current.workspace
        && tauri::async_runtime::block_on(app.state::<GitLab>().refresh_merge_request(workspace))
            .unwrap_or(false)
    {
        let state = workspace.merge_request_state.clone();
        let _ = update(app, task_id, |session| {
            if let Workspace::Remote(saved) = &mut session.workspace {
                saved.merge_request_state = state;
            }
            Ok(())
        });
    }
    if matches!(&current.workspace, Workspace::Remote(workspace) if workspace.merged()) {
        return Err("The merge request was merged; finish the task instead".into());
    }
    // Work pushed from elsewhere comes first, and the agent is told about it.
    let sent = match pull_task_branch(&current.workspace)? {
        Some((source, pulled)) => {
            let count = pulled.log.lines().count();
            let _ = update(app, task_id, |session| {
                session.add_message(
                    MessageRole::System,
                    format!(
                        "Pulled {count} commit{} from {source}:\n{}",
                        if count == 1 { "" } else { "s" },
                        pulled.log
                    ),
                )
            });
            pulled.prompt(&source, text)
        }
        None => text.to_owned(),
    };
    let shown = text;
    let text = sent.as_str();
    if app.state::<AgentTerminals>().live(task_id) {
        terminals::instruct(app, task_id, text)?;
        terminals::turn_started(app, task_id);
    } else {
        terminals::open(app, &current, Some(text))?;
    }
    update(app, task_id, |session| {
        session.add_message(MessageRole::User, shown.into())
    })
}

/// A provider's server for its interface in a terminal.
pub(crate) struct Served {
    pub(crate) url: String,
    pub(crate) password: String,
    pub(crate) conversation: String,
}

/// Starts OpenCode's server on the session's conversation (or a new one) and follows its
/// events. OpenCode takes no instructions beside its configuration: a new conversation's
/// first message carries them.
pub(crate) fn serve_opencode(
    app: &tauri::AppHandle,
    session: &Session,
    options: &AgentOptions,
    prompt: Option<&str>,
) -> Result<Served, String> {
    let saved = session.provider_session_id.as_deref();
    let prompt = prompt.map(|prompt| match saved {
        Some(_) => prompt.to_owned(),
        None => format!("{TERMINAL_AUTONOMY}\n\n{prompt}"),
    });
    let (child, reader, api, conversation) = start_opencode(
        session.workspace.folder(),
        prompt.as_deref(),
        options,
        saved,
    )?;
    let served = Served {
        url: api.base.clone(),
        password: api.password.clone(),
        conversation: conversation.clone(),
    };
    let follow = track(
        app,
        &session.task_id,
        Provider::Opencode,
        Started::OpenCode {
            child,
            reader,
            api,
            provider_id: conversation.clone(),
        },
        true,
    )?;
    update(app, &session.task_id, |session| {
        session.provider_session_id = Some(conversation);
        Ok(())
    })?;
    follow();
    Ok(served)
}

/// Lists a started provider's process; the returned step follows its output.
fn track(
    app: &tauri::AppHandle,
    task_id: &str,
    provider: Provider,
    started: Started,
    shown: bool,
) -> Result<Box<dyn FnOnce() + Send>, String> {
    let list = |mut child: Child, stdin, thread_id, opencode| -> Result<Arc<Running>, String> {
        let running = Arc::new(Running {
            provider,
            stdin,
            errors: error_tail(&mut child),
            child: Mutex::new(child),
            thread_id,
            opencode,
            shown,
        });
        app.state::<AgentProcesses>()
            .running
            .lock()
            .map_err(|_| "Agent processes are unavailable")?
            .insert(task_id.to_owned(), running.clone());
        Ok(running)
    };
    let (app, task_id) = (app.clone(), task_id.to_owned());
    Ok(match started {
        Started::Lines {
            child,
            stdin,
            reader,
            provider_id,
        } => {
            let running = list(child, Some(Mutex::new(stdin)), provider_id, None)?;
            Box::new(move || match provider {
                Provider::Claude => read_claude(app, task_id, running, reader),
                _ => read_codex(app, task_id, running, reader),
            })
        }
        Started::OpenCode {
            child,
            reader,
            api,
            provider_id,
        } => {
            let running = list(child, None, provider_id, Some(api))?;
            Box::new(move || read_opencode(app, task_id, running, reader))
        }
    })
}

/// One turn in the background on the session's saved conversation: the report Done asks for.
/// The model and effort are the conversation's own (Codex keeps them with the thread); the
/// conversation is in the profile it was started with.
/// `shown` is what the session keeps as the user's message.
fn resume_session(
    app: &tauri::AppHandle,
    current: &Session,
    text: &str,
    shown: &str,
) -> Result<Session, String> {
    let conversation = current
        .provider_session_id
        .as_deref()
        .ok_or("This session has no conversation to continue")?;
    let provider = current.provider;
    let started = start_provider(
        provider,
        current.workspace.folder(),
        text,
        &AgentOptions {
            profile: current
                .start
                .as_ref()
                .and_then(|start| start.profile.clone()),
            ..AgentOptions::default()
        },
        Some(conversation),
    )?;
    let follow = track(app, &current.task_id, provider, started, false)?;
    // Running before the output is read, so a quick turn's end finds the session running.
    let session = update(app, &current.task_id, |session| {
        session.add_message(MessageRole::User, shown.into())?;
        session.transition(AgentState::Running)
    })?;
    follow();
    Ok(session)
}

/// A deleted task takes its agent work with it: the process ends, its folder (worktree or
/// clone) is removed and then its session. A folder with uncommitted or unpushed work is
/// kept, with its session, and the task is not deleted; with `force` (a Done task) only the
/// folder is kept, whatever stands in its way, and its note is returned.
fn discard(app: &tauri::AppHandle, task_id: &str, force: bool) -> Result<Option<String>, String> {
    crate::tasks::schedules::forget(app, task_id)?;
    end_process(app, task_id)?;
    let sessions = app.state::<Sessions>();
    let Some(session) = sessions.load(task_id)? else {
        return Ok(None);
    };
    let removed = match &session.workspace {
        Workspace::Local(workspace) => sessions.cleanup_local_workspace(workspace),
        Workspace::Remote(workspace) => app
            .state::<GitLab>()
            .remove_clean_clone(task_id, workspace)
            .map(|cleanup| cleanup.removed),
    };
    let kept = if force && !matches!(removed, Ok(true)) {
        Some(crate::tasks::agents::kept_note(std::path::Path::new(
            session.workspace.folder(),
        )))
    } else if removed? {
        None
    } else {
        return Err(
            "The task's folder has changes that are not committed or pushed, so it and the agent session were kept. Commit or clean them in the folder first, or finish the task with Done."
                .into(),
        );
    };
    sessions.remove(task_id)?;
    let _ = app.emit("task-agent-removed", task_id);
    Ok(kept)
}

/// Before a task is deleted: its agent work goes (`discard`).
#[tauri::command]
pub async fn task_agent_discard(
    app: tauri::AppHandle,
    task_id: String,
    force: bool,
) -> Result<Option<String>, String> {
    blocking(move || discard(&app, &task_id, force)).await
}

/// Cancel: the work goes back to To Do (the caller moves the card). The agent is stopped, its
/// session is removed, and so is its folder, after what it holds was kept: committed to a
/// local task's branch, or the folder set aside. Returns what was kept and where.
#[tauri::command]
pub async fn task_agent_cancel(
    app: tauri::AppHandle,
    task_id: String,
) -> Result<Option<String>, String> {
    blocking(move || cancel(&app, &task_id)).await
}

fn cancel(app: &tauri::AppHandle, task_id: &str) -> Result<Option<String>, String> {
    let sessions = app.state::<Sessions>();
    let Some(session) = sessions.load(task_id)? else {
        return Ok(None);
    };
    if session.closing {
        return Err("The agent is writing the JIRA comment; the task is Done after it".into());
    }
    // Stopped first, so the end of its process is not taken for the end of a turn.
    if matches!(
        session.state,
        AgentState::Starting
            | AgentState::Running
            | AgentState::NeedsInput
            | AgentState::NeedsApproval
    ) {
        stop(app, task_id)?;
    } else {
        end_process(app, task_id)?;
    }
    let kept = match &session.workspace {
        Workspace::Local(workspace) => {
            let document = app.state::<Tasks>().snapshot()?;
            let task = document.tasks.iter().find(|task| task.id == task_id);
            let (message, _) = crate::tasks::agents::commit_message(
                "",
                &crate::tasks::agents::unfinished_title(
                    task.map(|task| task.title.as_str()).unwrap_or_default(),
                ),
                task.and_then(|task| task.jira.as_ref())
                    .map(|jira| jira.key.as_str()),
            );
            sessions.release_local_workspace(workspace, &message)?
        }
        Workspace::Remote(workspace) => {
            match app.state::<GitLab>().remove_clean_clone(task_id, workspace) {
                Ok(cleanup) if cleanup.removed => None,
                // The clone of a task is always `clones()/<task id>`.
                _ => {
                    let clone = app.state::<GitLab>().clones().join(&session.task_id);
                    Some(crate::tasks::agents::kept_note(
                        &crate::tasks::agents::set_aside(&clone)?,
                    ))
                }
            }
        }
    };
    sessions.remove(task_id)?;
    let _ = app.emit("task-agent-removed", task_id);
    Ok(kept)
}

/// The lock that says whose sessions these are, for as long as Mozaik runs.
pub struct SessionsOwner(#[allow(dead_code)] std::fs::File);

/// At start no agent runs yet: a session left working when Mozaik ended unexpectedly is
/// Interrupted, and one that was writing its JIRA report closes without it. Nothing changes
/// while another Mozaik runs, whose agents these may be.
pub fn recover_sessions(app: &tauri::AppHandle) {
    let sessions = app.state::<Sessions>();
    let Some(lock) = sessions.claim() else {
        return;
    };
    app.manage(SessionsOwner(lock));
    for session in sessions.list().unwrap_or_default() {
        let task_id = session.task_id.clone();
        if session.closing {
            let app = app.clone();
            // Its folder's check runs Git.
            std::thread::spawn(move || {
                let _ = close_session(
                    &app,
                    &task_id,
                    Some(
                        "Mozaik ended before the report was written; JIRA was not updated.".into(),
                    ),
                );
            });
            continue;
        }
        let next = match session.state {
            AgentState::Starting => AgentState::Failed,
            AgentState::Running | AgentState::NeedsInput | AgentState::NeedsApproval => {
                AgentState::Interrupted
            }
            _ => continue,
        };
        let _ = update(app, &task_id, |session| {
            session.end_turn_approvals()?;
            session.add_message(
                MessageRole::System,
                "Mozaik ended before the agent's turn did.".into(),
            )?;
            session.transition(next)
        });
    }
}

/// Sessions of tasks deleted before deleting also removed their work: at start their clean
/// folders and session files go; one with changes stays.
pub fn discard_orphans(app: &tauri::AppHandle) {
    let (Ok(document), Ok(sessions)) = (
        app.state::<Tasks>().snapshot(),
        app.state::<Sessions>().list(),
    ) else {
        return;
    };
    for session in sessions {
        if !document.tasks.iter().any(|task| task.id == session.task_id)
            && let Err(error) = discard(app, &session.task_id, false)
        {
            eprintln!(
                "Agent work of deleted task {} kept: {error}",
                session.task_id
            );
        }
    }
}

/// Ends the task's agent: its terminal and its provider process, whichever are there.
pub(crate) fn end_process(app: &tauri::AppHandle, task_id: &str) -> Result<(), String> {
    terminals::close(app, task_id);
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .remove(task_id);
    if let Some(running) = running
        && let Ok(mut child) = running.child.lock()
    {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

/// Waits for the process to end and saves the session: off the main thread.
#[tauri::command]
pub async fn task_agent_stop(app: tauri::AppHandle, task_id: String) -> Result<Session, String> {
    blocking(move || stop(&app, &task_id)).await
}

fn stop(app: &tauri::AppHandle, task_id: &str) -> Result<Session, String> {
    end_process(app, task_id)?;
    // Stopping the report Done asked for closes the session without it.
    if app
        .state::<Sessions>()
        .load(task_id)?
        .is_some_and(|session| session.closing)
    {
        close_session(
            app,
            task_id,
            Some("Stopped before the report was written; JIRA was not updated.".into()),
        )?;
        return app
            .state::<Sessions>()
            .load(task_id)?
            .map(Session::into_view)
            .ok_or_else(|| "That task has no agent session".into());
    }
    update(app, task_id, |session| {
        session.transition(AgentState::Cancelled)
    })
}

/// Finish, or a move to Done, of a task with agent work (decision 047), whose agent is not
/// working. Nothing about the
/// merge request holds it back: the agent's process ends, the task branch is pulled
/// (`--ff-only`), the merge request's state is read for the card, and the task is Done. A
/// JIRA task whose settings ask for a report has its agent write it in one more turn, sent to
/// JIRA when that turn ends; then (or at once without a report) the session closes and its
/// folder goes if it is clean and pushed.
#[tauri::command]
pub async fn task_agent_complete(
    app: tauri::AppHandle,
    task_id: String,
) -> Result<CompletionResult, String> {
    let current = app
        .state::<Sessions>()
        .load(&task_id)?
        .ok_or("That task has no agent session")?;
    if current.state == AgentState::Closed || current.closing {
        return Err("The task is Done already".into());
    }
    if !matches!(
        current.state,
        AgentState::Review
            | AgentState::PublishFailed
            | AgentState::Failed
            | AgentState::Cancelled
            | AgentState::Interrupted
    ) {
        return Err("Stop the agent before finishing the task".into());
    }
    end_process(&app, &task_id)?;
    let mut warnings = Vec::new();
    let workspace = current.workspace.clone();
    match blocking(move || pull_task_branch(&workspace)).await {
        Ok(Some((source, pulled))) => {
            let count = pulled.log.lines().count();
            update(&app, &task_id, |session| {
                session.add_message(
                    MessageRole::System,
                    format!(
                        "Pulled {count} commit{} from {source}:\n{}",
                        if count == 1 { "" } else { "s" },
                        pulled.log
                    ),
                )
            })?;
        }
        Ok(None) => {}
        Err(error) => warnings.push(error),
    }
    if let Workspace::Remote(mut workspace) = current.workspace.clone() {
        match app
            .state::<GitLab>()
            .refresh_merge_request(&mut workspace)
            .await
        {
            Ok(true) => {
                update(&app, &task_id, |session| {
                    if let Workspace::Remote(saved) = &mut session.workspace {
                        saved.merge_request_state = workspace.merge_request_state;
                        saved.merge_request_url = workspace.merge_request_url;
                    }
                    Ok(())
                })?;
            }
            Ok(false) => {}
            Err(error) => warnings.push(format!(
                "The merge request's state could not be read: {error}"
            )),
        }
    }
    let (document, _) = app
        .state::<Tasks>()
        .update(|document| document.complete_agent_work(&task_id))?;
    let _ = app.emit("tasks-changed", &document);
    let jira_key = document
        .tasks
        .iter()
        .find(|task| task.id == task_id)
        .and_then(|task| task.jira.as_ref())
        .map(|jira| jira.key.clone());
    let report = jira_key
        .clone()
        .filter(|_| crate::tasks::jira::report_wanted(&app));
    if let Some(key) = report {
        let session = update(&app, &task_id, |session| {
            session.closing = true;
            Ok(())
        })?;
        let prompt = report_prompt(&key, &session.workspace);
        let shown = format!("Write the comment for {key} in JIRA.");
        let started = {
            let app = app.clone();
            let session = app
                .state::<Sessions>()
                .load(&task_id)?
                .ok_or("That task has no agent session")?;
            blocking(move || resume_session(&app, &session, &prompt, &shown)).await
        };
        match started {
            Ok(_) => {
                limit_report(&app, &task_id);
                return Ok(CompletionResult {
                    completed: true,
                    cleanup_required: false,
                    workspace_removed: false,
                    reporting: true,
                    warning: joined(warnings),
                });
            }
            Err(error) => warnings.push(format!(
                "The agent could not write the comment, so none was added in JIRA: {error}"
            )),
        }
    }
    // Without a comment (or when it could not be asked for) the issue still moves.
    if jira_key.is_some()
        && let Err(error) = crate::tasks::jira::move_to_done(&app, &task_id).await
    {
        warnings.push(format!("JIRA was not moved to Done: {error}"));
    }
    let (removed, warning) = close_session(&app, &task_id, None)?;
    warnings.extend(warning);
    Ok(CompletionResult {
        completed: true,
        cleanup_required: !removed,
        workspace_removed: removed,
        reporting: false,
        warning: joined(warnings),
    })
}

fn joined(warnings: Vec<String>) -> Option<String> {
    (!warnings.is_empty()).then(|| warnings.join(" "))
}

/// Reads the state of a remote task's merge request again: when its details open, on the
/// board's opening for tasks in In Review, and on the user's Refresh; never on a timer.
#[tauri::command]
pub async fn task_agent_refresh_merge_request(
    app: tauri::AppHandle,
    task_id: String,
) -> Result<Session, String> {
    let current = app
        .state::<Sessions>()
        .load(&task_id)?
        .ok_or("That task has no agent session")?;
    let Workspace::Remote(mut workspace) = current.workspace else {
        return Err("Local work has no merge request".into());
    };
    app.state::<GitLab>()
        .refresh_merge_request(&mut workspace)
        .await?;
    update(&app, &task_id, |session| {
        if let Workspace::Remote(saved) = &mut session.workspace {
            saved.merge_request_state = workspace.merge_request_state;
            saved.merge_request_url = workspace.merge_request_url;
        }
        Ok(())
    })
}

#[tauri::command]
pub async fn task_agent_retry_publish(
    app: tauri::AppHandle,
    task_id: String,
) -> Result<Session, String> {
    let current = app
        .state::<Sessions>()
        .load(&task_id)?
        .ok_or("That task has no agent session")?;
    if current.state != AgentState::PublishFailed {
        return Err("Only a failed publish can be retried".into());
    }
    let Workspace::Remote(mut workspace) = current.workspace else {
        return Err("Local work has nothing to publish".into());
    };
    let task = app
        .state::<Tasks>()
        .snapshot()?
        .tasks
        .into_iter()
        .find(|task| task.id == task_id)
        .ok_or("That task no longer exists")?;
    let summary = current.result_summary.as_deref().unwrap_or("");
    // The turn's commit usually exists already (the push failed); if the commit itself
    // failed, the agent's message is gone with its answer and the fallback is used.
    let (message, _) = crate::tasks::agents::commit_message(
        summary,
        &task.title,
        task.jira.as_ref().map(|jira| jira.key.as_str()),
    );
    crate::tasks::gitlab::publish(
        &app.state::<GitLab>(),
        &mut workspace,
        &task.title,
        &message,
        summary,
    )
    .await?;
    update(&app, &task_id, |session| {
        session.workspace = Workspace::Remote(workspace);
        session.publish_error = None;
        session.transition(AgentState::Review)
    })
}

/// OpenCode's reply is an HTTP request that may wait up to its timeout: off the main thread.
#[tauri::command]
pub async fn task_agent_resolve_approval(
    app: tauri::AppHandle,
    task_id: String,
    approval_id: String,
    allow: bool,
) -> Result<Session, String> {
    blocking(move || resolve_approval(&app, &task_id, &approval_id, allow)).await
}

fn resolve_approval(
    app: &tauri::AppHandle,
    task_id: &str,
    approval_id: &str,
    allow: bool,
) -> Result<Session, String> {
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .get(task_id)
        .cloned()
        .ok_or("That agent is no longer running")?;
    let current = app
        .state::<Sessions>()
        .load(task_id)?
        .ok_or("That task has no agent session")?;
    let approval = current
        .approvals
        .iter()
        .find(|approval| approval.id == approval_id)
        .ok_or("That approval no longer exists")?;
    let request_id = approval
        .provider_request_id
        .clone()
        .ok_or("That approval cannot be answered")?;
    match running.provider {
        Provider::Codex => send(
            stdio(&running)?,
            &json!({"jsonrpc":"2.0","id":request_id,"result":{
                "decision":if allow { "accept" } else { "decline" }
            }}),
        )?,
        Provider::Claude => send(
            stdio(&running)?,
            &json!({"type":"control_response","response":{
                "subtype":"success","request_id":request_id,
                "response":{"behavior":if allow { "allow" } else { "deny" }}
            }}),
        )?,
        Provider::Opencode => {
            let request_id = request_id
                .as_str()
                .filter(|id| {
                    id.chars().all(|character| {
                        character.is_ascii_alphanumeric() || "-_".contains(character)
                    })
                })
                .ok_or("OpenCode returned an invalid permission ID")?;
            running
                .opencode
                .as_ref()
                .ok_or("The OpenCode API is unavailable")?
                .post(
                    &format!(
                        "/api/session/{}/permission/{request_id}/reply",
                        running.thread_id
                    ),
                    json!({"decision":if allow { "once" } else { "reject" }}),
                )?;
        }
    }
    update(app, task_id, |session| {
        session.resolve_approval(
            approval_id,
            if allow {
                crate::tasks::agents::ApprovalDecision::Allowed
            } else {
                crate::tasks::agents::ApprovalDecision::Denied
            },
        )
    })
}
