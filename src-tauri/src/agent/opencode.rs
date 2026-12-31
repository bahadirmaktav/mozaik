//! OpenCode in a chat: `opencode serve` on a loopback port with a password of its own start, its
//! HTTP API for the messages Rust builds and its event stream for what the view shows. Its
//! conversations (sessions) are listed, read, named and archived through the same API, by a
//! short-lived server, so Mozaik reads none of OpenCode's files. Checked against OpenCode 1.19.6.
use super::*;
use crate::tasks::agent_processes::opencode_models;
use reqwest::{
    Method,
    blocking::{Client, RequestBuilder, Response},
};
use std::{net::TcpListener, time::Duration};

/// The events the view uses; the rest (plugins, catalogs, heartbeats, …) are left out.
const SHOWN: [&str; 10] = [
    "message.updated",
    "message.part.updated",
    "message.part.delta",
    "message.part.removed",
    "permission.asked",
    "permission.replied",
    "session.status",
    "session.idle",
    "session.error",
    "session.compacted",
];
/// The name OpenCode gives a session until it names it.
const UNNAMED: &str = "New session - ";

/// A running `opencode serve`: its address, password and the folder its requests are about.
pub(super) struct Api {
    client: Client,
    base: String,
    password: String,
    directory: String,
    /// The agent of a turn: OpenCode's read-only `plan` for that mode, else its default.
    agent: Option<&'static str>,
}

impl Api {
    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        let mut url = reqwest::Url::parse(&format!("{}{path}", self.base))
            .expect("a loopback URL with a checked path");
        url.query_pairs_mut()
            .append_pair("directory", &self.directory);
        self.client
            .request(method, url)
            .basic_auth("opencode", Some(&self.password))
    }
    fn call(&self, method: Method, path: &str, body: Option<Value>) -> Result<Response, String> {
        let mut request = self.request(method, path);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request
            .send()
            .map_err(|error| format!("OpenCode did not answer: {error}"))?;
        if response.status().is_success() {
            Ok(response)
        } else {
            Err(format!(
                "OpenCode refused the request ({})",
                response.status()
            ))
        }
    }
    fn get(&self, path: &str) -> Result<Value, String> {
        self.call(Method::GET, path, None)?
            .json()
            .map_err(|error| format!("OpenCode answered something unknown: {error}"))
    }
    fn send(&self, method: Method, path: &str, body: Value) -> Result<(), String> {
        self.call(method, path, Some(body)).map(|_| ())
    }
}

/// OpenCode's permissions for a mode, merged over the user's own configuration. Anything not
/// named here (leaving the folder, a skill, …) keeps the user's rule.
pub(crate) fn permissions(mode: &str) -> Value {
    match mode {
        "acceptEdits" => json!({"edit":"allow","bash":"ask","webfetch":"ask"}),
        "plan" => json!({"edit":"deny","bash":"ask","webfetch":"ask"}),
        // As in Tasks: edits, commands and fetches in the folder go ahead.
        "auto" => json!({"edit":"allow","bash":"allow","webfetch":"allow"}),
        _ => json!({"edit":"ask","bash":"ask","webfetch":"ask"}),
    }
}

/// Starts `opencode serve` in a folder and waits until it answers.
fn serve(directory: &Path, mode: &str, model: Option<&str>) -> Result<(Child, Api), String> {
    let program = program(Kind::Opencode)?;
    let port = TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map_err(|error| format!("A loopback port could not be reserved: {error}"))?
        .port();
    let password = uuid::Uuid::new_v4().to_string();
    let mut config = json!({"permission": permissions(mode)});
    if let Some(model) = model {
        config["model"] = json!(model);
    }
    let mut child = Command::new(program)
        .no_window()
        .args([
            "serve",
            "--hostname",
            "127.0.0.1",
            "--port",
            &port.to_string(),
        ])
        .env("OPENCODE_PASSWORD", &password)
        .env("OPENCODE_CONFIG_CONTENT", config.to_string())
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("OpenCode could not be started: {error}"))?;
    let api = Api {
        client: Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| error.to_string())?,
        base: format!("http://127.0.0.1:{port}"),
        password,
        directory: directory.display().to_string(),
        agent: (mode == "plan").then_some("plan"),
    };
    for _ in 0..200 {
        if api
            .request(Method::GET, "/global/health")
            .send()
            .is_ok_and(|response| response.status().is_success())
        {
            return Ok((child, api));
        }
        if child.try_wait().ok().flatten().is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("OpenCode's server did not start".into())
}

