//! Mozaik's side of a connection: requests from any thread, paired with their replies by id.
//! When the stream ends every waiting and later request fails; nothing is retried, so a
//! reconnect is always the user's.
use crate::{
    frame,
    message::{Entry, Envelope, Meta, PROTOCOL, Reply, Request},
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

#[derive(Default)]
struct Pending {
    waiting: HashMap<u64, mpsc::Sender<Answer>>,
    closed: bool,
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
            .and_then(|mut w| frame::write(&mut *w, &header, body).map_err(|_| CLOSED.into()));
        if let Err(error) = written {
            if let Ok(mut pending) = self.pending.lock() {
                pending.waiting.remove(&id);
            }
            return Err(error);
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
