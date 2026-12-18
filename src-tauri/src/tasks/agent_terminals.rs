//! A task agent's own interface in a terminal (decision 048). The terminal belongs to the
//! application, not to a window: it goes on while no view shows it, and a view that attaches
//! gets what it printed so far. What the terminal prints is never read for the agent's state:
//! Claude's and Codex's turns are followed in the conversation file each writes itself, and
//! OpenCode's through its server's events (`task_agent_processes.rs`).
use crate::{
    directory::blocking,
    tasks::agent_processes::{
        AgentOptions, CLAUDE_CONFIG_DIR, CODEX_TASK_CONFIG, ClaudeHome, agent_options,
        agent_program, claude_home, complete_turn, end_process, sandbox_path, serve_opencode,
        update,
    },
    tasks::agents::{
        AgentState, COMMIT_REQUEST, MessageRole, Provider, Session, Sessions, TERMINAL_AUTONOMY,
        stated_commit,
    },
    terminal::{AGENT_WINDOW, Shell, TerminalEvent, TerminalSessions},
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, State, ipc::Channel};

/// What a terminal keeps for a view that attaches later.
const KEPT_OUTPUT: usize = 1024 * 1024;
/// The size a terminal starts with when no view showed one yet.
const FIRST_SIZE: (u16, u16) = (100, 30);
/// An agent given a prompt that writes nothing of it for this long waits for the user, for
/// example in its question whether the folder is trusted.
const SILENT_START: Duration = Duration::from_secs(20);
/// A longer prompt goes through a file: Windows takes at most 32767 characters of command line.
const PROMPT_ARGUMENT: usize = 16_000;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct Output {
    text: String,
    view: Option<Channel<TerminalEvent>>,
}
impl Output {
    fn add(&mut self, data: &str) {
        self.text.push_str(data);
        // Cut now and then, not with every piece.
        if self.text.len() > KEPT_OUTPUT * 5 / 4 {
            let mut cut = self.text.len() - KEPT_OUTPUT;
            while !self.text.is_char_boundary(cut) {
                cut += 1;
            }
            self.text.drain(..cut);
        }
    }
}

pub struct AgentTerminal {
    id: String,
    output: Mutex<Output>,
    /// A turn runs.
    busy: AtomicBool,
    exited: AtomicBool,
    /// The agent's last message of the turn, which holds the commit message.
    answer: Mutex<String>,
    /// The commit message an earlier message of the turn stated.
    commit: Mutex<Option<String>>,
    /// The answer of a turn that was asked for its missing commit message.
    asked: Mutex<Option<String>>,
}

#[derive(Default)]
pub struct AgentTerminals {
    open: Mutex<HashMap<String, Arc<AgentTerminal>>>,
    /// The size of the last attached view, for the next terminal.
    size: Mutex<Option<(u16, u16)>>,
}
impl AgentTerminals {
    fn get(&self, task_id: &str) -> Option<Arc<AgentTerminal>> {
        lock(&self.open).get(task_id).cloned()
    }
    pub fn live(&self, task_id: &str) -> bool {
        lock(&self.open).contains_key(task_id)
    }
    pub fn any_busy(&self) -> bool {
        lock(&self.open)
            .values()
            .any(|terminal| terminal.busy.load(Ordering::SeqCst))
    }
    /// Takes the task's terminal out, if it is still this one.
    fn take(&self, task_id: &str, terminal: &Arc<AgentTerminal>) -> bool {
        let mut open = lock(&self.open);
        let current = open
            .get(task_id)
            .is_some_and(|found| Arc::ptr_eq(found, terminal));
        if current {
            open.remove(task_id);
        }
        current
    }
}

/// The session as a window gets it, with its terminal if one is open in this process.
pub fn view(app: &tauri::AppHandle, session: Session) -> Session {
    let mut view = session.into_view();
    view.terminal = app
        .state::<AgentTerminals>()
        .get(&view.task_id)
        .map(|terminal| terminal.id.clone());
    view
}
fn emit_view(app: &tauri::AppHandle, task_id: &str) {
    if let Ok(Some(session)) = app.state::<Sessions>().load(task_id) {
        let _ = app.emit("task-agent-changed", view(app, session));
    }
}

