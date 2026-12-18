//! An agent's folders: repositories, worktrees and branches.
use super::*;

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
pub(super) fn repository_root(repository: &str) -> Result<PathBuf, String> {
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
    pub(super) remote: Vec<String>,
    /// Local branches checked out in one of the repository's worktrees (its own folder
    /// included): Git refuses a second checkout of them.
    pub(super) checked_out: Vec<String>,
}

/// The branches in `git worktree list --porcelain`, each with its worktree's folder.
pub(super) fn worktree_branches(porcelain: &str) -> Vec<(String, String)> {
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

pub(super) fn checked_out(repository: &Path) -> Result<Vec<(String, String)>, String> {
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
pub(super) fn branch_names(refs: &str) -> (Vec<String>, Vec<String>) {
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
        app.state::<Sessions>().folders(),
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
pub(super) fn recent_repositories(
    folders: &[PathBuf],
    mut sessions: Vec<Session>,
    ide: Vec<String>,
) -> Vec<String> {
    sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let used = sessions
        .into_iter()
        .filter_map(|session| match session.workspace {
            Workspace::Local(workspace) => Some(workspace.repository),
            Workspace::Remote(_) | Workspace::Folder(_) => None,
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

pub(super) fn git<const N: usize>(directory: &Path, args: [&str; N]) -> Result<Output, String> {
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

pub(super) fn text(output: &Output) -> Result<String, String> {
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
