//! Debugging in a remote project (decision 058): the target's `gdb` as the debug adapter,
//! started by the agent, with the same DAP events and request filter as a local session. Paths
//! in DAP messages are the target's: `source.path` and the like lose the `mozaik-remote://`
//! address on the way out and get it back on the way in. One session in the whole application.
use super::{Target, address, location, target};
use crate::ide::{
    debug::{Adapter, Plan, allowed, launch_request},
    lsp::{LspEvent, frame, read_message},
};
use mozaik_remote::{client::Event, message::Program};
use serde_json::Value;
use std::{
    io::{self, BufReader, Read},
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex, mpsc},
};

struct Session {
    id: String,
    target: Arc<Target>,
    process: u64,
    /// The target's id, for the paths of its messages.
    place: String,
}
static SESSION: LazyLock<Mutex<Option<Session>>> = LazyLock::new(Default::default);

/// A remote debug session is running (local ones check this too).
pub fn running() -> bool {
    SESSION.lock().map_or(true, |s| s.is_some())
}

/// The remote session's id is `id`: its requests go to the target.
pub fn owns(id: &str) -> bool {
    SESSION
        .lock()
        .is_ok_and(|s| s.as_ref().is_some_and(|s| s.id == id))
}

/// The stream of a process's output chunks, read as one stream by `read_message`.
struct Chunks {
    received: mpsc::Receiver<Vec<u8>>,
    rest: Vec<u8>,
}
impl Read for Chunks {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.rest.is_empty() {
            match self.received.recv() {
                Ok(chunk) => self.rest = chunk,
                Err(_) => return Ok(0),
            }
        }
        let n = buffer.len().min(self.rest.len());
        buffer[..n].copy_from_slice(&self.rest[..n]);
        self.rest.drain(..n);
        Ok(n)
    }
}

/// Rewrites every `path` string of a DAP message: `outgoing` takes the address off a remote
/// path, otherwise an absolute path on the target gets the target's address.
fn paths(value: &mut Value, place: &str, outgoing: bool) {
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if key == "path"
                    && let Value::String(path) = item
                {
                    if outgoing {
                        if let Some(Ok(at)) = location(path)
                            && at.target == place
                        {
                            *path = at.path.to_owned();
                        }
                    } else if path.starts_with('/') {
                        *path = address(place, path);
                    }
                } else {
                    paths(item, place, outgoing);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|i| paths(i, place, outgoing)),
        _ => {}
    }
}

/// Starts the target's GDB in the project folder; DAP messages come back on `sink`.
pub fn start(
    id: &str,
    root: &str,
    local_busy: bool,
    sink: impl Fn(LspEvent) + Send + Sync + 'static,
) -> Result<(), String> {
    let at = location(root).unwrap_or_else(|| Err("Not a remote project".into()))?;
    let remote = target(at.target)?;
    let mut session = SESSION.lock().map_err(|e| e.to_string())?;
    if session.is_some() || local_busy {
        return Err("A debug session is already running. Stop it first.".into());
    }
    let place = at.target.to_owned();
    // Events go through this thread: acks may not wait on the reader thread.
    let (events, received) = mpsc::channel::<Event>();
    let (process, _) = remote.connection.spawn(
        Program::Gdb {
            args: Adapter::Gdb.args(),
        },
        at.path,
        None,
        move |event| drop(events.send(event)),
    )?;
    let (chunks, stream) = mpsc::channel();
    let sink = Arc::new(sink);
    let messages = sink.clone();
    let incoming = place.clone();
    let reader = std::thread::spawn(move || {
        let mut reader = BufReader::new(Chunks {
            received: stream,
            rest: Vec::new(),
        });
        while let Ok(Some(data)) = read_message(&mut reader) {
            let data = match serde_json::from_str::<Value>(&data) {
                Ok(mut value) => {
                    paths(&mut value, &incoming, false);
                    value.to_string()
                }
                Err(_) => data,
            };
            messages(LspEvent::Message { data });
        }
    });
    let connection = remote.clone();
    let ended = id.to_owned();
    std::thread::spawn(move || {
        let mut log = String::new();
        let code = loop {
            match received.recv() {
                Ok(Event::Output(bytes)) => {
                    let size = bytes.len() as u64;
                    let _ = chunks.send(bytes);
                    let _ = connection.connection.ack(process, size);
                }
                Ok(Event::Stderr(bytes)) => {
                    // The last lines of GDB's own messages, for a failed start.
                    log.push_str(&String::from_utf8_lossy(&bytes));
                    if log.len() > 8192 {
                        log = log.split_off(log.len() - 8192);
                    }
                    let _ = connection.connection.ack(process, bytes.len() as u64);
                }
                Ok(Event::Exited { code, .. }) => break code,
                Err(_) => break None,
            }
        };
        drop(chunks);
        let _ = reader.join();
        if let Ok(mut session) = SESSION.lock()
            && session.as_ref().is_some_and(|s| s.id == ended)
        {
            *session = None;
        }
        sink(LspEvent::Exit { code, log });
    });
    *session = Some(Session {
        id: id.to_owned(),
        target: remote,
        process,
        place,
    });
    Ok(())
}

