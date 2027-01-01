//! The conversations Claude Code keeps for a folder (`<config>/projects/<folder>/<id>.jsonl`):
//! listed to continue one, read back to show it, named and moved to the Trash. These files are
//! Claude's, not a documented interface. Naming appends the line Claude's own `/rename` writes;
//! nothing else is written to them, and a conversation a chat runs is neither named nor removed.
use super::*;
use std::fs;
use std::io::{Seek, SeekFrom};
use std::time::UNIX_EPOCH;

const MAX_CONVERSATIONS: usize = 50;
/// The lines read for a conversation's first message and folder.
const HEAD_LINES: usize = 200;
/// The end of a file read for its newest title (Claude appends titles as it goes).
const TAIL_BYTES: u64 = 256 * 1024;
/// The newest lines of a conversation shown again.
const MAX_LINES: usize = 3000;
const MAX_TITLE: usize = 200;

/// Claude's name of a folder's project: each character but a letter or digit becomes `-`.
pub(crate) fn project_name(folder: &Path) -> String {
    folder
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    id: String,
    title: String,
    /// The user named it (Claude's `/rename`, or Mozaik).
    named: bool,
    /// Milliseconds since the epoch.
    modified: u64,
}
impl Conversation {
    pub(super) fn new(id: String, title: String, named: bool, modified: u64) -> Self {
        Self {
            id,
            title,
            named,
            modified,
        }
    }
}

/// The text of a user message that the user typed: not a tool's result, a command's output or
/// a message Claude Code added itself.
pub(crate) fn typed_text(line: &Value) -> Option<String> {
    if line.get("type").and_then(Value::as_str) != Some("user")
        || line.get("isMeta").and_then(Value::as_bool).unwrap_or(false)
        || line
            .get("isSidechain")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    {
        return None;
    }
    let text = match line.pointer("/message/content")? {
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    let text = text.trim();
    (!text.is_empty() && !text.starts_with('<') && !text.starts_with("[Request interrupted"))
        .then(|| text.to_owned())
}

/// A conversation's first typed message and the folder it was started in, from its first lines.
pub(crate) fn summary(lines: impl Iterator<Item = String>) -> (Option<String>, Option<String>) {
    let mut title = None;
    let mut cwd = None;
    for line in lines.take(HEAD_LINES) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if cwd.is_none() {
            cwd = value.get("cwd").and_then(Value::as_str).map(str::to_owned);
        }
        if title.is_none() {
            title = typed_text(&value);
        }
        if title.is_some() && cwd.is_some() {
            break;
        }
    }
    (title.map(|text| one_line(&text)), cwd)
}

fn one_line(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default().trim();
    line.chars().take(100).collect()
}

/// The newest titles in a file's last lines: the user's (`custom-title`) and Claude's own
/// (`ai-title`, or an older `summary`).
pub(crate) fn titles(lines: impl Iterator<Item = String>) -> (Option<String>, Option<String>) {
    let mut custom = None;
    let mut generated = None;
    for line in lines {
        // Most lines are messages: only title lines are parsed.
        if !line.contains("-title\"") && !line.contains("\"summary\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let text = |name: &str| {
            value
                .get(name)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(one_line)
        };
        match value.get("type").and_then(Value::as_str) {
            Some("custom-title") => custom = text("customTitle").or(custom),
            Some("ai-title") => generated = text("aiTitle").or(generated),
            Some("summary") => generated = text("summary").or(generated),
            _ => {}
        }
    }
    (custom, generated)
}

fn lines(file: &Path) -> impl Iterator<Item = String> {
    fs::File::open(file)
        .map(BufReader::new)
        .into_iter()
        .flat_map(|reader| reader.lines().map_while(Result::ok))
}

/// The last lines of a file, from at most `TAIL_BYTES` before its end (the first, likely cut,
/// line is dropped).
fn tail(file: &Path) -> Vec<String> {
    let Ok(mut handle) = fs::File::open(file) else {
        return Vec::new();
    };
    let length = handle.metadata().map(|m| m.len()).unwrap_or(0);
    let start = length.saturating_sub(TAIL_BYTES);
    if handle.seek(SeekFrom::Start(start)).is_err() {
        return Vec::new();
    }
    let mut lines: Vec<String> = BufReader::new(handle)
        .lines()
        .map_while(Result::ok)
        .collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    lines
}

fn conversations(home: &Path, folder: &Path) -> Vec<Conversation> {
    let project = home.join("projects").join(project_name(folder));
    let mut found: Vec<Conversation> = fs::read_dir(project)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let id = path
                .file_stem()?
                .to_str()
                .and_then(|stem| check_session(stem).ok())?;
            if path.extension()? != "jsonl" {
                return None;
            }
            let modified = entry
                .metadata()
                .ok()?
                .modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()?
                .as_millis() as u64;
            let (first, cwd) = summary(lines(&path));
            // Two folders can share a project name; the conversation names its own.
            if cwd.is_some_and(|cwd| !same_folder(Path::new(&cwd), folder)) {
                return None;
            }
            let (custom, generated) = titles(tail(&path).into_iter());
            let named = custom.is_some();
            Some(Conversation {
                id,
                title: custom.or(generated).or(first)?,
                named,
                modified,
            })
        })
        .collect();
    found.sort_by_key(|c| std::cmp::Reverse(c.modified));
    found.truncate(MAX_CONVERSATIONS);
    found
}

