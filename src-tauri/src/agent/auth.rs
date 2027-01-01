//! Claude's account in each profile: `claude auth status`, `login` and `logout` with the
//! profile's config folder, each run on the user's action (decision 059).
use super::*;
use std::time::{Duration, Instant};

/// How long a status or a logout may take, and how long the login waits for the browser.
const STATUS_TIME: Duration = Duration::from_secs(20);
const LOGIN_TIME: Duration = Duration::from_secs(600);

/// A profile's account, as `claude auth status` reports it (checked with Claude Code 2.1.358).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeAccount {
    pub profile: String,
    pub logged_in: bool,
    pub email: Option<String>,
    /// `pro`, `max`, … for a Claude subscription.
    pub plan: Option<String>,
    /// `claude.ai`, or the Console's API key.
    pub method: Option<String>,
}

/// The fixed subcommands Mozaik runs.
#[derive(Clone, Copy)]
enum Auth {
    Status,
    Login,
    Logout,
}

impl Auth {
    fn args(self) -> &'static [&'static str] {
        match self {
            Auth::Status => &["auth", "status", "--json"],
            Auth::Login => &["auth", "login"],
            Auth::Logout => &["auth", "logout"],
        }
    }
}

/// Runs one of them for a profile Tasks offers; its output when it ends in time.
fn run(profile: &str, auth: Auth) -> Result<String, String> {
    let mut command = Command::new(program(Kind::Claude)?);
    match claude_home(profile)?.variable {
        Some(folder) => command.env(CLAUDE_CONFIG_DIR, folder),
        None => command.env_remove(CLAUDE_CONFIG_DIR),
    };
    let mut child = command
        .no_window()
        .env_remove("CLAUDECODE")
        .args(auth.args())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Claude Code could not be started: {error}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("Claude's output is unavailable")?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or("Claude's output is unavailable")?;
    let out = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let err = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });
    let limit = match auth {
        Auth::Login => LOGIN_TIME,
        _ => STATUS_TIME,
    };
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            break status;
        }
        if started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Claude Code did not finish in time".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let out = out.join().unwrap_or_default();
    let err = err.join().unwrap_or_default();
    // `status` reports a logged-out profile with a failing exit and its JSON.
    if status.success() || matches!(auth, Auth::Status) && !out.trim().is_empty() {
        return Ok(out);
    }
    let said = err.trim();
    let said = if said.is_empty() { out.trim() } else { said };
    Err(said
        .lines()
        .last()
        .filter(|line| !line.is_empty())
        .unwrap_or("Claude Code did not finish")
        .chars()
        .take(300)
        .collect())
}

/// Reads `claude auth status --json`; what it does not know is left out.
pub(crate) fn account(profile: &str, status: &str) -> ClaudeAccount {
    let value: Value = serde_json::from_str(status.trim()).unwrap_or_default();
    let text = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    ClaudeAccount {
        profile: profile.to_owned(),
        logged_in: value.get("loggedIn").and_then(Value::as_bool) == Some(true),
        email: text("email"),
        plan: text("subscriptionType"),
        method: text("authMethod"),
    }
}

/// Each profile's account, read at once on the user's action.
#[tauri::command]
pub async fn agent_claude_accounts() -> Result<Vec<ClaudeAccount>, String> {
    blocking(|| {
        let home = std::env::home_dir().ok_or("The home folder was not found")?;
        let default = agent_home(CLAUDE_CONFIG_DIR, ".claude");
        let profiles = claude_profiles(&home, default.as_deref());
        let threads: Vec<_> = profiles
            .into_iter()
            .map(|profile| {
                std::thread::spawn(move || {
                    let status = run(&profile.name, Auth::Status).unwrap_or_default();
                    account(&profile.name, &status)
                })
            })
            .collect();
        Ok(threads
            .into_iter()
            .filter_map(|thread| thread.join().ok())
            .collect())
    })
    .await
}

/// Logs a profile in (Claude opens the browser) or out; its account after.
#[tauri::command]
pub async fn agent_claude_auth(profile: String, login: bool) -> Result<ClaudeAccount, String> {
    blocking(move || {
        run(&profile, if login { Auth::Login } else { Auth::Logout })?;
        let status = run(&profile, Auth::Status).unwrap_or_default();
        Ok(account(&profile, &status))
    })
    .await
}
