//! The coding agent sessions a project was left with, so the IDE can open them again
//! (`docs/decisions/057-agent-sessions-return.md`). Only which conversations they were is kept,
//! one file per project in app data; the agents keep the conversations themselves. No process
//! stays for them. A session shown in a window belongs to it: no other window opens it as well.
use crate::{
    files::{atomic_write, digest},
    tasks::agent_terminals::{agent_home, codex_files, codex_started_in},
    terminal::{Agent, Conversation, TerminalSessions},
};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError, mpsc},
    time::{Duration, Instant},
};
use tauri::{Manager, State, WebviewWindow};

const MAX_SESSIONS: usize = 200;
/// How long the agents' files may take to answer, for example on a lost network drive.
const CHECK_TIME: Duration = Duration::from_secs(2);
/// How often a new session looks for the file its conversation is written to.
const LOOK: Duration = Duration::from_secs(2);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    id: String,
    agent: Agent,
    /// The agent's own ID; none for a Codex conversation that could not be told from another.
    #[serde(default)]
    conversation: Option<String>,
    #[serde(default)]
    name: Option<String>,
    number: u32,
    #[serde(default)]
    selected: bool,
    /// The agent wrote its conversation: without it there is nothing to come back to.
    #[serde(default)]
    started: bool,
    /// The Mozaik process that shows it, while that runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
}
impl Entry {
    fn validate(&self) -> Result<(), String> {
        uuid::Uuid::parse_str(&self.id).map_err(|_| "Invalid session ID")?;
        if let Some(conversation) = &self.conversation {
            uuid::Uuid::parse_str(conversation).map_err(|_| "Invalid conversation ID")?;
        }
        if self.agent == Agent::Opencode {
            return Err("OpenCode sessions are not kept".into());
        }
        if self.name.as_ref().is_some_and(|name| name.len() > 4096) {
            return Err("The session name is too long".into());
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Default)]
struct Project {
    root: String,
    sessions: Vec<Entry>,
}
#[derive(Serialize, Debug)]
pub struct Saved {
    sessions: Vec<Entry>,
    /// The file could not be read and was set aside.
    damaged: bool,
}
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Found {
    /// The window has it now and may open it.
    Open,
    /// Its conversation is gone, and it was taken off the list.
    Lost,
    /// Nothing was ever said in it; taken off the list too.
    Empty,
    /// The agent's files did not answer; it stays on the list.
    Unknown,
    /// Another window shows it.
    Elsewhere,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
fn lock_file(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
}

/// A new Codex session waiting for the file of its conversation.
struct Waiting {
    folder: String,
    before: HashSet<PathBuf>,
}

pub struct Store {
    directory: PathBuf,
    /// This process, whose locked file in `live` says it runs.
    process: String,
    _live: fs::File,
    gate: Mutex<()>,
    /// The sessions this process shows, by the window showing them.
    shown: Mutex<HashMap<String, String>>,
    codex: Mutex<HashMap<String, Waiting>>,
    /// The terminal of each session being followed.
    terminals: Mutex<HashMap<String, String>>,
}
impl Store {
    fn new(directory: PathBuf) -> Result<Self, String> {
        let live = directory.join("live");
        fs::create_dir_all(&live).map_err(|e| e.to_string())?;
        let process = uuid::Uuid::new_v4().to_string();
        let file = lock_file(&live.join(format!("{process}.lock"))).map_err(|e| e.to_string())?;
        file.lock_exclusive().map_err(|e| e.to_string())?;
        // Files of processes that ended; a new one may not have locked its own yet.
        for entry in fs::read_dir(&live).into_iter().flatten().flatten() {
            let old = entry
                .metadata()
                .and_then(|data| data.modified())
                .is_ok_and(|at| at.elapsed().is_ok_and(|age| age.as_secs() > 60));
            if old && lock_file(&entry.path()).is_ok_and(|f| f.try_lock_exclusive().is_ok()) {
                let _ = fs::remove_file(entry.path());
            }
        }
        Ok(Self {
            directory,
            process,
            _live: file,
            gate: Mutex::default(),
            shown: Mutex::default(),
            codex: Mutex::default(),
            terminals: Mutex::default(),
        })
    }
    fn file(&self, root: &str) -> PathBuf {
        let key = if cfg!(windows) {
            root.to_lowercase()
        } else {
            root.to_owned()
        };
        self.directory
            .join(format!("{}.json", digest(key.as_bytes())))
    }
    fn read(&self, root: &str) -> Result<(Project, bool), String> {
        let path = self.file(root);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok((Project::default(), false));
            }
            Err(e) => return Err(format!("The agent sessions cannot be read: {e}")),
        };
        if let Ok(project) = serde_json::from_slice::<Project>(&bytes)
            && project.sessions.iter().all(|s| s.validate().is_ok())
        {
            return Ok((project, false));
        }
        // Never deleted silently: it is kept beside the new one.
        let aside = path.with_extension(format!("damaged-{}", uuid::Uuid::new_v4()));
        fs::rename(&path, aside).map_err(|e| e.to_string())?;
        Ok((Project::default(), true))
    }
    /// Read, change and write under the process's gate and a lock between processes.
    fn edit<T>(
        &self,
        root: &str,
        change: impl FnOnce(&mut Vec<Entry>) -> T,
    ) -> Result<(T, bool), String> {
        let _gate = lock(&self.gate);
        let file = lock_file(&self.directory.join("sessions.lock")).map_err(|e| e.to_string())?;
        file.lock_exclusive().map_err(|e| e.to_string())?;
        let (mut project, damaged) = self.read(root)?;
        let before = project.sessions.clone();
        let result = change(&mut project.sessions);
        if project.sessions != before {
            project.root = root.to_owned();
            let bytes = serde_json::to_vec_pretty(&project).map_err(|e| e.to_string())?;
            atomic_write(&self.file(root), &bytes)?;
        }
        Ok((result, damaged))
    }
    fn is_shown(&self, entry: &Entry) -> bool {
        match &entry.owner {
            None => false,
            Some(owner) if *owner == self.process => lock(&self.shown).contains_key(&entry.id),
            Some(owner) => {
                // A process's lock goes with it, however it ended.
                uuid::Uuid::parse_str(owner).is_ok()
                    && fs::OpenOptions::new()
                        .read(true)
                        .write(true)
                        .open(self.directory.join("live").join(format!("{owner}.lock")))
                        .is_ok_and(|file| file.try_lock_exclusive().is_err())
            }
        }
    }
    fn list(&self, root: &str) -> Result<Saved, String> {
        let (sessions, damaged) = self.edit(root, |sessions| {
            sessions
                .iter()
                .filter(|entry| !self.is_shown(entry))
                .cloned()
                .collect()
        })?;
        Ok(Saved { sessions, damaged })
    }
    /// Keeps a window's sessions, in their order. What Rust learned of them stays.
    fn put(&self, window: &str, root: &str, mut own: Vec<Entry>) -> Result<(), String> {
        own.iter().try_for_each(Entry::validate)?;
        self.edit(root, |sessions| {
            for entry in &mut own {
                let known = sessions.iter().find(|known| known.id == entry.id);
                entry.started = known.is_some_and(|known| known.started);
                if entry.conversation.is_none() {
                    entry.conversation = known.and_then(|known| known.conversation.clone());
                }
                entry.owner = Some(self.process.clone());
                lock(&self.shown).insert(entry.id.clone(), window.to_owned());
            }
            sessions.retain(|known| !own.iter().any(|entry| entry.id == known.id));
            sessions.append(&mut own);
            // The oldest go first, whatever made so many.
            let extra = sessions.len().saturating_sub(MAX_SESSIONS);
            sessions.drain(..extra);
        })
        .map(|_| ())
    }
    fn remove(&self, root: &str, ids: &[String]) -> Result<(), String> {
        self.edit(root, |sessions| {
            sessions.retain(|entry| !ids.contains(&entry.id));
        })?;
        self.release(ids);
        Ok(())
    }
    /// The sessions end here but stay on the list.
    fn release(&self, ids: &[String]) {
        lock(&self.shown).retain(|id, _| !ids.contains(id));
    }
    fn release_window(&self, window: &str) {
        lock(&self.shown).retain(|_, owner| owner != window);
    }
    /// Gives the window those of the sessions whose conversations are still there.
    fn take(
        &self,
        window: &str,
        root: &str,
        ids: &[String],
        check: impl Fn(&Entry) -> Option<bool> + Send + 'static,
    ) -> Result<Vec<(Entry, Found)>, String> {
        let (asked, _) = self.edit(root, |sessions| {
            sessions
                .iter_mut()
                .filter(|entry| ids.contains(&entry.id))
                .map(|entry| {
                    let free = !self.is_shown(entry);
                    if free {
                        entry.owner = Some(self.process.clone());
                        lock(&self.shown).insert(entry.id.clone(), window.to_owned());
                    }
                    (entry.clone(), free)
                })
                .collect::<Vec<_>>()
        })?;
        // Apart, so files that never answer hold neither the window nor the list.
        let (answer, answers) = mpsc::channel();
        let free: Vec<Entry> = asked
            .iter()
            .filter(|(_, free)| *free)
            .map(|(entry, _)| entry.clone())
            .collect();
        std::thread::spawn(move || {
            for entry in free {
                let there = check(&entry);
                if answer.send((entry.id, there)).is_err() {
                    break;
                }
            }
        });
        let until = Instant::now() + CHECK_TIME;
        let mut there = HashMap::new();
        while let Ok((id, found)) =
            answers.recv_timeout(until.saturating_duration_since(Instant::now()))
        {
            there.insert(id, found);
        }
        let found: Vec<(Entry, Found)> = asked
            .into_iter()
            .map(|(entry, free)| {
                let found = match there.get(&entry.id).copied().flatten() {
                    _ if !free => Found::Elsewhere,
                    Some(true) => Found::Open,
                    Some(false) if entry.started => Found::Lost,
                    Some(false) => Found::Empty,
                    None => Found::Unknown,
                };
                (entry, found)
            })
            .collect();
        let of = |wanted: &[Found]| -> Vec<String> {
            found
                .iter()
                .filter(|(_, found)| wanted.contains(found))
                .map(|(entry, _)| entry.id.clone())
                .collect()
        };
        self.release(&of(&[Found::Unknown]));
        self.remove(root, &of(&[Found::Lost, Found::Empty]))?;
        Ok(found)
    }
    /// The agent wrote the session's conversation.
    fn started(&self, root: &str, id: &str, conversation: Option<String>) {
        let _ = self.edit(root, |sessions| {
            if let Some(entry) = sessions.iter_mut().find(|entry| entry.id == id) {
                entry.started = true;
                if conversation.is_some() {
                    entry.conversation = conversation;
                }
            }
        });
    }
    /// The new files among `files`, all in one folder, belong to the sessions there that were
    /// given something to do. One file and one session are a pair; otherwise nobody can tell,
    /// and each of them later opens on Codex's own list. Returns what was learned, by session.
    fn pair(
        &self,
        id: &str,
        files: &[(PathBuf, String)],
        asked: impl Fn(&str) -> bool,
    ) -> Vec<(String, Option<String>)> {
        let mut waiting = lock(&self.codex);
        let Some(own) = waiting.get(id) else {
            return Vec::new();
        };
        let new: Vec<&(PathBuf, String)> = files
            .iter()
            .filter(|(file, _)| !own.before.contains(file))
            .collect();
        if new.is_empty() {
            return Vec::new();
        }
        let rivals: Vec<String> = waiting
            .iter()
            .filter(|(id, other)| other.folder == own.folder && asked(id))
            .map(|(id, _)| id.clone())
            .collect();
        let conversation = (new.len() == 1 && rivals.len() == 1).then(|| new[0].1.clone());
        for id in &rivals {
            waiting.remove(id);
        }
        // They are known now: no session still waiting is given one of them.
        for other in waiting.values_mut() {
            other
                .before
                .extend(new.iter().map(|(file, _)| file.clone()));
        }
        rivals
            .into_iter()
            .map(|id| (id, conversation.clone()))
            .collect()
    }
}

