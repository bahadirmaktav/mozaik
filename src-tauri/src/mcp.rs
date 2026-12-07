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
        _ => Err("Unknown Mozaik Tasks MCP tool".into()),
    }
}

fn tools() -> Value {
    json!([
        {"name":"tasks_list","description":"List Mozaik tasks and their current board state.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"tasks_add_jira","description":"Add one JIRA issue to Mozaik's To Do column. JIRA must already be connected in Mozaik.","inputSchema":{"type":"object","properties":{"key":{"type":"string","description":"JIRA issue key, for example MOZ-42"}},"required":["key"],"additionalProperties":false}},
        {"name":"tasks_start_local","description":"Start a Mozaik coding agent for an existing task in a local Git repository.","inputSchema":{"type":"object","properties":{"taskId":{"type":"string"},"provider":{"type":"string","enum":["codex","claude","opencode"]},"repository":{"type":"string"},"baseRef":{"type":"string"},"branch":{"type":"string"},"existingBranch":{"type":"boolean"},"prompt":{"type":"string"},"model":{"type":["string","null"]},"effort":{"type":["string","null"]}},"required":["taskId","provider","repository","baseRef","branch","existingBranch","prompt","model","effort"],"additionalProperties":false}},
        {"name":"tasks_start_remote","description":"Start a Mozaik coding agent for an existing task in a configured GitLab project.","inputSchema":{"type":"object","properties":{"taskId":{"type":"string"},"provider":{"type":"string","enum":["codex","claude","opencode"]},"projectId":{"type":"integer"},"targetBranch":{"type":"string"},"sourceBranch":{"type":"string"},"prompt":{"type":"string"},"model":{"type":["string","null"]},"effort":{"type":["string","null"]}},"required":["taskId","provider","projectId","targetBranch","sourceBranch","prompt","model","effort"],"additionalProperties":false}}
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
                json!({"protocolVersion":LEGACY_PROTOCOL,"capabilities":{"tools":{}},"serverInfo":{"name":"mozaik","version":env!("CARGO_PKG_VERSION")}}),
            ),
            "server/discover" => Ok(json!({
                "resultType":"complete",
                "supportedVersions":[MODERN_PROTOCOL],
                "capabilities":{"tools":{}},
                "_meta":{"io.modelcontextprotocol/serverInfo":{"name":"mozaik","version":env!("CARGO_PKG_VERSION")}},
                "instructions":"Use these tools to list Mozaik tasks, add a connected JIRA issue, and start agent work in the running Mozaik app.",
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
