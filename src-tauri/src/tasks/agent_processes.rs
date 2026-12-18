//! The task agents' lifecycle: starts, instructions, a turn's end, Stop and Done. The agent
//! itself runs in a terminal (`task_agent_terminals.rs`, decision 048); the structured
//! protocols here serve OpenCode's events and the background turn that writes the JIRA report.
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

/// The model and effort level the user picked for a session; `None` keeps the provider's own.
#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct AgentOptions {
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    /// Claude's profile; the other agents have none.
    pub(crate) profile: Option<String>,
}

/// Claude Code keeps an account, its settings and conversations in one folder: `.claude` in
/// the home folder, or the one `CLAUDE_CONFIG_DIR` names. Users with several accounts keep
/// them beside it (`.claude2`), so those are the profiles offered.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeProfile {
    name: String,
    /// The one Claude uses when none is picked.
    is_default: bool,
}

fn claude_profiles(home: &Path, default: Option<&Path>) -> Vec<ClaudeProfile> {
    let mut found: Vec<ClaudeProfile> = std::fs::read_dir(home)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let folder = entry.path();
            // Folders Claude has used, not any folder with such a name.
            let used = [".credentials.json", ".claude.json", "projects"]
                .iter()
                .any(|file| folder.join(file).exists());
            (name.starts_with(".claude") && used).then(|| ClaudeProfile {
                is_default: default == Some(folder.as_path()),
                name,
            })
        })
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

/// The Claude profiles the Start work form offers.
#[tauri::command]
pub async fn task_agent_claude_profiles() -> Result<Vec<ClaudeProfile>, String> {
    blocking(|| {
        let home = std::env::home_dir().ok_or("The home folder was not found")?;
        let default = terminals::agent_home(CLAUDE_CONFIG_DIR, ".claude");
        Ok(claude_profiles(&home, default.as_deref()))
    })
    .await
}

pub(crate) const CLAUDE_CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";
/// A profile's folder and the `CLAUDE_CONFIG_DIR` to start Claude with: `None` takes the
/// variable away, which is not the same as naming `.claude` (Claude then looks for its
/// account file inside that folder instead of beside it).
#[derive(Debug, PartialEq)]
pub(crate) struct ClaudeHome {
    pub(crate) folder: PathBuf,
    pub(crate) variable: Option<PathBuf>,
}

/// The picked profile's folder, only when it is one of those offered.
pub(crate) fn claude_home(profile: &str) -> Result<ClaudeHome, String> {
    let home = std::env::home_dir().ok_or("The home folder was not found")?;
    claude_home_in(&home, profile)
}
fn claude_home_in(home: &Path, profile: &str) -> Result<ClaudeHome, String> {
    if !claude_profiles(home, None)
        .iter()
        .any(|found| found.name == profile)
    {
        return Err(format!("The Claude profile {profile} was not found"));
    }
    let folder = home.join(profile);
    Ok(ClaudeHome {
        variable: (profile != ".claude").then(|| folder.clone()),
        folder,
    })
}
/// A request's profile, checked before anything is prepared for it.
fn picked_profile(provider: Provider, profile: Option<String>) -> Result<Option<String>, String> {
    let profile = profile.filter(|name| provider == Provider::Claude && !name.is_empty());
    if let Some(name) = &profile {
        claude_home(name)?;
    }
    Ok(profile)
}

/// Checks the picked names before they reach a command line or a protocol request: a model is
/// a provider's name such as `gpt-5.5`, `opus` or `anthropic/claude-sonnet`, an effort a word.
pub(crate) fn agent_options(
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
    Ok(AgentOptions {
        model,
        effort,
        profile: None,
    })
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
    let mut child = Command::new(agent_program("codex"))
        .no_window()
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
    let mut child = Command::new(agent_program("opencode"))
        .no_window()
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
    /// The agent writes the JIRA report; its session closes when that turn ends.
    reporting: bool,
    warning: Option<String>,
}

