//! Personal tasks in one versioned JSON document in the app data directory. Rust owns every
//! read and write: each mutation runs under an in-process gate and a cross-process lock,
//! re-reads the file, validates, and is reported as done only after an atomic save.
pub mod agent_processes;
pub mod agent_terminals;
pub mod agents;
pub mod gitlab;
pub mod jira;
mod jira_markup;
pub mod mcp;
pub mod mcp_clients;
pub mod schedules;

use crate::directory::{blocking, display};
use crate::files::atomic_write;
use crate::panels::PanelOwner;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, State, WebviewWindow};

/// 2 replaced lists with labels (2026-11-30); 3 made one board with an In Review column and
/// JIRA issues the user adds one by one (2026-12-03). Older files are converted on load.
pub const SCHEMA_VERSION: u32 = 3;
const MAX_LABEL: usize = 80;
const MAX_LABELS: usize = 50;
const MAX_TITLE: usize = 500;
const MAX_DESCRIPTION: usize = 100_000;
/// Room for a JIRA description and the task's lines around it.
const MAX_PROMPT: usize = 2 * MAX_DESCRIPTION;
pub(crate) const AGENT_MOVES: &str = "A task with agent work moves with its agent; once the agent stopped, the user moves it on the board";

/// What a task's agent work allows a move by hand.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AgentWork {
    None,
    /// The turn ended and its changes are committed.
    Settled,
    /// Stopped, failed or unpublished: its changes may wait in the folder.
    Stopped,
    /// The agent works, or the session is closed.
    Fixed,
}

/// The board's columns, in order.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Todo,
    InProgress,
    InReview,
    Done,
}
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Low,
    Medium,
    High,
}
/// A JIRA issue the user added to the board, as Mozaik last read it. JIRA owns these fields
/// and Mozaik only shows them (decision 040).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraIssue {
    pub origin: String,
    pub key: String,
    pub url: String,
    /// JIRA's description converted to Markdown, read only.
    #[serde(default)]
    pub description_markdown: String,
    #[serde(default)]
    pub status_name: String,
    #[serde(default)]
    pub priority_name: String,
    #[serde(default)]
    pub updated: String,
    /// The last refresh did not find the issue (deleted, moved or no longer visible).
    #[serde(default)]
    pub missing: bool,
}
/// One issue read from JIRA.
pub(crate) struct ImportedIssue {
    pub jira: JiraIssue,
    pub summary: String,
    pub labels: Vec<String>,
    pub priority: Priority,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    /// Names in the order given, each once; a JIRA task's are JIRA's.
    #[serde(default)]
    pub labels: Vec<String>,
    pub title: String,
    /// A local task's description; empty for a JIRA task, whose description is JIRA's.
    pub description_markdown: String,
    pub status: Status,
    pub priority: Priority,
    /// Position among all tasks with the same status, so every selection shares one order.
    pub order_key: u64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jira: Option<JiraIssue>,
    /// The prompt Start work gives the agent, once the user changed it; without it the form
    /// offers one made from the task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_prompt: Option<String>,
    /// The Start work choices the user made in the task's details, its branch as named
    /// there: a move from To Do to In Progress starts the agent with them (decision 047).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_start: Option<AgentDefaults>,
}
/// The tasks a panel shows: all, those without a label, or those with one label.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(tag = "kind", content = "name", rename_all = "snake_case")]
pub enum Selection {
    #[default]
    All,
    Unlabeled,
    Label(String),
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    #[serde(default)]
    pub selection: Selection,
    /// The Start work settings last used for a task with a label, by label: the form offers
    /// them for a task with that label. Additive, so the schema keeps its version.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub agent_defaults: BTreeMap<String, AgentDefaults>,
}
/// Where and how a label's tasks start: the agent, then a local repository or a GitLab
/// project. `branch` holds `{task}` where the task's own part of the name goes.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentDefaults {
    pub mode: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_branch: Option<String>,
}
const MAX_AGENT_DEFAULTS: usize = 200;
const MAX_SETTING: usize = 4096;
impl AgentDefaults {
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.mode.as_str(), "local" | "remote")
            || !matches!(self.provider.as_str(), "codex" | "claude" | "opencode")
        {
            return Err("Unknown agent settings".into());
        }
        let texts = [
            &self.model,
            &self.effort,
            &self.profile,
            &self.repository,
            &self.base_ref,
            &self.branch,
            &self.target_branch,
        ];
        if texts
            .iter()
            .any(|text| text.as_ref().is_some_and(|t| t.len() > MAX_SETTING))
        {
            return Err("An agent setting is too long".into());
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub schema_version: u32,
    /// Increases with every saved change; lets views ignore older snapshots.
    #[serde(default)]
    pub revision: u64,
    /// Local tasks and, with `jira` set, the JIRA issues the user added.
    pub tasks: Vec<Task>,
    pub preferences: Preferences,
}
#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TaskPatch {
    title: Option<String>,
    description_markdown: Option<String>,
    status: Option<Status>,
    priority: Option<Priority>,
    labels: Option<Vec<String>>,
    /// `null` forgets the user's prompt; absent leaves it.
    #[serde(default, deserialize_with = "present")]
    agent_prompt: Option<Option<String>>,
    /// `null` forgets the task's Start work choices; absent leaves them.
    #[serde(default, deserialize_with = "present")]
    agent_start: Option<Option<AgentDefaults>>,
}
/// A field that was sent, even as `null`.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(deserializer).map(Some)
}

fn check_label(label: &str) -> Result<String, String> {
    let label = label.trim();
    if label.is_empty() {
        return Err("A label needs a name".into());
    }
    if label.chars().count() > MAX_LABEL {
        return Err(format!("Labels can have at most {MAX_LABEL} characters"));
    }
    if label.chars().any(char::is_control) {
        return Err("Labels cannot contain control characters".into());
    }
    Ok(label.into())
}
/// The user's labels: each valid, the first of equal names kept.
fn check_labels(labels: &[String]) -> Result<Vec<String>, String> {
    let mut checked: Vec<String> = Vec::new();
    for label in labels {
        let label = check_label(label)?;
        if !checked.contains(&label) {
            checked.push(label);
        }
    }
    if checked.len() > MAX_LABELS {
        return Err(format!("A task can have at most {MAX_LABELS} labels"));
    }
    Ok(checked)
}
/// Labels read from a file or JIRA: invalid ones are left out rather than refused.
fn fit_labels(labels: Vec<String>) -> Vec<String> {
    let mut fitted: Vec<String> = Vec::new();
    for label in labels {
        if let Ok(label) = check_label(&label)
            && !fitted.contains(&label)
            && fitted.len() < MAX_LABELS
        {
            fitted.push(label);
        }
    }
    fitted
}

