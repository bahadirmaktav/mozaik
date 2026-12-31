//! Directory listing, path handling and single-entry actions for the File Manager.
//! Kept free of view concepts so another panel (for example a future project tree) can reuse it.
use crate::files::atomic_write;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Component, MAIN_SEPARATOR_STR, Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::{Emitter, Manager};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub name: String,
    /// `symlink` covers Unix symlinks and Windows symlinks/junctions; it is never recursed into.
    pub kind: &'static str,
    pub target_kind: Option<&'static str>,
    pub hidden: bool,
    pub size: Option<u64>,
    /// Milliseconds since the Unix epoch.
    pub modified: Option<f64>,
    pub broken: bool,
    /// The OS name is not valid Unicode. It is displayed lossily and never operated on,
    /// because the lossy string would name a different (or no) file.
    pub unsupported: bool,
}
#[derive(Debug, Serialize)]
pub struct Crumb {
    pub name: String,
    pub path: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub directory: String,
    pub parent: Option<String>,
    pub crumbs: Vec<Crumb>,
    pub separator: &'static str,
    pub entries: Vec<Entry>,
    /// Entries that disappeared or could not be read while listing.
    pub unreadable: usize,
    /// Set when the requested folder is gone and an existing ancestor is shown instead.
    pub fallback_from: Option<String>,
}

