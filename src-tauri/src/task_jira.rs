//! JIRA Server/Data Center: the JIRA board's mirror (decision 039). Rust reads the board and
//! the user's issues on Refresh and sends the user's moves and edits; nothing polls.
//! The PAT stays in Mozaik's token file (`secrets.rs`) and is never serialized for the renderer.
use crate::{
    files::atomic_write,
    task_agents::Sessions,
    task_jira_markup::wiki_to_markdown,
    tasks::{
        Document, ImportedIssue, JiraBoard, JiraColumn, JiraIssue, JiraPriority, Status, Tasks,
        TimeTracking,
    },
};
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    time::Duration,
};
use tauri::{Emitter, Manager};

const SERVICE: &str = "mozaik.tasks.jira";
const MAX_BODY: usize = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Config {
    origin: String,
    board_id: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraSettings {
    origin: Option<String>,
    board_id: Option<u64>,
    has_token: bool,
}

pub struct Jira {
    config: PathBuf,
}

impl Jira {
    pub fn new(config: PathBuf) -> Self {
        Self {
            config: config.join("tasks-jira.json"),
        }
    }
    fn load(&self) -> Result<Option<Config>, String> {
        match fs::read(&self.config) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|error| format!("JIRA settings are damaged: {error}")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("JIRA settings could not be read: {error}")),
        }
    }
    fn save(&self, config: &Config) -> Result<(), String> {
        fs::create_dir_all(self.config.parent().ok_or("Invalid config folder")?)
            .map_err(|error| error.to_string())?;
        atomic_write(
            &self.config,
            &serde_json::to_vec_pretty(config).map_err(|error| error.to_string())?,
        )
        .map_err(|error| format!("JIRA settings were not saved: {error}"))
    }
}

pub fn storage(app: &tauri::AppHandle) -> Result<Jira, String> {
    Ok(Jira::new(
        app.path()
            .app_config_dir()
            .map_err(|error| error.to_string())?,
    ))
}

fn valid_origin(origin: &str) -> Result<String, String> {
    let mut url = Url::parse(origin.trim()).map_err(|_| "Enter a valid JIRA URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Enter an HTTP(S) JIRA origin without credentials, query or fragment".into());
    }
    let path = url.path().trim_end_matches('/').to_owned();
    url.set_path(&path);
    Ok(url.to_string().trim_end_matches('/').to_owned())
}

fn issue_key(value: &str) -> Result<&str, String> {
    let value = value.trim();
    if value.len() > 128
        || !value.contains('-')
        || !value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-')
    {
        Err("Invalid JIRA issue key".into())
    } else {
        Ok(value)
    }
}

fn token(origin: &str) -> Result<String, String> {
    crate::secrets::get(SERVICE, origin)?.ok_or_else(|| "Enter a JIRA token".into())
}

