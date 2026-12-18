//! Durable task-bound coding-agent sessions. Provider adapters and repository preparation use
//! this one lifecycle; workflow status remains in `tasks.json` and is deliberately separate.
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

/// Renames a task folder that cannot be removed safely, so its files stay on the disk and the
/// task's own folder name is free again.
pub fn set_aside(folder: &Path) -> Result<PathBuf, String> {
    let name = folder
        .file_name()
        .ok_or("Invalid task folder")?
        .to_string_lossy();
    let kept = (1..)
        .map(|n| folder.with_file_name(format!("{name}-kept-{n}")))
        .find(|path| !path.exists())
        .ok_or("Invalid task folder")?;
    fs::rename(folder, &kept)
        .map_err(|error| format!("The task's folder could not be set aside: {error}"))?;
    Ok(kept)
}

pub fn kept_note(folder: &Path) -> String {
    format!(
        "The task's folder has work that is not committed or pushed, or could not be checked; it was kept in {}.",
        folder.display()
    )
}

/// The subject of the commit that keeps a cancelled task's unfinished changes.
pub fn unfinished_title(title: &str) -> String {
    let title: String = title.trim().chars().take(64).collect();
    format!("chore: keep unfinished work on {title}")
}

/// Whether a task's folder has changes a turn's end would commit.
pub fn has_changes(folder: &str) -> bool {
    git(
        Path::new(folder),
        ["status", "--porcelain=v1", "--untracked-files=all"],
    )
    .is_ok_and(|status| !status.stdout.is_empty())
}

/// The root folder of a Git repository the user chose; any other folder is refused.
fn repository_root(repository: &str) -> Result<PathBuf, String> {
    let repository = PathBuf::from(repository)
        .canonicalize()
        .map_err(|error| format!("The repository could not be opened: {error}"))?;
    if !repository.is_dir() {
        return Err("The repository path is not a folder".into());
    }
    let top = git(&repository, ["rev-parse", "--show-toplevel"])?;
    let top = PathBuf::from(text(&top)?)
        .canonicalize()
        .map_err(|error| format!("The Git repository could not be resolved: {error}"))?;
    if top != repository {
        return Err("Choose the root folder of the Git repository".into());
    }
    Ok(repository)
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalBranches {
    pub(crate) current: Option<String>,
    pub(crate) local: Vec<String>,
    remote: Vec<String>,
    /// Local branches checked out in one of the repository's worktrees (its own folder
    /// included): Git refuses a second checkout of them.
    checked_out: Vec<String>,
}

/// The branches in `git worktree list --porcelain`, each with its worktree's folder.
fn worktree_branches(porcelain: &str) -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut folder = None;
    for line in porcelain.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            folder = Some(path.to_owned());
        } else if let Some(name) = line.strip_prefix("branch refs/heads/")
            && let Some(folder) = &folder
        {
            found.push((name.to_owned(), folder.clone()));
        }
    }
    found
}

fn checked_out(repository: &Path) -> Result<Vec<(String, String)>, String> {
    Ok(worktree_branches(&text(&git(
        repository,
        ["worktree", "list", "--porcelain"],
    )?)?))
}

pub(crate) const SAME_LOCAL_BRANCH: &str =
    "The branch must differ from the base branch; give the task a new branch";
pub(crate) const SAME_REMOTE_BRANCH: &str =
    "The source branch must differ from the target branch; give the task a new branch";

/// A task works on its own branch: never the one it starts from, nor (in GitLab) the one its
/// merge request targets.
pub(crate) fn check_distinct_branches(
    start: &str,
    branch: &str,
    message: &str,
) -> Result<(), String> {
    if start.trim() == branch.trim() {
        return Err(message.into());
    }
    Ok(())
}

/// Splits `git for-each-ref --format=%(refname)` into local and remote-tracking branch names;
/// a remote's `HEAD` alias is left out.
fn branch_names(refs: &str) -> (Vec<String>, Vec<String>) {
    let (mut local, mut remote) = (Vec::new(), Vec::new());
    for line in refs.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix("refs/heads/") {
            local.push(name.to_owned());
        } else if let Some(name) = line.strip_prefix("refs/remotes/")
            && !name.ends_with("/HEAD")
            && name.contains('/')
        {
            remote.push(name.to_owned());
        }
    }
    (local, remote)
}

/// Mozaik's own task folders (the local tasks' worktrees, the remote tasks' clones), as they
/// exist: never a repository to start a task from, nor one to offer.
pub fn task_folders(app: &tauri::AppHandle) -> Vec<PathBuf> {
    use tauri::Manager;
    [
        app.state::<Sessions>().worktrees(),
        app.state::<crate::tasks::gitlab::GitLab>().clones(),
    ]
    .into_iter()
    .filter_map(|folder| folder.canonicalize().ok())
    .collect()
}

