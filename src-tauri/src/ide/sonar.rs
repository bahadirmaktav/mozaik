//! SonarQube (`docs/decisions/028-sonarqube.md`): the issues and Quality Gate of an analysis
//! that CI made, read from the server the user entered, only when the user connects or
//! refreshes. Every request is a GET; Mozaik changes nothing on the server, sends it no code
//! and runs no scanner. The token stays in Mozaik's token file (`secrets.rs`) and only goes to
//! the server it was entered for.

use crate::files::atomic_write;
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
    time::Duration,
};
use tauri::Manager;

/// The issue search returns at most 10 000 results (`p × ps`); past that the result says so.
const PAGE_SIZE: usize = 500;
const MAX_ISSUES: usize = 10_000;
/// A larger answer is not a SonarQube answer Mozaik needs.
const MAX_BODY: usize = 32 * 1024 * 1024;
const MAX_PROPERTIES: u64 = 1024 * 1024;
const SERVICE: &str = "Mozaik SonarQube";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Binding {
    url: String,
    project_key: String,
}

/// What the project's own `sonar-project.properties` says. Mozaik never writes it; a token in
/// it is never read, only noticed so the user can remove and revoke it.
#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Properties {
    file: Option<String>,
    host_url: Option<String>,
    project_key: Option<String>,
    base_dir: Option<String>,
    has_token: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    binding: Option<Binding>,
    has_token: bool,
    /// The address is `http://`: the token would travel unencrypted.
    insecure: bool,
    properties: Properties,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Target {
    #[serde(rename_all = "camelCase")]
    PullRequest {
        key: String,
        title: String,
        branch: String,
        url: Option<String>,
    },
    Branch {
        name: String,
    },
    /// The main branch; its name is unknown when the server has no branch list.
    Main {
        name: Option<String>,
    },
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    start_line: u32,
    end_line: u32,
    start_offset: u32,
    end_offset: u32,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    key: String,
    rule: String,
    /// 1 error, 2 warning, 3 information, as the IDE's other problems.
    severity: u8,
    /// SonarQube's own severity, kept as it was.
    level: String,
    kind: Option<String>,
    message: String,
    /// The local file; `None` when the issue's file cannot be placed in the project.
    path: Option<String>,
    /// The file as SonarQube names it, relative to the analyzed folder.
    relative: String,
    /// Lines from 1, offsets in UTF-16 code units; `None` for an issue on a whole file.
    range: Option<Range>,
    effort: Option<String>,
    created: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Condition {
    metric: String,
    comparator: Option<String>,
    threshold: Option<String>,
    actual: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QualityGate {
    /// `OK`, `WARN`, `ERROR` or `NONE`.
    status: String,
    /// The conditions that are not met.
    failing: Vec<Condition>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    target: Target,
    /// The commit the analysis read, when the server knows it.
    revision: Option<String>,
    analysis_date: Option<String>,
    quality_gate: Option<QualityGate>,
    issues: Vec<Issue>,
    total: usize,
    truncated: bool,
    /// Issues whose file is outside the project or unnamed.
    skipped: usize,
    /// The requests made and what went wrong, for Output → SonarQube (never the token).
    log: Vec<String>,
}

// ---- Validation ------------------------------------------------------------------------------

/// The server's address as Mozaik keeps it: `http(s)://host[:port][/context]`, no trailing
/// slash, no user, query or fragment.
fn server_url(text: &str) -> Result<String, String> {
    let url = Url::parse(text.trim())
        .map_err(|_| "Enter the server's address, as https://sonar.example.com".to_owned())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("The server's address must start with https:// or http://".into());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("The server's address has no host".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Leave the user name out of the address; the token signs in".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("The server's address must not have a query or a fragment".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}
fn project_key(text: &str) -> Result<String, String> {
    let key = text.trim();
    if key.is_empty() || key.len() > 400 {
        return Err("Enter the project key (1–400 characters)".into());
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err("A project key has only letters, digits, '-', '_', '.' and ':'".into());
    }
    Ok(key.to_owned())
}
fn token(text: &str) -> Result<String, String> {
    let token = text.trim();
    if token.is_empty()
        || token.len() > 512
        || token.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("The token is not valid: paste it as SonarQube showed it".into());
    }
    Ok(token.to_owned())
}
fn branch_name(text: &str) -> Option<String> {
    let name = text.trim();
    (!name.is_empty() && name.len() <= 255 && !name.chars().any(char::is_control) && name != "HEAD")
        .then(|| name.to_owned())
}

// ---- Stored bindings and the token -----------------------------------------------------------

static LOCK: Mutex<()> = Mutex::new(());
fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}
fn stored_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("sonar.json"))
}
fn stored(path: &Path) -> Result<BTreeMap<String, Binding>, String> {
    let Ok(bytes) = fs::read(path) else {
        return Ok(BTreeMap::new());
    };
    serde_json::from_slice(&bytes).map_err(|_| {
        format!(
            "The SonarQube connections file is damaged and was left unchanged: {}",
            path.display()
        )
    })
}
fn save(path: &Path, all: &BTreeMap<String, Binding>) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("Invalid settings directory")?)
        .map_err(|e| e.to_string())?;
    atomic_write(
        path,
        &serde_json::to_vec_pretty(all).map_err(|e| e.to_string())?,
    )
}
fn binding_of(app: &tauri::AppHandle, root: &Path) -> Result<Option<Binding>, String> {
    let _guard = lock();
    Ok(stored(&stored_path(app)?)?.remove(&crate::ide::project::display(root)))
}