/// Whether a conversation is there; `None` when the agent's folder cannot say.
fn there(entry: &Entry, home: Option<PathBuf>) -> Option<bool> {
    let home = home?;
    match (entry.agent, &entry.conversation) {
        (Agent::Claude, Some(conversation)) => claude_there(&home, conversation),
        (Agent::Claude, None) => Some(false),
        // Codex's own list opens, if it has one.
        (_, None) if entry.started => fs::read_dir(home.join("sessions")).ok().map(|_| true),
        (_, None) => Some(false),
        (_, Some(conversation)) => codex_there(&home.join("sessions"), conversation, 3),
    }
}
/// Claude's `projects/<project>/<conversation>.jsonl`.
fn claude_there(home: &Path, conversation: &str) -> Option<bool> {
    let mut sure = true;
    for project in fs::read_dir(home.join("projects")).ok()? {
        let Ok(project) = project else {
            sure = false;
            continue;
        };
        match fs::metadata(project.path().join(format!("{conversation}.jsonl"))) {
            Ok(_) => return Some(true),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) => {}
            Err(_) => sure = false,
        }
    }
    sure.then_some(false)
}
/// Codex's `sessions/<year>/<month>/<day>/…-<conversation>.jsonl`.
fn codex_there(folder: &Path, conversation: &str, depth: usize) -> Option<bool> {
    let mut sure = true;
    for entry in fs::read_dir(folder).ok()? {
        let Ok(entry) = entry else {
            sure = false;
            continue;
        };
        if depth == 0 {
            if entry.file_name().to_string_lossy().contains(conversation) {
                return Some(true);
            }
        } else if entry.path().is_dir() {
            match codex_there(&entry.path(), conversation, depth - 1) {
                Some(true) => return Some(true),
                Some(false) => {}
                None => sure = false,
            }
        }
    }
    sure.then_some(false)
}
fn home(agent: Agent) -> Option<PathBuf> {
    match agent {
        Agent::Claude => agent_home("CLAUDE_CONFIG_DIR", ".claude"),
        _ => agent_home("CODEX_HOME", ".codex"),
    }
}
/// A conversation of Codex's own interface, not one of a subagent, an editor or a script.
fn interactive(file: &Path) -> bool {
    use std::io::BufRead;
    let mut first = String::new();
    fs::File::open(file)
        .and_then(|file| io::BufReader::new(file).read_line(&mut first))
        .is_ok()
        && serde_json::from_str::<serde_json::Value>(&first).is_ok_and(|meta| {
            meta.pointer("/payload/source")
                .is_none_or(|source| source == "cli")
        })
}

