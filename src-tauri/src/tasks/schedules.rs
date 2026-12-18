//! Scheduled agent starts (decision 041): the user's Start work, given a time instead of
//! started at once. The start request is kept in `task-schedules.json` in app data and run by
//! the same start commands when its time comes, while Mozaik runs; a time that passed while
//! Mozaik was closed runs at its next start. A start that fails keeps its entry with the
//! error, never retried on its own.
use crate::{
    directory::blocking,
    files::atomic_write,
    tasks::agent_processes::{
        StartFolderRequest, StartLocalRequest, StartRemoteRequest, task_agent_start_folder,
        task_agent_start_local, task_agent_start_remote,
    },
    tasks::agents::Sessions,
    tasks::{Status, Tasks},
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::{Condvar, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};

/// The longest wait between two looks at the clock: a suspended computer's sleep does not
/// count in a timed wait, so a wake-up looks again at least this often.
const LONGEST_WAIT: Duration = Duration::from_secs(30);
/// How far ahead a start may be scheduled.
const LONGEST_AHEAD_MS: u64 = 366 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum ScheduledStart {
    Local { request: StartLocalRequest },
    Remote { request: StartRemoteRequest },
    Folder { request: StartFolderRequest },
}

impl ScheduledStart {
    fn task_id(&self) -> &str {
        match self {
            Self::Local { request } => &request.task_id,
            Self::Remote { request } => &request.task_id,
            Self::Folder { request } => &request.task_id,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub task_id: String,
    /// When to start, in milliseconds since the Unix epoch (UTC).
    pub at: u64,
    pub start: ScheduledStart,
    /// Why the start at that time failed; such an entry waits for the user.
    #[serde(default)]
    pub error: Option<String>,
}

pub struct Schedules {
    directory: PathBuf,
    gate: Mutex<()>,
    /// Woken when the entries change, so the scheduler waits for the new earliest one.
    wake: (Mutex<bool>, Condvar),
}

impl Schedules {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            gate: Mutex::new(()),
            wake: (Mutex::new(false), Condvar::new()),
        }
    }

    fn file(&self) -> PathBuf {
        self.directory.join("task-schedules.json")
    }

    fn load(&self) -> Result<Vec<Schedule>, String> {
        match fs::read(self.file()) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| {
                format!("Scheduled starts are damaged and were left unchanged: {error}")
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(format!("Scheduled starts could not be read: {error}")),
        }
    }

    pub fn list(&self) -> Result<Vec<Schedule>, String> {
        let _guard = self.gate.lock().map_err(|_| "Schedules are unavailable")?;
        self.load()
    }

    /// Read-modify-write under this process's gate and a lock shared with other Mozaik
    /// processes, so one due start is claimed by one of them only.
    fn change<T>(
        &self,
        change: impl FnOnce(&mut Vec<Schedule>) -> Result<T, String>,
    ) -> Result<(T, Vec<Schedule>), String> {
        let _guard = self.gate.lock().map_err(|_| "Schedules are unavailable")?;
        fs::create_dir_all(&self.directory).map_err(|error| error.to_string())?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.directory.join("task-schedules.lock"))
            .map_err(|error| error.to_string())?;
        fs2::FileExt::lock_exclusive(&lock).map_err(|error| error.to_string())?;
        let mut schedules = self.load()?;
        let before = schedules.clone();
        let result = change(&mut schedules)?;
        if schedules != before {
            let bytes = serde_json::to_vec_pretty(&schedules).map_err(|error| error.to_string())?;
            atomic_write(&self.file(), &bytes)
                .map_err(|error| format!("Scheduled starts were not saved: {error}"))?;
            self.notify();
        }
        Ok((result, schedules))
    }

    fn notify(&self) {
        if let Ok(mut woken) = self.wake.0.lock() {
            *woken = true;
            self.wake.1.notify_all();
        }
    }

    /// Takes the due entries out of the file; the caller starts them.
    fn claim_due(&self, now: u64) -> Result<(Vec<Schedule>, Vec<Schedule>), String> {
        self.change(|schedules| {
            let (due, rest): (Vec<_>, Vec<_>) = schedules
                .drain(..)
                .partition(|schedule| schedule.error.is_none() && schedule.at <= now);
            *schedules = rest;
            Ok(due)
        })
    }

    fn next_at(&self) -> Option<u64> {
        self.list()
            .ok()?
            .iter()
            .filter(|schedule| schedule.error.is_none())
            .map(|schedule| schedule.at)
            .min()
    }

    fn wait(&self, timeout: Duration) {
        let Ok(mut woken) = self.wake.0.lock() else {
            return;
        };
        if !*woken {
            woken = match self.wake.1.wait_timeout(woken, timeout) {
                Ok((woken, _)) => woken,
                Err(_) => return,
            };
        }
        *woken = false;
    }
}

