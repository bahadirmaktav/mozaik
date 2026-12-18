//! A narrow stdio MCP bridge for the Tasks and Notes modules. `mozaik --mcp` speaks MCP to an agent and
//! exchanges authenticated files with one running Mozaik process; only the app process reads
//! tasks, talks to JIRA, or starts an agent. No port or renderer permission is opened.
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::Manager;

const MAX_REQUEST: u64 = 256 * 1024;
const WAIT: Duration = Duration::from_secs(150);
const MODERN_PROTOCOL: &str = "2026-07-28";
const LEGACY_PROTOCOL: &str = "2025-11-25";
static ACTIVE: OnceLock<Mutex<Option<Pointer>>> = OnceLock::new();

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Pointer {
    folder: PathBuf,
    token: String,
    pid: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeRequest {
    token: String,
    tool: String,
    arguments: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeResponse {
    result: Option<Value>,
    error: Option<String>,
}

fn pointer_path() -> PathBuf {
    std::env::temp_dir().join("mozaik-tasks-mcp.json")
}

pub struct Bridge {
    _watcher: Option<notify::RecommendedWatcher>,
}

/// Publishes this running app as the current MCP target and watches authenticated requests.
pub fn start(app: &tauri::AppHandle) -> Bridge {
    let started = (|| -> Result<(_, Pointer), String> {
        let folder = app
            .path()
            .app_local_data_dir()
            .map_err(|error| error.to_string())?
            .join("mcp")
            .join(std::process::id().to_string());
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let pointer = Pointer {
            folder: folder.clone(),
            token: uuid::Uuid::new_v4().to_string(),
            pid: std::process::id(),
        };
        crate::files::atomic_write(
            &pointer_path(),
            &serde_json::to_vec(&pointer).map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
        let watched = folder.clone();
        let token = pointer.token.clone();
        let handle = app.clone();
        let mut watcher = notify::recommended_watcher(move |_event| {
            for (id, request) in take(&watched, &token) {
                let app = handle.clone();
                let folder = watched.clone();
                tauri::async_runtime::spawn(async move {
                    let response = match execute(&app, request).await {
                        Ok(result) => BridgeResponse {
                            result: Some(result),
                            error: None,
                        },
                        Err(error) => BridgeResponse {
                            result: None,
                            error: Some(error),
                        },
                    };
                    let _ = crate::files::atomic_write(
                        &folder.join(format!("{id}.response")),
                        &serde_json::to_vec(&response).unwrap_or_default(),
                    );
                });
            }
        })
        .map_err(|error| error.to_string())?;
        watcher
            .watch(&folder, RecursiveMode::NonRecursive)
            .map_err(|error| error.to_string())?;
        Ok((watcher, pointer))
    })();
    match started {
        Ok((watcher, pointer)) => {
            *ACTIVE.get_or_init(Default::default).lock().unwrap() = Some(pointer);
            Bridge {
                _watcher: Some(watcher),
            }
        }
        Err(error) => {
            eprintln!("mozaik: Tasks MCP is unavailable: {error}");
            Bridge { _watcher: None }
        }
    }
}

pub fn stop() {
    let Some(active) = ACTIVE.get() else { return };
    let Ok(mut active) = active.lock() else {
        return;
    };
    let Some(pointer) = active.take() else { return };
    let current = fs::read(pointer_path())
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Pointer>(&bytes).ok());
    if current
        .as_ref()
        .is_some_and(|item| item.token == pointer.token)
    {
        let _ = fs::remove_file(pointer_path());
    }
    let _ = fs::remove_dir_all(pointer.folder);
}

fn take(folder: &Path, token: &str) -> Vec<(String, BridgeRequest)> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let id = path.file_stem()?.to_str()?.to_owned();
            if path.extension().and_then(|value| value.to_str()) != Some("request")
                || uuid::Uuid::parse_str(&id).is_err()
                || !entry.metadata().is_ok_and(|meta| meta.len() <= MAX_REQUEST)
            {
                return None;
            }
            let processing = folder.join(format!("{id}.processing"));
            fs::rename(&path, &processing).ok()?;
            let request = fs::read(&processing)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<BridgeRequest>(&bytes).ok());
            let _ = fs::remove_file(processing);
            request
                .filter(|request| request.token == token)
                .map(|request| (id, request))
        })
        .collect()
}

