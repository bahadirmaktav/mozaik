//! JIRA Server/Data Center task import and explicit workflow updates.
//! The PAT stays in Mozaik's token file (`secrets.rs`) and is never serialized for the renderer.
use crate::{
    files::atomic_write,
    task_agents::Sessions,
    task_jira_markup::wiki_to_markdown,
    tasks::{Document, ImportedIssue, JiraIssue, Priority, Status, Tasks},
};
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::PathBuf, time::Duration};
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraTransition {
    id: String,
    name: String,
    to_status: String,
    category: Option<String>,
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
            return Err(match status {
                StatusCode::UNAUTHORIZED => "JIRA refused the token (401)".into(),
                StatusCode::FORBIDDEN => "The JIRA token lacks permission (403)".into(),
                StatusCode::TOO_MANY_REQUESTS => "JIRA rate-limited the request (429)".into(),
                _ => format!("JIRA answered {status}"),
            });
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
    if token.trim().is_empty() {
        return Err("Enter a JIRA personal access token".into());
    }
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

fn parse_issue(origin: &str, value: &Value) -> Option<ImportedIssue> {
    let key = issue_key(value.get("key")?.as_str()?).ok()?.to_owned();
    let fields = value.get("fields")?;
    let summary = fields.get("summary")?.as_str()?.to_owned();
    let description = fields
        .get("description")
        .and_then(Value::as_str)
        .map(wiki_to_markdown)
        .unwrap_or_default();
    Some(ImportedIssue {
        jira: JiraIssue {
            origin: origin.into(),
            url: format!("{origin}/browse/{key}"),
            key,
            status: None,
        },
        summary,
        description,
        status: status_category(fields),
        priority: priority(fields),
        labels: fields
            .get("labels")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|label| label.as_str().map(str::to_owned))
            .collect(),
    })
}

/// JIRA's priority by name, its default scheme and the older one; any other is Medium.
fn priority(fields: &Value) -> Priority {
    let name = fields
        .pointer("/priority/name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    match name.as_str() {
        "highest" | "high" | "blocker" | "critical" => Priority::High,
        "low" | "lowest" | "minor" | "trivial" => Priority::Low,
        _ => Priority::Medium,
    }
}

/// JIRA's status category as a Mozaik column.
fn status_category(fields: &Value) -> Status {
    match fields
        .pointer("/status/statusCategory/key")
        .and_then(Value::as_str)
    {
        Some("indeterminate") => Status::InProgress,
        Some("done") => Status::Done,
        _ => Status::Todo,
    }
}

const FIELDS: &str = "summary,description,status,priority,labels";
/// Known issues read one by one per import at most; the rest wait for the next one.
const MAX_CHECKED: usize = 100;

