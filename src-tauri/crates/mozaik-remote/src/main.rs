//! `mozaik-remote --stdio [--locks <folder>]`: serves the protocol on stdin and stdout until
//! Mozaik closes the stream. Stdout carries frames only; nothing else may be printed there.
use mozaik_remote::agent::Agent;
use std::{io, path::PathBuf, process::ExitCode};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let locks = match args.as_slice() {
        [stdio] if stdio == "--stdio" => default_locks(),
        [stdio, flag, folder] if stdio == "--stdio" && flag == "--locks" => {
            Some(PathBuf::from(folder))
        }
        _ => {
            eprintln!("usage: mozaik-remote --stdio [--locks <folder>]");
            return ExitCode::from(2);
        }
    };
    let Some(locks) = locks else {
        eprintln!("mozaik-remote: cannot find its own folder for save locks");
        return ExitCode::FAILURE;
    };
    let agent = Agent { locks };
    match agent.serve(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("mozaik-remote: {error}");
            ExitCode::FAILURE
        }
    }
}

/// `~/.mozaik-server/<id>/mozaik-remote` keeps its locks in `~/.mozaik-server/locks`, shared by
/// every copy so two Mozaik versions still serialize their saves.
fn default_locks() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    Some(exe.parent()?.parent()?.join("locks"))
}