pub fn storage(app: &tauri::AppHandle) -> Result<Schedules, String> {
    Ok(Schedules::new(
        app.path()
            .app_data_dir()
            .map_err(|error| error.to_string())?,
    ))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn emit(app: &tauri::AppHandle, schedules: &[Schedule]) {
    let _ = app.emit("task-schedules-changed", schedules);
}

/// What must hold for a task's start now and at its time: the task exists, is not done and
/// has no agent session.
fn check_task(app: &tauri::AppHandle, task_id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(task_id).map_err(|_| "Invalid task ID")?;
    let document = app.state::<Tasks>().snapshot()?;
    let task = document
        .tasks
        .iter()
        .find(|task| task.id == task_id)
        .ok_or("The task no longer exists")?;
    if task.status == Status::Done {
        return Err("The task is done".into());
    }
    if app.state::<Sessions>().load(task_id)?.is_some() {
        return Err("That task already has an agent session".into());
    }
    Ok(())
}

/// Checks what the start would check before anything runs, then keeps the request.
fn schedule(app: &tauri::AppHandle, at: u64, start: ScheduledStart) -> Result<Schedule, String> {
    let now = now_ms();
    if at <= now {
        return Err("Choose a time in the future".into());
    }
    if at > now + LONGEST_AHEAD_MS {
        return Err("Choose a time within a year".into());
    }
    let task_id = start.task_id().to_owned();
    check_task(app, &task_id)?;
    match &start {
        ScheduledStart::Folder { request } => {
            if request.prompt.trim().is_empty() {
                return Err("The agent prompt cannot be empty".into());
            }
        }
        ScheduledStart::Local { request } => {
            if request.prompt.trim().is_empty() {
                return Err("The agent prompt cannot be empty".into());
            }
            crate::tasks::agents::refuse_task_folder(
                &crate::tasks::agents::task_folders(app),
                std::path::Path::new(&request.repository),
            )?;
            crate::tasks::agents::check_distinct_branches(
                &request.base_ref,
                &request.branch,
                crate::tasks::agents::SAME_LOCAL_BRANCH,
            )?;
            if !request.existing_branch {
                crate::preferences::check_task_branch(app, request.branch.trim())?;
            }
        }
        ScheduledStart::Remote { request } => {
            if request.prompt.trim().is_empty() {
                return Err("The agent prompt cannot be empty".into());
            }
            crate::tasks::agents::check_distinct_branches(
                &request.target_branch,
                &request.source_branch,
                crate::tasks::agents::SAME_REMOTE_BRANCH,
            )?;
            crate::preferences::check_task_branch(app, request.source_branch.trim())?;
        }
    }
    let entry = Schedule {
        task_id: task_id.clone(),
        at,
        start,
        error: None,
    };
    let (_, schedules) = app.state::<Schedules>().change(|schedules| {
        // One schedule per task: a new time replaces the one kept.
        schedules.retain(|schedule| schedule.task_id != task_id);
        schedules.push(entry.clone());
        Ok(())
    })?;
    emit(app, &schedules);
    Ok(entry)
}

/// A deleted task's schedule goes with it.
pub fn forget(app: &tauri::AppHandle, task_id: &str) -> Result<(), String> {
    let (removed, schedules) = app.state::<Schedules>().change(|schedules| {
        let count = schedules.len();
        schedules.retain(|schedule| schedule.task_id != task_id);
        Ok(schedules.len() != count)
    })?;
    if removed {
        emit(app, &schedules);
    }
    Ok(())
}

#[tauri::command]
pub async fn task_schedules(app: tauri::AppHandle) -> Result<Vec<Schedule>, String> {
    blocking(move || app.state::<Schedules>().list()).await
}

#[tauri::command]
pub async fn task_schedule_local(
    app: tauri::AppHandle,
    request: StartLocalRequest,
    at: u64,
) -> Result<Schedule, String> {
    blocking(move || schedule(&app, at, ScheduledStart::Local { request })).await
}

#[tauri::command]
pub async fn task_schedule_remote(
    app: tauri::AppHandle,
    request: StartRemoteRequest,
    at: u64,
) -> Result<Schedule, String> {
    blocking(move || schedule(&app, at, ScheduledStart::Remote { request })).await
}

#[tauri::command]
pub async fn task_schedule_folder(
    app: tauri::AppHandle,
    request: StartFolderRequest,
    at: u64,
) -> Result<Schedule, String> {
    blocking(move || schedule(&app, at, ScheduledStart::Folder { request })).await
}

/// Cancels a task's scheduled start, or clears one that failed.
#[tauri::command]
pub async fn task_schedule_cancel(app: tauri::AppHandle, task_id: String) -> Result<(), String> {
    blocking(move || forget(&app, &task_id)).await
}

/// Runs for the whole process: starts each entry when its time has come.
pub fn run(app: tauri::AppHandle) {
    loop {
        match app.state::<Schedules>().claim_due(now_ms()) {
            Ok((due, schedules)) if !due.is_empty() => {
                emit(&app, &schedules);
                for schedule in due {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move { start(app, schedule).await });
                }
            }
            Ok(_) => {}
            Err(error) => eprintln!("Scheduled starts were not read: {error}"),
        }
        let schedules = app.state::<Schedules>();
        let wait = schedules
            .next_at()
            .map(|at| Duration::from_millis(at.saturating_sub(now_ms())))
            .unwrap_or(LONGEST_WAIT)
            .min(LONGEST_WAIT);
        schedules.wait(wait);
    }
}

