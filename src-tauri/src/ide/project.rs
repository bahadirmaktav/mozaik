use crate::files::{self, FileData, SaveRequest, atomic_write};
pub use files_core::search::{Match, Query, pattern};
use regex::NoExpand;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectSettings {
    pub format_on_save: bool,
    pub tab_size: u8,
    pub insert_spaces: bool,
    /// Glob patterns (gitignore syntax) left out of quick open and project search.
    pub exclude: Vec<String>,
    pub cmake: crate::ide::cmake::ProjectCMake,
    pub cargo: crate::ide::cargo::ProjectCargo,
}
impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            format_on_save: false,
            tab_size: 4,
            insert_spaces: true,
            exclude: Vec::new(),
            cmake: Default::default(),
            cargo: Default::default(),
        }
    }
}
impl ProjectSettings {
    fn validate(&self) -> Result<(), String> {
        if !(1..=16).contains(&self.tab_size) {
            return Err("Tab size must be between 1 and 16".into());
        }
        if self.exclude.len() > 100
            || self
                .exclude
                .iter()
                .any(|p| p.trim().is_empty() || p.len() > 200 || p.contains('\n'))
        {
            return Err("Exclude patterns must be 1–200 characters, at most 100 of them".into());
        }
        self.cmake.validate()?;
        self.cargo.validate()
    }
}

/// An existing directory, canonical, so the same folder always has the same key.
/// What the IDE cannot do on a remote target yet (decision 058, later steps of its plan).
pub const NOT_REMOTE: &str = "Not available in a remote project yet";
pub fn root(path: &str) -> Result<PathBuf, String> {
    if crate::remote::location(path).is_some() {
        return Err(NOT_REMOTE.into());
    }
    let path = Path::new(path)
        .canonicalize()
        .map_err(|e| format!("Project folder is missing or inaccessible: {e}"))?;
    if !path.is_dir() {
        return Err("A project must be a folder".into());
    }
    Ok(path)
}
fn inside(root: &Path, path: &str) -> Result<PathBuf, String> {
    if crate::remote::location(path).is_some() {
        return Err(NOT_REMOTE.into());
    }
    let path = Path::new(path)
        .canonicalize()
        .map_err(|e| format!("File is missing or inaccessible: {e}"))?;
    if !path.starts_with(root) {
        return Err("The file is outside the project".into());
    }
    Ok(path)
}
pub fn display(path: &Path) -> String {
    crate::directory::display(path)
}
/// The key a project had in the app's stores (settings, SonarQube, coverage, debugging) before
/// roots were shown without Windows' `\\?\` prefix (2027-01-01): read when the new key is
/// missing, dropped when the entry is written again.
pub fn old_key(root: &Path) -> String {
    root.to_string_lossy().into_owned()
}
/// A project's entry taken out of a store by its key, else by its old one.
pub fn take<V>(all: &mut BTreeMap<String, V>, root: &Path) -> Option<V> {
    all.remove(&display(root))
        .or_else(|| all.remove(&old_key(root)))
}
/// A project's entry in a store, moved from its old key if it had one.
pub fn entry<'a, V: Default>(all: &'a mut BTreeMap<String, V>, root: &Path) -> &'a mut V {
    let kept = take(all, root).unwrap_or_default();
    all.entry(display(root)).or_insert(kept)
}
/// Stores a project's entry under its key; one under its old key goes.
pub fn put<V>(all: &mut BTreeMap<String, V>, root: &Path, value: V) {
    all.remove(&old_key(root));
    all.insert(display(root), value);
}

/// Files under the root, honouring `.gitignore` (also outside Git repositories), the
/// project's exclude patterns and skipping `.git`.
#[derive(Serialize)]
pub struct ProjectFiles {
    pub(crate) files: Vec<String>,
    pub(crate) truncated: bool,
}
/// The files the walk finds or, with `ignored`, only those that `.gitignore` leaves out
/// (`files_core::search`, shared with the remote agent).
pub fn files(root: &Path, exclude: &[String], ignored: bool) -> Result<ProjectFiles, String> {
    let (files, truncated) = files_core::search::files(root, exclude, ignored)?;
    Ok(ProjectFiles { files, truncated })
}

