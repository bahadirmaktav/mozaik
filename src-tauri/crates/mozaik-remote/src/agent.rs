//! The agent's side: answers requests read from `input` on `output`, one at a time, until the
//! stream ends. Only the requests of [`Request`] exist; processes are only those of
//! [`crate::message::Program`] (`process.rs`).
use crate::{
    frame,
    message::{Entry, Envelope, Kind, Meta, PROTOCOL, Reply, Request},
    process::{Out, Processes, send},
};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub struct Agent {
    /// Where cooperating-writer locks live: beside the agent, never in the user's folders.
    locks: PathBuf,
    processes: Processes,
}

impl Agent {
    pub fn new(locks: PathBuf) -> Self {
        Self {
            locks,
            processes: Processes::default(),
        }
    }

    /// Serves until `input` ends; then every process it started is hung up.
    pub fn serve(&self, input: impl Read, output: impl Write + Send + 'static) -> io::Result<()> {
        let out: Out = std::sync::Arc::new(std::sync::Mutex::new(Box::new(output)));
        let served = self.requests(input, &out);
        self.processes.shutdown();
        served
    }

    fn requests(&self, mut input: impl Read, out: &Out) -> io::Result<()> {
        while let Some((header, body)) = frame::read(&mut input)? {
            let (id, reply, body) = match serde_json::from_slice::<Envelope<Request>>(&header) {
                Ok(request) => {
                    let (reply, body) = match self.handle(request.message, body, out) {
                        Ok(answer) => answer,
                        Err(message) => (Reply::Error { message }, Vec::new()),
                    };
                    (request.id, reply, body)
                }
                // An unknown request is answered, never run: the id may still be readable.
                Err(error) => (
                    serde_json::from_slice::<serde_json::Value>(&header)
                        .ok()
                        .and_then(|v| v.get("id")?.as_u64())
                        .unwrap_or(0),
                    Reply::Error {
                        message: format!("Unknown request: {error}"),
                    },
                    Vec::new(),
                ),
            };
            send(out, id, reply, &body)?;
        }
        Ok(())
    }

    fn handle(
        &self,
        request: Request,
        body: Vec<u8>,
        out: &Out,
    ) -> Result<(Reply, Vec<u8>), String> {
        Ok(match request {
            Request::Hello { protocol } => {
                if protocol != PROTOCOL {
                    return Err(format!(
                        "The remote agent speaks protocol {PROTOCOL}, not {protocol}"
                    ));
                }
                let reply = Reply::Hello {
                    protocol: PROTOCOL,
                    home: std::env::var("HOME").ok(),
                    os: std::env::consts::OS.into(),
                    arch: std::env::consts::ARCH.into(),
                };
                (reply, Vec::new())
            }
            Request::Stat { path } => {
                let meta = match fs::symlink_metadata(absolute(&path)?) {
                    Ok(_) => Some(meta(absolute(&path)?)?),
                    Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                    Err(e) => return Err(e.to_string()),
                };
                (Reply::Stat { meta }, Vec::new())
            }
            Request::Read { path } => {
                let bytes = files_core::bytes(absolute(&path)?)?;
                let revision = files_core::digest(&bytes);
                (Reply::Read { revision }, bytes)
            }
            Request::Replace { path, expected } => {
                files_core::replace(&self.locks, absolute(&path)?, expected.as_deref(), &body)?;
                let revision = files_core::digest(&body);
                (Reply::Replaced { revision }, Vec::new())
            }
            Request::List { path } => {
                let folder = absolute(&path)?;
                let mut entries = Vec::new();
                for item in fs::read_dir(folder).map_err(|e| format!("Cannot list folder: {e}"))? {
                    let item = item.map_err(|e| e.to_string())?;
                    // A name that vanished while listing is skipped, as a refresh would.
                    if let Ok(meta) = meta(&item.path()) {
                        let name = item.file_name().to_string_lossy().into_owned();
                        entries.push(Entry { name, meta });
                    }
                }
                entries.sort_by(|a, b| a.name.cmp(&b.name));
                (Reply::List { entries }, Vec::new())
            }
            Request::Canonical { path } => {
                let path = fs::canonicalize(absolute(&path)?)
                    .map_err(|e| format!("Path is missing or inaccessible: {e}"))?;
                let path = path.to_string_lossy().into_owned();
                (Reply::Path { path }, Vec::new())
            }
            Request::CreateFolder { path } => {
                fs::create_dir_all(absolute(&path)?)
                    .map_err(|e| format!("Cannot create {path}: {e}"))?;
                (Reply::Done, Vec::new())
            }
            Request::Spawn { program, cwd, pty } => {
                let (process, program) =
                    self.processes.spawn(program, absolute(&cwd)?, pty, out)?;
                (Reply::Spawned { process, program }, Vec::new())
            }
            Request::Input { process } => {
                self.processes.input(process, &body)?;
                (Reply::Done, Vec::new())
            }
            Request::Resize { process, size } => {
                self.processes.resize(process, size)?;
                (Reply::Done, Vec::new())
            }
            Request::Ack { process, bytes } => {
                self.processes.ack(process, bytes);
                (Reply::Done, Vec::new())
            }
            Request::Kill { process } => {
                self.processes.kill(process);
                (Reply::Done, Vec::new())
            }
        })
    }
}

/// Requests name absolute paths only; the agent has no working folder to resolve against.
fn absolute(path: &str) -> Result<&Path, String> {
    let path = Path::new(path);
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(format!("Not an absolute path: {}", path.display()))
    }
}

fn meta(path: &Path) -> Result<Meta, String> {
    let own = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    let link = own.file_type().is_symlink();
    // A link is described by what it leads to; a broken one stays a link to nothing.
    let target = if link {
        fs::metadata(path).ok()
    } else {
        Some(own)
    };
    let Some(target) = target else {
        return Ok(Meta {
            kind: Kind::Other,
            link,
            size: 0,
            modified: None,
            readonly: false,
        });
    };
    let kind = if target.is_file() {
        Kind::File
    } else if target.is_dir() {
        Kind::Folder
    } else {
        Kind::Other
    };
    Ok(Meta {
        kind,
        link,
        size: target.len(),
        modified: target
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64),
        readonly: target.permissions().readonly(),
    })
}