struct Running {
    provider: Provider,
    stdin: Option<Mutex<ChildStdin>>,
    /// The end of the process's error output, shown when it ends before its turn did.
    errors: Arc<Mutex<String>>,
    child: Mutex<Child>,
    thread_id: String,
    opencode: Option<OpenCodeApi>,
    /// It serves the agent's interface in a terminal.
    shown: bool,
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
        Provider::Opencode => start_opencode(directory, Some(prompt), options, resume).map(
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
    /// A background turn runs. OpenCode's servers count with their terminals instead.
    pub fn reporting(&self) -> bool {
        self.running
            .lock()
            .is_ok_and(|items| items.values().any(|running| !running.shown))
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

/// The answer a question gets when an agent asks one anyway: there is none.
const NO_ANSWER: &str = "No answer: the user is not available. Make the most reasonable \
    choice, continue, and list it among your assumptions at the end.";

/// A task's Codex works in its folder only: no computer use or browsers (it moved to driving
/// the desktop when its commands failed). Each pair is one `-c` override.
pub(crate) const CODEX_TASK_CONFIG: [&str; 8] = [
    "-c",
    "features.computer_use=false",
    "-c",
    "features.browser_use=false",
    "-c",
    "features.browser_use_external=false",
    "-c",
    "features.in_app_browser=false",
];

/// The program started for an agent CLI. On Windows Rust finds only `<name>.exe` on PATH,
/// while npm installs a `<name>.cmd` shim: the executable that shim runs is started instead
/// (through cmd.exe, Stop would end cmd.exe and leave the agent running).
pub(crate) fn agent_program(name: &str) -> std::path::PathBuf {
    if cfg!(windows)
        && let Some(path) = std::env::var_os("PATH")
        && let Some(found) = windows_program(std::env::split_paths(&path), name)
    {
        return found;
    }
    name.into()
}

fn windows_program(
    dirs: impl Iterator<Item = std::path::PathBuf>,
    name: &str,
) -> Option<std::path::PathBuf> {
    dirs.into_iter().find_map(|dir| {
        let exe = dir.join(format!("{name}.exe"));
        if exe.is_file() {
            return Some(exe);
        }
        let shim = std::fs::read_to_string(dir.join(format!("{name}.cmd"))).ok()?;
        shim_target(&dir, &shim)
    })
}

/// The executable an npm `.cmd` shim runs: `"%dp0%\node_modules\…\<name>.exe" %*`. Shims that
/// run a script through Node are left alone.
fn shim_target(dir: &std::path::Path, shim: &str) -> Option<std::path::PathBuf> {
    shim.lines().find_map(|line| {
        let (relative, _) = line.trim().strip_prefix("\"%dp0%\\")?.split_once('"')?;
        let parts: Vec<&str> = relative.split('\\').collect();
        if !relative.to_ascii_lowercase().ends_with(".exe")
            || parts.iter().any(|part| part.is_empty() || *part == "..")
        {
            return None;
        }
        let path = parts
            .iter()
            .fold(dir.to_path_buf(), |path, part| path.join(part));
        path.is_file().then_some(path)
    })
}

/// PATH for Codex's Windows sandbox, without the Store's app execution aliases
/// (`%LOCALAPPDATA%\Microsoft\WindowsApps`): its restricted token cannot start them, so
/// Codex, which prefers the Store's `pwsh` alias found there, failed every command with
/// "CreateProcessAsUserW failed: 5". Without them it uses Windows PowerShell.
pub(crate) fn sandbox_path() -> Option<std::ffi::OsString> {
    if !cfg!(windows) {
        return None;
    }
    let path = std::env::var_os("PATH")?;
    std::env::join_paths(without_app_aliases(std::env::split_paths(&path))).ok()
}

fn without_app_aliases(paths: impl Iterator<Item = std::path::PathBuf>) -> Vec<std::path::PathBuf> {
    paths
        // Split on both separators, not `components()`, so the rule (and its test) reads a
        // Windows path the same way on every host.
        .filter(|path| {
            !path
                .to_string_lossy()
                .split(['\\', '/'])
                .any(|part| part.eq_ignore_ascii_case("WindowsApps"))
        })
        .collect()
}

fn start_codex(
    directory: &str,
    prompt: &str,
    options: &AgentOptions,
    resume: Option<&str>,
) -> Result<(Child, ChildStdin, BufReader<ChildStdout>, String), String> {
    let mut command = Command::new(agent_program("codex"));
    command.no_window();
    command
        .args(["app-server", "--stdio"])
        .args(CODEX_TASK_CONFIG);
    if let Some(path) = sandbox_path() {
        command.env("PATH", path);
    }
    let mut child = command
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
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
        "developerInstructions":AUTONOMY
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
        // comes to Mozaik as control requests on stdio (the task's details).
        "--permission-mode",
        "auto",
        "--permission-prompt-tool",
        "stdio",
        if resume { "--resume" } else { "--session-id" },
        session_id,
    ]
    .map(str::to_owned)
    .to_vec();
    // No AskUserQuestion: Claude decides on its own (AUTONOMY) and never waits for an answer.
    args.extend([
        "--disallowedTools".into(),
        "AskUserQuestion".into(),
        "--append-system-prompt".into(),
        AUTONOMY.into(),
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
    let mut command = Command::new(agent_program("claude"));
    if let Some(profile) = &options.profile {
        match claude_home(profile)?.variable {
            Some(folder) => command.env(CLAUDE_CONFIG_DIR, folder),
            None => command.env_remove(CLAUDE_CONFIG_DIR),
        };
    }
    let mut child = command
        .no_window()
        .args(claude_args(&session_id, resume.is_some(), options))
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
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
    prompt: Option<&str>,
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
    let mut command = Command::new(agent_program("opencode"));
    command.no_window();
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
    if let Some(prompt) = prompt {
        api.post(
            &format!("/api/session/{session_id}/prompt"),
            json!({"text":prompt}),
        )?;
    }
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

pub(crate) fn update(
    app: &tauri::AppHandle,
    task_id: &str,
    change: impl FnOnce(&mut Session) -> Result<(), String>,
) -> Result<Session, String> {
    // Windows get the session's view, and only when it changed: Codex reports every item's
    // start and end, often with the same activity.
    let mut before = None;
    let (session, changed) = app.state::<Sessions>().update(task_id, |session| {
        before = Some(session.state);
        change(session)
    })?;
    let view = terminals::view(app, session);
    if changed {
        let _ = app.emit("task-agent-changed", &view);
        if before != Some(view.state) {
            move_card(app, task_id, view.state);
        }
    }
    Ok(view)
}

/// Agent work moves its card (decision 040): running to In Progress, a turn's end (Review)
/// to In Review. A card that cannot move, or a failed save, leaves the agent work as it is.
fn move_card(app: &tauri::AppHandle, task_id: &str, state: AgentState) {
    let to = match state {
        AgentState::Running => crate::tasks::Status::InProgress,
        AgentState::Review => crate::tasks::Status::InReview,
        _ => return,
    };
    let moved = app
        .state::<Tasks>()
        .update(|document| Ok(document.agent_moved(task_id, to)));
    if let Ok((document, true)) = moved {
        let _ = app.emit("tasks-changed", document);
        if to == crate::tasks::Status::InProgress {
            let app = app.clone();
            let task_id = task_id.to_owned();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = crate::tasks::jira::move_to_in_progress(&app, &task_id).await {
                    let _ = update(&app, &task_id, |session| {
                        session.add_message(
                            MessageRole::System,
                            format!("JIRA was not moved to In Progress: {error}"),
                        )?;
                        Ok(())
                    });
                }
            });
        }
    }
}

/// Removes a task's process from the list if it is still this one (a follow-up may have
/// started another since); false when it no longer was: a turn's end, Stop or Done ended it,
/// or a follow-up replaced it.
fn forget_process(app: &tauri::AppHandle, task_id: &str, running: &Arc<Running>) -> bool {
    if let Ok(mut processes) = app.state::<AgentProcesses>().running.lock()
        && processes
            .get(task_id)
            .is_some_and(|current| Arc::ptr_eq(current, running))
    {
        processes.remove(task_id);
        return true;
    }
    false
}

/// The task's process ended its output before its turn ended: the session is interrupted,
/// with the exit status and the end of its error output as the reason.
fn interrupted(app: &tauri::AppHandle, task_id: &str, running: &Running) {
    let status = running.child.lock().ok().and_then(|mut child| {
        // The output can end before the process does (it closed it); wait a moment only.
        for _ in 0..20 {
            match child.try_wait() {
                Ok(Some(status)) => return Some(status.to_string()),
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
                Err(_) => return None,
            }
        }
        None
    });
    // The error output is read by its own thread, which ends with the process.
    std::thread::sleep(std::time::Duration::from_millis(200));
    let errors = running
        .errors
        .lock()
        .map(|text| text.trim().to_owned())
        .unwrap_or_default();
    let mut note = match status {
        Some(status) => format!("The agent's process ended before its turn did ({status})."),
        None => "The agent's output ended before its turn did.".to_owned(),
    };
    if !errors.is_empty() {
        note.push_str("\n\n");
        note.push_str(&errors);
    }
    if app
        .state::<Sessions>()
        .load(task_id)
        .ok()
        .flatten()
        .is_some_and(|session| session.closing)
    {
        note.push_str("\n\nNo comment was added in JIRA.");
        close_reported(app, task_id, note);
        return;
    }
    let _ = update(app, task_id, |session| {
        if !matches!(
            session.state,
            AgentState::Starting
                | AgentState::Running
                | AgentState::NeedsInput
                | AgentState::NeedsApproval
        ) {
            return Ok(());
        }
        session.add_message(MessageRole::System, note)?;
        session.transition(AgentState::Interrupted)
    });
}

/// The next line of a provider's output, read as bytes so one that is not UTF-8 is kept
/// (with replacement characters) instead of ending the reading. False at the end.
fn next_line(reader: &mut impl BufRead, line: &mut String) -> bool {
    let mut bytes = Vec::new();
    match reader.read_until(b'\n', &mut bytes) {
        Ok(0) | Err(_) => false,
        Ok(_) => {
            line.push_str(&String::from_utf8_lossy(&bytes));
            true
        }
    }
}

/// Collects the end of a process's error output (the last few thousand characters) on its
/// own thread, which also keeps the pipe from filling.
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
                if let Ok(mut text) = kept.lock() {
                    text.push_str(&String::from_utf8_lossy(&buffer[..size]));
                    let extra = text.chars().count().saturating_sub(KEEP);
                    if extra > 0 {
                        let cut = text.char_indices().nth(extra).map_or(0, |(i, _)| i);
                        text.drain(..cut);
                    }
                }
            }
        });
    }
    tail
}

