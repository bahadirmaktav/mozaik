//! Structured coding-agent processes. Provider output is JSON protocol data, never terminal UI.
use crate::{
    directory::blocking,
    task_agents::{AgentState, MessageRole, Provider, Session, Sessions, Workspace},
    tasks::Tasks,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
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

struct Running {
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    thread_id: String,
    next_id: Mutex<u64>,
}

#[derive(Default)]
pub struct AgentProcesses(Mutex<HashMap<String, Arc<Running>>>);

impl AgentProcesses {
    pub fn has_active(&self) -> bool {
        self.0.lock().is_ok_and(|items| !items.is_empty())
    }
    pub fn stop_all(&self) {
        if let Ok(mut items) = self.0.lock() {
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

fn update(
    app: &tauri::AppHandle,
    task_id: &str,
    change: impl FnOnce(&mut Session) -> Result<(), String>,
) -> Result<Session, String> {
    let session = app.state::<Sessions>().update(task_id, change)?;
    let _ = app.emit("task-agent-changed", &session);
    Ok(session)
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
                        let _ = update(&app, &task_id, |session| {
                            if !result.trim().is_empty() {
                                session.add_message(MessageRole::Agent, result.clone())?;
                                session.result_summary = Some(result.clone());
                            }
                            session.transition(if ok {
                                AgentState::Review
                            } else {
                                AgentState::Failed
                            })
                        });
                    }
                    Some(method) if method.ends_with("/requestApproval") => {
                        let reason = value
                            .pointer("/params/reason")
                            .and_then(Value::as_str)
                            .unwrap_or("The agent requests permission")
                            .to_owned();
                        let _ = update(&app, &task_id, |session| {
                            session.request_approval(reason).map(|_| ())
                        });
                    }
                    Some("item/tool/requestUserInput") => {
                        let question = value
                            .pointer("/params/questions/0/question")
                            .and_then(Value::as_str)
                            .unwrap_or("The agent needs input")
                            .to_owned();
                        let _ = update(&app, &task_id, |session| {
                            session.add_message(MessageRole::System, question)?;
                            session.transition(AgentState::NeedsInput)
                        });
                    }
                    _ => {}
                }
            }
            line.clear();
        }
        if let Ok(mut processes) = app.state::<AgentProcesses>().0.lock() {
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
        let started = match request.provider {
            Provider::Codex => start_codex(&workspace.worktree, request.prompt.trim()),
            Provider::Claude => Err("Claude structured sessions are not available yet".into()),
            Provider::Opencode => Err("OpenCode structured sessions are not available yet".into()),
        };
        let (child, stdin, reader, thread) = match started {
            Ok(value) => value,
            Err(error) => {
                let _ = app.state::<Sessions>().cleanup_local_workspace(&workspace);
                return Err(error);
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
        let running = Arc::new(Running {
            stdin: Mutex::new(stdin),
            child: Mutex::new(child),
            thread_id: thread,
            next_id: Mutex::new(4),
        });
        app.state::<AgentProcesses>()
            .0
            .lock()
            .map_err(|_| "Agent processes are unavailable")?
            .insert(request.task_id.clone(), running.clone());
        let (document, _) = app
            .state::<Tasks>()
            .update(|document| document.start_agent_work(&request.task_id))?;
        let _ = app.emit("tasks-changed", document);
        let _ = app.emit("task-agent-changed", &session);
        read_codex(app, request.task_id, running, reader);
        Ok(session)
    })
    .await
}

#[tauri::command]
pub fn task_agents_active(processes: State<'_, AgentProcesses>) -> bool {
    processes.has_active()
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
        .0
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
    let mut id = running
        .next_id
        .lock()
        .map_err(|_| "The agent request counter is unavailable")?;
    let request_id = *id;
    *id += 1;
    send(
        &running.stdin,
        &json!({"jsonrpc":"2.0","id":request_id,"method":"turn/start","params":{
            "threadId":running.thread_id,"input":[{"type":"text","text":text}]
        }}),
    )?;
    update(&app, &task_id, |session| {
        session.add_message(MessageRole::User, text.into())?;
        session.transition(AgentState::Running)
    })
}

#[tauri::command]
pub fn task_agent_stop(app: tauri::AppHandle, task_id: String) -> Result<Session, String> {
    let running = app
        .state::<AgentProcesses>()
        .0
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .remove(&task_id)
        .ok_or("That agent is no longer running")?;
    let mut child = running
        .child
        .lock()
        .map_err(|_| "The agent process is unavailable")?;
    child.kill().map_err(|error| error.to_string())?;
    let _ = child.wait();
    update(&app, &task_id, |session| {
        session.transition(AgentState::Cancelled)
    })
}