pub fn home() -> Result<PathBuf, String> {
    std::env::home_dir()
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "Could not determine the home directory".into())
}
/// Lexical normalization: removes `.` and `..` without resolving symlinks, so a path the
/// user chose through a link keeps its identity (like a shell's logical `cd`).
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => (),
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}
/// Accepts absolute paths, `~`-prefixed home paths and bare Windows drive letters.
pub fn resolve(input: &str) -> Result<PathBuf, String> {
    if input.is_empty() || input.contains('\0') {
        return Err("Enter a folder path".into());
    }
    // A remote target's files change only through its agent (decision 058).
    if crate::remote::location(input).is_some() {
        return Err(crate::ide::project::NOT_REMOTE.into());
    }
    let path = if input == "~" {
        home()?
    } else if let Some(rest) = input
        .strip_prefix("~/")
        .or_else(|| input.strip_prefix(if cfg!(windows) { "~\\" } else { "~/" }))
    {
        home()?.join(rest)
    } else if cfg!(windows)
        && input.len() == 2
        && input.ends_with(':')
        && input.as_bytes()[0].is_ascii_alphabetic()
    {
        PathBuf::from(format!("{input}\\"))
    } else {
        PathBuf::from(input)
    };
    if !path.is_absolute() {
        return Err(format!("“{input}” is not a full path"));
    }
    Ok(normalize(&path))
}
/// A path as the user reads and types it. Windows' canonical form (`\\?\C:\…`, `\\?\UNC\…`) is
/// shown without its `\\?\` prefix, as Explorer and VS Code show it.
pub fn display(path: &Path) -> String {
    plain_text(&path.to_string_lossy())
}
pub fn plain_text(text: &str) -> String {
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_owned(),
        _ => text.to_owned(),
    }
}
fn crumbs(path: &Path) -> Vec<Crumb> {
    let mut current = PathBuf::new();
    let mut result: Vec<Crumb> = Vec::new();
    for component in path.components() {
        current.push(component.as_os_str());
        match component {
            // A Windows prefix and its root separator form one crumb ("C:").
            Component::RootDir if !result.is_empty() => {
                result.last_mut().unwrap().path = display(&current);
            }
            Component::Prefix(prefix) => result.push(Crumb {
                name: prefix.as_os_str().to_string_lossy().into_owned(),
                path: display(&current),
            }),
            _ => result.push(Crumb {
                name: if component == Component::RootDir {
                    MAIN_SEPARATOR_STR.into()
                } else {
                    component.as_os_str().to_string_lossy().into_owned()
                },
                path: display(&current),
            }),
        }
    }
    result
}
fn millis(metadata: &fs::Metadata) -> Option<f64> {
    metadata
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as f64)
}
#[cfg(windows)]
fn hidden(_name: &str, metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN != 0
}
#[cfg(not(windows))]
fn hidden(name: &str, _metadata: &fs::Metadata) -> bool {
    name.starts_with('.')
}
fn kind(file_type: fs::FileType) -> &'static str {
    if file_type.is_symlink() {
        "symlink"
    } else if file_type.is_dir() {
        "directory"
    } else if file_type.is_file() {
        "file"
    } else {
        "other"
    }
}
pub fn entry(path: &Path) -> io::Result<Entry> {
    let own = fs::symlink_metadata(path)?;
    let os_name = path.file_name().unwrap_or(path.as_os_str());
    let name = os_name.to_string_lossy().into_owned();
    let kind = kind(own.file_type());
    // Links show their target's size and date; a loop or missing target is "broken".
    let (target_kind, broken, shown) = if kind == "symlink" {
        match fs::metadata(path) {
            Ok(target) => (
                Some(if target.is_dir() { "directory" } else { "file" }),
                false,
                target,
            ),
            Err(_) => (Some("unknown"), true, own.clone()),
        }
    } else {
        (None, false, own.clone())
    };
    Ok(Entry {
        path: display(path),
        hidden: hidden(&name, &own),
        unsupported: os_name.to_str().is_none(),
        name,
        kind,
        target_kind,
        size: (shown.is_file() && !broken).then_some(shown.len()),
        modified: millis(&shown),
        broken,
    })
}
fn read_error(path: &Path, error: io::Error) -> String {
    match error.kind() {
        io::ErrorKind::NotFound => format!("{} does not exist", display(path)),
        io::ErrorKind::PermissionDenied => {
            format!("You do not have permission to open {}", display(path))
        }
        io::ErrorKind::NotADirectory => format!("{} is not a folder", display(path)),
        _ => format!("Cannot open {}: {error}", display(path)),
    }
}
pub fn list(directory: &Path) -> Result<Listing, String> {
    let metadata = fs::metadata(directory).map_err(|e| read_error(directory, e))?;
    if !metadata.is_dir() {
        return Err(format!("{} is not a folder", display(directory)));
    }
    let mut entries = Vec::new();
    let mut unreadable = 0;
    for item in fs::read_dir(directory).map_err(|e| read_error(directory, e))? {
        match item.and_then(|item| entry(&item.path())) {
            Ok(entry) => entries.push(entry),
            Err(_) => unreadable += 1,
        }
    }
    Ok(Listing {
        directory: display(directory),
        parent: directory.parent().map(display),
        crumbs: crumbs(directory),
        separator: MAIN_SEPARATOR_STR,
        entries,
        unreadable,
        fallback_from: None,
    })
}
/// The closest existing folder at or above `path`, or home when the whole chain is gone.
fn nearest(path: &Path) -> Result<PathBuf, String> {
    let mut candidate = Some(path);
    while let Some(dir) = candidate {
        if dir.is_dir() {
            return Ok(dir.to_path_buf());
        }
        candidate = dir.parent();
    }
    home()
}
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

/// Reads one directory without recursion. `None` is the start folder of the settings, else
/// the home directory. With `fallback`, a folder that no longer exists is replaced by its
/// closest existing ancestor.
#[tauri::command]
pub async fn read_directory(
    app: tauri::AppHandle,
    path: Option<String>,
    fallback: bool,
) -> Result<Listing, String> {
    blocking(move || {
        let requested = match path {
            Some(path) if crate::remote::location(&path).is_some() => {
                return crate::remote::files::listing(&path, fallback);
            }
            Some(path) => resolve(&path)?,
            None => {
                match crate::preferences::start_folder(&app, crate::preferences::Start::FileManager)
                {
                    Some(folder) => normalize(&folder),
                    None => home()?,
                }
            }
        };
        if fallback && !requested.is_dir() {
            let shown = nearest(&requested)?;
            let mut listing = list(&shown)?;
            listing.fallback_from = Some(display(&requested));
            return Ok(listing);
        }
        list(&requested)
    })
    .await
}

