//! Explicit, user-triggered installation of Mozaik's MCP server in supported agent clients.
//! The renderer chooses only a known client and action. Rust resolves both executables and
//! supplies the fixed `mozaik --mcp` command; no renderer-provided process or argument runs.
use crate::{background::NoWindow, files::atomic_write, tasks::agent_processes::agent_program};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
};

const SERVER: &str = "mozaik";
const MAX_CONFIG: u64 = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Client {
    Codex,
    Claude,
    Opencode,
}

impl Client {
    fn name(self) -> &'static str {
        match self {
            Self::Codex => "Codex",
            Self::Claude => "Claude",
            Self::Opencode => "OpenCode",
        }
    }
    fn program(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::Opencode => "opencode",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    NotInstalled,
    NotConfigured,
    Configured,
    Stale,
    Conflict,
    Error,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientStatus {
    client: Client,
    state: State,
    executable: Option<String>,
    detail: String,
}

#[derive(Debug)]
struct Registration {
    command: String,
    args: Vec<String>,
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn process(client: Client) -> Result<PathBuf, String> {
    let program = agent_program(client.program());
    Command::new(&program)
        .no_window()
        .arg("--version")
        .output()
        .map_err(|_| format!("{} is not installed or is not on PATH", client.name()))?;
    Ok(program)
}

fn mozaik_executable() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|error| format!("Mozaik executable was not found: {error}"))
}

fn output(command: &mut Command, client: Client) -> Result<Output, String> {
    command
        .no_window()
        .output()
        .map_err(|error| format!("{} could not be started: {error}", client.name()))
}

fn failure(output: &Output, client: Client, action: &str) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let message = if stderr.is_empty() { stdout } else { stderr };
    let message = message.chars().take(2_000).collect::<String>();
    if message.is_empty() {
        format!("{} could not {action} the Mozaik MCP server", client.name())
    } else {
        format!(
            "{} could not {action} the Mozaik MCP server: {message}",
            client.name()
        )
    }
}

fn same_path(left: &str, right: &Path) -> bool {
    let left = PathBuf::from(left);
    let left = fs::canonicalize(&left).unwrap_or(left);
    let right = fs::canonicalize(right).unwrap_or_else(|_| right.to_path_buf());
    if cfg!(windows) {
        display(&left).eq_ignore_ascii_case(&display(&right))
    } else {
        left == right
    }
}

fn owned(registration: &Registration) -> bool {
    // Split on both separators: a Windows path in an agent's config is still read on Linux
    // (and in tests), where `Path` does not take `\` as one.
    let name = registration
        .command
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default();
    let stem = name
        .strip_suffix(".exe")
        .or_else(|| name.strip_suffix(".EXE"))
        .unwrap_or(name);
    registration.args == ["--mcp"] && stem.eq_ignore_ascii_case("mozaik")
}

fn classify(registration: Registration, current: &Path) -> (State, String) {
    if !owned(&registration) {
        return (
            State::Conflict,
            "A different MCP server already uses the name “mozaik”; it was not changed.".into(),
        );
    }
    if same_path(&registration.command, current) {
        (State::Configured, "Ready for new agent sessions.".into())
    } else {
        (
            State::Stale,
            format!(
                "The registration points to {}; repair it after an update or move.",
                registration.command
            ),
        )
    }
}

