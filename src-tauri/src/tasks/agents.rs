//! Durable task-bound coding-agent sessions. Provider adapters and repository preparation use
//! this one lifecycle; workflow status remains in `tasks.json` and is deliberately separate.
mod commits;
mod workspaces;

pub(crate) use commits::*;
pub(crate) use workspaces::*;

use crate::background::NoWindow;
use crate::files::atomic_write;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::Mutex,
};

const SESSION_SCHEMA: u32 = 1;
/// Step lines are a log of the agent's actions and the view shows only the newest, so a
/// session keeps the newest ones: a long run no longer grows its file with every command.
const STEP_LIMIT: usize = 200;
/// The messages a window gets besides the agent's last one (`Session::into_view`).
const VIEW_TAIL: usize = 20;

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
    /// Kept to read sessions saved while agents could ask; no session enters it now.
    NeedsInput,
    NeedsApproval,
    /// `in_terminal` was written by a reverted build that continued a reviewed task in a
    /// terminal; such a session is read as waiting in Review.
    #[serde(alias = "in_terminal")]
    Review,
    PublishFailed,
    Failed,
    Cancelled,
    Interrupted,
    /// The task is Done: the session's work ended and its folder was cleaned up (or kept,
    /// with `cleanup_required`). Nothing continues it (decision 047).
    Closed,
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
                    NeedsInput
                        | NeedsApproval
                        | Review
                        | PublishFailed
                        | Failed
                        | Cancelled
                        | Interrupted
                )
                | (NeedsInput, Running | Cancelled | Interrupted)
                | (NeedsApproval, Running | Cancelled | Interrupted)
                | (Review, Running | PublishFailed | Cancelled)
                | (PublishFailed, Review | Running | Cancelled)
                | (Interrupted, Running | Cancelled)
                // A stopped agent continues its conversation on the user's instruction, and
                // a failed one writes the JIRA report on Done.
                | (Cancelled | Failed, Running)
        ) || (next == Closed && self != Idle)
            || self == next
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalWorkspace {
    pub repository: String,
    pub worktree: String,
    pub base_ref: String,
    pub branch: String,
    /// The commit the task's work started from, so its commits can be found after a merge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_sha: Option<String>,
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
    /// The commit the clone's source branch started from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_sha: Option<String>,
}

impl RemoteWorkspace {
    /// GitLab said the task's merge request was merged: the work is in the target branch,
    /// so nothing is pushed or asked any more; only Finish remains (decision 047).
    pub fn merged(&self) -> bool {
        self.merge_request_state.as_deref() == Some("merged")
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "mode", content = "workspace", rename_all = "snake_case")]
pub enum Workspace {
    Local(LocalWorkspace),
    Remote(RemoteWorkspace),
}