/// Claude Code's arguments for its own interface. `--` ends the options, so a prompt is never
/// read as one.
fn claude_args(
    conversation: &str,
    fresh: bool,
    options: &AgentOptions,
    prompt: Option<&str>,
) -> Vec<String> {
    let mut args: Vec<String> = [
        if fresh { "--session-id" } else { "--resume" },
        conversation,
        "--permission-mode",
        "auto",
        "--append-system-prompt",
        TERMINAL_AUTONOMY,
    ]
    .map(str::to_owned)
    .to_vec();
    if let Some(model) = &options.model {
        args.extend(["--model".into(), model.clone()]);
    }
    if let Some(effort) = &options.effort {
        args.extend(["--effort".into(), effort.clone()]);
    }
    if let Some(prompt) = prompt {
        args.extend(["--".into(), prompt.into()]);
    }
    args
}

/// Codex's arguments for its own interface: the sandbox, the reviewer and the switched off
/// features a background task has.
fn codex_args(
    conversation: Option<&str>,
    options: &AgentOptions,
    prompt: Option<&str>,
) -> Vec<String> {
    // A JSON string is also a TOML basic string, which `-c` reads its values as.
    let text = |value: &str| Value::from(value).to_string();
    let mut args: Vec<String> = conversation.map(|_| "resume".into()).into_iter().collect();
    args.extend(
        [
            "--sandbox",
            "workspace-write",
            "--ask-for-approval",
            "on-request",
        ]
        .map(str::to_owned),
    );
    args.extend(CODEX_TASK_CONFIG.map(str::to_owned));
    let mut config = vec![
        "approvals_reviewer=\"auto_review\"".to_owned(),
        format!("developer_instructions={}", text(TERMINAL_AUTONOMY)),
    ];
    if let Some(effort) = &options.effort {
        config.push(format!("model_reasoning_effort={}", text(effort)));
    }
    for value in config {
        args.extend(["-c".into(), value]);
    }
    if let Some(model) = &options.model {
        args.extend(["--model".into(), model.clone()]);
    }
    if conversation.is_some() || prompt.is_some() {
        args.push("--".into());
    }
    args.extend(conversation.map(str::to_owned));
    args.extend(prompt.map(str::to_owned));
    args
}

/// What a line of a conversation file says about the agent's turn.
#[derive(Debug, PartialEq)]
enum Turn {
    /// The agent took the user's prompt.
    Asked,
    Working,
    Said(String),
    Ended {
        ok: bool,
        answer: Option<String>,
    },
    Interrupted,
}

fn claude_turn(line: &Value) -> Option<Turn> {
    let flag = |name: &str| line.get(name).and_then(Value::as_bool).unwrap_or(false);
    // A subagent's messages are not the conversation's.
    if flag("isSidechain") {
        return None;
    }
    let content = line.pointer("/message/content");
    let text = match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    match line.get("type").and_then(Value::as_str)? {
        "assistant" if flag("isApiErrorMessage") => Some(Turn::Ended {
            ok: false,
            answer: None,
        }),
        "assistant" if !text.trim().is_empty() => Some(Turn::Said(text)),
        "assistant" => Some(Turn::Working),
        "user" if text.starts_with("[Request interrupted by user") => Some(Turn::Interrupted),
        "user" if !flag("isMeta") => Some(Turn::Asked),
        "system" if line.get("subtype").and_then(Value::as_str) == Some("turn_duration") => {
            Some(Turn::Ended {
                ok: true,
                answer: None,
            })
        }
        _ => None,
    }
}

fn codex_turn(line: &Value) -> Option<Turn> {
    if line.get("type").and_then(Value::as_str) != Some("event_msg") {
        return None;
    }
    let payload = line.get("payload")?;
    let text = |name: &str| payload.get(name).and_then(Value::as_str).map(str::to_owned);
    match payload.get("type").and_then(Value::as_str)? {
        "task_started" | "turn_started" => Some(Turn::Working),
        "agent_message" => text("message").map(Turn::Said),
        "task_complete" | "turn_complete" => Some(Turn::Ended {
            ok: payload.get("error").is_none_or(Value::is_null),
            answer: text("last_agent_message"),
        }),
        "turn_aborted" => Some(Turn::Interrupted),
        _ => None,
    }
}

/// The folder an agent keeps its data in: its own variable, else `name` in the home folder.
pub(crate) fn agent_home(variable: &str, name: &str) -> Option<PathBuf> {
    std::env::var_os(variable)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(name)))
}
fn entries(folder: &Path) -> Vec<PathBuf> {
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .collect()
}

/// Claude's file of a conversation, whichever project folder it is in.
fn claude_file(home: &Path, conversation: &str) -> Option<PathBuf> {
    entries(&home.join("projects"))
        .into_iter()
        .map(|project| project.join(format!("{conversation}.jsonl")))
        .find(|file| file.is_file())
}

