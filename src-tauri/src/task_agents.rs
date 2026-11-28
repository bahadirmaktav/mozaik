//! Durable task-bound coding-agent sessions. Provider adapters and repository preparation use
//! this one lifecycle; workflow status remains in `tasks.json` and is deliberately separate.
use crate::files::atomic_write;
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};

const SESSION_SCHEMA: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Claude,
    Codex,
    Opencode,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkMode {
    Local,
    Remote,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentState {
    Idle,
    Starting,
    Running,
    NeedsInput,
    NeedsApproval,
    Review,
    PublishFailed,
    Failed,
    Cancelled,
    Interrupted,
}

impl AgentState {
    fn may_transition_to(self, next: Self) -> bool {
        use AgentState::*;
        matches!(
            (self, next),
            (Idle, Starting)
                | (Starting, Running | Failed | Cancelled)
                | (
                    Running,
                    NeedsInput | NeedsApproval | Review | Failed | Cancelled | Interrupted
                )
                | (NeedsInput, Running | Cancelled | Interrupted)
                | (NeedsApproval, Running | Cancelled | Interrupted)
                | (Review, Running | PublishFailed | Cancelled)
                | (PublishFailed, Review | Running | Cancelled)
                | (Interrupted, Running | Cancelled)
        ) || self == next
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalWorkspace {
    pub repository: String,
    pub worktree: String,
    pub base_ref: String,
    pub branch: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWorkspace {
    pub gitlab_origin: String,
    pub project_id: u64,
    pub clone_protocol: String,
    pub cache_path: String,
    pub target_branch: String,
    pub source_branch: String,
    pub pushed_sha: Option<String>,
    pub merge_request_iid: Option<u64>,
    pub merge_request_url: Option<String>,
    pub merge_request_state: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "mode", content = "workspace", rename_all = "snake_case")]
pub enum Workspace {
    Local(LocalWorkspace),
    Remote(RemoteWorkspace),
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MessageRole {
    User,
    Agent,
    System,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub role: MessageRole,
    pub text: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Pending,
    Allowed,
    Denied,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub description: String,
    pub decision: ApprovalDecision,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub schema_version: u32,
    pub task_id: String,
    pub provider: Provider,
    pub work_mode: WorkMode,
    pub provider_session_id: Option<String>,
    pub state: AgentState,
    pub workspace: Workspace,
    pub messages: Vec<Message>,
    pub approvals: Vec<Approval>,
    pub result_summary: Option<String>,
    pub publish_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl Session {
    pub fn new(task_id: String, provider: Provider, workspace: Workspace, prompt: String) -> Self {
        let now = crate::tasks::now();
        let work_mode = match workspace {
            Workspace::Local(_) => WorkMode::Local,
            Workspace::Remote(_) => WorkMode::Remote,
        };
        Self {
            schema_version: SESSION_SCHEMA,
            task_id,
            provider,
            work_mode,
            provider_session_id: None,
            state: AgentState::Starting,
            workspace,
            messages: vec![Message {
                id: uuid::Uuid::new_v4().to_string(),
                role: MessageRole::User,
                text: prompt,
                created_at: now.clone(),
            }],
            approvals: Vec::new(),
            result_summary: None,
            publish_error: None,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    pub fn transition(&mut self, next: AgentState) -> Result<(), String> {
        if !self.state.may_transition_to(next) {
            return Err(format!(
                "The agent cannot move from {:?} to {:?}",
                self.state, next
            ));
        }
        self.state = next;
        self.updated_at = crate::tasks::now();
        Ok(())
    }

    pub fn add_message(&mut self, role: MessageRole, text: String) -> Result<(), String> {
        let text = text.trim();
        if text.is_empty() {
            return Err("A message cannot be empty".into());
        }
        if text.chars().count() > 100_000 {
            return Err("A message can have at most 100000 characters".into());
        }
        self.messages.push(Message {
            id: uuid::Uuid::new_v4().to_string(),
            role,
            text: text.into(),
            created_at: crate::tasks::now(),
        });
        self.updated_at = crate::tasks::now();
        Ok(())
    }

    pub fn request_approval(&mut self, description: String) -> Result<String, String> {
        let description = description.trim();
        if description.is_empty() {
            return Err("An approval needs a description".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.approvals.push(Approval {
            id: id.clone(),
            description: description.into(),
            decision: ApprovalDecision::Pending,
            created_at: crate::tasks::now(),
            resolved_at: None,
        });
        self.transition(AgentState::NeedsApproval)?;
        Ok(id)
    }

    pub fn resolve_approval(&mut self, id: &str, decision: ApprovalDecision) -> Result<(), String> {
        if decision == ApprovalDecision::Pending {
            return Err("An approval must be allowed or denied".into());
        }
        let approval = self
            .approvals
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or("That approval no longer exists")?;
        if approval.decision != ApprovalDecision::Pending {
            return Err("That approval was already answered".into());
        }
        approval.decision = decision;
        approval.resolved_at = Some(crate::tasks::now());
        self.transition(AgentState::Running)
    }
}

pub struct Sessions {
    directory: PathBuf,
    gate: Mutex<()>,
}

impl Sessions {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            gate: Mutex::new(()),
        }
    }

    fn file(&self, task_id: &str) -> Result<PathBuf, String> {
        uuid::Uuid::parse_str(task_id).map_err(|_| "Invalid task ID")?;
        Ok(self.directory.join(format!("{task_id}.json")))
    }

    pub fn load(&self, task_id: &str) -> Result<Option<Session>, String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "Agent sessions are unavailable")?;
        self.load_unlocked(task_id)
    }

    fn load_unlocked(&self, task_id: &str) -> Result<Option<Session>, String> {
        let file = self.file(task_id)?;
        let bytes = match fs::read(&file) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(format!("The agent session could not be read: {error}")),
        };
        let session: Session = serde_json::from_slice(&bytes).map_err(|error| {
            format!("The agent session is damaged and was left unchanged: {error}")
        })?;
        if session.schema_version != SESSION_SCHEMA || session.task_id != task_id {
            return Err("The agent session is incompatible and was left unchanged".into());
        }
        Ok(Some(session))
    }

    pub fn create(&self, session: Session) -> Result<Session, String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "Agent sessions are unavailable")?;
        if self.load_unlocked(&session.task_id)?.is_some() {
            return Err("That task already has an agent session".into());
        }
        self.save_unlocked(&session)?;
        Ok(session)
    }

    pub fn update(
        &self,
        task_id: &str,
        change: impl FnOnce(&mut Session) -> Result<(), String>,
    ) -> Result<Session, String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "Agent sessions are unavailable")?;
        let mut session = self
            .load_unlocked(task_id)?
            .ok_or("That task has no agent session")?;
        change(&mut session)?;
        self.save_unlocked(&session)?;
        Ok(session)
    }

    fn save_unlocked(&self, session: &Session) -> Result<(), String> {
        fs::create_dir_all(&self.directory)
            .map_err(|error| format!("The agent session was not saved: {error}"))?;
        let bytes = serde_json::to_vec_pretty(session).map_err(|error| error.to_string())?;
        atomic_write(&self.file(&session.task_id)?, &bytes)
            .map_err(|error| format!("The agent session was not saved: {error}"))
    }
}