fn stored_token(url: &str) -> Result<Option<String>, String> {
    crate::secrets::get(SERVICE, url)
}
fn store_token(url: &str, token: &str) -> Result<(), String> {
    crate::secrets::set(SERVICE, url, token)
}
fn forget_token(url: &str) -> Result<(), String> {
    crate::secrets::remove(SERVICE, url)
}

// ---- sonar-project.properties ----------------------------------------------------------------

/// The keys of a Java properties text (comments, `=`, `:` or blank separators, continued
/// lines and the usual escapes); later keys win, as in Java.
fn parse_properties(text: &str) -> BTreeMap<String, String> {
    let mut all = BTreeMap::new();
    let mut logical = String::new();
    for raw in text.lines() {
        // Leading blanks of a continued line are dropped too.
        let line = raw.trim_start();
        if logical.is_empty() && (line.is_empty() || line.starts_with('#') || line.starts_with('!'))
        {
            continue;
        }
        // An odd number of trailing backslashes continues the line.
        let trailing = line.chars().rev().take_while(|&c| c == '\\').count();
        if trailing % 2 == 1 {
            logical.push_str(&line[..line.len() - 1]);
            continue;
        }
        logical.push_str(line);
        let entry = std::mem::take(&mut logical);
        let (key, value) = split_property(&entry);
        if !key.is_empty() {
            all.insert(key, value);
        }
    }
    all
}
fn split_property(entry: &str) -> (String, String) {
    let mut key = String::new();
    let mut chars = entry.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                if let Some(next) = chars.next() {
                    key.push(unescape(next));
                }
            }
            '=' | ':' => break,
            c if c.is_whitespace() => {
                while chars.peek().is_some_and(|c| c.is_whitespace()) {
                    chars.next();
                }
                if matches!(chars.peek(), Some('=' | ':')) {
                    chars.next();
                }
                break;
            }
            c => key.push(c),
        }
    }
    let rest: String = chars.collect();
    let mut value = String::new();
    let mut chars = rest.trim_start().chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                value.push(unescape(next));
            }
        } else {
            value.push(c);
        }
    }
    (key, value.trim_end().to_owned())
}
fn unescape(c: char) -> char {
    match c {
        't' => '\t',
        'n' => '\n',
        'r' => '\r',
        'f' => '\u{c}',
        c => c,
    }
}
/// A folder the properties name, inside the project; `None` for anything else.
fn inside(root: &Path, relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative.trim());
    if relative.trim().is_empty() {
        return None;
    }
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    let mut clean = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::ParentDir => {
                if !clean.pop() {
                    return None;
                }
            }
            Component::CurDir => {}
            other => clean.push(other),
        }
    }
    clean.starts_with(root).then_some(clean)
}
fn properties(root: &Path) -> Properties {
    let file = root.join("sonar-project.properties");
    let readable = fs::metadata(&file).is_ok_and(|m| m.is_file() && m.len() <= MAX_PROPERTIES);
    let Some(bytes) = readable.then(|| fs::read(&file).ok()).flatten() else {
        return Properties::default();
    };
    let all = parse_properties(&String::from_utf8_lossy(&bytes));
    let value = |key: &str| all.get(key).filter(|v| !v.is_empty()).cloned();
    Properties {
        file: Some(crate::ide::project::display(&file)),
        host_url: value("sonar.host.url"),
        project_key: value("sonar.projectKey"),
        base_dir: value("sonar.projectBaseDir")
            .and_then(|dir| inside(root, &dir))
            .map(|dir| crate::ide::project::display(&dir)),
        has_token: value("sonar.token").is_some() || value("sonar.login").is_some(),
    }
}
fn base_dir(root: &Path) -> PathBuf {
    properties(root)
        .base_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| root.to_path_buf())
}