#[derive(Serialize)]
pub struct FileMatches {
    pub(crate) path: String,
    pub(crate) relative: String,
    pub(crate) revision: String,
    pub(crate) matches: Vec<Match>,
}
#[derive(Serialize)]
pub struct SearchResult {
    pub(crate) files: Vec<FileMatches>,
    pub(crate) truncated: bool,
    /// Files left out because they are not text or too large.
    pub(crate) skipped: u32,
}
/// The project's text files that match, in every encoding a file opens in.
pub fn search(root: &Path, query: &Query, exclude: &[String]) -> Result<SearchResult, String> {
    let searched = files_core::search::search(root, query, exclude, |path, bytes| {
        files::decode(path, bytes)
            .ok()
            .map(|file| (file.text, file.revision))
    })?;
    Ok(SearchResult {
        files: searched
            .found
            .into_iter()
            .map(|found| FileMatches {
                path: display(&found.path),
                relative: found.relative,
                revision: found.revision,
                matches: found.matches,
            })
            .collect(),
        truncated: searched.truncated,
        skipped: searched.skipped,
    })
}

/// Replaces every match, line by line, exactly as `search` reported them. `$1` style groups
/// expand only for regular expressions.
pub fn replace_text(text: &str, query: &Query, replacement: &str) -> Result<String, String> {
    let pattern = pattern(query)?;
    Ok(text
        .split('\n')
        .map(|line| {
            if query.regex {
                pattern.replace_all(line, replacement)
            } else {
                pattern.replace_all(line, NoExpand(replacement))
            }
        })
        .collect::<Vec<_>>()
        .join("\n"))
}

#[derive(Deserialize)]
pub struct Target {
    path: String,
    revision: String,
}
#[derive(Serialize)]
pub struct Replaced {
    path: String,
    error: Option<String>,
    file: Option<FileData>,
}
/// Rewrites closed files only when they still have the searched revision; a changed file is
/// reported, not overwritten. Each file is replaced atomically with its encoding kept.
pub fn replace(
    root: &Path,
    query: &Query,
    replacement: &str,
    targets: &[Target],
) -> Result<Vec<Replaced>, String> {
    replace_each(
        query,
        replacement,
        targets,
        |path| inside(root, path).and_then(|path| files::read(&path)),
        |path, request, revision| {
            inside(root, path).and_then(|path| files::save(&path, request, Some(revision)))
        },
    )
}
/// `replace` with a file's reading and its revision-checked save given: here, or on a remote
/// target (`remote/search.rs`).
pub fn replace_each(
    query: &Query,
    replacement: &str,
    targets: &[Target],
    read: impl Fn(&str) -> Result<FileData, String>,
    save: impl Fn(&str, &SaveRequest, &str) -> Result<FileData, String>,
) -> Result<Vec<Replaced>, String> {
    pattern(query)?;
    Ok(targets
        .iter()
        .map(|target| {
            let outcome = (|| {
                let current = read(&target.path)?;
                if current.revision != target.revision {
                    return Err(files::CHANGED_ON_DISK.into());
                }
                // Saving would make its line endings one kind; only an open editor's save does.
                if current.mixed {
                    return Err(
                        "The file mixes line endings; open it and replace there to save it with one kind"
                            .into(),
                    );
                }
                let text = replace_text(&current.text, query, replacement)?;
                save(
                    &target.path,
                    &SaveRequest {
                        path: None,
                        text,
                        revision: None,
                        bom: current.bom,
                        ending: current.ending.clone(),
                        encoding: current.encoding.clone(),
                        name: current.name.clone(),
                        excluded_paths: Vec::new(),
                    },
                    &target.revision,
                )
            })();
            match outcome {
                Ok(file) => Replaced {
                    path: target.path.clone(),
                    error: None,
                    file: Some(file),
                },
                Err(error) => Replaced {
                    path: target.path.clone(),
                    error: Some(error),
                    file: None,
                },
            }
        })
        .collect())
}

static SETTINGS: Mutex<()> = Mutex::new(());
fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("ide-projects.json"))
}
fn stored(path: &Path) -> Result<BTreeMap<String, ProjectSettings>, String> {
    if !path.exists() {
        return Ok(BTreeMap::new());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|_| {
        format!(
            "The IDE project settings file is damaged and was left unchanged: {}",
            path.display()
        )
    })
}
pub fn settings_for(app: &tauri::AppHandle, root: &Path) -> Result<ProjectSettings, String> {
    let _guard = SETTINGS.lock().map_err(|e| e.to_string())?;
    let mut all = stored(&settings_path(app)?)?;
    Ok(take(&mut all, root).unwrap_or_default())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}