async fn execute(app: &tauri::AppHandle, request: BridgeRequest) -> Result<Value, String> {
    let arguments = request.arguments;
    match request.tool.as_str() {
        "tasks_list" => list(app),
        "tasks_add" => add(app, arguments).await,
        "tasks_update" => update(app, arguments).await,
        "tasks_start" => start_work(app, arguments).await,
        "tasks_cancel_schedule" => {
            let task_id = text(&arguments, "taskId")?.ok_or("taskId is required")?;
            uuid::Uuid::parse_str(&task_id).map_err(|_| "Invalid task ID")?;
            crate::tasks::schedules::task_schedule_cancel(app.clone(), task_id.clone()).await?;
            Ok(json!({ "cancelled": task_id }))
        }
        "notes_list" => {
            only(&arguments, &[])?;
            let listing = crate::notes::in_folder(app.clone(), crate::notes::scan).await?;
            Ok(json!({
                "groups": listing.groups,
                "notes": listing.notes,
                "truncated": listing.truncated,
            }))
        }
        "notes_read" => {
            only(&arguments, &["path"])?;
            let path = note_path(&text(&arguments, "path")?.ok_or("path is required")?);
            let read = path.clone();
            let note =
                crate::notes::in_folder(app.clone(), move |root| crate::notes::read(root, &read))
                    .await?;
            Ok(note_value(&path, &note))
        }
        "notes_write" => {
            only(&arguments, &["path", "text", "revision", "append"])?;
            let path = text(&arguments, "path")?.ok_or("path is required")?;
            let body = text(&arguments, "text")?.ok_or("text is required")?;
            let revision = text(&arguments, "revision")?;
            let append = match arguments.get("append") {
                None | Some(Value::Null) => false,
                Some(Value::Bool(value)) => *value,
                Some(_) => return Err("append must be a boolean".into()),
            };
            let (path, note) = crate::notes::in_folder(app.clone(), move |root| {
                crate::notes::put(root, &path, &body, revision.as_deref(), append)
            })
            .await?;
            let mut value = note_value(&path, &note);
            value.as_object_mut().map(|object| object.remove("text"));
            Ok(value)
        }
        _ => Err("Unknown Mozaik MCP tool".into()),
    }
}

/// A note's path relative to the notes folder, `.md` added when the title is given alone.
fn note_path(path: &str) -> String {
    let path = path.trim().trim_matches('/');
    if path.len() > 3 && path[path.len() - 3..].eq_ignore_ascii_case(".md") {
        path.to_owned()
    } else {
        format!("{path}.md")
    }
}

/// What an agent needs of a note: where it is, its text and the revision a replace names.
fn note_value(path: &str, note: &crate::files::FileData) -> Value {
    json!({ "path": path, "text": note.text, "revision": note.revision })
}

/// A string argument: absent or `null` is `None`, any other type is refused.
fn text(arguments: &Value, name: &str) -> Result<Option<String>, String> {
    match arguments.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(format!("{name} must be a string")),
    }
}

fn only(arguments: &Value, names: &[&str]) -> Result<(), String> {
    let object = arguments.as_object().ok_or("Arguments must be an object")?;
    match object.keys().find(|key| !names.contains(&key.as_str())) {
        Some(key) => Err(format!("Unknown argument {key}")),
        None => Ok(()),
    }
}

/// The board, the scheduled starts and each task's agent session as the panel shows them:
/// a session's conversation is left out (its count and the agent's summary stay).
fn list(app: &tauri::AppHandle) -> Result<Value, String> {
    let document = app.state::<crate::tasks::Tasks>().snapshot()?;
    let schedules = app.state::<crate::tasks::schedules::Schedules>().list()?;
    let sessions = app.state::<crate::tasks::agents::Sessions>().list()?;
    let mut value = serde_json::to_value(document).map_err(|error| error.to_string())?;
    value["schedules"] = schedules
        .iter()
        .map(scheduled)
        .collect::<Result<Vec<_>, _>>()?
        .into();
    value["agentSessions"] = sessions
        .iter()
        .map(|session| {
            let mut value = serde_json::to_value(session).map_err(|error| error.to_string())?;
            if let Some(object) = value.as_object_mut() {
                object.remove("messages");
                object.insert("messageCount".into(), session.messages.len().into());
                object.insert(
                    "pendingApprovals".into(),
                    session
                        .approvals
                        .iter()
                        .filter(|approval| approval.resolved_at.is_none())
                        .count()
                        .into(),
                );
                object.remove("approvals");
            }
            Ok(value)
        })
        .collect::<Result<Vec<_>, String>>()?
        .into();
    Ok(value)
}