// ---- The server ------------------------------------------------------------------------------

struct Server {
    base: String,
    token: String,
    client: reqwest::Client,
}
#[derive(Debug)]
enum Failure {
    /// The server answered with an error status and its message.
    Status(StatusCode, String),
    Other(String),
}
impl Failure {
    fn text(&self) -> String {
        match self {
            Failure::Status(StatusCode::UNAUTHORIZED, _) => {
                "SonarQube refused the token (401). Create a user token under My Account → Security"
                    .into()
            }
            Failure::Status(StatusCode::FORBIDDEN, _) => {
                "The token may not read this project (403). Ask for Browse permission on it".into()
            }
            Failure::Status(status, message) if message.is_empty() => {
                format!("SonarQube answered {status}")
            }
            Failure::Status(status, message) => format!("SonarQube answered {status}: {message}"),
            Failure::Other(message) => message.clone(),
        }
    }
}
fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}
fn reach(error: &reqwest::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        text = format!("{text}: {inner}");
        source = inner.source();
    }
    if error.is_timeout() {
        format!("SonarQube did not answer in time ({text})")
    } else {
        format!("SonarQube could not be reached ({text})")
    }
}
impl Server {
    fn new(base: &str, token: &str) -> Result<Self, String> {
        let origin = Url::parse(base).map_err(|e| e.to_string())?;
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            // A redirect may stay on the server (a context path); another host never gets the
            // token: the user enters that address instead.
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() >= 5 {
                    attempt.error("too many redirects")
                } else if same_origin(attempt.url(), &origin) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .user_agent(concat!("Mozaik/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            base: base.to_owned(),
            token: token.to_owned(),
            client,
        })
    }
    async fn get(
        &self,
        path: &str,
        query: &[(&str, &str)],
        log: &mut Vec<String>,
    ) -> Result<Value, Failure> {
        let mut url = Url::parse(&format!("{}/{path}", self.base))
            .map_err(|e| Failure::Other(e.to_string()))?;
        url.query_pairs_mut().extend_pairs(query);
        log.push(format!(
            "GET {}{}",
            url.path(),
            url.query().map(|q| format!("?{q}")).unwrap_or_default()
        ));
        let mut response = self
            .client
            .get(url)
            .bearer_auth(&self.token)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| Failure::Other(reach(&e)))?;
        let status = response.status();
        if status.is_redirection() {
            let to = response
                .headers()
                .get("location")
                .and_then(|l| l.to_str().ok())
                .unwrap_or("another address");
            return Err(Failure::Other(format!(
                "SonarQube redirected to {to}; enter that address as the server instead"
            )));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| Failure::Other(reach(&e)))?
        {
            if body.len() + chunk.len() > MAX_BODY {
                return Err(Failure::Other("SonarQube's answer is too large".into()));
            }
            body.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            let message = serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|v| {
                    let errors = v.get("errors")?.as_array()?;
                    Some(
                        errors
                            .iter()
                            .filter_map(|e| e.get("msg")?.as_str())
                            .collect::<Vec<_>>()
                            .join("; "),
                    )
                })
                .unwrap_or_default();
            log.push(format!("  → {status} {message}"));
            return Err(Failure::Status(status, message));
        }
        serde_json::from_slice(&body).map_err(|_| {
            Failure::Other("The answer is not SonarQube's: check the server's address".into())
        })
    }
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key)?.as_str().map(str::to_owned)
}
fn commit(value: &Value) -> Option<String> {
    text(value.get("commit")?, "sha")
}

/// The token and the project: what Connect checks before anything is kept.
async fn check(server: &Server, key: &str, log: &mut Vec<String>) -> Result<(), String> {
    let valid = server
        .get("api/authentication/validate", &[], log)
        .await
        .map_err(|f| f.text())?;
    if valid.get("valid").and_then(Value::as_bool) != Some(true) {
        return Err(
            "SonarQube refused the token. Create a user token under My Account → Security".into(),
        );
    }
    match server
        .get("api/components/show", &[("component", key)], log)
        .await
    {
        Ok(_) => Ok(()),
        Err(Failure::Status(StatusCode::NOT_FOUND, _)) => Err(format!(
            "SonarQube has no project {key}, or the token may not see it"
        )),
        Err(failure) => Err(failure.text()),
    }
}