/// Validates a single new file or folder name for the current platform.
pub fn valid_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() || name == "." || name == ".." {
        return Err("Enter a name".into());
    }
    if name.len() > 255 {
        return Err("The name is too long".into());
    }
    let forbidden: &[char] = if cfg!(windows) {
        &['/', '\\', '<', '>', ':', '"', '|', '?', '*']
    } else {
        &['/']
    };
    if name.chars().any(|c| c == '\0' || c.is_control()) || name.contains(forbidden) {
        return Err(if cfg!(windows) {
            "Names cannot contain control characters or any of \\ / : * ? \" < > |".into()
        } else {
            "Names cannot contain / or control characters".into()
        });
    }
    if cfg!(windows) {
        if name.ends_with(['.', ' ']) {
            return Err("Names cannot end with a dot or a space on Windows".into());
        }
        let stem = name.split('.').next().unwrap_or_default().trim_end();
        let upper = stem.to_ascii_uppercase();
        let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str())
            || ((upper.starts_with("COM") || upper.starts_with("LPT"))
                && upper.len() == 4
                && upper.as_bytes()[3].is_ascii_digit()
                && upper.as_bytes()[3] != b'0');
        if reserved {
            return Err(format!("“{stem}” is a reserved name on Windows"));
        }
    }
    Ok(())
}

/// Paths whose removal would damage the system or the user's account.
pub fn protected(path: &Path) -> Option<String> {
    if path.parent().is_none() {
        return Some(format!("{} is a drive or filesystem root", display(path)));
    }
    if let Ok(home) = home()
        && same_path(&home, path)
    {
        return Some("This is your home folder".into());
    }
    if let Ok(home) = home()
        && starts_with(&home, path)
    {
        return Some(format!("{} contains your home folder", display(path)));
    }
    let system: Vec<PathBuf> = if cfg!(windows) {
        [
            "SystemRoot",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramData",
        ]
        .iter()
        .filter_map(|key| std::env::var_os(key).map(PathBuf::from))
        .collect()
    } else {
        [
            "/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/opt", "/proc", "/root", "/run",
            "/sbin", "/srv", "/sys", "/usr", "/var",
        ]
        .iter()
        .map(PathBuf::from)
        .collect()
    };
    system
        .iter()
        .any(|dir| same_path(dir, path))
        .then(|| format!("{} is a system folder", display(path)))
}
/// Path identity without resolving links. Windows file systems are case-insensitive by default.
pub fn same_path(a: &Path, b: &Path) -> bool {
    identity(a) == identity(b)
}
pub fn identity(path: &Path) -> String {
    let text = display(&normalize(path));
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text
    }
}
pub fn starts_with(path: &Path, base: &Path) -> bool {
    let (path, base) = (normalize(path), normalize(base));
    let mut a = path.components();
    base.components().all(|b| {
        a.next()
            .is_some_and(|c| identity(c.as_ref()) == identity(b.as_ref()))
    })
}

/// Renames without ever replacing an existing destination.
#[cfg(windows)]
pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    // Flags 0: fail if `to` exists, and fail across volumes instead of copying implicitly.
    let ok = unsafe { MoveFileExW(wide(from).as_ptr(), wide(to).as_ptr(), 0) };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
/// Extended-length form so long paths work like they do through `std::fs`.
#[cfg(windows)]
pub fn wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let raw = path.as_os_str();
    let text = raw.to_string_lossy();
    let mut result: Vec<u16> = if text.starts_with(r"\\?\") {
        Vec::new()
    } else if let Some(unc) = text.strip_prefix(r"\\") {
        let mut prefix: Vec<u16> = r"\\?\UNC\".encode_utf16().collect();
        prefix.extend(std::ffi::OsStr::new(unc).encode_wide());
        prefix.push(0);
        return prefix;
    } else {
        r"\\?\".encode_utf16().collect()
    };
    result.extend(raw.encode_wide());
    result.push(0);
    result
}
#[cfg(target_os = "linux")]
pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(from.as_os_str().as_bytes())?;
    let b = CString::new(to.as_os_str().as_bytes())?;
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if !matches!(error.raw_os_error(), Some(libc::EINVAL | libc::ENOSYS)) {
        return Err(error);
    }
    // File systems without RENAME_NOREPLACE: check, then rename (a narrow race remains).
    checked_rename(from, to)
}
#[cfg(all(unix, not(target_os = "linux")))]
pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    checked_rename(from, to)
}
#[cfg(unix)]
fn checked_rename(from: &Path, to: &Path) -> io::Result<()> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(io::Error::from(io::ErrorKind::AlreadyExists));
    }
    fs::rename(from, to)
}

