//! Processes the agent starts: only the programs of [`Program`], found by the agent itself,
//! never a path or arguments from Mozaik. Output goes out as `Output` events, at most
//! [`HIGH_WATER`] bytes ahead of Mozaik's acks, so a flood waits instead of filling memory.
// Processes run on Linux targets only; on Windows this builds for the client's tests.
#![cfg_attr(not(unix), allow(dead_code))]
use crate::message::{Envelope, Program, Reply, Size};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Write},
    path::Path,
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

/// Output not yet acknowledged above which a process's readers wait.
pub const HIGH_WATER: u64 = 512 * 1024;
const CHUNK: usize = 64 * 1024;
/// Time a hung-up process gets before it is killed.
const GRACE: Duration = Duration::from_millis(1500);

/// The agent's stdout, shared by the request loop and the processes' threads.
pub type Out = Arc<Mutex<Box<dyn Write + Send>>>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn send(out: &Out, id: u64, reply: Reply, body: &[u8]) -> io::Result<()> {
    let header = serde_json::to_vec(&Envelope { id, message: reply })?;
    crate::frame::write(&mut **lock(out), &header, body)
}

#[derive(Default)]
struct Flow {
    pending: Mutex<u64>,
    ready: Condvar,
    closed: AtomicBool,
}
impl Flow {
    /// Waits while Mozaik is behind; false once the process is closing.
    fn reserve(&self, bytes: u64) -> bool {
        let mut pending = lock(&self.pending);
        while *pending >= HIGH_WATER && !self.closed.load(Ordering::SeqCst) {
            pending = self
                .ready
                .wait(pending)
                .unwrap_or_else(PoisonError::into_inner);
        }
        *pending += bytes;
        !self.closed.load(Ordering::SeqCst)
    }
    fn ack(&self, bytes: u64) {
        let mut pending = lock(&self.pending);
        *pending = pending.saturating_sub(bytes);
        self.ready.notify_all();
    }
    fn close(&self) {
        let _pending = lock(&self.pending);
        self.closed.store(true, Ordering::SeqCst);
        self.ready.notify_all();
    }
}

struct Process {
    input: Mutex<Option<File>>,
    /// The terminal's master side, for resizing.
    terminal: Option<File>,
    pid: u32,
    flow: Arc<Flow>,
    exited: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Processes {
    next: AtomicU64,
    running: Arc<Mutex<HashMap<u64, Arc<Process>>>>,
}

/// The user's login shell: `$SHELL`, else their `/etc/passwd` entry, else bash or sh.
#[cfg(unix)]
fn shell() -> String {
    let usable = |path: &str| path.starts_with('/') && Path::new(path).is_file();
    if let Ok(shell) = std::env::var("SHELL")
        && usable(&shell)
    {
        return shell;
    }
    let uid = unsafe { libc::getuid() }.to_string();
    let listed = std::fs::read_to_string("/etc/passwd")
        .unwrap_or_default()
        .lines()
        .map(|line| line.split(':').collect::<Vec<_>>())
        .find(|fields| fields.len() == 7 && fields[2] == uid)
        .map(|fields| fields[6].to_owned());
    listed
        .filter(|shell| usable(shell) && !shell.ends_with("nologin"))
        .or_else(|| usable("/bin/bash").then(|| "/bin/bash".into()))
        .unwrap_or_else(|| "/bin/sh".into())
}

/// A program on the target's `PATH`, as a shell would find it.
#[cfg(unix)]
fn on_path(name: &str) -> Result<String, String> {
    use std::os::unix::fs::PermissionsExt;
    std::env::var_os("PATH")
        .into_iter()
        .flat_map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .map(|dir| dir.join(name))
        .find(|p| {
            std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| format!("{name} was not found on the target's PATH; install it there"))
}

/// A built program: an absolute path to an executable regular file.
#[cfg(unix)]
fn built(path: String) -> Result<String, String> {
    use std::os::unix::fs::PermissionsExt;
    let usable = path.starts_with('/')
        && std::fs::metadata(&path)
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0);
    if usable {
        Ok(path)
    } else {
        Err(format!(
            "{path} is not a built program; build the target first"
        ))
    }
}

/// Arguments within sane bounds: a broken or hostile peer cannot pass anything else.
#[cfg(unix)]
fn checked(args: Vec<String>) -> Result<Vec<String>, String> {
    if args.len() > 256 || args.iter().any(|a| a.len() > 4096 || a.contains('\0')) {
        return Err("Invalid program arguments".into());
    }
    Ok(args)
}

#[cfg(unix)]
fn open_terminal(size: Size) -> io::Result<(File, File)> {
    use std::os::fd::FromRawFd;
    let (mut master, mut slave) = (0, 0);
    let window = libc::winsize {
        ws_row: size.rows,
        ws_col: size.cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let done = unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null(),
            &window,
        )
    };
    if done != 0 {
        return Err(io::Error::last_os_error());
    }
    // Neither end may leak into other programs the agent starts.
    for fd in [master, slave] {
        unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
    }
    Ok(unsafe { (File::from_raw_fd(master), File::from_raw_fd(slave)) })
}

