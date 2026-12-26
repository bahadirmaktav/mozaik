//! Language servers in a remote project (decision 058): the target's `clangd`, started by the
//! agent, with the same events as a local server. The renderer names a remote file
//! `mozaik-remote://<target>/<path>` in URIs; on the way out that prefix becomes `file:///`,
//! and on the way in `file:///` becomes the target's prefix again, keys of edits included.
use super::{framed::Framed, framed::rewrite, location, target};
use crate::ide::lsp::LspEvent;
use mozaik_remote::message::Program;
use serde_json::{Map, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};

static SERVERS: LazyLock<Mutex<HashMap<String, (Framed, String)>>> =
    LazyLock::new(Default::default);

const FILE: &str = "file:///";

/// Every string and object key starting with `from` gets `to` in its place.
fn uris(value: &mut Value, from: &str, to: &str) {
    let swap = |text: &str| text.strip_prefix(from).map(|rest| format!("{to}{rest}"));
    match value {
        Value::String(text) => {
            if let Some(changed) = swap(text) {
                *text = changed;
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|i| uris(i, from, to)),
        Value::Object(map) => {
            let old = std::mem::take(map);
            *map = old
                .into_iter()
                .map(|(key, mut item)| {
                    uris(&mut item, from, to);
                    (swap(&key).unwrap_or(key), item)
                })
                .collect::<Map<_, _>>();
        }
        _ => {}
    }
}

fn prefix(target: &str) -> String {
    format!("mozaik-remote://{target}/")
}

/// A remote server's id is `id`: its messages go to the target.
pub fn owns(id: &str) -> bool {
    SERVERS.lock().is_ok_and(|s| s.contains_key(id))
}

/// Starts the target's clangd for the project; rust-analyzer does not run on a target yet.
pub fn start(
    app: &tauri::AppHandle,
    id: &str,
    server: &str,
    root: &str,
    sink: impl Fn(LspEvent) + Send + Sync + 'static,
) -> Result<String, String> {
    if server != "clangd" {
        return Err(format!("{server} does not run in a remote project yet"));
    }
    let at = location(root).unwrap_or_else(|| Err("Not a remote project".into()))?;
    let remote = target(at.target)?;
    let mut args = Vec::new();
    // The build folder's compilation database, as a local CMake project gives it.
    if let Ok(place) = super::cmake::place(app, root) {
        let database = format!("{}/compile_commands.json", place.build);
        if remote.connection.stat(&database)?.is_some() {
            args.push(format!("--compile-commands-dir={}", place.build));
        }
    }
    args.push(
        if crate::ide::analysis::live_clang_tidy(app) {
            "--clang-tidy"
        } else {
            "--clang-tidy=false"
        }
        .into(),
    );
    start_with(id, root, args, sink)?;
    // Shown as the server's program in the renderer.
    Ok("clangd on the remote target".into())
}

pub(super) fn start_with(
    id: &str,
    root: &str,
    args: Vec<String>,
    sink: impl Fn(LspEvent) + Send + Sync + 'static,
) -> Result<(), String> {
    let at = location(root).unwrap_or_else(|| Err("Not a remote project".into()))?;
    let remote = target(at.target)?;
    let theirs = prefix(at.target);
    let ended = id.to_owned();
    let server = Framed::start(
        remote,
        Program::Clangd { args },
        at.path,
        move |data| rewrite(data, |value| uris(value, FILE, &theirs)),
        move || {
            if let Ok(mut servers) = SERVERS.lock() {
                servers.remove(&ended);
            }
        },
        sink,
    )?;
    SERVERS
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id.to_owned(), (server, at.target.to_owned()));
    Ok(())
}

pub fn send(id: &str, message: &str) -> Result<(), String> {
    let servers = SERVERS.lock().map_err(|e| e.to_string())?;
    let (server, target) = servers
        .get(id)
        .ok_or("The language server is not running")?;
    let ours = prefix(target);
    server.send(&rewrite(message, |value| uris(value, &ours, FILE)))
}

pub fn stop(id: &str) {
    if let Ok(servers) = SERVERS.lock()
        && let Some((server, _)) = servers.get(id)
    {
        server.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn uris_and_edit_keys_swap_both_ways() {
        let ours = prefix("box");
        let mut out = json!({"params": {"textDocument": {"uri": "mozaik-remote://box/w/a%20b.cpp"},
            "rootUri": "mozaik-remote://box/w", "text": "mozaik-remote is a word"}});
        uris(&mut out, &ours, FILE);
        assert_eq!(out["params"]["textDocument"]["uri"], "file:///w/a%20b.cpp");
        assert_eq!(out["params"]["rootUri"], "file:///w");
        assert_eq!(out["params"]["text"], "mozaik-remote is a word");
        let mut back = json!({"result": {"changes": {"file:///w/a.cpp": [
            {"newText": "x"}]}, "uri": "file:///w/b.h"}});
        uris(&mut back, FILE, &ours);
        assert!(back["result"]["changes"]["mozaik-remote://box/w/a.cpp"].is_array());
        assert_eq!(back["result"]["uri"], "mozaik-remote://box/w/b.h");
    }
}
