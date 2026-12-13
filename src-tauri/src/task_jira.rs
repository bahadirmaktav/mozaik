//! JIRA Server/Data Center: issues the user adds to the Tasks board (decision 040). Rust
//! searches the user's assigned issues, reads the one picked, and reads the added ones again
//! on Refresh. Optional workflow writes happen only when the user enables them in Tasks
//! settings and an agent starts or the user marks its task Done; nothing polls.
//! The PAT stays in Mozaik's token file (`secrets.rs`) and is never serialized for the renderer.
use crate::{
    files::atomic_write,
    task_jira_markup::wiki_to_markdown,
    tasks::{Document, ImportedIssue, JiraIssue, Priority, Status, Tasks},
};
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::PathBuf, time::Duration};
use tauri::{Emitter, Manager};

const SERVICE: &str = "mozaik.tasks.jira";
const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_QUERY: usize = 200;
const SEARCH_RESULTS: usize = 50;
const REFRESH_BATCH: usize = 100;

/// `tasks-jira.json`; the board ID an older Mozaik kept there is ignored.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default, rename_all = "camelCase")]
struct Config {
    origin: String,
    in_progress_status: Option<String>,
    /// Done has the session's agent write a report of the work, added as a comment, a work
    /// log entry or both (decision 047).
    done_comment: bool,
    done_worklog: bool,
    worklog_time: Option<String>,
    /// The one choice an older Mozaik kept; read once into the two above.
    #[serde(skip_serializing)]
    done_action: Option<DoneAction>,
}
impl Config {
    /// An older Mozaik's one Done choice becomes the same report choice.
    fn migrated(mut self) -> Self {
        match self.done_action.take() {
            Some(DoneAction::Comment) => self.done_comment = true,
            Some(DoneAction::Worklog) => self.done_worklog = true,
            Some(DoneAction::None) | None => {}
        }
        self
    }
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum DoneAction {
    None,
    Comment,
    Worklog,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraSettings {
    origin: Option<String>,
    has_token: bool,
    in_progress_status: Option<String>,
    done_comment: bool,
    done_worklog: bool,
    worklog_time: Option<String>,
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
            Ok(bytes) => serde_json::from_slice::<Config>(&bytes)
                .map(|config| Some(config.migrated()))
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

/// A query that looks like an issue key (`MOZ-12`, any case), as JIRA writes it.
fn key_query(query: &str) -> Option<String> {
    let (project, number) = query.trim().rsplit_once('-')?;
    let valid = !project.is_empty()
        && project.len() <= 64
        && project.chars().next()?.is_ascii_alphabetic()
        && project
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !number.is_empty()
        && number.len() <= 12
        && number.chars().all(|c| c.is_ascii_digit());
    valid.then(|| format!("{}-{number}", project.to_ascii_uppercase()))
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
    async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, String> {
        let mut url =
            Url::parse(&format!("{}{path}", self.origin)).map_err(|error| error.to_string())?;
        url.query_pairs_mut()
            .extend_pairs(query.iter().map(|(key, value)| (*key, value.as_str())));
        let mut response = self
            .client
            .get(url)
            .bearer_auth(&self.token)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|error| error.to_string())?;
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
    async fn post(
        &self,
        path: &str,
        query: &[(&str, String)],
        body: Value,
    ) -> Result<Value, String> {
        let mut url =
            Url::parse(&format!("{}{path}", self.origin)).map_err(|error| error.to_string())?;
        url.query_pairs_mut()
            .extend_pairs(query.iter().map(|(key, value)| (*key, value.as_str())));
        let response = self
            .client
            .post(url)
            .bearer_auth(&self.token)
            .header("Accept", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        if status.is_redirection() {
            return Err("JIRA redirected to another origin; enter that origin directly".into());
        }
        let bytes = response.bytes().await.map_err(|error| error.to_string())?;
        if bytes.len() > MAX_BODY {
            return Err("JIRA's response is too large".into());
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
    /// One page of a JQL search: its issues as JIRA returned them.
    async fn search(&self, jql: &str, fields: &str, max: usize) -> Result<Vec<Value>, String> {
        let page = self
            .get(
                "/rest/api/2/search",
                &[
                    ("jql", jql.into()),
                    ("fields", fields.into()),
                    ("maxResults", max.to_string()),
                ],
            )
            .await?;
        Ok(page
            .get("issues")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default())
    }
}

/// A failed request's message, with JIRA's own reasons.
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
        Ok(match config {
            Some(config) => workflow_settings(&config, token(&config.origin).is_ok()),
            None => JiraSettings {
                origin: None,
                has_token: false,
                in_progress_status: None,
                done_comment: false,
                done_worklog: false,
                worklog_time: None,
            },
        })
    })
    .await
}

#[tauri::command]
pub async fn task_jira_connect(
    state: tauri::State<'_, Jira>,
    origin: String,
    token: String,
) -> Result<JiraSettings, String> {
    let origin = valid_origin(&origin)?;
    // An empty token reconnects with the one kept for this server.
    let token = if token.trim().is_empty() {
        self::token(&origin).map_err(|_| "Enter a JIRA personal access token".to_owned())?
    } else {
        token
    };
    let api = Api::with_token(&origin, token.clone())?;
    api.get("/rest/api/2/myself", &[]).await?;
    crate::secrets::set(SERVICE, &origin, &token)?;
    let previous = state.load()?.unwrap_or_default();
    let config = Config {
        origin: origin.clone(),
        ..previous
    };
    state.save(&config)?;
    Ok(workflow_settings(&config, true))
}

fn workflow_settings(config: &Config, has_token: bool) -> JiraSettings {
    JiraSettings {
        origin: Some(config.origin.clone()),
        has_token,
        in_progress_status: config.in_progress_status.clone(),
        done_comment: config.done_comment,
        done_worklog: config.done_worklog,
        worklog_time: config.worklog_time.clone(),
    }
}

fn valid_worklog(value: &str) -> bool {
    let mut parts = value.split_whitespace().peekable();
    if parts.peek().is_none() {
        return false;
    }
    parts.all(|part| {
        part.is_ascii()
            && part.len() >= 2
            && part[..part.len() - 1].chars().all(|c| c.is_ascii_digit())
            && matches!(part.as_bytes().last(), Some(b'w' | b'd' | b'h' | b'm'))
    })
}

#[tauri::command]
pub async fn task_jira_set_workflow(
    state: tauri::State<'_, Jira>,
    in_progress_status: Option<String>,
    done_comment: bool,
    done_worklog: bool,
    worklog_time: Option<String>,
) -> Result<JiraSettings, String> {
    let mut config = state.load()?.ok_or("Connect JIRA first")?;
    let status = in_progress_status
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if status
        .as_ref()
        .is_some_and(|value| value.chars().count() > 100 || value.chars().any(char::is_control))
    {
        return Err("The JIRA In Progress status must be at most 100 characters".into());
    }
    let time = worklog_time
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if done_worklog && !time.as_deref().is_some_and(valid_worklog) {
        return Err("Enter a JIRA worklog duration such as 1h 30m".into());
    }
    config.in_progress_status = status;
    config.done_comment = done_comment;
    config.done_worklog = done_worklog;
    config.worklog_time = time;
    state.save(&config)?;
    Ok(workflow_settings(&config, token(&config.origin).is_ok()))
}

/// JIRA's status names in JIRA's order, each once (several workflows reuse one).
fn parse_statuses(value: &Value) -> Vec<String> {
    let mut statuses: Vec<String> = Vec::new();
    for status in value.as_array().into_iter().flatten() {
        let name = text(status, "/name").trim().to_owned();
        if !name.is_empty()
            && !statuses
                .iter()
                .any(|known| known.eq_ignore_ascii_case(&name))
        {
            statuses.push(name);
        }
    }
    statuses
}

/// The statuses Settings offers for "When agent work starts": read when Settings shows the
/// connected JIRA section, never otherwise.
#[tauri::command]
pub async fn task_jira_statuses(state: tauri::State<'_, Jira>) -> Result<Vec<String>, String> {
    let config = state.load()?.ok_or("Connect JIRA first")?;
    let api = Api::new(&config)?;
    Ok(parse_statuses(&api.get("/rest/api/2/status", &[]).await?))
}

/// If enabled, moves the issue through a transition whose destination has the configured
/// status name (or whose transition ID was entered). Re-reads the current status first so a
/// follow-up turn does not attempt the same transition again.
pub async fn move_to_in_progress(app: &tauri::AppHandle, task_id: &str) -> Result<(), String> {
    let Some(config) = app.state::<Jira>().load()? else {
        return Ok(());
    };
    let Some(wanted) = config.in_progress_status.as_deref() else {
        return Ok(());
    };
    let task = app
        .state::<Tasks>()
        .snapshot()?
        .tasks
        .into_iter()
        .find(|task| task.id == task_id)
        .ok_or("That task no longer exists")?;
    let Some(jira) = task.jira else { return Ok(()) };
    let key = issue_key(&jira.key)?;
    let api = Api::new(&config)?;
    let issue = api
        .get(
            &format!("/rest/api/2/issue/{key}"),
            &[("fields", "status".into())],
        )
        .await?;
    if text(&issue, "/fields/status/name").eq_ignore_ascii_case(wanted) {
        return Ok(());
    }
    let transitions = api
        .get(&format!("/rest/api/2/issue/{key}/transitions"), &[])
        .await?;
    let transition = transitions
        .get("transitions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|transition| {
            text(transition, "/id") == wanted
                || text(transition, "/to/name").eq_ignore_ascii_case(wanted)
        })
        .ok_or_else(|| format!("JIRA offers no transition to {wanted:?} for {key}"))?;
    let id = text(transition, "/id");
    api.post(
        &format!("/rest/api/2/issue/{key}/transitions"),
        &[],
        serde_json::json!({"transition":{"id":id}}),
    )
    .await?;
    Ok(())
}

/// What Done adds to a JIRA task's issue, as Tasks settings say.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Report {
    pub comment: bool,
    pub worklog: bool,
}

impl Report {
    /// How the agent is told what it writes.
    pub fn what(self) -> &'static str {
        match (self.comment, self.worklog) {
            (true, true) => "a comment (also used as the description of a work log entry)",
            (false, true) => "the description of a work log entry",
            _ => "a comment",
        }
    }
}

