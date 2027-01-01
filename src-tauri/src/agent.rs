//! The Agent module: Claude Code (its stream-json protocol), Codex (its app-server JSON-RPC) and
//! OpenCode (its local HTTP server) in a chat view (`docs/decisions/059-agent-module.md`). Rust starts the agent with an argument
//! vector it builds from checked choices, passes each line the agent writes to the chat's window,
//! and writes only the messages built here: the user's text, an answer to a permission request
//! the agent made, an interrupt and a permission mode. One process per chat, owned by its window.
pub mod auth;
pub mod branch;
mod claude;
mod codex;
pub mod history;
mod opencode;
pub mod recents;
#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) use claude::chat_args;
pub(crate) use claude::trim_results;

use crate::background::NoWindow;
use crate::directory::blocking;
use crate::tasks::agent_processes::{
    AgentOptions, CLAUDE_CONFIG_DIR, ClaudeProfile, agent_options, agent_program, claude_home,
    claude_profiles,
};
use crate::tasks::agent_terminals::agent_home;
use crate::tasks::agents::Provider;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{State, WebviewWindow, ipc::Channel};

/// The permission modes the chat offers, as Claude names them; Codex's approval policy and
/// sandbox follow from them (`codex::policy`). `bypassPermissions` is left out: auto mode's
/// classifier (or Codex's reviewer) is the most Mozaik hands over.
pub(crate) const MODES: [&str; 4] = ["default", "acceptEdits", "plan", "auto"];
/// The largest message the user may send, and the longest string of a tool's result passed
/// to the view (a file read whole would otherwise cross the bridge on every line).
const MAX_MESSAGE: usize = 1 << 20;
/** Pictures a message may carry, and the largest one (as the agents accept them). */
const MAX_PICTURES: usize = 8;
const MAX_PICTURE: usize = 5 << 20;
const PICTURE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
pub(crate) const MAX_RESULT: usize = 20_000;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The coding agent of a chat.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Claude,
    Codex,
    Opencode,
}
impl Kind {
    fn provider(self) -> Provider {
        match self {
            Kind::Claude => Provider::Claude,
            Kind::Codex => Provider::Codex,
            Kind::Opencode => Provider::Opencode,
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AgentEvent {
    /// One JSON line the agent wrote (or, for Codex, one Rust made of an answer it got).
    Line { value: Value },
    /// The process ended; `error` is the end of what it wrote to its error output.
    Exit { code: Option<i32>, error: String },
}

/// A permission request the agent waits on, by the id the view knows it by.
enum Pending {
    /// Claude's tool input and suggested rules: an answer allows exactly what it asked for.
    Claude { input: Value, rules: Option<Value> },
    /// Codex's JSON-RPC request id, which the answer repeats.
    Codex { id: Value },
    /// OpenCode's permission request id.
    OpenCode { id: String },
}

/// How Rust writes to the agent: its standard input, or OpenCode's HTTP API.
enum Link {
    Pipe(Mutex<ChildStdin>),
    Http(opencode::Api),
}

struct Chat {
    window: String,
    kind: Kind,
    /// The conversation it runs (Claude's session, Codex's thread).
    session: String,
    link: Link,
    child: Mutex<Child>,
    pending: Mutex<HashMap<String, Pending>>,
    next: AtomicU64,
    /// Codex's running turn, for an interrupt or a message sent during it.
    turn: Mutex<Option<String>>,
}

impl Chat {
    fn send(&self, value: &Value) -> Result<(), String> {
        let Link::Pipe(stdin) = &self.link else {
            return Err("OpenCode takes its messages through its API".into());
        };
        let mut input = lock(stdin);
        serde_json::to_writer(&mut *input, value).map_err(|error| error.to_string())?;
        input
            .write_all(b"\n")
            .and_then(|_| input.flush())
            .map_err(|error| format!("The agent did not take the message: {error}"))
    }
    fn next_id(&self, prefix: &str) -> String {
        format!(
            "mozaik-{prefix}-{}",
            self.next.fetch_add(1, Ordering::Relaxed)
        )
    }
    fn kill(&self) {
        let mut child = lock(&self.child);
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// The chats' processes, by chat id.
#[derive(Default, Clone)]
pub struct AgentChats {
    chats: Arc<Mutex<HashMap<String, Arc<Chat>>>>,
    /** A session asked for from another module (the IDE's Open in Agent), until the Agent's
     * panel takes it: its agent and folder. */
    request: Arc<Mutex<Option<(Kind, String)>>>,
}

impl AgentChats {
    fn get(&self, window: &str, id: &str) -> Result<Arc<Chat>, String> {
        lock(&self.chats)
            .get(id)
            .filter(|chat| chat.window == window)
            .cloned()
            .ok_or_else(|| "That conversation is not running".into())
    }
    /// A chat runs this conversation.
    pub(crate) fn runs(&self, session: &str) -> bool {
        lock(&self.chats)
            .values()
            .any(|chat| chat.session == session)
    }
    fn stop(&self, id: &str) {
        let chat = lock(&self.chats).remove(id);
        if let Some(chat) = chat {
            chat.kill();
        }
    }
    pub fn close_window(&self, window: &str) {
        let ended: Vec<Arc<Chat>> = {
            let mut chats = lock(&self.chats);
            let ids: Vec<String> = chats
                .iter()
                .filter(|(_, chat)| chat.window == window)
                .map(|(id, _)| id.clone())
                .collect();
            ids.iter().filter_map(|id| chats.remove(id)).collect()
        };
        for chat in ended {
            chat.kill();
        }
    }
    pub fn close_all(&self) {
        let ended: Vec<Arc<Chat>> = lock(&self.chats).drain().map(|(_, chat)| chat).collect();
        for chat in ended {
            chat.kill();
        }
    }
}

/// A chat's id: the renderer's session key, a short token.
pub(crate) fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid conversation id".into());
    }
    Ok(())
}
/// A conversation id: a UUID, as Claude and Codex write it, or OpenCode's `ses_…`.
pub(crate) fn check_session(session: &str) -> Result<String, String> {
    if session.starts_with("ses_") {
        return opencode::check_session(session);
    }
    uuid::Uuid::parse_str(session)
        .map(|id| id.hyphenated().to_string())
        .map_err(|_| "Invalid conversation".into())
}
pub(crate) fn check_mode(mode: &str) -> Result<(), String> {
    MODES
        .contains(&mode)
        .then_some(())
        .ok_or_else(|| format!("Unknown permission mode {mode}"))
}
/// The folder the agent works in: a local folder that exists.
pub(crate) fn check_folder(folder: &str) -> Result<PathBuf, String> {
    if crate::remote::location(folder).is_some() {
        return Err("The Agent works in local folders only".into());
    }
    let path = PathBuf::from(folder);
    if !path.is_absolute() || !path.is_dir() {
        return Err(format!("The folder {folder} was not found"));
    }
    Ok(path)
}
/// The folder of the picked Claude profile (or Claude's default one), where its conversations are.
pub(crate) fn claude_folder(profile: Option<&str>) -> Result<PathBuf, String> {
    match profile.filter(|name| !name.is_empty()) {
        Some(name) => Ok(claude_home(name)?.folder),
        None => {
            agent_home(CLAUDE_CONFIG_DIR, ".claude").ok_or("The home folder was not found".into())
        }
    }
}

/// Cuts every string longer than `MAX_RESULT` in a value, keeping its start.
pub(crate) fn trim_strings(value: &mut Value) {
    // A picture is kept whole: cut, it would not show.
    if value.get("type").and_then(Value::as_str) == Some("image") {
        return;
    }
    match value {
        Value::String(text) if text.len() > MAX_RESULT => {
            let mut cut = MAX_RESULT;
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            text.truncate(cut);
            text.push_str("\n… (cut)");
        }
        Value::Array(items) => items.iter_mut().for_each(trim_strings),
        Value::Object(fields) => fields.values_mut().for_each(trim_strings),
        _ => {}
    }
}

fn find_program(name: &str) -> Option<PathBuf> {
    let program = agent_program(name);
    if program.is_absolute() {
        return Some(program);
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}
fn program(kind: Kind) -> Result<PathBuf, String> {
    match kind {
        Kind::Claude => find_program("claude").ok_or("Claude Code (claude) was not found on PATH"),
        Kind::Codex => find_program("codex").ok_or("Codex (codex) was not found on PATH"),
        Kind::Opencode => {
            find_program("opencode").ok_or("OpenCode (opencode) was not found on PATH")
        }
    }
    .map_err(str::to_owned)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    /// The `claude`, `codex` and `opencode` that would run, or None when one is not installed.
    claude: Option<String>,
    codex: Option<String>,
    opencode: Option<String>,
    profiles: Vec<ClaudeProfile>,
}

#[tauri::command]
pub async fn agent_info() -> Result<AgentInfo, String> {
    blocking(|| {
        let home = std::env::home_dir().ok_or("The home folder was not found")?;
        let default = agent_home(CLAUDE_CONFIG_DIR, ".claude");
        Ok(AgentInfo {
            claude: find_program("claude").map(|path| path.display().to_string()),
            codex: find_program("codex").map(|path| path.display().to_string()),
            opencode: find_program("opencode").map(|path| path.display().to_string()),
            profiles: claude_profiles(&home, default.as_deref()),
        })
    })
    .await
}

/// Codex's models, from its own `model/list` (Claude's are its fixed aliases in the view).
#[tauri::command]
pub async fn agent_codex_models() -> Result<Value, String> {
    blocking(codex::models).await
}

/// OpenCode's models (its connected providers'), from `opencode models`.
#[tauri::command]
pub async fn agent_opencode_models() -> Result<Value, String> {
    blocking(opencode::models).await
}

/// A started agent, before its lines are read.
struct Started {
    child: Child,
    stdin: ChildStdin,
    reader: BufReader<ChildStdout>,
    session: String,
}

/// Starts the agent for a chat (ending the one it had): on a new conversation, or with
/// `resume` on the saved one. Returns the conversation id.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_start(
    window: WebviewWindow,
    chats: State<'_, AgentChats>,
    id: String,
    kind: Kind,
    folder: String,
    session: Option<String>,
    resume: bool,
    mode: String,
    model: Option<String>,
    effort: Option<String>,
    profile: Option<String>,
    events: Channel<AgentEvent>,
) -> Result<String, String> {
    check_id(&id)?;
    check_mode(&mode)?;
    let session = session.as_deref().map(check_session).transpose()?;
    if resume && session.is_none() {
        return Err("No conversation to continue".into());
    }
    let options = agent_options(kind.provider(), model, effort)?;
    let profile = profile.filter(|name| !name.is_empty() && kind == Kind::Claude);
    let chats = chats.inner().clone();
    let label = window.label().to_owned();
    blocking(move || {
        let directory = check_folder(&folder)?;
        // One process per conversation: another window may show the same session.
        if let Some(session) = &session
            && lock(&chats.chats)
                .iter()
                .any(|(other, chat)| other != &id && &chat.session == session)
        {
            return Err("This conversation is running in another Agent session".into());
        }
        if kind == Kind::Opencode {
            let opened = opencode::start(
                &directory,
                session.filter(|_| resume).as_deref(),
                &mode,
                &options,
            )?;
            let opencode::Opened {
                mut child,
                api,
                events: reader,
                session,
                first,
            } = opened;
            let errors = error_tail(&mut child);
            let chat = Arc::new(Chat {
                window: label,
                kind,
                session: session.clone(),
                link: Link::Http(api),
                child: Mutex::new(child),
                pending: Mutex::default(),
                next: AtomicU64::new(1),
                turn: Mutex::default(),
            });
            chats.stop(&id);
            lock(&chats.chats).insert(id.clone(), chat.clone());
            let _ = events.send(AgentEvent::Line { value: first });
            read_lines(chats, id, chat, reader, errors, events);
            return Ok(session);
        }
        let program = program(kind)?;
        let started = match kind {
            Kind::Claude => claude::start(
                program,
                &directory,
                session,
                resume,
                &mode,
                &options,
                profile.as_deref(),
            )?,
            Kind::Codex => codex::start(
                program,
                &directory,
                session.filter(|_| resume).as_deref(),
                &mode,
                &options,
            )?,
            Kind::Opencode => unreachable!("OpenCode started above"),
        };
        let Started {
            mut child,
            stdin,
            reader,
            session,
        } = started;
        let errors = error_tail(&mut child);
        let chat = Arc::new(Chat {
            window: label,
            kind,
            session: session.clone(),
            link: Link::Pipe(Mutex::new(stdin)),
            child: Mutex::new(child),
            pending: Mutex::default(),
            next: AtomicU64::new(1),
            turn: Mutex::default(),
        });
        chats.stop(&id);
        lock(&chats.chats).insert(id.clone(), chat.clone());
        read_lines(chats, id, chat, Box::new(reader), errors, events);
        Ok(session)
    })
    .await
}

fn error_tail(child: &mut Child) -> Arc<Mutex<String>> {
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
                let mut text = lock(&kept);
                text.push_str(&String::from_utf8_lossy(&buffer[..size]));
                if text.len() > KEEP {
                    let mut cut = text.len() - KEEP;
                    while !text.is_char_boundary(cut) {
                        cut += 1;
                    }
                    text.drain(..cut);
                }
            }
        });
    }
    tail
}

