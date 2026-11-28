//! Structured coding-agent processes. Provider output is JSON protocol data, never terminal UI.
use crate::{
    directory::blocking,
    task_agents::{AgentState, MessageRole, Provider, Session, Sessions, Workspace},
    task_gitlab::GitLab,
    tasks::Tasks,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager, State};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartLocalRequest {
    task_id: String,
    provider: Provider,
    repository: String,
    base_ref: String,
    branch: String,
    existing_branch: bool,
    prompt: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRemoteRequest {
    task_id: String,
    provider: Provider,
    project_id: u64,
    target_branch: String,
    source_branch: String,
    prompt: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionResult {
    completed: bool,
    cleanup_required: bool,
    workspace_removed: bool,
    warning: Option<String>,
}

struct Running {
    provider: Provider,
    stdin: Option<Mutex<ChildStdin>>,
    child: Mutex<Child>,
    thread_id: String,
    next_id: Mutex<u64>,
    opencode: Option<OpenCodeApi>,
}

#[derive(Clone)]
struct OpenCodeApi {
    client: reqwest::blocking::Client,
    base: String,
    password: String,
}

// Short-lived: built once per start and taken apart at once.
#[allow(clippy::large_enum_variant)]
enum Started {
    Lines {
        child: Child,
        stdin: ChildStdin,
        reader: BufReader<ChildStdout>,
        provider_id: String,
    },
    OpenCode {
        child: Child,
        reader: BufReader<reqwest::blocking::Response>,
        api: OpenCodeApi,
        provider_id: String,
    },
}

fn start_provider(provider: Provider, directory: &str, prompt: &str) -> Result<Started, String> {
    match provider {
        Provider::Codex => {
            start_codex(directory, prompt).map(|(child, stdin, reader, provider_id)| {
                Started::Lines {
                    child,
                    stdin,
                    reader,
                    provider_id,
                }
            })
        }
        Provider::Claude => {
            start_claude(directory, prompt).map(|(child, stdin, reader, provider_id)| {
                Started::Lines {
                    child,
                    stdin,
                    reader,
                    provider_id,
                }
            })
        }
        Provider::Opencode => {
            start_opencode(directory, prompt).map(|(child, reader, api, provider_id)| {
                Started::OpenCode {
                    child,
                    reader,
                    api,
                    provider_id,
                }
            })
        }
    }
}

impl OpenCodeApi {
    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::blocking::RequestBuilder {
        self.client
            .request(method, format!("{}{path}", self.base))
            .basic_auth("opencode", Some(&self.password))
    }

    fn post(&self, path: &str, body: Value) -> Result<(), String> {
        let response = self
            .request(reqwest::Method::POST, path)
            .json(&body)
            .send()
            .map_err(|error| format!("OpenCode API request failed: {error}"))?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(format!("OpenCode API returned {}", response.status()))
        }
    }
}

#[derive(Default)]
pub struct AgentProcesses {
    running: Mutex<HashMap<String, Arc<Running>>>,
}

impl AgentProcesses {
    pub fn has_active(&self) -> bool {
        self.running.lock().is_ok_and(|items| !items.is_empty())
    }
    pub fn stop_all(&self) {
        if let Ok(mut items) = self.running.lock() {
            for (_, running) in items.drain() {
                if let Ok(mut child) = running.child.lock() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }
}

fn send(stdin: &Mutex<ChildStdin>, value: &Value) -> Result<(), String> {
    let mut input = stdin.lock().map_err(|_| "The agent input is unavailable")?;
    serde_json::to_writer(&mut *input, value).map_err(|error| error.to_string())?;
    input
        .write_all(b"\n")
        .and_then(|_| input.flush())
        .map_err(|error| format!("The agent input could not be sent: {error}"))
}

fn stdio(running: &Running) -> Result<&Mutex<ChildStdin>, String> {
    running
        .stdin
        .as_ref()
        .ok_or_else(|| "That provider does not use standard input".into())
}

fn response(reader: &mut BufReader<ChildStdout>, id: u64) -> Result<Value, String> {
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("The agent exited while starting".into());
        }
        let value: Value = serde_json::from_str(&line)
            .map_err(|error| format!("The agent returned invalid JSON: {error}"))?;
        if value.get("id").and_then(Value::as_u64) == Some(id) {
            if let Some(error) = value.get("error") {
                return Err(format!("The agent rejected the request: {error}"));
            }
            return value
                .get("result")
                .cloned()
                .ok_or_else(|| "The agent response had no result".into());
        }
    }
}

fn start_codex(
    directory: &str,
    prompt: &str,
) -> Result<(Child, ChildStdin, BufReader<ChildStdout>, String), String> {
    let mut child = Command::new("codex")
        .args(["app-server", "--stdio"])
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Codex app-server could not be started: {error}"))?;
    let stdin = Mutex::new(child.stdin.take().ok_or("Codex input is unavailable")?);
    let mut reader = BufReader::new(child.stdout.take().ok_or("Codex output is unavailable")?);
    send(
        &stdin,
        &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"mozaik","title":"Mozaik Tasks","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}
        }}),
    )?;
    response(&mut reader, 1)?;
    send(
        &stdin,
        &json!({"jsonrpc":"2.0","method":"initialized","params":{}}),
    )?;
    send(
        &stdin,
        &json!({"jsonrpc":"2.0","id":2,"method":"thread/start","params":{
            "cwd":directory,"approvalPolicy":"on-request","approvalsReviewer":"user",
            "sandbox":"workspace-write","ephemeral":false
        }}),
    )?;
    let thread = response(&mut reader, 2)?
        .pointer("/thread/id")
        .and_then(Value::as_str)
        .ok_or("Codex did not return a thread ID")?
        .to_owned();
    send(
        &stdin,
        &json!({"jsonrpc":"2.0","id":3,"method":"turn/start","params":{
            "threadId":thread,"input":[{"type":"text","text":prompt}]
        }}),
    )?;
    response(&mut reader, 3)?;
    Ok((child, stdin.into_inner().unwrap(), reader, thread))
}