/// The report Done asks of a JIRA task's agent, or `None` when settings ask for none (or
/// JIRA is not set up).
pub fn report_wanted(app: &tauri::AppHandle) -> Option<Report> {
    let config = app.state::<Jira>().load().ok().flatten()?;
    (config.done_comment || config.done_worklog).then_some(Report {
        comment: config.done_comment,
        worklog: config.done_worklog,
    })
}

/// Adds the report the session's agent wrote on Done (decision 047): as a comment, a work log
/// entry with the set time, or both, as Tasks settings say when it is sent. Returns what was
/// added, for the session's messages.
pub async fn send_report(
    app: &tauri::AppHandle,
    key: &str,
    text: &str,
) -> Result<&'static str, String> {
    let config = app.state::<Jira>().load()?.ok_or("Connect JIRA first")?;
    let key = issue_key(key)?;
    let text = text.trim();
    if text.is_empty() {
        return Err("The agent wrote no report to send to JIRA".into());
    }
    let api = Api::new(&config)?;
    if config.done_worklog {
        config
            .worklog_time
            .as_deref()
            .filter(|value| valid_worklog(value))
            .ok_or("Set a valid JIRA worklog duration in Tasks settings")?;
    }
    if config.done_comment {
        api.post(
            &format!("/rest/api/2/issue/{key}/comment"),
            &[],
            serde_json::json!({"body":text}),
        )
        .await?;
    }
    if config.done_worklog {
        let time = config.worklog_time.as_deref().unwrap_or_default();
        api.post(
            &format!("/rest/api/2/issue/{key}/worklog"),
            &[("adjustEstimate", "auto".into())],
            serde_json::json!({"timeSpent":time,"comment":text}),
        )
        .await?;
    }
    Ok(match (config.done_comment, config.done_worklog) {
        (true, true) => "a comment and a work log entry",
        (false, true) => "a work log entry",
        (true, false) => "a comment",
        (false, false) => "nothing (Tasks settings ask for no report now)",
    })
}

