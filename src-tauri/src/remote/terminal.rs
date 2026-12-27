//! Terminals on a remote target (decision 058): the user's shell started by the agent on a
//! terminal of its own, with the same events as a local terminal (`terminal.rs`), so the
//! renderer's terminal works unchanged. Only a tab's close or the connection ends one.
use super::{location, target};
use crate::terminal::TerminalEvent;
use mozaik_remote::{
    client::Event,
    message::{Program, Size},
};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, LazyLock, Mutex},
};
use tauri::ipc::Channel;

/// Output the renderer was sent and has not acknowledged: its UTF-16 length (what the renderer
/// counts) and the bytes it came from (what the agent counts).
#[derive(Default)]
struct Ledger {
    sent: VecDeque<(u64, u64)>,
    /// Acknowledged UTF-16 units not yet covering a whole entry.
    acked: u64,
}
impl Ledger {
    /// The agent's bytes that `units` more acknowledged units cover.
    fn ack(&mut self, units: u64) -> u64 {
        self.acked += units;
        let mut bytes = 0;
        while let Some(&(length, size)) = self.sent.front() {
            if self.acked < length {
                break;
            }
            self.acked -= length;
            bytes += size;
            self.sent.pop_front();
        }
        bytes
    }
}

/// Text of the bytes so far; an incomplete character at the end waits for the next chunk.
pub(super) fn text(tail: &mut Vec<u8>, chunk: &[u8]) -> String {
    tail.extend_from_slice(chunk);
    let cut = match std::str::from_utf8(tail) {
        Ok(_) => tail.len(),
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        Err(_) => tail.len(),
    };
    let rest = tail.split_off(cut);
    let text = String::from_utf8_lossy(tail).into_owned();
    *tail = rest;
    text
}

struct Session {
    target: Arc<super::Target>,
    process: u64,
    ledger: Arc<Mutex<Ledger>>,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Session>>>> = LazyLock::new(Default::default);

fn session(id: &str) -> Result<Arc<Session>, String> {
    SESSIONS
        .lock()
        .map_err(|e| e.to_string())?
        .get(id)
        .cloned()
        .ok_or_else(|| "The terminal has ended".into())
}

fn size(cols: u16, rows: u16) -> Result<Size, String> {
    if (2..=1000).contains(&cols) && (1..=1000).contains(&rows) {
        Ok(Size { cols, rows })
    } else {
        Err("Invalid terminal size".into())
    }
}

/// A run target of a remote CMake project, as the renderer names it.
#[derive(serde::Deserialize)]
pub struct Run {
    root: String,
    target: String,
}

#[derive(Serialize)]
pub struct Started {
    shell: String,
    cwd: String,
    warning: Option<String>,
}

/// The user's shell in `directory` on its target, on a terminal of `cols` × `rows`; with
/// `run`, a program the project built, found from its target name, never from a path.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn remote_create_terminal(
    app: tauri::AppHandle,
    id: String,
    directory: Option<String>,
    run: Option<Run>,
    cols: u16,
    rows: u16,
    events: Channel<TerminalEvent>,
) -> Result<Started, String> {
    let size = size(cols, rows)?;
    tauri::async_runtime::spawn_blocking(move || {
        // A run target's session names its project, not a folder.
        let directory = directory
            .or_else(|| run.as_ref().map(|r| r.root.clone()))
            .ok_or("Not a remote folder")?;
        let place = location(&directory).unwrap_or_else(|| Err("Not a remote folder".into()))?;
        let remote = target(place.target)?;
        let ledger = Arc::new(Mutex::new(Ledger::default()));
        let shown = ledger.clone();
        let finished = id.clone();
        // Set when the shell ended before `spawn` returned: no session is kept for it.
        let ended = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let gone = ended.clone();
        let mut tail = Vec::new();
        let handler = move |event: Event| match event {
            Event::Output(bytes) | Event::Stderr(bytes) => {
                let data = text(&mut tail, &bytes);
                if let Ok(mut ledger) = shown.lock() {
                    ledger
                        .sent
                        .push_back((data.encode_utf16().count() as u64, bytes.len() as u64));
                }
                let _ = events.send(TerminalEvent::Data { data });
            }
            Event::Exited { code, signal } => {
                gone.store(true, std::sync::atomic::Ordering::SeqCst);
                if let Ok(mut sessions) = SESSIONS.lock() {
                    sessions.remove(&finished);
                }
                let signal = signal.map(|s| match s.as_str() {
                    "disconnected" => " (the connection to the remote target ended)".into(),
                    other => format!(" by {other}"),
                });
                let _ = events.send(TerminalEvent::Exit {
                    code: code.map(|c| c as u32),
                    signal,
                });
            }
        };
        let (program, cwd) = match &run {
            Some(run) => {
                let (path, args, cwd) = super::cmake::run_launch(&app, &run.root, &run.target)?;
                (Program::Target { path, args }, cwd)
            }
            None => (Program::Shell, place.path.to_owned()),
        };
        let (process, shell) = remote
            .connection
            .spawn(program, &cwd, Some(size), handler)?;
        let session = Arc::new(Session {
            target: remote,
            process,
            ledger,
        });
        let mut sessions = SESSIONS.lock().map_err(|e| e.to_string())?;
        if !ended.load(std::sync::atomic::Ordering::SeqCst) {
            sessions.insert(id, session);
        }
        Ok(Started {
            shell: run.map_or_else(|| super::name(&shell), |r| r.target),
            cwd: directory,
            warning: None,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn remote_write_terminal(id: String, data: String) -> Result<(), String> {
    let session = session(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        session
            .target
            .connection
            .input(session.process, data.as_bytes())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn remote_resize_terminal(id: String, cols: u16, rows: u16) -> Result<(), String> {
    let (session, size) = (session(&id)?, size(cols, rows)?);
    tauri::async_runtime::spawn_blocking(move || {
        session.target.connection.resize(session.process, size)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The renderer showed `size` UTF-16 units: the agent may send that much more.
#[tauri::command]
pub async fn remote_ack_terminal(id: String, size: u64) -> Result<(), String> {
    let session = session(&id)?;
    let bytes = session.ledger.lock().map_err(|e| e.to_string())?.ack(size);
    if bytes == 0 {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || {
        session.target.connection.ack(session.process, bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A tab's close: the shell is hung up, then ended.
#[tauri::command]
pub async fn remote_close_terminal(id: String) -> Result<(), String> {
    let Ok(session) = session(&id) else {
        return Ok(());
    };
    tauri::async_runtime::spawn_blocking(move || session.target.connection.kill(session.process))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_waits_for_a_split_character() {
        let mut tail = Vec::new();
        let bytes = "aş".as_bytes();
        assert_eq!(text(&mut tail, &bytes[..2]), "a");
        assert_eq!(text(&mut tail, &bytes[2..]), "ş");
        assert!(tail.is_empty());
    }

    #[test]
    fn acks_in_utf16_release_the_bytes_they_cover() {
        let mut ledger = Ledger::default();
        // "ş" is one UTF-16 unit from two bytes; "ab" two units from two bytes.
        ledger.sent.extend([(1, 2), (2, 2)]);
        assert_eq!(ledger.ack(1), 2);
        assert_eq!(ledger.ack(1), 0);
        assert_eq!(ledger.ack(1), 2);
        assert!(ledger.sent.is_empty());
    }
}