fn claude_message(text: &str) -> Value {
    json!({
        "type":"user",
        "message":{"role":"user","content":[{"type":"text","text":text}]},
        "parent_tool_use_id":null
    })
}

fn start_claude(
    directory: &str,
    prompt: &str,
) -> Result<(Child, ChildStdin, BufReader<ChildStdout>, String), String> {
    let session_id = uuid::Uuid::new_v4().to_string();
    let mut child = Command::new("claude")
        .args([
            "-p",
            "--verbose",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--permission-mode",
            "manual",
            "--permission-prompts",
            "host",
            "--session-id",
            &session_id,
        ])
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Claude structured session could not be started: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("Claude input is unavailable")?;
    serde_json::to_writer(&mut stdin, &claude_message(prompt))
        .map_err(|error| error.to_string())?;
    stdin
        .write_all(b"\n")
        .and_then(|_| stdin.flush())
        .map_err(|error| format!("Claude input could not be sent: {error}"))?;
    let stdout = child.stdout.take().ok_or("Claude output is unavailable")?;
    Ok((child, stdin, BufReader::new(stdout), session_id))
}

fn start_opencode(
    directory: &str,
    prompt: &str,
) -> Result<
    (
        Child,
        BufReader<reqwest::blocking::Response>,
        OpenCodeApi,
        String,
    ),
    String,
> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("A loopback port could not be reserved: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    drop(listener);
    let password = uuid::Uuid::new_v4().to_string();
    let mut child = Command::new("opencode")
        .args([
            "serve",
            "--hostname",
            "127.0.0.1",
            "--port",
            &port.to_string(),
        ])
        .env("OPENCODE_PASSWORD", &password)
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("OpenCode server could not be started: {error}"))?;
    let api = OpenCodeApi {
        client: reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|error| error.to_string())?,
        base: format!("http://127.0.0.1:{port}"),
        password,
    };
    let mut ready = false;
    for _ in 0..60 {
        if api
            .request(reqwest::Method::GET, "/api/info")
            .send()
            .is_ok_and(|response| response.status().is_success())
        {
            ready = true;
            break;
        }
        if child.try_wait().ok().flatten().is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    if !ready {
        let _ = child.kill();
        let _ = child.wait();
        return Err("OpenCode server did not become ready".into());
    }
    let created: Value = api
        .request(reqwest::Method::POST, "/api/session")
        .json(&json!({"title":"Mozaik task","location":{"directory":directory}}))
        .send()
        .map_err(|error| format!("OpenCode session could not be created: {error}"))?
        .error_for_status()
        .map_err(|error| format!("OpenCode rejected the session: {error}"))?
        .json()
        .map_err(|error| format!("OpenCode returned an invalid session: {error}"))?;
    let session_id = created
        .get("id")
        .and_then(Value::as_str)
        .ok_or("OpenCode did not return a session ID")?
        .to_owned();
    let events = api
        .request(
            reqwest::Method::GET,
            "/api/event?types=session.text.delta&types=session.execution.succeeded&types=session.execution.failed&types=session.execution.interrupted&types=permission.asked",
        )
        .timeout(std::time::Duration::from_secs(24 * 60 * 60))
        .send()
        .map_err(|error| format!("OpenCode event stream could not be opened: {error}"))?
        .error_for_status()
        .map_err(|error| format!("OpenCode event stream was rejected: {error}"))?;
    api.post(
        &format!("/api/session/{session_id}/prompt"),
        json!({"text":prompt}),
    )?;
    Ok((child, BufReader::new(events), api, session_id))
}

fn update(
    app: &tauri::AppHandle,
    task_id: &str,
    change: impl FnOnce(&mut Session) -> Result<(), String>,
) -> Result<Session, String> {
    let session = app.state::<Sessions>().update(task_id, change)?;
    let _ = app.emit("task-agent-changed", &session);
    Ok(session)
}

fn complete_turn(app: &tauri::AppHandle, task_id: &str, ok: bool, summary: String) {
    if !ok {
        let _ = update(app, task_id, |session| {
            session.transition(AgentState::Failed)
        });
        return;
    }
    let Some(current) = app.state::<Sessions>().load(task_id).ok().flatten() else {
        return;
    };
    if let Workspace::Remote(mut workspace) = current.workspace.clone() {
        let task = app
            .state::<Tasks>()
            .snapshot()
            .ok()
            .and_then(|document| document.tasks.into_iter().find(|task| task.id == task_id));
        let title = task
            .as_ref()
            .map(|task| task.title.clone())
            .unwrap_or_else(|| format!("Task {}", &task_id[..8.min(task_id.len())]));
        let description = if let Some(jira) = task.as_ref().and_then(|task| task.jira.as_ref()) {
            format!("JIRA: [{}]({})\n\n{}", jira.key, jira.url, summary)
        } else {
            summary.clone()
        };
        let published = tauri::async_runtime::block_on(crate::task_gitlab::publish(
            &app.state::<GitLab>(),
            &mut workspace,
            &title,
            &description,
        ));
        let _ = update(app, task_id, |session| {
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary.clone());
            }
            session.workspace = Workspace::Remote(workspace);
            match published {
                Ok(changed) => {
                    if !changed {
                        session.add_message(
                            MessageRole::System,
                            "The agent completed without repository changes.".into(),
                        )?;
                    }
                    session.transition(AgentState::Review)
                }
                Err(ref error) => {
                    session.publish_error = Some(error.clone());
                    session.transition(AgentState::PublishFailed)
                }
            }
        });
    } else {
        let _ = update(app, task_id, |session| {
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary);
            }
            session.transition(AgentState::Review)
        });
    }
}