/// Learns when a new session's conversation was written, and which it is.
pub struct Follower {
    root: String,
    entry: String,
    agent: Agent,
    conversation: Option<String>,
    home: PathBuf,
    folder: String,
}
impl Follower {
    /// Before the agent starts, so its files can be told from those already there.
    pub fn new(
        app: &tauri::AppHandle,
        folder: &Path,
        agent: Agent,
        conversation: &Conversation,
    ) -> Option<Self> {
        if conversation.resume || agent == Agent::Opencode {
            return None;
        }
        let state = app.state::<AgentSessions>();
        let store = state.0.as_ref().ok()?;
        let home = home(agent)?;
        let folder = folder.to_string_lossy().into_owned();
        let root = super::project::root(&folder).ok()?;
        if agent == Agent::Codex {
            lock(&store.codex).insert(
                conversation.entry.clone(),
                Waiting {
                    folder: folder.clone(),
                    before: codex_files(&home, 2).into_iter().collect(),
                },
            );
        }
        Some(Self {
            root: root.to_string_lossy().into_owned(),
            entry: conversation.entry.clone(),
            agent,
            conversation: conversation.id.clone(),
            home,
            folder,
        })
    }
    /// Looks until the conversation is there or the session ended. Nothing is read before the
    /// user pressed Enter in it.
    pub fn start(self, app: tauri::AppHandle, sessions: TerminalSessions, terminal: String) {
        let Ok(store) = app.state::<AgentSessions>().0.clone() else {
            return;
        };
        lock(&store.terminals).insert(self.entry.clone(), terminal.clone());
        std::thread::spawn(move || {
            while sessions.running(&terminal) {
                std::thread::sleep(LOOK);
                if sessions.asked(&terminal) && self.look(&store, &sessions) {
                    break;
                }
            }
            lock(&store.codex).remove(&self.entry);
            lock(&store.terminals).remove(&self.entry);
        });
    }
    fn look(&self, store: &Store, sessions: &TerminalSessions) -> bool {
        if self.agent == Agent::Claude {
            let there = self
                .conversation
                .as_deref()
                .and_then(|conversation| claude_there(&self.home, conversation))
                == Some(true);
            if there {
                store.started(&self.root, &self.entry, None);
            }
            return there;
        }
        // Another session's look may have settled this one.
        let Some(before) = lock(&store.codex)
            .get(&self.entry)
            .map(|own| own.before.clone())
        else {
            return true;
        };
        let files: Vec<(PathBuf, String)> = codex_files(&self.home, 2)
            .into_iter()
            .filter(|file| !before.contains(file) && interactive(file))
            .filter_map(|file| {
                let conversation = codex_started_in(&file, &self.folder)?;
                Some((file, conversation))
            })
            .collect();
        let terminals = lock(&store.terminals).clone();
        let learned = store.pair(&self.entry, &files, |entry| {
            terminals
                .get(entry)
                .is_some_and(|terminal| sessions.asked(terminal))
        });
        for (entry, conversation) in &learned {
            store.started(&self.root, entry, conversation.clone());
        }
        learned.iter().any(|(entry, _)| *entry == self.entry)
    }
}