#[tauri::command]
pub async fn task_jira_import_assigned(
    app: tauri::AppHandle,
    state: tauri::State<'_, Jira>,
    tasks: tauri::State<'_, Tasks>,
) -> Result<Document, String> {
    let config = state.load()?.ok_or("JIRA is not configured")?;
    let api = Api::new(&config)?;
    let mut start = 0u64;
    let mut issues = Vec::new();
    loop {
        let page = api
            .get(
                &format!("/rest/agile/1.0/board/{}/issue", config.board_id),
                &[
                    (
                        "jql",
                        "assignee = currentUser() AND resolution = Unresolved".into(),
                    ),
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
    // Issues resolved or moved away since the last import are no longer in that search; each
    // known one that may still change is read by key. One that cannot be read (deleted, no
    // permission) keeps its task as it is.
    let found: HashSet<String> = issues.iter().map(|issue| issue.jira.key.clone()).collect();
    let snapshot = tasks.snapshot()?;
    for key in snapshot
        .jira_keys_to_check(&config.origin, &found)
        .into_iter()
        .take(MAX_CHECKED)
    {
        let Ok(key) = issue_key(&key) else { continue };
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
    // Agent work keeps its column: its Done goes through the agent's own checks and cleanup.
    let busy: HashSet<String> = app
        .state::<Sessions>()
        .list()?
        .into_iter()
        .map(|session| session.task_id)
        .collect();
    let (document, _) = tasks.update(|document| document.import_jira(issues, &busy))?;
    let _ = app.emit("tasks-changed", &document);
    Ok(document)
}

#[tauri::command]
pub async fn task_jira_transitions(
    state: tauri::State<'_, Jira>,
    issue_key_value: String,
) -> Result<Vec<JiraTransition>, String> {
    let key = issue_key(&issue_key_value)?;
    let config = state.load()?.ok_or("JIRA is not configured")?;
    let value = Api::new(&config)?
        .get(&format!("/rest/api/2/issue/{key}/transitions"), &[])
        .await?;
    Ok(value
        .get("transitions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| {
            Some(JiraTransition {
                id: item.get("id")?.as_str()?.into(),
                name: item.get("name")?.as_str()?.into(),
                to_status: item.pointer("/to/name")?.as_str()?.into(),
                category: item
                    .pointer("/to/statusCategory/key")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn task_jira_transition(
    app: tauri::AppHandle,
    state: tauri::State<'_, Jira>,
    tasks: tauri::State<'_, Tasks>,
    issue_key_value: String,
    transition_id: String,
    comment: Option<String>,
    worklog_minutes: Option<u64>,
) -> Result<(), String> {
    let key = issue_key(&issue_key_value)?;
    if transition_id.is_empty() || !transition_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Invalid JIRA transition".into());
    }
    let config = state.load()?.ok_or("JIRA is not configured")?;
    let api = Api::new(&config)?;
    api.post(
        &format!("/rest/api/2/issue/{key}/transitions"),
        json!({"transition":{"id":transition_id}}),
    )
    .await?;
    // The status the issue reached is the one last seen, so the next import keeps the
    // task's column. The transition is done even if this read fails.
    if let Ok(value) = api
        .get(
            &format!("/rest/api/2/issue/{key}"),
            &[("fields", "status".into())],
        )
        .await
        && let Some(fields) = value.get("fields")
    {
        let status = status_category(fields);
        if let Ok((document, _)) = tasks.update(|document| {
            document.record_jira_status(key, status);
            Ok(())
        }) {
            let _ = app.emit("tasks-changed", &document);
        }
    }
    if let Some(comment) = comment.filter(|comment| !comment.trim().is_empty()) {
        api.post(
            &format!("/rest/api/2/issue/{key}/comment"),
            json!({"body":comment}),
        )
        .await?;
    }
    if let Some(minutes) = worklog_minutes.filter(|minutes| *minutes > 0) {
        api.post(
            &format!("/rest/api/2/issue/{key}/worklog"),
            json!({"timeSpentSeconds":minutes.saturating_mul(60)}),
        )
        .await?;
    }
    Ok(())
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
    fn issues_take_summary_description_and_status_category() {
        let issue = parse_issue(
            "https://jira.example.com",
            &json!({"key":"MOZ-7","fields":{"summary":"Fix it","description":"h2. Why\n*now*",
                "labels":["backend",7,"ui"],
                "status":{"name":"In Review","statusCategory":{"key":"indeterminate"}}}}),
        )
        .unwrap();
        assert_eq!(issue.jira.url, "https://jira.example.com/browse/MOZ-7");
        assert_eq!(issue.summary, "Fix it");
        assert_eq!(issue.description, "## Why\n**now**");
        assert_eq!(issue.status, Status::InProgress);
        assert_eq!(issue.priority, Priority::Medium, "no priority field");
        assert_eq!(issue.labels, ["backend", "ui"]);
        for (name, expected) in [
            ("Highest", Priority::High),
            ("Critical", Priority::High),
            ("Major", Priority::Medium),
            ("Medium", Priority::Medium),
            ("Lowest", Priority::Low),
            ("Trivial", Priority::Low),
            ("P2 - Team", Priority::Medium),
        ] {
            let fields = json!({"priority":{"name":name}});
            assert_eq!(priority(&fields), expected, "{name}");
        }
        let bare = parse_issue(
            "https://j",
            &json!({"key":"A-1","fields":{"summary":"x","description":null}}),
        )
        .unwrap();
        assert_eq!((bare.description.as_str(), bare.status), ("", Status::Todo));
        assert!(
            parse_issue("https://j", &json!({"key":"../A","fields":{"summary":"x"}})).is_none()
        );
    }
}
