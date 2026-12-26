use super::*;

#[test]
fn name_status_records_become_commit_files() {
    let top = Path::new("/repo");
    let files = parse_name_status(b"M\0src/a.cpp\0R087\0old.h\0new.h\0D\0gone.txt\0", |p| {
        crate::directory::display(&top.join(p))
    });
    let shown: Vec<(String, Option<String>, char)> = files
        .into_iter()
        .map(|f| {
            (
                f.path.replace('\\', "/"),
                f.old_path.map(|p| p.replace('\\', "/")),
                f.status,
            )
        })
        .collect();
    assert_eq!(
        shown,
        [
            ("/repo/src/a.cpp".into(), None, 'M'),
            ("/repo/new.h".into(), Some("/repo/old.h".into()), 'R'),
            ("/repo/gone.txt".into(), None, 'D'),
        ]
    );
}

#[test]
fn porcelain_v2_records_become_file_states() {
    let root = Path::new("/repo");
    let output = b"# branch.oid 0123456789abcdef\0# branch.head main\0\
1 .M N... 100644 100644 100644 aaa bbb src/a.cpp\0\
1 A. N... 000000 100644 100644 000 bbb new file.h\0\
2 R. N... 100644 100644 100644 aaa bbb R100 b.cpp\0old.cpp\0\
u UU N... 100644 100644 100644 100644 a b c both.cpp\0\
? build/\0! target/\0";
    let status = parse(root, output);
    assert_eq!(status.branch, "main");
    let states: Vec<(String, char)> = status
        .changes
        .iter()
        .map(|c| (c.path.replace('\\', "/"), c.status))
        .collect();
    assert_eq!(
        states,
        [
            ("/repo/src/a.cpp".into(), 'M'),
            ("/repo/new file.h".into(), 'A'),
            ("/repo/b.cpp".into(), 'R'),
            ("/repo/both.cpp".into(), 'C'),
            ("/repo/build".into(), 'U'),
        ]
    );
    assert_eq!(
        status
            .ignored
            .iter()
            .map(|p| p.replace('\\', "/"))
            .collect::<Vec<_>>(),
        ["/repo/target"]
    );
    let detached = parse(
        root,
        b"# branch.oid 0123456789abcdef\0# branch.head (detached)\0",
    );
    assert_eq!(detached.branch, "detached at 0123456");
}

#[test]
fn status_starts_no_filter_of_the_repositorys_own_config() {
    let dir = tempfile::tempdir().unwrap();
    let top = dir.path().canonicalize().unwrap();
    let top = plain(&top);
    let run = |args: &[&str]| git(&top, args).unwrap();
    if git(&top, &["init", "-q", "-b", "main"]).is_err() {
        eprintln!("git is not installed; skipped");
        return;
    }
    run(&["config", "user.email", "t@example.invalid"]);
    run(&["config", "user.name", "Mozaik test"]);
    std::fs::write(top.join("a.txt"), "one\n").unwrap();
    std::fs::write(top.join(".gitattributes"), "*.txt filter=probe\n").unwrap();
    run(&["add", "-A"]);
    run(&["commit", "-qm", "one"]);
    let marker = top
        .join("filter-ran")
        .display()
        .to_string()
        .replace('\\', "/");
    let clean = format!("sh -c 'echo ran > \"{marker}\"; cat'");
    run(&["config", "filter.probe.clean", &clean]);
    // As git-crypt writes its filter: required, which must not turn into a failed status.
    run(&["config", "filter.probe.required", "true"]);
    // The same length at another time: only then does Git need the filter to compare.
    std::fs::write(top.join("a.txt"), "two\n").unwrap();
    std::fs::File::options()
        .write(true)
        .open(top.join("a.txt"))
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600))
        .unwrap();

    let status = parse(&top, &status_output(&Top::Local(top.clone())).unwrap());
    assert!(!top.join("filter-ran").exists(), "the filter ran");
    assert_eq!(status.changes.len(), 1);
    // Matching a SonarQube analysis compares with a commit the same way.
    let head = String::from_utf8(run(&["rev-parse", "HEAD"])).unwrap();
    let changed = tauri::async_runtime::block_on(git_changed_since(
        crate::directory::display(&top),
        head.trim().to_owned(),
    ))
    .unwrap();
    assert!(!top.join("filter-ran").exists(), "the filter ran for diff");
    assert_eq!(changed.len(), 1);

    // The check is worth something only if plain Git would have run it.
    git(&top, &["status", "--porcelain=v2"]).unwrap();
    assert!(top.join("filter-ran").exists());

    run(&["config", "filter.a=b.clean", "x"]);
    assert!(status_output(&Top::Local(top.clone())).is_err());
}