/// The analysis to show: the pull request (merge request) of the local branch, that branch,
/// else the main branch. With `main_only` the main branch.
async fn target(
    server: &Server,
    key: &str,
    branch: Option<&str>,
    main_only: bool,
    log: &mut Vec<String>,
) -> (Target, Option<String>, Option<String>) {
    if let (Some(branch), false) = (branch, main_only)
        && let Ok(list) = server
            .get("api/project_pull_requests/list", &[("project", key)], log)
            .await
    {
        let latest = list
            .get("pullRequests")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|pr| text(pr, "branch").as_deref() == Some(branch))
            .max_by_key(|pr| text(pr, "analysisDate").unwrap_or_default());
        if let Some(pr) = latest {
            return (
                Target::PullRequest {
                    key: text(pr, "key").unwrap_or_default(),
                    title: text(pr, "title").unwrap_or_default(),
                    branch: branch.to_owned(),
                    url: text(pr, "url"),
                },
                commit(pr),
                text(pr, "analysisDate"),
            );
        }
    }
    let branches = server
        .get("api/project_branches/list", &[("project", key)], log)
        .await
        .ok();
    let list: Vec<&Value> = branches
        .as_ref()
        .and_then(|b| b.get("branches")?.as_array())
        .into_iter()
        .flatten()
        .collect();
    let main = list
        .iter()
        .find(|b| b.get("isMain").and_then(Value::as_bool) == Some(true));
    let own = branch.filter(|_| !main_only).and_then(|name| {
        list.iter().find(|b| {
            text(b, "name").as_deref() == Some(name)
                && b.get("isMain").and_then(Value::as_bool) != Some(true)
        })
    });
    let (found, chosen) = match (own, main) {
        (Some(b), _) => (
            Some(*b),
            Target::Branch {
                name: text(b, "name").unwrap_or_default(),
            },
        ),
        (None, Some(b)) => (
            Some(*b),
            Target::Main {
                name: text(b, "name"),
            },
        ),
        (None, None) => (None, Target::Main { name: None }),
    };
    let mut revision = found.and_then(commit);
    let mut date = found.and_then(|b| text(b, "analysisDate"));
    if revision.is_none() {
        // Servers that leave the commit out of the branch list have it in the analysis.
        let mut query = vec![("project", key), ("ps", "1")];
        let name = match &chosen {
            Target::Branch { name } => Some(name.clone()),
            Target::Main { name } => name.clone(),
            Target::PullRequest { .. } => None,
        };
        if let Some(name) = name.as_deref() {
            query.push(("branch", name));
        }
        if let Ok(found) = server.get("api/project_analyses/search", &query, log).await
            && let Some(analysis) = found
                .get("analyses")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
        {
            revision = text(analysis, "revision");
            date = date.or_else(|| text(analysis, "date"));
        }
    }
    (chosen, revision, date)
}
fn target_query(target: &Target) -> Option<(&'static str, String)> {
    match target {
        Target::PullRequest { key, .. } => Some(("pullRequest", key.clone())),
        Target::Branch { name } => Some(("branch", name.clone())),
        Target::Main { .. } => None,
    }
}

