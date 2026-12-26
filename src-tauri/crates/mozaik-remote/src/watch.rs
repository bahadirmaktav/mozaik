//! Folder watches on the target: non-recursive inotify watches, as a local folder's
//! (`watching.rs`). Changes go out as `Changed` events with the paths that changed; an empty
//! list (a queue overflow) means anything may have changed.
// Watches exist on Linux targets only; elsewhere this builds for the client's tests.
#![cfg_attr(not(target_os = "linux"), allow(dead_code, unused_imports))]
use crate::{
    message::Reply,
    process::{Out, send},
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

#[derive(Default)]
struct State {
    /// The kernel's descriptor of each watched folder.
    folders: HashMap<i32, String>,
    /// The watches Mozaik holds: id → descriptor.
    held: HashMap<u64, i32>,
    next: u64,
}

pub struct Watches {
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fd: i32,
    state: Arc<Mutex<State>>,
}

impl Watches {
    #[cfg(target_os = "linux")]
    pub fn new(out: &Out) -> Self {
        let fd = unsafe { libc::inotify_init1(libc::IN_CLOEXEC) };
        let state = Arc::new(Mutex::new(State::default()));
        if fd >= 0 {
            let (out, shared) = (out.clone(), state.clone());
            std::thread::spawn(move || read_events(fd, &out, &shared));
        }
        Self { fd, state }
    }
    #[cfg(not(target_os = "linux"))]
    pub fn new(_: &Out) -> Self {
        Self {
            fd: -1,
            state: Arc::default(),
        }
    }

    #[cfg(target_os = "linux")]
    pub fn watch(&self, folder: &str) -> Result<u64, String> {
        use std::ffi::CString;
        if self.fd < 0 {
            return Err("Folders cannot be watched on this target".into());
        }
        let path = CString::new(folder).map_err(|e| e.to_string())?;
        let mask = libc::IN_CREATE
            | libc::IN_DELETE
            | libc::IN_MODIFY
            | libc::IN_CLOSE_WRITE
            | libc::IN_MOVED_FROM
            | libc::IN_MOVED_TO
            | libc::IN_ATTRIB
            | libc::IN_DELETE_SELF
            | libc::IN_MOVE_SELF
            | libc::IN_ONLYDIR;
        let wd = unsafe { libc::inotify_add_watch(self.fd, path.as_ptr(), mask) };
        if wd < 0 {
            return Err(format!(
                "{folder} cannot be watched: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut state = self.state.lock().map_err(|e| e.to_string())?;
        state
            .folders
            .insert(wd, folder.trim_end_matches('/').to_owned());
        state.next += 1;
        let id = state.next;
        state.held.insert(id, wd);
        Ok(id)
    }
    #[cfg(not(target_os = "linux"))]
    pub fn watch(&self, _: &str) -> Result<u64, String> {
        Err("Folders are watched on Linux targets only".into())
    }

    /// Releases a watch; the folder's kernel watch ends with the last one holding it.
    pub fn unwatch(&self, id: u64) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let Some(wd) = state.held.remove(&id) else {
            return;
        };
        if !state.held.values().any(|w| *w == wd) {
            state.folders.remove(&wd);
            #[cfg(target_os = "linux")]
            unsafe {
                libc::inotify_rm_watch(self.fd, wd);
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn read_events(fd: i32, out: &Out, state: &Mutex<State>) {
    const HEADER: usize = std::mem::size_of::<libc::inotify_event>();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let n = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
        if n <= 0 {
            return;
        }
        let mut paths = Vec::new();
        let mut overflow = false;
        let mut at = 0;
        while at + HEADER <= n as usize {
            let event: libc::inotify_event =
                unsafe { std::ptr::read_unaligned(buffer[at..].as_ptr().cast()) };
            let name_start = at + HEADER;
            let name_end = name_start + event.len as usize;
            let name = buffer[name_start..name_end.min(n as usize)]
                .split(|b| *b == 0)
                .next()
                .unwrap_or_default();
            if event.mask & libc::IN_Q_OVERFLOW != 0 {
                overflow = true;
            } else if let Some(folder) = state
                .lock()
                .ok()
                .and_then(|s| s.folders.get(&event.wd).cloned())
            {
                paths.push(if name.is_empty() {
                    folder
                } else {
                    format!("{folder}/{}", String::from_utf8_lossy(name))
                });
            }
            at = name_end;
        }
        if overflow {
            paths.clear();
        } else if paths.is_empty() {
            continue;
        }
        if send(out, 0, Reply::Changed { paths }, &[]).is_err() {
            return;
        }
    }
}