/// An OpenCode session id, as it writes them (`ses_` and letters and digits).
pub(crate) fn check_session(session: &str) -> Result<String, String> {
    let rest = session.strip_prefix("ses_").unwrap_or_default();
    if rest.is_empty() || rest.len() > 60 || !rest.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Invalid conversation".into());
    }
    Ok(session.to_owned())
}

/// `provider/model` as OpenCode's requests take it.
fn model_ref(model: &str) -> Option<Value> {
    let (provider, id) = model.split_once('/')?;
    Some(json!({"providerID":provider,"modelID":id}))
}

/// A started server with its session and event stream, and the lines shown first: the
/// commands and the model, which the view gets from no event.
pub(super) struct Opened {
    pub(super) child: Child,
    pub(super) api: Api,
    pub(super) events: Box<dyn BufRead + Send>,
    pub(super) session: String,
    pub(super) first: Value,
}

pub(super) fn start(
    directory: &Path,
    session: Option<&str>,
    mode: &str,
    options: &AgentOptions,
) -> Result<Opened, String> {
    let (mut child, api) = serve(directory, mode, options.model.as_deref())?;
    let opened = (|| {
        // The stream opens first, so no event of the session is missed.
        let events = api
            .request(Method::GET, "/event")
            .timeout(Duration::from_secs(7 * 24 * 60 * 60))
            .send()
            .and_then(Response::error_for_status)
            .map_err(|error| format!("OpenCode's events could not be read: {error}"))?;
        let session = match session {
            Some(id) => {
                api.get(&format!("/session/{id}"))
                    .map_err(|_| "That OpenCode conversation was not found")?;
                id.to_owned()
            }
            None => api
                .call(Method::POST, "/session", Some(json!({})))?
                .json::<Value>()
                .ok()
                .and_then(|value| value.get("id")?.as_str().map(str::to_owned))
                .ok_or("OpenCode did not start a conversation")?,
        };
        let commands: Vec<Value> = api
            .get("/command")
            .ok()
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|command| {
                Some(json!({
                    "name": command.get("name")?.as_str()?,
                    "description": command.get("description").and_then(Value::as_str).unwrap_or(""),
                }))
            })
            .collect();
        let model = options.model.clone().or_else(|| {
            let config = api.get("/config").ok()?;
            config.get("model")?.as_str().map(str::to_owned)
        });
        let providers = api.get("/config/providers").unwrap_or(Value::Null);
        let model = model.or_else(|| {
            let (provider, id) = providers.get("default")?.as_object()?.iter().next()?;
            Some(format!("{provider}/{}", id.as_str()?))
        });
        let mut sizes = serde_json::Map::new();
        for provider in providers
            .get("providers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(name) = provider.get("id").and_then(Value::as_str) else {
                continue;
            };
            for (id, info) in provider
                .get("models")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
            {
                if let Some(size) = info.pointer("/limit/context").and_then(Value::as_u64) {
                    sizes.insert(format!("{name}/{id}"), json!(size));
                }
            }
        }
        let first = json!({
            "type": "mozaik.ready",
            "properties": {"commands": commands, "model": model, "sizes": sizes},
        });
        Ok::<_, String>((
            Box::new(BufReader::new(events)) as Box<dyn BufRead + Send>,
            session,
            first,
        ))
    })();
    match opened {
        Ok((events, session, first)) => Ok(Opened {
            child,
            api,
            events,
            session,
            first,
        }),
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(error)
        }
    }
}