impl Workspace {
    /// The folder the agent works in.
    pub fn folder(&self) -> &str {
        match self {
            Workspace::Local(workspace) => &workspace.worktree,
            Workspace::Remote(workspace) => &workspace.cache_path,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MessageRole {
    User,
    Agent,
    System,
    /// One action the agent took (a command, an edit), shown as the work goes on.
    Step,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_request_id: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_method: Option<String>,
}

/// The choices Start work made, for the details and the agent's terminal.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartChoices {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub extra_prompt: Option<String>,
    /// Claude's profile folder; `None` is the one Claude uses by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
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
    #[serde(default)]
    pub cleanup_required: bool,
    /// What the agent is doing right now (a command that runs); cleared when its turn ends.
    #[serde(default)]
    pub activity: Option<String>,
    /// The task was marked Done and the agent writes its JIRA report in this turn; its end
    /// sends the report and closes the session.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub closing: bool,
    /// `None` in sessions started before the choices were kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<StartChoices>,
    /// The agent's open terminal, only in the view a window gets.
    #[serde(default, skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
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
            activity: None,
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
            cleanup_required: false,
            closing: false,
            start: None,
            terminal: None,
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
        if next != AgentState::Running {
            self.activity = None;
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
        let step = role == MessageRole::Step;
        self.messages.push(Message {
            id: uuid::Uuid::new_v4().to_string(),
            role,
            text: text.into(),
            created_at: crate::tasks::now(),
        });
        if step
            && self
                .messages
                .iter()
                .filter(|message| message.role == MessageRole::Step)
                .count()
                > STEP_LIMIT
            && let Some(oldest) = self
                .messages
                .iter()
                .position(|message| message.role == MessageRole::Step)
        {
            self.messages.remove(oldest);
        }
        self.updated_at = crate::tasks::now();
        Ok(())
    }

    /// What a window gets: the agent's last message, the newest messages after it and the
    /// pending approvals, which is all the task's details show. The whole conversation stays
    /// in the session's file; sending it with every step made each update grow with the run.
    pub fn into_view(mut self) -> Self {
        let tail = self.messages.len().saturating_sub(VIEW_TAIL);
        let agent = self
            .messages
            .iter()
            .rposition(|message| message.role == MessageRole::Agent);
        let mut messages = self.messages.split_off(tail);
        if let Some(agent) = agent
            && agent < tail
        {
            messages.insert(0, self.messages.swap_remove(agent));
        }
        self.messages = messages;
        self.approvals
            .retain(|approval| approval.decision == ApprovalDecision::Pending);
        self
    }

    pub fn request_approval(&mut self, description: String) -> Result<String, String> {
        self.request_provider_approval(description, None, None)
    }

    pub fn request_provider_approval(
        &mut self,
        description: String,
        provider_request_id: Option<serde_json::Value>,
        provider_method: Option<String>,
    ) -> Result<String, String> {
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
            provider_request_id,
            provider_method,
        });
        self.transition(AgentState::NeedsApproval)?;
        Ok(id)
    }