/// A local task, or a JIRA issue by its key (as the panel's add, whoever it is assigned to),
/// at the end of To Do.
async fn add(app: &tauri::AppHandle, arguments: Value) -> Result<Value, String> {
    only(
        &arguments,
        &["title", "description", "priority", "labels", "jiraKey"],
    )?;
    if let Some(key) = text(&arguments, "jiraKey")? {
        if ["title", "description", "priority", "labels"]
            .iter()
            .any(|name| arguments.get(*name).is_some_and(|value| !value.is_null()))
        {
            return Err("A JIRA task's title, description, priority and labels are JIRA's".into());
        }
        let document = crate::tasks::jira::add_issue(app, &key, crate::tasks::Status::Todo).await?;
        let task = document
            .tasks
            .iter()
            .find(|task| {
                task.jira
                    .as_ref()
                    .is_some_and(|jira| jira.key.eq_ignore_ascii_case(&key))
            })
            .ok_or("The JIRA task was not added")?;
        return Ok(json!({ "taskId": task.id, "title": task.title }));
    }
    let title = text(&arguments, "title")?.ok_or("Give a title or a jiraKey")?;
    let labels: Vec<String> = match arguments.get("labels") {
        None | Some(Value::Null) => Vec::new(),
        Some(value) => {
            serde_json::from_value(value.clone()).map_err(|_| "labels must be a list of strings")?
        }
    };
    let patch = serde_json::from_value(json!({
        "descriptionMarkdown": text(&arguments, "description")?,
        "priority": text(&arguments, "priority")?,
    }))
    .map_err(|error| format!("Invalid task: {error}"))?;
    let id = crate::tasks::add_local(app, title.clone(), labels, patch).await?;
    Ok(json!({ "taskId": id, "title": title }))
}

/// Edits a task or moves it between To Do, In Progress and In Review, as its details do.
/// Done stays the user's in the panel: it removes an agent's worktree or clone.
async fn update(app: &tauri::AppHandle, arguments: Value) -> Result<Value, String> {
    only(
        &arguments,
        &[
            "taskId",
            "title",
            "description",
            "priority",
            "labels",
            "status",
        ],
    )?;
    let task_id = text(&arguments, "taskId")?.ok_or("taskId is required")?;
    let status = text(&arguments, "status")?;
    if status.as_deref() == Some("done") {
        return Err("Only the user moves a task to Done, in Mozaik's Tasks panel".into());
    }
    let document = app.state::<crate::tasks::Tasks>().snapshot()?;
    let task = document
        .tasks
        .iter()
        .find(|task| task.id == task_id)
        .ok_or("The task no longer exists")?;
    if task.status == crate::tasks::Status::Done {
        return Err("The task is done; only the user changes it, in Mozaik's Tasks panel".into());
    }
    let mut patch = serde_json::Map::new();
    for (from, to) in [
        ("title", "title"),
        ("description", "descriptionMarkdown"),
        ("priority", "priority"),
        ("status", "status"),
    ] {
        if let Some(value) = text(&arguments, from)? {
            patch.insert(to.into(), value.into());
        }
    }
    if let Some(labels) = arguments.get("labels").filter(|value| !value.is_null()) {
        patch.insert("labels".into(), labels.clone());
    }
    if patch.is_empty() {
        return Err("Nothing to change".into());
    }
    let patch =
        serde_json::from_value(patch.into()).map_err(|error| format!("Invalid change: {error}"))?;
    let document =
        crate::tasks::tasks_update_task(app.clone(), app.state(), task_id.clone(), patch).await?;
    let task = document
        .tasks
        .iter()
        .find(|task| task.id == task_id)
        .ok_or("The task no longer exists")?;
    serde_json::to_value(task).map_err(|error| error.to_string())
}

