//! Starting the agents' processes, and what is kept of a running one.
use super::*;

pub(super) struct Running {
    pub(super) provider: Provider,
    pub(super) stdin: Option<Mutex<ChildStdin>>,
    /// The end of the process's error output, shown when it ends before its turn did.
    pub(super) errors: Arc<Mutex<String>>,
    pub(super) child: Mutex<Child>,
    pub(super) thread_id: String,
    pub(super) opencode: Option<OpenCodeApi>,
    /// It serves the agent's interface in a terminal.
    pub(super) shown: bool,
}

#[derive(Clone)]
pub(super) struct OpenCodeApi {
    pub(super) client: reqwest::blocking::Client,
    pub(super) base: String,
    pub(super) password: String,
}

// Short-lived: built once per start and taken apart at once.
#[allow(clippy::large_enum_variant)]
pub(super) enum Started {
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
pub(super) fn start_provider(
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
    pub(super) fn request(
        &self,
        method: reqwest::Method,
        path: &str,
    ) -> reqwest::blocking::RequestBuilder {
        self.client
            .request(method, format!("{}{path}", self.base))
            .basic_auth("opencode", Some(&self.password))
    }

    pub(super) fn post(&self, path: &str, body: Value) -> Result<(), String> {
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
    pub(super) running: Mutex<HashMap<String, Arc<Running>>>,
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

pub(super) fn send(stdin: &Mutex<ChildStdin>, value: &Value) -> Result<(), String> {
    let mut input = stdin.lock().map_err(|_| "The agent input is unavailable")?;
    serde_json::to_writer(&mut *input, value).map_err(|error| error.to_string())?;
    input
        .write_all(b"\n")
        .and_then(|_| input.flush())
        .map_err(|error| format!("The agent input could not be sent: {error}"))
}

pub(super) fn stdio(running: &Running) -> Result<&Mutex<ChildStdin>, String> {
    running
        .stdin
        .as_ref()
        .ok_or_else(|| "That provider does not use standard input".into())
}

pub(super) fn response(reader: &mut BufReader<ChildStdout>, id: u64) -> Result<Value, String> {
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
pub(super) const NO_ANSWER: &str = "No answer: the user is not available. Make the most reasonable \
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

pub(super) fn windows_program(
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
pub(super) fn shim_target(dir: &std::path::Path, shim: &str) -> Option<std::path::PathBuf> {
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

pub(super) fn without_app_aliases(
    paths: impl Iterator<Item = std::path::PathBuf>,
) -> Vec<std::path::PathBuf> {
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

pub(super) fn start_codex(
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

pub(super) fn claude_message(text: &str) -> Value {
    json!({
        "type":"user",
        "message":{"role":"user","content":[{"type":"text","text":text}]},
        "parent_tool_use_id":null
    })
}

/// Claude Code's arguments: fixed, plus the picked model and effort as separate values.
pub(super) fn claude_args(session_id: &str, resume: bool, options: &AgentOptions) -> Vec<String> {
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

pub(super) fn start_claude(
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

pub(super) fn start_opencode(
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

pub(super) fn create_opencode_session(
    api: &OpenCodeApi,
    directory: &str,
) -> Result<String, String> {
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
