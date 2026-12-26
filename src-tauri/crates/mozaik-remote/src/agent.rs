//! The agent's side: answers requests read from `input` on `output`, one at a time, until the
//! stream ends. Only the requests of [`Request`] exist; processes are only those of
//! [`crate::message::Program`] (`process.rs`).
use crate::{
    frame,
    message::{Entry, Envelope, Kind, Meta, PROTOCOL, Reply, Request},
    process::{Out, Processes, send},
    watch::Watches,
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
        let watches = Watches::new(&out);
        let served = self.requests(input, &out, &watches);
        self.processes.shutdown();
        served
    }

    fn requests(&self, mut input: impl Read, out: &Out, watches: &Watches) -> io::Result<()> {
        while let Some((header, body)) = frame::read(&mut input)? {
            let (id, reply, body) = match serde_json::from_slice::<Envelope<Request>>(&header) {
                Ok(request) => {
                    let (reply, body) = match self.handle(request.message, body, out, watches) {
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
        watches: &Watches,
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
            Request::Files {
                root,
                exclude,
                ignored,
            } => {
                let (files, truncated) =
                    files_core::search::files(absolute(&root)?, &exclude, ignored)?;
                (Reply::Files { files, truncated }, Vec::new())
            }
            Request::Search {
                root,
                query,
                exclude,
            } => {
                let result =
                    files_core::search::search(absolute(&root)?, &query, &exclude, |_, b| {
                        files_core::search::utf8_text(b)
                    })?;
                (Reply::Searched { result }, Vec::new())
            }
            Request::Watch { folder } => {
                let watch = watches.watch(absolute(&folder)?.to_string_lossy().as_ref())?;
                (Reply::Watching { watch }, Vec::new())
            }
            Request::Unwatch { watch } => {
                watches.unwatch(watch);
                (Reply::Done, Vec::new())
            }
            Request::Create { path, folder } => {
                let path = absolute(&path)?;
                let created = if folder {
                    fs::create_dir(path)
                } else {
                    fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(path)
                        .map(|_| ())
                };
                created.map_err(|e| match e.kind() {
                    io::ErrorKind::AlreadyExists => "An item of that name already exists".into(),
                    _ => format!("Could not create it: {e}"),
                })?;
                (Reply::Done, Vec::new())
            }
            Request::Rename { from, to } => {
                rename_no_replace(absolute(&from)?, absolute(&to)?).map_err(|e| {
                    match e.kind() {
                        io::ErrorKind::AlreadyExists => {
                            "An item of that name already exists".into()
                        }
                        io::ErrorKind::NotFound => "The item no longer exists".into(),
                        _ => format!("Could not rename it: {e}"),
                    }
                })?;
                (Reply::Done, Vec::new())
            }
            Request::Delete { path } => {
                let path = deletable(absolute(&path)?)?;
                let own = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
                if own.is_dir() {
                    fs::remove_dir_all(path)
                } else {
                    fs::remove_file(path)
                }
                .map_err(|e| format!("Could not delete it: {e}"))?;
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

/// The root and the folders right under it (`/usr`, `/home`) are never deleted.
fn deletable(path: &Path) -> Result<&Path, String> {
    if path.components().count() < 3 {
        return Err(format!("{} is not deleted", path.display()));
    }
    Ok(path)
}

/// A rename that never replaces: the kernel checks atomically on Linux.
#[cfg(target_os = "linux")]
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(from.as_os_str().as_bytes())?;
    let b = CString::new(to.as_os_str().as_bytes())?;
    // The system call itself: musl's C library has no `renameat2` wrapper.
    let done = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if done == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}
/// Elsewhere (the client's tests on Windows), a check before the rename.
#[cfg(not(target_os = "linux"))]
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(from, to)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_root_and_its_folders_are_not_deletable() {
        assert!(deletable(Path::new("/")).is_err());
        assert!(deletable(Path::new("/usr")).is_err());
        assert!(deletable(Path::new("/home/me")).is_ok());
    }
}
