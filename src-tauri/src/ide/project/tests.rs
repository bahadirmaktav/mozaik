use super::*;

#[test]
fn a_cmake_project_is_created_only_in_an_empty_folder() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("2 my-app");
    fs::create_dir(&root).unwrap();
    fs::create_dir(root.join(".git")).unwrap();
    let written = create_cmake(&root).unwrap();
    assert_eq!(written.len(), 2);
    let lists = fs::read_to_string(root.join("CMakeLists.txt")).unwrap();
    assert!(lists.contains("project(app_2_my_app LANGUAGES CXX)"));
    assert!(lists.contains("add_executable(app_2_my_app main.cpp)"));
    assert!(
        fs::read_to_string(root.join("main.cpp"))
            .unwrap()
            .contains("int main()")
    );
    // Now the folder holds files: nothing is written again.
    fs::write(root.join("main.cpp"), "kept").unwrap();
    assert!(create_cmake(&root).is_err());
    assert_eq!(fs::read_to_string(root.join("main.cpp")).unwrap(), "kept");
    assert_eq!(cmake_name("___"), "app");
    assert_eq!(cmake_name("Demo"), "Demo");
}

#[test]
fn recent_folders_lead_once_and_keep_the_older_file() {
    let old: Recent = serde_json::from_str(r#"{"root":"/a"}"#).unwrap();
    assert_eq!(old.list(), ["/a"]);
    let roots = (0..12).map(|i| format!("/p{i}")).collect::<Vec<_>>();
    let next = remembered(roots, "/p5");
    assert_eq!(next.len(), RECENT_LIMIT);
    assert_eq!(next[0], "/p5");
    assert_eq!(next.iter().filter(|r| *r == "/p5").count(), 1);
    assert_eq!(next[1], "/p0");
    let both: Recent = serde_json::from_str(r#"{"root":"/b","roots":["/b","/c"]}"#).unwrap();
    assert_eq!(both.list(), ["/b", "/c"]);
}

fn query(text: &str) -> Query {
    Query {
        text: text.into(),
        regex: false,
        match_case: false,
        whole_word: false,
        ignored: false,
    }
}

#[test]
fn listing_honours_gitignore_excludes_and_skips_git() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for (path, text) in [
        (".gitignore", "build/\n*.o\n"),
        ("src/main.cpp", "int main() {}\n"),
        ("src/main.o", "x"),
        ("build/out.txt", "x"),
        ("third_party/lib.h", "x"),
        (".git/HEAD", "ref: refs/heads/main\n"),
        (".clang-format", "BasedOnStyle: LLVM\n"),
    ] {
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        fs::write(root.join(path), text).unwrap();
    }
    let listed = files(&root, &["third_party/".into()], false).unwrap();
    assert_eq!(
        listed.files,
        [".clang-format", ".gitignore", "src/main.cpp"]
    );
    assert!(!listed.truncated);
    // What .gitignore leaves out is listed apart; the excluded patterns and .git stay out.
    let ignored = files(&root, &["third_party/".into()], true).unwrap();
    assert_eq!(ignored.files, ["build/out.txt", "src/main.o"]);
}

#[test]
fn search_reports_utf16_columns_and_skips_binary_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::write(root.join("a.cpp"), "// ğüş Value\r\nint value = 1;\r\n").unwrap();
    fs::write(root.join("b.bin"), b"value\0\x01").unwrap();
    let result = search(&root, &query("value"), &[]).unwrap();
    assert_eq!(result.files.len(), 1);
    assert_eq!(result.skipped, 1);
    let found = &result.files[0].matches;
    assert_eq!((found[0].line, found[0].column, found[0].length), (1, 7, 5));
    assert_eq!((found[1].line, found[1].column), (2, 4));
    let mut word = query("Value");
    word.match_case = true;
    word.whole_word = true;
    assert_eq!(search(&root, &word, &[]).unwrap().files[0].matches.len(), 1);
    assert!(search(&root, &query(""), &[]).is_err());
    // What .gitignore leaves out is found only when asked for.
    fs::write(
        root.join(".gitignore"),
        "generated.txt
",
    )
    .unwrap();
    fs::write(
        root.join("generated.txt"),
        "ignoredvalue
",
    )
    .unwrap();
    assert!(
        search(&root, &query("ignoredvalue"), &[])
            .unwrap()
            .files
            .is_empty()
    );
    let mut all = query("ignoredvalue");
    all.ignored = true;
    assert_eq!(search(&root, &all, &[]).unwrap().files.len(), 1);
}

#[test]
fn replace_keeps_encoding_and_refuses_changed_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = root.join("a.cpp");
    fs::write(&path, b"\xef\xbb\xbfint old = old;\r\n").unwrap();
    let mut regex = query(r"(o)ld");
    regex.regex = true;
    assert_eq!(
        replace_text("old\nfold", &regex, "${1}k-$1").unwrap(),
        "ok-o\nfok-o"
    );
    assert_eq!(replace_text("a.b", &query("."), "$0").unwrap(), "a$0b");
    let revision = files::read(&path).unwrap().revision;
    let target = |revision: &str| Target {
        path: display(&path),
        revision: revision.into(),
    };
    let done = replace(&root, &query("old"), "new", &[target(&revision)]).unwrap();
    assert!(done[0].error.is_none(), "{:?}", done[0].error);
    assert_eq!(fs::read(&path).unwrap(), b"\xef\xbb\xbfint new = new;\r\n");
    let stale = replace(&root, &query("new"), "x", &[target(&revision)]).unwrap();
    assert!(stale[0].error.is_some());
    assert_eq!(fs::read(&path).unwrap(), b"\xef\xbb\xbfint new = new;\r\n");
    let outside = tempfile::NamedTempFile::new().unwrap();
    let foreign = Target {
        path: display(outside.path()),
        revision,
    };
    assert!(
        replace(&root, &query("x"), "y", &[foreign]).unwrap()[0]
            .error
            .is_some()
    );
}