/// A string or number field as text; anything else is empty.
fn text(value: &Value, pointer: &str) -> String {
    match value.pointer(pointer) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

/// A JIRA priority's level by its name: JIRA's default scheme (Highest … Lowest) and the older
/// one (Blocker … Trivial); other names are Medium (the name itself stays shown).
fn priority(name: &str) -> Priority {
    match name.trim().to_ascii_lowercase().as_str() {
        "highest" | "blocker" | "high" | "critical" => Priority::High,
        "low" | "minor" | "lowest" | "trivial" => Priority::Low,
        _ => Priority::Medium,
    }
}

fn labels(fields: &Value) -> Vec<String> {
    fields
        .get("labels")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|label| label.as_str().map(str::to_owned))
        .collect()
}

fn parse_issue(origin: &str, value: &Value) -> Option<ImportedIssue> {
    let key = issue_key(value.get("key")?.as_str()?).ok()?.to_owned();
    let fields = value.get("fields")?;
    let summary = fields.get("summary")?.as_str()?.to_owned();
    let wiki = fields
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let priority_name = text(fields, "/priority/name");
    Some(ImportedIssue {
        priority: priority(&priority_name),
        jira: JiraIssue {
            origin: origin.into(),
            url: format!("{origin}/browse/{key}"),
            key,
            description_markdown: wiki_to_markdown(wiki),
            status_name: text(fields, "/status/name"),
            priority_name,
            updated: text(fields, "/updated"),
            missing: false,
        },
        summary,
        labels: labels(fields),
    })
}

