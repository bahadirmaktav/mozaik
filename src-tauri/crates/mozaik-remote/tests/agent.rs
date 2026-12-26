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
