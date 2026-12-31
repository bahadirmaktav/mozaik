//! Codex in a chat: `codex app-server --stdio`, JSON-RPC over its standard input and output.
//! Its conversations (threads) are listed, read, named and archived through the same protocol,
//! by a short-lived app-server, so Mozaik reads none of Codex's files.
use super::*;
use crate::tasks::agent_processes::{CODEX_TASK_CONFIG, codex_model_list, sandbox_path};
use std::time::{Duration, Instant};

/// How long a short-lived app-server may take to answer one request.
const ANSWER_TIME: Duration = Duration::from_secs(30);
/// The server requests a person answers; any other is refused at once so Codex never waits.
const APPROVALS: [&str; 2] = [
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
];
/// Notifications the view has no use for, left out to keep the bridge quiet.
const UNSHOWN: [&str; 6] = [
    "item/commandExecution/outputDelta",
    "item/fileChange/outputDelta",
    "command/exec/outputDelta",
    "process/outputDelta",
    "mcpServer/startupStatus/updated",
    "item/mcpToolCall/progress",
];

/// Codex's approval policy and sandbox for a permission mode.
pub(crate) fn policy(mode: &str) -> Value {
    match mode {
        // Asks before anything but trusted read-only commands.
        "default" => json!({"approvalPolicy":"untrusted","sandbox":"workspace-write"}),
        // Edits and commands within the folder go ahead; leaving the sandbox asks.
        "acceptEdits" => json!({"approvalPolicy":"on-request","sandbox":"workspace-write"}),
        "plan" => json!({"approvalPolicy":"on-request","sandbox":"read-only"}),
        // Codex's own reviewer decides what would leave the sandbox, as in Tasks.
        _ => json!({
            "approvalPolicy":"on-request","sandbox":"workspace-write","approvalsReviewer":"auto_review"
        }),
    }
}

/// `codex app-server` in a folder, with Tasks' limits: no computer use or browsers, and a PATH
/// without the Store's app aliases its Windows sandbox cannot start.
fn spawn(program: PathBuf, directory: &Path) -> Result<Child, String> {
    let mut command = Command::new(program);
    command
        .no_window()
        .args(["app-server", "--stdio"])
        .args(CODEX_TASK_CONFIG);
    if let Some(path) = sandbox_path() {
        command.env("PATH", path);
    }
    command
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Codex could not be started: {error}"))
}

fn write(stdin: &mut ChildStdin, value: &Value) -> Result<(), String> {
    serde_json::to_writer(&mut *stdin, value).map_err(|error| error.to_string())?;
    stdin
        .write_all(b"\n")
        .and_then(|_| stdin.flush())
        .map_err(|error| format!("Codex did not take the request: {error}"))
}

/// Waits for the answer to request `id`, skipping the notifications before it.
fn wait(reader: &mut BufReader<ChildStdout>, id: u64) -> Result<Value, String> {
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader
            .read_until(b'\n', &mut line)
            .map_err(|e| e.to_string())?
            == 0
        {
            return Err("Codex exited while starting".into());
        }
        let Ok(value) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if value.get("method").is_some() || value.get("id").and_then(Value::as_u64) != Some(id) {
            continue;
        }
        if let Some(error) = value.get("error") {
            let message = error.get("message").and_then(Value::as_str).unwrap_or("");
            return Err(format!("Codex refused the request: {message}"));
        }
        return value
            .get("result")
            .cloned()
            .ok_or_else(|| "Codex's answer had no result".into());
    }
}

/// Starts Codex and its handshake: `initialize`, then a new thread or the saved one resumed.
fn handshake(stdin: &mut ChildStdin, reader: &mut BufReader<ChildStdout>) -> Result<(), String> {
    write(
        stdin,
        &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"mozaik","title":"Mozaik Agent","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}
        }}),
    )?;
    wait(reader, 1)?;
    write(
        stdin,
        &json!({"jsonrpc":"2.0","method":"initialized","params":{}}),
    )
}