async fn start(app: tauri::AppHandle, schedule: Schedule) {
    let task_id = schedule.task_id.clone();
    let checked = {
        let app = app.clone();
        let task_id = task_id.clone();
        blocking(move || check_task(&app, &task_id)).await
    };
    let result = match checked {
        // A deleted task's schedule is dropped, not kept as a failure.
        Err(error) if error == "The task no longer exists" => return,
        Err(error) => Err(error),
        Ok(()) => match schedule.start.clone() {
            ScheduledStart::Folder { request } => task_agent_start_folder(app.clone(), request)
                .await
                .map(drop),
            ScheduledStart::Local { request } => {
                task_agent_start_local(app.clone(), request).await.map(drop)
            }
            ScheduledStart::Remote { request } => task_agent_start_remote(app.clone(), request)
                .await
                .map(drop),
        },
    };
    let Err(error) = result else {
        return;
    };
    let failed = Schedule {
        error: Some(error),
        ..schedule
    };
    let kept = blocking({
        let app = app.clone();
        move || {
            app.state::<Schedules>().change(|schedules| {
                // A new time the user chose meanwhile stays.
                if !schedules.iter().any(|item| item.task_id == task_id) {
                    schedules.push(failed);
                }
                Ok(())
            })
        }
    })
    .await;
    match kept {
        Ok((_, schedules)) => emit(&app, &schedules),
        Err(error) => eprintln!("A failed scheduled start was not kept: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(task: &str, at: u64, error: Option<&str>) -> Schedule {
        Schedule {
            task_id: task.into(),
            at,
            start: serde_json::from_value(serde_json::json!({
                "mode": "remote",
                "request": {
                    "taskId": task, "provider": "codex", "projectId": 1,
                    "targetBranch": "main", "sourceBranch": "mozaik/a", "prompt": "Do it"
                }
            }))
            .unwrap(),
            error: error.map(str::to_owned),
        }
    }

    fn store() -> (tempfile::TempDir, Schedules) {
        let folder = tempfile::tempdir().unwrap();
        let schedules = Schedules::new(folder.path().to_path_buf());
        (folder, schedules)
    }

    #[test]
    fn due_entries_are_claimed_once_and_failed_ones_wait() {
        let (_folder, schedules) = store();
        schedules
            .change(|items| {
                items.push(entry("a", 100, None));
                items.push(entry("b", 300, None));
                items.push(entry("c", 50, Some("failed")));
                Ok(())
            })
            .unwrap();
        let (due, rest) = schedules.claim_due(200).unwrap();
        assert_eq!(due.iter().map(|s| &s.task_id).collect::<Vec<_>>(), ["a"]);
        assert_eq!(rest.len(), 2);
        assert!(schedules.claim_due(200).unwrap().0.is_empty());
        assert_eq!(schedules.next_at(), Some(300));
    }

    #[test]
    fn a_damaged_file_is_left_unchanged() {
        let (folder, schedules) = store();
        let file = folder.path().join("task-schedules.json");
        fs::write(&file, "{not json").unwrap();
        assert!(schedules.claim_due(0).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{not json");
    }

    #[test]
    fn requests_round_trip() {
        let schedule = entry("a", 1, None);
        let text = serde_json::to_string(&schedule).unwrap();
        assert_eq!(serde_json::from_str::<Schedule>(&text).unwrap(), schedule);
    }
}