/// The session an event is about, wherever OpenCode puts its id.
fn event_session(properties: &Value) -> Option<&str> {
    properties
        .get("sessionID")
        .or_else(|| properties.pointer("/info/sessionID"))
        .or_else(|| properties.pointer("/part/sessionID"))
        .and_then(Value::as_str)
}

/// Keeps the chat's session's events the view uses; remembers permission requests and refuses
/// OpenCode's questions at once (the view cannot answer them), so OpenCode never waits.
pub(super) fn observe(chat: &Chat, mut value: Value) -> Option<Value> {
    let kind = value.get("type").and_then(Value::as_str)?.to_owned();
    let properties = value.get("properties")?;
    if event_session(properties) != Some(chat.session.as_str()) {
        return None;
    }
    let request = properties
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if kind == "question.asked" {
        if let (Some(id), Link::Http(api)) = (request, &chat.link) {
            let _ = api.send(Method::POST, &format!("/question/{id}/reject"), json!({}));
        }
        return Some(json!({"type":"mozaik.question"}));
    }
    if !SHOWN.contains(&kind.as_str()) {
        return None;
    }
    if kind == "permission.asked"
        && let Some(id) = request
    {
        lock(&chat.pending).insert(id.clone(), Pending::OpenCode { id });
    }
    trim_strings(&mut value);
    Some(value)
}

fn api(chat: &Chat) -> Result<&Api, String> {
    match &chat.link {
        Link::Http(api) => Ok(api),
        Link::Pipe(_) => Err("Not an OpenCode conversation".into()),
    }
}

/// The parts of a message: its text and its pictures, as data URLs.
pub(crate) fn parts(text: &str, pictures: &[Picture]) -> Vec<Value> {
    let mut parts: Vec<Value> = pictures
        .iter()
        .enumerate()
        .map(|(index, picture)| {
            let extension = picture.media_type.trim_start_matches("image/");
            json!({
                "type": "file",
                "mime": picture.media_type,
                "filename": format!("picture-{}.{extension}", index + 1),
                "url": format!("data:{};base64,{}", picture.media_type, picture.data),
            })
        })
        .collect();
    if !text.is_empty() {
        parts.insert(0, json!({"type":"text","text":text}));
    }
    parts
}

/// The next turn, or (while one runs) a message OpenCode takes after it.
pub(super) fn send(
    chat: &Chat,
    text: &str,
    pictures: &[Picture],
    options: &AgentOptions,
) -> Result<(), String> {
    let api = api(chat)?;
    let mut body = json!({"parts": parts(text, pictures)});
    if let Some(model) = options.model.as_deref().and_then(model_ref) {
        body["model"] = model;
    }
    if let Some(agent) = api.agent {
        body["agent"] = json!(agent);
    }
    api.send(
        Method::POST,
        &format!("/session/{}/prompt_async", chat.session),
        body,
    )
}

/// `/compact` summarizes the conversation with the model; any other name must be one of the
/// commands OpenCode lists (its own and the user's), run with what was typed after it.
pub(super) fn command(
    chat: &Chat,
    name: &str,
    arguments: &str,
    model: Option<&str>,
) -> Result<(), String> {
    let api = api(chat)?;
    if name == "compact" {
        let model = model
            .and_then(model_ref)
            .ok_or("Pick a model to compact with")?;
        return api.send(
            Method::POST,
            &format!("/session/{}/summarize", chat.session),
            model,
        );
    }
    let known = api.get("/command")?.as_array().is_some_and(|commands| {
        commands
            .iter()
            .any(|command| command.get("name").and_then(Value::as_str) == Some(name))
    });
    if !known {
        return Err(format!("OpenCode has no command /{name}"));
    }
    let mut body = json!({"command":name,"arguments":arguments});
    if let Some(model) = model.filter(|model| model.contains('/')) {
        body["model"] = json!(model);
    }
    if let Some(agent) = api.agent {
        body["agent"] = json!(agent);
    }
    // The command's turn runs as long as the model takes; its events show it.
    let path = format!("/session/{}/command", chat.session);
    let request = api.request(Method::POST, &path).json(&body);
    std::thread::spawn(move || {
        let _ = request.timeout(Duration::from_secs(24 * 60 * 60)).send();
    });
    Ok(())
}