/// The folder's conversations, the newest first.
#[tauri::command]
pub async fn agent_conversations(
    kind: Kind,
    folder: String,
    profile: Option<String>,
) -> Result<Vec<Conversation>, String> {
    blocking(move || {
        let folder = check_folder(&folder)?;
        match kind {
            Kind::Claude => Ok(conversations(&claude_folder(profile.as_deref())?, &folder)),
            Kind::Codex => codex::conversations(&folder),
            Kind::Opencode => opencode::conversations(&folder),
        }
    })
    .await
}

/// The lines that show a conversation again: the user's and Claude's messages of the main
/// conversation (no subagent's), the newest `MAX_LINES`.
pub(crate) fn transcript(lines: impl Iterator<Item = String>) -> Vec<Value> {
    let mut kept = std::collections::VecDeque::new();
    for line in lines {
        let Ok(mut value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let kind = value.get("type").and_then(Value::as_str);
        if !matches!(kind, Some("user" | "assistant"))
            || value
                .get("isSidechain")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            || value
                .get("isMeta")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        {
            continue;
        }
        trim_results(&mut value);
        kept.push_back(value);
        if kept.len() > MAX_LINES {
            kept.pop_front();
        }
    }
    kept.into()
}

/// A conversation's file, which must exist.
fn conversation_file(
    folder: &str,
    profile: Option<&str>,
    session: &str,
) -> Result<(PathBuf, String), String> {
    let session = check_session(session)?;
    let folder = check_folder(folder)?;
    let file = claude_folder(profile)?
        .join("projects")
        .join(project_name(&folder))
        .join(format!("{session}.jsonl"));
    if !file.is_file() {
        return Err("That conversation was not found".into());
    }
    Ok((file, session))
}

#[tauri::command]
pub async fn agent_transcript(
    kind: Kind,
    folder: String,
    profile: Option<String>,
    session: String,
) -> Result<Vec<Value>, String> {
    blocking(move || match kind {
        Kind::Claude => {
            let (file, _) = conversation_file(&folder, profile.as_deref(), &session)?;
            Ok(transcript(lines(&file)))
        }
        Kind::Codex => codex::transcript(&check_folder(&folder)?, &check_session(&session)?),
        Kind::Opencode => {
            opencode::transcript(&check_folder(&folder)?, &opencode::check_session(&session)?)
        }
    })
    .await
}

/// A title the user typed: one line of printable text.
pub(crate) fn check_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("The name is empty".into());
    }
    if title.chars().count() > MAX_TITLE || title.chars().any(char::is_control) {
        return Err("The name must be one line of at most 200 characters".into());
    }
    Ok(title.to_owned())
}

/// The line Claude Code's `/rename` appends, so its own list shows the name too.
pub(crate) fn title_line(session: &str, title: &str) -> String {
    let mut line =
        json!({"type":"custom-title","customTitle":title,"sessionId":session}).to_string();
    line.push('\n');
    line
}

/// Names a conversation: Claude's by appending its title line to its file, Codex's through
/// `thread/name/set`.
#[tauri::command]
pub async fn agent_rename_conversation(
    chats: State<'_, AgentChats>,
    kind: Kind,
    folder: String,
    profile: Option<String>,
    session: String,
    title: String,
) -> Result<(), String> {
    let chats = chats.inner().clone();
    blocking(move || {
        let title = check_title(&title)?;
        let session = check_session(&session)?;
        if chats.runs(&session) {
            return Err("Close or leave that conversation in its Agent session first".into());
        }
        match kind {
            Kind::Codex => return codex::rename(&check_folder(&folder)?, &session, &title),
            Kind::Opencode => return opencode::rename(&check_folder(&folder)?, &session, &title),
            Kind::Claude => {}
        }
        let (file, session) = conversation_file(&folder, profile.as_deref(), &session)?;
        // An appended line is written in one write, as Claude appends its own.
        let mut handle = fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .map_err(|error| format!("The conversation could not be opened: {error}"))?;
        handle
            .write_all(title_line(&session, &title).as_bytes())
            .and_then(|_| handle.sync_all())
            .map_err(|error| format!("The name could not be saved: {error}"))
    })
    .await
}

/// Removes a conversation where it can be brought back: Claude's file, and the folder Claude
/// keeps beside it, to the Trash; a Codex thread to Codex's archive.
#[tauri::command]
pub async fn agent_delete_conversation(
    chats: State<'_, AgentChats>,
    kind: Kind,
    folder: String,
    profile: Option<String>,
    session: String,
) -> Result<(), String> {
    let chats = chats.inner().clone();
    blocking(move || {
        let session = check_session(&session)?;
        if chats.runs(&session) {
            return Err("Close or leave that conversation in its Agent session first".into());
        }
        match kind {
            Kind::Codex => return codex::archive(&check_folder(&folder)?, &session),
            Kind::Opencode => return opencode::archive(&check_folder(&folder)?, &session),
            Kind::Claude => {}
        }
        let (file, _) = conversation_file(&folder, profile.as_deref(), &session)?;
        trash::delete(&file).map_err(|error| format!("Moving to the Trash failed: {error}"))?;
        let beside = file.with_extension("");
        if beside.is_dir() {
            trash::delete(&beside)
                .map_err(|error| format!("Moving its folder to the Trash failed: {error}"))?;
        }
        Ok(())
    })
    .await
}