struct Api {
    origin: String,
    token: String,
    client: reqwest::Client,
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

impl Api {
    fn with_token(origin: &str, token: String) -> Result<Self, String> {
        let parsed = Url::parse(origin).map_err(|error| error.to_string())?;
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() >= 5 {
                    attempt.error("too many redirects")
                } else if same_origin(attempt.url(), &parsed) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .user_agent(concat!("Mozaik/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            origin: origin.into(),
            token,
            client,
        })
    }
    fn new(config: &Config) -> Result<Self, String> {
        Self::with_token(&config.origin, token(&config.origin)?)
    }
    async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, String> {
        let mut url =
            Url::parse(&format!("{}{path}", self.origin)).map_err(|error| error.to_string())?;
        url.query_pairs_mut()
            .extend_pairs(query.iter().map(|(key, value)| (*key, value.as_str())));
        let mut request = self
            .client
            .request(method, url)
            .bearer_auth(&self.token)
            .header("Accept", "application/json");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let mut response = request.send().await.map_err(|error| error.to_string())?;
        let status = response.status();
        if status.is_redirection() {
            return Err("JIRA redirected to another origin; enter that origin directly".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
            if bytes.len() + chunk.len() > MAX_BODY {
                return Err("JIRA's response is too large".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            return Err(jira_error(status, &bytes));
        }
        if bytes.is_empty() {
            Ok(Value::Null)
        } else {
            serde_json::from_slice(&bytes).map_err(|_| "JIRA returned invalid JSON".into())
        }
    }
    async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, String> {
        self.request(reqwest::Method::GET, path, query, None).await
    }
    async fn post(&self, path: &str, body: Value) -> Result<Value, String> {
        self.request(reqwest::Method::POST, path, &[], Some(body))
            .await
    }
    async fn put(&self, path: &str, body: Value) -> Result<Value, String> {
        self.request(reqwest::Method::PUT, path, &[], Some(body))
            .await
    }
}

/// A failed request's message, with JIRA's own reasons (a required field, a refused value).
fn jira_error(status: StatusCode, body: &[u8]) -> String {
    match status {
        StatusCode::UNAUTHORIZED => return "JIRA refused the token (401)".into(),
        StatusCode::FORBIDDEN => return "The JIRA token lacks permission (403)".into(),
        StatusCode::TOO_MANY_REQUESTS => return "JIRA rate-limited the request (429)".into(),
        _ => {}
    }
    let mut reasons: Vec<String> = Vec::new();
    if let Ok(value) = serde_json::from_slice::<Value>(body) {
        reasons.extend(
            value
                .get("errorMessages")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|message| message.as_str().map(str::to_owned)),
        );
        if let Some(errors) = value.get("errors").and_then(Value::as_object) {
            reasons.extend(errors.iter().filter_map(|(field, message)| {
                message
                    .as_str()
                    .map(|message| format!("{field}: {message}"))
            }));
        }
    }
    let reasons: String = reasons.join("; ").chars().take(500).collect();
    if reasons.is_empty() {
        format!("JIRA answered {status}")
    } else {
        format!("JIRA answered {status}: {reasons}")
    }
}

/// Reads files: off the main thread.
#[tauri::command]
pub async fn task_jira_settings(app: tauri::AppHandle) -> Result<JiraSettings, String> {
    crate::directory::blocking(move || {
        let config = app.state::<Jira>().load()?;
        Ok(JiraSettings {
            origin: config.as_ref().map(|config| config.origin.clone()),
            board_id: config.as_ref().map(|config| config.board_id),
            has_token: config
                .as_ref()
                .is_some_and(|config| token(&config.origin).is_ok()),
        })
    })
    .await
}

#[tauri::command]
pub async fn task_jira_connect(
    state: tauri::State<'_, Jira>,
    origin: String,
    board_id: u64,
    token: String,
) -> Result<JiraSettings, String> {
    let origin = valid_origin(&origin)?;
    if board_id == 0 {
        return Err("Enter a JIRA Software board ID".into());
    }
    // An empty token reconnects with the one kept for this server.
    let token = if token.trim().is_empty() {
        self::token(&origin).map_err(|_| "Enter a JIRA personal access token".to_owned())?
    } else {
        token
    };
    let api = Api::with_token(&origin, token.clone())?;
    api.get("/rest/api/2/myself", &[]).await?;
    api.get(&format!("/rest/agile/1.0/board/{board_id}"), &[])
        .await?;
    crate::secrets::set(SERVICE, &origin, &token)?;
    state.save(&Config {
        origin: origin.clone(),
        board_id,
    })?;
    Ok(JiraSettings {
        origin: Some(origin),
        board_id: Some(board_id),
        has_token: true,
    })
}

/// JIRA's status category as a Mozaik status (Done tasks are what agent cleanup follows).
fn category(key: Option<&str>) -> Status {
    match key {
        Some("indeterminate") => Status::InProgress,
        Some("done") => Status::Done,
        _ => Status::Todo,
    }
}

/// A string or number field as text; anything else is empty.
fn text(value: &Value, pointer: &str) -> String {
    match value.pointer(pointer) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

/// JIRA's `timetracking` field; an empty object (or none, time tracking off) is empty.
fn parse_time_tracking(value: Option<&Value>) -> TimeTracking {
    let Some(value) = value else {
        return TimeTracking::default();
    };
    let short = |pointer| text(value, pointer).chars().take(64).collect();
    let seconds = |pointer| value.pointer(pointer).and_then(Value::as_u64);
    TimeTracking {
        original_estimate: short("/originalEstimate"),
        remaining_estimate: short("/remainingEstimate"),
        time_spent: short("/timeSpent"),
        original_estimate_seconds: seconds("/originalEstimateSeconds"),
        remaining_estimate_seconds: seconds("/remainingEstimateSeconds"),
        time_spent_seconds: seconds("/timeSpentSeconds"),
    }
}

fn parse_issue(origin: &str, value: &Value) -> Option<ImportedIssue> {
    let key = issue_key(value.get("key")?.as_str()?).ok()?.to_owned();
    let fields = value.get("fields")?;
    let summary = fields.get("summary")?.as_str()?.to_owned();
    let wiki = fields
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    Some(ImportedIssue {
        description: wiki_to_markdown(&wiki),
        jira: JiraIssue {
            origin: origin.into(),
            url: format!("{origin}/browse/{key}"),
            key,
            status_id: text(fields, "/status/id"),
            status_name: text(fields, "/status/name"),
            priority_id: text(fields, "/priority/id"),
            priority_name: text(fields, "/priority/name"),
            description_wiki: wiki,
            updated: text(fields, "/updated"),
            on_board: true,
            time_tracking: parse_time_tracking(fields.get("timetracking")),
        },
        summary,
        status: category(
            fields
                .pointer("/status/statusCategory/key")
                .and_then(Value::as_str),
        ),
        labels: fields
            .get("labels")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|label| label.as_str().map(str::to_owned))
            .collect(),
    })
}

/// The board's columns from its configuration; each takes the category of its first status
/// (`categories`: status id → category). A column without statuses is left out.
fn parse_columns(configuration: &Value, categories: &HashMap<String, Status>) -> Vec<JiraColumn> {
    configuration
        .pointer("/columnConfig/columns")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|column| {
            let name = column.get("name")?.as_str()?.to_owned();
            let status_ids: Vec<String> = column
                .get("statuses")?
                .as_array()?
                .iter()
                .map(|status| text(status, "/id"))
                .filter(|id| !id.is_empty())
                .collect();
            let category = *categories.get(status_ids.first()?).unwrap_or(&Status::Todo);
            Some(JiraColumn {
                name,
                status_ids,
                category,
            })
        })
        .collect()
}

fn parse_categories(statuses: &Value) -> HashMap<String, Status> {
    statuses
        .as_array()
        .into_iter()
        .flatten()
        .map(|status| {
            (
                text(status, "/id"),
                category(
                    status
                        .pointer("/statusCategory/key")
                        .and_then(Value::as_str),
                ),
            )
        })
        .collect()
}

fn parse_priorities(priorities: &Value) -> Vec<JiraPriority> {
    priorities
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|priority| {
            Some(JiraPriority {
                id: text(priority, "/id"),
                name: priority.get("name")?.as_str()?.to_owned(),
            })
            .filter(|priority| !priority.id.is_empty())
        })
        .collect()
}

const FIELDS: &str = "summary,description,status,priority,labels,updated,timetracking";
/// Assigned issues still open, and those resolved in the last 14 days (the Done column).
const JQL: &str = "assignee = currentUser() AND (resolution = Unresolved OR resolved >= -14d)";

async fn read_issue(api: &Api, origin: &str, key: &str) -> Result<ImportedIssue, String> {
    let value = api
        .get(
            &format!("/rest/api/2/issue/{key}"),
            &[("fields", FIELDS.into())],
        )
        .await?;
    parse_issue(origin, &value).ok_or_else(|| format!("JIRA's answer for {key} is incomplete"))
}

/// Agent work keeps an issue's task when the board no longer returns it.
fn with_agent_work(app: &tauri::AppHandle) -> Result<HashSet<String>, String> {
    Ok(app
        .state::<Sessions>()
        .list()?
        .into_iter()
        .map(|session| session.task_id)
        .collect())
}

fn save(
    app: &tauri::AppHandle,
    tasks: &Tasks,
    change: impl FnOnce(&mut Document) -> Result<(), String>,
) -> Result<Document, String> {
    let (document, _) = tasks.update(change)?;
    let _ = app.emit("tasks-changed", &document);
    Ok(document)
}

/// The JIRA board's columns, priorities and the issues assigned to the user, in the board's
/// order: on the user's Refresh, or when the panel shows the JIRA board.
#[tauri::command]
pub async fn task_jira_refresh(
    app: tauri::AppHandle,
    state: tauri::State<'_, Jira>,
    tasks: tauri::State<'_, Tasks>,
) -> Result<Document, String> {
    let config = state.load()?.ok_or("JIRA is not configured")?;
    let api = Api::new(&config)?;
    let configuration = api
        .get(
            &format!("/rest/agile/1.0/board/{}/configuration", config.board_id),
            &[],
        )
        .await?;
    let categories = parse_categories(&api.get("/rest/api/2/status", &[]).await?);
    let priorities = parse_priorities(&api.get("/rest/api/2/priority", &[]).await?);
    let mut start = 0u64;
    let mut issues = Vec::new();
    loop {
        let page = api
            .get(
                &format!("/rest/agile/1.0/board/{}/issue", config.board_id),
                &[
                    ("jql", JQL.into()),
                    ("fields", FIELDS.into()),
                    ("startAt", start.to_string()),
                    ("maxResults", "100".into()),
                ],
            )
            .await?;
        let values = page
            .get("issues")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let count = values.len() as u64;
        issues.extend(
            values
                .iter()
                .filter_map(|value| parse_issue(&config.origin, value)),
        );
        start += count;
        let total = page.get("total").and_then(Value::as_u64).unwrap_or(start);
        if count == 0 || start >= total || start >= 1000 {
            break;
        }
    }
    let board = JiraBoard {
        origin: config.origin.clone(),
        board_id: config.board_id,
        columns: parse_columns(&configuration, &categories),
        priorities,
        refreshed_at: crate::tasks::now(),
    };
    let keep = with_agent_work(&app)?;
    save(&app, &tasks, move |document| {
        document.apply_jira_board(board, issues, &keep);
        Ok(())
    })
}

/// The board column `column` (its index and name, so a board changed meanwhile is noticed).
fn column_of(document: &Document, column: usize, name: &str) -> Result<JiraColumn, String> {
    document
        .jira_board
        .as_ref()
        .and_then(|board| board.columns.get(column))
        .filter(|found| found.name == name)
        .cloned()
        .ok_or_else(|| "The JIRA board changed; refresh it and try again".into())
}

/// Moves an issue to a board column: the transition that leads to one of its statuses.
#[tauri::command]
pub async fn task_jira_move(
    app: tauri::AppHandle,
    state: tauri::State<'_, Jira>,
    tasks: tauri::State<'_, Tasks>,
    task_id: String,
    column: usize,
    column_name: String,
) -> Result<Document, String> {
    let document = tasks.snapshot()?;
    let issue = document.jira_of(&task_id)?;
    let target = column_of(&document, column, &column_name)?;
    if target.status_ids.contains(&issue.status_id) {
        return Ok(document);
    }
    let config = state.load()?.ok_or("JIRA is not configured")?;
    let api = Api::new(&config)?;
    let key = issue_key(&issue.key)?;
    let transitions = api
        .get(&format!("/rest/api/2/issue/{key}/transitions"), &[])
        .await?;
    let transition = transitions
        .get("transitions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|transition| target.status_ids.contains(&text(transition, "/to/id")))
        .map(|transition| text(transition, "/id"))
        .filter(|id| !id.is_empty())
        .ok_or_else(|| {
            format!(
                "JIRA has no transition for {key} from {} to {}",
                issue.status_name, target.name
            )
        })?;
    api.post(
        &format!("/rest/api/2/issue/{key}/transitions"),
        json!({"transition":{"id":transition}}),
    )
    .await?;
    let read = read_issue(&api, &config.origin, key).await?;
    save(&app, &tasks, move |document| {
        document.apply_jira_issue(read);
        Ok(())
    })
}

/// What the user changed in an issue's details; only the fields given are sent.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct JiraEdit {
    summary: Option<String>,
    /// Wiki markup, as JIRA keeps it.
    description: Option<String>,
    priority_id: Option<String>,
    labels: Option<Vec<String>>,
}

fn edit_fields(edit: JiraEdit) -> Result<Value, String> {
    let mut fields = serde_json::Map::new();
    if let Some(summary) = edit.summary {
        let summary = summary.trim();
        if summary.is_empty() {
            return Err("A task needs a title".into());
        }
        if summary.chars().count() > 255 || summary.chars().any(char::is_control) {
            return Err("A JIRA summary has at most 255 characters on one line".into());
        }
        fields.insert("summary".into(), json!(summary));
    }
    if let Some(description) = edit.description {
        fields.insert("description".into(), json!(description));
    }
    if let Some(id) = edit.priority_id {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            return Err("Invalid JIRA priority".into());
        }
        fields.insert("priority".into(), json!({ "id": id }));
    }
    if let Some(labels) = edit.labels {
        let mut checked: Vec<String> = Vec::new();
        for label in labels {
            let label = label.trim();
            if label.is_empty() || label.chars().count() > 255 {
                return Err("A label needs a name of at most 255 characters".into());
            }
            if label.chars().any(char::is_whitespace) {
                return Err("JIRA labels cannot contain spaces".into());
            }
            if !checked.iter().any(|known| known == label) {
                checked.push(label.into());
            }
        }
        fields.insert("labels".into(), json!(checked));
    }
    if fields.is_empty() {
        return Err("Nothing to change".into());
    }
    Ok(json!({ "fields": fields }))
}

