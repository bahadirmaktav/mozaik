use super::*;

#[test]
fn paths_normalize_lexically_and_require_absolute_input() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    assert_eq!(
        resolve(&display(&base.join("a").join("..").join(".").join("b"))).unwrap(),
        base.join("b")
    );
    assert!(resolve("relative").is_err());
    assert!(resolve("").is_err());
    assert_eq!(resolve("~").unwrap(), home().unwrap());
    #[cfg(windows)]
    assert_eq!(resolve("c:").unwrap(), PathBuf::from("c:\\"));
}
#[test]
fn listing_marks_hidden_entries_and_never_sizes_directories() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("folder")).unwrap();
    fs::write(dir.path().join("folder").join("inner.txt"), b"12345").unwrap();
    fs::write(dir.path().join("note.txt"), b"abc").unwrap();
    fs::write(dir.path().join(".dotfile"), b"").unwrap();
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, SetFileAttributesW};
        let path = dir.path().join("secret.txt");
        fs::write(&path, b"").unwrap();
        assert_ne!(
            unsafe { SetFileAttributesW(wide(&path).as_ptr(), FILE_ATTRIBUTE_HIDDEN) },
            0
        );
    }
    let listing = list(dir.path()).unwrap();
    let find = |name: &str| listing.entries.iter().find(|e| e.name == name).unwrap();
    assert_eq!(find("folder").kind, "directory");
    assert_eq!(find("folder").size, None);
    assert_eq!(find("note.txt").size, Some(3));
    assert!(find("note.txt").modified.is_some());
    assert!(!find("note.txt").hidden);
    assert_eq!(find(".dotfile").hidden, cfg!(unix));
    #[cfg(windows)]
    assert!(find("secret.txt").hidden);
    assert_eq!(listing.entries.len(), if cfg!(windows) { 4 } else { 3 });
    assert_eq!(
        listing.crumbs.last().unwrap().path,
        display(dir.path()),
        "the last crumb is the listed folder"
    );
}
#[cfg(unix)]
#[test]
fn links_are_marked_and_loops_or_missing_targets_are_broken() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("real")).unwrap();
    symlink(dir.path().join("real"), dir.path().join("to-real")).unwrap();
    symlink(dir.path().join("missing"), dir.path().join("dangling")).unwrap();
    symlink(dir.path().join("loop-b"), dir.path().join("loop-a")).unwrap();
    symlink(dir.path().join("loop-a"), dir.path().join("loop-b")).unwrap();
    let listing = list(dir.path()).unwrap();
    let find = |name: &str| listing.entries.iter().find(|e| e.name == name).unwrap();
    assert_eq!(find("to-real").kind, "symlink");
    assert_eq!(find("to-real").target_kind, Some("directory"));
    assert!(!find("to-real").broken);
    assert!(find("dangling").broken);
    assert!(find("loop-a").broken);
    assert!(list(&dir.path().join("loop-a")).is_err());
}
#[cfg(target_os = "linux")]
#[test]
fn names_outside_unicode_are_listed_but_flagged() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join(OsStr::from_bytes(b"bad\xffname")), b"").unwrap();
    let listing = list(dir.path()).unwrap();
    assert!(listing.entries[0].unsupported);
}
#[test]
fn fallback_shows_the_nearest_existing_ancestor() {
    let dir = tempfile::tempdir().unwrap();
    let gone = dir.path().join("gone").join("deeper");
    assert!(list(&gone).is_err());
    assert_eq!(nearest(&gone).unwrap(), dir.path());
}
#[test]
fn invalid_and_reserved_names_are_rejected() {
    for name in ["", " ", ".", "..", "a/b", "a\0b"] {
        assert!(valid_name(name).is_err(), "{name:?}");
    }
    assert!(valid_name("report (2).txt").is_ok());
    #[cfg(windows)]
    for name in ["CON", "nul.txt", "COM1", "a:b", "trailing.", "x?"] {
        assert!(valid_name(name).is_err(), "{name:?}");
    }
}
#[test]
fn roots_home_and_its_ancestors_are_protected() {
    let home = home().unwrap();
    assert!(protected(&home).is_some());
    assert!(protected(home.parent().unwrap()).is_some());
    let root: PathBuf = home.components().take(2).collect();
    assert!(protected(&root).is_some());
    let dir = tempfile::tempdir().unwrap();
    assert!(protected(&dir.path().join("x")).is_none());
}
#[test]
fn rename_never_replaces_and_programs_are_not_launched() {
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (dir.path().join("a.txt"), dir.path().join("b.txt"));
    fs::write(&a, b"a").unwrap();
    fs::write(&b, b"b").unwrap();
    let error = rename_no_replace(&a, &b).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&b).unwrap(), b"b");
    rename_no_replace(&a, &dir.path().join("c.txt")).unwrap();
    assert!(launchable(Path::new("setup.EXE")).is_err());
    assert!(launchable(Path::new("start.desktop")).is_err());
    assert!(launchable(Path::new("tool.pyw")).is_err());
    assert!(launchable(Path::new("console.msc")).is_err());
    assert!(launchable(Path::new("photo.png")).is_ok());
}
#[cfg(windows)]
#[test]
fn a_program_stays_a_program_however_its_name_is_written() {
    for name in [
        "run.cmd.",
        "run.cmd ",
        "run.cmd. . ",
        "run.CMD..",
        "notes.txt:run.exe",
        "run.exe:notes.txt",
        "run.exe::$DATA",
    ] {
        assert!(launchable(Path::new(name)).is_err(), "{name}");
    }
    assert!(launchable(Path::new("photo.png.")).is_ok());
}
#[test]
fn only_programs_are_started_never_scripts() {
    let dir = tempfile::tempdir().unwrap();
    let file = |name: &str, data: &[u8]| {
        let path = dir.path().join(name);
        fs::write(&path, data).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let metadata = fs::metadata(&path).unwrap();
        startable(&path, &metadata)
    };
    #[cfg(windows)]
    {
        assert!(file("setup.EXE", b"MZ"));
        assert!(file("console.msc", b"<xml/>"));
        assert!(file("package.msi", b""));
        for script in [
            "run.cmd", "run.bat", "run.ps1", "run.vbs", "go.lnk", "site.url",
        ] {
            assert!(!file(script, b"echo"), "{script}");
        }
    }
    #[cfg(unix)]
    {
        assert!(file("tool", b"\x7fELF\x02\x01"));
        assert!(file("App.AppImage", b"\x7fELF\x02\x01"));
        assert!(!file("run.sh", b"#!/bin/sh\necho"));
        assert!(!file("start.desktop", b"[Desktop Entry]"));
    }
    assert!(!file("notes.txt", b"text"));
}

#[test]
fn windows_canonical_paths_are_shown_without_their_prefix() {
    assert_eq!(plain_text(r"\\?\C:\Work\api"), r"C:\Work\api");
    assert_eq!(plain_text(r"\\?\C:\"), r"C:\");
    assert_eq!(plain_text(r"\\?\UNC\server\share\x"), r"\\server\share\x");
    assert_eq!(plain_text(r"\\?\Volume{1234}\x"), r"\\?\Volume{1234}\x");
    assert_eq!(plain_text("/home/me/api"), "/home/me/api");
    assert_eq!(display(Path::new(r"\\?\D:\a")), r"D:\a");
}
