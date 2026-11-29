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
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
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
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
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
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
}

/// The model and effort level the user picked for a session; `None` keeps the provider's own.
#[derive(Default, Debug, PartialEq, Eq)]
struct AgentOptions {
    model: Option<String>,
    effort: Option<String>,
}

/// Checks the picked names before they reach a command line or a protocol request: a model is
/// a provider's name such as `gpt-5.5`, `opus` or `anthropic/claude-sonnet`, an effort a word.
fn agent_options(
    provider: Provider,
    model: Option<String>,
    effort: Option<String>,
) -> Result<AgentOptions, String> {
    let model = model
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let effort = effort
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if let Some(model) = &model
        && (model.len() > 128
            || !model.starts_with(|c: char| c.is_ascii_alphanumeric())
            || !model.chars().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(c, '-' | '_' | '.' | ':' | '/' | '[' | ']' | '@')
            }))
    {
        return Err("Invalid model name".into());
    }
    if let Some(effort) = &effort {
        if provider == Provider::Opencode {
            return Err("OpenCode takes no effort level".into());
        }
        if effort.len() > 16 || !effort.chars().all(|c| c.is_ascii_lowercase()) {
            return Err("Invalid effort level".into());
        }
    }
    Ok(AgentOptions { model, effort })
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentModel {
    id: String,
    label: String,
    efforts: Vec<String>,
    default_effort: Option<String>,
    is_default: bool,
}

const CLAUDE_EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Claude Code's model aliases, which always name the latest model of each family.
fn claude_models() -> Vec<AgentModel> {
    [
        ("fable", "Fable"),
        ("opus", "Opus"),
        ("sonnet", "Sonnet"),
        ("haiku", "Haiku"),
    ]
    .into_iter()
    .map(|(id, label)| AgentModel {
        id: id.into(),
        label: label.into(),
        efforts: CLAUDE_EFFORTS.map(str::to_owned).to_vec(),
        default_effort: None,
        is_default: false,
    })
    .collect()
}

/// The models of Codex's `model/list` answer that its own picker shows.
fn codex_model_list(result: &Value) -> Vec<AgentModel> {
    result
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|model| {
            !model
                .get("hidden")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        })
        .filter_map(|model| {
            let id = model
                .get("model")
                .or_else(|| model.get("id"))?
                .as_str()?
                .to_owned();
            Some(AgentModel {
                label: model
                    .get("displayName")
                    .and_then(Value::as_str)
                    .unwrap_or(&id)
                    .to_owned(),
                efforts: model
                    .get("supportedReasoningEfforts")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|option| option.get("reasoningEffort")?.as_str().map(str::to_owned))
                    .collect(),
                default_effort: model
                    .get("defaultReasoningEffort")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                is_default: model
                    .get("isDefault")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                id,
            })
        })
        .collect()
}

/// Asks the user's `codex app-server` for its models, then ends it. A watchdog ends a server
/// that does not answer, so the read below returns.
fn codex_models() -> Result<Vec<AgentModel>, String> {
    let mut child = Command::new("codex")
        .args(["app-server", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Codex app-server could not be started: {error}"))?;
    let stdin = Mutex::new(child.stdin.take().ok_or("Codex input is unavailable")?);
    let mut reader = BufReader::new(child.stdout.take().ok_or("Codex output is unavailable")?);
    let child = Arc::new(Mutex::new(child));
    let done = Arc::new(AtomicBool::new(false));
    let (watched, finished) = (child.clone(), done.clone());
    std::thread::spawn(move || {
        for _ in 0..200 {
            if finished.load(Ordering::Relaxed) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        if let Ok(mut child) = watched.lock() {
            let _ = child.kill();
        }
    });
    let result = (|| {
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
            &json!({"jsonrpc":"2.0","id":2,"method":"model/list","params":{"limit":100}}),
        )?;
        response(&mut reader, 2)
    })();
    done.store(true, Ordering::Relaxed);
    if let Ok(mut child) = child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
        .map(|value| codex_model_list(&value))
        .map_err(|error| format!("Codex did not list its models: {error}"))
}

/// `opencode models` prints one `provider/model` per line.
fn opencode_model_list(output: &str) -> Vec<AgentModel> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.contains(char::is_whitespace)
                && line
                    .split_once('/')
                    .is_some_and(|(provider, model)| !provider.is_empty() && !model.is_empty())
        })
        .map(|line| AgentModel {
            id: line.into(),
            label: line.into(),
            efforts: Vec::new(),
            default_effort: None,
            is_default: false,
        })
        .collect()
}