fn read_lines(
    chats: AgentChats,
    id: String,
    chat: Arc<Chat>,
    mut reader: Box<dyn BufRead + Send>,
    errors: Arc<Mutex<String>>,
    events: Channel<AgentEvent>,
) {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match reader.read_until(b'\n', &mut bytes) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            // OpenCode's events come as server-sent events, one `data:` line each.
            let line = match chat.kind {
                Kind::Opencode => match bytes.strip_prefix(b"data:") {
                    Some(data) => data,
                    None => continue,
                },
                _ => &bytes[..],
            };
            let Ok(value) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            let shown = match chat.kind {
                Kind::Claude => claude::observe(&chat, value),
                Kind::Codex => codex::observe(&chat, value),
                Kind::Opencode => opencode::observe(&chat, value),
            };
            if let Some(value) = shown {
                let _ = events.send(AgentEvent::Line { value });
            }
        }
        let code = lock(&chat.child)
            .wait()
            .ok()
            .and_then(|status| status.code());
        {
            let mut running = lock(&chats.chats);
            if running
                .get(&id)
                .is_some_and(|known| Arc::ptr_eq(known, &chat))
            {
                running.remove(&id);
            }
        }
        let error = lock(&errors).trim().to_owned();
        let _ = events.send(AgentEvent::Exit { code, error });
    });
}