#[test]
fn status_and_head_text_of_a_real_repository() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let run = |args: &[&str]| git(&root, args);
    if run(&["init", "-q", "-b", "main"]).is_err() {
        eprintln!("git is not installed; skipped");
        return;
    }
    run(&["config", "user.email", "t@example.invalid"]).unwrap();
    run(&["config", "user.name", "Mozaik test"]).unwrap();
    std::fs::write(root.join("a.cpp"), "int a;\r\n").unwrap();
    run(&["add", "a.cpp"]).unwrap();
    run(&["commit", "-q", "-m", "init"]).unwrap();
    std::fs::write(root.join("a.cpp"), "int b;\n").unwrap();
    std::fs::write(root.join("new.cpp"), "x").unwrap();
    std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
    std::fs::create_dir(root.join("build")).unwrap();
    std::fs::write(root.join("build").join("out.o"), "x").unwrap();
    let status = tauri::async_runtime::block_on(git_status(crate::directory::display(&root)))
        .unwrap()
        .unwrap();
    assert_eq!(status.branch, "main");
    // a.cpp, new.cpp and .gitignore; the ignored folder is reported once, apart.
    assert_eq!(status.changes.len(), 3);
    assert_eq!(
        status.ignored,
        [crate::directory::display(&root.join("build"))]
    );
    let head = tauri::async_runtime::block_on(git_head_text(crate::directory::display(
        &root.join("a.cpp"),
    )))
    .unwrap();
    assert_eq!(head.as_deref(), Some("int a;\n"));
    let untracked = tauri::async_runtime::block_on(git_head_text(crate::directory::display(
        &root.join("new.cpp"),
    )))
    .unwrap();
    assert_eq!(untracked, None);
}

#[test]
fn an_analyzed_commit_its_text_and_the_files_changed_since() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let run = |args: &[&str]| git(&root, args);
    if run(&["init", "-q", "-b", "main"]).is_err() {
        eprintln!("git is not installed; skipped");
        return;
    }
    run(&["config", "user.email", "t@example.invalid"]).unwrap();
    run(&["config", "user.name", "Mozaik test"]).unwrap();
    std::fs::write(root.join("a.cpp"), "int a;\n").unwrap();
    std::fs::write(root.join("b.cpp"), "int b;\n").unwrap();
    run(&["add", "-A"]).unwrap();
    run(&["commit", "-q", "-m", "analyzed"]).unwrap();
    let analyzed = String::from_utf8(run(&["rev-parse", "HEAD"]).unwrap())
        .unwrap()
        .trim()
        .to_owned();
    std::fs::write(root.join("a.cpp"), "// new\nint a;\n").unwrap();
    run(&["commit", "-q", "-am", "later"]).unwrap();
    std::fs::write(root.join("b.cpp"), "int c;\n").unwrap();

    let project = crate::directory::display(&root);
    use tauri::async_runtime::block_on as block;
    assert!(block(git_has_commit(project.clone(), analyzed.clone())).unwrap());
    assert!(block(git_has_commit(project.clone(), analyzed[..10].to_owned())).unwrap());
    assert!(!block(git_has_commit(project.clone(), "0123456789abcdef".into())).unwrap());
    // Only commit names: no options, ranges or other revision expressions.
    for bad in ["--all", "HEAD", "HEAD~1", "abc", "abcdef0..abcdef1"] {
        assert!(
            block(git_has_commit(project.clone(), bad.into())).is_err(),
            "{bad}"
        );
    }
    let a = crate::directory::display(&root.join("a.cpp"));
    assert_eq!(
        block(git_revision_text(a, analyzed.clone()))
            .unwrap()
            .as_deref(),
        Some("int a;\n")
    );
    // The graph's view of the later commit: its files and both sides of them.
    let later = String::from_utf8(run(&["rev-parse", "HEAD"]).unwrap())
        .unwrap()
        .trim()
        .to_owned();
    let a_path = crate::directory::display(&root.join("a.cpp"));
    let files = block(git_commit_files(project.clone(), later.clone())).unwrap();
    assert_eq!(
        files,
        [CommitFile {
            path: a_path.clone(),
            old_path: None,
            status: 'M'
        }]
    );
    assert_eq!(
        block(git_commit_files(project.clone(), analyzed.clone()))
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        block(git_commit_text(project.clone(), later, a_path.clone()))
            .unwrap()
            .as_deref(),
        Some("// new\nint a;\n")
    );
    let gone = crate::directory::display(&root.join("gone/x.cpp"));
    assert_eq!(
        block(git_commit_text(project.clone(), analyzed.clone(), gone)).unwrap(),
        None
    );
    let outside = crate::directory::display(&root.join("../x.cpp"));
    assert!(block(git_commit_text(project.clone(), analyzed.clone(), outside)).is_err());
    let mut changed = block(git_changed_since(project, analyzed)).unwrap();
    changed.sort();
    assert_eq!(
        changed,
        [
            crate::directory::display(&root.join("a.cpp")),
            crate::directory::display(&root.join("b.cpp"))
        ]
    );
}