fn opencode_models() -> Result<Vec<AgentModel>, String> {
    let mut child = Command::new("opencode")
        .arg("models")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("OpenCode could not be started: {error}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("OpenCode output is unavailable")?;
    let output = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    for _ in 0..200 {
        if child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_some()
        {
            let text = output.join().map_err(|_| "OpenCode output was lost")?;
            return Ok(opencode_model_list(&text));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("OpenCode did not list its models in time".into())
}

/// The models (and their effort levels) the Start work form offers for a provider.
#[tauri::command]
pub async fn task_agent_models(provider: Provider) -> Result<Vec<AgentModel>, String> {
    blocking(move || match provider {
        Provider::Claude => Ok(claude_models()),
        Provider::Codex => codex_models(),
        Provider::Opencode => opencode_models(),
    })
    .await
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

/// Starts a provider on a new conversation, or with `resume` on the saved one (after its
/// process ended, for example by a restart).
fn start_provider(
    provider: Provider,
    directory: &str,
    prompt: &str,
    options: &AgentOptions,
    resume: Option<&str>,
) -> Result<Started, String> {
    match provider {
        Provider::Codex => start_codex(directory, prompt, options, resume).map(
            |(child, stdin, reader, provider_id)| Started::Lines {
                child,
                stdin,
                reader,
                provider_id,
            },
        ),
        Provider::Claude => start_claude(directory, prompt, options, resume).map(
            |(child, stdin, reader, provider_id)| Started::Lines {
                child,
                stdin,
                reader,
                provider_id,
            },
        ),
        Provider::Opencode => start_opencode(directory, prompt, options, resume).map(
            |(child, reader, api, provider_id)| Started::OpenCode {
                child,
                reader,
                api,
                provider_id,
            },
        ),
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

/// What a task agent is told about asking: a question written in its last message ends the
/// turn in Review, so it asks through its question tool and waits (Codex's request_user_input,
/// Claude's AskUserQuestion; both answered in the task's details).
fn asking_instructions(tool: &str) -> String {
    format!(
        "You run inside Mozaik's task board, without a terminal. Whenever you need the user's \
         answer, choice or confirmation, ask with the {tool} tool and wait for the answer. \
         Never end your turn with a question written in your message: the user cannot answer \
         it there."
    )
}

fn start_codex(
    directory: &str,
    prompt: &str,
    options: &AgentOptions,
    resume: Option<&str>,
) -> Result<(Child, ChildStdin, BufReader<ChildStdout>, String), String> {
    // Codex asks its questions through request_user_input (answered in the task's details)
    // only with this feature; otherwise it ends the turn with the question as text.
    let mut child = Command::new("codex")
        .args([
            "app-server",
            "--stdio",
            "-c",
            "features.default_mode_request_user_input=true",
        ])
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
    // Auto mode: the sandbox keeps writes in the worktree, and Codex's own reviewer decides
    // what would leave it, instead of asking the user each time.
    let mut thread_params = json!({
        "cwd":directory,"approvalPolicy":"on-request","approvalsReviewer":"auto_review",
        "sandbox":"workspace-write","ephemeral":false,
        "developerInstructions":asking_instructions("request_user_input")
    });
    if let Some(model) = &options.model {
        thread_params["model"] = json!(model);
    }
    let method = match resume {
        Some(thread) => {
            thread_params["threadId"] = json!(thread);
            "thread/resume"
        }
        None => "thread/start",
    };
    send(
        &stdin,
        &json!({"jsonrpc":"2.0","id":2,"method":method,"params":thread_params}),
    )?;
    let thread = response(&mut reader, 2)?
        .pointer("/thread/id")
        .and_then(Value::as_str)
        .ok_or("Codex did not return a thread ID")?
        .to_owned();
    // The effort set on the first turn stays for the thread's later turns.
    let mut turn_params = json!({"threadId":thread,"input":[{"type":"text","text":prompt}]});
    if let Some(effort) = &options.effort {
        turn_params["effort"] = json!(effort);
    }
    send(
        &stdin,
        &json!({"jsonrpc":"2.0","id":3,"method":"turn/start","params":turn_params}),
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

/// Claude Code's arguments: fixed, plus the picked model and effort as separate values.
fn claude_args(session_id: &str, resume: bool, options: &AgentOptions) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        // Auto mode: Claude's classifier allows or blocks each action; what it still asks
        // comes to Mozaik as control requests on stdio (the task's details). The stdio prompt
        // tool also makes AskUserQuestion available, which `--permission-prompts host` does not.
        "--permission-mode",
        "auto",
        "--permission-prompt-tool",
        "stdio",
        if resume { "--resume" } else { "--session-id" },
        session_id,
    ]
    .map(str::to_owned)
    .to_vec();
    args.extend([
        "--append-system-prompt".into(),
        asking_instructions("AskUserQuestion"),
    ]);
    if let Some(model) = &options.model {
        args.extend(["--model".into(), model.clone()]);
    }
    if let Some(effort) = &options.effort {
        args.extend(["--effort".into(), effort.clone()]);
    }
    args
}

fn start_claude(
    directory: &str,
    prompt: &str,
    options: &AgentOptions,
    resume: Option<&str>,
) -> Result<(Child, ChildStdin, BufReader<ChildStdout>, String), String> {
    let session_id = resume
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut child = Command::new("claude")
        .args(claude_args(&session_id, resume.is_some(), options))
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
    options: &AgentOptions,
    resume: Option<&str>,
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
    let mut command = Command::new("opencode");
    command
        .args([
            "serve",
            "--hostname",
            "127.0.0.1",
            "--port",
            &port.to_string(),
        ])
        .env("OPENCODE_PASSWORD", &password);
    // OpenCode merges this inline configuration over the user's own. Edits, commands and
    // fetches run without asking in the task's folder; anything else still asks.
    let mut config = json!({
        "permission": {"edit": "allow", "bash": "allow", "webfetch": "allow"}
    });
    if let Some(model) = &options.model {
        config["model"] = json!(model);
    }
    command.env("OPENCODE_CONFIG_CONTENT", config.to_string());
    let mut child = command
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
    let session_id = match resume {
        Some(id) => id.to_owned(),
        None => create_opencode_session(&api, directory)?,
    };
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

fn create_opencode_session(api: &OpenCodeApi, directory: &str) -> Result<String, String> {
    let created: Value = api
        .request(reqwest::Method::POST, "/api/session")
        .json(&json!({"title":"Mozaik task","location":{"directory":directory}}))
        .send()
        .map_err(|error| format!("OpenCode session could not be created: {error}"))?
        .error_for_status()
        .map_err(|error| format!("OpenCode rejected the session: {error}"))?
        .json()
        .map_err(|error| format!("OpenCode returned an invalid session: {error}"))?;
    created
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "OpenCode did not return a session ID".into())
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
    let task = app
        .state::<Tasks>()
        .snapshot()
        .ok()
        .and_then(|document| document.tasks.into_iter().find(|task| task.id == task_id));
    let title = task
        .as_ref()
        .map(|task| task.title.clone())
        .unwrap_or_else(|| format!("Task {}", &task_id[..8.min(task_id.len())]));
    if let Workspace::Remote(mut workspace) = current.workspace.clone() {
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
    } else if let Workspace::Local(workspace) = current.workspace.clone() {
        // A failed commit keeps the changes in the worktree; Done then keeps it too.
        let note = match app
            .state::<Sessions>()
            .commit_local_turn(&workspace, &title)
        {
            Ok(Some(sha)) => format!("Committed {sha} to {}.", workspace.branch),
            Ok(None) => "The agent completed without uncommitted changes.".into(),
            Err(error) => format!("Commit failed: {error}. The changes are kept in the worktree."),
        };
        let _ = update(app, task_id, |session| {
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary);
            }
            session.add_message(MessageRole::System, note)?;
            session.transition(AgentState::Review)
        });
    }
}

/// A step's line, cut to a readable length.
fn step_text(text: String) -> String {
    let text = text.trim().replace(['\r', '\n'], " ");
    if text.chars().count() > 300 {
        format!("{}…", text.chars().take(299).collect::<String>())
    } else {
        text
    }
}

/// A finished Codex item as a step: commands, file changes, tools and searches.
fn codex_step(item: &Value) -> Option<String> {
    let text = |key: &str| item.get(key).and_then(Value::as_str).unwrap_or_default();
    let line = match text("type") {
        "commandExecution" => match item.get("exitCode").and_then(Value::as_i64) {
            Some(code) if code != 0 => format!("Ran {} (exit {code})", text("command")),
            _ => format!("Ran {}", text("command")),
        },
        "fileChange" => {
            let paths: Vec<&str> = item
                .get("changes")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|change| change.get("path").and_then(Value::as_str))
                .collect();
            if paths.is_empty() {
                return None;
            }
            format!("Changed {}", paths.join(", "))
        }
        "mcpToolCall" => format!("Used {}.{}", text("server"), text("tool")),
        "dynamicToolCall" => format!("Used {}", text("tool")),
        "webSearch" => format!("Searched the web: {}", text("query")),
        _ => return None,
    };
    Some(step_text(line))
}

/// What a started Codex item is doing while it runs (a long command, for example).
fn codex_activity(item: &Value) -> Option<String> {
    let text = |key: &str| item.get(key).and_then(Value::as_str).unwrap_or_default();
    match text("type") {
        "commandExecution" => Some(step_text(format!("Running {}", text("command")))),
        "fileChange" => Some("Editing files".into()),
        "mcpToolCall" => Some(step_text(format!(
            "Using {}.{}",
            text("server"),
            text("tool")
        ))),
        "webSearch" => Some("Searching the web".into()),
        "reasoning" => Some("Thinking".into()),
        _ => None,
    }
}

/// A Claude tool call as a step: the command, the file or the pattern it works on.
fn claude_step(name: &str, input: &Value) -> String {
    let field = |key: &str| input.get(key).and_then(Value::as_str);
    let detail = match name {
        "Bash" => field("command"),
        "Edit" | "Write" | "MultiEdit" | "Read" | "NotebookEdit" => {
            field("file_path").or(field("notebook_path"))
        }
        "Grep" | "Glob" => field("pattern"),
        "WebFetch" => field("url"),
        "WebSearch" => field("query"),
        "Task" | "Agent" => field("description"),
        _ => None,
    };
    step_text(match detail {
        Some(detail) => format!("{name}: {detail}"),
        None => name.to_owned(),
    })
}

fn read_codex(
    app: tauri::AppHandle,
    task_id: String,
    running: Arc<Running>,
    mut reader: BufReader<ChildStdout>,
) {
    std::thread::spawn(move || {
        // Each agent message shows once it is complete, not only at the turn's end; the
        // deltas are kept only for a message whose completion never came.
        let mut answer = String::new();
        let mut last = String::new();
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
                    Some("item/started") => {
                        if let Some(activity) =
                            value.pointer("/params/item").and_then(codex_activity)
                        {
                            let _ = update(&app, &task_id, |session| {
                                session.activity = Some(activity);
                                Ok(())
                            });
                        }
                    }
                    Some("item/completed")
                        if value.pointer("/params/item/type").and_then(Value::as_str)
                            != Some("agentMessage") =>
                    {
                        let step = value.pointer("/params/item").and_then(codex_step);
                        let _ = update(&app, &task_id, |session| {
                            session.activity = None;
                            match step {
                                Some(step) => session.add_message(MessageRole::Step, step),
                                None => Ok(()),
                            }
                        });
                    }
                    Some("item/completed") => {
                        answer.clear();
                        let text = value
                            .pointer("/params/item/text")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        if !text.trim().is_empty() {
                            last = text.to_owned();
                            let _ = update(&app, &task_id, |session| {
                                session.add_message(MessageRole::Agent, text.to_owned())
                            });
                        }
                    }
                    Some("turn/completed") => {
                        let ok = value.pointer("/params/turn/status").and_then(Value::as_str)
                            == Some("completed");
                        let rest = std::mem::take(&mut answer);
                        if !rest.trim().is_empty() {
                            last = rest.clone();
                            let _ = update(&app, &task_id, |session| {
                                session.add_message(MessageRole::Agent, rest)
                            });
                        }
                        complete_turn(&app, &task_id, ok, std::mem::take(&mut last));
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
                        // Each question is answered in the task's details; the answers return
                        // together, by question id, once each has one.
                        let request_id = value.get("id").cloned();
                        let questions =
                            codex_questions(value.pointer("/params").unwrap_or(&Value::Null));
                        let _ = update(&app, &task_id, |session| {
                            for (id, text, options) in questions {
                                session.request_choice(
                                    text,
                                    Some(id),
                                    request_id.clone(),
                                    options,
                                    None,
                                )?;
                            }
                            Ok(())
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
                        let steps: Vec<String> = value
                            .pointer("/message/content")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter(|item| {
                                item.get("type").and_then(Value::as_str) == Some("tool_use")
                            })
                            .map(|item| {
                                claude_step(
                                    item.get("name").and_then(Value::as_str).unwrap_or("Tool"),
                                    item.get("input").unwrap_or(&Value::Null),
                                )
                            })
                            .collect();
                        let text = value
                            .pointer("/message/content")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
                            .filter_map(|item| item.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n");
                        if !text.is_empty() || !steps.is_empty() {
                            let _ = update(&app, &task_id, |session| {
                                if !text.is_empty() {
                                    session.add_message(MessageRole::Agent, text)?;
                                }
                                // The last call is what Claude does now; it ends with the turn.
                                session.activity = steps.last().cloned();
                                for step in steps {
                                    session.add_message(MessageRole::Step, step)?;
                                }
                                Ok(())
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
                    Some("control_request")
                        if value.pointer("/request/tool_name").and_then(Value::as_str)
                            == Some("AskUserQuestion") =>
                    {
                        // Claude asks the user: each question is answered in the task's
                        // details, and the answers return as the tool's input.
                        let input = value
                            .pointer("/request/input")
                            .cloned()
                            .unwrap_or(Value::Null);
                        let request_id = value.get("request_id").cloned();
                        let _ = update(&app, &task_id, |session| {
                            for (text, options) in claude_questions(&input) {
                                session.request_choice(
                                    text.clone(),
                                    Some(text),
                                    request_id.clone(),
                                    options,
                                    Some(input.clone()),
                                )?;
                            }
                            Ok(())
                        });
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

/// The questions of Codex's request_user_input: each id, text and its options' labels.
fn codex_questions(params: &Value) -> Vec<(String, String, Vec<String>)> {
    params
        .get("questions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|question| {
            let id = question.get("id").and_then(Value::as_str)?.to_owned();
            let text = question
                .get("question")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .unwrap_or("The agent needs input")
                .to_owned();
            let options = question
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|option| option.get("label").and_then(Value::as_str))
                .map(str::to_owned)
                .collect();
            Some((id, text, options))
        })
        .collect()
}

/// Codex's request_user_input answered: question id → its answers.
fn codex_answers(questions: &[crate::task_agents::Question]) -> Value {
    let answers: serde_json::Map<String, Value> = questions
        .iter()
        .filter_map(|question| {
            Some((
                question.question_id.clone()?,
                json!({"answers":[question.answer.clone()?]}),
            ))
        })
        .collect();
    json!({"answers":answers})
}

/// The questions of Claude's AskUserQuestion input: each text and its options' labels.
fn claude_questions(input: &Value) -> Vec<(String, Vec<String>)> {
    input
        .get("questions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|question| {
            let text = question.get("question").and_then(Value::as_str)?.trim();
            let options = question
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|option| option.get("label").and_then(Value::as_str))
                .map(str::to_owned)
                .collect();
            (!text.is_empty()).then(|| (text.to_owned(), options))
        })
        .collect()
}

/// Claude's AskUserQuestion answered: its input with `answers` (question text → answer).
fn claude_answers(input: &Value, questions: &[crate::task_agents::Question]) -> Value {
    let answers: serde_json::Map<String, Value> = questions
        .iter()
        .filter_map(|question| {
            Some((
                question.question_id.clone()?,
                Value::String(question.answer.clone()?),
            ))
        })
        .collect();
    let mut updated = input.clone();
    if let Some(object) = updated.as_object_mut() {
        object.insert("answers".into(), Value::Object(answers));
    }
    updated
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
    mut request: StartLocalRequest,
) -> Result<Session, String> {
    blocking(move || {
        if request.prompt.trim().is_empty() {
            return Err("The agent prompt cannot be empty".into());
        }
        if app.state::<Sessions>().load(&request.task_id)?.is_some() {
            return Err("That task already has an agent session".into());
        }
        let options = agent_options(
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
        let started = match start_provider(
            request.provider,
            &workspace.worktree,
            request.prompt.trim(),
            &options,
            None,
        ) {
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
    mut request: StartRemoteRequest,
) -> Result<Session, String> {
    if request.prompt.trim().is_empty() {
        return Err("The agent prompt cannot be empty".into());
    }
    if app.state::<Sessions>().load(&request.task_id)?.is_some() {
        return Err("That task already has an agent session".into());
    }
    let options = agent_options(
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
    let started = match start_provider(
        request.provider,
        &workspace.cache_path,
        request.prompt.trim(),
        &options,
        None,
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

/// The next instruction in the same session: sent to the running provider, or, when its
/// process has ended (a restart, an interruption), to the provider started again on the
/// saved conversation in the task's folder. A stopped (cancelled) session continues the same way.
fn follow_up(app: &tauri::AppHandle, task_id: &str, text: &str) -> Result<Session, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("The follow-up cannot be empty".into());
    }
    let current = app
        .state::<Sessions>()
        .load(task_id)?
        .ok_or("That task has no agent session")?;
    if !matches!(
        current.state,
        AgentState::Review | AgentState::Interrupted | AgentState::Cancelled
    ) {
        return Err("Instructions can be sent once the agent's turn has ended".into());
    }
    // An interrupted or stopped session's process ended: it is started again, never written to.
    if matches!(
        current.state,
        AgentState::Interrupted | AgentState::Cancelled
    ) {
        end_process(app, task_id)?;
    }
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .map_err(|_| "Agent processes are unavailable")?
        .get(task_id)
        .cloned();
    let Some(running) = running else {
        return resume_session(app, &current, text);
    };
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
    update(app, task_id, |session| {
        session.add_message(MessageRole::User, text.into())?;
        session.transition(AgentState::Running)
    })
}

/// Starts the session's provider again on its saved conversation with the next instruction.
/// The model and effort are the conversation's own (Codex keeps them with the thread).
fn resume_session(
    app: &tauri::AppHandle,
    current: &Session,
    text: &str,
) -> Result<Session, String> {
    let conversation = current
        .provider_session_id
        .as_deref()
        .ok_or("This session has no conversation to continue")?;
    let folder = match &current.workspace {
        Workspace::Local(workspace) => workspace.worktree.clone(),
        Workspace::Remote(workspace) => workspace.cache_path.clone(),
    };
    let provider = current.provider;
    let started = start_provider(
        provider,
        &folder,
        text,
        &AgentOptions::default(),
        Some(conversation),
    )?;
    let (running, lines, events) = match started {
        Started::Lines {
            child,
            stdin,
            reader,
            provider_id,
        } => (
            Arc::new(Running {
                provider,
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
                provider,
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
        .insert(current.task_id.clone(), running.clone());
    // Running before the reader starts, so a quick turn's end finds the session running.
    let session = update(app, &current.task_id, |session| {
        session.add_message(MessageRole::User, text.into())?;
        session.transition(AgentState::Running)
    })?;
    let task_id = current.task_id.clone();
    match (provider, lines, events) {
        (Provider::Codex, Some(lines), _) => read_codex(app.clone(), task_id, running, lines),
        (Provider::Claude, Some(lines), _) => read_claude(app.clone(), task_id, running, lines),
        (Provider::Opencode, _, Some(events)) => {
            read_opencode(app.clone(), task_id, running, events)
        }
        _ => return Err("The agent started without its output".into()),
    }
    Ok(session)
}

/// Ends a task's provider process, if one is listed.
fn end_process(app: &tauri::AppHandle, task_id: &str) -> Result<(), String> {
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
        return Err("Stop the agent before completing the task".into());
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
        _ if running.provider == Provider::Codex || question.provider_input.is_some() => {
            // Codex's request_user_input and Claude's AskUserQuestion: the answers of one
            // request return together once each of its questions has one.
            let request_id = question.provider_request_id.clone();
            if running.provider == Provider::Codex && request_id.is_none() {
                return Err("That Codex question cannot be answered".into());
            }
            let session = update(&app, &task_id, |session| {
                session.add_message(MessageRole::User, answer.into())?;
                session.answer_input(&question_id, answer.into())
            })?;
            let asked: Vec<_> = session
                .questions
                .iter()
                .filter(|question| question.provider_request_id == request_id)
                .cloned()
                .collect();
            if asked.iter().all(|question| question.answer.is_some()) {
                let reply = if running.provider == Provider::Codex {
                    json!({"jsonrpc":"2.0","id":request_id,"result":codex_answers(&asked)})
                } else {
                    let input = asked
                        .first()
                        .and_then(|question| question.provider_input.clone())
                        .unwrap_or(Value::Null);
                    json!({"type":"control_response","response":{
                        "subtype":"success","request_id":request_id,
                        "response":{"behavior":"allow","updatedInput":claude_answers(&input, &asked)}
                    }})
                };
                send(stdio(&running)?, &reply)?;
            }
            return Ok(session);
        }
        Provider::Codex => return Err("That Codex question cannot be answered".into()),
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
    fn claude_questions_are_asked_one_by_one_and_answered_together() {
        let input = json!({"questions":[
            {"question":"Which database?","header":"DB","multiSelect":false,
             "options":[{"label":"SQLite","description":""},{"label":"Postgres","description":""}]},
            {"question":"Add tests?","header":"Tests","multiSelect":false,"options":[]}
        ]});
        let asked = claude_questions(&input);
        assert_eq!(
            asked,
            [
                (
                    "Which database?".to_owned(),
                    vec!["SQLite".to_owned(), "Postgres".to_owned()]
                ),
                ("Add tests?".to_owned(), vec![])
            ]
        );
        let task = uuid::Uuid::new_v4().to_string();
        let mut session = Session::new(
            task,
            Provider::Claude,
            Workspace::Local(crate::task_agents::LocalWorkspace {
                repository: "C:/repo".into(),
                worktree: "C:/wt".into(),
                base_ref: "main".into(),
                branch: "task/one".into(),
            }),
            "Do it".into(),
        );
        session.transition(AgentState::Running).unwrap();
        let ids: Vec<String> = asked
            .into_iter()
            .map(|(text, options)| {
                session
                    .request_choice(
                        text.clone(),
                        Some(text),
                        Some(json!("r1")),
                        options,
                        Some(input.clone()),
                    )
                    .unwrap()
            })
            .collect();
        session.answer_input(&ids[0], "Postgres".into()).unwrap();
        // One answer of two: Claude still waits.
        assert_eq!(session.state, AgentState::NeedsInput);
        session.answer_input(&ids[1], "Yes".into()).unwrap();
        assert_eq!(session.state, AgentState::Running);
        let updated = claude_answers(&input, &session.questions);
        assert_eq!(
            updated["answers"],
            json!({"Which database?":"Postgres","Add tests?":"Yes"})
        );
        assert_eq!(updated["questions"], input["questions"]);
    }

    #[test]
    fn codex_questions_keep_their_ids_and_options_and_answer_by_id() {
        let params = json!({"threadId":"t","turnId":"u","itemId":"i","isBlocking":true,
        "questions":[
            {"id":"module","header":"Module","question":"Which module?","isOther":true,
             "isSecret":false,"options":[{"label":"Existing","description":""}]},
            {"id":"name","header":"Name","question":"","isOther":true,"isSecret":false,
             "options":null}
        ]});
        let asked = codex_questions(&params);
        assert_eq!(
            asked,
            [
                (
                    "module".to_owned(),
                    "Which module?".to_owned(),
                    vec!["Existing".to_owned()]
                ),
                (
                    "name".to_owned(),
                    "The agent needs input".to_owned(),
                    vec![]
                )
            ]
        );
        let questions: Vec<_> = asked
            .into_iter()
            .map(|(id, prompt, options)| crate::task_agents::Question {
                id: id.clone(),
                prompt,
                question_id: Some(id.clone()),
                provider_request_id: Some(json!(7)),
                answer: Some(format!("{id} answer")),
                created_at: String::new(),
                answered_at: None,
                options,
                provider_input: None,
            })
            .collect();
        assert_eq!(
            codex_answers(&questions),
            json!({"answers":{
                "module":{"answers":["module answer"]},
                "name":{"answers":["name answer"]}
            }})
        );
    }

    #[test]
    fn model_and_effort_are_names_and_empty_keeps_the_provider_default() {
        assert_eq!(
            agent_options(Provider::Codex, Some(" ".into()), Some(String::new())).unwrap(),
            AgentOptions::default()
        );
        let picked = agent_options(
            Provider::Claude,
            Some("opus[1m]".into()),
            Some("high".into()),
        )
        .unwrap();
        assert_eq!(picked.model.as_deref(), Some("opus[1m]"));
        assert_eq!(picked.effort.as_deref(), Some("high"));
        assert!(agent_options(Provider::Opencode, Some("anthropic/claude".into()), None).is_ok());
        for model in ["--dangerous", "a b", "x;rm", "-m"] {
            assert!(
                agent_options(Provider::Claude, Some(model.into()), None).is_err(),
                "{model}"
            );
        }
        assert!(agent_options(Provider::Claude, None, Some("--max".into())).is_err());
        assert!(agent_options(Provider::Opencode, None, Some("high".into())).is_err());
    }

    #[test]
    fn agent_actions_become_short_steps() {
        let command = json!({"type":"commandExecution","command":"npm test","exitCode":1});
        assert_eq!(codex_step(&command).unwrap(), "Ran npm test (exit 1)");
        let edit = json!({"type":"fileChange","changes":[{"path":"src/a.ts"},{"path":"b.md"}]});
        assert_eq!(codex_step(&edit).unwrap(), "Changed src/a.ts, b.md");
        assert!(codex_step(&json!({"type":"reasoning"})).is_none());
        assert_eq!(
            codex_activity(&json!({"type":"commandExecution","command":"cargo build"})).unwrap(),
            "Running cargo build"
        );
        assert_eq!(
            claude_step("Edit", &json!({"file_path":"src/main.rs"})),
            "Edit: src/main.rs"
        );
        assert_eq!(claude_step("TodoWrite", &json!({})), "TodoWrite");
        let long = claude_step("Bash", &json!({"command": "x".repeat(400)}));
        assert_eq!(long.chars().count(), 300);
        assert!(!step_text("a\nb".into()).contains('\n'));
    }

    #[test]
    fn claude_gets_the_model_and_effort_as_separate_arguments() {
        let options = AgentOptions {
            model: Some("sonnet".into()),
            effort: Some("max".into()),
        };
        let args = claude_args("id", false, &options);
        assert_eq!(
            args[args.len() - 4..],
            ["--model", "sonnet", "--effort", "max"]
        );
        assert!(
            !claude_args("id", false, &AgentOptions::default()).contains(&"--model".to_owned())
        );
        let resumed = claude_args("id", true, &AgentOptions::default());
        let at = resumed.iter().position(|arg| arg == "--resume").unwrap();
        assert_eq!(resumed[at + 1], "id");
        assert!(!resumed.contains(&"--session-id".to_owned()));
        let mode = args
            .iter()
            .position(|arg| arg == "--permission-mode")
            .unwrap();
        assert_eq!(args[mode + 1], "auto");
    }

    #[test]
    fn provider_model_lists_keep_what_their_pickers_show() {
        let codex = codex_model_list(&json!({"data":[
            {"id":"a","model":"gpt-a","displayName":"GPT A","hidden":false,"isDefault":true,
             "defaultReasoningEffort":"medium",
             "supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]},
            {"id":"h","model":"hidden","displayName":"H","hidden":true}
        ]}));
        assert_eq!(
            codex,
            [AgentModel {
                id: "gpt-a".into(),
                label: "GPT A".into(),
                efforts: vec!["low".into(), "high".into()],
                default_effort: Some("medium".into()),
                is_default: true,
            }]
        );
        let opencode = opencode_model_list("anthropic/claude-x\nnot a model\nopenai/gpt-y\n\n");
        assert_eq!(
            opencode.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["anthropic/claude-x", "openai/gpt-y"]
        );
    }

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