/// Start work, now or at `at`, in a local repository or a project of the GitLab group, with
/// the Start work form's defaults: a typed local branch that exists is worked on, a new one
/// starts from the base ref (the repository's checked-out branch when none is given); the
/// merge request targets the project's default branch when none is given.
async fn start_work(app: &tauri::AppHandle, arguments: Value) -> Result<Value, String> {
    only(
        &arguments,
        &[
            "taskId", "provider", "prompt", "model", "effort", "at", "local", "gitlab",
        ],
    )?;
    let common = json!({
        "taskId": text(&arguments, "taskId")?.ok_or("taskId is required")?,
        "provider": text(&arguments, "provider")?.ok_or("provider is required")?,
        "prompt": text(&arguments, "prompt")?.ok_or("prompt is required")?,
        "model": text(&arguments, "model")?,
        "effort": text(&arguments, "effort")?,
    });
    let at = text(&arguments, "at")?
        .map(|value| parse_time(&value))
        .transpose()?;
    let place = |name: &str| {
        arguments
            .get(name)
            .filter(|value| !value.is_null())
            .cloned()
    };
    let schedule = match (place("local"), place("gitlab")) {
        (Some(local), None) => {
            only(&local, &["repository", "branch", "baseRef"])?;
            let repository = text(&local, "repository")?.ok_or("local.repository is required")?;
            let branch = text(&local, "branch")?
                .ok_or("local.branch is required")?
                .trim()
                .to_owned();
            let branches =
                crate::tasks::agents::task_local_branches(app.clone(), repository.clone()).await?;
            let existing = branches.local.contains(&branch);
            // An existing branch is worked on as it is: its base ref only has to differ.
            let base = match text(&local, "baseRef")? {
                Some(base) => base,
                None if existing => branches.current.clone().unwrap_or_else(|| "HEAD".into()),
                None => branches
                    .current
                    .clone()
                    .ok_or("The repository has no branch checked out; give local.baseRef")?,
            };
            let mut request = common.clone();
            request["repository"] = repository.into();
            request["branch"] = branch.into();
            request["baseRef"] = base.into();
            request["existingBranch"] = existing.into();
            let request = serde_json::from_value(request)
                .map_err(|error| format!("Invalid start: {error}"))?;
            match at {
                Some(at) => Some(
                    crate::tasks::schedules::task_schedule_local(app.clone(), request, at).await?,
                ),
                None => {
                    crate::tasks::agent_processes::task_agent_start_local(app.clone(), request)
                        .await?;
                    None
                }
            }
        }
        (None, Some(gitlab)) => {
            only(&gitlab, &["project", "sourceBranch", "targetBranch"])?;
            let path = text(&gitlab, "project")?.ok_or("gitlab.project is required")?;
            let projects = crate::tasks::gitlab::task_gitlab_projects(app.state()).await?;
            let project = projects
                .iter()
                .find(|project| {
                    project
                        .path_with_namespace
                        .eq_ignore_ascii_case(path.trim())
                })
                .ok_or_else(|| {
                    let known: Vec<&str> = projects
                        .iter()
                        .take(50)
                        .map(|project| project.path_with_namespace.as_str())
                        .collect();
                    format!(
                        "GitLab project {path} is not in the group set in Mozaik; its projects: {}",
                        known.join(", ")
                    )
                })?;
            let target = match text(&gitlab, "targetBranch")? {
                Some(target) => target,
                None => project
                    .default_branch
                    .clone()
                    .ok_or("The project has no default branch; give gitlab.targetBranch")?,
            };
            let mut request = common.clone();
            request["projectId"] = project.id.into();
            request["targetBranch"] = target.into();
            request["sourceBranch"] = text(&gitlab, "sourceBranch")?
                .ok_or("gitlab.sourceBranch is required")?
                .into();
            let request = serde_json::from_value(request)
                .map_err(|error| format!("Invalid start: {error}"))?;
            match at {
                Some(at) => Some(
                    crate::tasks::schedules::task_schedule_remote(app.clone(), request, at).await?,
                ),
                None => {
                    crate::tasks::agent_processes::task_agent_start_remote(app.clone(), request)
                        .await?;
                    None
                }
            }
        }
        _ => return Err("Give either local or gitlab".into()),
    };
    match schedule {
        Some(schedule) => Ok(json!({ "scheduled": scheduled(&schedule)? })),
        None => Ok(json!({ "started": common["taskId"] })),
    }
}

/// A kept schedule with its time also as an RFC 3339 UTC timestamp, for the agent to read.
fn scheduled(schedule: &crate::tasks::schedules::Schedule) -> Result<Value, String> {
    let mut value = serde_json::to_value(schedule).map_err(|error| error.to_string())?;
    if let Some(object) = value.as_object_mut() {
        object.insert(
            "atUtc".into(),
            crate::tasks::rfc3339(schedule.at / 1_000).into(),
        );
    }
    Ok(value)
}