/// A picture pasted into a message: its type and its bytes in base64.
#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    pub(crate) media_type: String,
    pub(crate) data: String,
}

/// Pictures as the agents take them: a known image type, base64 bytes, within the limits.
pub(crate) fn check_pictures(pictures: &[Picture]) -> Result<(), String> {
    if pictures.len() > MAX_PICTURES {
        return Err(format!("A message takes at most {MAX_PICTURES} pictures"));
    }
    for picture in pictures {
        if !PICTURE_TYPES.contains(&picture.media_type.as_str()) {
            return Err("Only PNG, JPEG, GIF and WebP pictures can be sent".into());
        }
        if picture.data.is_empty()
            || !picture
                .data
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        {
            return Err("A picture's data is not base64".into());
        }
        if picture.data.len() / 4 * 3 > MAX_PICTURE {
            return Err("A picture may be at most 5 MB".into());
        }
    }
    Ok(())
}

/// The user's message, with any pasted pictures: the next turn of the conversation, or (Codex)
/// added to the running one. Codex takes the model and effort with each turn; Claude was
/// started with them.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn agent_send(
    window: WebviewWindow,
    chats: State<'_, AgentChats>,
    id: String,
    text: String,
    pictures: Option<Vec<Picture>>,
    model: Option<String>,
    effort: Option<String>,
) -> Result<(), String> {
    let text = text.trim();
    let pictures = pictures.unwrap_or_default();
    if text.is_empty() && pictures.is_empty() {
        return Err("The message is empty".into());
    }
    if text.len() > MAX_MESSAGE {
        return Err("The message is too long".into());
    }
    check_pictures(&pictures)?;
    let chat = chats.get(window.label(), &id)?;
    match chat.kind {
        Kind::Claude => chat.send(&claude::message(text, &pictures)),
        Kind::Codex => {
            let options = agent_options(Provider::Codex, model, effort)?;
            codex::send(&chat, text, &pictures, &options)
        }
        Kind::Opencode => {
            let options = agent_options(Provider::Opencode, model, None)?;
            opencode::send(&chat, text, &pictures, &options)
        }
    }
}