/// Codex's conversation files, the newest days first (`sessions/<year>/<month>/<day>`).
fn codex_files(home: &Path, days: usize) -> Vec<PathBuf> {
    let mut folders = vec![home.join("sessions")];
    for _ in 0..3 {
        folders = folders.iter().flat_map(|folder| entries(folder)).collect();
    }
    folders.sort_by(|a, b| b.cmp(a));
    folders
        .iter()
        .take(days)
        .flat_map(|folder| entries(folder))
        .filter(|file| {
            file.extension()
                .is_some_and(|extension| extension == "jsonl")
        })
        .collect()
}
fn codex_file(home: &Path, conversation: &str) -> Option<PathBuf> {
    let end = format!("-{conversation}.jsonl");
    codex_files(home, usize::MAX)
        .into_iter()
        .find(|file| file.to_string_lossy().ends_with(&end))
}
/// The conversation id of a Codex file that was started in `folder`.
fn codex_started_in(file: &Path, folder: &str) -> Option<String> {
    use std::io::BufRead;
    let mut first = String::new();
    std::io::BufReader::new(fs::File::open(file).ok()?)
        .read_line(&mut first)
        .ok()?;
    let meta: Value = serde_json::from_str(&first).ok()?;
    let cwd = meta.pointer("/payload/cwd").and_then(Value::as_str)?;
    (folder_key(cwd) == folder_key(folder)).then_some(())?;
    meta.pointer("/payload/id")
        .and_then(Value::as_str)
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .map(str::to_owned)
}
fn folder_key(path: &str) -> String {
    let plain = path.strip_prefix(r"\\?\").unwrap_or(path);
    if cfg!(windows) {
        plain
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    } else {
        plain.trim_end_matches('/').to_owned()
    }
}

/// Reads what is added to a conversation file, whole lines only.
struct Tail {
    file: PathBuf,
    at: u64,
    rest: Vec<u8>,
}
impl Tail {
    fn new(file: PathBuf, from_end: bool) -> Self {
        let at = if from_end {
            fs::metadata(&file).map_or(0, |data| data.len())
        } else {
            0
        };
        Self {
            file,
            at,
            rest: Vec::new(),
        }
    }
    fn lines(&mut self) -> Vec<Value> {
        let read = (|| -> std::io::Result<Vec<u8>> {
            let mut file = fs::File::open(&self.file)?;
            file.seek(SeekFrom::Start(self.at))?;
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            Ok(bytes)
        })();
        let Ok(bytes) = read else {
            return Vec::new();
        };
        self.at += bytes.len() as u64;
        self.rest.extend(bytes);
        let Some(end) = self.rest.iter().rposition(|byte| *byte == b'\n') else {
            return Vec::new();
        };
        let whole: Vec<u8> = self.rest.drain(..=end).collect();
        whole
            .split(|byte| *byte == b'\n')
            .filter_map(|line| serde_json::from_slice(line).ok())
            .collect()
    }
}

/// Where the conversation's file is, or how to know it once the agent wrote it.
enum Place {
    Known(Tail),
    Claude {
        home: PathBuf,
        conversation: String,
    },
    Codex {
        home: PathBuf,
        folder: String,
        before: HashSet<PathBuf>,
    },
}

fn prompt_file(app: &tauri::AppHandle, task_id: &str) -> PathBuf {
    app.state::<Sessions>()
        .prompts()
        .join(format!("{task_id}.md"))
}

/// The prompt as an argument, or, when it is too long for a command line, a request to read
/// it from a file of Mozaik's.
fn prompt_argument(
    app: &tauri::AppHandle,
    task_id: &str,
    prompt: &str,
) -> Result<(String, bool), String> {
    if prompt.encode_utf16().count() <= PROMPT_ARGUMENT {
        return Ok((prompt.to_owned(), false));
    }
    let file = prompt_file(app, task_id);
    fs::create_dir_all(app.state::<Sessions>().prompts())
        .and_then(|_| fs::write(&file, prompt))
        .map_err(|error| format!("The prompt could not be written: {error}"))?;
    let shown = crate::ide::git::plain(&file);
    Ok((
        format!(
            "Your whole task is written in Markdown in the file {}. Read all of it first, then do it.",
            shown.display()
        ),
        true,
    ))
}

/// Opens the agent's interface in the task's folder: on its saved conversation, or, when it
/// has none yet, on a new one with the task's prompt. With `prompt` the conversation goes on
/// with it. The session is Running when the agent was given something to do.
pub fn open(app: &tauri::AppHandle, session: &Session, prompt: Option<&str>) -> Result<(), String> {
    let task_id = session.task_id.as_str();
    let terminals = app.state::<AgentTerminals>();
    if terminals.live(task_id) {
        return Err("The agent's terminal is open already".into());
    }
    let folder = session.workspace.folder();
    let choices = session.start.as_ref();
    let options = agent_options(
        session.provider,
        choices.and_then(|start| start.model.clone()),
        choices.and_then(|start| start.effort.clone()),
    )?;
    let saved = session.provider_session_id.clone();
    let first = || session.messages.first().map(|message| message.text.trim());
    let no_home = "The agent's data folder was not found";

    let terminal = Arc::new(AgentTerminal {
        id: uuid::Uuid::new_v4().to_string(),
        output: Mutex::default(),
        busy: AtomicBool::new(false),
        exited: AtomicBool::new(false),
        answer: Mutex::default(),
        commit: Mutex::default(),
        asked: Mutex::default(),
    });
    let mut place = None;
    let mut env = Vec::new();
    let mut unset = None;
    let mut served = false;
    let (name, args, asked) = match session.provider {
        Provider::Claude => {
            let home = match choices.and_then(|start| start.profile.as_deref()) {
                Some(profile) => {
                    let ClaudeHome { folder, variable } = claude_home(profile)?;
                    match variable {
                        Some(value) => env.push((
                            CLAUDE_CONFIG_DIR.into(),
                            value.to_string_lossy().into_owned(),
                        )),
                        None => unset = Some(CLAUDE_CONFIG_DIR),
                    }
                    folder
                }
                None => agent_home(CLAUDE_CONFIG_DIR, ".claude").ok_or(no_home)?,
            };
            let conversation = saved.ok_or("This session has no conversation to continue")?;
            // Claude writes a conversation's file with its first prompt, so one without a
            // file (the terminal closed before) starts with the task.
            let file = claude_file(&home, &conversation);
            let prompt = if file.is_some() { prompt } else { first() };
            let argument = prompt
                .map(|prompt| prompt_argument(app, task_id, prompt))
                .transpose()?;
            let mut args = claude_args(
                &conversation,
                file.is_none(),
                &options,
                argument.as_ref().map(|(text, _)| text.as_str()),
            );
            if argument.as_ref().is_some_and(|(_, in_file)| *in_file) {
                let prompts = crate::ide::git::plain(&app.state::<Sessions>().prompts());
                args.splice(
                    0..0,
                    [
                        "--add-dir".to_owned(),
                        prompts.to_string_lossy().into_owned(),
                    ],
                );
            }
            place = Some(match file {
                Some(file) => Place::Known(Tail::new(file, true)),
                None => Place::Claude { home, conversation },
            });
            ("claude", args, argument.is_some())
        }
        Provider::Codex => {
            let home = agent_home("CODEX_HOME", ".codex").ok_or(no_home)?;
            let prompt = if saved.is_some() { prompt } else { first() };
            let argument = prompt
                .map(|prompt| prompt_argument(app, task_id, prompt))
                .transpose()?
                .map(|(text, _)| text);
            let args = codex_args(saved.as_deref(), &options, argument.as_deref());
            place = match &saved {
                Some(conversation) => {
                    codex_file(&home, conversation).map(|file| Place::Known(Tail::new(file, true)))
                }
                None => Some(Place::Codex {
                    before: codex_files(&home, 2).into_iter().collect(),
                    home,
                    folder: folder.to_owned(),
                }),
            };
            env.extend(sandbox_path().map(|path| ("PATH".into(), path.to_string_lossy().into())));
            ("codex", args, argument.is_some())
        }
        Provider::Opencode => {
            let prompt = if saved.is_some() { prompt } else { first() };
            // Its events are read from here on; the terminal below only shows the session.
            let server = serve_opencode(app, session, &options, prompt)?;
            served = true;
            env.push(("OPENCODE_SERVER_PASSWORD".into(), server.password));
            let args = [
                "attach",
                server.url.as_str(),
                "--dir",
                folder,
                "--session",
                server.conversation.as_str(),
            ]
            .map(str::to_owned)
            .to_vec();
            ("opencode", args, prompt.is_some())
        }
    };
    let started = (|| {
        let program = agent_program(name);
        // A script shim would go through cmd.exe, which reads a prompt's characters itself.
        if cfg!(windows)
            && !program
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
        {
            return Err(format!("{name} was not found as a program on PATH"));
        }
        terminal.busy.store(asked, Ordering::SeqCst);
        lock(&terminals.open).insert(task_id.to_owned(), terminal.clone());
        let (cols, rows) = lock(&terminals.size).unwrap_or(FIRST_SIZE);
        let sink = {
            let (app, terminal, task_id) = (app.clone(), terminal.clone(), task_id.to_owned());
            move |event: TerminalEvent| receive(&app, &task_id, &terminal, event, served)
        };
        app.state::<TerminalSessions>().start(
            AGENT_WINDOW,
            &terminal.id,
            &Shell::program(&program, name, args, env).without(unset),
            &crate::ide::git::plain(Path::new(folder)),
            cols,
            rows,
            sink,
        )
    })();
    if let Err(error) = started {
        terminals.take(task_id, &terminal);
        let _ = end_process(app, task_id);
        return Err(error);
    }
    if !served {
        let (app, task_id, provider) = (app.clone(), task_id.to_owned(), session.provider);
        let terminal = terminal.clone();
        std::thread::spawn(move || watch(&app, &task_id, &terminal, provider, place, asked));
    }
    if asked {
        turn_started(app, task_id);
    }
    emit_view(app, task_id);
    Ok(())
}

/// The terminal's output, kept and shown. It is acknowledged here, so the agent never stops
/// because no view reads it.
fn receive(
    app: &tauri::AppHandle,
    task_id: &str,
    terminal: &Arc<AgentTerminal>,
    event: TerminalEvent,
    served: bool,
) {
    let exit = matches!(event, TerminalEvent::Exit { .. });
    {
        let mut output = lock(&terminal.output);
        if let TerminalEvent::Data { data } = &event {
            let _ = app.state::<TerminalSessions>().ack(
                AGENT_WINDOW,
                &terminal.id,
                data.encode_utf16().count(),
            );
            output.add(data);
        }
        if let Some(view) = &output.view {
            let _ = view.send(event);
        }
    }
    if exit {
        terminal.exited.store(true, Ordering::SeqCst);
        // Otherwise the watcher ends it, after the conversation's last lines.
        if served {
            closed(app, task_id, terminal);
        }
    }
}

/// Follows the conversation's file until the terminal is gone.
fn watch(
    app: &tauri::AppHandle,
    task_id: &str,
    terminal: &Arc<AgentTerminal>,
    provider: Provider,
    mut place: Option<Place>,
    asked: bool,
) {
    let opened = Instant::now();
    let mut taken = !asked;
    loop {
        let exited = terminal.exited.load(Ordering::SeqCst);
        if !app
            .state::<AgentTerminals>()
            .get(task_id)
            .is_some_and(|current| Arc::ptr_eq(&current, terminal))
        {
            return;
        }
        let found = match &place {
            Some(Place::Claude { home, conversation }) => claude_file(home, conversation),
            Some(Place::Codex {
                home,
                folder,
                before,
            }) => {
                let mut new: Vec<PathBuf> = codex_files(home, 2)
                    .into_iter()
                    .filter(|file| !before.contains(file))
                    .collect();
                // The first one is the conversation; its subagents' files come later.
                new.sort();
                new.into_iter().find_map(|file| {
                    let conversation = codex_started_in(&file, folder)?;
                    let _ = update(app, task_id, |session| {
                        session.provider_session_id = Some(conversation);
                        Ok(())
                    });
                    Some(file)
                })
            }
            _ => None,
        };
        if let Some(file) = found {
            place = Some(Place::Known(Tail::new(file, false)));
        }
        if let Some(Place::Known(tail)) = &mut place {
            for line in tail.lines() {
                let turn = match provider {
                    Provider::Claude => claude_turn(&line),
                    _ => codex_turn(&line),
                };
                if let Some(turn) = turn {
                    taken = true;
                    follow(app, task_id, terminal, turn);
                }
            }
        }
        if !taken && opened.elapsed() > SILENT_START {
            taken = true;
            let _ = update(app, task_id, |session| {
                if session.state == AgentState::Running {
                    session.transition(AgentState::NeedsInput)?;
                }
                Ok(())
            });
        }
        if exited {
            closed(app, task_id, terminal);
            return;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn follow(app: &tauri::AppHandle, task_id: &str, terminal: &AgentTerminal, turn: Turn) {
    match turn {
        // The state follows the agent's answer: some entries of the user ask for none.
        Turn::Asked => {
            if terminal.busy.load(Ordering::SeqCst) {
                turn_started(app, task_id);
            }
        }
        Turn::Working => turn_started(app, task_id),
        Turn::Said(text) => {
            if let Some(commit) = stated_commit(&text) {
                *lock(&terminal.commit) = Some(commit);
            }
            *lock(&terminal.answer) = text;
            turn_started(app, task_id);
        }
        Turn::Ended { ok, answer } => {
            if !terminal.busy.swap(false, Ordering::SeqCst) {
                return;
            }
            let kept = std::mem::take(&mut *lock(&terminal.answer));
            let mut answer = answer.unwrap_or(kept);
            if !answer.trim().is_empty() {
                let _ = update(app, task_id, |session| {
                    session.add_message(MessageRole::Agent, answer.clone())
                });
            }
            answer = with_commit(terminal, answer);
            complete_turn(app, task_id, ok, answer, true);
        }
        Turn::Interrupted => turn_interrupted(app, task_id),
    }
}

/// The turn's answer with the commit message an earlier message of the turn stated.
fn with_commit(terminal: &AgentTerminal, answer: String) -> String {
    match lock(&terminal.commit).take() {
        Some(commit) if stated_commit(&answer).is_none() => format!("{answer}\n\n{commit}"),
        _ => answer,
    }
}

/// Asks the agent in its terminal for the commit message its turn did not give; the next
/// turn's end has it (`asked_commit`). False when it could not be asked.
pub fn ask_commit(app: &tauri::AppHandle, task_id: &str, answer: &str) -> bool {
    let Some(terminal) = app.state::<AgentTerminals>().get(task_id) else {
        return false;
    };
    *lock(&terminal.asked) = Some(answer.to_owned());
    if instruct(app, task_id, COMMIT_REQUEST).is_err() {
        lock(&terminal.asked).take();
        return false;
    }
    turn_started(app, task_id);
    true
}
/// The answer of the turn that was asked for its commit message, once.
pub fn asked_commit(app: &tauri::AppHandle, task_id: &str) -> Option<String> {
    let terminal = app.state::<AgentTerminals>().get(task_id)?;
    lock(&terminal.asked).take()
}

/// The agent works: whatever the session waited in, it is Running and its card In Progress.
pub fn turn_started(app: &tauri::AppHandle, task_id: &str) {
    let Some(terminal) = app.state::<AgentTerminals>().get(task_id) else {
        return;
    };
    terminal.busy.store(true, Ordering::SeqCst);
    let _ = update(app, task_id, |session| {
        if !matches!(
            session.state,
            AgentState::Running | AgentState::NeedsApproval
        ) {
            session.publish_error = None;
            session.transition(AgentState::Running)?;
        }
        Ok(())
    });
}
/// The user stopped the turn in the terminal; the agent waits there for what comes next.
pub fn turn_interrupted(app: &tauri::AppHandle, task_id: &str) {
    turn_ended(app, task_id);
    let _ = update(app, task_id, |session| {
        session.end_turn_approvals()?;
        session.transition(AgentState::Cancelled)
    });
}
pub fn turn_ended(app: &tauri::AppHandle, task_id: &str) {
    if let Some(terminal) = app.state::<AgentTerminals>().get(task_id) {
        terminal.busy.store(false, Ordering::SeqCst);
    }
}

/// The agent's interface ended by itself: the user left it, or it failed.
fn closed(app: &tauri::AppHandle, task_id: &str, terminal: &Arc<AgentTerminal>) {
    if !app.state::<AgentTerminals>().take(task_id, terminal) {
        return;
    }
    app.state::<TerminalSessions>()
        .close(AGENT_WINDOW, &terminal.id);
    let _ = fs::remove_file(prompt_file(app, task_id));
    let _ = end_process(app, task_id);
    let _ = update(app, task_id, |session| {
        if matches!(
            session.state,
            AgentState::Running | AgentState::NeedsInput | AgentState::NeedsApproval
        ) {
            session.add_message(
                MessageRole::System,
                "The agent's terminal ended before its turn did.".into(),
            )?;
            session.transition(AgentState::Interrupted)?;
        }
        Ok(())
    });
    emit_view(app, task_id);
}

/// Ends the task's terminal and waits for it, so its folder can be removed after.
pub fn close(app: &tauri::AppHandle, task_id: &str) {
    let terminal = lock(&app.state::<AgentTerminals>().open).remove(task_id);
    if let Some(terminal) = terminal {
        let _ = app
            .state::<TerminalSessions>()
            .close(AGENT_WINDOW, &terminal.id)
            .join();
        let _ = fs::remove_file(prompt_file(app, task_id));
        emit_view(app, task_id);
    }
}
/// Ends every task terminal (the last window closes and the user agreed).
pub fn close_all(app: &tauri::AppHandle) {
    lock(&app.state::<AgentTerminals>().open).clear();
    app.state::<TerminalSessions>().close_window(AGENT_WINDOW);
}

/// Pastes an instruction into the agent's interface and sends it.
pub fn instruct(app: &tauri::AppHandle, task_id: &str, text: &str) -> Result<(), String> {
    let terminal = app
        .state::<AgentTerminals>()
        .get(task_id)
        .ok_or("The agent's terminal is not open")?;
    let sessions = app.state::<TerminalSessions>();
    sessions.write(AGENT_WINDOW, &terminal.id, &pasted(text))?;
    // Enter in the same read would count as part of the paste.
    std::thread::sleep(Duration::from_millis(300));
    sessions.write(AGENT_WINDOW, &terminal.id, "\r")
}
/// Bracketed paste, without control characters that could end it or press keys.
fn pasted(text: &str) -> String {
    let text: String = text
        .replace("\r\n", "\n")
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    format!("\x1b[200~{text}\x1b[201~")
}

/// Shows the terminal in a view: what it printed so far, then what follows. The view shown
/// last gets the output; keys and sizes come through the terminal commands.
#[tauri::command]
pub fn task_agent_attach(
    terminals: State<'_, AgentTerminals>,
    sessions: State<'_, TerminalSessions>,
    id: String,
    cols: u16,
    rows: u16,
    events: Channel<TerminalEvent>,
) -> Result<(), String> {
    let terminal = lock(&terminals.open)
        .values()
        .find(|terminal| terminal.id == id)
        .cloned()
        .ok_or("The agent's terminal is not open")?;
    sessions.resize(AGENT_WINDOW, &id, cols, rows)?;
    *lock(&terminals.size) = Some((cols, rows));
    let mut output = lock(&terminal.output);
    events
        .send(TerminalEvent::Data {
            data: output.text.clone(),
        })
        .map_err(|error| error.to_string())?;
    output.view = Some(events);
    Ok(())
}

fn workable(app: &tauri::AppHandle, task_id: &str) -> Result<Session, String> {
    let session = app
        .state::<Sessions>()
        .load(task_id)?
        .ok_or("That task has no agent session")?;
    if session.state == AgentState::Closed || session.closing {
        return Err("The task is Done; its agent session is closed".into());
    }
    Ok(session)
}

/// Opens the agent's interface again on the session's conversation (after a restart, or once
/// the user left it), with nothing sent.
#[tauri::command]
pub async fn task_agent_open_terminal(
    app: tauri::AppHandle,
    task_id: String,
) -> Result<(), String> {
    blocking(move || {
        let session = workable(&app, &task_id)?;
        if app.state::<AgentTerminals>().live(&task_id) {
            return Ok(());
        }
        // A turn that ran when Mozaik ended cannot run any more.
        if matches!(
            session.state,
            AgentState::Running | AgentState::NeedsInput | AgentState::NeedsApproval
        ) {
            update(&app, &task_id, |session| {
                session.transition(AgentState::Interrupted)
            })?;
        }
        open(&app, &session, None)
    })
    .await
}

/// Ends the turn by hand: what the agent did is committed (and published) and the task goes
/// to In Review, as at a turn's own end. For a stopped turn whose work is good as it is, with
/// or without its terminal; one that waits in its terminal is asked for a commit message.
#[tauri::command]
pub async fn task_agent_to_review(app: tauri::AppHandle, task_id: String) -> Result<(), String> {
    blocking(move || {
        let session = workable(&app, &task_id)?;
        if matches!(
            session.state,
            AgentState::Review | AgentState::PublishFailed
        ) {
            return Err("The agent's turn has ended already".into());
        }
        let waits = matches!(session.state, AgentState::Cancelled | AgentState::Failed);
        let mut answer = String::new();
        if let Some(terminal) = app.state::<AgentTerminals>().get(&task_id) {
            turn_started(&app, &task_id);
            terminal.busy.store(false, Ordering::SeqCst);
            answer = std::mem::take(&mut *lock(&terminal.answer));
            answer = with_commit(&terminal, answer);
        } else {
            update(&app, &task_id, |session| {
                session.transition(AgentState::Running)
            })?;
        }
        complete_turn(&app, &task_id, true, answer, waits);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_prompt_is_never_read_as_an_option() {
        let options = AgentOptions {
            model: Some("opus".into()),
            effort: Some("high".into()),
            profile: None,
        };
        let args = claude_args("id", true, &options, Some("--help"));
        assert_eq!(args[..2], ["--session-id", "id"]);
        assert_eq!(args[args.len() - 2..], ["--", "--help"]);
        let args = claude_args("id", false, &options, None);
        assert_eq!(args[..2], ["--resume", "id"]);
        assert!(!args.contains(&"--".to_owned()));

        let args = codex_args(Some("id"), &options, Some("-c x=1"));
        assert_eq!(args[0], "resume");
        assert_eq!(args[args.len() - 3..], ["--", "id", "-c x=1"]);
        assert!(args.contains(&"model_reasoning_effort=\"high\"".to_owned()));
        let args = codex_args(None, &options, Some("Task"));
        assert_eq!(args[0], "--sandbox");
        assert_eq!(args[args.len() - 2..], ["--", "Task"]);
    }

    #[test]
    fn claude_turns_are_read_from_its_conversation() {
        let said = json!({"type":"assistant","message":{"content":[
            {"type":"thinking","thinking":"…"},{"type":"text","text":"Done"}]}});
        assert_eq!(claude_turn(&said), Some(Turn::Said("Done".into())));
        let tool = json!({"type":"assistant","message":{"content":[{"type":"tool_use"}]}});
        assert_eq!(claude_turn(&tool), Some(Turn::Working));
        let subagent = json!({"type":"assistant","isSidechain":true,"message":{"content":"x"}});
        assert_eq!(claude_turn(&subagent), None);
        let stopped = json!({"type":"user","message":{"content":[
            {"type":"text","text":"[Request interrupted by user for tool use]"}]}});
        assert_eq!(claude_turn(&stopped), Some(Turn::Interrupted));
        let end = json!({"type":"system","subtype":"turn_duration","durationMs":5});
        assert_eq!(
            claude_turn(&end),
            Some(Turn::Ended {
                ok: true,
                answer: None
            })
        );
        assert_eq!(
            claude_turn(&json!({"type":"system","subtype":"away_summary"})),
            None
        );
    }

    #[test]
    fn codex_turns_are_read_from_its_conversation() {
        let event = |payload: Value| codex_turn(&json!({"type":"event_msg","payload":payload}));
        assert_eq!(event(json!({"type":"task_started"})), Some(Turn::Working));
        assert_eq!(
            event(json!({"type":"task_complete","error":null,"last_agent_message":"Done"})),
            Some(Turn::Ended {
                ok: true,
                answer: Some("Done".into())
            })
        );
        assert_eq!(
            event(json!({"type":"turn_aborted"})),
            Some(Turn::Interrupted)
        );
        assert_eq!(
            codex_turn(&json!({"type":"response_item","payload":{"type":"task_complete"}})),
            None
        );
    }

    #[test]
    fn conversation_files_are_found_and_read_by_whole_lines() {
        let home = tempfile::tempdir().unwrap();
        let id = "01a284ab-647c-7560-a4d1-d89ff0c3aaaa";
        let day = home.path().join("sessions/2026/12/17");
        fs::create_dir_all(&day).unwrap();
        let file = day.join(format!("rollout-2026-12-17T10-00-00-{id}.jsonl"));
        let folder = home.path().join("work").to_string_lossy().into_owned();
        let meta = json!({"type":"session_meta","payload":{"id":id,"cwd":folder}});
        fs::write(&file, format!("{meta}\n{{\"type\":\"ev")).unwrap();
        assert_eq!(codex_file(home.path(), id), Some(file.clone()));
        assert_eq!(codex_started_in(&file, &folder).as_deref(), Some(id));
        assert_eq!(codex_started_in(&file, "elsewhere"), None);

        let mut tail = Tail::new(file.clone(), false);
        assert_eq!(tail.lines().len(), 1);
        use std::io::Write;
        let mut more = fs::OpenOptions::new().append(true).open(&file).unwrap();
        more.write_all(b"ent_msg\"}\n").unwrap();
        assert_eq!(tail.lines(), vec![json!({"type":"event_msg"})]);
        assert!(tail.lines().is_empty());

        let project = home.path().join("projects/some-project");
        fs::create_dir_all(&project).unwrap();
        assert_eq!(claude_file(home.path(), id), None);
        fs::write(project.join(format!("{id}.jsonl")), "").unwrap();
        assert!(claude_file(home.path(), id).is_some());
    }

    #[test]
    fn a_pasted_instruction_cannot_leave_the_paste() {
        assert_eq!(
            pasted("a\r\nb\x1b[201~\x03c"),
            "\x1b[200~a\nb[201~c\x1b[201~"
        );
    }

    #[test]
    fn kept_output_is_bounded_and_cut_between_characters() {
        let mut output = Output::default();
        for _ in 0..3 {
            output.add(&"ğ".repeat(KEPT_OUTPUT / 2));
        }
        assert!(output.text.len() <= KEPT_OUTPUT * 5 / 4);
        assert!(output.text.chars().all(|c| c == 'ğ'));
    }
}