/// An RFC 3339 date and time with its offset (`2026-12-10T09:30:00+03:00`, `…Z`), in
/// milliseconds since the Unix epoch. A time without an offset is refused: the agent's and
/// Mozaik's time zones may differ.
fn parse_time(text: &str) -> Result<u64, String> {
    let invalid = || {
        format!(
            "Invalid time {text:?}: use RFC 3339 with an offset, for example 2026-12-10T09:30:00+03:00"
        )
    };
    let text = text.trim();
    let number = |part: &str| -> Result<i64, String> {
        if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(invalid());
        }
        part.parse().map_err(|_| invalid())
    };
    let (date, rest) = text.split_once(['T', 't', ' ']).ok_or_else(invalid)?;
    let mut date = date.split('-');
    let (Some(year), Some(month), Some(day), None) =
        (date.next(), date.next(), date.next(), date.next())
    else {
        return Err(invalid());
    };
    let (year, month, day) = (number(year)?, number(month)?, number(day)?);
    let (clock, offset) = if let Some(clock) = rest.strip_suffix(['Z', 'z']) {
        (clock, 0)
    } else {
        let at = rest.rfind(['+', '-']).ok_or_else(invalid)?;
        let (clock, offset) = rest.split_at(at);
        let sign = if offset.starts_with('-') { -1 } else { 1 };
        let (hours, minutes) = offset[1..].split_once(':').ok_or_else(invalid)?;
        let (hours, minutes) = (number(hours)?, number(minutes)?);
        if hours > 23 || minutes > 59 {
            return Err(invalid());
        }
        (clock, sign * (hours * 60 + minutes) * 60)
    };
    let clock = clock.split_once('.').map_or(clock, |(whole, _)| whole);
    let mut clock = clock.split(':');
    let (Some(hour), Some(minute), second, None) =
        (clock.next(), clock.next(), clock.next(), clock.next())
    else {
        return Err(invalid());
    };
    let (hour, minute, second) = (
        number(hour)?,
        number(minute)?,
        second.map(number).transpose()?.unwrap_or(0),
    );
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return Err(invalid()),
    };
    if !(1970..=9999).contains(&year)
        || !(1..=days_in_month).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return Err(invalid());
    }
    // Days-from-civil (Howard Hinnant), the inverse of `tasks::rfc3339`.
    let (y, m) = if month <= 2 {
        (year - 1, month + 9)
    } else {
        (year, month - 3)
    };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * m + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let seconds = days * 86_400 + hour * 3_600 + minute * 60 + second - offset;
    u64::try_from(seconds)
        .map(|seconds| seconds * 1_000)
        .map_err(|_| invalid())
}

const INSTRUCTIONS: &str = "Tools of the running Mozaik app. Notes: notes are Markdown files of the notes folder the user chose, named by their title, in groups (subfolders); notes_list shows them, notes_read reads one, notes_write adds a note (creating its groups), appends to one, or replaces one read before. Tasks: tasks_list shows the tasks, scheduled starts and agent sessions. tasks_add adds a local task or a JIRA issue by its key. tasks_update edits a task or moves one without agent work between todo, in_progress and in_review (agent work moves with its agent; Done and deletion stay the user's in the panel). tasks_start starts or schedules a coding agent on a task in a local repository or a GitLab project, on a branch of its own: never its base ref, the merge request's target, or a branch checked out in a worktree.";

