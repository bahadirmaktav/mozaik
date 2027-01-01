//! The branch each folder of the Agent's list is on, read from its repository's `HEAD` file:
//! no Git process runs (decision 059).
use crate::directory::blocking;
use std::{
    fs,
    path::{Path, PathBuf},
};

/// The most folders one call reads.
const MAX_FOLDERS: usize = 200;

/// The Git folder of the repository `folder` is in: `.git`, or the one a worktree's or a
/// submodule's `.git` file names.
fn git_folder(folder: &Path) -> Option<PathBuf> {
    folder.ancestors().find_map(|parent| {
        let git = parent.join(".git");
        if git.is_dir() {
            return Some(git);
        }
        let text = fs::read_to_string(&git).ok()?;
        Some(parent.join(text.strip_prefix("gitdir:")?.trim()))
    })
}

/// The branch checked out in `folder`, a detached commit's short id, or none.
pub(crate) fn branch(folder: &Path) -> Option<String> {
    let head = fs::read_to_string(git_folder(folder)?.join("HEAD")).ok()?;
    let head = head.trim();
    if let Some(name) = head.strip_prefix("ref: refs/heads/") {
        // `.invalid` stands there in a repository that keeps its refs in another format.
        return (!name.is_empty() && !name.starts_with('.')).then(|| name.to_owned());
    }
    (head.len() >= 40 && head.chars().all(|c| c.is_ascii_hexdigit())).then(|| head[..7].to_owned())
}

/// The branch of each folder, in their order.
#[tauri::command]
pub async fn agent_branches(folders: Vec<String>) -> Result<Vec<Option<String>>, String> {
    if folders.len() > MAX_FOLDERS {
        return Err("Too many folders".into());
    }
    blocking(move || {
        Ok(folders
            .iter()
            .map(Path::new)
            .map(|folder| folder.is_absolute().then(|| branch(folder)).flatten())
            .collect())
    })
    .await
}