fn codex_registration(program: &Path) -> Result<Option<Registration>, String> {
    let result = output(
        Command::new(program).args(["mcp", "get", SERVER, "--json"]),
        Client::Codex,
    )?;
    if !result.status.success() {
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        return if text.contains("No MCP server named") {
            Ok(None)
        } else {
            Err(failure(&result, Client::Codex, "read"))
        };
    }
    let value: Value = serde_json::from_slice(&result.stdout)
        .map_err(|error| format!("Codex returned an invalid MCP configuration: {error}"))?;
    let transport = value
        .get("transport")
        .ok_or("Codex omitted the MCP transport")?;
    if transport.get("type").and_then(Value::as_str) != Some("stdio") {
        return Ok(Some(Registration {
            command: String::new(),
            args: vec![],
        }));
    }
    let command = transport
        .get("command")
        .and_then(Value::as_str)
        .ok_or("Codex omitted the MCP command")?
        .to_owned();
    let args = transport
        .get("args")
        .and_then(Value::as_array)
        .map(|args| {
            args.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Ok(Some(Registration { command, args }))
}

fn claude_registration(program: &Path) -> Result<Option<Registration>, String> {
    let result = output(
        Command::new(program).args(["mcp", "get", SERVER]),
        Client::Claude,
    )?;
    let text = String::from_utf8_lossy(&result.stdout);
    let errors = String::from_utf8_lossy(&result.stderr);
    if !result.status.success() {
        return if text.contains("No MCP server named") || errors.contains("No MCP server named") {
            Ok(None)
        } else {
            Err(failure(&result, Client::Claude, "read"))
        };
    }
    let field = |name: &str| {
        text.lines()
            .map(str::trim)
            .find_map(|line| line.strip_prefix(name).map(str::trim).map(str::to_owned))
    };
    if field("Type:").as_deref() != Some("stdio") {
        return Ok(Some(Registration {
            command: String::new(),
            args: vec![],
        }));
    }
    let command = field("Command:").ok_or("Claude omitted the MCP command")?;
    let args = field("Args:")
        .filter(|value| !value.is_empty())
        .map(|value| value.split_whitespace().map(str::to_owned).collect())
        .unwrap_or_default();
    Ok(Some(Registration { command, args }))
}

fn home() -> Result<PathBuf, String> {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(key)
        .map(PathBuf::from)
        .ok_or_else(|| "The user configuration folder was not found".into())
}

fn opencode_config() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("OPENCODE_CONFIG") {
        return Ok(PathBuf::from(path));
    }
    let folder = home()?.join(".config").join("opencode");
    let json = folder.join("opencode.json");
    let jsonc = folder.join("opencode.jsonc");
    if json.exists() && jsonc.exists() {
        return Err("OpenCode has both opencode.json and opencode.jsonc; choose one before Mozaik changes it".into());
    }
    Ok(if json.exists() {
        json
    } else if jsonc.exists() {
        jsonc
    } else {
        json
    })
}

fn read_opencode(path: &Path) -> Result<Value, String> {
    match fs::metadata(path) {
        Ok(metadata) if metadata.len() > MAX_CONFIG => {
            return Err("OpenCode's configuration is too large to change safely".into());
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(serde_json::json!({ "$schema": "https://opencode.ai/config.json" }));
        }
        Err(error) => {
            return Err(format!(
                "OpenCode's configuration could not be read: {error}"
            ));
        }
    }
    let bytes = fs::read(path)
        .map_err(|error| format!("OpenCode's configuration could not be read: {error}"))?;
    serde_json::from_slice(&bytes).map_err(|_| {
        "OpenCode's global configuration uses JSONC comments or trailing commas. Mozaik left it unchanged; add the server manually or convert it to valid JSON.".into()
    })
}

/// OpenCode keeps its MCP servers by name directly under `mcp`.
fn opencode_server(value: &Value) -> Option<&Value> {
    value.get("mcp")?.get(SERVER)
}

fn opencode_registration(path: &Path) -> Result<Option<Registration>, String> {
    let value = read_opencode(path)?;
    let Some(server) = opencode_server(&value) else {
        return Ok(None);
    };
    if server.get("type").and_then(Value::as_str) != Some("local") {
        return Ok(Some(Registration {
            command: String::new(),
            args: vec![],
        }));
    }
    let command = server
        .get("command")
        .and_then(Value::as_array)
        .ok_or("OpenCode's Mozaik MCP command is invalid")?;
    let mut command = command.iter().map(|item| item.as_str().map(str::to_owned));
    let executable = command
        .next()
        .flatten()
        .ok_or("OpenCode's Mozaik MCP command is empty")?;
    let args = command
        .collect::<Option<Vec<_>>>()
        .ok_or("OpenCode's Mozaik MCP arguments are invalid")?;
    Ok(Some(Registration {
        command: executable,
        args,
    }))
}

fn registration(client: Client, program: &Path) -> Result<Option<Registration>, String> {
    match client {
        Client::Codex => codex_registration(program),
        Client::Claude => claude_registration(program),
        Client::Opencode => opencode_registration(&opencode_config()?),
    }
}

fn status(client: Client) -> ClientStatus {
    let program = match process(client) {
        Ok(program) => program,
        Err(detail) => {
            return ClientStatus {
                client,
                state: State::NotInstalled,
                executable: None,
                detail,
            };
        }
    };
    let executable = Some(display(&program));
    let current = match mozaik_executable() {
        Ok(current) => current,
        Err(detail) => {
            return ClientStatus {
                client,
                state: State::Error,
                executable,
                detail,
            };
        }
    };
    match registration(client, &program) {
        Ok(None) => ClientStatus {
            client,
            state: State::NotConfigured,
            executable,
            detail: "Installed, but the Mozaik MCP server has not been added.".into(),
        },
        Ok(Some(registration)) => {
            let (state, detail) = classify(registration, &current);
            ClientStatus {
                client,
                state,
                executable,
                detail,
            }
        }
        Err(detail) => ClientStatus {
            client,
            state: State::Error,
            executable,
            detail,
        },
    }
}

fn write_opencode(path: &Path, value: &Value) -> Result<(), String> {
    fs::create_dir_all(
        path.parent()
            .ok_or("Invalid OpenCode configuration folder")?,
    )
    .map_err(|error| format!("OpenCode's configuration folder could not be created: {error}"))?;
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    bytes.push(b'\n');
    atomic_write(path, &bytes)
        .map_err(|error| format!("OpenCode's configuration was not saved: {error}"))
}

fn install_opencode(current: &Path) -> Result<(), String> {
    let path = opencode_config()?;
    let mut value = read_opencode(&path)?;
    let root = value
        .as_object_mut()
        .ok_or("OpenCode's global configuration must be an object")?;
    let mcp = root.entry("mcp").or_insert_with(|| serde_json::json!({}));
    let mcp = mcp
        .as_object_mut()
        .ok_or("OpenCode's mcp setting must be an object")?;
    mcp.insert(
        SERVER.into(),
        serde_json::json!({
            "type": "local",
            "command": [display(current), "--mcp"],
            "enabled": true
        }),
    );
    write_opencode(&path, &value)
}

fn remove_opencode() -> Result<(), String> {
    let path = opencode_config()?;
    let mut value = read_opencode(&path)?;
    if let Some(mcp) = value.get_mut("mcp").and_then(Value::as_object_mut) {
        mcp.remove(SERVER);
    }
    write_opencode(&path, &value)
}

fn install(client: Client) -> Result<(), String> {
    let program = process(client)?;
    let current = mozaik_executable()?;
    if let Some(existing) = registration(client, &program)? {
        let (state, detail) = classify(existing, &current);
        match state {
            State::Configured => return Ok(()),
            State::Stale => remove(client)?,
            State::Conflict => return Err(detail),
            _ => return Err(detail),
        }
    }
    if matches!(client, Client::Opencode) {
        return install_opencode(&current);
    }
    let result = match client {
        Client::Codex => output(
            Command::new(&program)
                .args(["mcp", "add", SERVER, "--"])
                .arg(&current)
                .arg("--mcp"),
            client,
        )?,
        Client::Claude => output(
            Command::new(&program)
                .args([
                    "mcp",
                    "add",
                    "--scope",
                    "user",
                    "--transport",
                    "stdio",
                    SERVER,
                    "--",
                ])
                .arg(&current)
                .arg("--mcp"),
            client,
        )?,
        Client::Opencode => unreachable!(),
    };
    if result.status.success() {
        Ok(())
    } else {
        Err(failure(&result, client, "add"))
    }
}

fn remove(client: Client) -> Result<(), String> {
    let program = process(client)?;
    let Some(existing) = registration(client, &program)? else {
        return Ok(());
    };
    if !owned(&existing) {
        return Err("A different MCP server uses the name “mozaik”; it was not removed.".into());
    }
    if matches!(client, Client::Opencode) {
        return remove_opencode();
    }
    let result = match client {
        Client::Codex => output(
            Command::new(&program).args(["mcp", "remove", SERVER]),
            client,
        )?,
        Client::Claude => output(
            Command::new(&program).args(["mcp", "remove", "--scope", "user", SERVER]),
            client,
        )?,
        Client::Opencode => unreachable!(),
    };
    if result.status.success() {
        Ok(())
    } else {
        Err(failure(&result, client, "remove"))
    }
}

#[tauri::command]
pub async fn mcp_clients() -> Result<Vec<ClientStatus>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        [Client::Codex, Client::Claude, Client::Opencode]
            .into_iter()
            .map(status)
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn mcp_install(client: Client) -> Result<Vec<ClientStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        install(client)?;
        Ok([Client::Codex, Client::Claude, Client::Opencode]
            .into_iter()
            .map(status)
            .collect())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn mcp_remove(client: Client) -> Result<Vec<ClientStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        remove(client)?;
        Ok([Client::Codex, Client::Claude, Client::Opencode]
            .into_iter()
            .map(status)
            .collect())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_mozaik_stdio_registration_is_owned() {
        assert!(owned(&Registration {
            command: "C:\\Apps\\mozaik.exe".into(),
            args: vec!["--mcp".into()]
        }));
        assert!(owned(&Registration {
            command: "/usr/bin/mozaik".into(),
            args: vec!["--mcp".into()]
        }));
        assert!(!owned(&Registration {
            command: "C:\\Apps\\mozaik-helper.exe".into(),
            args: vec!["--mcp".into()]
        }));
        assert!(!owned(&Registration {
            command: "node".into(),
            args: vec!["--mcp".into()]
        }));
        assert!(!owned(&Registration {
            command: "mozaik".into(),
            args: vec!["--other".into()]
        }));
    }

    #[test]
    fn reads_the_server_by_name_under_opencode_mcp() {
        let config = serde_json::json!({"mcp":{"mozaik":{"type":"local"},"other":{}}});
        assert_eq!(opencode_server(&config).unwrap()["type"], "local");
        assert!(opencode_server(&serde_json::json!({"mcp":{"other":{}}})).is_none());
    }
}