    /// The turn ended while an approval still waited (the agent went on without it): the
    /// request can no longer be answered, so it goes, with a note, and the session leaves
    /// Needs Approval for the turn's end.
    pub fn end_turn_approvals(&mut self) -> Result<(), String> {
        let unanswered: Vec<String> = self
            .approvals
            .iter()
            .filter(|approval| approval.decision == ApprovalDecision::Pending)
            .map(|approval| approval.description.clone())
            .collect();
        if unanswered.is_empty() {
            return Ok(());
        }
        self.approvals
            .retain(|approval| approval.decision != ApprovalDecision::Pending);
        self.add_message(
            MessageRole::System,
            format!(
                "The turn ended before this was answered: {}",
                unanswered.join("; ")
            ),
        )?;
        if matches!(
            self.state,
            AgentState::NeedsApproval | AgentState::NeedsInput
        ) {
            self.transition(AgentState::Running)?;
        }
        Ok(())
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

    pub fn list(&self) -> Result<Vec<Session>, String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "Agent sessions are unavailable")?;
        let entries = match fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(format!("Agent sessions could not be read: {error}")),
        };
        let mut sessions = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| error.to_string())?;
            if !entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_file()
            {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let Some(task_id) = name.strip_suffix(".json") else {
                continue;
            };
            if uuid::Uuid::parse_str(task_id).is_err() {
                continue;
            }
            // A damaged session stays unchanged on disk and out of the list; it no longer
            // hides every other session.
            match self.load_unlocked(task_id) {
                Ok(Some(session)) => sessions.push(session),
                Ok(None) => {}
                Err(error) => eprintln!("Agent session {task_id} skipped: {error}"),
            }
        }
        sessions.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        Ok(sessions)
    }

    /// Deletes a task's session file (its task is deleted; its folder is gone already).
    pub fn remove(&self, task_id: &str) -> Result<(), String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "Agent sessions are unavailable")?;
        match fs::remove_file(self.file(task_id)?) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("The agent session was not removed: {error}")),
        }
    }

    /// The folder holding the local tasks' worktrees.
    pub fn worktrees(&self) -> PathBuf {
        self.directory.join("worktrees")
    }

    /// The folder for prompts too long for a command line.
    pub fn prompts(&self) -> PathBuf {
        self.directory.join("prompts")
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

    /// Held while this process runs: the sessions are its own to correct at start. `None` while
    /// another Mozaik runs on the same data, whose agents may be working.
    pub fn claim(&self) -> Option<fs::File> {
        fs::create_dir_all(&self.directory).ok()?;
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.directory.join("owner.lock"))
            .ok()?;
        fs2::FileExt::try_lock_exclusive(&file).ok()?;
        Some(file)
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

    /// Changes a session and saves it; `false` means the change left it as it was (the same
    /// activity again, for example), so nothing was written.
    pub fn update(
        &self,
        task_id: &str,
        change: impl FnOnce(&mut Session) -> Result<(), String>,
    ) -> Result<(Session, bool), String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "Agent sessions are unavailable")?;
        let mut session = self
            .load_unlocked(task_id)?
            .ok_or("That task has no agent session")?;
        let before = session.clone();
        change(&mut session)?;
        if session == before {
            return Ok((session, false));
        }
        self.save_unlocked(&session)?;
        Ok((session, true))
    }

    fn save_unlocked(&self, session: &Session) -> Result<(), String> {
        fs::create_dir_all(&self.directory)
            .map_err(|error| format!("The agent session was not saved: {error}"))?;
        let bytes = serde_json::to_vec_pretty(session).map_err(|error| error.to_string())?;
        atomic_write(&self.file(&session.task_id)?, &bytes)
            .map_err(|error| format!("The agent session was not saved: {error}"))
    }

    fn worktree_path(&self, task_id: &str) -> Result<PathBuf, String> {
        uuid::Uuid::parse_str(task_id).map_err(|_| "Invalid task ID")?;
        Ok(self.directory.join("worktrees").join(task_id))
    }

    /// Creates the isolated checkout used by a local task. Call this only after the user has
    /// confirmed the final Start dialog; validation before `git worktree add` has no side effects.
    pub fn prepare_local_workspace(
        &self,
        task_id: &str,
        repository: &str,
        base_ref: &str,
        branch: &str,
        existing_branch: bool,
    ) -> Result<LocalWorkspace, String> {
        let target = self.worktree_path(task_id)?;
        if target.exists() {
            return Err("That task already has a managed worktree".into());
        }
        let repository = repository_root(repository)?;
        check_ref(base_ref, "base branch")?;
        check_ref(branch, "branch")?;
        check_distinct_branches(base_ref, branch, SAME_LOCAL_BRANCH)?;
        git(&repository, ["check-ref-format", "--branch", branch])?;
        // Each successful turn is committed in the worktree, under the user's own identity.
        let configured = |key: &str| {
            git(&repository, ["config", key])
                .ok()
                .and_then(|output| text(&output).ok())
                .is_some_and(|value| !value.is_empty())
        };
        if !configured("user.name") || !configured("user.email") {
            return Err(
                "Local work requires Git user.name and user.email; Mozaik does not change them"
                    .into(),
            );
        }
        let commit = format!("{base_ref}^{{commit}}");
        git(
            &repository,
            ["rev-parse", "--verify", "--end-of-options", &commit],
        )?;
        let branch_ref = format!("refs/heads/{branch}");
        let branch_exists = Command::new("git")
            .no_window()
            .current_dir(&repository)
            .args(["show-ref", "--verify", "--quiet", &branch_ref])
            .status()
            .map_err(|error| format!("Git could not be started: {error}"))?
            .success();
        if existing_branch != branch_exists {
            return Err(if existing_branch {
                "That branch no longer exists"
            } else {
                "That branch already exists; pick it from the list to work on it"
            }
            .into());
        }
        if existing_branch
            && let Some((_, folder)) = checked_out(&repository)?
                .into_iter()
                .find(|(name, _)| name == branch)
        {
            return Err(format!(
                "{branch} is checked out in {folder}; give the task a new branch"
            ));
        }
        let parent = target.parent().ok_or("Invalid managed worktree path")?;
        fs::create_dir_all(parent).map_err(|error| {
            format!("The managed worktree folder could not be created: {error}")
        })?;
        let target_text = target.to_string_lossy().into_owned();
        let result = if existing_branch {
            git(&repository, ["worktree", "add", &target_text, branch])
        } else {
            git(
                &repository,
                ["worktree", "add", "-b", branch, &target_text, base_ref],
            )
        };
        if let Err(error) = result {
            // `target` is derived from a UUID below our own app-data directory; no user path is
            // ever removed here. Git can leave it after a partially failed add.
            if target.exists() {
                let _ = fs::remove_dir_all(&target);
            }
            let _ = git(&repository, ["worktree", "prune"]);
            return Err(error);
        }
        let base_sha = git(&target, ["rev-parse", "HEAD"])
            .ok()
            .and_then(|output| text(&output).ok());
        Ok(LocalWorkspace {
            repository: repository.to_string_lossy().into_owned(),
            worktree: target_text,
            base_ref: base_ref.into(),
            branch: branch.into(),
            base_sha,
        })
    }

    /// Removes a clean managed worktree. `false` means user data is present and was preserved.
    /// The worktree of a local task, refused unless it is one of Mozaik's own.
    fn managed_worktree(&self, workspace: &LocalWorkspace) -> Result<PathBuf, String> {
        let worktree = PathBuf::from(&workspace.worktree);
        let root = self.directory.join("worktrees");
        let expected = root.join(
            worktree
                .file_name()
                .ok_or("Invalid managed worktree path")?,
        );
        if worktree != expected || !worktree.starts_with(&root) {
            return Err("Refusing to use a worktree outside Mozaik's task directory".into());
        }
        Ok(worktree)
    }

    /// Commits a successful turn's changes once to the task branch in its worktree with
    /// `message` (`commit_message`; never an empty commit, never a push) and returns the new
    /// commit's short id.
    pub fn commit_local_turn(
        &self,
        workspace: &LocalWorkspace,
        message: &str,
    ) -> Result<Option<String>, String> {
        let worktree = self.managed_worktree(workspace)?;
        let status = git(
            &worktree,
            ["status", "--porcelain=v1", "--untracked-files=all"],
        )?;
        if status.stdout.is_empty() {
            return Ok(None);
        }
        git(&worktree, ["add", "--all"])?;
        git(&worktree, ["commit", "-m", message])?;
        Ok(Some(text(&git(
            &worktree,
            ["rev-parse", "--short", "HEAD"],
        )?)?))
    }

    pub fn cleanup_local_workspace(&self, workspace: &LocalWorkspace) -> Result<bool, String> {
        let repository = PathBuf::from(&workspace.repository);
        let worktree = self.managed_worktree(workspace)?;
        // Already gone (removed by hand, or by an earlier Done): Git forgets it.
        if !worktree.exists() {
            let _ = git(&repository, ["worktree", "prune"]);
            return Ok(true);
        }
        let Ok(status) = git(
            &worktree,
            ["status", "--porcelain=v1", "--untracked-files=all"],
        ) else {
            // The repository or the worktree's .git link may have been moved or removed by
            // hand. We cannot prove the folder clean, so preserve it instead of blocking Done
            // or risking user data.
            return Ok(false);
        };
        if !status.stdout.is_empty() {
            return Ok(false);
        }
        let path = worktree.to_string_lossy().into_owned();
        // A repository that disappeared between status and remove is treated like a dirty
        // folder: keep the worktree and let Done finish with its cleanup warning.
        Ok(git(&repository, ["worktree", "remove", &path]).is_ok())
    }

    /// Cancel: the worktree goes and nothing in it is lost, so the task can start again.
    /// Unfinished changes are committed to the task branch with `message`; a folder that still
    /// cannot be removed (a refused commit, a broken Git link) is set aside. Returns what was
    /// kept and where, if anything was.
    pub fn release_local_workspace(
        &self,
        workspace: &LocalWorkspace,
        message: &str,
    ) -> Result<Option<String>, String> {
        let worktree = self.managed_worktree(workspace)?;
        // Without its own .git Git would look for a repository in the parent folders.
        let committed = if worktree.join(".git").exists() {
            self.commit_local_turn(workspace, message).ok().flatten()
        } else {
            None
        };
        if self.cleanup_local_workspace(workspace)? {
            return Ok(committed.map(|sha| {
                format!(
                    "The unfinished changes were committed to {} ({sha}).",
                    workspace.branch
                )
            }));
        }
        let kept = set_aside(&worktree)?;
        // Git forgets the moved folder, which frees the task branch.
        let _ = git(
            Path::new(&workspace.repository),
            ["worktree", "prune", "--expire=now"],
        );
        Ok(Some(kept_note(&kept)))
    }
}

