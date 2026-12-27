//! The debug adapter processes and the DAP requests the renderer may send to them.
use super::*;

/// Requests the renderer may send. Launch and attach are built here; console evaluation is
/// an expression (never `repl`, which runs debugger commands such as `shell`).
const REQUESTS: [&str; 18] = [
    "initialize",
    "setBreakpoints",
    "setExceptionBreakpoints",
    "configurationDone",
    "threads",
    "stackTrace",
    "scopes",
    "variables",
    "setVariable",
    "evaluate",
    "continue",
    "next",
    "stepIn",
    "stepOut",
    "pause",
    "disconnect",
    "terminate",
    "cancel",
];
/// Contexts that evaluate an expression; `repl` (debugger commands such as `shell`) is not one.
const CONTEXTS: [&str; 4] = ["watch", "hover", "variables", "clipboard"];
pub fn allowed(message: &str) -> Result<(), String> {
    let value: Value = serde_json::from_str(message).map_err(|_| "Invalid debug message")?;
    let command = value["command"].as_str().unwrap_or_default();
    if value["type"] != "request" || !REQUESTS.contains(&command) {
        return Err(format!("The debug request {command} is not allowed"));
    }
    if command == "evaluate"
        && !CONTEXTS.contains(&value["arguments"]["context"].as_str().unwrap_or_default())
    {
        return Err(
            "Expressions are evaluated in the watch, hover, variables or clipboard context".into(),
        );
    }
    Ok(())
}

/// Debug adapter processes: one session in the whole application, as the plan asks.
#[derive(Clone, Default)]
pub struct DebugAdapters {
    processes: LanguageServers,
    pub(super) sessions: Arc<Mutex<HashMap<String, Adapter>>>,
}
impl DebugAdapters {
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &self,
        window: &str,
        id: &str,
        adapter: Adapter,
        program: &Path,
        extra: &[String],
        env: &[(String, String)],
        cwd: &Path,
        sink: impl Fn(LspEvent) + Send + Sync + 'static,
    ) -> Result<(), String> {
        let mut sessions = lock(&self.sessions);
        if !sessions.is_empty() || crate::remote::debug::running() {
            return Err("A debug session is already running. Stop it first.".into());
        }
        let ended = self.sessions.clone();
        let key = id.to_owned();
        let mut args = adapter.args();
        args.extend_from_slice(extra);
        self.processes
            .start(window, id, program, &args, env, cwd, move |event| {
                if matches!(event, LspEvent::Exit { .. }) {
                    lock(&ended).remove(&key);
                }
                sink(event);
            })?;
        sessions.insert(id.to_owned(), adapter);
        Ok(())
    }
    /// A local session is running (a remote one checks this).
    pub fn busy(&self) -> bool {
        !lock(&self.sessions).is_empty()
    }
    pub(super) fn adapter(&self, id: &str) -> Result<Adapter, String> {
        lock(&self.sessions)
            .get(id)
            .copied()
            .ok_or_else(|| "The debugger is not running".into())
    }
    pub fn send(&self, window: &str, id: &str, message: &str) -> Result<(), String> {
        allowed(message)?;
        self.processes.send(window, id, message)
    }
    pub(super) fn launch(&self, window: &str, id: &str, request: &Value) -> Result<(), String> {
        self.processes.send(window, id, &request.to_string())
    }
    pub fn stop(&self, window: &str, id: &str) {
        self.processes.stop(window, id);
    }
    pub fn close_window(&self, window: &str) {
        self.processes.close_window(window);
    }
    pub fn close_all(&self) {
        self.processes.close_all();
    }
}

/// A remote project debugs with the target's GDB (decision 058).
pub(super) fn remote_debuggers() -> DebuggersInfo {
    DebuggersInfo {
        choice: Choice::Gdb,
        compiler: None,
        adapters: vec![AdapterInfo {
            adapter: Adapter::Gdb,
            label: "GDB",
            path: Some("gdb on the remote target".into()),
            chosen: false,
            problem: None,
        }],
        selected: Some(Adapter::Gdb),
        error: None,
    }
}
/// A remote project's debug.json is not used yet (decision 058): none, and nothing to read.
pub(super) fn remote_config(root: &str) -> ConfigInfo {
    ConfigInfo {
        path: format!("{}/{CONFIG}", root.trim_end_matches('/')),
        exists: false,
        file: None,
        error: None,
    }
}
