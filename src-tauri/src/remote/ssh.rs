//! The SSH transport (decision 058): the user's OpenSSH with fixed argument vectors and the
//! user's own `ssh_config`, keys and agent. The host is checked before it reaches the command
//! line; the remote commands are fixed text with only Mozaik's agent id in them. Each run asks
//! its questions through `askpass.rs`.
use super::askpass::Askpass;
use crate::background::NoWindow;
use std::{
    env,
    io::{Read, Write},
    path::PathBuf,
    process::{Child, ChildStdout, Command, Stdio},
};

/// `ssh` on PATH, else Windows' own OpenSSH client.
fn program() -> Result<PathBuf, String> {
    let name = if cfg!(windows) { "ssh.exe" } else { "ssh" };
    let on_path = env::var_os("PATH")
        .into_iter()
        .flat_map(|path| env::split_paths(&path).collect::<Vec<_>>())
        .map(|dir| dir.join(name));
    let windows = env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32/OpenSSH/ssh.exe"))
        .filter(|_| cfg!(windows));
    on_path
        .chain(windows)
        .find(|p| std::fs::metadata(p).is_ok_and(|m| m.is_file()))
        .ok_or_else(|| "OpenSSH's ssh was not found; install the OpenSSH client".into())
}

/// A host as `ssh` takes it: an alias of `ssh_config` or `[user@]host[:port]`.
pub struct Host {
    pub destination: String,
    pub port: Option<u16>,
}

pub fn host(spec: &str) -> Result<Host, String> {
    let spec = spec.trim();
    let name = |s: &str| {
        !s.is_empty()
            && !s.starts_with('-')
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    let (destination, port) = match spec.rsplit_once(':') {
        Some((rest, port)) if !rest.contains(['[', ']']) => (
            rest,
            Some(
                port.parse::<u16>()
                    .map_err(|_| format!("{port} is not a port"))?,
            ),
        ),
        _ => (spec, None),
    };
    let (user, machine) = destination
        .split_once('@')
        .map_or((None, destination), |(u, m)| (Some(u), m));
    if !name(machine) || user.is_some_and(|u| !name(u)) {
        return Err(format!(
            "{spec:?} is not a host: use an ssh_config alias or user@host[:port]"
        ));
    }
    Ok(Host {
        destination: destination.to_owned(),
        port,
    })
}

/// The `Host` names of `~/.ssh/config` without wildcards, for the list.
pub fn configured() -> Vec<String> {
    let Some(home) = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) else {
        return Vec::new();
    };
    let text = std::fs::read_to_string(PathBuf::from(home).join(".ssh/config")).unwrap_or_default();
    let mut hosts: Vec<String> = text
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let rest = line
                .strip_prefix("Host ")
                .or_else(|| line.strip_prefix("host "))?;
            Some(
                rest.split_whitespace()
                    .map(str::to_owned)
                    .collect::<Vec<_>>(),
            )
        })
        .flatten()
        .filter(|h| !h.contains(['*', '?', '!']) && host(h).is_ok())
        .collect();
    hosts.dedup();
    hosts
}

/// Options a test adds so the user's own `known_hosts` and config are left alone.
#[cfg(test)]
pub static TEST_OPTIONS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

fn ssh(host: &Host, askpass: &Askpass, remote: &str) -> Result<Command, String> {
    let mut command = Command::new(program()?);
    command.no_window();
    askpass.apply(&mut command);
    command.args([
        "-T",
        "-o",
        "ConnectTimeout=20",
        "-o",
        "ServerAliveInterval=15",
    ]);
    #[cfg(test)]
    command.args(TEST_OPTIONS.lock().map_err(|e| e.to_string())?.iter());
    if let Some(port) = host.port {
        command.args(["-p", &port.to_string()]);
    }
    command.args(["--", &host.destination, remote]);
    Ok(command)
}

/// What the host says about itself: its machine, and the agents already copied there.
pub struct Probe {
    pub arch: String,
    pub installed: Vec<String>,
}

