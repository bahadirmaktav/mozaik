//! A manual check of a real target: starts the agent with the given command and works in the
//! given folder there. For example, after copying the Linux build into a container:
//!
//!   cargo run -p mozaik-remote --example probe -- /tmp/probe docker exec -i <container> /tmp/mozaik-remote --stdio
use mozaik_remote::client::Connection;
use std::process::{Command, Stdio};

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [folder, program, rest @ ..] = args.as_slice() else {
        return Err("usage: probe <folder on the target> <command starting the agent>...".into());
    };
    let mut child = Command::new(program)
        .args(rest)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let agent = Connection::new(child.stdout.take().unwrap(), child.stdin.take().unwrap());
    let hello = agent.hello()?;
    println!("hello: {} {} home={:?}", hello.os, hello.arch, hello.home);
    let path = format!("{folder}/probe.txt");
    let content = "satır 1\r\nsatır 2\n".as_bytes();
    let first = agent.replace(&path, None, content)?;
    let (bytes, revision) = agent.read(&path)?;
    if (bytes.as_slice(), &revision) != (content, &first) {
        return Err("the file read back differs from the one written".into());
    }
    println!("replace + read: ok, revision {}", &revision[..12]);
    let second = agent.replace(&path, Some(&first), b"second\n")?;
    match agent.replace(&path, Some(&first), b"stale\n") {
        Err(message) => println!("stale replace refused: {message}"),
        Ok(_) => return Err("a stale replace went through".into()),
    }
    assert_eq!(agent.read(&path)?.1, second);
    let names: Vec<String> = agent.list(folder)?.into_iter().map(|e| e.name).collect();
    println!("list {folder}: {names:?}");
    println!("canonical: {}", agent.canonical(&path)?);
    drop(agent);
    let status = child.wait().map_err(|e| e.to_string())?;
    println!("agent exited: {status}");
    Ok(())
}
