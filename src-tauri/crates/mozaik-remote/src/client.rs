//! Mozaik's side of a connection: requests from any thread, paired with their replies by id.
//! When the stream ends every waiting and later request fails; nothing is retried, so a
//! reconnect is always the user's.
use crate::{
    frame,
    message::{Entry, Envelope, Meta, PROTOCOL, Program, Reply, Request, Size},
};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
};

pub const CLOSED: &str = "The connection to the remote target is closed";

type Answer = Result<(Reply, Vec<u8>), String>;

/// What a started process sends.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Output(Vec<u8>),
    /// A piped program's standard error (a terminal has none).
    Stderr(Vec<u8>),
    /// The last event; `signal` is `disconnected` when the connection ended first.
    Exited {
        code: Option<i32>,
        signal: Option<String>,
    },
}
type Handler = Box<dyn FnMut(Event) + Send>;

#[derive(Default)]
struct Pending {
    waiting: HashMap<u64, mpsc::Sender<Answer>>,
    closed: bool,
    handlers: HashMap<u64, Handler>,
    /// Events of a process whose `spawn` has not returned yet.
    early: HashMap<u64, Vec<Event>>,
    /// Hears the changes in watched folders.
    changes: Option<Box<dyn FnMut(Vec<String>) + Send>>,
}
impl Pending {
    fn deliver(&mut self, process: u64, event: Event) {
        let last = matches!(event, Event::Exited { .. });
        match self.handlers.get_mut(&process) {
            Some(handler) => handler(event),
            None => self.early.entry(process).or_default().push(event),
        }
        if last {
            self.handlers.remove(&process);
        }
    }
}

pub struct Connection {
    writer: Mutex<Box<dyn Write + Send>>,
    pending: Arc<Mutex<Pending>>,
    next: AtomicU64,
}

/// What the agent said about its machine in the handshake.
#[derive(Debug, Clone)]
pub struct Hello {
    pub home: Option<String>,
    pub os: String,
    pub arch: String,
}

