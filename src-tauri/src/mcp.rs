//! A narrow stdio MCP bridge for the Tasks module. `mozaik --mcp` speaks MCP to an agent and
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
    match request.tool.as_str() {
        "tasks_list" => serde_json::to_value(app.state::<crate::tasks::Tasks>().snapshot()?)
            .map_err(|error| error.to_string()),
        "tasks_add_jira" => {
            let key = request
                .arguments
                .get("key")
                .and_then(Value::as_str)
                .ok_or("tasks_add_jira requires key")?;
            let document =
                crate::task_jira::add_issue(app, key, crate::tasks::Status::Todo).await?;
            let task = document
                .tasks
                .iter()
                .find(|task| {
                    task.jira
                        .as_ref()
                        .is_some_and(|jira| jira.key.eq_ignore_ascii_case(key))
                })
                .ok_or("The JIRA task was not added")?;
            Ok(json!({"taskId":task.id,"key":task.jira.as_ref().unwrap().key,"title":task.title}))
        }
        "tasks_start_local" => {
            let start = serde_json::from_value(request.arguments)
                .map_err(|error| format!("Invalid local start: {error}"))?;
            let session =
                crate::task_agent_processes::task_agent_start_local(app.clone(), start).await?;
            serde_json::to_value(session).map_err(|error| error.to_string())
        }
        "tasks_start_remote" => {
            let start = serde_json::from_value(request.arguments)
                .map_err(|error| format!("Invalid remote start: {error}"))?;
            let session =
                crate::task_agent_processes::task_agent_start_remote(app.clone(), start).await?;
            serde_json::to_value(session).map_err(|error| error.to_string())
        }
        "tasks_add_local" => {
            let add: AddLocal = serde_json::from_value(request.arguments)
                .map_err(|error| format!("Invalid task: {error}"))?;
            let patch = serde_json::from_value(json!({
                "descriptionMarkdown": add.description,
                "priority": add.priority,
            }))
            .map_err(|error| format!("Invalid task: {error}"))?;
            let id = crate::tasks::add_local(app, add.title, add.labels, patch).await?;
            Ok(json!({ "taskId": id }))
        }
        "tasks_search_jira" => {
            let query = request
                .arguments
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let results = crate::task_jira::task_jira_search(app.state(), query).await?;
            serde_json::to_value(results).map_err(|error| error.to_string())
        }
        "tasks_list_gitlab_projects" => {
            let projects = crate::task_gitlab::task_gitlab_projects(app.state()).await?;
            serde_json::to_value(projects).map_err(|error| error.to_string())
        }
        "tasks_schedule_local" | "tasks_schedule_remote" => {
            let mut arguments = request.arguments;
            let at = arguments
                .as_object_mut()
                .and_then(|object| object.remove("at"))
                .and_then(|value| value.as_str().map(str::to_owned))
                .ok_or("A scheduled start requires at")?;
            let at = parse_time(&at)?;
            let schedule = if request.tool == "tasks_schedule_local" {
                let start = serde_json::from_value(arguments)
                    .map_err(|error| format!("Invalid local start: {error}"))?;
                crate::task_schedules::task_schedule_local(app.clone(), start, at).await?
            } else {
                let start = serde_json::from_value(arguments)
                    .map_err(|error| format!("Invalid remote start: {error}"))?;
                crate::task_schedules::task_schedule_remote(app.clone(), start, at).await?
            };
            scheduled(&schedule)
        }
        "tasks_list_schedules" => {
            let schedules = crate::task_schedules::task_schedules(app.clone()).await?;
            schedules
                .iter()
                .map(scheduled)
                .collect::<Result<Vec<_>, _>>()
                .map(Value::from)
        }
        "tasks_cancel_schedule" => {
            let task_id = request
                .arguments
                .get("taskId")
                .and_then(Value::as_str)
                .ok_or("tasks_cancel_schedule requires taskId")?;
            uuid::Uuid::parse_str(task_id).map_err(|_| "Invalid task ID")?;
            crate::task_schedules::task_schedule_cancel(app.clone(), task_id.to_owned()).await?;
            Ok(json!({ "cancelled": task_id }))
        }
        _ => Err("Unknown Mozaik Tasks MCP tool".into()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddLocal {
    title: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    labels: Vec<String>,
}

/// A kept schedule with its time also as an RFC 3339 UTC timestamp, for the agent to read.
fn scheduled(schedule: &crate::task_schedules::Schedule) -> Result<Value, String> {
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

const INSTRUCTIONS: &str = "Use these tools to work with the Tasks board of the running Mozaik app: list tasks, add local tasks or the user's JIRA issues (search JIRA first when no key is given), and start or schedule coding agent work on a task in a local repository or a GitLab project. A task gets its own new branch: never its base ref, the merge request's target, or a branch checked out in a worktree.";

fn local_start() -> Value {
    json!({
        "taskId":{"type":"string","description":"The task's id from tasks_list or an add tool"},
        "provider":{"type":"string","enum":["codex","claude","opencode"]},
        "repository":{"type":"string","description":"Absolute path of the Git repository's root folder"},
        "baseRef":{"type":"string","description":"Branch or ref the new branch starts from"},
        "branch":{"type":"string","description":"The task's branch; a new name unless existingBranch"},
        "existingBranch":{"type":"boolean","description":"true to work on a local branch that exists and is not checked out anywhere"},
        "prompt":{"type":"string","description":"What the agent is asked to do"},
        "model":{"type":["string","null"],"description":"null for the provider's default"},
        "effort":{"type":["string","null"],"description":"null for the default"}
    })
}

fn remote_start() -> Value {
    json!({
        "taskId":{"type":"string","description":"The task's id from tasks_list or an add tool"},
        "provider":{"type":"string","enum":["codex","claude","opencode"]},
        "projectId":{"type":"integer","description":"A project id from tasks_list_gitlab_projects"},
        "targetBranch":{"type":"string","description":"The merge request's target, usually the project's default branch"},
        "sourceBranch":{"type":"string","description":"The task's new branch, different from targetBranch"},
        "prompt":{"type":"string","description":"What the agent is asked to do"},
        "model":{"type":["string","null"],"description":"null for the provider's default"},
        "effort":{"type":["string","null"],"description":"null for the default"}
    })
}

fn with_time(mut properties: Value) -> Value {
    properties["at"] = json!({"type":"string","description":"When to start: RFC 3339 with an offset, for example 2026-12-10T09:30:00+03:00; within a year. Mozaik must be running then."});
    properties
}

fn tools() -> Value {
    const LOCAL: [&str; 9] = [
        "taskId",
        "provider",
        "repository",
        "baseRef",
        "branch",
        "existingBranch",
        "prompt",
        "model",
        "effort",
    ];
    const REMOTE: [&str; 8] = [
        "taskId",
        "provider",
        "projectId",
        "targetBranch",
        "sourceBranch",
        "prompt",
        "model",
        "effort",
    ];
    let timed = |names: &[&'static str]| {
        let mut names: Vec<&'static str> = names.to_vec();
        names.push("at");
        names
    };
    json!([
        {"name":"tasks_list","description":"List Mozaik tasks and their current board state.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"tasks_add_local","description":"Add a local task at the end of Mozaik's To Do column.","inputSchema":{"type":"object","properties":{"title":{"type":"string"},"description":{"type":"string","description":"Markdown"},"priority":{"type":"string","enum":["low","medium","high"]},"labels":{"type":"array","items":{"type":"string"}}},"required":["title"],"additionalProperties":false}},
        {"name":"tasks_search_jira","description":"Search the open JIRA issues assigned to the user (text, or an issue key). JIRA must already be connected in Mozaik.","inputSchema":{"type":"object","properties":{"query":{"type":"string","description":"Empty for all of them, newest first"}},"required":["query"],"additionalProperties":false}},
        {"name":"tasks_add_jira","description":"Add one JIRA issue to Mozaik's To Do column. JIRA must already be connected in Mozaik.","inputSchema":{"type":"object","properties":{"key":{"type":"string","description":"JIRA issue key, for example MOZ-42"}},"required":["key"],"additionalProperties":false}},
        {"name":"tasks_list_gitlab_projects","description":"List the projects of the GitLab group set in Mozaik, with their ids and default branches.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"tasks_start_local","description":"Start a Mozaik coding agent now for an existing task in a local Git repository.","inputSchema":{"type":"object","properties":local_start(),"required":LOCAL,"additionalProperties":false}},
        {"name":"tasks_start_remote","description":"Start a Mozaik coding agent now for an existing task in a configured GitLab project.","inputSchema":{"type":"object","properties":remote_start(),"required":REMOTE,"additionalProperties":false}},
        {"name":"tasks_schedule_local","description":"Schedule a Mozaik coding agent's start for an existing task in a local Git repository. A new time replaces the task's earlier schedule.","inputSchema":{"type":"object","properties":with_time(local_start()),"required":timed(&LOCAL),"additionalProperties":false}},
        {"name":"tasks_schedule_remote","description":"Schedule a Mozaik coding agent's start for an existing task in a configured GitLab project. A new time replaces the task's earlier schedule.","inputSchema":{"type":"object","properties":with_time(remote_start()),"required":timed(&REMOTE),"additionalProperties":false}},
        {"name":"tasks_list_schedules","description":"List the scheduled agent starts, with failed ones and their errors.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"tasks_cancel_schedule","description":"Cancel a task's scheduled start, or clear one that failed.","inputSchema":{"type":"object","properties":{"taskId":{"type":"string"}},"required":["taskId"],"additionalProperties":false}}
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
    fn every_tool_requires_only_properties_it_declares() {
        let tools = tools();
        let tools = tools.as_array().unwrap();
        assert_eq!(tools.len(), 11);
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