#[derive(Serialize)]
pub struct Opened {
    root: String,
    name: String,
    settings: ProjectSettings,
}
fn opened(app: &tauri::AppHandle, root: PathBuf) -> Result<Opened, String> {
    Ok(Opened {
        name: root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| display(&root)),
        settings: settings_for(app, &root)?,
        root: display(&root),
    })
}
/// Shows the folder picker; with `path` reopens a known folder (for example a project
/// panel that is still open).
#[tauri::command]
pub async fn project_open(
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<Option<Opened>, String> {
    let path = match path {
        Some(path) => path,
        None => {
            let Some(folder) = rfd::AsyncFileDialog::new()
                .set_title("Open project folder")
                .pick_folder()
                .await
            else {
                return Ok(None);
            };
            folder.path().to_string_lossy().into_owned()
        }
    };
    if crate::remote::location(&path).is_some() {
        // Never remembered: a remote project opens only from its target, never at startup.
        let root = blocking(move || crate::remote::files::folder(&path)).await?;
        return Ok(Some(Opened {
            name: crate::remote::location(&root)
                .and_then(Result::ok)
                .map(|l| crate::remote::name(l.path))
                .unwrap_or_default(),
            settings: settings_for(&app, Path::new(&root))?,
            root,
        }));
    }
    let root = root(&path)?;
    let project = opened(&app, root)?;
    // Only a convenience for the next IDE: a failure here must not fail the opening.
    let _ = remember(&app, &project.root);
    Ok(Some(project))
}

/// How many folders Add to Workspace: IDE offers, and files or folders the Text Editor does.
const RECENT_LIMIT: usize = 10;
/// `ide-recent.json`: the folders opened last, newest first. `root` (the newest) is what
/// earlier versions wrote and read, kept so they still find it.
#[derive(Serialize, Deserialize, Default)]
struct Recent {
    #[serde(default)]
    root: Option<String>,
    #[serde(default)]
    roots: Vec<String>,
}
impl Recent {
    fn list(self) -> Vec<String> {
        let mut roots = self.roots;
        if let Some(root) = self.root
            && !roots.iter().any(|r| same_root(r, &root))
        {
            roots.insert(0, root);
        }
        roots
    }
}
fn same_root(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}
/// `root` first, without its older place, at most `RECENT_LIMIT`.
pub fn remembered(mut roots: Vec<String>, root: &str) -> Vec<String> {
    roots.retain(|r| !same_root(r, root));
    roots.insert(0, root.to_owned());
    roots.truncate(RECENT_LIMIT);
    roots
}
/// The folders the IDE opened last, newest first (Tasks offers them as repositories).
pub fn recent_folders(app: &tauri::AppHandle) -> Vec<String> {
    read_recent(app)
}
fn read_recent(app: &tauri::AppHandle) -> Vec<String> {
    let listed = recent_path(app)
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<Recent>(&bytes).ok())
        .map(Recent::list)
        .unwrap_or_default();
    // Earlier versions kept Windows' `\\?\` form; each folder once, as it is shown.
    let mut roots: Vec<String> = Vec::new();
    for root in listed.iter().map(|r| crate::directory::plain_text(r)) {
        if !roots.iter().any(|r| same_root(r, &root)) {
            roots.push(root);
        }
    }
    roots
}
/// The remembered folders that still exist, without tasks' own worktrees and clones.
fn offered_recent(app: &tauri::AppHandle) -> impl Iterator<Item = String> {
    let tasks = crate::tasks::agents::task_folders(app);
    read_recent(app)
        .into_iter()
        .filter(move |r| root(r).is_ok() && !crate::tasks::agents::inside_any(&tasks, Path::new(r)))
}
fn recent_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("ide-recent.json"))
}
fn remember(app: &tauri::AppHandle, root: &str) -> Result<(), String> {
    let path = recent_path(app)?;
    fs::create_dir_all(path.parent().ok_or("Invalid settings directory")?)
        .map_err(|e| e.to_string())?;
    let roots = remembered(read_recent(app), root);
    let recent = Recent {
        root: roots.first().cloned(),
        roots,
    };
    atomic_write(
        &path,
        &serde_json::to_vec_pretty(&recent).map_err(|e| e.to_string())?,
    )
}
/// The folder opened last, while it still exists; the first IDE of a window reopens it.
#[tauri::command]
pub fn project_recent(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(offered_recent(&app).next())
}
/// The folders opened last that still exist, newest first, for Add to Workspace: IDE.
#[tauri::command]
pub async fn project_recents(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    blocking(move || Ok(offered_recent(&app).collect())).await
}
#[tauri::command]
pub async fn project_files(
    app: tauri::AppHandle,
    root: String,
    ignored: bool,
) -> Result<ProjectFiles, String> {
    blocking(move || {
        if crate::remote::location(&root).is_some() {
            let exclude = settings_for(&app, Path::new(&root))?.exclude;
            return crate::remote::search::files(&root, &exclude, ignored);
        }
        let root = self::root(&root)?;
        files(&root, &settings_for(&app, &root)?.exclude, ignored)
    })
    .await
}
#[tauri::command]
pub async fn project_search(
    app: tauri::AppHandle,
    root: String,
    query: Query,
) -> Result<SearchResult, String> {
    blocking(move || {
        if crate::remote::location(&root).is_some() {
            let exclude = settings_for(&app, Path::new(&root))?.exclude;
            return crate::remote::search::search(&root, &query, &exclude);
        }
        let root = self::root(&root)?;
        search(&root, &query, &settings_for(&app, &root)?.exclude)
    })
    .await
}
/// The replacement for one open document, so editor buffers get exactly what files get.
#[tauri::command]
pub fn project_replace_text(
    text: String,
    query: Query,
    replacement: String,
) -> Result<String, String> {
    replace_text(&text, &query, &replacement)
}
#[tauri::command]
pub async fn project_replace(
    root: String,
    query: Query,
    replacement: String,
    targets: Vec<Target>,
) -> Result<Vec<Replaced>, String> {
    blocking(move || {
        if crate::remote::location(&root).is_some() {
            return crate::remote::search::replace(&root, &query, &replacement, &targets);
        }
        replace(&self::root(&root)?, &query, &replacement, &targets)
    })
    .await
}
#[tauri::command]
pub fn project_set_settings(
    app: tauri::AppHandle,
    root: String,
    settings: ProjectSettings,
) -> Result<ProjectSettings, String> {
    settings.validate()?;
    for pattern in &settings.exclude {
        ignore::gitignore::GitignoreBuilder::new("")
            .add_line(None, pattern)
            .map_err(|e| format!("Invalid exclude pattern {pattern}: {e}"))?;
    }
    // A remote project's settings are kept under its address, as `settings_for` reads them.
    let root = match crate::remote::location(&root) {
        Some(_) => PathBuf::from(root),
        None => self::root(&root)?,
    };
    let _guard = SETTINGS.lock().map_err(|e| e.to_string())?;
    let path = settings_path(&app)?;
    let mut all = stored(&path)?;
    all.remove(&old_key(&root));
    if settings == ProjectSettings::default() {
        all.remove(&display(&root));
    } else {
        all.insert(display(&root), settings.clone());
    }
    fs::create_dir_all(path.parent().ok_or("Invalid settings directory")?)
        .map_err(|e| e.to_string())?;
    atomic_write(
        &path,
        &serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?,
    )?;
    Ok(settings)
}