/// Sends the user's change of an issue to JIRA, unless JIRA's copy changed since Mozaik read
/// it: then the issue is read again and the change refused, so nobody's edit is overwritten.
#[tauri::command]
pub async fn task_jira_edit(
    app: tauri::AppHandle,
    state: tauri::State<'_, Jira>,
    tasks: tauri::State<'_, Tasks>,
    task_id: String,
    edit: JiraEdit,
) -> Result<Document, String> {
    let body = edit_fields(edit)?;
    let issue = tasks.snapshot()?.jira_of(&task_id)?;
    let config = state.load()?.ok_or("JIRA is not configured")?;
    if issue.origin != config.origin {
        return Err("This issue is from another JIRA than the one connected".into());
    }
    let api = Api::new(&config)?;
    let key = issue_key(&issue.key)?;
    let current = read_issue(&api, &config.origin, key).await?;
    if current.jira.updated != issue.updated {
        save(&app, &tasks, move |document| {
            document.apply_jira_issue(current);
            Ok(())
        })?;
        return Err(format!(
            "{key} changed in JIRA since Mozaik read it. It was read again; check it and change it again."
        ));
    }
    api.put(&format!("/rest/api/2/issue/{key}"), body).await?;
    let read = read_issue(&api, &config.origin, key).await?;
    save(&app, &tasks, move |document| {
        document.apply_jira_issue(read);
        Ok(())
    })
}