pub fn storage(app: &tauri::AppHandle) -> Result<Sessions, String> {
    use tauri::Manager;
    Ok(Sessions::new(
        app.path()
            .app_data_dir()
            .map_err(|error| error.to_string())?
            .join("task-agents"),
    ))
}

#[tauri::command]
pub async fn task_agent_session(
    sessions: tauri::State<'_, Sessions>,
    task_id: String,
) -> Result<Option<Session>, String> {
    let sessions = sessions.inner();
    sessions.load(&task_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local() -> Workspace {
        Workspace::Local(LocalWorkspace {
            repository: "C:/repo".into(),
            worktree: "C:/data/task".into(),
            base_ref: "main".into(),
            branch: "task/one".into(),
        })
    }

    #[test]
    fn provider_and_mode_are_fixed_while_a_session_moves_through_review() {
        let task = uuid::Uuid::new_v4().to_string();
        let mut session = Session::new(task, Provider::Codex, local(), "Do it".into());
        assert_eq!(session.work_mode, WorkMode::Local);
        session.transition(AgentState::Running).unwrap();
        session.transition(AgentState::Review).unwrap();
        session
            .add_message(MessageRole::User, "Fix it".into())
            .unwrap();
        session.transition(AgentState::Running).unwrap();
        session.transition(AgentState::Review).unwrap();
        assert_eq!(session.provider, Provider::Codex);
        assert!(session.transition(AgentState::Starting).is_err());
    }

    #[test]
    fn approvals_are_answered_once_and_resume_the_same_session() {
        let task = uuid::Uuid::new_v4().to_string();
        let mut session = Session::new(task, Provider::Claude, local(), "Do it".into());
        session.transition(AgentState::Running).unwrap();
        let approval = session.request_approval("Write file".into()).unwrap();
        session
            .resolve_approval(&approval, ApprovalDecision::Allowed)
            .unwrap();
        assert_eq!(session.state, AgentState::Running);
        assert!(
            session
                .resolve_approval(&approval, ApprovalDecision::Denied)
                .is_err()
        );
    }

    #[test]
    fn records_round_trip_and_damaged_data_is_not_replaced() {
        let directory = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(directory.path().to_path_buf());
        let task = uuid::Uuid::new_v4().to_string();
        let session = Session::new(task.clone(), Provider::Opencode, local(), "Do it".into());
        sessions.create(session.clone()).unwrap();
        assert_eq!(sessions.load(&task).unwrap(), Some(session));
        assert!(
            sessions
                .create(Session::new(
                    task.clone(),
                    Provider::Codex,
                    local(),
                    "x".into()
                ))
                .is_err()
        );
        fs::write(directory.path().join(format!("{task}.json")), b"{").unwrap();
        assert!(sessions.load(&task).unwrap_err().contains("left unchanged"));
        assert!(sessions.update(&task, |_| Ok(())).is_err());
        assert_eq!(
            fs::read(directory.path().join(format!("{task}.json"))).unwrap(),
            b"{"
        );
    }
}