/// Runs one of Codex's commands that its protocol has (`/compact`, `/review` of the uncommitted
/// changes) or one of OpenCode's (`/compact` with the model, or a command it lists, with what was
/// typed after it); Claude's slash commands are sent as messages.
#[tauri::command]
pub fn agent_command(
    window: WebviewWindow,
    chats: State<'_, AgentChats>,
    id: String,
    name: String,
    arguments: Option<String>,
    model: Option<String>,
) -> Result<(), String> {
    let chat = chats.get(window.label(), &id)?;
    match chat.kind {
        Kind::Claude => Err("Claude's commands are sent as messages".into()),
        Kind::Codex => codex::command(&chat, &name),
        Kind::Opencode => {
            let arguments = arguments.unwrap_or_default();
            if arguments.len() > MAX_MESSAGE {
                return Err("The message is too long".into());
            }
            let options = agent_options(Provider::Opencode, model, None)?;
            opencode::command(&chat, &name, arguments.trim(), options.model.as_deref())
        }
    }
}

/// Answers a permission request the agent made: allows it (once, or with `always` for the rest
/// of the session), or denies it.
#[tauri::command]
pub fn agent_permission(
    window: WebviewWindow,
    chats: State<'_, AgentChats>,
    id: String,
    request: String,
    allow: bool,
    always: bool,
) -> Result<(), String> {
    let chat = chats.get(window.label(), &id)?;
    let pending = lock(&chat.pending)
        .remove(&request)
        .ok_or("That request was already answered")?;
    chat.send(&match pending {
        Pending::Claude { input, rules } => claude::answer(&request, input, rules, allow, always),
        Pending::Codex { id } => codex::answer(id, allow, always),
        Pending::OpenCode { id } => return opencode::answer(&chat, &id, allow, always),
    })
}

