//! The models, efforts and Claude profiles Start work offers.
use super::*;

/// The model and effort level the user picked for a session; `None` keeps the provider's own.
#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct AgentOptions {
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    /// Claude's profile; the other agents have none.
    pub(crate) profile: Option<String>,
    /// The task has no repository (`FOLDER_AUTONOMY`).
    pub(crate) folder: bool,
}

impl AgentOptions {
    pub(crate) fn rules(&self) -> &'static str {
        if self.folder {
            crate::tasks::agents::FOLDER_AUTONOMY
        } else {
            crate::tasks::agents::TERMINAL_AUTONOMY
        }
    }
}

/// Claude Code keeps an account, its settings and conversations in one folder: `.claude` in
/// the home folder, or the one `CLAUDE_CONFIG_DIR` names. Users with several accounts keep
/// them beside it (`.claude2`), so those are the profiles offered.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeProfile {
    pub(super) name: String,
    /// The one Claude uses when none is picked.
    pub(super) is_default: bool,
}

pub(super) fn claude_profiles(home: &Path, default: Option<&Path>) -> Vec<ClaudeProfile> {
    let mut found: Vec<ClaudeProfile> = std::fs::read_dir(home)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let folder = entry.path();
            // Folders Claude has used, not any folder with such a name.
            let used = [".credentials.json", ".claude.json", "projects"]
                .iter()
                .any(|file| folder.join(file).exists());
            (name.starts_with(".claude") && used).then(|| ClaudeProfile {
                is_default: default == Some(folder.as_path()),
                name,
            })
        })
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

/// The Claude profiles the Start work form offers.
#[tauri::command]
pub async fn task_agent_claude_profiles() -> Result<Vec<ClaudeProfile>, String> {
    blocking(|| {
        let home = std::env::home_dir().ok_or("The home folder was not found")?;
        let default = terminals::agent_home(CLAUDE_CONFIG_DIR, ".claude");
        Ok(claude_profiles(&home, default.as_deref()))
    })
    .await
}

pub(crate) const CLAUDE_CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";
/// A profile's folder and the `CLAUDE_CONFIG_DIR` to start Claude with: `None` takes the
/// variable away, which is not the same as naming `.claude` (Claude then looks for its
/// account file inside that folder instead of beside it).
#[derive(Debug, PartialEq)]
pub(crate) struct ClaudeHome {
    pub(crate) folder: PathBuf,
    pub(crate) variable: Option<PathBuf>,
}

/// The picked profile's folder, only when it is one of those offered.
pub(crate) fn claude_home(profile: &str) -> Result<ClaudeHome, String> {
    let home = std::env::home_dir().ok_or("The home folder was not found")?;
    claude_home_in(&home, profile)
}
pub(super) fn claude_home_in(home: &Path, profile: &str) -> Result<ClaudeHome, String> {
    if !claude_profiles(home, None)
        .iter()
        .any(|found| found.name == profile)
    {
        return Err(format!("The Claude profile {profile} was not found"));
    }
    let folder = home.join(profile);
    Ok(ClaudeHome {
        variable: (profile != ".claude").then(|| folder.clone()),
        folder,
    })
}
/// A request's profile, checked before anything is prepared for it.
pub(super) fn picked_profile(
    provider: Provider,
    profile: Option<String>,
) -> Result<Option<String>, String> {
    let profile = profile.filter(|name| provider == Provider::Claude && !name.is_empty());
    if let Some(name) = &profile {
        claude_home(name)?;
    }
    Ok(profile)
}

/// Checks the picked names before they reach a command line or a protocol request: a model is
/// a provider's name such as `gpt-5.5`, `opus` or `anthropic/claude-sonnet`, an effort a word.
pub(crate) fn agent_options(
    provider: Provider,
    model: Option<String>,
    effort: Option<String>,
) -> Result<AgentOptions, String> {
    let model = model
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let effort = effort
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if let Some(model) = &model
        && (model.len() > 128
            || !model.starts_with(|c: char| c.is_ascii_alphanumeric())
            || !model.chars().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(c, '-' | '_' | '.' | ':' | '/' | '[' | ']' | '@')
            }))
    {
        return Err("Invalid model name".into());
    }
    if let Some(effort) = &effort {
        if provider == Provider::Opencode {
            return Err("OpenCode takes no effort level".into());
        }
        if effort.len() > 16 || !effort.chars().all(|c| c.is_ascii_lowercase()) {
            return Err("Invalid effort level".into());
        }
    }
    Ok(AgentOptions {
        model,
        effort,
        profile: None,
        folder: false,
    })
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentModel {
    pub(super) id: String,
    pub(super) label: String,
    pub(super) efforts: Vec<String>,
    pub(super) default_effort: Option<String>,
    pub(super) is_default: bool,
}

