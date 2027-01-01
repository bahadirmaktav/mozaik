//! The sessions the Agent opened (`agent-sessions.json` in app data), so its list offers
//! them again, grouped by folder in the order they were added: which agent, folder and conversation, its title and when it was last used.
//! The conversations stay the agents'; only these references are kept, as the IDE keeps its
//! agent sessions (decision 057). Nothing opens by itself: the user picks one to continue.
use super::*;
use crate::files::atomic_write;
use std::fs;
use tauri::Manager;

const MAX_RECENTS: usize = 200;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Recent {
    kind: Kind,
    folder: String,
    session: String,
    title: String,
    /// Milliseconds since the epoch.
    used: u64,
    /// It was open in the Agent's list when last seen: the list shows it open again (nothing
    /// starts until the user writes to it).
    #[serde(default)]
    open: bool,
    /// Claude's profile the conversation is in; none: the default one.
    #[serde(default)]
    profile: Option<String>,
}

// Every window shares the file: one read and write at a time.
static WRITING: Mutex<()> = Mutex::new(());

fn store(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("agent-sessions.json"))
}
fn read(store: &Path) -> Vec<Recent> {
    grouped(
        fs::read(store)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default(),
    )
}
/// Each folder's sessions together, so removing one never moves its folder. Lists written
/// before 2027-01-01 were ordered by last use only.
pub(crate) fn grouped(recents: Vec<Recent>) -> Vec<Recent> {
    let mut groups: Vec<Vec<Recent>> = Vec::new();
    for recent in recents {
        match groups.iter_mut().find(|g| g[0].folder == recent.folder) {
            Some(group) => group.push(recent),
            None => groups.push(vec![recent]),
        }
    }
    groups.into_iter().flatten().collect()
}
fn write(store: &Path, recents: &[Recent]) -> Result<(), String> {
    fs::create_dir_all(store.parent().ok_or("Invalid data directory")?)
        .map_err(|e| e.to_string())?;
    atomic_write(
        store,
        &serde_json::to_vec_pretty(recents).map_err(|e| e.to_string())?,
    )
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
/// A title as it is kept: its first line, without control characters, at most 200 characters.
pub(crate) fn tidy_title(title: &str) -> String {
    let line = title.lines().next().unwrap_or_default().trim();
    let line: String = line.chars().filter(|c| !c.is_control()).take(200).collect();
    if line.is_empty() {
        "Untitled conversation".into()
    } else {
        line
    }
}

/// The list after one session was used (`touch`) or only changed: its title, and whether it is
/// open when `open` says so. It keeps its place; a new one is the last of its folder. Past the
/// limit, the one used longest ago goes.
pub(crate) fn remembered(
    mut recents: Vec<Recent>,
    mut recent: Recent,
    touch: bool,
    open: Option<bool>,
) -> Vec<Recent> {
    let known = recents.iter().position(|r| r.session == recent.session);
    recent.open = open.unwrap_or_else(|| known.is_some_and(|index| recents[index].open));
    match (known, touch) {
        (Some(index), false) => {
            recents[index].title = recent.title;
            recents[index].open = recent.open;
        }
        (Some(index), true) => recents[index] = recent,
        (None, _) => {
            if recents.len() >= MAX_RECENTS
                && let Some(oldest) = (0..recents.len()).min_by_key(|&i| recents[i].used)
            {
                recents.remove(oldest);
            }
            let index = recents
                .iter()
                .rposition(|r| r.folder == recent.folder)
                .map_or(recents.len(), |last| last + 1);
            recents.insert(index, recent);
        }
    }
    recents
}

/// The sessions to offer: those whose folder still exists.
#[tauri::command]
pub async fn agent_recents(app: tauri::AppHandle) -> Result<Vec<Recent>, String> {
    blocking(move || {
        let mut recents = read(&store(&app)?);
        recents.retain(|r| Path::new(&r.folder).is_dir());
        Ok(recents)
    })
    .await
}

/// Keeps a session: its last use changes when it was used (`touch`), else only its title (and, with
/// `open`, whether it is open) changes.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_remember(
    app: tauri::AppHandle,
    kind: Kind,
    folder: String,
    session: String,
    title: String,
    profile: Option<String>,
    touch: bool,
    open: Option<bool>,
) -> Result<(), String> {
    blocking(move || {
        let profile = profile.filter(|name| kind == Kind::Claude && !name.is_empty());
        if let Some(name) = &profile {
            claude_home(name)?;
        }
        let folder = check_folder(&folder)?.display().to_string();
        let recent = Recent {
            kind,
            folder,
            session: check_session(&session)?,
            title: tidy_title(&title),
            used: now(),
            open: false,
            profile,
        };
        let store = store(&app)?;
        let _writing = WRITING.lock().map_err(|e| e.to_string())?;
        write(&store, &remembered(read(&store), recent, touch, open))
    })
    .await
}

/// Takes a session out of the list (the conversation itself stays the agent's).
#[tauri::command]
pub async fn agent_forget(app: tauri::AppHandle, session: String) -> Result<(), String> {
    blocking(move || {
        let session = check_session(&session)?;
        let store = store(&app)?;
        let _writing = WRITING.lock().map_err(|e| e.to_string())?;
        let mut recents = read(&store);
        recents.retain(|r| r.session != session);
        write(&store, &recents)
    })
    .await
}