fn tools() -> Value {
    let priority = json!({"type":"string","enum":["low","medium","high"]});
    let labels = json!({"type":"array","items":{"type":"string"}});
    json!([
        {"name":"tasks_list","description":"List Mozaik's tasks with their board state, the scheduled agent starts and each task's agent session (state, workspace, summary).","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"tasks_add","description":"Add a task at the end of Mozaik's To Do column: a local task with a title, or a JIRA issue by its key as the panel adds one (it need not be assigned to the user; JIRA must be connected in Mozaik, and a JIRA task's fields are JIRA's).","inputSchema":{"type":"object","properties":{
            "title":{"type":"string","description":"A local task's title"},
            "description":{"type":"string","description":"A local task's Markdown description"},
            "priority":priority,
            "labels":labels,
            "jiraKey":{"type":"string","description":"Instead of a title: a JIRA issue key, for example MOZ-42"}
        },"additionalProperties":false}},
        {"name":"tasks_update","description":"Change a task as its details do: title, description, priority and labels of a local task, and the column of a task that is not done and has no agent work (agent work moves with its agent). Moving to or out of Done is the user's, in the panel.","inputSchema":{"type":"object","properties":{
            "taskId":{"type":"string"},
            "title":{"type":"string"},
            "description":{"type":"string","description":"Markdown"},
            "priority":priority,
            "labels":labels,
            "status":{"type":"string","enum":["todo","in_progress","in_review"]}
        },"required":["taskId"],"additionalProperties":false}},
        {"name":"tasks_start","description":"Start a coding agent on a task now, or schedule it with at, in a local Git repository (a worktree) or a project of the GitLab group set in Mozaik (a clone that pushes and opens one merge request). A new schedule replaces the task's earlier one.","inputSchema":{"type":"object","properties":{
            "taskId":{"type":"string"},
            "provider":{"type":"string","enum":["codex","claude","opencode"]},
            "prompt":{"type":"string","description":"What the agent does: the task's title and description, followed by its saved agentPrompt (additional instructions) when it has one"},
            "model":{"type":"string","description":"Omit for the provider's default"},
            "effort":{"type":"string","description":"Omit for the default"},
            "at":{"type":"string","description":"Omit to start now; otherwise RFC 3339 with an offset, for example 2026-12-10T09:30:00+03:00, within a year. Mozaik must be running then."},
            "local":{"type":"object","properties":{
                "repository":{"type":"string","description":"Absolute path of the repository's root folder"},
                "branch":{"type":"string","description":"The task's branch: a new name, or an existing local branch that is not checked out anywhere"},
                "baseRef":{"type":"string","description":"Where a new branch starts; omit for the repository's checked-out branch"}
            },"required":["repository","branch"],"additionalProperties":false},
            "gitlab":{"type":"object","properties":{
                "project":{"type":"string","description":"The project's path, for example team/api"},
                "sourceBranch":{"type":"string","description":"The task's new branch"},
                "targetBranch":{"type":"string","description":"Omit for the project's default branch"}
            },"required":["project","sourceBranch"],"additionalProperties":false}
        },"required":["taskId","provider","prompt"],"additionalProperties":false}},
        {"name":"tasks_cancel_schedule","description":"Cancel a task's scheduled agent start, or clear one that failed.","inputSchema":{"type":"object","properties":{"taskId":{"type":"string"}},"required":["taskId"],"additionalProperties":false}},
        {"name":"notes_list","description":"List the groups and notes of Mozaik's notes folder: each note's path (groups/Title.md), title and modification time.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"notes_read","description":"Read a note's Markdown text and its revision.","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"The note's path from notes_list, for example Rust/Async/Pinning.md"}},"required":["path"],"additionalProperties":false}},
        {"name":"notes_write","description":"Write a Markdown note. A new path creates the note and any missing groups, never replacing a file. For an existing note, append adds the text at its end; otherwise the whole text is replaced, only with the revision notes_read gave.","inputSchema":{"type":"object","properties":{
            "path":{"type":"string","description":"Groups and title, for example Rust/Async/Pinning (.md optional); the title is the file name"},
            "text":{"type":"string","description":"Markdown"},
            "append":{"type":"boolean","description":"Add the text after a blank line at the note's end"},
            "revision":{"type":"string","description":"For a replace: the revision from notes_read"}
        },"required":["path","text"],"additionalProperties":false}}
    ])
}

