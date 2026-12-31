//! Claude Code in a chat: `claude -p` with its stream-json input and output.
use super::*;

/// Claude Code's arguments for a chat: fixed, then the checked choices as separate values.
pub(crate) fn chat_args(
    session: &str,
    resume: bool,
    mode: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        // What Claude asks permission for comes to the chat as control requests.
        "--permission-prompt-tool",
        "stdio",
        "--permission-mode",
        mode,
        if resume { "--resume" } else { "--session-id" },
        session,
    ]
    .map(str::to_owned)
    .to_vec();
    if let Some(model) = model {
        args.extend(["--model".into(), model.into()]);
    }
    if let Some(effort) = effort {
        args.extend(["--effort".into(), effort.into()]);
    }
    args
}

pub(super) fn start(
    program: PathBuf,
    directory: &Path,
    session: Option<String>,
    resume: bool,
    mode: &str,
    options: &AgentOptions,
    profile: Option<&str>,
) -> Result<Started, String> {
    let session = session.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut command = Command::new(program);
    if let Some(profile) = profile {
        match claude_home(profile)?.variable {
            Some(folder) => command.env(CLAUDE_CONFIG_DIR, folder),
            None => command.env_remove(CLAUDE_CONFIG_DIR),
        };
    }
    let mut child = command
        .no_window()
        // Mozaik started from a Claude Code terminal must not make this one a nested session.
        .env_remove("CLAUDECODE")
        .args(chat_args(
            &session,
            resume,
            mode,
            options.model.as_deref(),
            options.effort.as_deref(),
        ))
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Claude Code could not be started: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("Claude's input is unavailable")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("Claude's output is unavailable")?;
    // As Claude's SDK does: its answer names the slash commands, with what each does, before
    // any message (no turn runs for it).
    serde_json::to_writer(&mut stdin, &initialize()).map_err(|error| error.to_string())?;
    stdin
        .write_all(b"\n")
        .and_then(|_| stdin.flush())
        .map_err(|error| format!("Claude did not take its start: {error}"))?;
    Ok(Started {
        child,
        stdin,
        reader: BufReader::new(stdout),
        session,
    })
}

/// Cuts the long strings of a tool's result (a `user` line), keeping the start of each.
pub(crate) fn trim_results(value: &mut Value) {
    if value.get("type").and_then(Value::as_str) != Some("user") {
        return;
    }
    if let Some(message) = value.get_mut("message") {
        trim_strings(message);
    }
    if let Some(result) = value.get_mut("tool_use_result") {
        trim_strings(result);
    }
}

/// Keeps a permission request's input for its answer; every line goes to the view.
pub(super) fn observe(chat: &Chat, mut value: Value) -> Option<Value> {
    if value.get("type").and_then(Value::as_str) == Some("control_request")
        && value.pointer("/request/subtype").and_then(Value::as_str) == Some("can_use_tool")
        && let Some(request) = value.get("request_id").and_then(Value::as_str)
    {
        let input = value
            .pointer("/request/input")
            .cloned()
            .unwrap_or(json!({}));
        let rules = value.pointer("/request/permission_suggestions").cloned();
        lock(&chat.pending).insert(request.to_owned(), Pending::Claude { input, rules });
    }
    trim_results(&mut value);
    Some(value)
}

/// A user message: its pictures as image blocks, then its text.
pub(crate) fn message(text: &str, pictures: &[Picture]) -> Value {
    let mut content: Vec<Value> = pictures
        .iter()
        .map(|p| {
            json!({"type":"image","source":{
                "type":"base64","media_type":p.media_type,"data":p.data
            }})
        })
        .collect();
    if !text.is_empty() {
        content.push(json!({"type":"text","text":text}));
    }
    json!({
        "type":"user",
        "message":{"role":"user","content":content},
        "parent_tool_use_id":null
    })
}

pub(super) fn answer(
    request: &str,
    input: Value,
    rules: Option<Value>,
    allow: bool,
    always: bool,
) -> Value {
    let response = if allow {
        let mut response = json!({"behavior":"allow","updatedInput":input});
        if always && let Some(rules) = rules {
            response["updatedPermissions"] = rules;
        }
        response
    } else {
        json!({"behavior":"deny","message":"The user denied this action."})
    };
    json!({"type":"control_response","response":{
        "subtype":"success","request_id":request,"response":response
    }})
}

/// The request Claude's SDK starts with; its answer carries the slash commands.
pub(crate) fn initialize() -> Value {
    json!({"type":"control_request","request_id":"mozaik-initialize","request":{"subtype":"initialize"}})
}

pub(super) fn control(chat: &Chat, request: Value) -> Value {
    json!({"type":"control_request","request_id":chat.next_id("control"),"request":request})
}