fn read_codex(
    app: tauri::AppHandle,
    task_id: String,
    running: Arc<Running>,
    mut reader: BufReader<ChildStdout>,
) {
    std::thread::spawn(move || {
        let mut answer = String::new();
        let mut line = String::new();
        while reader.read_line(&mut line).is_ok_and(|size| size > 0) {
            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                match value.get("method").and_then(Value::as_str) {
                    Some("item/agentMessage/delta") => {
                        if let Some(delta) = value.pointer("/params/delta").and_then(Value::as_str)
                        {
                            answer.push_str(delta);
                        }
                    }
                    Some("turn/completed") => {
                        let ok = value.pointer("/params/turn/status").and_then(Value::as_str)
                            == Some("completed");
                        let result = std::mem::take(&mut answer);
                        if !result.trim().is_empty() {
                            let _ = update(&app, &task_id, |session| {
                                session.add_message(MessageRole::Agent, result.clone())
                            });
                        }
                        complete_turn(&app, &task_id, ok, result);
                    }
                    Some(method) if method.ends_with("/requestApproval") => {
                        let reason = value
                            .pointer("/params/reason")
                            .and_then(Value::as_str)
                            .unwrap_or("The agent requests permission")
                            .to_owned();
                        let request_id = value.get("id").cloned();
                        let method = method.to_owned();
                        let _ = update(&app, &task_id, |session| {
                            session
                                .request_provider_approval(reason, request_id, Some(method))
                                .map(|_| ())
                        });
                    }
                    Some("item/tool/requestUserInput") => {
                        let question = value
                            .pointer("/params/questions/0/question")
                            .and_then(Value::as_str)
                            .unwrap_or("The agent needs input")
                            .to_owned();
                        let question_id = value
                            .pointer("/params/questions/0/id")
                            .and_then(Value::as_str)
                            .map(str::to_owned);
                        let request_id = value.get("id").cloned();
                        let _ = update(&app, &task_id, |session| {
                            session.add_message(MessageRole::System, question)?;
                            session
                                .request_input(
                                    value
                                        .pointer("/params/questions/0/question")
                                        .and_then(Value::as_str)
                                        .unwrap_or("The agent needs input")
                                        .to_owned(),
                                    question_id,
                                    request_id,
                                )
                                .map(|_| ())
                        });
                    }
                    _ => {}
                }
            }
            line.clear();
        }
        if let Ok(mut processes) = app.state::<AgentProcesses>().running.lock() {
            processes.remove(&task_id);
        }
        if app
            .state::<Sessions>()
            .load(&task_id)
            .ok()
            .flatten()
            .is_some_and(|session| {
                matches!(
                    session.state,
                    AgentState::Starting
                        | AgentState::Running
                        | AgentState::NeedsInput
                        | AgentState::NeedsApproval
                )
            })
        {
            let _ = update(&app, &task_id, |session| {
                session.transition(AgentState::Interrupted)
            });
        }
        drop(running);
    });
}

fn read_claude(
    app: tauri::AppHandle,
    task_id: String,
    running: Arc<Running>,
    mut reader: BufReader<ChildStdout>,
) {
    std::thread::spawn(move || {
        let mut line = String::new();
        while reader.read_line(&mut line).is_ok_and(|size| size > 0) {
            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                match value.get("type").and_then(Value::as_str) {
                    Some("assistant") => {
                        let text = value
                            .pointer("/message/content")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
                            .filter_map(|item| item.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n");
                        if !text.is_empty() {
                            let _ = update(&app, &task_id, |session| {
                                session.add_message(MessageRole::Agent, text)
                            });
                        }
                    }
                    Some("result") => {
                        let ok = value.get("subtype").and_then(Value::as_str) == Some("success")
                            && !value
                                .get("is_error")
                                .and_then(Value::as_bool)
                                .unwrap_or(false);
                        let summary = value
                            .get("result")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();
                        complete_turn(&app, &task_id, ok, summary);
                    }
                    Some("control_request") => {
                        let description = value
                            .pointer("/request/tool_name")
                            .and_then(Value::as_str)
                            .unwrap_or("Claude requests permission")
                            .to_owned();
                        let request_id = value.get("request_id").cloned();
                        let _ = update(&app, &task_id, |session| {
                            session
                                .request_provider_approval(
                                    description,
                                    request_id,
                                    Some("claude/control_request".into()),
                                )
                                .map(|_| ())
                        });
                    }
                    _ => {}
                }
            }
            line.clear();
        }
        if let Ok(mut processes) = app.state::<AgentProcesses>().running.lock() {
            processes.remove(&task_id);
        }
        if app
            .state::<Sessions>()
            .load(&task_id)
            .ok()
            .flatten()
            .is_some_and(|session| {
                matches!(
                    session.state,
                    AgentState::Starting
                        | AgentState::Running
                        | AgentState::NeedsInput
                        | AgentState::NeedsApproval
                )
            })
        {
            let _ = update(&app, &task_id, |session| {
                session.transition(AgentState::Interrupted)
            });
        }
        drop(running);
    });
}

