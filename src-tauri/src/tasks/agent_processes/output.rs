//! What an agent says while it works, read from its output.
use super::*;

/// A step's line, cut to a readable length.
pub(super) fn step_text(text: String) -> String {
    let text = text.trim().replace(['\r', '\n'], " ");
    if text.chars().count() > 300 {
        format!("{}…", text.chars().take(299).collect::<String>())
    } else {
        text
    }
}

/// A finished Codex item as a step: commands, file changes, tools and searches.
pub(super) fn codex_step(item: &Value) -> Option<String> {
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
pub(super) fn codex_activity(item: &Value) -> Option<String> {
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
pub(super) fn claude_step(name: &str, input: &Value) -> String {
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

pub(super) fn read_codex(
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

pub(super) fn read_claude(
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
pub(super) fn codex_no_answers(params: &Value) -> Value {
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
pub(super) fn note_unanswered(app: &tauri::AppHandle, task_id: &str, input: &Value) {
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

pub(super) fn event_value<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    value
        .pointer(&format!("/properties/{name}"))
        .or_else(|| value.pointer(&format!("/data/properties/{name}")))
        .or_else(|| value.get(name))
}

pub(super) fn read_opencode(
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