/// The turn ended: what it changed is committed (and published) and the task waits in Review.
/// An agent in a terminal stays there for the user's next words; a background one ends first.
///
/// A turn that changed files but gave no commit message is asked for one first (with `ask`,
/// once), and ends when that answer does.
pub(crate) fn complete_turn(
    app: &tauri::AppHandle,
    task_id: &str,
    ok: bool,
    summary: String,
    ask: bool,
) {
    if app.state::<AgentTerminals>().live(task_id) {
        terminals::turn_ended(app, task_id);
    } else {
        let _ = end_process(app, task_id);
    }
    if app
        .state::<Sessions>()
        .load(task_id)
        .ok()
        .flatten()
        .is_some_and(|session| session.closing)
    {
        finish_report(app, task_id, ok, &summary);
        return;
    }
    let asked = terminals::asked_commit(app, task_id);
    // A failed answer to the request for a commit message does not fail the work before it.
    if !ok && asked.is_none() {
        let _ = update(app, task_id, |session| {
            session.end_turn_approvals()?;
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
    let jira = task.as_ref().and_then(|task| task.jira.as_ref());
    let summary = match asked {
        Some(first) => match crate::tasks::agents::requested_commit(&summary) {
            Some(commit) => format!("{first}\n\n{commit}"),
            None => first,
        },
        None => {
            if ask
                && crate::tasks::agents::stated_commit(&summary).is_none()
                && crate::tasks::agents::has_changes(current.workspace.folder())
                && terminals::ask_commit(app, task_id, &summary)
            {
                return;
            }
            summary
        }
    };
    // The agent writes the commit message (`AUTONOMY`); Mozaik runs the commit, as the
    // agent's sandbox keeps `.git` read-only. A JIRA task's key goes in as a footer.
    let (message, from_agent) =
        crate::tasks::agents::commit_message(&summary, &title, jira.map(|jira| jira.key.as_str()));
    let fallback_note = (!from_agent).then(|| {
        format!(
            "The agent gave no Conventional Commits message; changes are committed as \"{}\".",
            message.lines().next().unwrap_or_default()
        )
    });
    let summary = crate::tasks::agents::without_commit_block(&summary);
    if let Workspace::Remote(mut workspace) = current.workspace.clone() {
        let description = if let Some(jira) = jira {
            format!("JIRA: [{}]({})\n\n{}", jira.key, jira.url, summary)
        } else {
            summary.clone()
        };
        let pushed_before = workspace.pushed_sha.clone();
        let published = tauri::async_runtime::block_on(crate::tasks::gitlab::publish(
            &app.state::<GitLab>(),
            &mut workspace,
            &title,
            &message,
            &description,
        ));
        let _ = update(app, task_id, |session| {
            session.end_turn_approvals()?;
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary.clone());
            }
            // A new commit was pushed in this turn.
            if let Some(note) = &fallback_note
                && published.is_ok()
                && workspace.pushed_sha != pushed_before
            {
                session.add_message(MessageRole::System, note.clone())?;
            }
            session.workspace = Workspace::Remote(workspace);
            match published {
                Ok(published) => {
                    if !published.committed {
                        session.add_message(
                            MessageRole::System,
                            "The agent completed without repository changes.".into(),
                        )?;
                    }
                    if let Some(note) = published.note {
                        session.add_message(MessageRole::System, note)?;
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
            .commit_local_turn(&workspace, &message)
        {
            Ok(Some(sha)) => match &fallback_note {
                Some(fallback) => format!("Committed {sha} to {}. {fallback}", workspace.branch),
                None => format!("Committed {sha} to {}.", workspace.branch),
            },
            Ok(None) => "The agent completed without uncommitted changes.".into(),
            Err(error) => format!("Commit failed: {error}. The changes are kept in the worktree."),
        };
        let _ = update(app, task_id, |session| {
            session.end_turn_approvals()?;
            if !summary.trim().is_empty() {
                session.result_summary = Some(summary);
            }
            session.add_message(MessageRole::System, note)?;
            session.transition(AgentState::Review)
        });
    }
}

/// The end of the turn Done started (decision 047): the agent's answer is the report that
/// goes to the JIRA issue, then the session closes. A failed turn sends nothing.
fn finish_report(app: &tauri::AppHandle, task_id: &str, ok: bool, answer: &str) {
    let key = app
        .state::<Tasks>()
        .snapshot()
        .ok()
        .and_then(|document| document.tasks.into_iter().find(|task| task.id == task_id))
        .and_then(|task| task.jira)
        .map(|jira| jira.key);
    let report = crate::tasks::agents::without_commit_block(answer);
    let note = match (ok, &key) {
        (false, _) => "The agent's report turn failed; no comment was added in JIRA.".to_owned(),
        (true, None) => "The task is no longer a JIRA task; the report was not sent.".to_owned(),
        (true, Some(key)) => {
            match tauri::async_runtime::block_on(crate::tasks::jira::send_report(app, key, &report))
            {
                Ok(()) => format!("Added a comment to {key} in JIRA."),
                Err(error) => format!("No comment was added in JIRA: {error}"),
            }
        }
    };
    close_reported(app, task_id, note);
}

/// After the report turn, with or without its comment: the issue goes to the status Settings
/// name for Done and the session closes.
fn close_reported(app: &tauri::AppHandle, task_id: &str, mut note: String) {
    let jira = app.state::<Tasks>().snapshot().is_ok_and(|document| {
        document
            .tasks
            .iter()
            .any(|task| task.id == task_id && task.jira.is_some())
    });
    if jira
        && let Err(error) =
            tauri::async_runtime::block_on(crate::tasks::jira::move_to_done(app, task_id))
    {
        note.push_str(&format!(" JIRA was not moved to Done: {error}"));
    }
    let _ = update(app, task_id, |session| session.end_turn_approvals());
    let _ = close_session(app, task_id, Some(note));
}

/// How long the report turn may take. Nobody watches a Done task, so an agent that hangs or
/// waits for an answer must not keep its session open.
const REPORT_LIMIT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Ends the report turn that just started once it passes `REPORT_LIMIT`.
fn limit_report(app: &tauri::AppHandle, task_id: &str) {
    let running = app
        .state::<AgentProcesses>()
        .running
        .lock()
        .ok()
        .and_then(|items| items.get(task_id).cloned());
    // Gone already: the turn ended.
    let Some(running) = running else { return };
    let running = Arc::downgrade(&running);
    let (app, task_id) = (app.clone(), task_id.to_owned());
    std::thread::spawn(move || {
        std::thread::sleep(REPORT_LIMIT);
        let Some(running) = running.upgrade() else {
            return;
        };
        // Whoever takes the process off the list ends the turn.
        if !forget_process(&app, &task_id, &running) {
            return;
        }
        if let Ok(mut child) = running.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        close_reported(
            &app,
            &task_id,
            format!(
                "The agent did not write the comment in {} minutes; none was added in JIRA.",
                REPORT_LIMIT.as_secs() / 60
            ),
        );
    });
}

/// Ends a Done task's session: its folder goes when it is clean (and, for a clone, pushed),
/// otherwise, or when that cannot be told, it stays with Cleanup Required; then the session is
/// Closed and nothing continues it. Returns whether the folder was removed, and why not.
fn close_session(
    app: &tauri::AppHandle,
    task_id: &str,
    note: Option<String>,
) -> Result<(bool, Option<String>), String> {
    let session = app
        .state::<Sessions>()
        .load(task_id)?
        .ok_or("That task has no agent session")?;
    let (removed, warning) = match &session.workspace {
        Workspace::Local(workspace) => {
            match app.state::<Sessions>().cleanup_local_workspace(workspace) {
                Ok(true) => (true, None),
                Ok(false) => (
                    false,
                    Some("The local worktree could not be verified as clean and was preserved for manual cleanup.".to_owned()),
                ),
                Err(error) => (false, Some(format!("The worktree was kept: {error}"))),
            }
        }
        Workspace::Remote(workspace) => {
            match app.state::<GitLab>().remove_clean_clone(task_id, workspace) {
                Ok(cleanup) => (cleanup.removed, cleanup.warning),
                Err(error) => (false, Some(format!("The clone was kept: {error}"))),
            }
        }
    };
    update(app, task_id, |session| {
        if let Some(note) = note {
            session.add_message(MessageRole::System, note)?;
        }
        session.closing = false;
        session.cleanup_required = !removed;
        session.transition(AgentState::Closed)
    })?;
    Ok((removed, warning))
}

/// The task's branch is pulled (`--ff-only`) before an instruction and on Done, so work pushed
/// from elsewhere is there: a clone's from GitLab, a local worktree's from its upstream if it
/// has one. Returns where it came from and what came.
fn pull_task_branch(
    workspace: &Workspace,
) -> Result<Option<(String, crate::tasks::agents::Pulled)>, String> {
    use crate::tasks::agents::{pull_ff_only, upstream};
    match workspace {
        Workspace::Remote(workspace) => pull_ff_only(
            std::path::Path::new(&workspace.cache_path),
            "origin",
            &workspace.source_branch,
            Some(crate::tasks::gitlab::GIT_PROTOCOLS),
        )
        .map(|pulled| pulled.map(|pulled| (format!("origin/{}", workspace.source_branch), pulled))),
        Workspace::Local(workspace) => {
            let folder = std::path::Path::new(&workspace.worktree);
            let Some((remote, branch)) = upstream(folder, &workspace.branch) else {
                return Ok(None);
            };
            pull_ff_only(folder, &remote, &branch, None)
                .map(|pulled| pulled.map(|pulled| (format!("{remote}/{branch}"), pulled)))
        }
    }
}

/// What Done asks of a JIRA task's agent: read the work, write the report, change nothing.
fn report_prompt(key: &str, workspace: &Workspace) -> String {
    let (branch, base, request) = match workspace {
        Workspace::Local(workspace) => (
            workspace.branch.clone(),
            workspace
                .base_sha
                .clone()
                .unwrap_or_else(|| workspace.base_ref.clone()),
            String::new(),
        ),
        Workspace::Remote(workspace) => (
            workspace.source_branch.clone(),
            workspace
                .base_sha
                .clone()
                .unwrap_or_else(|| format!("origin/{}", workspace.target_branch)),
            match &workspace.merge_request_url {
                Some(url) => format!(
                    ", and its merge request {url} ({}, into {})",
                    workspace
                        .merge_request_state
                        .as_deref()
                        .unwrap_or("state unknown"),
                    workspace.target_branch
                ),
                None => String::new(),
            },
        ),
    };
    format!(
        "The user marked this task Done. Do not change any files in this turn.\n\nReview the work done for JIRA issue {key}: the commits on branch {branch} since {base} (`git log {base}..HEAD`, `git diff {base} HEAD`){request}, including commits made outside this session. Then write a comment for {key} for the people following the issue, all of it in the language the issue's title and description are written in. It has two parts and no other headings or sections. First a short summary of what was done and why, in plain sentences with no heading. Then one `h3.` heading that says \"Changes\" in the comment's language (`h3. Değişiklikler` in Turkish) and a * bullet list of the changes made. Do not add sections for open items or verification. Write it in JIRA wiki markup ({{{{monospace}}}} for code), without a commit block, and answer with that text only."
    )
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
        while next_line(&mut reader, &mut line) {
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
                        complete_turn(&app, &task_id, ok, std::mem::take(&mut last), true);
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
                        // Codex asked anyway: it gets no answer and decides itself, noted here.
                        let params = value.pointer("/params").unwrap_or(&Value::Null);
                        if let Ok(stdin) = stdio(&running) {
                            let _ = send(
                                stdin,
                                &json!({"jsonrpc":"2.0","id":value.get("id"),"result":codex_no_answers(params)}),
                            );
                        }
                        note_unanswered(&app, &task_id, params);
                    }
                    _ => {}
                }
            }
            line.clear();
        }
        if forget_process(&app, &task_id, &running) {
            interrupted(&app, &task_id, &running);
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
        while next_line(&mut reader, &mut line) {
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
                        complete_turn(&app, &task_id, ok, summary, true);
                    }
                    Some("control_request")
                        if value.pointer("/request/tool_name").and_then(Value::as_str)
                            == Some("AskUserQuestion") =>
                    {
                        // Claude asked anyway (the tool is disallowed): denied with no answer.
                        if let Ok(stdin) = stdio(&running) {
                            let _ = send(
                                stdin,
                                &json!({"type":"control_response","response":{
                                    "subtype":"success","request_id":value.get("request_id"),
                                    "response":{"behavior":"deny","message":NO_ANSWER}
                                }}),
                            );
                        }
                        note_unanswered(
                            &app,
                            &task_id,
                            value.pointer("/request/input").unwrap_or(&Value::Null),
                        );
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
        if forget_process(&app, &task_id, &running) {
            interrupted(&app, &task_id, &running);
        }
        drop(running);
    });
}

/// Codex's request_user_input answered with no answer, for each question id.
fn codex_no_answers(params: &Value) -> Value {
    let answers: serde_json::Map<String, Value> = params
        .get("questions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|question| question.get("id").and_then(Value::as_str))
        .map(|id| (id.to_owned(), json!({"answers":[NO_ANSWER]})))
        .collect();
    json!({"answers":answers})
}

/// A question an agent asked although told not to, kept as a note in its conversation.
fn note_unanswered(app: &tauri::AppHandle, task_id: &str, input: &Value) {
    let asked: Vec<&str> = input
        .get("questions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|question| question.get("question").and_then(Value::as_str))
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .collect();
    if !asked.is_empty() {
        let note = format!(
            "The agent asked \"{}\" and was told to decide itself.",
            asked.join("\" / \"")
        );
        let _ = update(app, task_id, |session| {
            session.add_message(MessageRole::System, note)
        });
    }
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
        while next_line(&mut reader, &mut line) {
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
                            // A prompt typed in the terminal starts a turn of its own.
                            if answer.is_empty() {
                                terminals::turn_started(&app, &task_id);
                            }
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
                        complete_turn(&app, &task_id, true, result, true);
                    }
                    Some("session.execution.interrupted")
                        if app.state::<AgentTerminals>().live(&task_id) =>
                    {
                        answer.clear();
                        terminals::turn_interrupted(&app, &task_id);
                    }
                    Some("session.execution.failed" | "session.execution.interrupted") => {
                        complete_turn(&app, &task_id, false, std::mem::take(&mut answer), true);
                    }
                    _ => {}
                }
            }
            line.clear();
        }
        if forget_process(&app, &task_id, &running) {
            interrupted(&app, &task_id, &running);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_that_is_not_utf8_does_not_end_the_reading() {
        let mut reader = BufReader::new(&b"{\"a\":1}\n\xff\xfe bad\n{\"type\":\"result\"}\n"[..]);
        let mut lines = Vec::new();
        let mut line = String::new();
        while next_line(&mut reader, &mut line) {
            lines.push(std::mem::take(&mut line));
        }
        assert_eq!(lines.len(), 3);
        assert!(lines[1].contains("bad"));
        assert_eq!(lines[2].trim(), "{\"type\":\"result\"}");
    }

    #[test]
    fn the_end_of_a_process_error_output_is_kept() {
        let mut child = Command::new("git")
            .no_window()
            .arg("--no-such-option")
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let tail = error_tail(&mut child);
        child.wait().unwrap();
        for _ in 0..50 {
            if !tail.lock().unwrap().is_empty() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(tail.lock().unwrap().contains("no-such-option"));
    }

    #[test]
    fn a_question_asked_anyway_gets_no_answer_for_each_id() {
        let params = json!({"questions":[
            {"id":"module","question":"Which module?","options":[{"label":"A","description":""}]},
            {"id":"name","question":"Which name?","options":null}
        ]});
        assert_eq!(
            codex_no_answers(&params),
            json!({"answers":{
                "module":{"answers":[NO_ANSWER]},
                "name":{"answers":[NO_ANSWER]}
            }})
        );
        assert_eq!(codex_no_answers(&json!({})), json!({"answers":{}}));
    }

    #[test]
    fn codex_paths_leave_out_the_store_aliases_only() {
        let kept = without_app_aliases(
            [
                r"C:\Windows\System32",
                r"C:\Users\me\AppData\Local\Microsoft\WindowsApps",
                r"C:\Users\me\AppData\Local\Microsoft\windowsapps\Microsoft.PowerShell_x",
                r"C:\Program Files\Git\cmd",
            ]
            .map(std::path::PathBuf::from)
            .into_iter(),
        );
        assert_eq!(
            kept,
            [r"C:\Windows\System32", r"C:\Program Files\Git\cmd"].map(std::path::PathBuf::from)
        );
        assert!(CODEX_TASK_CONFIG.contains(&"features.computer_use=false"));
    }

    #[test]
    fn claude_profiles_are_the_used_folders_beside_its_own() {
        let home = tempfile::tempdir().unwrap();
        for used in [".claude/projects", ".claude2/projects", "work/projects"] {
            std::fs::create_dir_all(home.path().join(used)).unwrap();
        }
        std::fs::create_dir(home.path().join(".claude-empty")).unwrap();
        std::fs::write(home.path().join(".claude.json"), "{}").unwrap();
        let default = home.path().join(".claude");
        let found: Vec<_> = claude_profiles(home.path(), Some(&default))
            .into_iter()
            .map(|profile| (profile.name, profile.is_default))
            .collect();
        assert_eq!(
            found,
            [(".claude".to_owned(), true), (".claude2".to_owned(), false)]
        );
        let second = home.path().join(".claude2");
        assert_eq!(
            claude_home_in(home.path(), ".claude2").unwrap(),
            ClaudeHome {
                folder: second.clone(),
                variable: Some(second)
            }
        );
        // Claude's own folder is named by no variable at all.
        assert_eq!(
            claude_home_in(home.path(), ".claude").unwrap().variable,
            None
        );
        for refused in ["", "..", "work", ".claude-empty", ".claude/../work"] {
            assert!(claude_home_in(home.path(), refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn an_npm_shim_starts_the_executable_it_runs() {
        use std::fs;
        let root = tempfile::tempdir().unwrap();
        let (npm, native) = (root.path().join("npm"), root.path().join("native"));
        let bin = npm.join("node_modules").join("opencode-ai").join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&native).unwrap();
        fs::write(bin.join("opencode.exe"), b"").unwrap();
        fs::write(
            npm.join("opencode.cmd"),
            "@ECHO off\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe\"   %*\r\n",
        )
        .unwrap();
        // A Node shim, a shim reaching outside its folder and a missing target are not used.
        fs::write(
            npm.join("codex.cmd"),
            "\"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
        )
        .unwrap();
        fs::write(npm.join("claude.cmd"), "\"%dp0%\\..\\claude.exe\" %*\r\n").unwrap();
        fs::write(native.join("claude.exe"), b"").unwrap();
        let dirs = || [npm.clone(), native.clone()].into_iter();
        assert_eq!(
            windows_program(dirs(), "opencode"),
            Some(bin.join("opencode.exe"))
        );
        assert_eq!(windows_program(dirs(), "codex"), None);
        assert_eq!(
            windows_program(dirs(), "claude"),
            Some(native.join("claude.exe"))
        );
    }

    #[test]
    fn claude_cannot_ask_and_is_told_to_decide_itself() {
        let args = claude_args("id", false, &AgentOptions::default());
        let at = |name: &str| args.iter().position(|arg| arg == name).unwrap();
        assert_eq!(args[at("--disallowedTools") + 1], "AskUserQuestion");
        assert_eq!(args[at("--append-system-prompt") + 1], AUTONOMY);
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
            profile: None,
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
