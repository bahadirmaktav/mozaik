//! The files and folders the Text Editor opened last, and the drawings and diagrams Excalidraw
//! and Diagrams did (`text-recent.json`), apart from the IDE's folders (`ide-recent.json` in
//! `project.rs`).
use crate::{files::atomic_write, ide::project::remembered};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;

/// Newest first.
#[derive(Serialize, Deserialize, Default, Debug, PartialEq)]
#[serde(default)]
pub struct TextRecents {
    files: Vec<String>,
    folders: Vec<String>,
    /// Excalidraw's and Diagrams' files: each module offers those with its extensions.
    drawings: Vec<String>,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Folder,
    Drawing,
}

// Every window shares the file: one read and write at a time.
static WRITING: Mutex<()> = Mutex::new(());

fn read(store: &Path) -> TextRecents {
    fs::read(store)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}
/// What still exists, as what it was opened.
fn offered(store: &Path) -> TextRecents {
    let mut recents = read(store);
    recents.files.retain(|p| Path::new(p).is_file());
    recents.drawings.retain(|p| Path::new(p).is_file());
    recents.folders.retain(|p| Path::new(p).is_dir());
    recents
}
fn remember(store: &Path, kind: Kind, path: &str) -> Result<(), String> {
    let opened = Path::new(path);
    let exists = match kind {
        Kind::File | Kind::Drawing => opened.is_file(),
        Kind::Folder => opened.is_dir(),
    };
    if !opened.is_absolute() || !exists {
        return Err("Only an existing file or folder is remembered".into());
    }
    let _writing = WRITING.lock().map_err(|e| e.to_string())?;
    let mut recents = read(store);
    let list = match kind {
        Kind::File => &mut recents.files,
        Kind::Folder => &mut recents.folders,
        Kind::Drawing => &mut recents.drawings,
    };
    *list = remembered(std::mem::take(list), path);
    fs::create_dir_all(store.parent().ok_or("Invalid settings directory")?)
        .map_err(|e| e.to_string())?;
    atomic_write(
        store,
        &serde_json::to_vec_pretty(&recents).map_err(|e| e.to_string())?,
    )
}
fn store(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("text-recent.json"))
}
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

/// The files and folders opened last that still exist, for Open File and Open Folder.
#[tauri::command]
pub async fn text_recents(app: tauri::AppHandle) -> Result<TextRecents, String> {
    blocking(move || Ok(offered(&store(&app)?))).await
}
#[tauri::command]
pub async fn text_recents_add(
    app: tauri::AppHandle,
    kind: Kind,
    path: String,
) -> Result<(), String> {
    blocking(move || remember(&store(&app)?, kind, &path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_and_folders_are_remembered_apart_and_offered_while_they_exist() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("config").join("text-recent.json");
        let path = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let (a, b, folder) = (path("a.txt"), path("b.txt"), path("folder"));
        fs::write(&a, "").unwrap();
        fs::write(&b, "").unwrap();
        fs::create_dir(&folder).unwrap();
        assert_eq!(offered(&store), TextRecents::default());
        for file in [&a, &b, &a] {
            remember(&store, Kind::File, file).unwrap();
        }
        remember(&store, Kind::Folder, &folder).unwrap();
        assert!(remember(&store, Kind::File, &folder).is_err());
        assert!(remember(&store, Kind::File, "a.txt").is_err());
        let recents = offered(&store);
        assert_eq!(recents.files, [a.clone(), b.clone()]);
        assert_eq!(recents.folders, [folder]);
        fs::remove_file(&a).unwrap();
        assert_eq!(offered(&store).files, [b]);
    }
}