#[tauri::command]
pub async fn task_agent_session(
    app: tauri::AppHandle,
    task_id: String,
) -> Result<Option<Session>, String> {
    use tauri::Manager;
    let session = app.state::<Sessions>().load(&task_id)?;
    Ok(session.map(|session| crate::tasks::agent_terminals::view(&app, session)))
}

/// Every window asks again when it gains focus: the files are read off the main thread.
#[tauri::command]
pub async fn task_agent_sessions(app: tauri::AppHandle) -> Result<Vec<Session>, String> {
    use tauri::Manager;
    crate::directory::blocking(move || {
        Ok(app
            .state::<Sessions>()
            .list()?
            .into_iter()
            .map(|session| crate::tasks::agent_terminals::view(&app, session))
            .collect())
    })
    .await
}

/// What both instructions below share: the agent decides itself, and it writes the turn's
/// commit message, which Mozaik commits with (`commit_message`).
macro_rules! work_rules {
    () => {
        "where something is unclear, make the most reasonable choice and continue. Finish the \
         task in this turn, then list the assumptions you made, briefly, so the user can \
         correct them when reviewing. Do not run git add, git commit, git push or change branches: when the turn \
         ends, Mozaik commits your changes to the task branch with the message you write. End your \
         final answer with that commit message in a fenced code block whose info string is \
         `commit`. Write it in English, following Conventional Commits 1.0.0: a first line \
         `<type>(<optional scope>): <summary>` with type feat, fix, docs, style, refactor, perf, \
         test, build, ci, chore or revert, the summary in the imperative mood, lowercase, without \
         a final period, the whole line at most 72 characters; then, if useful, a blank line and a \
         short body saying what changed and why. Mozaik adds the issue key footer itself."
    };
}
/// For the background turn that writes the JIRA report.
pub const AUTONOMY: &str = concat!(
    "You run inside Mozaik's task board, in the background, without a terminal. Do not ask the \
     user questions and do not wait for an answer or a confirmation: ",
    work_rules!()
);
/// For the agent in its terminal: the user may watch and write, but is often not there.
pub const TERMINAL_AUTONOMY: &str = concat!(
    "You run in a terminal inside Mozaik's task board. The user may be watching and can write to \
     you at any time, but is often away: do not stop to ask questions or wait for a confirmation; ",
    work_rules!()
);

/// Sent to the agent when its turn left changes and no commit message.
pub const COMMIT_REQUEST: &str = "Your answer has no commit message for the changes you made. Do \
     not change any files and do not run git commit. Answer only with the commit message for them, \
     in English and following Conventional Commits 1.0.0, in a fenced code block whose info string \
     is `commit`.";

#[cfg(test)]
mod tests;