fn event_value<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    value
        .pointer(&format!("/properties/{name}"))
        .or_else(|| value.pointer(&format!("/data/properties/{name}")))
        .or_else(|| value.get(name))
}

fn read_opencode(
    app: tauri::AppHandle,
    task_id: String,
    running: Arc<Running>,
    mut reader: BufReader<reqwest::blocking::Response>,
) {
    std::thread::spawn(move || {
        let mut answer = String::new();
        let mut line = String::new();
        while reader.read_line(&mut line).is_ok_and(|size| size > 0) {
            let payload = line.trim().strip_prefix("data:").map(str::trim);
            if let Some(payload) = payload
                && let Ok(value) = serde_json::from_str::<Value>(payload)
            {
                let kind = value
                    .get("type")
                    .or_else(|| value.pointer("/data/type"))
                    .and_then(Value::as_str);
                let event_session = event_value(&value, "sessionID")
                    .and_then(Value::as_str)
                    .or_else(|| event_value(&value, "sessionId").and_then(Value::as_str));
                if event_session.is_some_and(|id| id != running.thread_id) {
                    line.clear();
                    continue;
                }
                match kind {
                    Some("session.text.delta") => {
                        if let Some(delta) = event_value(&value, "delta").and_then(Value::as_str) {
                            answer.push_str(delta);
                        }
                    }
                    Some("permission.asked") => {
                        let request_id = event_value(&value, "id").cloned();
                        let description = event_value(&value, "message")
                            .and_then(Value::as_str)
                            .or_else(|| event_value(&value, "action").and_then(Value::as_str))
                            .unwrap_or("OpenCode requests permission")
                            .to_owned();
                        let _ = update(&app, &task_id, |session| {
                            session
                                .request_provider_approval(
                                    description,
                                    request_id,
                                    Some("opencode/permission".into()),
                                )
                                .map(|_| ())
                        });
                    }
                    Some("session.execution.succeeded") => {
                        let result = std::mem::take(&mut answer);
                        if !result.trim().is_empty() {
                            let _ = update(&app, &task_id, |session| {
                                session.add_message(MessageRole::Agent, result.clone())
                            });
                        }
                        complete_turn(&app, &task_id, true, result);
                    }
                    Some("session.execution.failed" | "session.execution.interrupted") => {
                        complete_turn(&app, &task_id, false, std::mem::take(&mut answer));
                    }
                    _ => {}
                }
            }
            line.clear();
        }
        if let Ok(mut processes) = app.state::<AgentProcesses>().running.lock() {
            processes.remove(&task_id);
        }
        if app
            .state::<Sessions>()
            .load(&task_id)
            .ok()
            .flatten()
            .is_some_and(|session| {
                matches!(
                    session.state,
                    AgentState::Starting
                        | AgentState::Running
                        | AgentState::NeedsInput
                        | AgentState::NeedsApproval
                )
            })
        {
            let _ = update(&app, &task_id, |session| {
                session.transition(AgentState::Interrupted)
            });
        }
        drop(running);
    });
}