/// An issue in the add dialog's search results.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraSearchResult {
    key: String,
    summary: String,
    status_name: String,
    priority_name: String,
    labels: Vec<String>,
}

fn parse_result(value: &Value) -> Option<JiraSearchResult> {
    let key = issue_key(value.get("key")?.as_str()?).ok()?.to_owned();
    let fields = value.get("fields")?;
    Some(JiraSearchResult {
        key,
        summary: fields.get("summary")?.as_str()?.to_owned(),
        status_name: text(fields, "/status/name"),
        priority_name: text(fields, "/priority/name"),
        labels: labels(fields),
    })
}

const FIELDS: &str = "summary,description,status,priority,labels,updated";
const SEARCH_FIELDS: &str = "summary,status,priority,labels";
/// The issues the user can add: assigned to them and still open.
const ASSIGNED: &str = "assignee = currentUser() AND resolution = Unresolved";

/// A JQL string literal. Text search's own special characters are spaces, so a typed `(` or
/// `-` searches as a word break rather than failing the query.
fn jql_text(query: &str) -> String {
    let words: String = query
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if "+-&|!(){}[]^~*?\\:\"'/".contains(c) {
                ' '
            } else {
                c
            }
        })
        .collect();
    format!(
        "\"{}\"",
        words.split_whitespace().collect::<Vec<_>>().join(" ")
    )
}

/// The JQL for a search of the user's open issues: everything for an empty query, otherwise
/// a text search.
fn search_jql(query: &str) -> String {
    let query = query.trim();
    if jql_text(query) == "\"\"" {
        format!("{ASSIGNED} ORDER BY updated DESC")
    } else {
        format!(
            "{ASSIGNED} AND text ~ {} ORDER BY updated DESC",
            jql_text(query)
        )
    }
}

/// Searches the user's open assigned issues for the add dialog; a query shaped like an issue
/// key also finds that issue. Only on the user's typing; nothing is stored.
#[tauri::command]
pub async fn task_jira_search(
    state: tauri::State<'_, Jira>,
    query: String,
) -> Result<Vec<JiraSearchResult>, String> {
    if query.chars().count() > MAX_QUERY {
        return Err(format!("Search for at most {MAX_QUERY} characters"));
    }
    let config = state.load()?.ok_or("JIRA is not connected")?;
    let api = Api::new(&config)?;
    let mut results = Vec::new();
    // JIRA refuses a JQL key that does not exist, so the key is asked on its own and a
    // refusal only means no such issue.
    if let Some(key) = key_query(&query)
        && let Ok(issues) = api
            .search(
                &format!("{ASSIGNED} AND issuekey = \"{key}\""),
                SEARCH_FIELDS,
                1,
            )
            .await
    {
        results.extend(issues.iter().filter_map(parse_result));
    }
    let issues = api
        .search(&search_jql(&query), SEARCH_FIELDS, SEARCH_RESULTS)
        .await?;
    for result in issues.iter().filter_map(parse_result) {
        if !results.iter().any(|known| known.key == result.key) {
            results.push(result);
        }
    }
    Ok(results)
}