/// Work the user logs on an issue: JIRA's duration ("1d 4h", "30m"), when it started and
/// an optional comment in wiki markup.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct JiraWork {
    time_spent: String,
    /// `YYYY-MM-DDTHH:MM:SS.mmm±HHMM`, the user's local time; JIRA's own format.
    started: String,
    #[serde(default)]
    comment: String,
}

/// JIRA's duration: numbers with a unit each (w, d, h, m), at least one above zero.
fn time_spent(value: &str) -> Result<String, String> {
    let invalid = || "Enter the time spent as JIRA writes it, for example 2h 30m or 1d".to_owned();
    let value = value.trim().to_ascii_lowercase();
    let parts: Vec<&str> = value.split_whitespace().collect();
    if parts.is_empty() || parts.len() > 4 || value.len() > 40 || !value.is_ascii() {
        return Err(invalid());
    }
    let mut any = false;
    for part in &parts {
        let (number, unit) = part.split_at(part.len() - 1);
        let mut pieces = number.split('.');
        let whole = pieces.next().unwrap_or_default();
        let fraction = pieces.next();
        if !matches!(unit, "w" | "d" | "h" | "m")
            || whole.is_empty()
            || pieces.next().is_some()
            || !whole.chars().all(|c| c.is_ascii_digit())
            || fraction.is_some_and(|f| f.is_empty() || !f.chars().all(|c| c.is_ascii_digit()))
        {
            return Err(invalid());
        }
        any |= number.chars().any(|c| matches!(c, '1'..='9'));
    }
    if !any {
        return Err("The time spent must be more than zero".into());
    }
    Ok(parts.join(" "))
}