#[tauri::command]
pub async fn task_agent_start_local(
    app: tauri::AppHandle,
    request: StartLocalRequest,
) -> Result<Session, String> {
    blocking(move || {
        if request.prompt.trim().is_empty() {
            return Err("The agent prompt cannot be empty".into());
        }
        if app.state::<Sessions>().load(&request.task_id)?.is_some() {
            return Err("That task already has an agent session".into());
        }
        let workspace = app.state::<Sessions>().prepare_local_workspace(
            &request.task_id,
            &request.repository,
            &request.base_ref,
            &request.branch,
            request.existing_branch,
        )?;
        let started =
            match start_provider(request.provider, &workspace.worktree, request.prompt.trim()) {
                Ok(value) => value,
                Err(error) => {
                    let _ = app.state::<Sessions>().cleanup_local_workspace(&workspace);
                    return Err(error);
                }
            };
        let thread = match &started {
            Started::Lines { provider_id, .. } | Started::OpenCode { provider_id, .. } => {
                provider_id.clone()
            }
        };
        let mut session = Session::new(
            request.task_id.clone(),
            request.provider,
            Workspace::Local(workspace),
            request.prompt,
        );
        session.provider_session_id = Some(thread.clone());
        session.transition(AgentState::Running)?;
        let session = app.state::<Sessions>().create(session)?;
        let (running, lines, opencode_reader) = match started {
            Started::Lines {
                child,
                stdin,
                reader,
                provider_id,
            } => (
                Arc::new(Running {
                    provider: request.provider,
                    stdin: Some(Mutex::new(stdin)),
                    child: Mutex::new(child),
                    thread_id: provider_id,
                    next_id: Mutex::new(4),
                    opencode: None,
                }),
                Some(reader),
                None,
            ),
            Started::OpenCode {
                child,
                reader,
                api,
                provider_id,
            } => (
                Arc::new(Running {
                    provider: request.provider,
                    stdin: None,
                    child: Mutex::new(child),
                    thread_id: provider_id,
                    next_id: Mutex::new(4),
                    opencode: Some(api),
                }),
                None,
                Some(reader),
            ),
        };
        app.state::<AgentProcesses>()
            .running
            .lock()
            .map_err(|_| "Agent processes are unavailable")?
            .insert(request.task_id.clone(), running.clone());
        let (document, _) = app
            .state::<Tasks>()
            .update(|document| document.start_agent_work(&request.task_id))?;
        let _ = app.emit("tasks-changed", document);
        let _ = app.emit("task-agent-changed", &session);
        match request.provider {
            Provider::Codex => read_codex(app, request.task_id, running, lines.unwrap()),
            Provider::Claude => read_claude(app, request.task_id, running, lines.unwrap()),
            Provider::Opencode => {
                read_opencode(app, request.task_id, running, opencode_reader.unwrap())
            }
        }
        Ok(session)
    })
    .await
}

#[tauri::command]
pub async fn task_agent_start_remote(
    app: tauri::AppHandle,
    request: StartRemoteRequest,
) -> Result<Session, String> {
    if request.prompt.trim().is_empty() {
        return Err("The agent prompt cannot be empty".into());
    }
    if app.state::<Sessions>().load(&request.task_id)?.is_some() {
        return Err("That task already has an agent session".into());
    }
    let workspace = app
        .state::<GitLab>()
        .prepare_remote(
            &request.task_id,
            request.project_id,
            &request.target_branch,
            &request.source_branch,
        )
        .await?;
    let started = match start_provider(
        request.provider,
        &workspace.cache_path,
        request.prompt.trim(),
    ) {
        Ok(value) => value,
        Err(error) => {
            app.state::<GitLab>().discard_clone(&request.task_id);
            return Err(error);
        }
    };
    let provider_id = match &started {
        Started::Lines { provider_id, .. } | Started::OpenCode { provider_id, .. } => {
            provider_id.clone()
        }
    };
    let mut session = Session::new(
        request.task_id.clone(),
        request.provider,
        Workspace::Remote(workspace),
        request.prompt,
    );
    session.provider_session_id = Some(provider_id.clone());
    session.transition(AgentState::Running)?;
    let session = app.state::<Sessions>().create(session)?;
    let (running, lines, opencode_reader) = match started {
        Started::Lines {
            child,
            stdin,
            reader,
            provider_id,
        } => (
            Arc::new(Running {
                provider: request.provider,
                stdin: Some(Mutex::new(stdin)),
                child: Mutex::new(child),
                thread_id: provider_id,
                next_id: Mutex::new(4),
                opencode: None,
            }),
            Some(reader),
            None,
        ),
        Started::OpenCode {
            child,
            reader,
            api,
            provider_id,
        } => (
            Arc::new(Running {
                provider: request.provider,
                stdin: None,
                child: Mutex::new(child),
                thread_id: provider_id,
                next_id: Mutex::new(4),
                opencode: Some(api),
            }),
            None,
            Some(reader),
        ),
    };
    app.state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .insert(request.task_id.clone(), running.clone());
    let (document, _) = app
        .state::<Tasks>()
        .update(|document| document.start_agent_work(&request.task_id))?;
    let _ = app.emit("tasks-changed", document);
    let _ = app.emit("task-agent-changed", &session);
    match request.provider {
        Provider::Codex => read_codex(app, request.task_id, running, lines.unwrap()),
        Provider::Claude => read_claude(app, request.task_id, running, lines.unwrap()),
        Provider::Opencode => {
            read_opencode(app, request.task_id, running, opencode_reader.unwrap())
        }
    }
    Ok(session)
}