fn save<T>(
    app: &tauri::AppHandle,
    tasks: &Tasks,
    change: impl FnOnce(&mut Document) -> Result<T, String>,
) -> Result<Document, String> {
    let (document, _) = tasks.update(change)?;
    let _ = app.emit("tasks-changed", &document);
    Ok(document)
}

/// Adds the issue the user picked to the board, at the end of `status`.
#[tauri::command]
pub async fn task_jira_add(
    app: tauri::AppHandle,
    key: String,
    status: Status,
) -> Result<Document, String> {
    add_issue(&app, &key, status).await
}

pub async fn add_issue(
    app: &tauri::AppHandle,
    key: &str,
    status: Status,
) -> Result<Document, String> {
    let key = issue_key(key)?.to_owned();
    let config = app.state::<Jira>().load()?.ok_or("JIRA is not connected")?;
    let api = Api::new(&config)?;
    let value = api
        .get(
            &format!("/rest/api/2/issue/{key}"),
            &[("fields", FIELDS.into())],
        )
        .await?;
    let issue = parse_issue(&config.origin, &value)
        .ok_or_else(|| format!("JIRA's answer for {key} is incomplete"))?;
    let tasks = app.state::<Tasks>().inner().clone();
    let app = app.clone();
    crate::directory::blocking(move || {
        save(&app, &tasks, move |document| {
            document.add_jira_issue(issue, status)
        })
    })
    .await
}

