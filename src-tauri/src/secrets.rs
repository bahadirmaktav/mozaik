//! The tokens the user gave GitLab, JIRA and SonarQube connections, in `credentials.json` in
//! the app config folder (`docs/decisions/037-tokens-in-app-config.md`). Only Rust reads the
//! file; a token goes to the server it was entered for and never to the renderer. The file is
//! replaced atomically and on Unix stays readable by its owner only (0600).

use crate::files::atomic_write;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, OnceLock, PoisonError},
};

/// Service → server origin (or URL) → token.
type Tokens = BTreeMap<String, BTreeMap<String, String>>;

static FILE: OnceLock<PathBuf> = OnceLock::new();
static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Called once at start with the app config folder.
pub fn init(config_dir: &Path) {
    let _ = FILE.set(config_dir.join("credentials.json"));
}

fn file() -> Result<&'static Path, String> {
    FILE.get()
        .map(PathBuf::as_path)
        .ok_or_else(|| "The token file is not ready".into())
}

fn read(path: &Path) -> Result<Tokens, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| {
            format!(
                "The token file is damaged and was left unchanged: {}",
                path.display()
            )
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Tokens::new()),
        Err(error) => Err(format!("The token file could not be read: {error}")),
    }
}

fn write(path: &Path, tokens: &Tokens) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("Invalid config folder")?)
        .map_err(|error| error.to_string())?;
    // The temporary file atomic_write renames into place is created 0600 on Unix and an
    // existing file keeps its bits; set them anyway in case the file was widened.
    atomic_write(
        path,
        &serde_json::to_vec_pretty(tokens).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("The token was not saved: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn get_in(path: &Path, service: &str, key: &str) -> Result<Option<String>, String> {
    let _guard = lock();
    Ok(read(path)?
        .get(service)
        .and_then(|tokens| tokens.get(key))
        .cloned())
}

fn set_in(path: &Path, service: &str, key: &str, token: &str) -> Result<(), String> {
    let _guard = lock();
    let mut tokens = read(path)?;
    tokens
        .entry(service.to_owned())
        .or_default()
        .insert(key.to_owned(), token.to_owned());
    write(path, &tokens)
}

fn remove_in(path: &Path, service: &str, key: &str) -> Result<(), String> {
    let _guard = lock();
    let mut tokens = read(path)?;
    let Some(entries) = tokens.get_mut(service) else {
        return Ok(());
    };
    if entries.remove(key).is_none() {
        return Ok(());
    }
    if entries.is_empty() {
        tokens.remove(service);
    }
    write(path, &tokens)
}

/// The token kept for `key` (a server origin or URL) of `service`.
pub fn get(service: &str, key: &str) -> Result<Option<String>, String> {
    get_in(file()?, service, key)
}

pub fn set(service: &str, key: &str, token: &str) -> Result<(), String> {
    set_in(file()?, service, key, token)
}

pub fn remove(service: &str, key: &str) -> Result<(), String> {
    remove_in(file()?, service, key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_kept_per_service_and_server_and_removed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config").join("credentials.json");
        assert_eq!(get_in(&path, "gitlab", "https://a").unwrap(), None);
        set_in(&path, "gitlab", "https://a", "one").unwrap();
        set_in(&path, "jira", "https://a", "two").unwrap();
        set_in(&path, "gitlab", "https://a", "three").unwrap();
        assert_eq!(
            get_in(&path, "gitlab", "https://a").unwrap().as_deref(),
            Some("three")
        );
        assert_eq!(
            get_in(&path, "jira", "https://a").unwrap().as_deref(),
            Some("two")
        );
        remove_in(&path, "gitlab", "https://a").unwrap();
        remove_in(&path, "gitlab", "https://missing").unwrap();
        assert_eq!(get_in(&path, "gitlab", "https://a").unwrap(), None);
        assert_eq!(
            get_in(&path, "jira", "https://a").unwrap().as_deref(),
            Some("two")
        );
    }

    #[test]
    fn a_damaged_file_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("credentials.json");
        fs::write(&path, b"{ not json").unwrap();
        assert!(get_in(&path, "gitlab", "https://a").is_err());
        assert!(set_in(&path, "gitlab", "https://a", "token").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{ not json");
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("credentials.json");
        set_in(&path, "gitlab", "https://a", "token").unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
}