/// Whether closing this window would end running agents: only the last window's close does.
/// Rust counts the windows, so the renderer needs no window-listing permission.
#[tauri::command]
pub fn task_agents_active(window: tauri::Window, processes: State<'_, AgentProcesses>) -> bool {
    processes.has_active() && window.app_handle().webview_windows().len() <= 1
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
pub fn task_agents_stop_all(processes: State<'_, AgentProcesses>) {
    processes.stop_all();
}

#[tauri::command]
pub fn task_agent_follow_up(
    app: tauri::AppHandle,
    task_id: String,
    text: String,
) -> Result<Session, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("The follow-up cannot be empty".into());
    }
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .get(&task_id)
        .cloned()
        .ok_or("That agent is no longer running")?;
    let current = app
        .state::<Sessions>()
        .load(&task_id)?
        .ok_or("That task has no agent session")?;
    if current.state != AgentState::Review {
        return Err("Follow-up instructions can be sent from Review".into());
    }
    match running.provider {
        Provider::Codex => {
            let mut id = running
                .next_id
                .lock()
                .map_err(|_| "The agent request counter is unavailable")?;
            let request_id = *id;
            *id += 1;
            send(
                stdio(&running)?,
                &json!({"jsonrpc":"2.0","id":request_id,"method":"turn/start","params":{
                    "threadId":running.thread_id,"input":[{"type":"text","text":text}]
                }}),
            )?;
        }
        Provider::Claude => send(stdio(&running)?, &claude_message(text))?,
        Provider::Opencode => running
            .opencode
            .as_ref()
            .ok_or("The OpenCode API is unavailable")?
            .post(
                &format!("/api/session/{}/prompt", running.thread_id),
                json!({"text":text}),
            )?,
    }
    update(&app, &task_id, |session| {
        session.add_message(MessageRole::User, text.into())?;
        session.transition(AgentState::Running)
    })
}

#[tauri::command]
pub fn task_agent_stop(app: tauri::AppHandle, task_id: String) -> Result<Session, String> {
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .remove(&task_id);
    if let Some(running) = running {
        let mut child = running
            .child
            .lock()
            .map_err(|_| "The agent process is unavailable")?;
        child.kill().map_err(|error| error.to_string())?;
        let _ = child.wait();
    }
    update(&app, &task_id, |session| {
        session.transition(AgentState::Cancelled)
    })
}

#[tauri::command]
pub fn task_agent_finish(app: tauri::AppHandle, task_id: String) -> Result<Session, String> {
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .remove(&task_id);
    if let Some(running) = running {
        let mut child = running
            .child
            .lock()
            .map_err(|_| "The agent process is unavailable")?;
        child.kill().map_err(|error| error.to_string())?;
        let _ = child.wait();
    }
    app.state::<Sessions>()
        .load(&task_id)?
        .ok_or("That task has no agent session".into())
}