/// A version 1 document as version 2: a task's list becomes its one label (the Inbox none),
/// and the selected list the selected label (the Inbox: no label).
fn migrate_v1(mut value: Value) -> Result<Value, String> {
    let lists: HashMap<String, (String, bool)> = value
        .get("lists")
        .and_then(Value::as_array)
        .ok_or("no lists")?
        .iter()
        .filter_map(|list| {
            Some((
                list.get("id")?.as_str()?.to_owned(),
                (
                    list.get("name")?.as_str()?.to_owned(),
                    list.get("id")?.as_str()? == "inbox",
                ),
            ))
        })
        .collect();
    let label = |id: Option<&str>| {
        id.and_then(|id| lists.get(id))
            .filter(|(_, inbox)| !inbox)
            .map(|(name, _)| name.clone())
    };
    let object = value.as_object_mut().ok_or("not an object")?;
    let selected = object
        .get("preferences")
        .and_then(|p| p.get("selectedListId"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let selection = match selected.as_deref() {
        Some("inbox") => json!({"kind": "unlabeled"}),
        id => match label(id) {
            Some(name) => json!({"kind": "label", "name": name}),
            None => json!({"kind": "all"}),
        },
    };
    for task in object
        .get_mut("tasks")
        .and_then(Value::as_array_mut)
        .ok_or("no tasks")?
    {
        let task = task.as_object_mut().ok_or("a task is not an object")?;
        let labels: Vec<Value> = label(task.get("listId").and_then(Value::as_str))
            .into_iter()
            .map(Value::String)
            .collect();
        task.remove("listId");
        task.insert("labels".into(), Value::Array(labels));
    }
    object.remove("lists");
    object.insert(
        "preferences".into(),
        Value::Object(Map::from_iter([("selection".into(), selection)])),
    );
    object.insert("schemaVersion".into(), json!(2));
    Ok(value)
}

fn is_jira(task: &Value) -> bool {
    task.get("jira").is_some_and(|jira| !jira.is_null())
}

/// A version 2 document as version 3. The JIRA board's mirrored issues go, except those with
/// agent work (`has_agent_work`): removing them would leave their worktree or clone behind, so
/// they become cards at the end of their column, with JIRA's description kept read only and
/// an empty description. The board, the mode and the JIRA board's selection go.
fn migrate_v2(mut value: Value, has_agent_work: impl Fn(&str) -> bool) -> Result<Value, String> {
    let object = value.as_object_mut().ok_or("not an object")?;
    object.remove("jiraBoard");
    let tasks = object
        .get_mut("tasks")
        .and_then(Value::as_array_mut)
        .ok_or("no tasks")?;
    tasks.retain(|task| {
        !is_jira(task)
            || task
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(&has_agent_work)
    });
    // Local order keys stay; the kept issues follow them in their column.
    let mut next: HashMap<String, u64> = HashMap::new();
    for task in tasks.iter().filter(|task| !is_jira(task)) {
        let status = task.get("status").and_then(Value::as_str).unwrap_or("");
        let key = task.get("orderKey").and_then(Value::as_u64).unwrap_or(0) + 1;
        let entry = next.entry(status.to_owned()).or_insert(0);
        *entry = (*entry).max(key);
    }
    for task in tasks.iter_mut().filter(|task| is_jira(task)) {
        let task = task.as_object_mut().ok_or("a task is not an object")?;
        let description = task
            .insert("descriptionMarkdown".into(), json!(""))
            .unwrap_or_else(|| json!(""));
        let status = task
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let entry = next.entry(status).or_insert(0);
        task.insert("orderKey".into(), json!(*entry));
        *entry += 1;
        let jira = task
            .get_mut("jira")
            .and_then(Value::as_object_mut)
            .ok_or("a JIRA issue is not an object")?;
        for field in [
            "statusId",
            "priorityId",
            "descriptionWiki",
            "onBoard",
            "timeTracking",
        ] {
            jira.remove(field);
        }
        jira.insert("descriptionMarkdown".into(), description);
    }
    let selection = object
        .get("preferences")
        .and_then(|p| p.get("selection"))
        .cloned()
        .unwrap_or_else(|| json!({"kind": "all"}));
    object.insert(
        "preferences".into(),
        Value::Object(Map::from_iter([("selection".into(), selection)])),
    );
    object.insert("schemaVersion".into(), json!(SCHEMA_VERSION));
    Ok(value)
}

impl Document {
    fn new() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            revision: 0,
            tasks: Vec::new(),
            preferences: Preferences::default(),
        }
    }
    /// Restores the invariants after loading. Data that cannot be interpreted is rejected;
    /// invalid labels are left out, and a selected label no task has becomes All.
    fn repair(mut self) -> Result<Self, String> {
        let mut task_ids = HashSet::new();
        if !self.tasks.iter().all(|t| task_ids.insert(t.id.clone())) {
            return Err("duplicate task".into());
        }
        for task in &mut self.tasks {
            task.labels = fit_labels(std::mem::take(&mut task.labels));
        }
        if let Selection::Label(name) = &self.preferences.selection
            && !self.has_label(name)
        {
            self.preferences.selection = Selection::All;
        }
        Ok(self)
    }
    fn has_label(&self, name: &str) -> bool {
        self.tasks
            .iter()
            .any(|t| t.labels.iter().any(|l| l == name))
    }
    fn task(&mut self, id: &str) -> Result<&mut Task, String> {
        self.tasks
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| "That task no longer exists".into())
    }
    fn next_key(&self, status: Status) -> u64 {
        self.tasks
            .iter()
            .filter(|t| t.status == status)
            .map(|t| t.order_key + 1)
            .max()
            .unwrap_or(0)
    }
    /// Task IDs with `status` in display order.
    fn ordered(&self, status: Status) -> Vec<String> {
        let mut tasks: Vec<_> = self.tasks.iter().filter(|t| t.status == status).collect();
        tasks.sort_by(|a, b| a.order_key.cmp(&b.order_key).then(a.id.cmp(&b.id)));
        tasks.into_iter().map(|t| t.id.clone()).collect()
    }
    fn renumber(&mut self, ids: &[String]) {
        for (index, id) in ids.iter().enumerate() {
            if let Some(task) = self.tasks.iter_mut().find(|t| &t.id == id) {
                task.order_key = index as u64;
            }
        }
    }

    pub fn create_task(
        &mut self,
        labels: &[String],
        status: Status,
        title: &str,
    ) -> Result<String, String> {
        let labels = check_labels(labels)?;
        let title = check_title(title)?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = now();
        self.tasks.push(Task {
            id: id.clone(),
            labels,
            title,
            description_markdown: String::new(),
            status,
            priority: Priority::Medium,
            order_key: self.next_key(status),
            created_at: now.clone(),
            updated_at: now,
            jira: None,
            agent_prompt: None,
            agent_start: None,
        });
        Ok(id)
    }

    fn jira_task(&mut self, origin: &str, key: &str) -> Option<&mut Task> {
        self.tasks.iter_mut().find(|task| {
            task.jira
                .as_ref()
                .is_some_and(|jira| jira.origin == origin && jira.key == key)
        })
    }
    /// Adds an issue the user picked at the end of `status`; an issue already on the board is
    /// refused (one card per issue).
    pub(crate) fn add_jira_issue(
        &mut self,
        issue: ImportedIssue,
        status: Status,
    ) -> Result<String, String> {
        if self
            .jira_task(&issue.jira.origin, &issue.jira.key)
            .is_some()
        {
            return Err(format!("{} is already on the board", issue.jira.key));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = now();
        let order_key = self.next_key(status);
        self.tasks.push(Task {
            id: id.clone(),
            labels: Vec::new(),
            title: String::new(),
            description_markdown: String::new(),
            status,
            priority: Priority::Medium,
            order_key,
            created_at: now.clone(),
            updated_at: now,
            jira: None,
            agent_prompt: None,
            agent_start: None,
        });
        put_issue(self.tasks.last_mut().expect("pushed"), issue);
        Ok(id)
    }
    /// The keys of the issues of `origin` on the board, for a refresh.
    pub(crate) fn jira_keys(&self, origin: &str) -> Vec<String> {
        self.tasks
            .iter()
            .filter_map(|task| task.jira.as_ref())
            .filter(|jira| jira.origin == origin)
            .map(|jira| jira.key.clone())
            .collect()
    }
    /// A refresh of the issues `asked` from `origin`: those JIRA returned take its fields, the
    /// others are marked missing. Columns, order and agent prompts stay Mozaik's.
    pub(crate) fn refresh_jira_issues(
        &mut self,
        origin: &str,
        asked: &[String],
        issues: Vec<ImportedIssue>,
    ) {
        let mut returned: HashMap<String, ImportedIssue> = issues
            .into_iter()
            .map(|issue| (issue.jira.key.clone(), issue))
            .collect();
        for key in asked {
            let Some(task) = self.jira_task(origin, key) else {
                continue;
            };
            match returned.remove(key) {
                Some(issue) => put_issue(task, issue),
                None => {
                    let jira = task.jira.as_mut().expect("a JIRA task");
                    if !jira.missing {
                        jira.missing = true;
                        task.updated_at = now();
                    }
                }
            }
        }
    }
    pub fn update_task(&mut self, id: &str, patch: TaskPatch) -> Result<(), String> {
        if self.task(id)?.jira.is_some()
            && (patch.title.is_some()
                || patch.description_markdown.is_some()
                || patch.priority.is_some()
                || patch.labels.is_some())
        {
            return Err("A JIRA task's title, description, priority and labels are JIRA's".into());
        }
        let title = patch.title.as_deref().map(check_title).transpose()?;
        let labels = patch.labels.as_deref().map(check_labels).transpose()?;
        if let Some(text) = &patch.description_markdown
            && text.chars().count() > MAX_DESCRIPTION
        {
            return Err(format!(
                "Descriptions can have at most {MAX_DESCRIPTION} characters"
            ));
        }
        if let Some(Some(text)) = &patch.agent_prompt
            && text.chars().count() > MAX_PROMPT
        {
            return Err(format!(
                "An agent prompt can have at most {MAX_PROMPT} characters"
            ));
        }
        if let Some(Some(start)) = &patch.agent_start {
            start.validate()?;
        }
        let key = patch.status.map(|s| self.next_key(s));
        let task = self.task(id)?;
        if let Some(title) = title {
            task.title = title;
        }
        if let Some(text) = patch.description_markdown {
            task.description_markdown = text;
        }
        if let Some(prompt) = patch.agent_prompt {
            task.agent_prompt = prompt;
        }
        if let Some(start) = patch.agent_start {
            task.agent_start = start;
        }
        if let Some(priority) = patch.priority {
            task.priority = priority;
        }
        if let Some(labels) = labels {
            task.labels = labels;
        }
        // A status chosen in the details goes to the end of that section.
        if let (Some(status), Some(key)) = (patch.status, key)
            && status != task.status
        {
            task.status = status;
            task.order_key = key;
        }
        task.updated_at = now();
        Ok(())
    }
    /// Places a task directly before `before`, or after `after`, or at the end of `status`.
    /// The anchors come from the view the user dragged in; only status and order change.
    pub fn move_task(
        &mut self,
        id: &str,
        status: Status,
        before: Option<&str>,
        after: Option<&str>,
    ) -> Result<(), String> {
        let previous = self.task(id)?.status;
        let mut order = self.ordered(status);
        order.retain(|t| t != id);
        let anchor = |anchor: &str| {
            order
                .iter()
                .position(|t| t == anchor)
                .ok_or_else(|| "Tasks changed meanwhile; try again".to_string())
        };
        let index = match (before, after) {
            (Some(before), _) if before != id => anchor(before)?,
            (_, Some(after)) if after != id => anchor(after)? + 1,
            _ => order.len(),
        };
        order.insert(index, id.into());
        let task = self.task(id)?;
        task.status = status;
        task.updated_at = now();
        self.renumber(&order);
        if previous != status {
            let rest = self.ordered(previous);
            self.renumber(&rest);
        }
        Ok(())
    }
    /// A JIRA task's card goes from the board; the issue stays in JIRA.
    pub fn delete_task(&mut self, id: &str) -> Result<(), String> {
        self.task(id)?;
        self.tasks.retain(|t| t.id != id);
        Ok(())
    }
    /// Clear Done: deletes the confirmed tasks that are still Done. One moved out of Done or
    /// deleted meanwhile is left alone; returns how many were deleted.
    pub fn clear_done(&mut self, ids: &[String]) -> usize {
        let before = self.tasks.len();
        self.tasks
            .retain(|t| t.status != Status::Done || !ids.contains(&t.id));
        before - self.tasks.len()
    }
    pub fn select(&mut self, selection: Selection) -> Result<(), String> {
        if let Selection::Label(name) = &selection
            && !self.has_label(name)
        {
            return Err("No task has that label any more".into());
        }
        self.preferences.selection = selection;
        Ok(())
    }
    /// Keeps a task's Start work settings for each of its (valid) labels; past the limit only
    /// labels that already have settings are updated.
    pub fn remember_agent(
        &mut self,
        labels: Vec<String>,
        defaults: AgentDefaults,
    ) -> Result<(), String> {
        defaults.validate()?;
        let map = &mut self.preferences.agent_defaults;
        for label in fit_labels(labels) {
            if map.len() < MAX_AGENT_DEFAULTS || map.contains_key(&label) {
                map.insert(label, defaults.clone());
            }
        }
        Ok(())
    }

    /// Agent work moves its card (decision 040): a start or follow-up to In Progress (from To
    /// Do or In Review), a turn's end to In Review (from To Do or In Progress). Done is the
    /// user's alone, and a task deleted meanwhile is left alone. True when the card moved.
    pub(crate) fn agent_moved(&mut self, id: &str, to: Status) -> bool {
        let Some(from) = self.tasks.iter().find(|t| t.id == id).map(|t| t.status) else {
            return false;
        };
        let moves = match to {
            Status::InProgress => matches!(from, Status::Todo | Status::InReview),
            Status::InReview => matches!(from, Status::Todo | Status::InProgress),
            Status::Todo | Status::Done => false,
        };
        if moves {
            let key = self.next_key(to);
            let task = self.task(id).expect("found above");
            task.status = to;
            task.order_key = key;
            task.updated_at = now();
            let rest = self.ordered(from);
            self.renumber(&rest);
        }
        moves
    }
    /// A working agent moves its own card (a start or an instruction to In Progress, a turn's
    /// end to In Review). Once it stopped the user moves it (decision 049): what only changes
    /// the column is allowed here, while In Review after a stopped turn, Done and To Do change
    /// the session too and have their own commands (`task_agent_to_review`,
    /// `task_agent_complete`, `task_agent_discard`). A task without agent work moves freely.
    pub(crate) fn check_manual_move(
        &mut self,
        id: &str,
        status: Status,
        work: AgentWork,
    ) -> Result<(), String> {
        let allowed = self.task(id)?.status == status
            || match work {
                AgentWork::None => true,
                AgentWork::Settled => matches!(status, Status::InProgress | Status::InReview),
                AgentWork::Stopped => status == Status::InProgress,
                AgentWork::Fixed => false,
            };
        allowed.then_some(()).ok_or_else(|| AGENT_MOVES.into())
    }
    /// Done after the agent's completion checks passed; the card goes to the top of Done.
    pub(crate) fn complete_agent_work(&mut self, id: &str) -> Result<(), String> {
        let previous = self.task(id)?.status;
        if previous != Status::Done {
            let task = self.task(id)?;
            task.status = Status::Done;
            task.updated_at = now();
            let mut order = self.ordered(Status::Done);
            order.retain(|t| t != id);
            order.insert(0, id.into());
            self.renumber(&order);
            let rest = self.ordered(previous);
            self.renumber(&rest);
        }
        Ok(())
    }
}
/// Writes what JIRA said about an issue into its task; the agent prompt, status and order stay.
fn put_issue(task: &mut Task, issue: ImportedIssue) {
    let mut jira = issue.jira;
    jira.description_markdown = fit_description(jira.description_markdown);
    jira.missing = false;
    let title = fit_title(&issue.summary);
    let labels = fit_labels(issue.labels);
    if task.jira.as_ref() != Some(&jira)
        || task.title != title
        || task.labels != labels
        || task.priority != issue.priority
    {
        task.updated_at = now();
    }
    task.title = title;
    task.labels = labels;
    task.priority = issue.priority;
    task.jira = Some(jira);
}
/// JIRA's summary as a title: never refused, cut at the task limit.
fn fit_title(summary: &str) -> String {
    let title: String = summary.trim().chars().take(MAX_TITLE).collect();
    if title.is_empty() {
        "(no summary)".into()
    } else {
        title
    }
}
fn check_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("A task needs a title".into());
    }
    if title.chars().count() > MAX_TITLE {
        return Err(format!("Titles can have at most {MAX_TITLE} characters"));
    }
    Ok(title.into())
}
/// An imported description longer than a task allows is cut, and says so.
fn fit_description(text: String) -> String {
    const NOTE: &str = "\n\n_The description was shortened; the full text is in JIRA._";
    if text.chars().count() <= MAX_DESCRIPTION {
        return text;
    }
    let keep = MAX_DESCRIPTION - NOTE.chars().count();
    let mut cut: String = text.chars().take(keep).collect();
    cut.push_str(NOTE);
    cut
}
/// UTC timestamp in RFC 3339 form, without a date-time dependency.
pub(crate) fn now() -> String {
    rfc3339(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    )
}
/// Seconds since the Unix epoch as a UTC timestamp in RFC 3339 form.
pub(crate) fn rfc3339(seconds: u64) -> String {
    let (days, rest) = ((seconds / 86_400) as i64, seconds % 86_400);
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

#[derive(Clone)]
pub struct Tasks {
    file: PathBuf,
    gate: Arc<Mutex<()>>,
}
impl Tasks {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            file: directory.join("tasks.json"),
            gate: Arc::new(Mutex::new(())),
        }
    }
    /// The file of an older schema, copied once before it is first saved as the current one.
    fn backup(&self, version: u64) -> PathBuf {
        self.file.with_file_name(format!("tasks-v{version}.json"))
    }
    /// Whether a task has an agent session (`task_agents.rs` keeps them beside this file).
    pub(crate) fn has_agent_work(&self, id: &str) -> bool {
        uuid::Uuid::parse_str(id).is_ok()
            && self
                .file
                .with_file_name("task-agents")
                .join(format!("{id}.json"))
                .is_file()
    }
    /// A missing file is a fresh start; anything unreadable is reported and never replaced.
    /// Also gives the schema the file had when it was older (converted here).
    fn load(&self) -> Result<(Document, Option<u64>), String> {
        let data = match fs::read(&self.file) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok((Document::new(), None));
            }
            Err(e) => return Err(format!("Tasks could not be read: {e}")),
        };
        let damaged = |reason: String| {
            format!(
                "The tasks file is damaged ({reason}) and was left unchanged: {}",
                display(&self.file)
            )
        };
        let mut value: serde_json::Value =
            serde_json::from_slice(&data).map_err(|e| damaged(e.to_string()))?;
        let version = value.get("schemaVersion").and_then(|v| v.as_u64());
        match version {
            Some(1..=3) => {}
            Some(version) if version > u64::from(SCHEMA_VERSION) => {
                return Err(format!(
                    "The tasks file was saved by a newer Mozaik (schema {version}) and was left unchanged: {}",
                    display(&self.file)
                ));
            }
            _ => return Err(damaged("unknown schema version".into())),
        }
        if version == Some(1) {
            value = migrate_v1(value).map_err(damaged)?;
        }
        if version <= Some(2) {
            value = migrate_v2(value, |id| self.has_agent_work(id)).map_err(damaged)?;
        }
        let document = serde_json::from_value::<Document>(value)
            .map_err(|e| damaged(e.to_string()))?
            .repair()
            .map_err(damaged)?;
        Ok((document, version.filter(|v| *v < u64::from(SCHEMA_VERSION))))
    }
    pub fn snapshot(&self) -> Result<Document, String> {
        let _guard = self.gate.lock().map_err(|e| e.to_string())?;
        self.load().map(|(document, _)| document)
    }
    /// Read-modify-write; the change is only returned after the file was replaced atomically.
    pub fn update<T>(
        &self,
        change: impl FnOnce(&mut Document) -> Result<T, String>,
    ) -> Result<(Document, T), String> {
        let _guard = self.gate.lock().map_err(|e| e.to_string())?;
        let directory = self.file.parent().ok_or("Invalid data directory")?;
        fs::create_dir_all(directory).map_err(|e| format!("Tasks were not saved: {e}"))?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(directory.join("tasks.lock"))
            .map_err(|e| format!("Tasks were not saved: {e}"))?;
        fs2::FileExt::lock_exclusive(&lock).map_err(|e| e.to_string())?;
        let (mut document, older) = self.load()?;
        let result = change(&mut document)?;
        document.revision += 1;
        if fs::metadata(&self.file).is_ok_and(|m| m.permissions().readonly()) {
            return Err(format!(
                "Tasks were not saved: the tasks file is read-only: {}",
                display(&self.file)
            ));
        }
        // An older Mozaik cannot read the new schema; the file it wrote stays beside it.
        if let Some(version) = older {
            let backup = self.backup(version);
            if !backup.exists() {
                fs::copy(&self.file, &backup).map_err(|e| {
                    format!(
                        "Tasks were not saved: the version {version} file could not be kept: {e}"
                    )
                })?;
            }
        }
        let bytes = serde_json::to_vec_pretty(&document).map_err(|e| e.to_string())?;
        atomic_write(&self.file, &bytes).map_err(|e| format!("Tasks were not saved: {e}"))?;
        Ok((document, result))
    }
}
pub fn storage(app: &tauri::AppHandle) -> Result<Tasks, String> {
    Ok(Tasks::new(
        app.path().app_data_dir().map_err(|e| e.to_string())?,
    ))
}