#[test]
fn stage_unstage_and_discard_chosen_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let run = |args: &[&str]| git(&root, args);
    if run(&["init", "-q", "-b", "main"]).is_err() {
        eprintln!("git is not installed; skipped");
        return;
    }
    run(&["config", "user.email", "t@example.invalid"]).unwrap();
    run(&["config", "user.name", "Mozaik test"]).unwrap();
    let file = |name: &str| crate::directory::display(&root.join(name));
    let project = crate::directory::display(&root);
    let status = || {
        tauri::async_runtime::block_on(git_status(project.clone()))
            .unwrap()
            .unwrap()
            .changes
            .into_iter()
            .map(|c| {
                (
                    c.path.rsplit(['/', '\\']).next().unwrap().to_owned(),
                    c.staged,
                    c.unstaged,
                )
            })
            .collect::<Vec<_>>()
    };
    // Before the first commit: unstaging uses the index alone.
    std::fs::write(root.join("[a].cpp"), "int a;\n").unwrap();
    tauri::async_runtime::block_on(git_stage(project.clone(), vec![file("[a].cpp")])).unwrap();
    assert_eq!(status(), [("[a].cpp".into(), Some('A'), None)]);
    tauri::async_runtime::block_on(git_unstage(project.clone(), vec![file("[a].cpp")])).unwrap();
    assert_eq!(status(), [("[a].cpp".into(), None, Some('U'))]);
    run(&["add", "-A"]).unwrap();
    run(&["commit", "-q", "-m", "init"]).unwrap();

    std::fs::write(root.join("[a].cpp"), "int b;\n").unwrap();
    tauri::async_runtime::block_on(git_stage(project.clone(), vec![file("[a].cpp")])).unwrap();
    std::fs::write(root.join("[a].cpp"), "int c;\n").unwrap();
    assert_eq!(status(), [("[a].cpp".into(), Some('M'), Some('M'))]);
    assert_eq!(
        tauri::async_runtime::block_on(git_index_text(file("[a].cpp")))
            .unwrap()
            .as_deref(),
        Some("int b;\n")
    );
    // Discard brings back the staged text; unstage then leaves the file changed.
    tauri::async_runtime::block_on(git_discard(project.clone(), vec![file("[a].cpp")])).unwrap();
    assert_eq!(
        std::fs::read_to_string(root.join("[a].cpp"))
            .unwrap()
            .replace("\r\n", "\n"),
        "int b;\n"
    );
    tauri::async_runtime::block_on(git_unstage(project.clone(), vec![file("[a].cpp")])).unwrap();
    assert_eq!(status(), [("[a].cpp".into(), None, Some('M'))]);
    // Deleted files stage too; paths outside the repository are refused.
    std::fs::remove_file(root.join("[a].cpp")).unwrap();
    tauri::async_runtime::block_on(git_stage(project.clone(), vec![file("[a].cpp")])).unwrap();
    assert_eq!(status(), [("[a].cpp".into(), Some('D'), None)]);
    let outside = dir.path().parent().unwrap().join("x.cpp");
    assert!(
        tauri::async_runtime::block_on(git_stage(
            project.clone(),
            vec![crate::directory::display(&outside)]
        ))
        .is_err()
    );
}
