//! The real agent binary behind the client, as `docker exec -i` or `ssh` would start it.
use mozaik_remote::{
    client::{CLOSED, Connection},
    message::{Kind, Request},
};
use std::process::{Child, Command, Stdio};

fn start(locks: &std::path::Path) -> (Connection, Child) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_mozaik-remote"))
        .arg("--stdio")
        .arg("--locks")
        .arg(locks)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let stdin = child.stdin.take().unwrap();
    (Connection::new(stdout, stdin), child)
}

fn text(path: &std::path::Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn files_are_read_and_replaced_with_revisions() {
    let dir = tempfile::tempdir().unwrap();
    let (agent, mut child) = start(&dir.path().join("locks"));
    let hello = agent.hello().unwrap();
    assert_eq!(hello.os, std::env::consts::OS);

    let file = dir.path().join("work").join("a.txt");
    std::fs::create_dir(file.parent().unwrap()).unwrap();
    let path = text(&file);
    assert_eq!(agent.stat(&path).unwrap(), None);
    let first = agent.replace(&path, None, b"one\r\n\0bytes").unwrap();
    assert_eq!(
        agent.read(&path).unwrap(),
        (b"one\r\n\0bytes".to_vec(), first.clone())
    );
    // A file that appeared, or changed behind Mozaik, is never replaced.
    assert!(agent.replace(&path, None, b"other").is_err());
    std::fs::write(&file, b"external").unwrap();
    assert!(agent.replace(&path, Some(&first), b"two").is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"external");

    let meta = agent.stat(&path).unwrap().unwrap();
    assert_eq!((meta.kind, meta.size), (Kind::File, 8));
    let entries = agent.list(&text(file.parent().unwrap())).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].name, "a.txt");
    assert!(agent.read("relative.txt").is_err());
    assert!(agent.list(&path).is_err());
    assert!(agent.canonical(&path).is_ok());

    drop(agent);
    assert!(child.wait().unwrap().success());
}

#[test]
fn items_are_created_renamed_without_replacing_and_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let (agent, _child) = start(&dir.path().join("locks"));
    let base = dir.path().join("a").join("b");
    std::fs::create_dir_all(&base).unwrap();
    let file = text(&base.join("new.txt"));
    let folder = text(&base.join("sub"));
    agent.create(&file, false).unwrap();
    agent.create(&folder, true).unwrap();
    assert!(agent.create(&file, false).is_err());
    std::fs::write(base.join("sub").join("inner.txt"), b"x").unwrap();
    let other = text(&base.join("other.txt"));
    agent.create(&other, false).unwrap();
    // A rename never replaces what is there.
    assert!(agent.rename(&file, &other).is_err());
    let moved = text(&base.join("moved.txt"));
    agent.rename(&file, &moved).unwrap();
    assert!(base.join("moved.txt").exists() && !base.join("new.txt").exists());
    agent.delete(&folder).unwrap();
    agent.delete(&moved).unwrap();
    assert!(!base.join("sub").exists() && !base.join("moved.txt").exists());
}

#[test]
fn requests_fail_once_the_agent_is_gone() {
    let dir = tempfile::tempdir().unwrap();
    let (agent, mut child) = start(&dir.path().join("locks"));
    agent.hello().unwrap();
    child.kill().unwrap();
    child.wait().unwrap();
    let request = Request::Stat {
        path: text(dir.path()),
    };
    // The reader may notice the end only on this call; either way nothing hangs.
    assert_eq!(agent.call(request.clone(), &[]).unwrap_err(), CLOSED);
    assert!(agent.is_closed());
    assert_eq!(agent.call(request, &[]).unwrap_err(), CLOSED);
}

/// The agent's input is gone while its output has not ended yet.
#[test]
fn a_failed_write_closes_the_connection_before_the_reader_notices() {
    struct Broken;
    impl std::io::Write for Broken {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let (output, _still_open) = std::io::pipe().unwrap();
    let agent = Connection::new(output, Broken);
    assert!(!agent.is_closed());
    let request = Request::Stat { path: "/".into() };
    assert_eq!(agent.call(request, &[]).unwrap_err(), CLOSED);
    assert!(agent.is_closed());
}

#[test]
fn a_file_over_the_limit_is_refused_and_the_connection_stays() {
    let dir = tempfile::tempdir().unwrap();
    let (agent, _child) = start(&dir.path().join("locks"));
    let body = vec![0; mozaik_remote::frame::MAX_BODY as usize + 1];
    let error = agent
        .replace(&text(&dir.path().join("big")), None, &body)
        .unwrap_err();
    assert_ne!(error, CLOSED);
    assert!(!agent.is_closed());
    agent.hello().unwrap();
}

#[cfg(unix)]
mod terminals {
    use super::*;
    use mozaik_remote::{
        client::Event,
        message::{Program, Size},
    };
    use std::{sync::mpsc, time::Duration};

    fn shell(agent: &Connection, dir: &std::path::Path) -> (u64, mpsc::Receiver<Event>) {
        let (sender, events) = mpsc::channel();
        let size = Size { cols: 80, rows: 24 };
        let (process, program) = agent
            .spawn(Program::Shell, &text(dir), Some(size), move |e| {
                let _ = sender.send(e);
            })
            .unwrap();
        assert!(program.starts_with('/'));
        (process, events)
    }

    /// Output until the exit, which is the last event.
    fn until_exit(events: &mpsc::Receiver<Event>) -> (String, Event) {
        let mut output = Vec::new();
        loop {
            match events.recv_timeout(Duration::from_secs(10)).unwrap() {
                Event::Output(bytes) => output.extend(bytes),
                exit => return (String::from_utf8_lossy(&output).into_owned(), exit),
            }
        }
    }

    #[test]
    fn a_shell_runs_on_a_terminal_in_its_folder_and_reports_its_exit() {
        let dir = tempfile::tempdir().unwrap();
        let (agent, _child) = start(&dir.path().join("locks"));
        agent.hello().unwrap();
        let (process, events) = shell(&agent, dir.path());
        agent
            .resize(
                process,
                Size {
                    cols: 100,
                    rows: 30,
                },
            )
            .unwrap();
        agent
            .input(process, b"echo \"sum-$((40+2))\"; stty size; pwd; exit 3\n")
            .unwrap();
        let (output, exit) = until_exit(&events);
        assert!(output.contains("sum-42"), "{output}");
        assert!(output.contains("30 100"), "{output}");
        let folder = std::fs::canonicalize(dir.path()).unwrap();
        assert!(output.contains(&*text(&folder)), "{output}");
        assert_eq!(
            exit,
            Event::Exited {
                code: Some(3),
                signal: None
            }
        );
        assert!(agent.input(process, b"x").is_err());
    }

    #[test]
    fn a_closed_terminal_hangs_up_its_shell() {
        let dir = tempfile::tempdir().unwrap();
        let (agent, _child) = start(&dir.path().join("locks"));
        agent.hello().unwrap();
        let (process, events) = shell(&agent, dir.path());
        agent.input(process, b"sleep 60\n").unwrap();
        std::thread::sleep(Duration::from_millis(300));
        agent.kill(process).unwrap();
        let (_, exit) = until_exit(&events);
        assert!(matches!(exit, Event::Exited { .. }));
    }
}