pub(super) fn answer(chat: &Chat, request: &str, allow: bool, always: bool) -> Result<(), String> {
    let reply = match (allow, always) {
        (false, _) => "reject",
        (true, true) => "always",
        (true, false) => "once",
    };
    api(chat)?.send(
        Method::POST,
        &format!("/permission/{request}/reply"),
        json!({"reply":reply}),
    )
}

pub(super) fn interrupt(chat: &Chat) -> Result<(), String> {
    api(chat)?.send(
        Method::POST,
        &format!("/session/{}/abort", chat.session),
        json!({}),
    )
}

/// Runs one request on a short-lived server in the folder.
fn with_server<T>(
    folder: &Path,
    work: impl FnOnce(&Api) -> Result<T, String>,
) -> Result<T, String> {
    let (mut child, api) = serve(folder, "default", None)?;
    let result = work(&api);
    let _ = child.kill();
    let _ = child.wait();
    result
}

/// The models OpenCode can use (its connected providers'), as `provider/model`.
pub(super) fn models() -> Result<Value, String> {
    serde_json::to_value(opencode_models()?).map_err(|error| error.to_string())
}

/// The folder's sessions, the newest first: not a subagent's, not archived.
pub(super) fn conversations(folder: &Path) -> Result<Vec<history::Conversation>, String> {
    let sessions = with_server(folder, |api| api.get("/session"))?;
    // OpenCode lists the most recently updated first.
    let mut found: Vec<history::Conversation> = sessions
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| {
            session.get("parentID").is_none() && session.pointer("/time/archived").is_none()
        })
        .filter(|session| {
            session
                .get("directory")
                .and_then(Value::as_str)
                .is_some_and(|directory| same_folder(Path::new(directory), folder))
        })
        .filter_map(|session| {
            let id = check_session(session.get("id")?.as_str()?).ok()?;
            let title = session.get("title").and_then(Value::as_str).unwrap_or("");
            let title = title.lines().next().unwrap_or("").trim();
            let named = !title.starts_with(UNNAMED);
            let modified = session
                .pointer("/time/updated")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let title = if title.is_empty() {
                "New session"
            } else {
                title
            };
            Some(history::Conversation::new(
                id,
                title.chars().take(100).collect(),
                named,
                modified,
            ))
        })
        .collect();
    found.truncate(50);
    Ok(found)
}

/// A session's messages, oldest first, each as one `mozaik.message` line with its parts.
pub(super) fn transcript(folder: &Path, session: &str) -> Result<Vec<Value>, String> {
    let messages = with_server(folder, |api| {
        api.get(&format!("/session/{session}/message"))
    })?;
    let mut lines: Vec<Value> = messages
        .as_array()
        .into_iter()
        .flatten()
        .map(|message| {
            json!({
                "type": "mozaik.message",
                "properties": {"info": message.get("info"), "parts": message.get("parts")},
            })
        })
        .collect();
    lines.iter_mut().for_each(trim_strings);
    Ok(lines)
}

pub(super) fn rename(folder: &Path, session: &str, title: &str) -> Result<(), String> {
    with_server(folder, |api| {
        api.send(
            Method::PATCH,
            &format!("/session/{session}"),
            json!({"title":title}),
        )
    })
}

/// OpenCode's own archive: an archived session can be brought back from OpenCode.
pub(super) fn archive(folder: &Path, session: &str) -> Result<(), String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_millis() as u64)
        .unwrap_or(0);
    with_server(folder, |api| {
        api.send(
            Method::PATCH,
            &format!("/session/{session}"),
            json!({"time":{"archived":now}}),
        )
    })
}