/// `YYYY-MM-DDTHH:MM:SS.mmm±HHMM`, as JIRA's worklog `started` takes it.
fn started(value: &str) -> Result<&str, String> {
    let bytes = value.as_bytes();
    let shape = b"0000-00-00T00:00:00.000+0000";
    let valid = bytes.len() == shape.len()
        && bytes
            .iter()
            .zip(shape)
            .all(|(byte, pattern)| match pattern {
                b'0' => byte.is_ascii_digit(),
                b'+' => matches!(byte, b'+' | b'-'),
                other => byte == other,
            });
    if valid {
        Ok(value)
    } else {
        Err("Invalid start time".into())
    }
}

fn worklog_body(work: JiraWork) -> Result<Value, String> {
    let mut body = json!({
        "timeSpent": time_spent(&work.time_spent)?,
        "started": started(work.started.trim())?,
    });
    let comment = work.comment.trim();
    if comment.chars().count() > 32_000 {
        return Err("A worklog comment has at most 32000 characters".into());
    }
    if !comment.is_empty() {
        body["comment"] = json!(comment);
    }
    Ok(body)
}

/// Logs the user's work on an issue; JIRA lowers the remaining estimate by it
/// (`adjustEstimate=auto`, as its Log work dialog does). The issue is read again after.
#[tauri::command]
pub async fn task_jira_log_work(
    app: tauri::AppHandle,
    state: tauri::State<'_, Jira>,
    tasks: tauri::State<'_, Tasks>,
    task_id: String,
    work: JiraWork,
) -> Result<Document, String> {
    let body = worklog_body(work)?;
    let issue = tasks.snapshot()?.jira_of(&task_id)?;
    let config = state.load()?.ok_or("JIRA is not configured")?;
    if issue.origin != config.origin {
        return Err("This issue is from another JIRA than the one connected".into());
    }
    let api = Api::new(&config)?;
    let key = issue_key(&issue.key)?;
    api.request(
        reqwest::Method::POST,
        &format!("/rest/api/2/issue/{key}/worklog"),
        &[("adjustEstimate", "auto".into())],
        Some(body),
    )
    .await?;
    let read = read_issue(&api, &config.origin, key).await?;
    save(&app, &tasks, move |document| {
        document.apply_jira_issue(read);
        Ok(())
    })
}