fn bridge(tool: &str, arguments: Value) -> Result<Value, String> {
    let pointer: Pointer =
        serde_json::from_slice(&fs::read(pointer_path()).map_err(|_| "Mozaik is not running")?)
            .map_err(|_| "Mozaik's MCP connection is unavailable")?;
    if !pointer.folder.is_dir() {
        return Err("Mozaik is not running".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let request = BridgeRequest {
        token: pointer.token,
        tool: tool.to_owned(),
        arguments,
    };
    let partial = pointer.folder.join(format!("{id}.part"));
    fs::write(
        &partial,
        serde_json::to_vec(&request).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    fs::rename(&partial, pointer.folder.join(format!("{id}.request")))
        .map_err(|error| error.to_string())?;
    let response = pointer.folder.join(format!("{id}.response"));
    let until = Instant::now() + WAIT;
    while Instant::now() < until {
        if let Ok(bytes) = fs::read(&response) {
            let _ = fs::remove_file(&response);
            let response: BridgeResponse =
                serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
            return response
                .result
                .ok_or_else(|| response.error.unwrap_or("Mozaik request failed".into()));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    Err("Mozaik did not answer the MCP request".into())
}

fn tool_result(result: Result<Value, String>) -> Value {
    let (value, is_error) = match result {
        Ok(value) => (
            serde_json::to_string_pretty(&value).unwrap_or_else(|_| "null".into()),
            false,
        ),
        Err(error) => (error, true),
    };
    json!({"content":[{"type":"text","text":value}],"isError":is_error})
}

/// Dual-era MCP over newline-delimited JSON-RPC on stdin/stdout.
pub fn serve() -> Result<(), String> {
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = line.map_err(|error| error.to_string())?;
        let request: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let Some(id) = request.get("id").cloned() else {
            continue;
        };
        let method = request.get("method").and_then(Value::as_str).unwrap_or("");
        let result: Result<Value, String> = match method {
            "initialize" => Ok(
                json!({"protocolVersion":LEGACY_PROTOCOL,"capabilities":{"tools":{}},"serverInfo":{"name":"mozaik","version":env!("CARGO_PKG_VERSION")},"instructions":INSTRUCTIONS}),
            ),
            "server/discover" => Ok(json!({
                "resultType":"complete",
                "supportedVersions":[MODERN_PROTOCOL],
                "capabilities":{"tools":{}},
                "_meta":{"io.modelcontextprotocol/serverInfo":{"name":"mozaik","version":env!("CARGO_PKG_VERSION")}},
                "instructions":INSTRUCTIONS,
                "cacheScope":"public"
            })),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({"tools":tools()})),
            "tools/call" => {
                let params = request.get("params").cloned().unwrap_or_default();
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                Ok(tool_result(bridge(name, arguments)))
            }
            _ => Err("Method not found".into()),
        };
        let response = match result {
            Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
            Err(error) => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":error}}),
        };
        writeln!(stdout, "{}", response).map_err(|error| error.to_string())?;
        stdout.flush().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_need_an_offset_and_are_read_in_utc() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Ok(0));
        assert_eq!(
            parse_time("2026-12-10T09:30:00+03:00"),
            parse_time("2026-12-10T06:30:00Z")
        );
        assert_eq!(
            parse_time("2026-12-10T06:30Z"),
            parse_time("2026-12-10T06:30:00.250Z")
        );
        assert_eq!(
            parse_time("2028-02-29T00:00:00-01:30"),
            parse_time("2028-02-29T01:30:00Z")
        );
        let at = parse_time("2026-12-10T06:30:00Z").unwrap();
        assert_eq!(crate::tasks::rfc3339(at / 1_000), "2026-12-10T06:30:00Z");
        for wrong in [
            "2026-12-10T09:30:00",
            "2026-12-10",
            "2026-02-29T00:00:00Z",
            "2026-13-01T00:00:00Z",
            "2026-12-10T24:00:00Z",
            "2026-12-10T09:30:00+3",
            "+2026-12-10T09:30:00Z",
        ] {
            assert!(parse_time(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn arguments_are_named_and_typed() {
        let arguments = json!({"taskId":"a","model":null,"labels":["x"]});
        assert_eq!(text(&arguments, "taskId"), Ok(Some("a".into())));
        assert_eq!(text(&arguments, "model"), Ok(None));
        assert_eq!(text(&arguments, "effort"), Ok(None));
        assert!(text(&arguments, "labels").is_err());
        assert!(only(&arguments, &["taskId", "model", "labels"]).is_ok());
        assert_eq!(
            only(&arguments, &["taskId", "model"]),
            Err("Unknown argument labels".into())
        );
    }

    #[test]
    fn every_tool_requires_only_properties_it_declares() {
        let tools = tools();
        let tools = tools.as_array().unwrap();
        assert_eq!(tools.len(), 8);
        for tool in tools {
            let schema = &tool["inputSchema"];
            let properties = schema["properties"].as_object().unwrap();
            for name in schema["required"].as_array().into_iter().flatten() {
                assert!(
                    properties.contains_key(name.as_str().unwrap()),
                    "{}: {name}",
                    tool["name"]
                );
            }
        }
    }
}
