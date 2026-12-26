//! The byte-level rules every Mozaik save keeps, shared by the application and its remote
//! agent (decision 058): bounded reads, content revisions, revision-checked atomic replace and
//! cooperating-writer locks. Text decoding stays in the application.
pub mod search;

use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

/// Allocation safety limit, not a performance promise. Lower-cost editor mode is separate.
pub const MAX_BYTES: u64 = 64 * 1024 * 1024;

pub const CHANGED_ON_DISK: &str = "The file changed or disappeared on disk. Reload it or use Save As; your edits are still in memory.";

/// A file's revision: the SHA-256 of its bytes.
pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// A regular file's bytes, refused past [`MAX_BYTES`].
pub fn bytes(path: &Path) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|e| format!("Cannot open file: {e}"))?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("Only regular files can be opened".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("File exceeds the 64 MiB allocation safety limit".into());
    }
    Ok(bytes)
}

/// Writes through a temporary file in the same folder, synced, with the replaced file's
/// permissions, then renames it over `path`. A failure leaves the original intact.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("File must have a parent directory")?;
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = tempfile::Builder::new();
    // A new file gets the mode any editor gives it (0666 less the umask), not the temporary
    // file's private 0600; a replaced file keeps its own below.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut temp = builder
        .tempfile_in(parent)
        .map_err(|e| format!("Cannot create save file: {e}"))?;
    if let Ok(metadata) = fs::metadata(path) {
        if metadata.permissions().readonly() {
            return Err("File is read-only; use Save As".into());
        }
        temp.as_file()
            .set_permissions(metadata.permissions())
            .map_err(|e| e.to_string())?;
    }
    temp.write_all(bytes)
        .map_err(|e| format!("Write failed; original file is intact: {e}"))?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path)
        .map_err(|e| format!("Replace failed; original file is intact: {}", e.error))?;
    #[cfg(unix)]
    fs::File::open(parent)
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("Saved, but directory synchronization failed: {e}"))?;
    Ok(())
}

/// Holds the cooperating-writer lock of `path` until dropped. The lock file lives in
/// `directory` (the app's local data), keyed by the path, so the user's folders stay clean.
pub fn lock(directory: &Path, path: &Path) -> Result<fs::File, String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let lock_path = directory.join(format!(
        "{}.lock",
        digest(path.to_string_lossy().as_bytes())
    ));
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_path)
        .map_err(|e| e.to_string())?;
    fs2::FileExt::lock_exclusive(&lock).map_err(|e| e.to_string())?;
    Ok(lock)
}

/// Replaces `path` with `output` only if it still has revision `expected`, or, when
/// `expected` is `None`, only if it does not exist. Mozaik writers serialize on the lock;
/// other writers are caught by the revision read just before the replace.
pub fn replace(
    locks: &Path,
    path: &Path,
    expected: Option<&str>,
    output: &[u8],
) -> Result<(), String> {
    path.parent().ok_or("Invalid path")?;
    let _lock = lock(locks, path)?;
    match (expected, path.exists()) {
        (Some(revision), true) if digest(&bytes(path)?) == revision => (),
        (None, false) => (),
        _ => return Err(CHANGED_ON_DISK.into()),
    }
    atomic_write(path, output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replace_needs_the_expected_revision_or_a_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let locks = dir.path().join("locks");
        let path = dir.path().join("note.txt");
        replace(&locks, &path, None, b"first").unwrap();
        // A new file never replaces one that appeared meanwhile.
        assert_eq!(
            replace(&locks, &path, None, b"other"),
            Err(CHANGED_ON_DISK.into())
        );
        let revision = digest(b"first");
        fs::write(&path, b"external").unwrap();
        assert!(replace(&locks, &path, Some(&revision), b"second").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"external");
        replace(&locks, &path, Some(&digest(b"external")), b"second").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"second");
        fs::remove_file(&path).unwrap();
        assert!(replace(&locks, &path, Some(&digest(b"second")), b"third").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn atomic_write_leaves_only_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        atomic_write(&path, b"one").unwrap();
        atomic_write(&path, b"two").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"two");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn new_files_follow_the_umask_and_replaced_files_keep_their_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let fresh = dir.path().join("new.txt");
        atomic_write(&fresh, b"x").unwrap();
        fs::write(dir.path().join("plain.txt"), b"x").unwrap();
        assert_eq!(mode(&fresh), mode(&dir.path().join("plain.txt")));
        let script = dir.path().join("run.sh");
        fs::write(&script, b"#!/bin/sh").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o750)).unwrap();
        atomic_write(&script, b"#!/bin/sh\n").unwrap();
        assert_eq!(mode(&script), 0o750);
    }

    #[test]
    fn bytes_refuses_folders() {
        let dir = tempfile::tempdir().unwrap();
        assert!(bytes(dir.path()).is_err());
    }
}