impl Processes {
    #[cfg(not(unix))]
    pub fn spawn(
        &self,
        _: Program,
        _: &Path,
        _: Option<Size>,
        _: &Out,
    ) -> Result<(u64, String), String> {
        Err("Programs run on Linux targets only".into())
    }

    #[cfg(unix)]
    pub fn spawn(
        &self,
        program: Program,
        cwd: &Path,
        pty: Option<Size>,
        out: &Out,
    ) -> Result<(u64, String), String> {
        use std::io::Read;
        use std::os::unix::process::CommandExt;
        use std::process::{Command, Stdio};
        use std::sync::mpsc;
        let mut command_env: Vec<(&str, &str)> = Vec::new();
        let (path, args) = match program {
            Program::Shell => (shell(), Vec::new()),
            Program::Cmake { args } => (on_path("cmake")?, checked(args)?),
            Program::Ctest { args } => (on_path("ctest")?, checked(args)?),
            Program::Gdb { args } => (on_path("gdb")?, checked(args)?),
            Program::Clangd { args } => (on_path("clangd")?, checked(args)?),
            Program::Git { args } => {
                command_env.extend([("GIT_OPTIONAL_LOCKS", "0"), ("GIT_TERMINAL_PROMPT", "0")]);
                (on_path("git")?, checked(args)?)
            }
            Program::Target { path, args } => (built(path)?, checked(args)?),
        };
        let mut command = Command::new(&path);
        command.args(&args).envs(command_env);
        command
            .current_dir(cwd)
            .env("TERM", "xterm-256color")
            .env("COLORTERM", "truecolor");
        let mut readers: Vec<(File, bool)> = Vec::new();
        let (input, terminal) = match pty {
            Some(size) => {
                let (master, slave) = open_terminal(size).map_err(|e| e.to_string())?;
                let copy = || slave.try_clone().map(Stdio::from);
                command
                    .stdin(copy().map_err(|e| e.to_string())?)
                    .stdout(copy().map_err(|e| e.to_string())?)
                    .stderr(copy().map_err(|e| e.to_string())?);
                // A session of its own with the terminal as its controlling one, so job
                // control and Ctrl+C work and a hang-up reaches its jobs.
                unsafe {
                    command.pre_exec(|| {
                        if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                            return Err(io::Error::last_os_error());
                        }
                        Ok(())
                    });
                }
                readers.push((master.try_clone().map_err(|e| e.to_string())?, false));
                let input = master.try_clone().map_err(|e| e.to_string())?;
                (Some(input), Some(master))
            }
            None => {
                command
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                // A group of its own, so a cancel reaches what it starts (make, compilers).
                command.process_group(0);
                (None, None)
            }
        };
        let mut child = command
            .spawn()
            .map_err(|e| format!("{path} could not be started: {e}"))?;
        // The slave copies live in `command`; only the child keeps the terminal open now.
        drop(command);
        let input = match input {
            Some(input) => Some(input),
            None => {
                use std::os::fd::{FromRawFd, IntoRawFd};
                for (pipe, err) in [
                    (child.stdout.take().map(|p| p.into_raw_fd()), false),
                    (child.stderr.take().map(|p| p.into_raw_fd()), true),
                ] {
                    if let Some(pipe) = pipe {
                        readers.push((unsafe { File::from_raw_fd(pipe) }, err));
                    }
                }
                child
                    .stdin
                    .take()
                    .map(|p| unsafe { File::from_raw_fd(p.into_raw_fd()) })
            }
        };
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let process = Arc::new(Process {
            input: Mutex::new(input),
            terminal,
            pid: child.id(),
            flow: Arc::default(),
            exited: Arc::default(),
        });
        lock(&self.running).insert(id, process.clone());
        let (finished, all_read) = mpsc::channel();
        let count = readers.len();
        for (mut reader, err) in readers {
            let (out, flow, finished) = (out.clone(), process.flow.clone(), finished.clone());
            std::thread::spawn(move || {
                let mut buffer = vec![0; CHUNK];
                // A terminal's master reads EIO once the child and its jobs are gone.
                while let Ok(n) = reader.read(&mut buffer) {
                    if n == 0 || !flow.reserve(n as u64) {
                        break;
                    }
                    let event = Reply::Output { process: id, err };
                    if send(&out, 0, event, &buffer[..n]).is_err() {
                        break;
                    }
                }
                let _ = finished.send(());
            });
        }
        let (out, running) = (out.clone(), self.running.clone());
        std::thread::spawn(move || {
            use std::os::unix::process::ExitStatusExt;
            let status = child.wait().ok();
            process.exited.store(true, Ordering::SeqCst);
            // The last output first; a job left holding the terminal does not hold the exit.
            for _ in 0..count {
                if all_read.recv_timeout(Duration::from_millis(500)).is_err() {
                    break;
                }
            }
            process.flow.close();
            lock(&running).remove(&id);
            let event = Reply::Exited {
                process: id,
                code: status.and_then(|s| s.code()),
                signal: status
                    .and_then(|s| s.signal())
                    .map(|s| format!("signal {s}")),
            };
            let _ = send(&out, 0, event, &[]);
        });
        Ok((id, path))
    }

    fn get(&self, id: u64) -> Result<Arc<Process>, String> {
        lock(&self.running)
            .get(&id)
            .cloned()
            .ok_or_else(|| "The process has ended".into())
    }

    pub fn input(&self, id: u64, bytes: &[u8]) -> Result<(), String> {
        let process = self.get(id)?;
        let mut input = lock(&process.input);
        let input = input.as_mut().ok_or("The process takes no input")?;
        input.write_all(bytes).map_err(|e| e.to_string())
    }

    #[cfg(unix)]
    pub fn resize(&self, id: u64, size: Size) -> Result<(), String> {
        use std::os::fd::AsRawFd;
        let process = self.get(id)?;
        let terminal = process
            .terminal
            .as_ref()
            .ok_or("The process has no terminal")?;
        let window = libc::winsize {
            ws_row: size.rows,
            ws_col: size.cols,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        match unsafe { libc::ioctl(terminal.as_raw_fd(), libc::TIOCSWINSZ as _, &window) } {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error().to_string()),
        }
    }
    #[cfg(not(unix))]
    pub fn resize(&self, id: u64, _: Size) -> Result<(), String> {
        self.get(id).map(|_| ())
    }

    pub fn ack(&self, id: u64, bytes: u64) {
        if let Ok(process) = self.get(id) {
            process.flow.ack(bytes);
        }
    }

    /// Hangs up the process and its jobs, then kills it if it is still there after a grace.
    pub fn kill(&self, id: u64) {
        let Ok(process) = self.get(id) else { return };
        lock(&process.input).take();
        process.flow.close();
        #[cfg(unix)]
        {
            let pid = process.pid as i32;
            // The process leads its own session (a terminal) or is a lone program.
            unsafe {
                libc::kill(-pid, libc::SIGHUP);
                libc::kill(pid, libc::SIGHUP);
            }
            std::thread::spawn(move || {
                std::thread::sleep(GRACE);
                if !process.exited.load(Ordering::SeqCst) {
                    unsafe {
                        libc::kill(-pid, libc::SIGKILL);
                        libc::kill(pid, libc::SIGKILL);
                    }
                }
            });
        }
    }

    /// Mozaik went away: every process is hung up.
    pub fn shutdown(&self) {
        let ids: Vec<u64> = lock(&self.running).keys().copied().collect();
        for id in ids {
            self.kill(id);
        }
    }
}