/// The CMake target name for a folder: its letters, digits and `_`, never empty.
fn cmake_name(folder: &str) -> String {
    let name: String = folder
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect::<String>()
        .trim_matches('_')
        .to_owned();
    match name.chars().next() {
        None => "app".into(),
        Some(c) if c.is_ascii_digit() => format!("app_{name}"),
        Some(_) => name,
    }
}
/// A starter CMake project in an empty folder: a `main.cpp` and the `CMakeLists.txt` that
/// builds it as an executable. Hidden entries (`.git`, `.gitignore`) may already be there;
/// anything else refuses, and no file is ever replaced.
fn create_cmake(root: &Path) -> Result<Vec<PathBuf>, String> {
    let entries = fs::read_dir(root).map_err(|e| format!("Could not read the folder: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_name().to_string_lossy().starts_with('.') {
            return Err(
                "The project folder is not empty: a new CMake project needs an empty folder".into(),
            );
        }
    }
    let name = cmake_name(
        &root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
    );
    let files = [
        (
            "CMakeLists.txt",
            format!(
                "cmake_minimum_required(VERSION 3.16)\n\
                 project({name} LANGUAGES CXX)\n\
                 \n\
                 set(CMAKE_CXX_STANDARD 17)\n\
                 set(CMAKE_CXX_STANDARD_REQUIRED ON)\n\
                 set(CMAKE_EXPORT_COMPILE_COMMANDS ON)\n\
                 \n\
                 add_executable({name} main.cpp)\n"
            ),
        ),
        (
            "main.cpp",
            "#include <iostream>\n\
             \n\
             int main() {\n    std::cout << \"Hello, world!\\n\";\n    return 0;\n}\n"
                .to_owned(),
        ),
    ];
    let mut written = Vec::new();
    for (file, text) in files {
        let path = root.join(file);
        let result = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .and_then(|mut f| {
                std::io::Write::write_all(&mut f, text.as_bytes())?;
                f.sync_all()
            });
        if let Err(e) = result {
            return Err(format!("Could not create {file}: {e}"));
        }
        written.push(path);
    }
    Ok(written)
}
/// IDE: New CMake Project; the files it wrote, `main.cpp` last.
#[tauri::command]
pub async fn project_create_cmake(root: String) -> Result<Vec<String>, String> {
    blocking(move || {
        let root = self::root(&root)?;
        Ok(create_cmake(&root)?.iter().map(|p| display(p)).collect())
    })
    .await
}

#[cfg(test)]
mod tests;
