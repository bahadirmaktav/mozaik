//! GitLab remote task work: connection settings, project discovery, clean task clones and
//! idempotent commit/push/merge-request publishing. Tokens never enter Git or renderer state.
use crate::background::NoWindow;
use crate::{files::atomic_write, task_agents::RemoteWorkspace};
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::Mutex,
    time::Duration,
};
use tauri::Manager;

const SERVICE: &str = "mozaik.tasks.gitlab";
const MAX_BODY: usize = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Config {
    origin: String,
    clone_protocol: CloneProtocol,
    /// The group whose projects remote tasks pick from (an ID or a full path).
    #[serde(default)]
    group: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum CloneProtocol {
    Ssh,
    Https,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLabSettings {
    origin: Option<String>,
    clone_protocol: CloneProtocol,
    has_token: bool,
    group: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub(crate) id: u64,
    name: String,
    pub(crate) path_with_namespace: String,
    pub(crate) default_branch: Option<String>,
    web_url: String,
}

pub struct RemoteCleanup {
    pub removed: bool,
    pub warning: Option<String>,
}

pub struct GitLab {
    config: PathBuf,
    cache: PathBuf,
    gate: Mutex<()>,
}

impl GitLab {
    pub fn new(config: PathBuf, cache: PathBuf) -> Self {
        Self {
            config: config.join("tasks-gitlab.json"),
            cache: cache.join("task-repositories"),
            gate: Mutex::new(()),
        }
    }
    fn load(&self) -> Result<Option<Config>, String> {
        match fs::read(&self.config) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|error| format!("GitLab settings are damaged: {error}")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("GitLab settings could not be read: {error}")),
        }
    }
    fn save(&self, config: &Config) -> Result<(), String> {
        fs::create_dir_all(self.config.parent().ok_or("Invalid config folder")?)
            .map_err(|error| error.to_string())?;
        atomic_write(
            &self.config,
            &serde_json::to_vec_pretty(config).map_err(|error| error.to_string())?,
        )
        .map_err(|error| format!("GitLab settings were not saved: {error}"))
    }
    /// The folder holding the remote tasks' clones.
    pub fn clones(&self) -> PathBuf {
        self.cache.clone()
    }
    fn clone_path(&self, task_id: &str) -> Result<PathBuf, String> {
        uuid::Uuid::parse_str(task_id).map_err(|_| "Invalid task ID")?;
        Ok(self.cache.join(task_id))
    }
    pub fn discard_clone(&self, task_id: &str) {
        if let Ok(path) = self.clone_path(task_id)
            && path.starts_with(&self.cache)
            && path.exists()
        {
            let _ = fs::remove_dir_all(path);
        }
    }
}

pub fn storage(app: &tauri::AppHandle) -> Result<GitLab, String> {
    Ok(GitLab::new(
        app.path()
            .app_config_dir()
            .map_err(|error| error.to_string())?,
        app.path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?,
    ))
}

fn token(origin: &str) -> Result<String, String> {
    crate::secrets::get(SERVICE, origin)?.ok_or_else(|| "Enter a GitLab token".into())
}
fn valid_origin(origin: &str) -> Result<String, String> {
    let mut url = Url::parse(origin.trim()).map_err(|_| "Enter a valid GitLab URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Enter an HTTP(S) GitLab origin without credentials, query or fragment".into());
    }
    let path = url.path().trim_end_matches('/').to_owned();
    url.set_path(&path);
    Ok(url.to_string().trim_end_matches('/').to_owned())
}
fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