fn write(session: &Session, mut value: Value) -> Result<(), String> {
    paths(&mut value, &session.place, true);
    session
        .target
        .connection
        .input(session.process, &frame(&value.to_string()))
}

fn with<T>(id: &str, work: impl FnOnce(&Session) -> Result<T, String>) -> Result<T, String> {
    let session = SESSION.lock().map_err(|e| e.to_string())?;
    match session.as_ref() {
        Some(session) if session.id == id => work(session),
        _ => Err("The debugger is not running".into()),
    }
}

/// A request of the renderer, filtered as a local session's are.
pub fn send(id: &str, message: &str) -> Result<(), String> {
    allowed(message)?;
    let value = serde_json::from_str(message).map_err(|_| "Invalid debug message")?;
    with(id, |session| write(session, value))
}

/// The launch request for a run target: its program, arguments and folder on the target;
/// `args` (a test's filter) replace the arguments. GDB keeps the target's own environment.
pub fn launch(
    app: &tauri::AppHandle,
    id: &str,
    seq: u64,
    root: &str,
    target: &str,
    args: Option<Vec<String>>,
) -> Result<(String, Vec<String>, String), String> {
    let (program, mut run_args, cwd) = super::cmake::run_launch(app, root, target)?;
    if let Some(args) = args {
        if args.len() > 50 || args.iter().any(|a| a.len() > 1000 || a.contains('\0')) {
            return Err("Invalid test arguments".into());
        }
        run_args = args;
    }
    launch_with(id, seq, &program, &run_args, &cwd)?;
    Ok((program, run_args, cwd))
}

pub(super) fn launch_with(
    id: &str,
    seq: u64,
    program: &str,
    run_args: &[String],
    cwd: &str,
) -> Result<(), String> {
    let plan = Plan {
        program: PathBuf::from(program),
        args: run_args.to_vec(),
        cwd: PathBuf::from(cwd),
        env: Vec::new(),
        init_commands: Vec::new(),
    };
    let mut request = launch_request(Adapter::Gdb, seq, &plan);
    // GDB would replace the program's environment with this one; the target's own stays.
    if let Some(arguments) = request["arguments"].as_object_mut() {
        arguments.remove("env");
    }
    with(id, |session| write(session, request))
}

pub fn stop(id: &str) {
    let _ = with(id, |session| {
        session.target.connection.kill(session.process)
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn paths_lose_and_regain_the_target_address() {
        let mut out = json!({"arguments": {"source": {"path": "mozaik-remote://box/w/a.cpp"},
            "breakpoints": [{"line": 3}]}});
        paths(&mut out, "box", true);
        assert_eq!(out["arguments"]["source"]["path"], "/w/a.cpp");
        let mut other = json!({"source": {"path": "mozaik-remote://other/w/a.cpp"}});
        paths(&mut other, "box", true);
        assert_eq!(other["source"]["path"], "mozaik-remote://other/w/a.cpp");
        let mut back = json!({"body": {"stackFrames": [{"source": {"path": "/w/a.cpp"}},
            {"source": {"name": "??"}}]}});
        paths(&mut back, "box", false);
        assert_eq!(
            back["body"]["stackFrames"][0]["source"]["path"],
            "mozaik-remote://box/w/a.cpp"
        );
    }

    #[test]
    fn chunks_read_as_one_stream_of_messages() {
        let (send, received) = mpsc::channel();
        let message = frame(r#"{"seq":1}"#);
        let (a, b) = message.split_at(7);
        send.send(a.to_vec()).unwrap();
        send.send(b.to_vec()).unwrap();
        drop(send);
        let mut reader = BufReader::new(Chunks {
            received,
            rest: Vec::new(),
        });
        assert_eq!(read_message(&mut reader).unwrap().unwrap(), r#"{"seq":1}"#);
        assert_eq!(read_message(&mut reader).unwrap(), None);
    }
}