/// Refuses a folder inside one of Mozaik's task folders.
pub fn refuse_task_folder(folders: &[PathBuf], repository: &Path) -> Result<(), String> {
    if inside_any(folders, repository) {
        return Err(
            "That folder is a task's own checkout; choose the repository it came from".into(),
        );
    }
    Ok(())
}

/// Whether `path` is inside one of `folders` (from `task_folders`); the IDE's recent folders
/// leave those out too.
pub fn inside_any(folders: &[PathBuf], path: &Path) -> bool {
    path.canonicalize()
        .is_ok_and(|path| folders.iter().any(|folder| path.starts_with(folder)))
}

/// The repositories to offer for a local task, newest first: the tasks' own (used last
/// first), then the IDE's recent folders; only existing folders, each once, and never a task
/// folder (an IDE opened on a worktree remembers it too).
fn recent_repositories(
    folders: &[PathBuf],
    mut sessions: Vec<Session>,
    ide: Vec<String>,
) -> Vec<String> {
    sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let used = sessions
        .into_iter()
        .filter_map(|session| match session.workspace {
            Workspace::Local(workspace) => Some(workspace.repository),
            Workspace::Remote(_) => None,
        });
    let mut seen: Vec<PathBuf> = Vec::new();
    for path in used.chain(ide) {
        let Ok(path) = Path::new(&path).canonicalize() else {
            continue;
        };
        if path.is_dir() && !inside_any(folders, &path) && !seen.contains(&path) {
            seen.push(path);
        }
    }
    seen.into_iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

#[tauri::command]
pub async fn task_recent_repositories(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri::Manager;
    crate::directory::blocking(move || {
        Ok(recent_repositories(
            &task_folders(&app),
            app.state::<Sessions>().list().unwrap_or_default(),
            crate::ide::project::recent_folders(&app),
        ))
    })
    .await
}

/// The branches a local task can start from, read from the repository the user chose.
#[tauri::command]
pub async fn task_local_branches(
    app: tauri::AppHandle,
    repository: String,
) -> Result<LocalBranches, String> {
    crate::directory::blocking(move || {
        refuse_task_folder(&task_folders(&app), Path::new(&repository))?;
        let root = repository_root(&repository)?;
        let refs = git(
            &root,
            [
                "for-each-ref",
                "--format=%(refname)",
                "refs/heads",
                "refs/remotes",
            ],
        )?;
        let (local, remote) = branch_names(&text(&refs)?);
        let current = git(&root, ["symbolic-ref", "--quiet", "--short", "HEAD"])
            .ok()
            .and_then(|output| text(&output).ok())
            .filter(|name| !name.is_empty());
        let checked_out = checked_out(&root)?
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        Ok(LocalBranches {
            current,
            local,
            remote,
            checked_out,
        })
    })
    .await
}

pub(crate) fn check_ref(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || value.starts_with('-')
        || value.chars().any(char::is_control)
        || value.chars().count() > 255
    {
        return Err(format!("Invalid {label}"));
    }
    Ok(())
}

fn git<const N: usize>(directory: &Path, args: [&str; N]) -> Result<Output, String> {
    let output = Command::new("git")
        .no_window()
        .current_dir(directory)
        .args(args)
        .output()
        .map_err(|error| format!("Git could not be started: {error}"))?;
    if output.status.success() {
        Ok(output)
    } else {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        Err(if detail.is_empty() {
            format!("Git exited with {}", output.status)
        } else {
            detail
        })
    }
}

fn text(output: &Output) -> Result<String, String> {
    String::from_utf8(output.stdout.clone())
        .map(|value| value.trim().to_owned())
        .map_err(|_| "Git returned text that is not UTF-8".into())
}

/// Commits a pull brought into the task's branch: made outside its session (another
/// session, the user's own push).
#[derive(Debug, PartialEq, Eq)]
pub struct Pulled {
    /// `git log --oneline` of the new commits, newest first.
    pub log: String,
    /// `git diff --stat` of what they changed.
    pub stat: String,
}

impl Pulled {
    /// What the agent is told before the user's next instruction.
    pub fn prompt(&self, source: &str, text: &str) -> String {
        format!(
            "Before this message Mozaik pulled commits made outside this session into the task branch from {source}. Take them into account; they are already in your working tree.\n\nCommits:\n{}\n\nChanged files:\n{}\n\n---\n\n{text}",
            self.log, self.stat
        )
    }
}

/// Where a local task's branch is pulled from: its upstream (`branch.<name>.remote` and
/// `.merge`), when the user gave it one; a local task branch usually has none.
pub fn upstream(folder: &Path, branch: &str) -> Option<(String, String)> {
    let config = |key: String| {
        git(folder, ["config", "--get", &key])
            .ok()
            .and_then(|output| text(&output).ok())
            .filter(|value| !value.is_empty())
    };
    let remote = config(format!("branch.{branch}.remote"))?;
    let merge = config(format!("branch.{branch}.merge"))?;
    let merge = merge
        .strip_prefix("refs/heads/")
        .unwrap_or(&merge)
        .to_owned();
    (remote != ".").then_some((remote, merge))
}

/// `git pull --ff-only` of `remote`'s `branch` into the task's folder, done as its fetch and
/// fast-forward so that the commits it brought can be listed. `Ok(None)`: nothing new, or
/// the remote no longer has the branch (deleted with its merge). A branch that cannot be
/// fast-forwarded (both sides have commits) is refused and nothing changes. `protocols`
/// limits the transports for Mozaik's GitLab clones.
pub fn pull_ff_only(
    folder: &Path,
    remote: &str,
    branch: &str,
    protocols: Option<&str>,
) -> Result<Option<Pulled>, String> {
    check_ref(remote, "remote")?;
    check_ref(branch, "branch")?;
    let mut fetch = Command::new("git");
    fetch
        .no_window()
        .current_dir(folder)
        .args(["fetch", "--no-tags", remote, branch]);
    if let Some(protocols) = protocols {
        fetch.env("GIT_ALLOW_PROTOCOL", protocols);
    }
    let fetched = fetch
        .output()
        .map_err(|error| format!("Git could not be started: {error}"))?;
    if !fetched.status.success() {
        let detail = String::from_utf8_lossy(&fetched.stderr).trim().to_owned();
        if detail.contains("couldn't find remote ref") {
            return Ok(None);
        }
        return Err(format!("The task branch could not be pulled: {detail}"));
    }
    let before = text(&git(folder, ["rev-parse", "HEAD"])?)?;
    let incoming = text(&git(folder, ["rev-parse", "FETCH_HEAD"])?)?;
    let contained = Command::new("git")
        .no_window()
        .current_dir(folder)
        .args(["merge-base", "--is-ancestor", &incoming, &before])
        .status()
        .map_err(|error| format!("Git could not be started: {error}"))?
        .success();
    if contained {
        return Ok(None);
    }
    git(folder, ["merge", "--ff-only", "FETCH_HEAD"]).map_err(|error| {
        format!(
            "The task branch on {remote} has commits that cannot be fast-forwarded into the task's folder: {error}"
        )
    })?;
    let range = format!("{before}..HEAD");
    Ok(Some(Pulled {
        log: text(&git(folder, ["log", "--oneline", "--no-decorate", &range])?)?,
        stat: text(&git(folder, ["diff", "--stat", &before, "HEAD"])?)?,
    }))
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

/// The commit message in the agent's answer, and where it is: the last fenced block tagged
/// `commit` (`AUTONOMY` asks for it), or the last one of another tag, that starts with a
/// Conventional Commits subject.
fn commit_block(answer: &str) -> Option<(usize, usize, String)> {
    let mut blocks = Vec::new();
    let mut open: Option<(usize, usize, bool)> = None;
    let mut at = 0;
    for line in answer.split_inclusive('\n') {
        let start = at;
        at += line.len();
        let Some(tag) = line.trim().strip_prefix("```") else {
            continue;
        };
        match open.take() {
            Some((from, body, tagged)) if tag.is_empty() => {
                let text = answer[body..start].replace("\r\n", "\n").trim().to_owned();
                let end = start + line.trim_end().len();
                if conventional(text.lines().next().unwrap_or_default()) {
                    blocks.push((from, end, text, tagged));
                }
            }
            // A fence with a tag inside a block is the block's text.
            Some(block) => open = Some(block),
            None => open = Some((start, at, tag.trim().eq_ignore_ascii_case("commit"))),
        }
    }
    let found = blocks
        .iter()
        .rposition(|block| block.3)
        .or_else(|| blocks.len().checked_sub(1))?;
    let (start, end, text, _) = blocks.swap_remove(found);
    Some((start, end, text))
}

/// The commit message an answer states, as the block it is asked for.
pub fn stated_commit(answer: &str) -> Option<String> {
    commit_block(answer).map(|(_, _, text)| format!("```commit\n{text}\n```"))
}

/// The agent's answer to `COMMIT_REQUEST`, where a bare message counts too.
pub fn requested_commit(answer: &str) -> Option<String> {
    stated_commit(answer).or_else(|| {
        let text = answer.trim();
        conventional(text.lines().next()?.trim_end()).then(|| format!("```commit\n{text}\n```"))
    })
}

/// The agent's answer without its commit block (for the merge request's description).
pub fn without_commit_block(answer: &str) -> String {
    match commit_block(answer) {
        Some((start, end, _)) => format!("{}{}", &answer[..start], &answer[end..])
            .trim()
            .to_owned(),
        None => answer.trim().to_owned(),
    }
}

/// A Conventional Commits subject line: a known type, an optional scope, `!`, a summary.
fn conventional(subject: &str) -> bool {
    let Some((head, summary)) = subject.split_once(": ") else {
        return false;
    };
    let head = head.strip_suffix('!').unwrap_or(head);
    let (kind, scope_ok) = match head.split_once('(') {
        Some((kind, scope)) => (
            kind,
            scope
                .strip_suffix(')')
                .is_some_and(|scope| !scope.is_empty() && !scope.contains(['(', ')'])),
        ),
        None => (head, true),
    };
    const TYPES: [&str; 11] = [
        "feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore",
        "revert",
    ];
    TYPES.contains(&kind)
        && scope_ok
        && !summary.trim().is_empty()
        && summary == summary.trim()
        && subject.chars().count() <= 200
}

/// The message used when the agent gave none even when asked: the task's title says more than
/// a fixed text.
fn fallback_commit(title: &str) -> String {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if conventional(&title) {
        return title;
    }
    if title.is_empty() {
        return "chore: apply agent changes".into();
    }
    let short: String = title.chars().take(64).collect();
    let cut = if short.len() < title.len() { "…" } else { "" };
    format!("chore: {}{cut}", short.trim_end())
}

/// The message a turn's changes are committed with: the agent's own, otherwise one from the
/// task's title (the flag says which). A JIRA task's key is added as a `JIRA: <key>` footer
/// unless the message has that line already, so the commit is linked to the issue.
pub fn commit_message(answer: &str, title: &str, jira_key: Option<&str>) -> (String, bool) {
    let agent = commit_block(answer).map(|(_, _, body)| body);
    let from_agent = agent.is_some();
    let mut message = agent.unwrap_or_else(|| fallback_commit(title));
    if let Some(key) = jira_key {
        let footer = format!("JIRA: {key}");
        if !message.lines().any(|line| line.trim() == footer) {
            message = format!("{message}\n\n{footer}");
        }
    }
    (message, from_agent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agent_writes_the_commit_message_and_jira_tasks_get_their_key() {
        let answer = "Done.\n\nAssumptions: none.\n\n```commit\nfix(auth): handle an empty token\n\nThe login form sent an empty token.\n```\n";
        let (message, ours) = commit_message(answer, "Title", Some("ABC-1234"));
        assert!(ours);
        assert_eq!(
            message,
            "fix(auth): handle an empty token\n\nThe login form sent an empty token.\n\nJIRA: ABC-1234"
        );
        assert_eq!(without_commit_block(answer), "Done.\n\nAssumptions: none.");
        // A footer the agent wrote already is not repeated; a local task gets none.
        let (message, _) = commit_message(
            "```commit\nfeat!: drop v1\n\nJIRA: ABC-1\n```",
            "Title",
            Some("ABC-1"),
        );
        assert_eq!(message, "feat!: drop v1\n\nJIRA: ABC-1");
        let (message, _) = commit_message("```commit\r\ndocs: add usage\r\n```", "Title", None);
        assert_eq!(message, "docs: add usage");
        // Another block that holds one counts when none is tagged; code blocks do not.
        let (message, ours) = commit_message(
            "```\nfix: keep the token\n```\nand\n```rust\nlet a = 1;\n```",
            "Title",
            None,
        );
        assert!(ours);
        assert_eq!(message, "fix: keep the token");
        // No block, or a first line that is not Conventional Commits: the task's title.
        for answer in [
            "Done.",
            "```commit\nFixed the login\n```",
            "```commit\nwip: try\n```",
            "```commit\nfix(): x\n```",
            "```commit\nfix:  x\n```",
        ] {
            let (message, ours) = commit_message(answer, "Giriş  hatası", Some("ABC-7"));
            assert!(!ours, "{answer}");
            assert_eq!(message, "chore: Giriş hatası\n\nJIRA: ABC-7");
        }
        assert_eq!(fallback_commit("feat: add login"), "feat: add login");
        assert!(fallback_commit(&"uzun ".repeat(40)).chars().count() <= 72);
    }

    #[test]
    fn an_asked_for_commit_message_may_come_without_its_block() {
        assert_eq!(stated_commit("fix: a typo"), None);
        assert_eq!(
            requested_commit("fix: a typo\n\nIt was wrong.").as_deref(),
            Some("```commit\nfix: a typo\n\nIt was wrong.\n```")
        );
        assert_eq!(requested_commit("Nothing to commit."), None);
    }

    #[test]
    fn a_turn_whose_publish_failed_can_say_so() {
        use AgentState::*;
        assert!(Running.may_transition_to(PublishFailed));
        assert!(PublishFailed.may_transition_to(Review));
    }

    fn local() -> Workspace {
        Workspace::Local(LocalWorkspace {
            repository: "C:/repo".into(),
            worktree: "C:/data/task".into(),
            base_ref: "main".into(),
            branch: "task/one".into(),
            base_sha: None,
        })
    }

    #[test]
    fn branch_lists_split_local_and_remote_without_head_aliases() {
        let (local, remote) = branch_names(
            "refs/heads/main
refs/heads/feature/x
refs/remotes/origin/HEAD
refs/remotes/origin/main
refs/remotes/origin
",
        );
        assert_eq!(local, ["main", "feature/x"]);
        assert_eq!(remote, ["origin/main"]);
    }

    #[test]
    fn worktree_branches_name_each_checked_out_branch_with_its_folder() {
        let found = worktree_branches(
            "worktree C:/repo
HEAD 1111111111111111111111111111111111111111
branch refs/heads/develop

worktree C:/tasks/a
HEAD 2222222222222222222222222222222222222222
detached

worktree C:/tasks/b
HEAD 3333333333333333333333333333333333333333
branch refs/heads/mozaik/b
locked
",
        );
        assert_eq!(
            found,
            [
                ("develop".to_owned(), "C:/repo".to_owned()),
                ("mozaik/b".to_owned(), "C:/tasks/b".to_owned()),
            ]
        );
    }

    #[test]
    fn a_task_branch_must_differ_from_the_branch_it_starts_from() {
        assert!(check_distinct_branches("develop", " develop ", SAME_LOCAL_BRANCH).is_err());
        assert!(check_distinct_branches("develop", "mozaik/a", SAME_LOCAL_BRANCH).is_ok());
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
    fn a_done_session_closes_from_where_it_ended_and_never_runs_again() {
        use AgentState::*;
        for ended in [
            Review,
            PublishFailed,
            Failed,
            Cancelled,
            Interrupted,
            Running,
        ] {
            assert!(ended.may_transition_to(Closed), "{ended:?}");
        }
        assert!(!Idle.may_transition_to(Closed));
        // Done's report turn starts from a failed session too; a closed one stays closed.
        assert!(Failed.may_transition_to(Running));
        for next in [Running, Review, Starting, Cancelled] {
            assert!(!Closed.may_transition_to(next), "{next:?}");
        }
    }

    /// Runs Git in a test repository, as a user with an identity and no signing.
    fn run_git(directory: &Path, args: &[&str]) {
        let output = Command::new("git")
            .current_dir(directory)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn a_pull_fast_forwards_work_pushed_elsewhere_and_never_merges() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        run_git(root, &["init", "--bare", "-b", "main", "remote.git"]);
        run_git(root, &["clone", "remote.git", "seed"]);
        let seed = root.join("seed");
        fs::write(seed.join("a.txt"), "a\n").unwrap();
        run_git(&seed, &["add", "a.txt"]);
        run_git(&seed, &["commit", "-m", "start"]);
        run_git(&seed, &["push", "origin", "HEAD:refs/heads/task"]);
        run_git(root, &["clone", "--branch", "task", "remote.git", "task"]);
        run_git(root, &["clone", "--branch", "task", "remote.git", "other"]);
        let (task, other) = (root.join("task"), root.join("other"));
        assert_eq!(
            upstream(&task, "task"),
            Some(("origin".into(), "task".into()))
        );
        // Nothing new yet; a branch the remote does not have (deleted with its merge) is no
        // error either.
        assert_eq!(pull_ff_only(&task, "origin", "task", None).unwrap(), None);
        assert_eq!(pull_ff_only(&task, "origin", "gone", None).unwrap(), None);
        // A commit pushed from elsewhere comes in, and is listed for the agent.
        fs::write(other.join("b.txt"), "b\n").unwrap();
        run_git(&other, &["add", "b.txt"]);
        run_git(&other, &["commit", "-m", "fix: from elsewhere"]);
        run_git(&other, &["push", "origin", "task"]);
        let pulled = pull_ff_only(&task, "origin", "task", None)
            .unwrap()
            .unwrap();
        assert!(
            pulled.log.ends_with("fix: from elsewhere"),
            "{}",
            pulled.log
        );
        assert!(pulled.stat.contains("b.txt"), "{}", pulled.stat);
        assert!(task.join("b.txt").is_file());
        assert!(
            pulled
                .prompt("origin/task", "Go on")
                .ends_with("---\n\nGo on")
        );
        // Both sides went on: no merge commit, the folder stays as it was.
        fs::write(task.join("c.txt"), "c\n").unwrap();
        run_git(&task, &["add", "c.txt"]);
        run_git(&task, &["commit", "-m", "here"]);
        fs::write(other.join("d.txt"), "d\n").unwrap();
        run_git(&other, &["add", "d.txt"]);
        run_git(&other, &["commit", "-m", "there"]);
        run_git(&other, &["push", "origin", "task"]);
        let error = pull_ff_only(&task, "origin", "task", None).unwrap_err();
        assert!(error.contains("cannot be fast-forwarded"), "{error}");
        assert!(!task.join("d.txt").exists());
        assert!(pull_ff_only(&task, "-u", "task", None).is_err());
    }

    #[test]
    fn a_stopped_session_continues_its_conversation_only_by_running_again() {
        let task = uuid::Uuid::new_v4().to_string();
        let mut session = Session::new(task, Provider::Claude, local(), "Do it".into());
        session.transition(AgentState::Running).unwrap();
        session.transition(AgentState::Cancelled).unwrap();
        assert!(session.transition(AgentState::Review).is_err());
        session.transition(AgentState::Running).unwrap();
        assert_eq!(session.provider, Provider::Claude);
    }

    #[test]
    fn a_turn_that_ends_while_an_approval_waits_still_reaches_review() {
        let task = uuid::Uuid::new_v4().to_string();
        let mut session = Session::new(task, Provider::Claude, local(), "Do it".into());
        session.transition(AgentState::Running).unwrap();
        session.request_approval("Bash".into()).unwrap();
        assert!(session.transition(AgentState::Review).is_err());
        session.end_turn_approvals().unwrap();
        session.transition(AgentState::Review).unwrap();
        assert!(session.approvals.is_empty());
        assert!(
            session
                .messages
                .last()
                .is_some_and(|m| m.text.contains("before this was answered: Bash"))
        );
        // Nothing waited: nothing changes.
        let before = session.messages.len();
        session.end_turn_approvals().unwrap();
        assert_eq!(session.messages.len(), before);
        assert_eq!(session.state, AgentState::Review);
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
    fn sessions_saved_with_questions_still_load() {
        let task = uuid::Uuid::new_v4().to_string();
        let session = Session::new(task, Provider::Codex, local(), "Do it".into());
        let mut saved = serde_json::to_value(&session).unwrap();
        saved["state"] = serde_json::json!("needs_input");
        saved["questions"] = serde_json::json!([{"id":"q","prompt":"Which format?"}]);
        let loaded: Session = serde_json::from_value(saved).unwrap();
        assert_eq!(loaded.state, AgentState::NeedsInput);
    }

    #[test]
    fn sessions_saved_in_terminal_load_as_review_and_damaged_ones_do_not_hide_the_rest() {
        let directory = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(directory.path().to_path_buf());
        let (old, good, bad) = (
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
            uuid::Uuid::new_v4().to_string(),
        );
        let mut saved = serde_json::to_value(Session::new(
            old.clone(),
            Provider::Codex,
            local(),
            "x".into(),
        ))
        .unwrap();
        saved["state"] = serde_json::json!("in_terminal");
        fs::write(
            directory.path().join(format!("{old}.json")),
            serde_json::to_vec(&saved).unwrap(),
        )
        .unwrap();
        sessions
            .create(Session::new(
                good.clone(),
                Provider::Claude,
                local(),
                "y".into(),
            ))
            .unwrap();
        fs::write(directory.path().join(format!("{bad}.json")), b"{").unwrap();
        let listed = sessions.list().unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(
            listed.iter().find(|s| s.task_id == old).unwrap().state,
            AgentState::Review
        );
        // The damaged file stays as it was.
        assert_eq!(
            fs::read(directory.path().join(format!("{bad}.json"))).unwrap(),
            b"{"
        );
        sessions.remove(&good).unwrap();
        sessions.remove(&good).unwrap();
        assert_eq!(sessions.load(&good).unwrap(), None);
    }

    #[test]
    fn recent_repositories_leave_out_task_folders_and_repeats() {
        let root = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let path = root.path().join(name);
            fs::create_dir_all(&path).unwrap();
            path.to_string_lossy().into_owned()
        };
        let (api, web, worktree) = (make("api"), make("web"), make("data/worktrees/one"));
        let folders = vec![root.path().join("data/worktrees").canonicalize().unwrap()];
        let session = |repository: &str, updated: &str| {
            let mut session = Session::new(
                uuid::Uuid::new_v4().to_string(),
                Provider::Codex,
                Workspace::Local(LocalWorkspace {
                    repository: repository.into(),
                    worktree: worktree.clone(),
                    base_ref: "main".into(),
                    branch: "task/one".into(),
                    base_sha: None,
                }),
                "x".into(),
            );
            session.updated_at = updated.into();
            session
        };
        let canonical = |path: &str| {
            Path::new(path)
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        };
        let found = recent_repositories(
            &folders,
            vec![session(&api, "2026-01-01"), session(&web, "2026-02-01")],
            vec![
                worktree.clone(),
                api.clone(),
                root.path().join("gone").to_string_lossy().into_owned(),
            ],
        );
        // The task used last first, then the IDE's; no worktree, repeat or missing folder.
        assert_eq!(found, [canonical(&web), canonical(&api)]);
        assert!(refuse_task_folder(&folders, Path::new(&worktree)).is_err());
        assert!(refuse_task_folder(&folders, Path::new(&api)).is_ok());
    }

    #[test]
    fn a_long_run_keeps_the_newest_steps_and_windows_get_only_the_latest_output() {
        let mut session = Session::new(
            uuid::Uuid::new_v4().to_string(),
            Provider::Codex,
            local(),
            "Do it".into(),
        );
        session
            .add_message(MessageRole::Agent, "First answer".into())
            .unwrap();
        session
            .add_message(MessageRole::User, "Go on".into())
            .unwrap();
        for step in 0..STEP_LIMIT + 50 {
            session
                .add_message(MessageRole::Step, format!("Ran step {step}"))
                .unwrap();
        }
        // The conversation stays; only the oldest steps went.
        let steps: Vec<&str> = session
            .messages
            .iter()
            .filter(|m| m.role == MessageRole::Step)
            .map(|m| m.text.as_str())
            .collect();
        assert_eq!(steps.len(), STEP_LIMIT);
        assert_eq!(steps[0], "Ran step 50");
        assert_eq!(session.messages[0].text, "Do it");
        assert_eq!(session.messages[1].text, "First answer");
        session.transition(AgentState::Running).unwrap();
        session.request_approval("Run tests?".into()).unwrap();
        let first = session.approvals[0].id.clone();
        session
            .resolve_approval(&first, ApprovalDecision::Allowed)
            .unwrap();
        session.request_approval("Push?".into()).unwrap();

        // The view: the agent's last message, then the newest messages, and pending approvals.
        let view = session.clone().into_view();
        assert_eq!(view.messages.len(), VIEW_TAIL + 1);
        assert_eq!(view.messages[0].text, "First answer");
        assert_eq!(
            view.messages.last().unwrap().text,
            format!("Ran step {}", STEP_LIMIT + 49)
        );
        assert_eq!(view.approvals.len(), 1);
        assert_eq!(view.approvals[0].description, "Push?");

        // A short conversation is whole in the view.
        let mut short = Session::new(
            session.task_id.clone(),
            Provider::Claude,
            local(),
            "Hi".into(),
        );
        short
            .add_message(MessageRole::Agent, "Done".into())
            .unwrap();
        short
            .add_message(MessageRole::System, "Committed abc".into())
            .unwrap();
        assert_eq!(short.clone().into_view().messages, short.messages);
    }

    #[test]
    fn an_update_that_changes_nothing_is_not_written() {
        let directory = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(directory.path().to_path_buf());
        let task = uuid::Uuid::new_v4().to_string();
        let mut session = Session::new(task.clone(), Provider::Codex, local(), "Do it".into());
        session.transition(AgentState::Running).unwrap();
        sessions.create(session).unwrap();
        let file = directory.path().join(format!("{task}.json"));
        let (_, changed) = sessions
            .update(&task, |s| {
                s.activity = Some("Running cargo test".into());
                Ok(())
            })
            .unwrap();
        assert!(changed);
        let written = fs::read(&file).unwrap();
        // Codex reports the same activity again: nothing is saved (or sent to windows).
        fs::write(&file, &written).unwrap();
        let modified = fs::metadata(&file).unwrap().modified().unwrap();
        let (_, changed) = sessions
            .update(&task, |s| {
                s.activity = Some("Running cargo test".into());
                Ok(())
            })
            .unwrap();
        assert!(!changed);
        assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), modified);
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

    #[test]
    fn local_worktree_is_isolated_and_dirty_data_blocks_cleanup() {
        let repository_dir = tempfile::tempdir().unwrap();
        let repository = repository_dir.path().canonicalize().unwrap();
        git(&repository, ["init", "-b", "main"]).unwrap();
        git(&repository, ["config", "user.name", "Mozaik Test"]).unwrap();
        git(
            &repository,
            ["config", "user.email", "mozaik@example.invalid"],
        )
        .unwrap();
        fs::write(repository.join("kept.txt"), "committed\n").unwrap();
        git(&repository, ["add", "kept.txt"]).unwrap();
        git(&repository, ["commit", "-m", "initial"]).unwrap();
        fs::write(repository.join("kept.txt"), "dirty main checkout\n").unwrap();

        let data = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(data.path().join("agents"));
        let task = uuid::Uuid::new_v4().to_string();
        let workspace = sessions
            .prepare_local_workspace(
                &task,
                &repository.to_string_lossy(),
                "main",
                "task/test",
                false,
            )
            .unwrap();
        assert_eq!(
            fs::read_to_string(Path::new(&workspace.worktree).join("kept.txt"))
                .unwrap()
                .trim(),
            "committed"
        );
        assert_eq!(
            fs::read_to_string(repository.join("kept.txt")).unwrap(),
            "dirty main checkout\n"
        );
        fs::write(Path::new(&workspace.worktree).join("new.txt"), "work\n").unwrap();
        assert!(!sessions.cleanup_local_workspace(&workspace).unwrap());
        assert!(Path::new(&workspace.worktree).exists());
        fs::remove_file(Path::new(&workspace.worktree).join("new.txt")).unwrap();
        assert!(sessions.cleanup_local_workspace(&workspace).unwrap());
        assert!(!Path::new(&workspace.worktree).exists());
        assert!(
            git(
                &repository,
                ["show-ref", "--verify", "refs/heads/task/test"]
            )
            .is_ok()
        );
    }

    #[test]
    fn a_local_turn_is_committed_to_the_task_branch_the_main_checkout_sees() {
        let repository_dir = tempfile::tempdir().unwrap();
        let repository = repository_dir.path().canonicalize().unwrap();
        git(&repository, ["init", "-b", "main"]).unwrap();
        fs::write(repository.join("kept.txt"), "committed\n").unwrap();
        git(&repository, ["add", "kept.txt"]).unwrap();
        git(
            &repository,
            [
                "-c",
                "user.name=Mozaik Test",
                "-c",
                "user.email=mozaik@example.invalid",
                "commit",
                "-m",
                "initial",
            ],
        )
        .unwrap();

        let data = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(data.path().join("agents"));
        let task = uuid::Uuid::new_v4().to_string();
        let repository_text = repository.to_string_lossy().into_owned();
        // Without the user's own Git identity Start is refused and no worktree is made. A global
        // identity of the machine running the test would satisfy it, so only check when unset.
        if git(&repository, ["config", "user.email"]).is_err() {
            assert!(
                sessions
                    .prepare_local_workspace(&task, &repository_text, "main", "task/x", false)
                    .unwrap_err()
                    .contains("user.email")
            );
            assert!(!sessions.worktree_path(&task).unwrap().exists());
        }
        git(&repository, ["config", "user.name", "Mozaik Test"]).unwrap();
        git(
            &repository,
            ["config", "user.email", "mozaik@example.invalid"],
        )
        .unwrap();
        let workspace = sessions
            .prepare_local_workspace(&task, &repository_text, "main", "task/x", false)
            .unwrap();
        assert_eq!(sessions.commit_local_turn(&workspace, "Fix").unwrap(), None);

        fs::write(Path::new(&workspace.worktree).join("new.txt"), "work\n").unwrap();
        let sha = sessions
            .commit_local_turn(&workspace, "feat: add a file\n\nJIRA: ABC-1")
            .unwrap()
            .unwrap();
        let log =
            text(&git(&repository, ["log", "-1", "--format=%h %s", "task/x"]).unwrap()).unwrap();
        assert_eq!(log, format!("{sha} feat: add a file"));
        let body =
            text(&git(&repository, ["log", "-1", "--format=%b", "task/x"]).unwrap()).unwrap();
        assert_eq!(body, "JIRA: ABC-1");
        assert_eq!(
            fs::read_to_string(repository.join("kept.txt")).unwrap(),
            "committed\n"
        );
        assert!(!repository.join("new.txt").exists());
        assert_eq!(sessions.commit_local_turn(&workspace, "Fix").unwrap(), None);

        // Cancel keeps unfinished changes on the branch and removes the worktree.
        fs::write(Path::new(&workspace.worktree).join("half.txt"), "half\n").unwrap();
        let message = unfinished_title("Add a file");
        let note = sessions
            .release_local_workspace(&workspace, &message)
            .unwrap()
            .unwrap();
        assert!(note.contains("committed to task/x"), "{note}");
        assert!(!Path::new(&workspace.worktree).exists());
        let half = git(&repository, ["show", "task/x:half.txt"]).unwrap();
        assert_eq!(text(&half).unwrap(), "half");

        // The task starts again on that branch; nothing to keep then says nothing.
        let again = sessions
            .prepare_local_workspace(&task, &repository_text, "main", "task/x", true)
            .unwrap();
        assert_eq!(
            sessions.release_local_workspace(&again, &message).unwrap(),
            None
        );

        // A folder whose Git link is broken is set aside with its files, and the branch is free.
        let broken = sessions
            .prepare_local_workspace(&task, &repository_text, "main", "task/x", true)
            .unwrap();
        fs::write(Path::new(&broken.worktree).join("late.txt"), "late\n").unwrap();
        fs::write(
            Path::new(&broken.worktree).join(".git"),
            "gitdir: /nowhere\n",
        )
        .unwrap();
        let note = sessions
            .release_local_workspace(&broken, &message)
            .unwrap()
            .unwrap();
        let kept = PathBuf::from(format!("{}-kept-1", broken.worktree));
        assert!(note.contains(&kept.display().to_string()), "{note}");
        assert_eq!(fs::read_to_string(kept.join("late.txt")).unwrap(), "late\n");
        sessions
            .prepare_local_workspace(&task, &repository_text, "main", "task/x", true)
            .unwrap();
    }
}