/// The Markdown preview of a description typed in wiki markup; nothing is sent anywhere.
#[tauri::command]
pub fn task_jira_preview(wiki: String) -> String {
    wiki_to_markdown(&wiki)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jira_origins_and_issue_keys_reject_credentials_and_path_tricks() {
        assert_eq!(
            valid_origin("https://jira.example.com/").unwrap(),
            "https://jira.example.com"
        );
        assert!(valid_origin("https://user:token@jira.example.com").is_err());
        assert_eq!(issue_key("MOZ-123").unwrap(), "MOZ-123");
        assert!(issue_key("../MOZ-1").is_err());
    }

    #[test]
    fn issues_keep_jira_status_priority_wiki_and_labels() {
        let issue = parse_issue(
            "https://jira.example.com",
            &json!({"key":"MOZ-7","fields":{"summary":"Fix it","description":"h2. Why\n*now*",
                "labels":["backend",7,"ui"],"updated":"2026-11-30T10:00:00.000+0000",
                "priority":{"id":"2","name":"Critical"},
                "status":{"id":"10001","name":"In Review","statusCategory":{"key":"indeterminate"}}}}),
        )
        .unwrap();
        assert_eq!(issue.jira.url, "https://jira.example.com/browse/MOZ-7");
        assert_eq!(issue.summary, "Fix it");
        assert_eq!(issue.description, "## Why\n**now**");
        assert_eq!(issue.jira.description_wiki, "h2. Why\n*now*");
        assert_eq!(issue.status, Status::InProgress);
        assert_eq!(
            (
                issue.jira.status_id.as_str(),
                issue.jira.status_name.as_str()
            ),
            ("10001", "In Review")
        );
        assert_eq!(
            (
                issue.jira.priority_id.as_str(),
                issue.jira.priority_name.as_str()
            ),
            ("2", "Critical")
        );
        assert_eq!(issue.jira.updated, "2026-11-30T10:00:00.000+0000");
        assert_eq!(issue.labels, ["backend", "ui"]);
        let bare = parse_issue(
            "https://j",
            &json!({"key":"A-1","fields":{"summary":"x","description":null}}),
        )
        .unwrap();
        assert_eq!((bare.description.as_str(), bare.status), ("", Status::Todo));
        assert_eq!(bare.jira.priority_id, "");
        assert!(
            parse_issue("https://j", &json!({"key":"../A","fields":{"summary":"x"}})).is_none()
        );
    }

    #[test]
    fn board_columns_take_their_first_status_category() {
        let categories = parse_categories(&json!([
            {"id":"1","statusCategory":{"key":"new"}},
            {"id":"3","statusCategory":{"key":"indeterminate"}},
            {"id":"10001","statusCategory":{"key":"indeterminate"}},
            {"id":"6","statusCategory":{"key":"done"}}
        ]));
        let columns = parse_columns(
            &json!({"columnConfig":{"columns":[
                {"name":"To Do","statuses":[{"id":"1"}]},
                {"name":"In Progress","statuses":[{"id":"3"}]},
                {"name":"In Review","statuses":[{"id":"10001"}]},
                {"name":"Empty","statuses":[]},
                {"name":"Done","statuses":[{"id":"6"},{"id":"5"}]}
            ]}}),
            &categories,
        );
        let names: Vec<_> = columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["To Do", "In Progress", "In Review", "Done"]);
        assert_eq!(columns[2].category, Status::InProgress);
        assert_eq!(columns[3].category, Status::Done);
        assert_eq!(columns[3].status_ids, ["6", "5"]);
        let priorities = parse_priorities(&json!([{"id":"1","name":"Blocker"},{"name":"x"}]));
        assert_eq!(
            priorities,
            [JiraPriority {
                id: "1".into(),
                name: "Blocker".into()
            }]
        );
    }

    #[test]
    fn edits_send_only_valid_given_fields() {
        let body = edit_fields(JiraEdit {
            summary: Some(" New ".into()),
            labels: Some(vec!["a".into(), "a".into(), " b ".into()]),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(body, json!({"fields":{"summary":"New","labels":["a","b"]}}));
        let body = edit_fields(JiraEdit {
            description: Some("h1. x".into()),
            priority_id: Some("3".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            body,
            json!({"fields":{"description":"h1. x","priority":{"id":"3"}}})
        );
        for bad in [
            JiraEdit::default(),
            JiraEdit {
                summary: Some(" ".into()),
                ..Default::default()
            },
            JiraEdit {
                labels: Some(vec!["two words".into()]),
                ..Default::default()
            },
            JiraEdit {
                priority_id: Some("../1".into()),
                ..Default::default()
            },
        ] {
            assert!(edit_fields(bad).is_err());
        }
    }

    #[test]
    fn time_tracking_is_read_and_worklogs_send_only_valid_values() {
        let tracking = parse_time_tracking(Some(&json!({
            "originalEstimate":"2d","remainingEstimate":"1d 3h","timeSpent":"5h",
            "originalEstimateSeconds":57600,"remainingEstimateSeconds":39600,
            "timeSpentSeconds":18000
        })));
        assert_eq!(tracking.remaining_estimate, "1d 3h");
        assert_eq!(tracking.time_spent_seconds, Some(18000));
        assert_eq!(
            parse_time_tracking(Some(&json!({}))),
            TimeTracking::default()
        );
        assert_eq!(parse_time_tracking(None), TimeTracking::default());

        assert_eq!(time_spent(" 1D  4h ").unwrap(), "1d 4h");
        assert_eq!(time_spent("1.5h").unwrap(), "1.5h");
        for bad in [
            "",
            "2",
            "h",
            "2x",
            "1.h",
            "1..5h",
            "0m",
            "2ğ",
            "1h 2h 3h 4h 5m",
            "-1h",
        ] {
            assert!(time_spent(bad).is_err(), "{bad}");
        }
        assert!(started("2026-11-30T09:15:00.000+0300").is_ok());
        assert!(started("2026-11-30T09:15:00.000-0500").is_ok());
        for bad in [
            "2026-11-30",
            "2026-11-30T09:15:00+03:00",
            "2026-11-30T09:15:00.000Z",
        ] {
            assert!(started(bad).is_err(), "{bad}");
        }
        let body = worklog_body(JiraWork {
            time_spent: "2h".into(),
            started: "2026-11-30T09:15:00.000+0300".into(),
            comment: "  ".into(),
        })
        .unwrap();
        assert_eq!(
            body,
            json!({"timeSpent":"2h","started":"2026-11-30T09:15:00.000+0300"})
        );
        let body = worklog_body(JiraWork {
            time_spent: "30m".into(),
            started: "2026-11-30T09:15:00.000+0300".into(),
            comment: " Review ".into(),
        })
        .unwrap();
        assert_eq!(body["comment"], "Review");
    }

    #[test]
    fn jira_errors_carry_its_messages() {
        let message = jira_error(
            StatusCode::BAD_REQUEST,
            br#"{"errorMessages":["You must specify a resolution"],"errors":{"labels":"bad"}}"#,
        );
        assert_eq!(
            message,
            "JIRA answered 400 Bad Request: You must specify a resolution; labels: bad"
        );
        assert_eq!(
            jira_error(StatusCode::UNAUTHORIZED, b""),
            "JIRA refused the token (401)"
        );
    }
}
