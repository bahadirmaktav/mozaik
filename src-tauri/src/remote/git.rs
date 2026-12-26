//! Git in a remote project (decision 058): the IDE's fixed Git commands (`ide/git.rs`) run by
//! the target's `git`, with the same settings and argument vectors as a local one.
use super::Target;
use crate::ide::git::SETTINGS;
use mozaik_remote::{client::Event, message::Program};
use std::sync::mpsc;

/// What a finished `git` gave: its exit code, standard output and error.
struct Captured {
    code: Option<i32>,
    out: Vec<u8>,
    err: Vec<u8>,
}

/// Runs `git -C <folder> <settings> <args>` on the target to its end. `Err` only when it could
/// not run (no `git`, no connection).
fn capture(target: &Target, folder: &str, args: &[&str]) -> Result<Captured, String> {
    let mut all = vec!["-C".to_owned(), folder.to_owned()];
    all.extend(SETTINGS.iter().map(|s| (*s).to_owned()));
    all.extend(args.iter().map(|s| (*s).to_owned()));
    let (events, received) = mpsc::channel();
    let (process, _) =
        target
            .connection
            .spawn(Program::Git { args: all }, folder, None, move |event| {
                drop(events.send(event))
            })?;
    let mut captured = Captured {
        code: None,
        out: Vec::new(),
        err: Vec::new(),
    };
    // Acks from this thread: the reader thread may not wait on the agent.
    loop {
        match received.recv() {
            Ok(Event::Output(bytes)) => {
                let _ = target.connection.ack(process, bytes.len() as u64);
                captured.out.extend(bytes);
            }
            Ok(Event::Stderr(bytes)) => {
                let _ = target.connection.ack(process, bytes.len() as u64);
                captured.err.extend(bytes);
            }
            Ok(Event::Exited { code, .. }) => {
                captured.code = code;
                return Ok(captured);
            }
            Err(_) => return Err(super::DISCONNECTED.into()),
        }
    }
}

/// The output of a successful command; its error text otherwise, as the local `git` gives.
pub fn run(target: &Target, folder: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    let captured = capture(target, folder, args)?;
    if captured.code == Some(0) {
        Ok(captured.out)
    } else {
        Err(String::from_utf8_lossy(&captured.err).trim().to_owned())
    }
}

/// The repository's top folder on the target, resolved there; `None` outside a repository.
pub fn toplevel(target: &Target, folder: &str) -> Result<Option<String>, String> {
    let captured = capture(target, folder, &["rev-parse", "--show-toplevel"])?;
    if captured.code != Some(0) {
        return Ok(None);
    }
    let top = String::from_utf8_lossy(&captured.out).trim().to_owned();
    target.connection.canonical(&top).map(Some)
}