struct Api {
    origin: String,
    token: String,
    client: reqwest::Client,
}
impl Api {
    fn new(config: &Config) -> Result<Self, String> {
        let origin = Url::parse(&config.origin).map_err(|error| error.to_string())?;
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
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
            .map_err(|error| error.to_string())?;
        Ok(Self {
            origin: config.origin.clone(),
            token: token(&config.origin)?,
            client,
        })
    }
    async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, String> {
        let mut url = Url::parse(&format!("{}/api/v4/{path}", self.origin))
            .map_err(|error| error.to_string())?;
        url.query_pairs_mut()
            .extend_pairs(query.iter().map(|(key, value)| (*key, value.as_str())));
        let mut request = self
            .client
            .request(method, url)
            .header("PRIVATE-TOKEN", &self.token)
            .header("Accept", "application/json");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let mut response = request.send().await.map_err(|error| error.to_string())?;
        let status = response.status();
        if status.is_redirection() {
            return Err("GitLab redirected to another origin; enter that origin directly".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
            if bytes.len() + chunk.len() > MAX_BODY {
                return Err("GitLab's response is too large".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            let message = serde_json::from_slice::<Value>(&bytes)
                .ok()
                .and_then(|value| value.get("message")?.as_str().map(str::to_owned))
                .unwrap_or_default();
            return Err(match status {
                StatusCode::UNAUTHORIZED => "GitLab refused the token (401)".into(),
                StatusCode::FORBIDDEN => "The GitLab token lacks permission (403)".into(),
                StatusCode::TOO_MANY_REQUESTS => "GitLab rate-limited the request (429)".into(),
                _ if message.is_empty() => format!("GitLab answered {status}"),
                _ => format!("GitLab answered {status}: {message}"),
            });
        }
        if bytes.is_empty() {
            Ok(Value::Null)
        } else {
            serde_json::from_slice(&bytes).map_err(|_| "GitLab returned invalid JSON".into())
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

/// The settings commands read files: they run off the main thread.
#[tauri::command]
pub async fn task_gitlab_settings(app: tauri::AppHandle) -> Result<GitLabSettings, String> {
    crate::directory::blocking(move || {
        let config = app.state::<GitLab>().load()?;
        Ok(GitLabSettings {
            origin: config.as_ref().map(|value| value.origin.clone()),
            clone_protocol: config
                .as_ref()
                .map(|value| value.clone_protocol)
                .unwrap_or(CloneProtocol::Ssh),
            has_token: config
                .as_ref()
                .is_some_and(|value| token(&value.origin).is_ok()),
            group: config.and_then(|value| value.group),
        })
    })
    .await
}

/// A GitLab group ID or full path (`team/subgroup`); empty clears it.
fn valid_group(group: &str) -> Result<Option<String>, String> {
    let group = group.trim().trim_matches('/');
    if group.is_empty() {
        return Ok(None);
    }
    let valid = group.len() <= 255
        && group.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.starts_with('-')
                && part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        });
    if valid {
        Ok(Some(group.to_owned()))
    } else {
        Err("Enter a GitLab group ID or path such as team/subgroup".into())
    }
}

#[tauri::command]
pub async fn task_gitlab_set_group(
    app: tauri::AppHandle,
    group: String,
) -> Result<GitLabSettings, String> {
    let group = valid_group(&group)?;
    crate::directory::blocking(move || {
        let state = app.state::<GitLab>();
        let mut config = state.load()?.ok_or("Connect GitLab first")?;
        config.group = group;
        state.save(&config)?;
        let has_token = token(&config.origin).is_ok();
        Ok(GitLabSettings {
            origin: Some(config.origin),
            clone_protocol: config.clone_protocol,
            has_token,
            group: config.group,
        })
    })
    .await
}

#[tauri::command]
pub async fn task_gitlab_connect(
    state: tauri::State<'_, GitLab>,
    origin: String,
    token_value: String,
    clone_protocol: CloneProtocol,
) -> Result<GitLabSettings, String> {
    let origin = valid_origin(&origin)?;
    // An empty token reconnects with the one kept for this server.
    let token_value = if token_value.trim().is_empty() {
        token(&origin).map_err(|_| "Enter a GitLab personal access token".to_owned())?
    } else {
        token_value
    };
    let group = state.load().ok().flatten().and_then(|value| value.group);
    let config = Config {
        origin: origin.clone(),
        clone_protocol,
        group: group.clone(),
    };
    let temporary = Api {
        origin: origin.clone(),
        token: token_value.clone(),
        client: Api::new_client(&origin)?,
    };
    temporary.get("user", &[]).await?;
    crate::secrets::set(SERVICE, &origin, &token_value)?;
    state.save(&config)?;
    Ok(GitLabSettings {
        origin: Some(origin),
        clone_protocol,
        has_token: true,
        group,
    })
}

impl Api {
    fn new_client(origin: &str) -> Result<reqwest::Client, String> {
        let parsed = Url::parse(origin).map_err(|error| error.to_string())?;
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                if same_origin(attempt.url(), &parsed) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .user_agent(concat!("Mozaik/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| error.to_string())
    }
}

fn project(value: &Value) -> Option<Project> {
    Some(Project {
        id: value.get("id")?.as_u64()?,
        name: value.get("name")?.as_str()?.into(),
        path_with_namespace: value.get("path_with_namespace")?.as_str()?.into(),
        default_branch: value
            .get("default_branch")
            .and_then(Value::as_str)
            .map(str::to_owned),
        web_url: value.get("web_url")?.as_str()?.into(),
    })
}

/// The projects of the group set in Tasks settings, its subgroups' included.
#[tauri::command]
pub async fn task_gitlab_projects(state: tauri::State<'_, GitLab>) -> Result<Vec<Project>, String> {
    let config = state.load()?.ok_or("GitLab is not configured")?;
    let group = config
        .group
        .clone()
        .ok_or("Set a GitLab group in Settings → Tasks")?;
    let api = Api::new(&config)?;
    let path = format!("groups/{}/projects", group.replace('/', "%2F"));
    let mut result = Vec::new();
    for page in 1..=20u32 {
        let value = api
            .get(
                &path,
                &[
                    ("include_subgroups", "true".into()),
                    ("archived", "false".into()),
                    ("simple", "true".into()),
                    ("order_by", "path".into()),
                    ("sort", "asc".into()),
                    ("per_page", "100".into()),
                    ("page", page.to_string()),
                ],
            )
            .await?;
        let items = value.as_array().cloned().unwrap_or_default();
        result.extend(items.iter().filter_map(project));
        if items.len() < 100 {
            break;
        }
    }
    result.sort_by(|a, b| a.path_with_namespace.cmp(&b.path_with_namespace));
    Ok(result)
}

#[tauri::command]
pub async fn task_gitlab_branches(
    state: tauri::State<'_, GitLab>,
    project_id: u64,
    search: String,
) -> Result<Vec<String>, String> {
    let api = Api::new(&state.load()?.ok_or("GitLab is not configured")?)?;
    let mut names = Vec::new();
    for page in 1..=10u32 {
        let value = api
            .get(
                &format!("projects/{project_id}/repository/branches"),
                &[
                    ("search", search.clone()),
                    ("per_page", "100".into()),
                    ("page", page.to_string()),
                ],
            )
            .await?;
        let items = value.as_array().cloned().unwrap_or_default();
        names.extend(
            items
                .iter()
                .filter_map(|branch| branch.get("name")?.as_str().map(str::to_owned)),
        );
        if items.len() < 100 {
            break;
        }
    }
    Ok(names)
}

/// The transports a task clone may use: the clone URL comes from the GitLab server's answer,
/// and Git's other transports (`ext::`, `file://`, helpers) could run or read local things.
pub(crate) const GIT_PROTOCOLS: &str = "https:http:ssh";

/// The clone URL GitLab returned, if it has the chosen protocol's form.
fn checked_clone_url(url: &str, protocol: CloneProtocol) -> Result<&str, String> {
    let valid = !url.starts_with('-')
        && !url.contains("::")
        && !url.chars().any(char::is_control)
        && match protocol {
            CloneProtocol::Https => {
                Url::parse(url).is_ok_and(|parsed| matches!(parsed.scheme(), "https" | "http"))
            }
            // `ssh://host/path` or scp-like `user@host:path` (a one-letter "host" is a drive).
            CloneProtocol::Ssh => {
                url.starts_with("ssh://")
                    || url.split_once(':').is_some_and(|(host, path)| {
                        host.len() > 1
                            && !host.contains(['/', '\\'])
                            && !path.is_empty()
                            && !path.starts_with('/')
                    })
            }
        };
    if valid {
        Ok(url)
    } else {
        Err("GitLab returned a clone URL Mozaik does not use".into())
    }
}

fn git(directory: &Path, args: &[&str]) -> Result<Output, String> {
    let output = Command::new("git")
        .no_window()
        .current_dir(directory)
        .env("GIT_ALLOW_PROTOCOL", GIT_PROTOCOLS)
        .args(args)
        .output()
        .map_err(|error| format!("Git could not be started: {error}"))?;
    if output.status.success() {
        Ok(output)
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

fn validate_branch(name: &str, label: &str) -> Result<(), String> {
    super::task_agents::check_ref(name, label)?;
    let output = Command::new("git")
        .no_window()
        .args(["check-ref-format", "--branch", name])
        .output()
        .map_err(|error| format!("Git could not validate the {label}: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("The {label} is not a valid Git branch name"))
    }
}

impl GitLab {
    pub async fn prepare_remote(
        &self,
        task_id: &str,
        project_id: u64,
        target_branch: &str,
        source_branch: &str,
    ) -> Result<RemoteWorkspace, String> {
        let config = self.load()?.ok_or("GitLab is not configured")?;
        let api = Api::new(&config)?;
        let raw = api.get(&format!("projects/{project_id}"), &[]).await?;
        let clone_url = match config.clone_protocol {
            CloneProtocol::Ssh => raw.get("ssh_url_to_repo"),
            CloneProtocol::Https => raw.get("http_url_to_repo"),
        }
        .and_then(Value::as_str)
        .ok_or("GitLab did not return a clone URL")?;
        let clone_url = checked_clone_url(clone_url, config.clone_protocol)?;
        validate_branch(target_branch, "target branch")?;
        validate_branch(source_branch, "source branch")?;
        let _guard = self.gate.lock().map_err(|_| "GitLab work is unavailable")?;
        let path = self.clone_path(task_id)?;
        if path.exists() {
            return Err("That task already has a remote clone".into());
        }
        fs::create_dir_all(path.parent().ok_or("Invalid clone path")?)
            .map_err(|error| error.to_string())?;
        let parent = path.parent().unwrap();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if let Err(error) = git(
            parent,
            &["clone", "--branch", target_branch, "--", clone_url, &name],
        ) {
            if path.exists() {
                let _ = fs::remove_dir_all(&path);
            }
            return Err(error);
        }
        let name_ok = git(&path, &["config", "user.name"])
            .ok()
            .is_some_and(|out| !out.stdout.is_empty());
        let email_ok = git(&path, &["config", "user.email"])
            .ok()
            .is_some_and(|out| !out.stdout.is_empty());
        if !name_ok || !email_ok {
            let _ = fs::remove_dir_all(&path);
            return Err(
                "Remote work requires Git user.name and user.email; Mozaik does not change them"
                    .into(),
            );
        }
        if let Err(error) = git(&path, &["checkout", "-b", source_branch]) {
            let _ = fs::remove_dir_all(&path);
            return Err(error);
        }
        let base_sha = git(&path, &["rev-parse", "HEAD"])
            .ok()
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned());
        Ok(RemoteWorkspace {
            gitlab_origin: config.origin,
            project_id,
            clone_protocol: match config.clone_protocol {
                CloneProtocol::Ssh => "ssh",
                CloneProtocol::Https => "https",
            }
            .into(),
            cache_path: path.to_string_lossy().into_owned(),
            target_branch: target_branch.into(),
            source_branch: source_branch.into(),
            pushed_sha: None,
            merge_request_iid: None,
            merge_request_url: None,
            merge_request_state: None,
            base_sha,
        })
    }

    /// Reads the state of the task's one merge request again (`opened`, `merged`, `closed`,
    /// `locked`): on the user's actions and a turn's end only, never on a timer. `Ok(false)`:
    /// the task has no merge request yet.
    pub async fn refresh_merge_request(
        &self,
        workspace: &mut RemoteWorkspace,
    ) -> Result<bool, String> {
        let Some(iid) = workspace.merge_request_iid else {
            return Ok(false);
        };
        let api = Api::new(&self.load()?.ok_or("GitLab is not configured")?)?;
        let mr = api
            .get(
                &format!("projects/{}/merge_requests/{iid}", workspace.project_id),
                &[],
            )
            .await?;
        workspace.merge_request_state = mr.get("state").and_then(Value::as_str).map(str::to_owned);
        if let Some(url) = mr.get("web_url").and_then(Value::as_str) {
            workspace.merge_request_url = Some(url.to_owned());
        }
        Ok(true)
    }

    /// Removes a remote task's clone when its tree is clean and its last commit pushed;
    /// otherwise it is kept (`removed: false`, with why).
    pub fn remove_clean_clone(
        &self,
        task_id: &str,
        workspace: &RemoteWorkspace,
    ) -> Result<RemoteCleanup, String> {
        let warning = None;
        let path = self.clone_path(task_id)?;
        if path != std::path::Path::new(&workspace.cache_path) || !path.starts_with(&self.cache) {
            return Err("The remote task clone is outside Mozaik's cache".into());
        }
        if !path.exists() {
            return Ok(RemoteCleanup {
                removed: true,
                warning,
            });
        }
        if !git(
            &path,
            &["status", "--porcelain=v1", "--untracked-files=all"],
        )?
        .stdout
        .is_empty()
        {
            return Ok(RemoteCleanup {
                removed: false,
                warning: Some("The task clone has uncommitted changes and was preserved.".into()),
            });
        }
        let head = String::from_utf8_lossy(&git(&path, &["rev-parse", "HEAD"])?.stdout)
            .trim()
            .to_owned();
        // Never pushed, but with commits of its own (a push that failed): they exist only here.
        let unpushed = workspace.pushed_sha.is_none()
            && workspace
                .base_sha
                .as_ref()
                .is_some_and(|base| *base != head);
        if workspace.pushed_sha.is_some() || unpushed {
            let upstream = git(&path, &["rev-parse", "@{upstream}"])
                .ok()
                .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned());
            if upstream.as_deref() != Some(&head) {
                return Ok(RemoteCleanup {
                    removed: false,
                    warning: Some("The task branch is not fully pushed and was preserved.".into()),
                });
            }
        }
        let _guard = self.gate.lock().map_err(|_| "GitLab work is unavailable")?;
        fs::remove_dir_all(&path)
            .map_err(|error| format!("Task clone was not removed: {error}"))?;
        Ok(RemoteCleanup {
            removed: true,
            warning,
        })
    }
}

/// What a turn's publish did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Published {
    /// The turn's changes were committed.
    pub committed: bool,
    /// Something the session's messages should say (a commit kept unpushed).
    pub note: Option<String>,
}

/// Publishes a turn: commits its changes, pushes the task branch and keeps the task's one
/// merge request (decision 047). The first publish with commits takes the branch's open
/// merge request or opens one; every later publish only pushes to it and never opens
/// another, whatever GitLab says of it. A merged one takes no more pushes: the commit stays
/// in the clone.
pub async fn publish(
    state: &GitLab,
    workspace: &mut RemoteWorkspace,
    title: &str,
    message: &str,
    description: &str,
) -> Result<Published, String> {
    let folder = workspace.cache_path.clone();
    let path = Path::new(&folder);
    let status = git(path, &["status", "--porcelain=v1", "--untracked-files=all"])?;
    let committed = !status.stdout.is_empty();
    if committed {
        git(path, &["add", "--all"])?;
        git(path, &["commit", "-m", message])?;
    }
    let has_request = state.refresh_merge_request(workspace).await?;
    if workspace.merged() {
        return Ok(Published {
            committed,
            note: committed.then(|| {
                "The merge request was merged, so this commit was not pushed; it stays in the task's clone.".into()
            }),
        });
    }
    let head = String::from_utf8_lossy(&git(path, &["rev-parse", "HEAD"])?.stdout)
        .trim()
        .to_owned();
    let has_work = committed
        || workspace.pushed_sha.is_some()
        || workspace
            .base_sha
            .as_deref()
            .is_some_and(|base| base != head);
    if !has_work {
        return Ok(Published::default());
    }
    if workspace.pushed_sha.as_deref() != Some(head.as_str()) {
        git(
            path,
            &["push", "--set-upstream", "origin", &workspace.source_branch],
        )?;
        workspace.pushed_sha = Some(head);
    }
    if has_request {
        return Ok(Published {
            committed,
            note: None,
        });
    }
    let api = Api::new(&state.load()?.ok_or("GitLab is not configured")?)?;
    let open = api
        .get(
            &format!("projects/{}/merge_requests", workspace.project_id),
            &[
                ("state", "opened".into()),
                ("source_branch", workspace.source_branch.clone()),
                ("target_branch", workspace.target_branch.clone()),
            ],
        )
        .await?;
    let mr = if let Some(existing) = open.as_array().and_then(|items| items.first()) {
        existing.clone()
    } else {
        api.post(
            &format!("projects/{}/merge_requests", workspace.project_id),
            json!({
                "source_branch":workspace.source_branch,
                "target_branch":workspace.target_branch,
                "title":title,
                "description":description,
                "remove_source_branch":false,
                "squash":false
            }),
        )
        .await?
    };
    workspace.merge_request_iid = mr.get("iid").and_then(Value::as_u64);
    workspace.merge_request_url = mr.get("web_url").and_then(Value::as_str).map(str::to_owned);
    workspace.merge_request_state = mr.get("state").and_then(Value::as_str).map(str::to_owned);
    Ok(Published {
        committed,
        note: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex},
    };

    #[test]
    fn clone_urls_keep_the_chosen_protocol_and_refuse_other_transports() {
        use CloneProtocol::{Https, Ssh};
        for (url, protocol) in [
            ("https://gitlab.example.com/group/app.git", Https),
            ("http://gitlab.local:8080/app.git", Https),
            ("git@gitlab.example.com:group/app.git", Ssh),
            ("ssh://git@gitlab.example.com:2222/group/app.git", Ssh),
        ] {
            assert_eq!(checked_clone_url(url, protocol), Ok(url), "{url}");
        }
        for (url, protocol) in [
            ("ext::sh -c touch% /tmp/pwned", Https),
            ("ext::sh -c touch% /tmp/pwned", Ssh),
            ("file:///etc", Https),
            ("--upload-pack=touch x", Ssh),
            ("C:\\Users\\me\\repo", Ssh),
            ("/home/me/repo", Ssh),
            ("git@gitlab.example.com:group/app.git", Https),
            ("https://gitlab.example.com/app.git", Ssh),
            ("host:/absolute/path", Ssh),
        ] {
            assert!(checked_clone_url(url, protocol).is_err(), "{url}");
        }
    }

    fn server(status: &str, body: &str) -> (String, Arc<Mutex<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(String::new()));
        let output = seen.clone();
        let status = status.to_owned();
        let body = body.to_owned();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = [0u8; 8192];
            let size = stream.read(&mut request).unwrap();
            *output.lock().unwrap() = String::from_utf8_lossy(&request[..size]).into_owned();
            write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        (origin, seen)
    }

    fn api(origin: &str) -> Api {
        Api {
            origin: origin.into(),
            token: "secret-token".into(),
            client: Api::new_client(origin).unwrap(),
        }
    }

    #[test]
    fn api_reports_auth_and_rate_limit_without_echoing_the_token() {
        for (status, message) in [
            ("401 Unauthorized", "401"),
            ("403 Forbidden", "403"),
            ("429 Too Many Requests", "429"),
        ] {
            let (origin, seen) = server(status, r#"{"message":"no"}"#);
            let error =
                tauri::async_runtime::block_on(api(&origin).get("projects", &[])).unwrap_err();
            assert!(error.contains(message));
            assert!(!error.contains("secret-token"));
            assert!(
                seen.lock()
                    .unwrap()
                    .to_ascii_lowercase()
                    .contains("private-token: secret-token")
            );
        }
    }

    #[test]
    fn origins_and_branch_names_are_strictly_validated() {
        assert_eq!(
            valid_origin("https://gitlab.example/root/").unwrap(),
            "https://gitlab.example/root"
        );
        assert!(valid_origin("https://token@gitlab.example").is_err());
        assert!(validate_branch("feature/task-1", "source branch").is_ok());
        assert!(validate_branch("../main", "source branch").is_err());
    }

    #[test]
    fn groups_are_an_id_or_a_path() {
        assert_eq!(valid_group(" 42 ").unwrap().as_deref(), Some("42"));
        assert_eq!(
            valid_group("/team/sub-group.x/").unwrap().as_deref(),
            Some("team/sub-group.x")
        );
        assert_eq!(valid_group("").unwrap(), None);
        for bad in ["team/../x", "team//x", "-x", "a b", "team?x=1", "a%2Fb"] {
            assert!(valid_group(bad).is_err(), "{bad}");
        }
    }
}
