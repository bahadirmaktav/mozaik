//! The SSH transport (decision 058): the user's OpenSSH with fixed argument vectors and the
//! user's own `ssh_config`, keys and agent. The host is checked before it reaches the command
//! line; the remote commands are fixed text with only Mozaik's agent id in them. Each run asks
//! its questions through `askpass.rs`.
use super::askpass::Askpass;
use crate::background::NoWindow;
use std::{
    env,
    io::Write,
    path::PathBuf,
    process::{Child, Command, Stdio},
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

pub fn probe(host: &Host, askpass: &Askpass) -> Result<Probe, String> {
    let output = ssh(
        host,
        askpass,
        "uname -s; uname -m; ls -1 ~/.mozaik-server 2>/dev/null; true",
    )?
    .stdin(Stdio::null())
    .output()
    .map_err(|e| format!("ssh could not be started: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "ssh: {}",
            String::from_utf8_lossy(&output.stderr)
                .trim()
                .lines()
                .last()
                .unwrap_or("connection failed")
        ));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut lines = text.lines();
    if lines.next() != Some("Linux") {
        return Err("Mozaik works on Linux hosts only".into());
    }
    let arch = match lines.next() {
        Some("x86_64" | "amd64") => "x86_64",
        Some("aarch64" | "arm64") => "aarch64",
        other => {
            return Err(format!(
                "Mozaik works on x86_64 and arm64 hosts, not {}",
                other.unwrap_or("?")
            ));
        }
    };
    Ok(Probe {
        arch: arch.into(),
        installed: lines.map(str::to_owned).collect(),
    })
}

/// Copies the agent to `~/.mozaik-server/<ident>/`, through a part file renamed at the end.
pub fn install(host: &Host, askpass: &Askpass, ident: &str, agent: &[u8]) -> Result<(), String> {
    let script = format!(
        "set -e; umask 077; d=~/.mozaik-server/{ident}; mkdir -p ~/.mozaik-server/locks \"$d\"; \
         cat > \"$d/.part\"; chmod 755 \"$d/.part\"; mv \"$d/.part\" \"$d/mozaik-remote\""
    );
    let mut child = ssh(host, askpass, &script)?
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("ssh could not be started: {e}"))?;
    let written = child
        .stdin
        .take()
        .ok_or("ssh has no input")?
        .write_all(agent);
    let result = child.wait_with_output().map_err(|e| e.to_string())?;
    if result.status.success() && written.is_ok() {
        Ok(())
    } else {
        Err(format!(
            "The agent could not be copied: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ))
    }
}

/// The agent on stdio; its locks are `~/.mozaik-server/locks`, beside it.
pub fn start(host: &Host, askpass: &Askpass, ident: &str) -> Result<Child, String> {
    ssh(
        host,
        askpass,
        &format!("exec ~/.mozaik-server/{ident}/mozaik-remote --stdio"),
    )?
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|e| format!("ssh could not be started: {e}"))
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