pub(super) const CLAUDE_EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Claude Code's model aliases, which always name the latest model of each family.
pub(super) fn claude_models() -> Vec<AgentModel> {
    [
        ("fable", "Fable"),
        ("opus", "Opus"),
        ("sonnet", "Sonnet"),
        ("haiku", "Haiku"),
    ]
    .into_iter()
    .map(|(id, label)| AgentModel {
        id: id.into(),
        label: label.into(),
        efforts: CLAUDE_EFFORTS.map(str::to_owned).to_vec(),
        default_effort: None,
        is_default: false,
    })
    .collect()
}

/// The models of Codex's `model/list` answer that its own picker shows.
pub(super) fn codex_model_list(result: &Value) -> Vec<AgentModel> {
    result
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|model| {
            !model
                .get("hidden")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        })
        .filter_map(|model| {
            let id = model
                .get("model")
                .or_else(|| model.get("id"))?
                .as_str()?
                .to_owned();
            Some(AgentModel {
                label: model
                    .get("displayName")
                    .and_then(Value::as_str)
                    .unwrap_or(&id)
                    .to_owned(),
                efforts: model
                    .get("supportedReasoningEfforts")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|option| option.get("reasoningEffort")?.as_str().map(str::to_owned))
                    .collect(),
                default_effort: model
                    .get("defaultReasoningEffort")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                is_default: model
                    .get("isDefault")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                id,
            })
        })
        .collect()
}

/// Asks the user's `codex app-server` for its models, then ends it. A watchdog ends a server
/// that does not answer, so the read below returns.
pub(super) fn codex_models() -> Result<Vec<AgentModel>, String> {
    let mut child = Command::new(agent_program("codex"))
        .no_window()
        .args(["app-server", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Codex app-server could not be started: {error}"))?;
    let stdin = Mutex::new(child.stdin.take().ok_or("Codex input is unavailable")?);
    let mut reader = BufReader::new(child.stdout.take().ok_or("Codex output is unavailable")?);
    let child = Arc::new(Mutex::new(child));
    let done = Arc::new(AtomicBool::new(false));
    let (watched, finished) = (child.clone(), done.clone());
    std::thread::spawn(move || {
        for _ in 0..200 {
            if finished.load(Ordering::Relaxed) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        if let Ok(mut child) = watched.lock() {
            let _ = child.kill();
        }
    });
    let result = (|| {
        send(
            &stdin,
            &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
                "clientInfo":{"name":"mozaik","title":"Mozaik Tasks","version":env!("CARGO_PKG_VERSION")},
                "capabilities":{"experimentalApi":true}
            }}),
        )?;
        response(&mut reader, 1)?;
        send(
            &stdin,
            &json!({"jsonrpc":"2.0","method":"initialized","params":{}}),
        )?;
        send(
            &stdin,
            &json!({"jsonrpc":"2.0","id":2,"method":"model/list","params":{"limit":100}}),
        )?;
        response(&mut reader, 2)
    })();
    done.store(true, Ordering::Relaxed);
    if let Ok(mut child) = child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
        .map(|value| codex_model_list(&value))
        .map_err(|error| format!("Codex did not list its models: {error}"))
}

/// `opencode models` prints one `provider/model` per line.
pub(super) fn opencode_model_list(output: &str) -> Vec<AgentModel> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.contains(char::is_whitespace)
                && line
                    .split_once('/')
                    .is_some_and(|(provider, model)| !provider.is_empty() && !model.is_empty())
        })
        .map(|line| AgentModel {
            id: line.into(),
            label: line.into(),
            efforts: Vec::new(),
            default_effort: None,
            is_default: false,
        })
        .collect()
}

pub(super) fn opencode_models() -> Result<Vec<AgentModel>, String> {
    let mut child = Command::new(agent_program("opencode"))
        .no_window()
        .arg("models")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("OpenCode could not be started: {error}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("OpenCode output is unavailable")?;
    let output = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    for _ in 0..200 {
        if child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_some()
        {
            let text = output.join().map_err(|_| "OpenCode output was lost")?;
            return Ok(opencode_model_list(&text));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("OpenCode did not list its models in time".into())
}

/// The models (and their effort levels) the Start work form offers for a provider.
#[tauri::command]
pub async fn task_agent_models(provider: Provider) -> Result<Vec<AgentModel>, String> {
    blocking(move || match provider {
        Provider::Claude => Ok(claude_models()),
        Provider::Codex => codex_models(),
        Provider::Opencode => opencode_models(),
    })
    .await
}