#[tauri::command]
pub async fn create_entry(parent: String, name: String, directory: bool) -> Result<Entry, String> {
    blocking(move || {
        valid_name(&name)?;
        if crate::remote::location(&parent).is_some() {
            return crate::remote::files::create(&parent, &name, directory);
        }
        let parent = resolve(&parent)?;
        let path = parent.join(&name);
        let created = if directory {
            fs::create_dir(&path)
        } else {
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map(|_| ())
        };
        created.map_err(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => format!("An item named “{name}” already exists"),
            io::ErrorKind::PermissionDenied => {
                format!(
                    "You do not have permission to create items in {}",
                    display(&parent)
                )
            }
            _ => format!("Could not create “{name}”: {e}"),
        })?;
        entry(&path).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn rename_entry(path: String, name: String) -> Result<Entry, String> {
    blocking(move || {
        valid_name(&name)?;
        if crate::remote::location(&path).is_some() {
            return crate::remote::files::rename(&path, &name);
        }
        let path = resolve(&path)?;
        if let Some(reason) = protected(&path) {
            return Err(format!("{reason}; it cannot be renamed"));
        }
        let parent = path.parent().ok_or("This item cannot be renamed")?;
        let target = parent.join(&name);
        if target == path {
            return entry(&path).map_err(|e| e.to_string());
        }
        // A case-only change on Windows names the same file, so the no-replace check
        // would always fail; `fs::rename` performs it in place.
        let result = if same_path(&target, &path) {
            fs::rename(&path, &target)
        } else {
            rename_no_replace(&path, &target)
        };
        result.map_err(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => format!("An item named “{name}” already exists"),
            io::ErrorKind::NotFound => format!("{} no longer exists", display(&path)),
            io::ErrorKind::PermissionDenied => "You do not have permission to rename it".into(),
            _ => format!("Could not rename: {e}"),
        })?;
        entry(&target).map_err(|e| e.to_string())
    })
    .await
}

// Opening these through the shell would run a program. Mozaik only executes programs in an
// interactive Terminal session; the File Manager does not launch them.
const PROGRAM_TYPES: &[&str] = &[
    "exe",
    "com",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "msi",
    "msp",
    "scr",
    "pif",
    "cpl",
    "hta",
    "lnk",
    "url",
    "reg",
    "jar",
    "py",
    "pyw",
    "pyz",
    "pyzw",
    "ws",
    "psd1",
    "msc",
    "chm",
    "inf",
    "scf",
    "gadget",
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "appinstaller",
    "diagcab",
    "xbap",
    "settingcontent-ms",
    "library-ms",
    "search-ms",
    "appref-ms",
    "application",
    "desktop",
    "sh",
    "bash",
    "zsh",
    "fish",
    "run",
    "appimage",
];
/// The extension Windows sees in a name, lowercase, and whether the name holds a `:`. Windows
/// drops trailing dots and spaces when it opens a path, so `run.cmd.` runs `run.cmd`, and no
/// listed file has a `:` in its name: that is a stream, or a path made up to get here.
fn shell_extension(path: &Path) -> (String, bool) {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name = if cfg!(windows) {
        name.trim_end_matches(['.', ' '])
    } else {
        name.as_str()
    };
    let extension = Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    (extension, cfg!(windows) && name.contains(':'))
}
pub fn launchable(path: &Path) -> Result<(), String> {
    let (extension, stream) = shell_extension(path);
    if PROGRAM_TYPES.contains(&extension.as_str()) || stream {
        return Err(
            "Mozaik does not run programs or scripts from the File Manager. Use a Terminal to run it."
                .into(),
        );
    }
    Ok(())
}

// The programs a double click in the File Manager starts, as Windows Explorer does
// (`docs/decisions/045-file-manager-programs.md`): applications, installers and consoles.
// Scripts, shortcuts' command lines and files that reach the network stay unstarted.
#[cfg(windows)]
const STARTED_TYPES: &[&str] = &[
    "exe",
    "msi",
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "msc",
];
/// A program the File Manager starts: on Windows by its type, on Linux an ELF file (an
/// AppImage too) with an execute bit. Scripts are text and open in the Text Editor.
#[cfg(windows)]
fn startable(path: &Path, _metadata: &fs::Metadata) -> bool {
    let (extension, stream) = shell_extension(path);
    !stream && STARTED_TYPES.contains(&extension.as_str())
}
#[cfg(unix)]
fn startable(path: &Path, metadata: &fs::Metadata) -> bool {
    use std::{io::Read, os::unix::fs::PermissionsExt};
    if metadata.permissions().mode() & 0o111 == 0 {
        return false;
    }
    let mut magic = [0u8; 4];
    fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .is_ok()
        && magic == *b"\x7fELF"
}
/// Starts the program in its own folder through the shell, which asks for elevation when the
/// program needs it and shows Windows' own warnings (SmartScreen, a downloaded file's mark).
/// No arguments are passed and nothing waits for it.
#[cfg(windows)]
fn start(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW,
    };
    let text = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
    let file = text(path.as_os_str());
    let folder = text(path.parent().unwrap_or(path).as_os_str());
    let verb = text(std::ffi::OsStr::new("open"));
    // SAFETY: a plain C struct; every pointer set below outlives the call.
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpDirectory = folder.as_ptr();
    info.nShow = 1; // SW_SHOWNORMAL
    // SAFETY: `info` is initialized and its strings are NUL-terminated.
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let error = io::Error::last_os_error();
        // ERROR_CANCELLED: the user declined the elevation prompt.
        if error.raw_os_error() == Some(1223) {
            return Ok(());
        }
        return Err(format!("{} could not be started: {error}", display(path)));
    }
    Ok(())
}
#[cfg(unix)]
fn start(path: &Path) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let mut command = Command::new(path);
    command
        .current_dir(path.parent().unwrap_or(path))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // Its own process group, so it outlives Mozaik and gets none of its signals.
        .process_group(0);
    let mut child = command
        .spawn()
        .map_err(|e| format!("{} could not be started: {e}", display(path)))?;
    // Reap it when it exits rather than leave a zombie while Mozaik runs.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}