pub(super) fn start(
    program: PathBuf,
    directory: &Path,
    thread: Option<&str>,
    mode: &str,
    options: &AgentOptions,
) -> Result<Started, String> {
    let mut child = spawn(program, directory)?;
    let mut stdin = child.stdin.take().ok_or("Codex's input is unavailable")?;
    let stdout = child.stdout.take().ok_or("Codex's output is unavailable")?;
    let mut reader = BufReader::new(stdout);
    let result = (|| {
        handshake(&mut stdin, &mut reader)?;
        let mut params = policy(mode);
        params["cwd"] = json!(directory.display().to_string());
        if let Some(model) = &options.model {
            params["model"] = json!(model);
        }
        let method = match thread {
            Some(thread) => {
                params["threadId"] = json!(thread);
                // The view reads the conversation itself; the answer needs no turns.
                params["excludeTurns"] = json!(true);
                "thread/resume"
            }
            None => "thread/start",
        };
        write(
            &mut stdin,
            &json!({"jsonrpc":"2.0","id":2,"method":method,"params":params}),
        )?;
        let answer = wait(&mut reader, 2)?;
        let id = answer
            .pointer("/thread/id")
            .and_then(Value::as_str)
            .ok_or("Codex did not name the conversation")?;
        check_session(id)
    })();
    match result {
        Ok(session) => Ok(Started {
            child,
            stdin,
            reader,
            session,
        }),
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(error)
        }
    }
}

/// What of a Codex message goes to the view. Approval requests are kept for their answer; any
/// other request is refused at once. Answers to Mozaik's own requests become notifications.
pub(super) fn observe(chat: &Chat, mut value: Value) -> Option<Value> {
    let method = value
        .get("method")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let id = value.get("id").cloned();
    match (method.as_deref(), id) {
        (Some(method), Some(id)) => {
            if APPROVALS.contains(&method) {
                lock(&chat.pending).insert(request_key(&id), Pending::Codex { id });
            } else {
                let _ = chat.send(&json!({"jsonrpc":"2.0","id":id,"error":{
                    "code":-32601,"message":"Mozaik does not answer this request"
                }}));
            }
        }
        (Some(method), None) => {
            if UNSHOWN.contains(&method) {
                return None;
            }
            match method {
                "turn/started" => {
                    *lock(&chat.turn) = value
                        .pointer("/params/turn/id")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                }
                "turn/completed" => {
                    *lock(&chat.turn) = None;
                    // The limits after the turn, as an answer turned into a notification.
                    let _ = chat.send(&json!({
                        "jsonrpc":"2.0","id":chat.next_id("limits"),
                        "method":"account/rateLimits/read","params":{}
                    }));
                }
                _ => {}
            }
        }
        (None, Some(id)) => {
            let id = id.as_str().unwrap_or_default();
            if let Some(error) = value.get("error") {
                let message = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("Codex refused the request");
                return Some(json!({"method":"error","params":{
                    "error":{"message":message},"willRetry":false
                }}));
            }
            if id.starts_with("mozaik-limits") {
                return value
                    .pointer("/result/rateLimits")
                    .cloned()
                    .map(|limits| {
                        json!({"method":"account/rateLimits/updated","params":{"rateLimits":limits}})
                    });
            }
            return None;
        }
        (None, None) => return None,
    }
    if let Some(params) = value.get_mut("params") {
        trim_strings(params);
    }
    Some(value)
}

