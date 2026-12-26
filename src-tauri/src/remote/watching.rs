//! Watches of remote folders (decision 058), held per window and owner as local ones are
//! (`watching.rs`). The agent's changes come back as the same `disk-change` event, with remote
//! paths, so documents and the Explorer react as they do to a local folder.
use super::{address, location, target};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tauri::Emitter;

struct Held {
    target: String,
    watch: u64,
}
static HELD: LazyLock<Mutex<HashMap<(String, String), Held>>> = LazyLock::new(Default::default);

fn release(held: Held) {
    if let Ok(remote) = target(&held.target) {
        let _ = remote.connection.unwatch(held.watch);
    }
}

/// Watches `folder` (a remote address) for `id` of `window`; `None` releases its watch.
pub fn set(window: &str, id: &str, folder: Option<&str>) -> Result<(), String> {
    let key = (window.to_owned(), id.to_owned());
    let old = HELD.lock().map_err(|e| e.to_string())?.remove(&key);
    if let Some(old) = old {
        release(old);
    }
    let Some(folder) = folder else {
        return Ok(());
    };
    let at = location(folder).unwrap_or_else(|| Err("Not a remote folder".into()))?;
    let watch = target(at.target)?.connection.watch(at.path)?;
    HELD.lock().map_err(|e| e.to_string())?.insert(
        key,
        Held {
            target: at.target.to_owned(),
            watch,
        },
    );
    Ok(())
}

pub fn remove_window(window: &str) {
    let Ok(mut held) = HELD.lock() else { return };
    let keys: Vec<_> = held.keys().filter(|(w, _)| w == window).cloned().collect();
    let gone: Vec<Held> = keys.iter().filter_map(|k| held.remove(k)).collect();
    drop(held);
    gone.into_iter().for_each(release);
}

/// Sends a target's changes to every window as `disk-change`, with remote paths.
pub fn report(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let (app, owner) = (app.clone(), id.to_owned());
    target(id)?.connection.on_changes(move |paths| {
        let paths: Vec<String> = paths.iter().map(|p| address(&owner, p)).collect();
        let _ = app.emit("disk-change", paths);
    });
    Ok(())
}