/// A double click in the File Manager on a program (`startable`): starts it and answers true.
/// Any other file answers false, and nothing is done: the caller opens it as a file.
#[tauri::command]
pub async fn launch_entry(path: String) -> Result<bool, String> {
    blocking(move || {
        let path = resolve(&path)?;
        let metadata = fs::metadata(&path).map_err(|e| read_error(&path, e))?;
        if !metadata.is_file() || !startable(&path, &metadata) {
            return Ok(false);
        }
        start(&path)?;
        Ok(true)
    })
    .await
}
/// Opens a file with the OS default application. Arguments are passed directly
/// (ShellExecuteExW on Windows, xdg-open/gio argument vectors on Linux), never through a shell.
#[tauri::command]
pub async fn open_entry(path: String) -> Result<(), String> {
    blocking(move || {
        let path = resolve(&path)?;
        let metadata = fs::metadata(&path).map_err(|e| read_error(&path, e))?;
        if !metadata.is_file() {
            return Err("Only files can be opened with another application".into());
        }
        launchable(&path)?;
        open::that_detached(&path).map_err(|e| format!("No application could open it: {e}"))
    })
    .await
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub show_hidden: bool,
}
fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("file-manager.json"))
}
#[tauri::command]
pub fn file_manager_settings(app: tauri::AppHandle) -> Result<Settings, String> {
    let path = settings_path(&app)?;
    if !path.exists() {
        return Ok(Settings::default());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|_| "The stored File Manager settings are damaged".into())
}
#[tauri::command]
pub fn set_show_hidden(app: tauri::AppHandle, show: bool) -> Result<(), String> {
    let path = settings_path(&app)?;
    fs::create_dir_all(path.parent().ok_or("Invalid settings directory")?)
        .map_err(|e| e.to_string())?;
    let settings = Settings { show_hidden: show };
    atomic_write(
        &path,
        &serde_json::to_vec(&settings).map_err(|e| e.to_string())?,
    )?;
    let _ = app.emit("file-manager-settings", settings);
    Ok(())
}

#[cfg(test)]
mod tests;