/// Without its folder Mozaik and the agents still start; only nothing is kept.
pub struct AgentSessions(Result<Arc<Store>, String>);
impl AgentSessions {
    pub fn new(directory: PathBuf) -> Self {
        Self(Store::new(directory).map(Arc::new))
    }
    pub fn release_window(&self, window: &str) {
        if let Ok(store) = &self.0 {
            store.release_window(window);
        }
    }
}

async fn with<T: Send + 'static>(
    state: &AgentSessions,
    root: String,
    work: impl FnOnce(&Store, &str) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let store = state.0.clone()?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = super::project::root(&root)?;
        work(&store, &root.to_string_lossy())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The project's sessions no window shows.
#[tauri::command]
pub async fn agent_sessions_list(
    state: State<'_, AgentSessions>,
    root: String,
) -> Result<Saved, String> {
    with(&state, root, |store, root| store.list(root)).await
}
#[tauri::command]
pub async fn agent_sessions_put(
    window: WebviewWindow,
    state: State<'_, AgentSessions>,
    root: String,
    sessions: Vec<Entry>,
) -> Result<(), String> {
    let label = window.label().to_owned();
    with(&state, root, move |store, root| {
        store.put(&label, root, sessions)
    })
    .await
}
#[tauri::command]
pub async fn agent_sessions_remove(
    state: State<'_, AgentSessions>,
    root: String,
    ids: Vec<String>,
) -> Result<(), String> {
    with(&state, root, move |store, root| store.remove(root, &ids)).await
}
#[tauri::command]
pub fn agent_sessions_release(state: State<AgentSessions>, ids: Vec<String>) {
    if let Ok(store) = &state.0 {
        store.release(&ids);
    }
}
#[tauri::command]
pub async fn agent_sessions_take(
    window: WebviewWindow,
    state: State<'_, AgentSessions>,
    root: String,
    ids: Vec<String>,
) -> Result<Vec<(Entry, Found)>, String> {
    let label = window.label().to_owned();
    with(&state, root, move |store, root| {
        store.take(&label, root, &ids, |entry| there(entry, home(entry.agent)))
    })
    .await
}

#[cfg(test)]
mod tests;
