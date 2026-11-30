//! Personal tasks in one versioned JSON document in the app data directory. Rust owns every
//! read and write: each mutation runs under an in-process gate and a cross-process lock,
//! re-reads the file, validates, and is reported as done only after an atomic save.
use crate::directory::{blocking, display};
use crate::files::atomic_write;
use crate::panels::PanelOwner;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, State, WebviewWindow};

/// 2 replaced lists with labels (2026-11-30); a version 1 file is converted on load.
pub const SCHEMA_VERSION: u32 = 2;
const MAX_LABEL: usize = 80;
const MAX_LABELS: usize = 50;
const MAX_TITLE: usize = 500;
const MAX_DESCRIPTION: usize = 100_000;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Todo,
    InProgress,
    Done,
}
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Low,
    Medium,
    High,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JiraIssue {
    pub origin: String,
    pub key: String,
    pub url: String,
    /// JIRA's status category when Mozaik last read or changed it. An import moves the task
    /// only when JIRA's differs from it, so a column changed in Mozaik alone stays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<Status>,
}
/// One issue read by an import: its title, description, priority and labels belong to JIRA;
/// its status moves the task when it changed in JIRA.
pub(crate) struct ImportedIssue {
    pub jira: JiraIssue,
    pub summary: String,
    pub description: String,
    pub status: Status,
    pub priority: Priority,
    pub labels: Vec<String>,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    /// Names in the order given, each once; a JIRA task's are JIRA's.
    #[serde(default)]
    pub labels: Vec<String>,
    pub title: String,
    pub description_markdown: String,
    pub status: Status,
    pub priority: Priority,
    /// Position among all tasks with the same status, so every selection shares one order.
    pub order_key: u64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jira: Option<JiraIssue>,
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
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    #[serde(default)]
    pub selection: Selection,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub schema_version: u32,
    /// Increases with every saved change; lets views ignore older snapshots.
    #[serde(default)]
    pub revision: u64,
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
    object.insert("schemaVersion".into(), json!(SCHEMA_VERSION));
    Ok(value)
}