/// SonarQube's severities as the IDE's 1–3, with the original text. The impacts of the
/// newer servers win over the older single severity.
fn severity(issue: &Value) -> (u8, String) {
    fn rank(level: &str) -> u8 {
        match level {
            "BLOCKER" | "HIGH" | "CRITICAL" => 1,
            "MEDIUM" | "MAJOR" => 2,
            _ => 3,
        }
    }
    let impacts: Vec<(String, String)> = issue
        .get("impacts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|i| {
            Some((
                text(i, "severity")?,
                text(i, "softwareQuality").unwrap_or_default(),
            ))
        })
        .collect();
    if let Some((level, quality)) = impacts.iter().min_by_key(|(level, _)| rank(level)) {
        let quality = quality.to_lowercase();
        let label = if quality.is_empty() {
            level.clone()
        } else {
            format!("{level} ({quality})")
        };
        return (rank(level), label);
    }
    let level = text(issue, "severity").unwrap_or_else(|| "INFO".into());
    (rank(&level), level)
}
/// The local file of an issue's component (`project:path/in/project`), inside the analyzed
/// folder; `None` when it is not a plain relative path.
fn local_path(base: &Path, key: &str, component: &str) -> Option<(PathBuf, String)> {
    let relative = component.strip_prefix(key)?.strip_prefix(':')?;
    let path = Path::new(relative);
    if relative.is_empty() || !path.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    Some((base.join(path), relative.to_owned()))
}
fn issue(base: &Path, key: &str, raw: &Value) -> Issue {
    let (severity, level) = severity(raw);
    let component = text(raw, "component").unwrap_or_default();
    let place = local_path(base, key, &component);
    let number = |v: &Value, k: &str| v.get(k).and_then(Value::as_u64).map(|n| n as u32);
    let range = raw.get("textRange").and_then(|r| {
        Some(Range {
            start_line: number(r, "startLine")?,
            end_line: number(r, "endLine")?,
            start_offset: number(r, "startOffset").unwrap_or(0),
            end_offset: number(r, "endOffset").unwrap_or(0),
        })
    });
    let range = range.or_else(|| {
        number(raw, "line").map(|line| Range {
            start_line: line,
            end_line: line,
            start_offset: 0,
            end_offset: 0,
        })
    });
    Issue {
        key: text(raw, "key").unwrap_or_default(),
        rule: text(raw, "rule").unwrap_or_default(),
        severity,
        level,
        kind: text(raw, "type"),
        message: text(raw, "message").unwrap_or_default(),
        path: place.as_ref().map(|(p, _)| crate::ide::project::display(p)),
        relative: place.map(|(_, r)| r).unwrap_or_else(|| {
            component
                .rsplit_once(':')
                .map(|(_, r)| r.to_owned())
                .unwrap_or(component)
        }),
        range,
        effort: text(raw, "effort"),
        created: text(raw, "creationDate"),
    }
}

/// The open issues of the target, page by page up to the API's limit.
async fn issues(
    server: &Server,
    key: &str,
    target: &Target,
    base: &Path,
    log: &mut Vec<String>,
) -> Result<(Vec<Issue>, usize, bool), String> {
    let extra = target_query(target);
    // Older servers and SonarQube Cloud take `componentKeys`, newer ones also `components`.
    let mut parameter = "componentKeys";
    let mut found = Vec::new();
    let mut page = 1;
    let total = loop {
        let page_text = page.to_string();
        let size = PAGE_SIZE.to_string();
        let mut query = vec![
            (parameter, key),
            ("resolved", "false"),
            ("ps", size.as_str()),
            ("p", page_text.as_str()),
        ];
        if let Some((name, value)) = &extra {
            query.push((name, value.as_str()));
        }
        let answer = match server.get("api/issues/search", &query, log).await {
            Ok(answer) => answer,
            Err(Failure::Status(StatusCode::BAD_REQUEST, _))
                if page == 1 && parameter == "componentKeys" =>
            {
                parameter = "components";
                continue;
            }
            Err(failure) => return Err(failure.text()),
        };
        let total = answer
            .get("paging")
            .and_then(|p| p.get("total"))
            .or_else(|| answer.get("total"))
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize;
        let list = answer
            .get("issues")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let empty = list.is_empty();
        found.extend(list.iter().map(|raw| issue(base, key, raw)));
        if empty || found.len() >= total || page * PAGE_SIZE >= MAX_ISSUES {
            break total;
        }
        page += 1;
    };
    let truncated = total > found.len();
    Ok((found, total, truncated))
}