/// Stops the agent's current turn; the process and the conversation go on.
#[tauri::command]
pub fn agent_interrupt(
    window: WebviewWindow,
    chats: State<'_, AgentChats>,
    id: String,
) -> Result<(), String> {
    let chat = chats.get(window.label(), &id)?;
    match chat.kind {
        Kind::Claude => chat.send(&claude::control(&chat, json!({"subtype":"interrupt"}))),
        Kind::Codex => codex::interrupt(&chat),
        Kind::Opencode => opencode::interrupt(&chat),
    }
}

/// Changes Claude's permission mode in its running process (Codex starts again with another).
#[tauri::command]
pub fn agent_set_mode(
    window: WebviewWindow,
    chats: State<'_, AgentChats>,
    id: String,
    mode: String,
) -> Result<(), String> {
    check_mode(&mode)?;
    let chat = chats.get(window.label(), &id)?;
    if chat.kind != Kind::Claude {
        return Err("This agent takes a new mode with its next start".into());
    }
    chat.send(&claude::control(
        &chat,
        json!({"subtype":"set_permission_mode","mode":mode}),
    ))
}

/// Asks Claude's running process for its context usage, its usage limits or its MCP servers, or turns a server on
/// or off or connects it again, as its `/mcp` does; the answer comes as one of its lines.
#[tauri::command]
pub fn agent_control(
    window: WebviewWindow,
    chats: State<'_, AgentChats>,
    id: String,
    control: claude::Control,
    server: Option<String>,
) -> Result<(), String> {
    let chat = chats.get(window.label(), &id)?;
    if chat.kind != Kind::Claude {
        return Err("Only Claude Code takes this".into());
    }
    let answer = match control {
        claude::Control::Context => claude::CONTEXT_REQUEST,
        claude::Control::Usage => claude::USAGE_REQUEST,
        claude::Control::McpStatus => claude::MCP_REQUEST,
        _ => claude::MCP_CHANGE,
    };
    chat.send(&claude::control_for(answer, control, server.as_deref())?)
}

/// Ends a chat's process (its session closed, or other choices start it again).
#[tauri::command]
pub fn agent_stop(window: WebviewWindow, chats: State<'_, AgentChats>, id: String) {
    if chats.get(window.label(), &id).is_ok() {
        chats.stop(&id);
    }
}

/// Asks the Agent for a new session of `kind` in a folder (the IDE's Open in Agent). The panel
/// takes it when it shows (the caller opens or raises it) or, if it shows already, on the event.
#[tauri::command]
pub fn agent_request_session(
    app: tauri::AppHandle,
    chats: State<'_, AgentChats>,
    kind: Kind,
    folder: String,
) -> Result<(), String> {
    let folder = check_folder(&folder)?.display().to_string();
    *lock(&chats.request) = Some((kind, folder));
    let _ = tauri::Emitter::emit(&app, "agent-session-request", ());
    Ok(())
}

/// The session asked for, once.
#[tauri::command]
pub fn agent_take_request(chats: State<'_, AgentChats>) -> Option<(Kind, String)> {
    lock(&chats.request).take()
}

fn same_folder(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .eq_ignore_ascii_case(b.to_string_lossy().trim_end_matches(['\\', '/']))
    } else {
        a == b
    }
}
