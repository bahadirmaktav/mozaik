//! The coding agents a terminal's shell can start with, and the conversation they continue.
use super::shell_stem;
use serde::{Deserialize, Serialize};

/// A coding agent the user can start beside the code. Only these names exist: the renderer
/// never passes a program.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
    Opencode,
}
impl Agent {
    fn command(self) -> &'static str {
        match self {
            Agent::Claude => "claude",
            Agent::Codex => "codex",
            Agent::Opencode => "opencode",
        }
    }
    pub(super) fn name(self) -> &'static str {
        match self {
            Agent::Claude => "Claude Code",
            Agent::Codex => "Codex",
            Agent::Opencode => "OpenCode",
        }
    }
}

/// The conversation of an agent's session, which the IDE keeps (`ide/agent_sessions.rs`).
#[derive(Deserialize, Clone, Debug)]
pub struct Conversation {
    /// The kept session.
    pub entry: String,
    /// The agent's own ID of it; Codex chooses its own, so a new one has none yet.
    pub id: Option<String>,
    pub resume: bool,
}

/// The agent's command, in words that need no quotes in any shell: an ID is only ever a UUID.
pub(super) fn agent_command(
    agent: Agent,
    conversation: Option<&Conversation>,
) -> Result<Vec<String>, String> {
    let mut words = vec![agent.command().to_owned()];
    let Some(conversation) = conversation else {
        return Ok(words);
    };
    let id = conversation
        .id
        .as_deref()
        .map(uuid::Uuid::parse_str)
        .transpose()
        .map_err(|_| "Invalid conversation ID")?
        .map(|id| id.to_string());
    match (agent, conversation.resume, id) {
        (Agent::Claude, resume, Some(id)) => {
            words.push(if resume { "--resume" } else { "--session-id" }.into());
            words.push(id);
        }
        // Without an ID Codex shows its own list of conversations.
        (Agent::Codex, true, id) => {
            words.push("resume".into());
            words.extend(id);
        }
        _ => {}
    }
    Ok(words)
}
/// Arguments that make a shell run the agent first and stay open after it, so the user's
/// `PATH` and profile apply and a missing program shows the shell's own message. PowerShell
/// goes through `prompt_args`, which also carries the prompt script.
pub(super) fn agent_args(program: &str, command: &[String]) -> Vec<String> {
    let line = command.join(" ");
    match shell_stem(program).as_str() {
        "cmd" => std::iter::once("/k".to_owned())
            .chain(command.iter().cloned())
            .collect(),
        "fish" => vec!["-C".into(), line],
        _ => vec!["-i".into(), "-c".into(), format!("{line}; exec \"$0\" -i")],
    }
}
/// Command Prompt looks for a program in the current folder before `PATH`, so a `claude.bat`
/// at the top of the opened project would run instead of the installed agent. This variable
/// turns that off for the agent's session (as PowerShell always does); `.\name` still works.
pub(super) fn agent_env(program: &str) -> Option<(String, String)> {
    (shell_stem(program) == "cmd").then(|| {
        (
            "NoDefaultCurrentDirectoryInExePath".to_owned(),
            "1".to_owned(),
        )
    })
}