impl Document {
    fn new() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            revision: 0,
            tasks: Vec::new(),
            preferences: Preferences {
                selection: Selection::All,
            },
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
        });
        Ok(id)
    }

    /// A JIRA task's title, description, priority and labels are JIRA's and refreshed here. A
    /// new issue takes JIRA's status; a known one moves to the end of JIRA's column only when
    /// JIRA's status changed since Mozaik last saw it (or was never recorded), and never while
    /// `busy` (agent work, whose Done goes through its own checks) holds it. Order stays.
    pub(crate) fn import_jira(
        &mut self,
        issues: Vec<ImportedIssue>,
        busy: &HashSet<String>,
    ) -> Result<(), String> {
        for issue in issues {
            let title = check_title(&issue.summary)?;
            let description = fit_description(issue.description);
            let labels = fit_labels(issue.labels);
            let existing = self.tasks.iter().position(|task| {
                task.jira
                    .as_ref()
                    .is_some_and(|jira| jira.key == issue.jira.key)
            });
            let id = match existing {
                Some(index) => self.tasks[index].id.clone(),
                None => self.create_task(&[], issue.status, &title)?,
            };
            let key = self.next_key(issue.status);
            let task = self.task(&id)?;
            let seen = task.jira.as_ref().and_then(|jira| jira.status);
            let follow = existing.is_none() || (!busy.contains(&id) && seen != Some(issue.status));
            let jira = JiraIssue {
                status: if follow { Some(issue.status) } else { seen },
                ..issue.jira
            };
            let moves = follow && task.status != issue.status;
            if existing.is_some()
                && !moves
                && task.title == title
                && task.description_markdown == description
                && task.priority == issue.priority
                && task.labels == labels
                && task.jira.as_ref() == Some(&jira)
            {
                continue;
            }
            if moves {
                task.status = issue.status;
                task.order_key = key;
            }
            task.title = title;
            task.description_markdown = description;
            task.priority = issue.priority;
            task.labels = labels;
            task.jira = Some(jira);
            task.updated_at = now();
        }
        Ok(())
    }
    /// Known issues of `origin` an import did not return (resolved, no longer assigned or off
    /// the board) that may still change: all but those Done in both JIRA and Mozaik.
    pub(crate) fn jira_keys_to_check(&self, origin: &str, found: &HashSet<String>) -> Vec<String> {
        self.tasks
            .iter()
            .filter_map(|task| {
                let jira = task.jira.as_ref()?;
                let settled = task.status == Status::Done && jira.status == Some(Status::Done);
                (jira.origin == origin && !found.contains(&jira.key) && !settled)
                    .then(|| jira.key.clone())
            })
            .collect()
    }
    /// After Mozaik changed an issue's status in JIRA, that is the status last seen, so the
    /// next import keeps the task's column.
    pub(crate) fn record_jira_status(&mut self, key: &str, status: Status) {
        for task in &mut self.tasks {
            if let Some(jira) = task.jira.as_mut().filter(|jira| jira.key == key) {
                jira.status = Some(status);
            }
        }
    }
    pub fn update_task(&mut self, id: &str, patch: TaskPatch) -> Result<(), String> {
        if (patch.title.is_some()
            || patch.description_markdown.is_some()
            || patch.priority.is_some()
            || patch.labels.is_some())
            && self.task(id)?.jira.is_some()
        {
            return Err(
                "A JIRA task's title, description, priority and labels come from JIRA".into(),
            );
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
        let key = patch.status.map(|s| self.next_key(s));
        let task = self.task(id)?;
        if let Some(title) = title {
            task.title = title;
        }
        if let Some(text) = patch.description_markdown {
            task.description_markdown = text;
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

    /// Agent work owns only the workflow transition into In Progress. Review remains In
    /// Progress and only the user can move a task to Done.
    pub(crate) fn start_agent_work(&mut self, id: &str) -> Result<(), String> {
        let key = self.next_key(Status::InProgress);
        let task = self.task(id)?;
        if task.status != Status::InProgress {
            task.status = Status::InProgress;
            task.order_key = key;
            task.updated_at = now();
        }
        Ok(())
    }

    pub(crate) fn complete_agent_work(&mut self, id: &str) -> Result<(), String> {
        let key = self.next_key(Status::Done);
        let task = self.task(id)?;
        if task.status != Status::Done {
            task.status = Status::Done;
            task.order_key = key;
            task.updated_at = now();
        }
        Ok(())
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
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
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
    /// The version 1 file, copied once before it is first saved as version 2.
    fn v1_backup(&self) -> PathBuf {
        self.file.with_file_name("tasks-v1.json")
    }
    /// A missing file is a fresh start; anything unreadable is reported and never replaced.
    /// The flag says the file is version 1 (converted here).
    fn load(&self) -> Result<(Document, bool), String> {
        let data = match fs::read(&self.file) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok((Document::new(), false));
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
        let v1 = match value.get("schemaVersion").and_then(|v| v.as_u64()) {
            Some(1) => {
                value = migrate_v1(value).map_err(|e| damaged(e.to_string()))?;
                true
            }
            Some(2) => false,
            Some(version) if version > u64::from(SCHEMA_VERSION) => {
                return Err(format!(
                    "The tasks file was saved by a newer Mozaik (schema {version}) and was left unchanged: {}",
                    display(&self.file)
                ));
            }
            _ => return Err(damaged("unknown schema version".into())),
        };
        let document = serde_json::from_value::<Document>(value)
            .map_err(|e| damaged(e.to_string()))?
            .repair()
            .map_err(damaged)?;
        Ok((document, v1))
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
        let (mut document, v1) = self.load()?;
        let result = change(&mut document)?;
        document.revision += 1;
        if fs::metadata(&self.file).is_ok_and(|m| m.permissions().readonly()) {
            return Err(format!(
                "Tasks were not saved: the tasks file is read-only: {}",
                display(&self.file)
            ));
        }
        // An older Mozaik cannot read version 2; the file it wrote stays beside it.
        let backup = self.v1_backup();
        if v1 && !backup.exists() {
            fs::copy(&self.file, &backup).map_err(|e| {
                format!("Tasks were not saved: the version 1 file could not be kept: {e}")
            })?;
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
#[tauri::command]
pub async fn tasks_update_task(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    id: String,
    patch: TaskPatch,
) -> Result<Document, String> {
    change(app, &tasks, move |d| d.update_task(&id, patch)).await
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
    change(app, &tasks, move |d| {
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
            .update(|doc| doc.move_task(&a, Status::InProgress, None, None))
            .unwrap();
        assert_eq!(titles(&document, Status::InProgress), ["a"]);
        assert_eq!(titles(&document, Status::Todo), ["d", "b", "c"]);
        let (document, _) = tasks
            .update(|doc| doc.move_task(&b, Status::InProgress, None, Some(&a)))
            .unwrap();
        assert_eq!(titles(&document, Status::InProgress), ["a", "b"]);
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
            .update(|d| d.create_task(&[], Status::Todo, "kept"))
            .unwrap();
        let saved = tasks.snapshot().unwrap();
        assert_eq!(
            Tasks::new(dir.path().to_path_buf()).snapshot().unwrap(),
            saved
        );
        // A temporary file left by an interrupted save is ignored.
        fs::write(dir.path().join(".tmpABC123"), b"{\"partial").unwrap();
        assert_eq!(tasks.snapshot().unwrap(), saved);

        let file = dir.path().join("tasks.json");
        for bad in [
            b"{\"schemaVersion\":2,\"tasks\":[".as_slice(),
            b"{\"tasks\":[]}",
            b"{\"schemaVersion\":2,\"revision\":1,\"tasks\":[{\"id\":\"x\"}],\"preferences\":{}}",
            b"{\"schemaVersion\":1,\"tasks\":[]}",
            b"{\"schemaVersion\":3,\"tasks\":[]}",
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
        assert_eq!(document.schema_version, 2);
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
        assert_eq!(saved["schemaVersion"], 2);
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

    fn issue(key: &str, summary: &str, description: &str, status: Status) -> ImportedIssue {
        ImportedIssue {
            jira: JiraIssue {
                origin: "https://jira.example.com".into(),
                key: key.into(),
                url: format!("https://jira.example.com/browse/{key}"),
                status: None,
            },
            summary: summary.into(),
            description: description.into(),
            status,
            priority: Priority::Medium,
            labels: Vec::new(),
        }
    }
    fn import(tasks: &Tasks, issues: Vec<ImportedIssue>) -> Document {
        tasks
            .update(move |d| d.import_jira(issues, &HashSet::new()))
            .unwrap()
            .0
    }
    fn task<'a>(document: &'a Document, id: &str) -> &'a Task {
        document.tasks.iter().find(|t| t.id == id).unwrap()
    }

    #[test]
    fn jira_imports_own_title_description_priority_and_labels() {
        let (_dir, tasks) = store();
        let document = import(
            &tasks,
            vec![
                ImportedIssue {
                    labels: labels(&["backend", "", "backend", "ui"]),
                    ..issue("MOZ-1", "First", "Body *one*", Status::InProgress)
                },
                issue("MOZ-2", "Second", "", Status::Todo),
            ],
        );
        let first = document.tasks.iter().find(|t| t.title == "First").unwrap();
        assert_eq!(
            first.status,
            Status::InProgress,
            "first import places by JIRA"
        );
        assert_eq!(first.labels, ["backend", "ui"]);
        assert_eq!(first.priority, Priority::Medium);
        assert_eq!(first.description_markdown, "Body *one*");
        let first = first.id.clone();

        let f = first.clone();
        tasks
            .update(move |d| {
                d.update_task(
                    &f,
                    TaskPatch {
                        status: Some(Status::Todo),
                        ..Default::default()
                    },
                )
            })
            .unwrap();
        for patch in [
            TaskPatch {
                title: Some("Mine".into()),
                ..Default::default()
            },
            TaskPatch {
                description_markdown: Some("Mine".into()),
                ..Default::default()
            },
            TaskPatch {
                priority: Some(Priority::Low),
                ..Default::default()
            },
            TaskPatch {
                labels: Some(labels(&["mine"])),
                ..Default::default()
            },
        ] {
            let f = first.clone();
            let error = tasks.update(move |d| d.update_task(&f, patch)).unwrap_err();
            assert!(error.contains("come from JIRA"), "{error}");
        }

        let document = import(
            &tasks,
            vec![ImportedIssue {
                priority: Priority::High,
                labels: labels(&["frontend"]),
                ..issue("MOZ-1", "Renamed", "New body", Status::InProgress)
            }],
        );
        assert_eq!(document.tasks.len(), 2, "matched by key");
        let task = task(&document, &first);
        assert_eq!(task.title, "Renamed");
        assert_eq!(task.description_markdown, "New body");
        assert_eq!(
            task.status,
            Status::Todo,
            "a column changed only in Mozaik stays"
        );
        assert_eq!(task.priority, Priority::High, "the priority is JIRA's");
        assert_eq!(task.labels, ["frontend"], "the labels are JIRA's");
    }

    #[test]
    fn jira_status_changes_move_tasks_unless_agent_work_holds_them() {
        let (_dir, tasks) = store();
        let document = import(
            &tasks,
            vec![
                issue("MOZ-1", "One", "", Status::Todo),
                issue("MOZ-2", "Two", "", Status::Todo),
                issue("MOZ-3", "Three", "", Status::InProgress),
            ],
        );
        let (one, two, three) = (
            id(&document, "One"),
            id(&document, "Two"),
            id(&document, "Three"),
        );
        assert_eq!(
            task(&document, &one).jira.as_ref().unwrap().status,
            Some(Status::Todo)
        );
        let busy = HashSet::from([two.clone()]);
        let (document, _) = tasks
            .update(move |d| {
                d.import_jira(
                    vec![
                        issue("MOZ-1", "One", "", Status::InProgress),
                        issue("MOZ-2", "Two", "", Status::Done),
                        issue("MOZ-3", "Three", "", Status::InProgress),
                    ],
                    &busy,
                )
            })
            .unwrap();
        assert_eq!(titles(&document, Status::InProgress), ["Three", "One"]);
        let held = task(&document, &two);
        assert_eq!(held.status, Status::Todo, "agent work keeps its column");
        assert_eq!(
            held.jira.as_ref().unwrap().status,
            Some(Status::Todo),
            "and the change waits for a later import"
        );
        let document = import(&tasks, vec![issue("MOZ-2", "Two", "", Status::Done)]);
        assert_eq!(task(&document, &two).status, Status::Done);

        // A status Mozaik sent to JIRA itself is not a change on the next import.
        let t = three.clone();
        tasks
            .update(move |d| {
                d.move_task(&t, Status::Done, None, None)?;
                d.record_jira_status("MOZ-3", Status::Done);
                Ok(())
            })
            .unwrap();
        let document = import(&tasks, vec![issue("MOZ-3", "Three", "", Status::Done)]);
        let before = task(&document, &three).clone();
        assert_eq!(before.status, Status::Done);
        let document = import(&tasks, vec![issue("MOZ-3", "Three", "", Status::Done)]);
        assert_eq!(task(&document, &three), &before, "an unchanged issue stays");
    }

    #[test]
    fn issues_missing_from_an_import_are_checked_until_done_on_both_sides() {
        let (_dir, tasks) = store();
        let document = import(
            &tasks,
            vec![
                issue("MOZ-1", "Open", "", Status::Todo),
                issue("MOZ-2", "Found", "", Status::Todo),
                issue("MOZ-3", "Settled", "", Status::Done),
            ],
        );
        let found = HashSet::from(["MOZ-2".to_string()]);
        assert_eq!(
            document.jira_keys_to_check("https://jira.example.com", &found),
            ["MOZ-1"]
        );
        assert!(
            document
                .jira_keys_to_check("https://other.example.com", &found)
                .is_empty()
        );
    }

    #[test]
    fn overlong_jira_descriptions_are_cut_with_a_note() {
        let (_dir, tasks) = store();
        let long = "x".repeat(MAX_DESCRIPTION + 10);
        let document = import(&tasks, vec![issue("MOZ-9", "Long", &long, Status::Todo)]);
        let text = &document.tasks[0].description_markdown;
        assert_eq!(text.chars().count(), MAX_DESCRIPTION);
        assert!(text.ends_with("the full text is in JIRA._"));
    }

    #[test]
    fn old_jira_fields_are_ignored_on_load() {
        let (dir, tasks) = store();
        fs::write(
            dir.path().join("tasks.json"),
            br#"{"schemaVersion":1,"revision":1,"lists":[],
            "tasks":[{"id":"t","listId":"inbox","title":"x","descriptionMarkdown":"","status":"todo",
            "priority":"low","orderKey":0,"createdAt":"","updatedAt":"",
            "jira":{"origin":"o","key":"A-1","projectKey":"A","projectName":"A","issueType":"Bug",
            "priority":"High","labels":["l"],"url":"u"}}],
            "preferences":{"selectedListId":"all"}}"#,
        )
        .unwrap();
        let document = tasks.snapshot().unwrap();
        assert_eq!(document.tasks[0].jira.as_ref().unwrap().key, "A-1");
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
}
