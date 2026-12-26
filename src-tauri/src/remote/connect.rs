//! Remote - SSH (decision 058): connecting to a Linux host through the user's OpenSSH. The
//! host is probed once for its machine and the agents copied before; a missing agent is
//! copied only after the user confirmed it. `ssh`'s questions are asked in the renderer.
use super::{
    Attached, Started, TARGETS, Target, agent_binary,
    askpass::{Ask, Askpass},
    docker, failure, ssh, start, target,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, mpsc},
    time::Duration,
};
use tauri::Emitter;

static ANSWERS: LazyLock<Mutex<HashMap<String, mpsc::Sender<Option<String>>>>> =
    LazyLock::new(Default::default);

#[derive(Serialize, Clone)]
struct Question {
    id: String,
    prompt: String,
    secret: bool,
}

/// Asks every window; the first answer counts, and none within five minutes cancels.
fn ask_in_windows(app: &tauri::AppHandle) -> Ask {
    let app = app.clone();
    Arc::new(move |prompt, secret| {
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, answer) = mpsc::channel();
        ANSWERS.lock().ok()?.insert(id.clone(), sender);
        let question = Question {
            id: id.clone(),
            prompt: prompt.to_owned(),
            secret,
        };
        let _ = app.emit("remote-askpass", question);
        let answered = answer.recv_timeout(Duration::from_secs(300)).ok().flatten();
        ANSWERS.lock().ok()?.remove(&id);
        answered
    })
}

/// The renderer's answer to an `ssh` question; `None` cancels it.
#[tauri::command]
pub fn remote_askpass_answer(id: String, answer: Option<String>) -> Result<(), String> {
    if let Some(sender) = ANSWERS.lock().map_err(|e| e.to_string())?.remove(&id) {
        let _ = sender.send(answer);
    }
    Ok(())
}

/// The hosts of `~/.ssh/config`, for the list.
#[tauri::command]
pub fn remote_ssh_hosts() -> Vec<String> {
    ssh::configured()
}

/// Connects to `host`; `NeedsAgent` when Mozaik's agent is not there and `install` was not
/// given (the user confirms copying it).
#[tauri::command]
pub async fn remote_ssh_attach(
    app: tauri::AppHandle,
    host: String,
    install: bool,
) -> Result<Attached, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        let attached = attach(&host, install, &program, ask_in_windows(&app), |arch| {
            agent_binary(&app, arch)
        })?;
        if let Attached::Connected { target, .. } = &attached {
            super::watching::report(&app, target)?;
        }
        Ok(attached)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `remote_ssh_attach` with its askpass program, answerer and agents given (tests).
pub(super) fn attach(
    spec: &str,
    install: bool,
    askpass_program: &std::path::Path,
    ask: Ask,
    agent_for: impl Fn(&str) -> Result<std::path::PathBuf, String>,
) -> Result<Attached, String> {
    let host = ssh::host(spec)?;
    let id = format!(
        "ssh-{}",
        &files_core::digest(host_key(&host).as_bytes())[..12]
    );
    let label = format!("SSH: {spec}");
    if target(&id).is_ok() {
        return Ok(Attached::Connected {
            target: id,
            label,
            folder: "/".into(),
        });
    }
    let askpass = Askpass::start(askpass_program.to_owned(), ask)?;
    let probe = ssh::probe(&host, &askpass)?;
    let agent = std::fs::read(agent_for(&probe.arch)?).map_err(|e| e.to_string())?;
    let ident = docker::ident(&agent);
    if !probe.installed.contains(&ident) {
        if !install {
            return Ok(Attached::NeedsAgent);
        }
        ssh::install(&host, &askpass, &ident, &agent)?;
    }
    let Started { child, connection } = start(ssh::start(&host, &askpass, &ident)?)?;
    let hello = match connection.hello() {
        Ok(hello) => hello,
        Err(_) => {
            drop(connection);
            return Err(failure(child));
        }
    };
    let folder = hello
        .home
        .filter(|h| h.starts_with('/'))
        .unwrap_or_else(|| "/".into());
    TARGETS.lock().map_err(|e| e.to_string())?.insert(
        id.clone(),
        Arc::new(Target {
            label: label.clone(),
            connection,
            child: Mutex::new(child),
        }),
    );
    Ok(Attached::Connected {
        target: id,
        label,
        folder,
    })
}

fn host_key(host: &ssh::Host) -> String {
    format!("{}:{}", host.destination, host.port.unwrap_or(22))
}