async fn quality_gate(
    server: &Server,
    key: &str,
    target: &Target,
    log: &mut Vec<String>,
) -> Option<QualityGate> {
    let extra = target_query(target);
    let mut query = vec![("projectKey", key)];
    if let Some((name, value)) = &extra {
        query.push((name, value.as_str()));
    }
    let answer = server
        .get("api/qualitygates/project_status", &query, log)
        .await
        .ok()?;
    let status = answer.get("projectStatus")?;
    Some(QualityGate {
        status: text(status, "status").unwrap_or_else(|| "NONE".into()),
        failing: status
            .get("conditions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|c| text(c, "status").as_deref() == Some("ERROR"))
            .map(|c| Condition {
                metric: text(c, "metricKey").unwrap_or_default(),
                comparator: text(c, "comparator"),
                threshold: text(c, "errorThreshold"),
                actual: text(c, "actualValue"),
            })
            .collect(),
    })
}

async fn fetch(
    server: &Server,
    key: &str,
    base: &Path,
    branch: Option<&str>,
    main_only: bool,
) -> Result<Fetched, String> {
    let mut log = Vec::new();
    let (target, revision, analysis_date) = target(server, key, branch, main_only, &mut log).await;
    let (all, total, truncated) = match issues(server, key, &target, base, &mut log).await {
        Ok(found) => found,
        Err(error) => {
            return Err(format!("{error}\n{}", log.join("\n")));
        }
    };
    let quality_gate = quality_gate(server, key, &target, &mut log).await;
    let skipped = all.iter().filter(|i| i.path.is_none()).count();
    Ok(Fetched {
        target,
        revision,
        analysis_date,
        quality_gate,
        issues: all,
        total,
        truncated,
        skipped,
        log,
    })
}

// ---- Commands --------------------------------------------------------------------------------

fn info(app: &tauri::AppHandle, root: &Path) -> Result<Info, String> {
    let binding = binding_of(app, root)?;
    let has_token = match &binding {
        Some(b) => stored_token(&b.url).unwrap_or(None).is_some(),
        None => false,
    };
    Ok(Info {
        insecure: binding
            .as_ref()
            .is_some_and(|b| b.url.starts_with("http://")),
        has_token,
        binding,
        properties: properties(root),
    })
}
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

/// The project's connection, its token's presence and what its properties file says.
#[tauri::command]
pub async fn sonar_info(app: tauri::AppHandle, root: String) -> Result<Info, String> {
    blocking(move || info(&app, &crate::ide::project::root(&root)?)).await
}

/// Checks the token and the project, then keeps the connection (and a newly given token).
/// Without a token the one kept for that server is used.
#[tauri::command]
pub async fn sonar_connect(
    app: tauri::AppHandle,
    root: String,
    url: String,
    project_key: String,
    token: Option<String>,
) -> Result<Info, String> {
    let root = crate::ide::project::root(&root)?;
    let url = server_url(&url)?;
    let key = self::project_key(&project_key)?;
    let given = token
        .filter(|t| !t.trim().is_empty())
        .map(|t| self::token(&t))
        .transpose()?;
    let lookup = url.clone();
    let token = match given.clone() {
        Some(token) => token,
        None => blocking(move || stored_token(&lookup))
            .await?
            .ok_or("Enter a token: none is kept for this server")?,
    };
    let server = Server::new(&url, &token)?;
    let mut log = Vec::new();
    check(&server, &key, &mut log).await?;
    blocking(move || {
        if let Some(token) = given {
            store_token(&url, &token)?;
        }
        let _guard = lock();
        let path = stored_path(&app)?;
        let mut all = stored(&path)?;
        all.insert(
            crate::ide::project::display(&root),
            Binding {
                url,
                project_key: key,
            },
        );
        save(&path, &all)?;
        drop(_guard);
        info(&app, &root)
    })
    .await
}

/// Forgets the project's connection; the token goes too when no other project uses it.
#[tauri::command]
pub async fn sonar_disconnect(app: tauri::AppHandle, root: String) -> Result<Info, String> {
    blocking(move || {
        let root = crate::ide::project::root(&root)?;
        let _guard = lock();
        let path = stored_path(&app)?;
        let mut all = stored(&path)?;
        if let Some(binding) = all.remove(&crate::ide::project::display(&root)) {
            save(&path, &all)?;
            if !all.values().any(|b| b.url == binding.url) {
                forget_token(&binding.url)?;
            }
        }
        drop(_guard);
        info(&app, &root)
    })
    .await
}

/// The issues and Quality Gate of the analysis for the local `branch` (its pull request, the
/// branch, else the main branch), or of the main branch with `main_only`.
#[tauri::command]
pub async fn sonar_fetch(
    app: tauri::AppHandle,
    root: String,
    branch: Option<String>,
    main_only: bool,
) -> Result<Fetched, String> {
    let root = crate::ide::project::root(&root)?;
    let (binding, token, base) = {
        let root = root.clone();
        blocking(move || {
            let binding =
                binding_of(&app, &root)?.ok_or("Connect the project to SonarQube first")?;
            let token = stored_token(&binding.url)?
                .ok_or("No token is kept for this server: connect again with a token")?;
            Ok((binding, token, base_dir(&root)))
        })
        .await?
    };
    let server = Server::new(&binding.url, &token)?;
    let branch = branch.as_deref().and_then(branch_name);
    fetch(
        &server,
        &binding.project_key,
        &base,
        branch.as_deref(),
        main_only,
    )
    .await
}

#[cfg(test)]
mod tests;