/// The id the view knows a request by: its JSON-RPC id as text.
pub(crate) fn request_key(id: &Value) -> String {
    match id {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

/// The user's text: a new turn, or added to the running one (`turn/steer`).
/// The user's input: its text, then its pictures as data URLs.
pub(crate) fn input(text: &str, pictures: &[Picture]) -> Value {
    let mut input: Vec<Value> = Vec::new();
    if !text.is_empty() {
        input.push(json!({"type":"text","text":text}));
    }
    input.extend(
        pictures.iter().map(
            |p| json!({"type":"image","url":format!("data:{};base64,{}", p.media_type, p.data)}),
        ),
    );
    Value::Array(input)
}

pub(super) fn send(
    chat: &Chat,
    text: &str,
    pictures: &[Picture],
    options: &AgentOptions,
) -> Result<(), String> {
    let input = input(text, pictures);
    let turn = lock(&chat.turn).clone();
    let request = match turn {
        Some(turn) => json!({
            "jsonrpc":"2.0","id":chat.next_id("steer"),"method":"turn/steer",
            "params":{"threadId":chat.session,"expectedTurnId":turn,"input":input}
        }),
        None => {
            let mut params = json!({"threadId":chat.session,"input":input});
            if let Some(model) = &options.model {
                params["model"] = json!(model);
            }
            if let Some(effort) = &options.effort {
                params["effort"] = json!(effort);
            }
            json!({"jsonrpc":"2.0","id":chat.next_id("turn"),"method":"turn/start","params":params})
        }
    };
    chat.send(&request)
}

/// The request for one of the commands Codex's protocol has, or None for any other name.
pub(crate) fn command_request(session: &str, name: &str, id: &str) -> Option<Value> {
    let (method, params) = match name {
        "compact" => ("thread/compact/start", json!({"threadId":session})),
        "review" => (
            "review/start",
            json!({"threadId":session,"target":{"type":"uncommittedChanges"}}),
        ),
        _ => return None,
    };
    Some(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
}

pub(super) fn command(chat: &Chat, name: &str) -> Result<(), String> {
    let request = command_request(&chat.session, name, &chat.next_id("command"))
        .ok_or_else(|| format!("Codex has no /{name} here"))?;
    chat.send(&request)
}

pub(super) fn answer(id: Value, allow: bool, always: bool) -> Value {
    let decision = match (allow, always) {
        (true, true) => "acceptForSession",
        (true, false) => "accept",
        (false, _) => "decline",
    };
    json!({"jsonrpc":"2.0","id":id,"result":{"decision":decision}})
}

pub(super) fn interrupt(chat: &Chat) -> Result<(), String> {
    let Some(turn) = lock(&chat.turn).clone() else {
        return Ok(());
    };
    chat.send(&json!({
        "jsonrpc":"2.0","id":chat.next_id("interrupt"),"method":"turn/interrupt",
        "params":{"threadId":chat.session,"turnId":turn}
    }))
}

/// One request to a short-lived app-server in `directory`, which ends with its answer.
fn request(directory: &Path, method: &str, params: Value) -> Result<Value, String> {
    let mut child = spawn(program(Kind::Codex)?, directory)?;
    let result = (|| {
        let mut stdin = child.stdin.take().ok_or("Codex's input is unavailable")?;
        let stdout = child.stdout.take().ok_or("Codex's output is unavailable")?;
        let (sender, receiver) = std::sync::mpsc::channel();
        let method = method.to_owned();
        // The answer is waited for on its own thread, so a stuck server cannot hold the caller.
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let answer = handshake(&mut stdin, &mut reader).and_then(|_| {
                write(
                    &mut stdin,
                    &json!({"jsonrpc":"2.0","id":2,"method":method,"params":params}),
                )?;
                wait(&mut reader, 2)
            });
            let _ = sender.send(answer);
        });
        let started = Instant::now();
        receiver
            .recv_timeout(ANSWER_TIME.saturating_sub(started.elapsed()))
            .map_err(|_| "Codex did not answer in time".to_string())?
    })();
    let _ = child.kill();
    let _ = child.wait();
    result
}

pub(super) fn models() -> Result<Value, String> {
    let home = std::env::home_dir().ok_or("The home folder was not found")?;
    let result = request(&home, "model/list", json!({}))?;
    serde_json::to_value(codex_model_list(&result)).map_err(|error| error.to_string())
}

/// The folder's threads, the newest first, as the Agent lists conversations.
pub(super) fn conversations(folder: &Path) -> Result<Vec<history::Conversation>, String> {
    let result = request(
        folder,
        "thread/list",
        json!({"cwd":folder.display().to_string(),"limit":50,"sortKey":"updated_at"}),
    )?;
    Ok(result
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|thread| {
            let id = check_session(thread.get("id")?.as_str()?).ok()?;
            let name = thread
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty());
            let preview = thread.get("preview").and_then(Value::as_str).unwrap_or("");
            let title = name.unwrap_or(preview).lines().next()?.trim();
            if title.is_empty() {
                return None;
            }
            let seconds = thread.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
            Some(history::Conversation::new(
                id,
                title.chars().take(100).collect(),
                name.is_some(),
                seconds * 1000,
            ))
        })
        .collect())
}

/// A thread's items, oldest first, each as the `item/completed` notification that showed it.
pub(super) fn transcript(folder: &Path, thread: &str) -> Result<Vec<Value>, String> {
    let result = request(
        folder,
        "thread/read",
        json!({"threadId":thread,"includeTurns":true}),
    )?;
    let mut lines: Vec<Value> = result
        .pointer("/thread/turns")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|turn| {
            turn.get("items")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        })
        .map(|item| json!({"method":"item/completed","params":{"item":item}}))
        .collect();
    lines.iter_mut().for_each(trim_strings);
    Ok(lines)
}

pub(super) fn rename(folder: &Path, thread: &str, name: &str) -> Result<(), String> {
    request(
        folder,
        "thread/name/set",
        json!({"threadId":thread,"name":name}),
    )
    .map(|_| ())
}

/// Codex's own removal: an archived thread can be brought back from Codex.
pub(super) fn archive(folder: &Path, thread: &str) -> Result<(), String> {
    request(folder, "thread/archive", json!({"threadId":thread})).map(|_| ())
}
