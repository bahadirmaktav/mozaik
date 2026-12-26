use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
};

/// Git awareness: the branch, file states and the committed and staged text of a file,
/// plus the Source Control actions the user starts: stage, unstage and discard of chosen
/// files. Only fixed `git` subcommands run, with paths as literal pathspecs.
/// Without the `\\?\` prefix of canonical Windows paths, which external tools may reject.
pub fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}
/// Settings of every Git command, here and on a remote target. A repository's fsmonitor hook
/// is a program; status must not start it.
pub const SETTINGS: [&str; 4] = ["-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
fn git(directory: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let directory = plain(directory);
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(&directory)
        .args(SETTINGS)
        .args(args)
        .current_dir(&directory)
        // Keep `status` from refreshing the index, so nothing in `.git` is written.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command
        .output()
        .map_err(|e| format!("Git is not available: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(output.stdout)
}

/// A repository's top folder: here, or on a remote target (decision 058), where the same
/// commands run through the agent.
enum Top {
    Local(PathBuf),
    Remote {
        target: Arc<crate::remote::Target>,
        id: String,
        path: String,
    },
}
impl Top {
    fn run(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        match self {
            Top::Local(top) => git(top, args),
            Top::Remote { target, path, .. } => crate::remote::git::run(target, path, args),
        }
    }
    fn display(&self) -> String {
        match self {
            Top::Local(top) => crate::directory::display(top),
            Top::Remote { id, path, .. } => crate::remote::address(id, path),
        }
    }
    /// A repository path (with `/`) as the IDE names the file.
    fn file(&self, relative: &str) -> String {
        match self {
            Top::Local(top) => crate::directory::display(&top.join(relative)),
            Top::Remote { id, path, .. } => {
                crate::remote::address(id, &format!("{}/{relative}", path.trim_end_matches('/')))
            }
        }
    }
    /// A file's path in the repository, with `/`. Files may be deleted, so this is checked
    /// lexically: no `..`, inside the top folder, not the folder itself.
    fn relative(&self, file: &str) -> Result<String, String> {
        let relative = match self {
            Top::Local(top) => {
                let path = plain(Path::new(file));
                if path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
                {
                    return Err(format!("{} is not a plain path", path.display()));
                }
                path.strip_prefix(plain(top))
                    .map_err(|_| format!("{} is outside the repository", path.display()))?
                    .to_string_lossy()
                    .replace('\\', "/")
            }
            Top::Remote { id, path, .. } => {
                let at = crate::remote::location(file)
                    .unwrap_or_else(|| Err(format!("{file} is not a remote file")))?;
                if at.target != id || at.path.split('/').any(|part| part == "..") {
                    return Err(format!("{file} is not a plain path in the repository"));
                }
                let base = format!("{}/", path.trim_end_matches('/'));
                at.path
                    .strip_prefix(&base)
                    .ok_or_else(|| format!("{file} is outside the repository"))?
                    .to_owned()
            }
        };
        if relative.is_empty() {
            return Err("The repository itself is not a file".into());
        }
        Ok(relative)
    }
}
/// The repository of a folder (a project, or a file's folder); `None` outside one.
fn top_of(folder: &str) -> Result<Option<Top>, String> {
    if let Some(at) = crate::remote::location(folder) {
        let at = at?;
        let target = crate::remote::target(at.target)?;
        let top = crate::remote::git::toplevel(&target, at.path)?;
        return Ok(top.map(|path| Top::Remote {
            target,
            id: at.target.to_owned(),
            path,
        }));
    }
    toplevel(&crate::ide::project::root(folder)?).map(|top| top.map(Top::Local))
}
/// The folder of a file, which may be gone.
fn folder_of(file: &str) -> Result<String, String> {
    if crate::remote::location(file).is_some() {
        return file
            .rsplit_once('/')
            .map(|(folder, _)| folder.to_owned())
            .ok_or_else(|| "Invalid path".into());
    }
    let parent = Path::new(file).parent().ok_or("Invalid path")?;
    Ok(parent.to_string_lossy().into_owned())
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    path: String,
    /// `M` modified, `A` added, `D` deleted, `R` renamed, `U` untracked, `C` conflicted.
    status: char,
    /// The change in the index (staged), if any.
    staged: Option<char>,
    /// The change in the working tree (not staged), if any; untracked and conflicted files.
    unstaged: Option<char>,
}
#[derive(Serialize, Debug, PartialEq)]
pub struct Status {
    root: String,
    branch: String,
    /// The commit `HEAD` names; `None` before the first commit.
    head: Option<String>,
    changes: Vec<Change>,
    /// Ignored files and folders; a wholly ignored folder is one entry.
    ignored: Vec<String>,
}

/// One side (index or working tree) of a porcelain `XY` state.
fn side(c: char) -> Option<char> {
    match c {
        '.' => None,
        'A' => Some('A'),
        'D' => Some('D'),
        'R' | 'C' => Some('R'),
        _ => Some('M'),
    }
}
fn change(path: String, xy: &str) -> Change {
    let mut sides = xy.chars();
    Change {
        path,
        status: state(xy),
        staged: side(sides.next().unwrap_or('.')),
        unstaged: side(sides.next().unwrap_or('.')),
    }
}
fn state(xy: &str) -> char {
    let (x, y) = (
        xy.chars().next().unwrap_or('.'),
        xy.chars().nth(1).unwrap_or('.'),
    );
    // The working tree state wins: it is what the editor shows.
    match if y != '.' { y } else { x } {
        'A' => 'A',
        'D' => 'D',
        'R' | 'C' => 'R',
        _ => 'M',
    }
}
/// Parses `git status --porcelain=v2 --branch -z`. Paths are relative to the repository root.
/// A local repository's status, as `git_status` reads it.
#[cfg(test)]
fn parse(root: &Path, output: &[u8]) -> Status {
    parse_with(crate::directory::display(root), output, |relative| {
        crate::directory::display(&root.join(relative))
    })
}
fn parse_with(root: String, output: &[u8], path: impl Fn(&str) -> String) -> Status {
    let text = String::from_utf8_lossy(output);
    let mut records = text.split('\0');
    let mut head = None;
    let mut oid = None;
    let mut changes = Vec::new();
    let mut ignored = Vec::new();
    while let Some(record) = records.next() {
        if let Some(value) = record.strip_prefix("# branch.head ") {
            head = Some(value.to_owned());
        } else if let Some(value) = record.strip_prefix("# branch.oid ") {
            oid = Some(value.to_owned());
        } else if let Some(rest) = record.strip_prefix("1 ") {
            let fields: Vec<&str> = rest.splitn(8, ' ').collect();
            if let [xy, .., file] = fields.as_slice() {
                changes.push(change(path(file), xy));
            }
        } else if let Some(rest) = record.strip_prefix("2 ") {
            let fields: Vec<&str> = rest.splitn(9, ' ').collect();
            if let [xy, .., file] = fields.as_slice() {
                changes.push(change(path(file), xy));
            }
            // The original path of a rename follows as its own record.
            records.next();
        } else if let Some(rest) = record.strip_prefix("u ") {
            if let Some(file) = rest.splitn(10, ' ').nth(9) {
                changes.push(Change {
                    path: path(file),
                    status: 'C',
                    staged: None,
                    unstaged: Some('C'),
                });
            }
        } else if let Some(file) = record.strip_prefix("? ") {
            changes.push(Change {
                path: path(file.trim_end_matches('/')),
                status: 'U',
                staged: None,
                unstaged: Some('U'),
            });
        } else if let Some(file) = record.strip_prefix("! ") {
            ignored.push(path(file.trim_end_matches('/')));
        }
    }
    let branch = match head.as_deref() {
        Some("(detached)") | None => match oid {
            Some(ref oid) if oid != "(initial)" => {
                format!("detached at {}", oid.chars().take(7).collect::<String>())
            }
            _ => "no commits".into(),
        },
        Some(name) => name.to_owned(),
    };
    Status {
        root,
        branch,
        head: oid.filter(|oid| oid != "(initial)"),
        changes,
        ignored,
    }
}

fn toplevel(directory: &Path) -> Result<Option<PathBuf>, String> {
    match git(directory, &["rev-parse", "--show-toplevel"]) {
        Ok(output) => {
            let top = String::from_utf8_lossy(&output).trim().to_owned();
            Ok(Some(
                PathBuf::from(top)
                    .canonicalize()
                    .map_err(|e| e.to_string())?,
            ))
        }
        Err(error) if error.starts_with("Git is not available") => Err(error),
        // Not a repository.
        Err(_) => Ok(None),
    }
}

/// `None` outside a repository. Untracked folders are reported as one entry.
fn status_output(top: &Top) -> Result<Vec<u8>, String> {
    let overrides = status_filter_overrides(top)?;
    let mut args: Vec<&str> = overrides.iter().map(String::as_str).collect();
    args.extend([
        "status",
        "--porcelain=v2",
        "--branch",
        "-z",
        "--untracked-files=normal",
        "--ignored=traditional",
        "--ignore-submodules=dirty",
    ]);
    top.run(&args)
}
/// `-c` arguments that turn off the clean filters a repository defines in its own config. They
/// are programs, and `status` starts them for a file whose time changed: a folder from an archive
/// could run anything just by being opened, since Mozaik asks for the status by itself. Filters
/// from the user's global or system config stay. A file with such a filter may show as changed
/// until Git refreshes the index; `add` and `restore` keep the filters, because the user asked for
/// them and git-crypt or LFS would otherwise store the wrong content.
fn status_filter_overrides(top: &Top) -> Result<Vec<String>, String> {
    let output = match top.run(&[
        "config",
        "--show-scope",
        "--includes",
        "-z",
        "--get-regexp",
        r"^filter\..*\.(clean|process)$",
    ]) {
        Ok(output) => output,
        // Exit code 1 with nothing to say: no filter anywhere.
        Err(error) if error.is_empty() => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let text = String::from_utf8_lossy(&output);
    let mut fields = text.split('\0');
    let mut names = Vec::new();
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        if scope == "global" || scope == "system" {
            continue;
        }
        let key = entry.split('\n').next().unwrap_or(entry);
        let Some(name) = key
            .strip_prefix("filter.")
            .and_then(|k| k.rsplit_once('.'))
            .map(|(name, _)| name)
        else {
            continue;
        };
        // `-c` ends a key at its first `=`, so this one could not be turned off.
        if name.contains('=') {
            return Err(format!("This repository's filter {name:?} was not run"));
        }
        if !names.iter().any(|n| n == name) {
            names.push(name.to_owned());
        }
    }
    Ok(names
        .iter()
        .flat_map(|name| {
            [
                format!("filter.{name}.clean="),
                format!("filter.{name}.process="),
                format!("filter.{name}.required=false"),
            ]
        })
        .flat_map(|setting| ["-c".to_owned(), setting])
        .collect())
}
#[tauri::command]
pub async fn git_status(root: String) -> Result<Option<Status>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(top) = top_of(&root)? else {
            return Ok(None);
        };
        let output = status_output(&top)?;
        Ok(Some(parse_with(top.display(), &output, |r| top.file(r))))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Commit {
    hash: String,
    parents: Vec<String>,
    author: String,
    /// Seconds since the Unix epoch.
    date: i64,
    /// Branches, tags and `HEAD` at this commit, as `git log` decorates them.
    refs: Vec<String>,
    subject: String,
}
/// One unit-separated record per commit of the format in `git_log`.
fn parse_log(output: &[u8]) -> Vec<Commit> {
    String::from_utf8_lossy(output)
        .split('\0')
        .filter_map(|record| {
            let mut fields = record.trim_start_matches('\n').splitn(6, '\u{1f}');
            let hash = fields.next().filter(|h| !h.is_empty())?.to_owned();
            let parents = fields.next()?;
            let author = fields.next()?.to_owned();
            let date = fields.next()?.parse().unwrap_or(0);
            let refs = fields.next()?;
            Some(Commit {
                hash,
                parents: parents.split_whitespace().map(str::to_owned).collect(),
                author,
                date,
                refs: refs
                    .split(", ")
                    .filter(|r| !r.is_empty())
                    .map(str::to_owned)
                    .collect(),
                subject: fields.next().unwrap_or_default().to_owned(),
            })
        })
        .collect()
}
/// The history of every branch and tag, newest first with children before parents, for the
/// Source Control graph: `limit` commits after the first `skip`. Reads only. `None` outside a
/// repository.
#[tauri::command]
pub async fn git_log(root: String, skip: u32, limit: u32) -> Result<Option<Vec<Commit>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(top) = top_of(&root)? else {
            return Ok(None);
        };
        let output = top.run(&[
            "log",
            "--all",
            "--topo-order",
            "--no-show-signature",
            "-z",
            "--format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s",
            &format!("--skip={skip}"),
            &format!("--max-count={}", limit.clamp(1, 1000)),
        ])?;
        Ok(Some(parse_log(&output)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The committed (`HEAD`) text of a file, decoded like an opened file. `None` when the
/// file is not in `HEAD` (new or untracked). Filters and textconv are not applied.
#[tauri::command]
pub async fn git_head_text(path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || stored_text(&path, "HEAD:"))
        .await
        .map_err(|e| e.to_string())?
}
/// The staged (index) text of a file; `None` when it is not in the index.
#[tauri::command]
pub async fn git_index_text(path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || stored_text(&path, ":"))
        .await
        .map_err(|e| e.to_string())?
}
fn stored_text(path: &str, revision: &str) -> Result<Option<String>, String> {
    let Some(top) = top_of(&folder_of(path)?)? else {
        return Err("The file is not in a Git repository".into());
    };
    let relative = match &top {
        // A local file's folder is canonical in the repository's spelling.
        Top::Local(_) => {
            let folder = Path::new(path)
                .parent()
                .ok_or("Invalid path")?
                .canonicalize()
                .map_err(|e| e.to_string())?;
            let name = Path::new(path).file_name().ok_or("Invalid path")?;
            top.relative(&folder.join(name).to_string_lossy())?
        }
        Top::Remote { .. } => top.relative(path)?,
    };
    let spec = format!("{revision}{relative}");
    if top.run(&["cat-file", "-e", &spec]).is_err() {
        return Ok(None);
    }
    let bytes = top.run(&["cat-file", "blob", &spec])?;
    crate::files::decode(Path::new(path), &bytes).map(|data| Some(data.text))
}

/// A full or abbreviated commit name, as SonarQube reports the analyzed commit; nothing that
/// Git could read as an option or a revision expression.
fn commit_name(revision: &str) -> Result<&str, String> {
    let ok = (7..=64).contains(&revision.len()) && revision.bytes().all(|b| b.is_ascii_hexdigit());
    ok.then_some(revision)
        .ok_or_else(|| format!("{revision:?} is not a commit"))
}
/// Whether the project's repository has a commit, for matching a SonarQube analysis.
#[tauri::command]
pub async fn git_has_commit(root: String, revision: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let revision = commit_name(&revision)?;
        let Some(top) = top_of(&root)? else {
            return Ok(false);
        };
        Ok(top
            .run(&["cat-file", "-e", &format!("{revision}^{{commit}}")])
            .is_ok())
    })
    .await
    .map_err(|e| e.to_string())?
}
/// The text of a file at a commit; `None` when the file is not in it.
#[tauri::command]
pub async fn git_revision_text(path: String, revision: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let revision = commit_name(&revision)?;
        stored_text(&path, &format!("{revision}:"))
    })
    .await
    .map_err(|e| e.to_string())?
}
/// A file a commit changed, against its first parent, for the Source Control graph.
#[derive(Serialize, Debug, PartialEq)]
pub struct CommitFile {
    path: String,
    /// The name before a rename or copy.
    #[serde(rename = "oldPath")]
    old_path: Option<String>,
    /// `A` added, `M` modified, `D` deleted, `R` renamed, `C` copied, `T` type changed.
    status: char,
}
/// `git diff-tree -z --name-status` records: a status, then one path (two for a rename or
/// copy).
fn parse_name_status(output: &[u8], file: impl Fn(&str) -> String) -> Vec<CommitFile> {
    let text = String::from_utf8_lossy(output);
    let mut fields = text.split('\0').filter(|f| !f.is_empty());
    let mut files = Vec::new();
    while let Some(code) = fields.next() {
        let Some(status) = code.chars().next() else {
            break;
        };
        let Some(first) = fields.next() else { break };
        let (old_path, path) = if matches!(status, 'R' | 'C') {
            let Some(second) = fields.next() else { break };
            (Some(first), second)
        } else {
            (None, first)
        };
        files.push(CommitFile {
            path: file(path),
            old_path: old_path.map(&file),
            status,
        });
    }
    files
}
/// The files a commit changed against its first parent (all of them for a first commit),
/// as VS Code lists them under a commit of its graph. Reads only.
#[tauri::command]
pub async fn git_commit_files(root: String, revision: String) -> Result<Vec<CommitFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let revision = commit_name(&revision)?;
        let top = top_of(&root)?.ok_or("The project is not in a Git repository")?;
        let parent = format!("{revision}^1");
        let mut args = vec![
            "diff-tree",
            "-r",
            "-z",
            "--name-status",
            "-M",
            "--no-ext-diff",
            "--no-textconv",
        ];
        if top
            .run(&["cat-file", "-e", &format!("{parent}^{{commit}}")])
            .is_ok()
        {
            args.extend([parent.as_str(), revision]);
        } else {
            args.extend(["--root", revision]);
        }
        Ok(parse_name_status(&top.run(&args)?, |p| top.file(p)))
    })
    .await
    .map_err(|e| e.to_string())?
}
/// The text of a file of the project's repository at a commit; `None` when the file is not
/// in it. Unlike `git_revision_text` the file need not exist any more: the path is only
/// checked lexically against the repository folder.
#[tauri::command]
pub async fn git_commit_text(
    root: String,
    revision: String,
    path: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let revision = commit_name(&revision)?;
        let (top, specs) = pathspecs(&root, std::slice::from_ref(&path))?;
        let relative = specs[0].trim_start_matches(":(literal)");
        let spec = format!("{revision}:{relative}");
        if top.run(&["cat-file", "-e", &spec]).is_err() {
            return Ok(None);
        }
        let bytes = top.run(&["cat-file", "blob", &spec])?;
        crate::files::decode(Path::new(&path), &bytes).map(|data| Some(data.text))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The tracked files whose working tree text differs from a commit's, as paths. The
/// repository's own clean filters are turned off as for `status`.
#[tauri::command]
pub async fn git_changed_since(root: String, revision: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let revision = commit_name(&revision)?;
        let top = top_of(&root)?.ok_or("The project is not in a Git repository")?;
        let overrides = status_filter_overrides(&top)?;
        let mut args: Vec<&str> = overrides.iter().map(String::as_str).collect();
        args.extend([
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            revision,
            "--",
        ]);
        let output = top.run(&args)?;
        Ok(String::from_utf8_lossy(&output)
            .split('\0')
            .filter(|p| !p.is_empty())
            .map(|p| top.file(p))
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The repository of a project and the given files in it as literal pathspecs (no globs).
/// Files may be deleted, so they are checked lexically against the repository folder.
fn pathspecs(root: &str, paths: &[String]) -> Result<(Top, Vec<String>), String> {
    let top = top_of(root)?.ok_or("The project is not in a Git repository")?;
    if paths.is_empty() {
        return Err("No files were given".into());
    }
    let specs = paths
        .iter()
        .map(|path| Ok(format!(":(literal){}", top.relative(path)?)))
        .collect::<Result<Vec<_>, String>>()?;
    Ok((top, specs))
}
fn with_specs<'a>(args: &[&'a str], specs: &'a [String]) -> Vec<&'a str> {
    let mut all = args.to_vec();
    all.push("--");
    all.extend(specs.iter().map(String::as_str));
    all
}
async fn blocking(
    work: impl FnOnce() -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

/// Stages files (new, changed and deleted ones), as `git add`.
#[tauri::command]
pub async fn git_stage(root: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || {
        let (top, specs) = pathspecs(&root, &paths)?;
        top.run(&with_specs(&["add", "-A"], &specs)).map(|_| ())
    })
    .await
}
/// Takes files out of the index again; their working tree text is kept.
#[tauri::command]
pub async fn git_unstage(root: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || {
        let (top, specs) = pathspecs(&root, &paths)?;
        // Before the first commit there is no HEAD to restore the index from.
        let args: &[&str] = if top.run(&["rev-parse", "--verify", "-q", "HEAD"]).is_ok() {
            &["restore", "--staged"]
        } else {
            &["rm", "--cached", "-r", "-q"]
        };
        top.run(&with_specs(args, &specs)).map(|_| ())
    })
    .await
}
/// Discards the working tree changes of tracked files: they get the staged text back.
/// Untracked files are not touched here; the renderer moves them to the Trash.
#[tauri::command]
pub async fn git_discard(root: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || {
        let (top, specs) = pathspecs(&root, &paths)?;
        top.run(&with_specs(&["restore", "--worktree"], &specs))
            .map(|_| ())
    })
    .await
}

#[cfg(test)]
mod tests;