impl Connection {
    /// Starts reading replies from `reader` on its own thread.
    pub fn new(reader: impl Read + Send + 'static, writer: impl Write + Send + 'static) -> Self {
        let pending = Arc::new(Mutex::new(Pending::default()));
        let shared = pending.clone();
        std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(reader);
            while let Ok(Some((header, body))) = frame::read(&mut reader) {
                let Ok(reply) = serde_json::from_slice::<Envelope<Reply>>(&header) else {
                    break;
                };
                if reply.id == 0 {
                    if let Reply::Changed { paths } = reply.message {
                        if let Ok(mut pending) = shared.lock()
                            && let Some(changes) = pending.changes.as_mut()
                        {
                            changes(paths);
                        }
                        continue;
                    }
                    let (process, event) = match reply.message {
                        Reply::Output {
                            process,
                            err: false,
                        } => (process, Event::Output(body)),
                        Reply::Output { process, err: true } => (process, Event::Stderr(body)),
                        Reply::Exited {
                            process,
                            code,
                            signal,
                        } => (process, Event::Exited { code, signal }),
                        _ => continue,
                    };
                    if let Ok(mut pending) = shared.lock() {
                        pending.deliver(process, event);
                    }
                    continue;
                }
                let waiter = shared
                    .lock()
                    .ok()
                    .and_then(|mut p| p.waiting.remove(&reply.id));
                if let Some(waiter) = waiter {
                    let _ = waiter.send(Ok((reply.message, body)));
                }
            }
            if let Ok(mut pending) = shared.lock() {
                pending.closed = true;
                for (_, waiter) in pending.waiting.drain() {
                    let _ = waiter.send(Err(CLOSED.into()));
                }
                for (_, mut handler) in pending.handlers.drain() {
                    handler(Event::Exited {
                        code: None,
                        signal: Some("disconnected".into()),
                    });
                }
            }
        });
        Self {
            writer: Mutex::new(Box::new(writer)),
            pending,
            next: AtomicU64::new(1),
        }
    }

    pub fn is_closed(&self) -> bool {
        self.pending.lock().map_or(true, |p| p.closed)
    }

    /// Sends `request` and waits for its reply; an agent error becomes `Err`.
    pub fn call(&self, request: Request, body: &[u8]) -> Result<(Reply, Vec<u8>), String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::channel();
        {
            let mut pending = self.pending.lock().map_err(|e| e.to_string())?;
            if pending.closed {
                return Err(CLOSED.into());
            }
            pending.waiting.insert(id, sender);
        }
        let header = serde_json::to_vec(&Envelope {
            id,
            message: request,
        })
        .map_err(|e| e.to_string())?;
        let written = self
            .writer
            .lock()
            .map_err(|e| e.to_string())
            .map(|mut w| frame::write(&mut *w, &header, body))?;
        if let Err(error) = written {
            // A frame over the limits was not sent: the connection still works.
            let refused = error.kind() == std::io::ErrorKind::InvalidData;
            if let Ok(mut pending) = self.pending.lock() {
                pending.waiting.remove(&id);
                // The reader may notice the end only later.
                pending.closed |= !refused;
            }
            return Err(if refused {
                error.to_string()
            } else {
                CLOSED.into()
            });
        }
        match receiver.recv().map_err(|_| CLOSED.to_string())?? {
            (Reply::Error { message }, _) => Err(message),
            answer => Ok(answer),
        }
    }

    pub fn hello(&self) -> Result<Hello, String> {
        match self.call(Request::Hello { protocol: PROTOCOL }, &[])?.0 {
            Reply::Hello {
                protocol: PROTOCOL,
                home,
                os,
                arch,
            } => Ok(Hello { home, os, arch }),
            _ => Err("The remote agent is from another Mozaik version".into()),
        }
    }

    pub fn stat(&self, path: &str) -> Result<Option<Meta>, String> {
        match self.call(Request::Stat { path: path.into() }, &[])?.0 {
            Reply::Stat { meta } => Ok(meta),
            other => Err(unexpected(&other)),
        }
    }

    /// A file's bytes and their revision.
    pub fn read(&self, path: &str) -> Result<(Vec<u8>, String), String> {
        match self.call(Request::Read { path: path.into() }, &[])? {
            (Reply::Read { revision }, bytes) if files_core::digest(&bytes) == revision => {
                Ok((bytes, revision))
            }
            (other, _) => Err(unexpected(&other)),
        }
    }

    /// Revision-checked atomic replace on the target; the new revision.
    pub fn replace(
        &self,
        path: &str,
        expected: Option<&str>,
        bytes: &[u8],
    ) -> Result<String, String> {
        let request = Request::Replace {
            path: path.into(),
            expected: expected.map(Into::into),
        };
        match self.call(request, bytes)?.0 {
            Reply::Replaced { revision } => Ok(revision),
            other => Err(unexpected(&other)),
        }
    }

    pub fn list(&self, path: &str) -> Result<Vec<Entry>, String> {
        match self.call(Request::List { path: path.into() }, &[])?.0 {
            Reply::List { entries } => Ok(entries),
            other => Err(unexpected(&other)),
        }
    }

    /// Starts `program` in `cwd`; `handler` gets its output and exit, from the reader thread,
    /// so it must not block. Answers the process and the program's path.
    pub fn spawn(
        &self,
        program: Program,
        cwd: &str,
        pty: Option<Size>,
        mut handler: impl FnMut(Event) + Send + 'static,
    ) -> Result<(u64, String), String> {
        let request = Request::Spawn {
            program,
            cwd: cwd.into(),
            pty,
        };
        let (process, path) = match self.call(request, &[])?.0 {
            Reply::Spawned { process, program } => (process, program),
            other => return Err(unexpected(&other)),
        };
        let mut pending = self.pending.lock().map_err(|e| e.to_string())?;
        let early = pending.early.remove(&process).unwrap_or_default();
        let exited = early.iter().any(|e| matches!(e, Event::Exited { .. }));
        for event in early {
            handler(event);
        }
        if pending.closed && !exited {
            handler(Event::Exited {
                code: None,
                signal: Some("disconnected".into()),
            });
        } else if !exited {
            pending.handlers.insert(process, Box::new(handler));
        }
        Ok((process, path))
    }

    fn done(&self, request: Request, body: &[u8]) -> Result<(), String> {
        match self.call(request, body)?.0 {
            Reply::Done => Ok(()),
            other => Err(unexpected(&other)),
        }
    }
    pub fn input(&self, process: u64, bytes: &[u8]) -> Result<(), String> {
        self.done(Request::Input { process }, bytes)
    }
    pub fn resize(&self, process: u64, size: Size) -> Result<(), String> {
        self.done(Request::Resize { process, size }, &[])
    }
    pub fn ack(&self, process: u64, bytes: u64) -> Result<(), String> {
        self.done(Request::Ack { process, bytes }, &[])
    }
    pub fn files(
        &self,
        root: &str,
        exclude: &[String],
        ignored: bool,
    ) -> Result<(Vec<String>, bool), String> {
        let request = Request::Files {
            root: root.into(),
            exclude: exclude.to_vec(),
            ignored,
        };
        match self.call(request, &[])?.0 {
            Reply::Files { files, truncated } => Ok((files, truncated)),
            other => Err(unexpected(&other)),
        }
    }
    pub fn search(
        &self,
        root: &str,
        query: &files_core::search::Query,
        exclude: &[String],
    ) -> Result<files_core::search::Searched, String> {
        let request = Request::Search {
            root: root.into(),
            query: query.clone(),
            exclude: exclude.to_vec(),
        };
        match self.call(request, &[])?.0 {
            Reply::Searched { result } => Ok(result),
            other => Err(unexpected(&other)),
        }
    }
    /// `handler` hears every change of the watched folders, from the reader thread.
    pub fn on_changes(&self, handler: impl FnMut(Vec<String>) + Send + 'static) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.changes = Some(Box::new(handler));
        }
    }
    pub fn watch(&self, folder: &str) -> Result<u64, String> {
        let request = Request::Watch {
            folder: folder.into(),
        };
        match self.call(request, &[])?.0 {
            Reply::Watching { watch } => Ok(watch),
            other => Err(unexpected(&other)),
        }
    }
    pub fn unwatch(&self, watch: u64) -> Result<(), String> {
        self.done(Request::Unwatch { watch }, &[])
    }
    pub fn create(&self, path: &str, folder: bool) -> Result<(), String> {
        let request = Request::Create {
            path: path.into(),
            folder,
        };
        self.done(request, &[])
    }
    pub fn rename(&self, from: &str, to: &str) -> Result<(), String> {
        let request = Request::Rename {
            from: from.into(),
            to: to.into(),
        };
        self.done(request, &[])
    }
    pub fn delete(&self, path: &str) -> Result<(), String> {
        self.done(Request::Delete { path: path.into() }, &[])
    }
    pub fn create_folder(&self, path: &str) -> Result<(), String> {
        self.done(Request::CreateFolder { path: path.into() }, &[])
    }
    pub fn kill(&self, process: u64) -> Result<(), String> {
        self.done(Request::Kill { process }, &[])
    }

    pub fn canonical(&self, path: &str) -> Result<String, String> {
        match self.call(Request::Canonical { path: path.into() }, &[])?.0 {
            Reply::Path { path } => Ok(path),
            other => Err(unexpected(&other)),
        }
    }
}

fn unexpected(reply: &Reply) -> String {
    format!("The remote agent sent an unexpected reply: {reply:?}")
}