/// The one shell session of a connection, as VS Code's Remote - SSH opens it, so `ssh`
/// authenticates (and asks for a password) once. It reports the host, then waits for one line:
/// `start <id>`, `install <id> <size>` followed by the agent's bytes, or anything else to end.
/// Then the same session becomes the agent's stdio. Fixed text: `sh -c` keeps the user's login
/// shell (fish, csh) out of it, and it has no single quote.
const SESSION: &str = "uname -s; uname -m; ls -1 \"$HOME/.mozaik-server\" 2>/dev/null; \
echo MOZAIK-READY; read cmd id size || exit 0; \
case \"$id\" in \"\"|*[!0-9a-f]*) exit 2;; esac; d=\"$HOME/.mozaik-server/$id\"; \
if [ \"$cmd\" = install ]; then case \"$size\" in \"\"|*[!0-9]*) exit 2;; esac; umask 077; \
mkdir -p \"$HOME/.mozaik-server/locks\" \"$d\" && head -c \"$size\" > \"$d/.part\" && \
chmod 755 \"$d/.part\" && mv \"$d/.part\" \"$d/mozaik-remote\" || exit 3; echo MOZAIK-INSTALLED; \
elif [ \"$cmd\" != start ]; then exit 0; fi; exec \"$d/mozaik-remote\" --stdio";

/// A line of the session's output, read a byte at a time so nothing of the agent's output
/// after it is taken; `None` when `ssh` ended first.
fn line(out: &mut ChildStdout) -> Option<String> {
    let mut bytes = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        match out.read(&mut byte) {
            Ok(1) if byte[0] == b'\n' => return Some(String::from_utf8_lossy(&bytes).into_owned()),
            Ok(1) => bytes.push(byte[0]),
            _ => return None,
        }
        if bytes.len() > 4096 {
            return None;
        }
    }
}

/// Opens the session and reads the host's report; `ssh`'s questions come through `askpass`
/// until then. A host Mozaik cannot serve ends the session.
pub fn open(host: &Host, askpass: &Askpass) -> Result<(Child, Probe), String> {
    let mut child = ssh(host, askpass, &format!("sh -c '{SESSION}'"))?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("ssh could not be started: {e}"))?;
    let out = child.stdout.as_mut().ok_or("ssh has no output")?;
    let mut lines = Vec::new();
    loop {
        match line(out) {
            Some(l) if l == "MOZAIK-READY" => break,
            Some(l) => lines.push(l),
            None => return Err(super::failure(child)),
        }
    }
    let refuse = |child: Child, why: String| {
        end(child);
        Err(why)
    };
    if lines.first().map(String::as_str) != Some("Linux") {
        return refuse(child, "Mozaik works on Linux hosts only".into());
    }
    let arch = match lines.get(1).map(String::as_str) {
        Some("x86_64" | "amd64") => "x86_64",
        Some("aarch64" | "arm64") => "aarch64",
        other => {
            let why = format!(
                "Mozaik works on x86_64 and arm64 hosts, not {}",
                other.unwrap_or("?")
            );
            return refuse(child, why);
        }
    };
    let probe = Probe {
        arch: arch.into(),
        installed: lines[2..].to_vec(),
    };
    Ok((child, probe))
}

/// Tells the session to start agent `ident`, after copying it when `agent` is given.
pub fn proceed(child: &mut Child, ident: &str, agent: Option<&[u8]>) -> Result<(), String> {
    if ident.is_empty() || !ident.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid agent id".into());
    }
    let input = child.stdin.as_mut().ok_or("ssh has no input")?;
    let sent = match agent {
        Some(agent) => input
            .write_all(format!("install {ident} {}\n", agent.len()).as_bytes())
            .and_then(|_| input.write_all(agent)),
        None => input.write_all(format!("start {ident}\n").as_bytes()),
    };
    sent.and_then(|_| input.flush())
        .map_err(|e| format!("ssh: {e}"))?;
    if agent.is_some() {
        // Nothing more is sent until the copy is done, so `head` takes the agent's bytes only.
        let out = child.stdout.as_mut().ok_or("ssh has no output")?;
        if line(out).as_deref() != Some("MOZAIK-INSTALLED") {
            return Err("The agent could not be copied to the host".into());
        }
    }
    Ok(())
}

/// Ends a session that will not start an agent.
pub fn end(mut child: Child) {
    if let Some(input) = child.stdin.as_mut() {
        let _ = input.write_all(b"quit\n");
    }
    drop(child.stdin.take());
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_are_aliases_or_user_host_port() {
        let h = host("me@build-box.lan:2222").unwrap();
        assert_eq!(
            (h.destination.as_str(), h.port),
            ("me@build-box.lan", Some(2222))
        );
        assert_eq!(host("dev").unwrap().port, None);
        for bad in ["-oProxyCommand=x", "me@-x", "a b", "box:port", "x;rm", ""] {
            assert!(host(bad).is_err(), "{bad}");
        }
    }
}