/// Reads the issues on the board again: on the user's Refresh, or when the panel opens with
/// JIRA tasks. An issue JIRA no longer returns is marked missing; nothing is removed.
#[tauri::command]
pub async fn task_jira_refresh(
    app: tauri::AppHandle,
    state: tauri::State<'_, Jira>,
    tasks: tauri::State<'_, Tasks>,
) -> Result<Document, String> {
    let config = state.load()?.ok_or("JIRA is not connected")?;
    let keys: Vec<String> = tasks
        .snapshot()?
        .jira_keys(&config.origin)
        .into_iter()
        .filter(|key| issue_key(key).is_ok())
        .collect();
    if keys.is_empty() {
        return tasks.snapshot();
    }
    let api = Api::new(&config)?;
    let mut issues = Vec::new();
    for batch in keys.chunks(REFRESH_BATCH) {
        let list: Vec<String> = batch.iter().map(|key| format!("\"{key}\"")).collect();
        // A key JIRA no longer knows fails the whole query; then each is read on its own.
        let jql = format!("issuekey in ({})", list.join(","));
        match api.search(&jql, FIELDS, batch.len()).await {
            Ok(values) => issues.extend(
                values
                    .iter()
                    .filter_map(|value| parse_issue(&config.origin, value)),
            ),
            Err(_) => {
                for key in batch {
                    if let Ok(value) = api
                        .get(
                            &format!("/rest/api/2/issue/{key}"),
                            &[("fields", FIELDS.into())],
                        )
                        .await
                        && let Some(issue) = parse_issue(&config.origin, &value)
                    {
                        issues.push(issue);
                    }
                }
            }
        }
    }
    let tasks = tasks.inner().clone();
    let origin = config.origin;
    crate::directory::blocking(move || {
        save(&app, &tasks, move |document| {
            document.refresh_jira_issues(&origin, &keys, issues);
            Ok(())
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn jira_origins_and_issue_keys_reject_credentials_and_path_tricks() {
        assert_eq!(
            valid_origin("https://jira.example.com/").unwrap(),
            "https://jira.example.com"
        );
        assert!(valid_origin("https://user:token@jira.example.com").is_err());
        assert_eq!(issue_key("MOZ-123").unwrap(), "MOZ-123");
        assert!(issue_key("../MOZ-1").is_err());
        assert_eq!(key_query(" moz-12 ").as_deref(), Some("MOZ-12"));
        for not_a_key in ["MOZ", "12-3", "MOZ-", "MOZ-1a", "fix the-bug", "A\"-1"] {
            assert_eq!(key_query(not_a_key), None, "{not_a_key}");
        }
    }

    #[test]
    fn issues_keep_jira_fields_with_markdown_and_a_priority_level() {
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
        assert_eq!(issue.jira.description_markdown, "## Why\n**now**");
        assert_eq!(issue.jira.status_name, "In Review");
        assert_eq!(issue.jira.priority_name, "Critical");
        assert_eq!(issue.priority, Priority::High);
        assert_eq!(issue.jira.updated, "2026-11-30T10:00:00.000+0000");
        assert_eq!(issue.labels, ["backend", "ui"]);
        let bare = parse_issue(
            "https://j",
            &json!({"key":"A-1","fields":{"summary":"x","description":null}}),
        )
        .unwrap();
        assert_eq!(bare.jira.description_markdown, "");
        assert_eq!(bare.priority, Priority::Medium);
        assert!(
            parse_issue("https://j", &json!({"key":"../A","fields":{"summary":"x"}})).is_none()
        );
        assert_eq!(priority(" Trivial "), Priority::Low);
        assert_eq!(priority("Major"), Priority::Medium);
    }

    #[test]
    fn searches_quote_the_users_text_and_keep_to_their_open_issues() {
        assert_eq!(
            search_jql("  "),
            "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC"
        );
        assert_eq!(
            search_jql("login \"bug\" (crash) OR x = y"),
            "assignee = currentUser() AND resolution = Unresolved AND text ~ \"login bug crash OR x = y\" ORDER BY updated DESC"
        );
        assert_eq!(
            search_jql("\\\"\""),
            "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC"
        );
        let result = parse_result(&json!({"key":"MOZ-1","fields":{"summary":"One",
            "status":{"name":"Open"},"priority":{"name":"High"},"labels":["a"]}}))
        .unwrap();
        assert_eq!(
            result,
            JiraSearchResult {
                key: "MOZ-1".into(),
                summary: "One".into(),
                status_name: "Open".into(),
                priority_name: "High".into(),
                labels: vec!["a".into()],
            }
        );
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

    #[test]
    fn old_connections_default_to_no_workflow_writes_and_worklog_times_are_strict() {
        let config: Config =
            serde_json::from_value(json!({"origin":"https://jira.example.com"})).unwrap();
        assert!(!config.done_comment && !config.done_worklog);
        assert_eq!(config.in_progress_status, None);
        // The one choice an older Mozaik kept becomes the same report, and is not written.
        for (old, comment, worklog) in [
            ("comment", true, false),
            ("worklog", false, true),
            ("none", false, false),
        ] {
            let config = serde_json::from_value::<Config>(
                json!({"origin":"https://jira.example.com","doneAction":old}),
            )
            .unwrap()
            .migrated();
            assert_eq!(
                (config.done_comment, config.done_worklog),
                (comment, worklog)
            );
            assert!(
                serde_json::to_value(&config)
                    .unwrap()
                    .get("doneAction")
                    .is_none()
            );
        }
        for valid in ["1m", "2h", "1h 30m", "2d 4h"] {
            assert!(valid_worklog(valid), "{valid}");
        }
        for invalid in ["", "1", "1 hour", "-1h", "1.5h", "1x", "1h 💥"] {
            assert!(!valid_worklog(invalid), "{invalid}");
        }
    }

    #[test]
    fn statuses_are_listed_once_in_jiras_order() {
        assert_eq!(
            parse_statuses(&json!([
                {"name":"Done","statusCategory":{"key":"done"}},
                {"name":"To Do","statusCategory":{"key":"new"}},
                {"name":"In Progress","statusCategory":{"key":"indeterminate"}},
                {"name":"in progress","statusCategory":{"key":"indeterminate"}},
                {"name":"Code Review","statusCategory":{"key":"indeterminate"}},
                {"name":" "}
            ])),
            ["Done", "To Do", "In Progress", "Code Review"]
        );
    }
}