async fn change<T: Send + 'static>(
    app: tauri::AppHandle,
    tasks: &State<'_, Tasks>,
    work: impl FnOnce(&mut Document) -> Result<T, String> + Send + 'static,
) -> Result<Document, String> {
    let tasks = tasks.inner().clone();
    blocking(move || {
        let (document, _) = tasks.update(work)?;
        let _ = app.emit("tasks-changed", &document);
        Ok(document)
    })
    .await
}
/// Adds a local task at the end of To Do, with its description and priority in the same save
/// (the MCP tool's add; the panel creates a task and edits it in place).
pub(crate) async fn add_local(
    app: &tauri::AppHandle,
    title: String,
    labels: Vec<String>,
    patch: TaskPatch,
) -> Result<String, String> {
    let tasks = app.state::<Tasks>().inner().clone();
    let app = app.clone();
    blocking(move || {
        let (document, id) = tasks.update(move |d| {
            let id = d.create_task(&labels, Status::Todo, &title)?;
            d.update_task(&id, patch)?;
            Ok(id)
        })?;
        let _ = app.emit("tasks-changed", &document);
        Ok(id)
    })
    .await
}
#[tauri::command]
pub async fn tasks_snapshot(tasks: State<'_, Tasks>) -> Result<Document, String> {
    let tasks = tasks.inner().clone();
    blocking(move || tasks.snapshot()).await
}
#[tauri::command]
pub async fn tasks_create_task(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    labels: Vec<String>,
    status: Status,
    title: String,
) -> Result<Document, String> {
    change(app, &tasks, move |d| {
        d.create_task(&labels, status, &title).map(|_| ())
    })
    .await
}
fn agent_work(app: &tauri::AppHandle, tasks: &Tasks, id: &str) -> AgentWork {
    use crate::tasks::agents::{AgentState, Sessions};
    if !tasks.has_agent_work(id) {
        return AgentWork::None;
    }
    match app.state::<Sessions>().load(id) {
        Ok(None) => AgentWork::None,
        Ok(Some(session)) if !session.closing => match session.state {
            AgentState::Review => AgentWork::Settled,
            AgentState::PublishFailed
            | AgentState::Failed
            | AgentState::Cancelled
            | AgentState::Interrupted => AgentWork::Stopped,
            _ => AgentWork::Fixed,
        },
        _ => AgentWork::Fixed,
    }
}
#[tauri::command]
pub async fn tasks_update_task(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    id: String,
    patch: TaskPatch,
) -> Result<Document, String> {
    let work = agent_work(&app, &tasks, &id);
    change(app, &tasks, move |d| {
        if let Some(status) = patch.status {
            d.check_manual_move(&id, status, work)?;
        }
        d.update_task(&id, patch)
    })
    .await
}
#[tauri::command]
pub async fn tasks_move_task(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    id: String,
    status: Status,
    before: Option<String>,
    after: Option<String>,
) -> Result<Document, String> {
    let work = agent_work(&app, &tasks, &id);
    change(app, &tasks, move |d| {
        d.check_manual_move(&id, status, work)?;
        d.move_task(&id, status, before.as_deref(), after.as_deref())
    })
    .await
}
#[tauri::command]
pub async fn tasks_delete_task(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    id: String,
) -> Result<Document, String> {
    change(app, &tasks, move |d| d.delete_task(&id)).await
}
#[tauri::command]
pub async fn tasks_clear_done(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    ids: Vec<String>,
) -> Result<Document, String> {
    change(app, &tasks, move |d| Ok(d.clear_done(&ids))).await
}
#[tauri::command]
pub async fn tasks_select(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    selection: Selection,
) -> Result<Document, String> {
    change(app, &tasks, move |d| d.select(selection)).await
}
#[tauri::command]
pub async fn tasks_remember_agent(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    labels: Vec<String>,
    defaults: AgentDefaults,
) -> Result<Document, String> {
    change(app, &tasks, move |d| d.remember_agent(labels, defaults)).await
}
/// Claims the Tasks panel for this window; see [`PanelOwner::claim`].
#[tauri::command]
pub fn tasks_claim_panel(
    window: WebviewWindow,
    owner: State<'_, PanelOwner>,
) -> Result<bool, String> {
    owner.claim(&window, "tasks")
}
#[tauri::command]
pub fn tasks_release_panel(window: WebviewWindow, owner: State<'_, PanelOwner>) {
    owner.release(window.label(), "tasks");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Tasks) {
        let directory = tempfile::tempdir().unwrap();
        let tasks = Tasks::new(directory.path().to_path_buf());
        (directory, tasks)
    }
    fn titles(document: &Document, status: Status) -> Vec<String> {
        document
            .ordered(status)
            .iter()
            .map(|id| {
                document
                    .tasks
                    .iter()
                    .find(|t| &t.id == id)
                    .unwrap()
                    .title
                    .clone()
            })
            .collect()
    }
    fn id(document: &Document, title: &str) -> String {
        document
            .tasks
            .iter()
            .find(|t| t.title == title)
            .unwrap()
            .id
            .clone()
    }
    fn labels(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    #[test]
    fn labels_are_trimmed_unique_and_validated() {
        let (_dir, tasks) = store();
        let document = tasks.snapshot().unwrap();
        assert!(document.tasks.is_empty());
        assert_eq!(document.preferences.selection, Selection::All);
        let (document, _) = tasks
            .update(|d| d.create_task(&labels(&[" Work ", "Work", "work"]), Status::Todo, "t"))
            .unwrap();
        assert_eq!(document.tasks[0].labels, ["Work", "work"], "case is kept");
        for bad in [
            labels(&[""]),
            labels(&["  "]),
            labels(&["a\nb"]),
            vec!["x".repeat(81)],
            (0..51).map(|n| n.to_string()).collect(),
        ] {
            assert!(
                tasks
                    .update(move |d| d.create_task(&bad, Status::Todo, "x"))
                    .is_err()
            );
        }
        let t = document.tasks[0].id.clone();
        let (document, _) = tasks
            .update(move |d| {
                d.update_task(
                    &t,
                    TaskPatch {
                        labels: Some(labels(&["Home"])),
                        ..Default::default()
                    },
                )
            })
            .unwrap();
        assert_eq!(document.tasks[0].labels, ["Home"]);
    }

    #[test]
    fn agent_settings_are_kept_per_label_and_survive_a_reload() {
        let (_dir, tasks) = store();
        let defaults = AgentDefaults {
            mode: "local".into(),
            provider: "claude".into(),
            repository: Some("C:/repo".into()),
            branch: Some("feature/{task}".into()),
            ..Default::default()
        };
        let kept = defaults.clone();
        let (document, _) = tasks
            .update(move |d| d.remember_agent(labels(&["Work", " ", "Home"]), kept))
            .unwrap();
        let map = &document.preferences.agent_defaults;
        assert_eq!(map.keys().collect::<Vec<_>>(), ["Home", "Work"]);
        assert_eq!(map["Work"], defaults);
        assert_eq!(
            tasks.snapshot().unwrap().preferences.agent_defaults["Home"],
            defaults
        );
        let bad = AgentDefaults {
            provider: "sh".into(),
            ..defaults
        };
        assert!(
            tasks
                .update(move |d| d.remember_agent(labels(&["Work"]), bad))
                .is_err()
        );
    }

    #[test]
    fn a_selected_label_must_exist_and_falls_back_to_all() {
        let (_dir, tasks) = store();
        let (document, _) = tasks
            .update(|d| d.create_task(&labels(&["Work"]), Status::Todo, "t"))
            .unwrap();
        assert!(
            tasks
                .update(|d| d.select(Selection::Label("Home".into())))
                .is_err()
        );
        let (selected, _) = tasks
            .update(|d| d.select(Selection::Label("Work".into())))
            .unwrap();
        assert_eq!(
            selected.preferences.selection,
            Selection::Label("Work".into())
        );
        // The last task with the label loses it: the next load shows All.
        let t = document.tasks[0].id.clone();
        tasks
            .update(move |d| {
                d.update_task(
                    &t,
                    TaskPatch {
                        labels: Some(Vec::new()),
                        ..Default::default()
                    },
                )
            })
            .unwrap();
        assert_eq!(
            tasks.snapshot().unwrap().preferences.selection,
            Selection::All
        );
        let (document, _) = tasks.update(|d| d.select(Selection::Unlabeled)).unwrap();
        assert_eq!(document.preferences.selection, Selection::Unlabeled);
    }

    #[test]
    fn tasks_append_with_medium_priority_and_need_a_title() {
        let (_dir, tasks) = store();
        for title in ["one", "two", "three"] {
            tasks
                .update(|d| d.create_task(&[], Status::Todo, title))
                .unwrap();
        }
        let (document, _) = tasks
            .update(|d| d.create_task(&[], Status::Done, "  done  "))
            .unwrap();
        assert_eq!(titles(&document, Status::Todo), ["one", "two", "three"]);
        assert!(
            document
                .tasks
                .iter()
                .all(|t| t.priority == Priority::Medium)
        );
        assert_eq!(titles(&document, Status::Done), ["done"]);
        assert!(
            tasks
                .update(|d| d.create_task(&[], Status::Todo, "  "))
                .is_err()
        );
        let one = id(&document, "one");
        assert!(
            tasks
                .update(|d| d.update_task(
                    &one,
                    TaskPatch {
                        title: Some(" ".into()),
                        ..Default::default()
                    }
                ))
                .is_err()
        );
        let (document, _) = tasks
            .update(|d| {
                d.update_task(
                    &one,
                    TaskPatch {
                        status: Some(Status::Done),
                        priority: Some(Priority::High),
                        description_markdown: Some("**x**".into()),
                        ..Default::default()
                    },
                )
            })
            .unwrap();
        assert_eq!(
            titles(&document, Status::Done),
            ["done", "one"],
            "status change appends"
        );
        assert!(document.created_at_ok());
    }

    #[test]
    fn moving_changes_status_and_order_but_never_the_labels() {
        let (_dir, tasks) = store();
        for (label, title) in [("", "a"), ("Work", "b"), ("", "c"), ("Work", "d")] {
            let names = if label.is_empty() {
                Vec::new()
            } else {
                labels(&[label])
            };
            tasks
                .update(move |d| d.create_task(&names, Status::Todo, title))
                .unwrap();
        }
        let document = tasks.snapshot().unwrap();
        let (a, b, d) = (id(&document, "a"), id(&document, "b"), id(&document, "d"));
        // With the Work label selected only b and d are visible: drop d before b.
        let (document, _) = tasks
            .update(|doc| doc.move_task(&d, Status::Todo, Some(&b), None))
            .unwrap();
        assert_eq!(titles(&document, Status::Todo), ["a", "d", "b", "c"]);
        let (document, _) = tasks
            .update(|doc| doc.move_task(&a, Status::InReview, None, None))
            .unwrap();
        assert_eq!(titles(&document, Status::InReview), ["a"]);
        assert_eq!(titles(&document, Status::Todo), ["d", "b", "c"]);
        let (document, _) = tasks
            .update(|doc| doc.move_task(&b, Status::InReview, None, Some(&a)))
            .unwrap();
        assert_eq!(titles(&document, Status::InReview), ["a", "b"]);
        let moved = document.tasks.iter().find(|t| t.id == b).unwrap();
        assert_eq!(moved.labels, ["Work"], "labels are unchanged");
        assert!(
            tasks
                .update(|doc| doc.move_task(&a, Status::Done, Some("gone"), None))
                .is_err(),
            "a stale anchor changes nothing"
        );
        assert_eq!(tasks.snapshot().unwrap(), document);
        let (document, _) = tasks.update(move |d| d.delete_task(&a)).unwrap();
        assert_eq!(document.tasks.len(), 3);
    }

    #[test]
    fn clear_done_deletes_only_confirmed_tasks_still_done() {
        let (_dir, tasks) = store();
        for (status, title) in [
            (Status::Done, "a"),
            (Status::Done, "b"),
            (Status::Done, "c"),
            (Status::Todo, "d"),
        ] {
            tasks
                .update(move |d| d.create_task(&[], status, title))
                .unwrap();
        }
        let document = tasks.snapshot().unwrap();
        let (a, b, d) = (id(&document, "a"), id(&document, "b"), id(&document, "d"));
        // b was reopened after the user confirmed; c was not confirmed.
        let reopened = b.clone();
        tasks
            .update(move |doc| doc.move_task(&reopened, Status::Todo, None, None))
            .unwrap();
        let ids = vec![a, b, d, "gone".into()];
        let (document, cleared) = tasks.update(move |doc| Ok(doc.clear_done(&ids))).unwrap();
        assert_eq!(cleared, 1);
        assert_eq!(titles(&document, Status::Done), ["c"]);
        assert_eq!(titles(&document, Status::Todo), ["d", "b"]);
    }

    #[test]
    fn documents_round_trip_and_bad_files_are_never_overwritten() {
        let (dir, tasks) = store();
        tasks
            .update(|d| d.create_task(&[], Status::InReview, "kept"))
            .unwrap();
        let saved = tasks.snapshot().unwrap();
        assert_eq!(saved.schema_version, 3);
        assert_eq!(
            Tasks::new(dir.path().to_path_buf()).snapshot().unwrap(),
            saved
        );
        let file = dir.path().join("tasks.json");
        assert!(fs::read_to_string(&file).unwrap().contains("\"in_review\""));
        // A temporary file left by an interrupted save is ignored.
        fs::write(dir.path().join(".tmpABC123"), b"{\"partial").unwrap();
        assert_eq!(tasks.snapshot().unwrap(), saved);

        for bad in [
            b"{\"schemaVersion\":3,\"tasks\":[".as_slice(),
            b"{\"tasks\":[]}",
            b"{\"schemaVersion\":3,\"revision\":1,\"tasks\":[{\"id\":\"x\"}],\"preferences\":{}}",
            b"{\"schemaVersion\":1,\"tasks\":[]}",
            b"{\"schemaVersion\":4,\"tasks\":[]}",
        ] {
            fs::write(&file, bad).unwrap();
            let error = tasks.snapshot().unwrap_err();
            assert!(error.contains("left unchanged"), "{error}");
            assert!(
                tasks
                    .update(|d| d.create_task(&[], Status::Todo, "New"))
                    .is_err()
            );
            assert_eq!(fs::read(&file).unwrap(), bad);
        }
        assert!(tasks.snapshot().unwrap_err().contains("newer Mozaik"));
    }

    #[test]
    fn version_1_lists_become_labels_and_the_old_file_is_kept() {
        let (dir, tasks) = store();
        let v1 = br#"{"schemaVersion":1,"revision":4,
            "lists":[{"id":"inbox","name":"Inbox","system":true},{"id":"l","name":"Work","system":false}],
            "tasks":[
              {"id":"a","listId":"l","title":"a","descriptionMarkdown":"","status":"in_progress",
               "priority":"high","orderKey":3,"createdAt":"","updatedAt":""},
              {"id":"b","listId":"inbox","title":"b","descriptionMarkdown":"","status":"todo",
               "priority":"low","orderKey":0,"createdAt":"","updatedAt":""},
              {"id":"c","listId":"gone","title":"c","descriptionMarkdown":"","status":"todo",
               "priority":"low","orderKey":1,"createdAt":"","updatedAt":""}],
            "preferences":{"selectedListId":"l"}}"#;
        let file = dir.path().join("tasks.json");
        fs::write(&file, v1).unwrap();
        let document = tasks.snapshot().unwrap();
        assert_eq!(document.schema_version, 3);
        let labels: Vec<_> = document.tasks.iter().map(|t| t.labels.clone()).collect();
        assert_eq!(labels, [vec!["Work".to_string()], vec![], vec![]]);
        assert_eq!(
            document.preferences.selection,
            Selection::Label("Work".into())
        );
        assert_eq!(fs::read(&file).unwrap(), v1, "reading changes nothing");

        let (document, _) = tasks.update(|_| Ok(())).unwrap();
        assert_eq!(document.revision, 5);
        assert_eq!(fs::read(dir.path().join("tasks-v1.json")).unwrap(), v1);
        let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved["schemaVersion"], 3);
        assert!(saved.get("lists").is_none() && saved["tasks"][0].get("listId").is_none());

        // The Inbox selected becomes No label.
        fs::write(
            &file,
            br#"{"schemaVersion":1,"lists":[],"tasks":[],"preferences":{"selectedListId":"inbox"}}"#,
        )
        .unwrap();
        assert_eq!(
            tasks.snapshot().unwrap().preferences.selection,
            Selection::Unlabeled
        );
        tasks.update(|_| Ok(())).unwrap();
        assert_eq!(
            fs::read(dir.path().join("tasks-v1.json")).unwrap(),
            v1,
            "the first backup is kept"
        );
    }

    #[test]
    fn version_2_drops_the_mirrored_jira_board_but_keeps_agent_work() {
        let (dir, tasks) = store();
        let worked = "0b6c1c1e-8f4e-4a43-9a52-4d5f0c1f2a01";
        let mirrored = "0b6c1c1e-8f4e-4a43-9a52-4d5f0c1f2a02";
        let agents = dir.path().join("task-agents");
        fs::create_dir_all(&agents).unwrap();
        fs::write(agents.join(format!("{worked}.json")), b"{}").unwrap();
        let v2 = format!(
            r#"{{"schemaVersion":2,"revision":7,
            "tasks":[
              {{"id":"local","labels":["Work"],"title":"local","descriptionMarkdown":"mine",
               "status":"in_progress","priority":"high","orderKey":4,"createdAt":"","updatedAt":""}},
              {{"id":"{worked}","labels":["backend"],"title":"Worked","descriptionMarkdown":"JIRA text",
               "status":"in_progress","priority":"medium","orderKey":0,"createdAt":"","updatedAt":"",
               "jira":{{"origin":"https://j","key":"MOZ-1","url":"https://j/browse/MOZ-1",
                 "statusId":"3","statusName":"In Progress","priorityId":"2","priorityName":"High",
                 "descriptionWiki":"JIRA *text*","updated":"u","onBoard":true,
                 "timeTracking":{{"timeSpent":"1h"}}}}}},
              {{"id":"{mirrored}","labels":[],"title":"Mirrored","descriptionMarkdown":"",
               "status":"todo","priority":"medium","orderKey":1,"createdAt":"","updatedAt":"",
               "jira":{{"origin":"https://j","key":"MOZ-2","url":"https://j/browse/MOZ-2"}}}}],
            "preferences":{{"selection":{{"kind":"label","name":"Work"}},
              "jiraSelection":{{"kind":"all"}},"mode":"jira"}},
            "jiraBoard":{{"origin":"https://j","boardId":7,"columns":[],"priorities":[],"refreshedAt":""}}}}"#
        );
        let file = dir.path().join("tasks.json");
        fs::write(&file, &v2).unwrap();
        let document = tasks.snapshot().unwrap();
        assert_eq!(document.tasks.len(), 2, "the mirrored copy goes");
        assert_eq!(titles(&document, Status::InProgress), ["local", "Worked"]);
        let kept = document.tasks.iter().find(|t| t.id == worked).unwrap();
        assert_eq!(
            kept.description_markdown, "",
            "JIRA's description is the issue's"
        );
        assert_eq!(kept.labels, ["backend"]);
        let jira = kept.jira.as_ref().unwrap();
        assert_eq!(jira.description_markdown, "JIRA text");
        assert_eq!(
            (jira.key.as_str(), jira.status_name.as_str()),
            ("MOZ-1", "In Progress")
        );
        assert!(!jira.missing);
        assert_eq!(
            document.preferences.selection,
            Selection::Label("Work".into())
        );

        tasks.update(|_| Ok(())).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("tasks-v2.json")).unwrap(),
            v2
        );
        let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved["schemaVersion"], 3);
        assert!(saved.get("jiraBoard").is_none());
        assert!(saved["preferences"].get("mode").is_none());
        assert!(saved["tasks"][1]["jira"].get("timeTracking").is_none());
    }

    fn issue(key: &str, summary: &str) -> ImportedIssue {
        ImportedIssue {
            jira: JiraIssue {
                origin: "https://jira.example.com".into(),
                key: key.into(),
                url: format!("https://jira.example.com/browse/{key}"),
                description_markdown: format!("About {key}"),
                status_name: "Open".into(),
                priority_name: "Major".into(),
                updated: "1".into(),
                missing: false,
            },
            summary: summary.into(),
            labels: Vec::new(),
            priority: Priority::Medium,
        }
    }
    fn task<'a>(document: &'a Document, id: &str) -> &'a Task {
        document.tasks.iter().find(|t| t.id == id).unwrap()
    }

    #[test]
    fn jira_issues_are_added_once_and_only_their_prompt_and_column_change() {
        let (_dir, tasks) = store();
        tasks
            .update(|d| d.create_task(&[], Status::Todo, "local"))
            .unwrap();
        let (document, one) = tasks
            .update(|d| {
                d.add_jira_issue(
                    ImportedIssue {
                        labels: labels(&["backend", "", "backend"]),
                        priority: Priority::High,
                        ..issue("MOZ-1", "One")
                    },
                    Status::Todo,
                )
            })
            .unwrap();
        assert_eq!(titles(&document, Status::Todo), ["local", "One"]);
        let added = task(&document, &one);
        assert_eq!(added.labels, ["backend"]);
        assert_eq!(added.priority, Priority::High);
        assert_eq!(added.description_markdown, "");
        assert_eq!(
            added.jira.as_ref().unwrap().description_markdown,
            "About MOZ-1"
        );
        let error = tasks
            .update(|d| d.add_jira_issue(issue("MOZ-1", "Again"), Status::Done))
            .unwrap_err();
        assert!(error.contains("already on the board"), "{error}");

        for patch in [
            TaskPatch {
                title: Some("Mine".into()),
                ..Default::default()
            },
            TaskPatch {
                priority: Some(Priority::Low),
                ..Default::default()
            },
            TaskPatch {
                labels: Some(Vec::new()),
                ..Default::default()
            },
            TaskPatch {
                description_markdown: Some("Mine".into()),
                ..Default::default()
            },
        ] {
            let t = one.clone();
            let error = tasks.update(move |d| d.update_task(&t, patch)).unwrap_err();
            assert!(error.contains("are JIRA's"), "{error}");
        }
        let t = one.clone();
        let (document, _) = tasks
            .update(move |d| {
                d.update_task(
                    &t,
                    TaskPatch {
                        status: Some(Status::InReview),
                        agent_prompt: Some(Some("Fix it this way".into())),
                        ..Default::default()
                    },
                )
            })
            .unwrap();
        let moved = task(&document, &one);
        assert_eq!(
            (moved.status, moved.agent_prompt.as_deref()),
            (Status::InReview, Some("Fix it this way"))
        );
        // `null` forgets the user's prompt; a patch without it keeps it.
        let patch = |json: &str| serde_json::from_str::<TaskPatch>(json).unwrap();
        let t = one.clone();
        let kept = tasks
            .update(move |d| d.update_task(&t, patch(r#"{"status":"in_review"}"#)))
            .unwrap()
            .0;
        assert!(task(&kept, &one).agent_prompt.is_some());
        let t = one.clone();
        let forgot = tasks
            .update(move |d| d.update_task(&t, patch(r#"{"agentPrompt":null}"#)))
            .unwrap()
            .0;
        assert_eq!(task(&forgot, &one).agent_prompt, None);
        let t = one.clone();
        let (document, _) = tasks
            .update(move |d| d.move_task(&t, Status::Done, None, None))
            .unwrap();
        assert_eq!(titles(&document, Status::Done), ["One"]);
        // Clear Done and Delete take JIRA cards off the board like local ones.
        let ids = vec![one.clone()];
        let (document, cleared) = tasks.update(move |d| Ok(d.clear_done(&ids))).unwrap();
        assert_eq!(cleared, 1);
        assert_eq!(document.tasks.len(), 1);
    }

    #[test]
    fn a_refresh_updates_jira_fields_and_marks_missing_issues() {
        let (_dir, tasks) = store();
        let (document, _) = tasks
            .update(|d| {
                d.add_jira_issue(issue("MOZ-1", "One"), Status::InProgress)?;
                d.add_jira_issue(issue("MOZ-2", "Two"), Status::Todo)?;
                d.add_jira_issue(
                    ImportedIssue {
                        jira: JiraIssue {
                            origin: "https://other".into(),
                            ..issue("MOZ-3", "Other").jira
                        },
                        ..issue("MOZ-3", "Other")
                    },
                    Status::Todo,
                )
            })
            .unwrap();
        let one = id(&document, "One");
        let t = one.clone();
        tasks
            .update(move |d| {
                d.update_task(
                    &t,
                    TaskPatch {
                        agent_prompt: Some(Some("prompt".into())),
                        ..Default::default()
                    },
                )
            })
            .unwrap();
        let mut keys = tasks
            .snapshot()
            .unwrap()
            .jira_keys("https://jira.example.com");
        keys.sort();
        assert_eq!(keys, ["MOZ-1", "MOZ-2"]);
        let (document, _) = tasks
            .update(move |d| {
                d.refresh_jira_issues(
                    "https://jira.example.com",
                    &keys,
                    vec![ImportedIssue {
                        labels: labels(&["ui"]),
                        jira: JiraIssue {
                            status_name: "In Review".into(),
                            ..issue("MOZ-1", "").jira
                        },
                        ..issue("MOZ-1", "One renamed")
                    }],
                );
                Ok(())
            })
            .unwrap();
        let renamed = task(&document, &one);
        assert_eq!(renamed.title, "One renamed");
        assert_eq!(renamed.labels, ["ui"]);
        assert_eq!(renamed.status, Status::InProgress, "the column is Mozaik's");
        assert_eq!(
            renamed.agent_prompt.as_deref(),
            Some("prompt"),
            "the prompt stays"
        );
        assert_eq!(renamed.jira.as_ref().unwrap().status_name, "In Review");
        let two = document.tasks.iter().find(|t| t.title == "Two").unwrap();
        assert!(two.jira.as_ref().unwrap().missing);
        let other = document.tasks.iter().find(|t| t.title == "Other").unwrap();
        assert!(!other.jira.as_ref().unwrap().missing, "another origin");
    }

    #[test]
    fn agent_work_moves_its_card_but_never_into_or_out_of_done() {
        let (_dir, tasks) = store();
        let (document, _) = tasks
            .update(|d| {
                d.create_task(&[], Status::Todo, "a")?;
                d.create_task(&[], Status::Todo, "b")?;
                d.create_task(&[], Status::Done, "done")
            })
            .unwrap();
        let (a, done) = (id(&document, "a"), id(&document, "done"));
        let (document, moves) = tasks
            .update(|d| {
                Ok([
                    d.agent_moved(&a, Status::InProgress),
                    d.agent_moved(&a, Status::InProgress),
                    d.agent_moved(&done, Status::InProgress),
                    d.agent_moved(&done, Status::InReview),
                    d.agent_moved("gone", Status::InReview),
                    d.agent_moved(&a, Status::Done),
                ])
            })
            .unwrap();
        assert_eq!(moves, [true, false, false, false, false, false]);
        assert_eq!(titles(&document, Status::InProgress), ["a"]);
        assert_eq!(titles(&document, Status::Todo), ["b"]);
        let (document, _) = tasks
            .update(|d| Ok(d.agent_moved(&a, Status::InReview)))
            .unwrap();
        assert_eq!(titles(&document, Status::InReview), ["a"]);
        let (document, _) = tasks
            .update(|d| Ok(d.agent_moved(&a, Status::InProgress)))
            .unwrap();
        assert_eq!(titles(&document, Status::InProgress), ["a"], "a follow-up");
        let t = a.clone();
        let (document, _) = tasks.update(move |d| d.complete_agent_work(&t)).unwrap();
        assert_eq!(titles(&document, Status::Done), ["a", "done"], "on top");
    }

    #[test]
    fn failed_writes_are_reported_and_keep_the_previous_file() {
        let (dir, tasks) = store();
        tasks
            .update(|d| d.create_task(&[], Status::Todo, "kept"))
            .unwrap();
        let file = dir.path().join("tasks.json");
        let before = fs::read(&file).unwrap();
        let mut permissions = fs::metadata(&file).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&file, permissions.clone()).unwrap();
        let error = tasks
            .update(|d| d.create_task(&[], Status::Todo, "lost"))
            .unwrap_err();
        assert!(error.starts_with("Tasks were not saved"), "{error}");
        assert_eq!(fs::read(&file).unwrap(), before);
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        fs::set_permissions(&file, permissions).unwrap();
    }

    #[test]
    fn overlong_jira_text_is_cut_with_a_note() {
        let (_dir, tasks) = store();
        let (document, _) = tasks
            .update(|d| {
                let mut long = issue("MOZ-9", &"y".repeat(MAX_TITLE + 5));
                long.jira.description_markdown = "x".repeat(MAX_DESCRIPTION + 10);
                d.add_jira_issue(long, Status::Todo)
            })
            .unwrap();
        let task = &document.tasks[0];
        assert_eq!(task.title.chars().count(), MAX_TITLE);
        let description = &task.jira.as_ref().unwrap().description_markdown;
        assert_eq!(description.chars().count(), MAX_DESCRIPTION);
        assert!(description.ends_with("the full text is in JIRA._"));
    }

    #[test]
    fn timestamps_are_rfc3339_utc() {
        let stamp = now();
        assert_eq!(stamp.len(), 20, "{stamp}");
        assert!(stamp.ends_with('Z') && stamp.as_bytes()[10] == b'T');
        assert!(stamp.as_str() > "2024-01-01");
    }

    impl Document {
        fn created_at_ok(&self) -> bool {
            self.tasks
                .iter()
                .all(|t| t.created_at.len() == 20 && t.updated_at >= t.created_at)
        }
    }
    #[test]
    fn agent_work_only_reorders_by_hand_and_a_task_keeps_its_start_choices() {
        let (_dir, tasks) = store();
        let (document, _) = tasks
            .update(|d| {
                d.create_task(&[], Status::Todo, "agent")?;
                d.create_task(&[], Status::Todo, "plain")?;
                d.create_task(&[], Status::Todo, "other")
            })
            .unwrap();
        let (agent, plain, other) = (
            id(&document, "agent"),
            id(&document, "plain"),
            id(&document, "other"),
        );
        // Once the agent stopped, what only changes the column is the user's.
        for (work, status, allowed) in [
            (AgentWork::Settled, Status::InProgress, true),
            (AgentWork::Settled, Status::InReview, true),
            (AgentWork::Settled, Status::Done, false),
            (AgentWork::Stopped, Status::InProgress, true),
            (AgentWork::Stopped, Status::InReview, false),
        ] {
            let t = agent.clone();
            let moved = tasks.update(move |d| d.check_manual_move(&t, status, work));
            assert_eq!(moved.is_ok(), allowed, "{work:?} {status:?}");
        }
        // While it works: no column change by hand, in any direction.
        for status in [Status::InProgress, Status::InReview, Status::Done] {
            let t = agent.clone();
            let error = tasks
                .update(move |d| d.check_manual_move(&t, status, AgentWork::Fixed))
                .unwrap_err();
            assert_eq!(error, AGENT_MOVES);
        }
        // Reordering within its column stays the user's, as every move of a plain task.
        let (t, o) = (agent.clone(), other.clone());
        tasks
            .update(move |d| {
                d.check_manual_move(&t, Status::Todo, AgentWork::Fixed)?;
                d.move_task(&t, Status::Todo, Some(&o), None)
            })
            .unwrap();
        let t = plain.clone();
        tasks
            .update(move |d| {
                d.check_manual_move(&t, Status::Done, AgentWork::None)?;
                d.move_task(&t, Status::Done, None, None)
            })
            .unwrap();
        // The details' Start work choices are kept with the task, and `null` forgets them.
        let patch = |json: &str| serde_json::from_str::<TaskPatch>(json).unwrap();
        let t = agent.clone();
        let (document, _) = tasks
            .update(move |d| {
                d.update_task(
                    &t,
                    patch(
                        r#"{"agentStart":{"mode":"remote","provider":"claude","projectId":7,"targetBranch":"main","branch":"mozaik/agent"}}"#,
                    ),
                )
            })
            .unwrap();
        let start = task(&document, &agent).agent_start.clone().unwrap();
        assert_eq!(
            (
                start.mode.as_str(),
                start.project_id,
                start.branch.as_deref()
            ),
            ("remote", Some(7), Some("mozaik/agent"))
        );
        let t = agent.clone();
        let error = tasks
            .update(move |d| {
                d.update_task(
                    &t,
                    patch(r#"{"agentStart":{"mode":"ssh","provider":"claude"}}"#),
                )
            })
            .unwrap_err();
        assert_eq!(error, "Unknown agent settings");
        let t = agent.clone();
        let (document, _) = tasks
            .update(move |d| d.update_task(&t, patch(r#"{"agentStart":null}"#)))
            .unwrap();
        assert_eq!(task(&document, &agent).agent_start, None);
    }
}