#[tauri::command]
pub async fn task_agent_complete(
    app: tauri::AppHandle,
    task_id: String,
    force_unmerged: bool,
) -> Result<CompletionResult, String> {
    let current = app
        .state::<Sessions>()
        .load(&task_id)?
        .ok_or("That task has no agent session")?;
    if !matches!(
        current.state,
        AgentState::Review | AgentState::Failed | AgentState::Cancelled | AgentState::Interrupted
    ) {
        return Err("Finish or stop the agent before completing the task".into());
    }
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .remove(&task_id);
    if let Some(running) = running
        && let Ok(mut child) = running.child.lock()
    {
        let _ = child.kill();
        let _ = child.wait();
    }
    let result = match current.workspace.clone() {
        Workspace::Local(workspace) => {
            let removed = app
                .state::<Sessions>()
                .cleanup_local_workspace(&workspace)?;
            CompletionResult {
                completed: true,
                cleanup_required: !removed,
                workspace_removed: removed,
                warning: (!removed).then(|| {
                    "The local worktree has changes and was preserved for manual cleanup.".into()
                }),
            }
        }
        Workspace::Remote(mut workspace) => {
            let cleanup = app
                .state::<GitLab>()
                .complete_remote(&task_id, &mut workspace, force_unmerged)
                .await?;
            update(&app, &task_id, |session| {
                session.workspace = Workspace::Remote(workspace);
                Ok(())
            })?;
            let completed = cleanup.warning.as_deref()
                != Some("The GitLab merge request has not been merged.")
                || force_unmerged;
            CompletionResult {
                completed,
                cleanup_required: cleanup.cleanup_required,
                workspace_removed: cleanup.removed,
                warning: cleanup.warning,
            }
        }
    };
    if result.completed {
        update(&app, &task_id, |session| {
            session.cleanup_required = result.cleanup_required;
            Ok(())
        })?;
        let (document, _) = app
            .state::<Tasks>()
            .update(|document| document.complete_agent_work(&task_id))?;
        let _ = app.emit("tasks-changed", document);
    }
    Ok(result)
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
    let title = app
        .state::<Tasks>()
        .snapshot()?
        .tasks
        .into_iter()
        .find(|task| task.id == task_id)
        .map(|task| task.title)
        .ok_or("That task no longer exists")?;
    crate::task_gitlab::publish(
        &app.state::<GitLab>(),
        &mut workspace,
        &title,
        current.result_summary.as_deref().unwrap_or(""),
    )
    .await?;
    update(&app, &task_id, |session| {
        session.workspace = Workspace::Remote(workspace);
        session.publish_error = None;
        session.transition(AgentState::Review)
    })
}

#[tauri::command]
pub fn task_agent_resolve_approval(
    app: tauri::AppHandle,
    task_id: String,
    approval_id: String,
    allow: bool,
) -> Result<Session, String> {
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .get(&task_id)
        .cloned()
        .ok_or("That agent is no longer running")?;
    let current = app
        .state::<Sessions>()
        .load(&task_id)?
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
    update(&app, &task_id, |session| {
        session.resolve_approval(
            &approval_id,
            if allow {
                crate::task_agents::ApprovalDecision::Allowed
            } else {
                crate::task_agents::ApprovalDecision::Denied
            },
        )
    })
}

#[tauri::command]
pub fn task_agent_answer_input(
    app: tauri::AppHandle,
    task_id: String,
    question_id: String,
    answer: String,
) -> Result<Session, String> {
    let answer = answer.trim();
    if answer.is_empty() {
        return Err("The answer cannot be empty".into());
    }
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .get(&task_id)
        .cloned()
        .ok_or("That agent is no longer running")?;
    let current = app
        .state::<Sessions>()
        .load(&task_id)?
        .ok_or("That task has no agent session")?;
    let question = current
        .questions
        .iter()
        .find(|question| question.id == question_id)
        .ok_or("That question no longer exists")?;
    match running.provider {
        Provider::Codex => {
            let request_id = question
                .provider_request_id
                .clone()
                .ok_or("That Codex question cannot be answered")?;
            let provider_question = question
                .question_id
                .as_deref()
                .ok_or("Codex did not identify its question")?;
            send(
                stdio(&running)?,
                &json!({
                    "jsonrpc":"2.0","id":request_id,"result":{
                        "answers":{(provider_question):{"answers":[answer]}}
                    }
                }),
            )?;
        }
        Provider::Claude => send(stdio(&running)?, &claude_message(answer))?,
        Provider::Opencode => running
            .opencode
            .as_ref()
            .ok_or("The OpenCode API is unavailable")?
            .post(
                &format!("/api/session/{}/prompt", running.thread_id),
                json!({"text":answer}),
            )?,
    }
    update(&app, &task_id, |session| {
        session.add_message(MessageRole::User, answer.into())?;
        session.answer_input(&question_id, answer.into())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_code_event_fields_accept_documented_and_wrapped_shapes() {
        let direct = json!({"type":"permission.asked","properties":{"sessionID":"s","id":"p"}});
        let wrapped = json!({"data":{"type":"session.text.delta","properties":{"delta":"hello"}}});
        assert_eq!(
            event_value(&direct, "sessionID").and_then(Value::as_str),
            Some("s")
        );
        assert_eq!(
            event_value(&wrapped, "delta").and_then(Value::as_str),
            Some("hello")
        );
    }
}