#[cfg(test)]
pub(crate) fn recent(session: &str, title: &str) -> Recent {
    Recent {
        kind: Kind::Claude,
        folder: "/w".into(),
        session: session.into(),
        title: title.into(),
        used: 0,
        open: false,
        profile: None,
    }
}
#[cfg(test)]
pub(crate) fn recent_in(folder: &str, session: &str, used: u64) -> Recent {
    Recent {
        folder: folder.into(),
        used,
        ..recent(session, session)
    }
}
#[cfg(test)]
pub(crate) fn titles(recents: &[Recent]) -> Vec<&str> {
    recents.iter().map(|r| r.title.as_str()).collect()
}
#[cfg(test)]
pub(crate) fn opened(recents: &[Recent]) -> Vec<bool> {
    recents.iter().map(|r| r.open).collect()
}

const MAX_FOLDERS: usize = 20;
fn folders_store(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("agent-folders.json"))
}

/// The folders the Agent opened sessions in, newest first, that still exist.
#[tauri::command]
pub async fn agent_folders(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    blocking(move || {
        let folders: Vec<String> = fs::read(folders_store(&app)?)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        // An older Mozaik kept some with Windows' `\\?\` prefix: each folder once, without it.
        let mut shown: Vec<String> = Vec::new();
        for folder in folders {
            let folder = crate::directory::plain_text(&folder);
            if Path::new(&folder).is_dir()
                && !shown
                    .iter()
                    .any(|known| same_folder(Path::new(known), Path::new(&folder)))
            {
                shown.push(folder);
            }
        }
        Ok(shown)
    })
    .await
}

/// Puts a folder a session was opened in first in the Agent's folder list.
#[tauri::command]
pub async fn agent_remember_folder(app: tauri::AppHandle, folder: String) -> Result<(), String> {
    blocking(move || {
        let folder = check_folder(&folder)?.display().to_string();
        let store = folders_store(&app)?;
        let _writing = WRITING.lock().map_err(|e| e.to_string())?;
        let mut folders: Vec<String> = fs::read(&store)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        folders.retain(|known| !same_folder(Path::new(known), Path::new(&folder)));
        folders.insert(0, folder);
        folders.truncate(MAX_FOLDERS);
        fs::create_dir_all(store.parent().ok_or("Invalid data directory")?)
            .map_err(|e| e.to_string())?;
        atomic_write(
            &store,
            &serde_json::to_vec_pretty(&folders).map_err(|e| e.to_string())?,
        )
    })
    .await
}

/// The Agent is one panel in the whole application, as Tasks is: `false` when another window
/// shows it (that window comes forward).
#[tauri::command]
pub fn agent_claim_panel(
    window: WebviewWindow,
    owner: State<'_, crate::panels::PanelOwner>,
) -> Result<bool, String> {
    owner.claim(&window, "agent")
}
#[tauri::command]
pub fn agent_release_panel(window: WebviewWindow, owner: State<'_, crate::panels::PanelOwner>) {
    owner.release(window.label(), "agent");
}

/// The model and effort an agent uses when none is picked, as its own settings name them:
/// Claude's `settings.json` of the profile (`model`, then the model's or the general
/// `effortLevel`), OpenCode's `opencode.json` (`model`). Codex's come with its `model/list`.
#[derive(Serialize, Default, Debug, PartialEq)]
pub struct AgentDefaults {
    model: Option<String>,
    effort: Option<String>,
}

/// A short name from settings, or none.
fn setting(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    (!text.is_empty() && text.len() <= 128 && !text.chars().any(char::is_control))
        .then(|| text.to_owned())
}

pub(crate) fn claude_defaults(settings: &Value) -> AgentDefaults {
    let model = setting(settings.get("model"));
    let effort = model
        .as_ref()
        .and_then(|model| {
            setting(
                settings
                    .get("modelSettings")
                    .and_then(|all| all.get(model))
                    .and_then(|one| one.get("effortLevel")),
            )
        })
        .or_else(|| setting(settings.get("effortLevel")));
    AgentDefaults { model, effort }
}

fn read_json(path: &Path) -> Value {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null)
}

#[tauri::command]
pub async fn agent_defaults(kind: Kind, profile: Option<String>) -> Result<AgentDefaults, String> {
    blocking(move || {
        Ok(match kind {
            Kind::Claude => claude_defaults(&read_json(
                &claude_folder(profile.as_deref())?.join("settings.json"),
            )),
            Kind::Opencode => {
                let home = std::env::home_dir().ok_or("The home folder was not found")?;
                let config = std::env::var_os("XDG_CONFIG_HOME")
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .unwrap_or_else(|| home.join(".config"));
                AgentDefaults {
                    model: setting(
                        read_json(&config.join("opencode").join("opencode.json")).get("model"),
                    ),
                    effort: None,
                }
            }
            Kind::Codex => AgentDefaults::default(),
        })
    })
    .await
}
