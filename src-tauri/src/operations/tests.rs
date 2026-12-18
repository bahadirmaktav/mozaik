use super::*;

fn run(
    mode: Mode,
    sources: &[&Path],
    destination: &Path,
    resolutions: HashMap<String, Resolution>,
    discarded: &Mutex<Vec<PathBuf>>,
) -> Report {
    let discard = |p: &Path| {
        // Test double for the Trash: keep the replaced content aside instead of using the OS bin.
        let aside = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::rename(p, &aside).map_err(|e| e.to_string())?;
        discarded.lock().unwrap().push(aside);
        Ok(())
    };
    Transfer {
        mode,
        destination: destination.to_path_buf(),
        resolutions: &resolutions,
        cancel: &AtomicBool::new(false),
        progress: &|_| {},
        discard: &discard,
    }
    .run(&sources.iter().map(|p| display(p)).collect::<Vec<_>>())
    .unwrap()
}
fn tree() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    fs::create_dir_all(a.join("folder").join("nested")).unwrap();
    fs::write(a.join("folder").join("nested").join("deep.txt"), b"deep").unwrap();
    fs::write(a.join("note.txt"), b"new").unwrap();
    fs::create_dir(&b).unwrap();
    fs::write(b.join("note.txt"), b"old").unwrap();
    (dir, a, b)
}

#[test]
fn plan_reports_conflicts_and_rejects_cycles() {
    let (_dir, a, b) = tree();
    let sources = [display(&a.join("note.txt")), display(&a.join("folder"))];
    let plan = plan(&sources, &display(&b), Mode::Copy).unwrap();
    assert_eq!(plan.conflicts.len(), 1);
    assert_eq!(plan.conflicts[0].name, "note.txt");
    assert!(!plan.conflicts[0].same);
    let nested = display(&a.join("folder").join("nested"));
    for mode in [Mode::Copy, Mode::Move] {
        assert!(super::plan(&[display(&a.join("folder"))], &nested, mode).is_err());
        assert!(super::plan(&[display(&a)], &display(&a), mode).is_err());
    }
    let same = super::plan(&[display(&a.join("note.txt"))], &display(&a), Mode::Copy).unwrap();
    assert!(same.conflicts[0].same);
}
#[test]
fn unresolved_conflicts_and_skip_never_overwrite() {
    let (_dir, a, b) = tree();
    let discarded = Mutex::new(vec![]);
    let report = run(
        Mode::Copy,
        &[&a.join("note.txt")],
        &b,
        HashMap::new(),
        &discarded,
    );
    assert_eq!(report.failed.len(), 1);
    let skip = HashMap::from([(display(&a.join("note.txt")), Resolution::Skip)]);
    let report = run(Mode::Move, &[&a.join("note.txt")], &b, skip, &discarded);
    assert_eq!(report.skipped, 1);
    assert_eq!(fs::read(b.join("note.txt")).unwrap(), b"old");
    assert!(a.join("note.txt").exists());
    assert!(discarded.lock().unwrap().is_empty());
    assert_eq!(fs::read_dir(&b).unwrap().count(), 1, "no staging leftovers");
}
#[test]
fn keep_both_and_replace_resolve_explicitly() {
    let (_dir, a, b) = tree();
    let discarded = Mutex::new(vec![]);
    let source = a.join("note.txt");
    let both = HashMap::from([(display(&source), Resolution::KeepBoth)]);
    let report = run(Mode::Copy, &[&source], &b, both.clone(), &discarded);
    assert_eq!(report.completed, vec![display(&b.join("note (2).txt"))]);
    run(Mode::Copy, &[&source], &b, both, &discarded);
    assert!(b.join("note (3).txt").exists());
    let replace = HashMap::from([(display(&source), Resolution::Replace)]);
    let report = run(Mode::Move, &[&source], &b, replace, &discarded);
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    assert_eq!(fs::read(b.join("note.txt")).unwrap(), b"new");
    assert!(!source.exists());
    let aside = discarded.lock().unwrap();
    assert_eq!(
        fs::read(&aside[0]).unwrap(),
        b"old",
        "replaced item is recoverable"
    );
}
#[test]
fn copying_into_the_same_folder_keeps_both() {
    let (_dir, a, _b) = tree();
    let source = a.join("folder");
    let both = HashMap::from([(display(&source), Resolution::KeepBoth)]);
    let report = run(Mode::Copy, &[&source], &a, both, &Mutex::new(vec![]));
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    // Undo needs each placed item's source.
    assert_eq!(report.sources, vec![display(&source)]);
    assert_eq!(report.completed, vec![display(&a.join("folder (2)"))]);
    assert!(
        a.join("folder (2)")
            .join("nested")
            .join("deep.txt")
            .exists()
    );
    let replace = HashMap::from([(display(&source), Resolution::Replace)]);
    let report = run(Mode::Copy, &[&source], &a, replace, &Mutex::new(vec![]));
    assert_eq!(report.failed.len(), 1);
    assert!(source.join("nested").join("deep.txt").exists());
}
#[test]
fn moves_folders_and_copy_failures_leave_the_source_intact() {
    let (_dir, a, b) = tree();
    let report = run(
        Mode::Move,
        &[&a.join("folder")],
        &b,
        HashMap::new(),
        &Mutex::new(vec![]),
    );
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    assert!(b.join("folder").join("nested").join("deep.txt").exists());
    assert!(!a.join("folder").exists());
    // Cross-volume moves copy into staging first; an interrupted copy is cleaned up
    // and the source stays where it was.
    let before = fs::read_dir(&a).unwrap().count();
    let mut copier = Copier {
        cancel: &AtomicBool::new(true),
        progress: &|_| {},
        files: 0,
        last: Instant::now(),
    };
    let transfer = Transfer {
        mode: Mode::Copy,
        destination: a.clone(),
        resolutions: &HashMap::new(),
        cancel: &AtomicBool::new(false),
        progress: &|_| {},
        discard: &|_| Ok(()),
    };
    let item = Item {
        source: b.join("folder"),
        name: "folder".into(),
        directory: true,
    };
    assert_eq!(transfer.stage(&item, &mut copier).err().unwrap(), CANCELLED);
    assert_eq!(fs::read_dir(&a).unwrap().count(), before);
    assert!(b.join("folder").join("nested").join("deep.txt").exists());
}
#[test]
fn missing_sources_and_protected_paths_are_refused() {
    let (_dir, a, b) = tree();
    assert!(plan(&[display(&a.join("gone"))], &display(&b), Mode::Copy).is_err());
    let home = crate::directory::home().unwrap();
    let failed = delete_each(&[display(&home)], |_| panic!("must not delete home"));
    assert_eq!(failed.len(), 1);
    let failed = delete_each(&[display(&b.join("note.txt"))], |p| {
        remove(p).map_err(|e| e.to_string())
    });
    assert!(failed.is_empty());
    assert!(!b.join("note.txt").exists());
}
#[cfg(unix)]
#[test]
fn copies_recreate_links_instead_of_following_them() {
    let (_dir, a, b) = tree();
    std::os::unix::fs::symlink(&b, a.join("folder").join("link-to-b")).unwrap();
    let report = run(
        Mode::Copy,
        &[&a.join("folder")],
        &b,
        HashMap::new(),
        &Mutex::new(vec![]),
    );
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    let copied = b.join("folder").join("link-to-b");
    assert!(fs::symlink_metadata(&copied).unwrap().is_symlink());
    assert_eq!(fs::read_link(copied).unwrap(), b);
}
