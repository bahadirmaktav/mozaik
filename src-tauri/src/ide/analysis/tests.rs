use super::*;

const FIXES: &str = r#"---
MainSourceFile:  'MAIN'
Diagnostics:
  - DiagnosticName:  modernize-use-nullptr
    DiagnosticMessage:
      Message:         use nullptr
      FilePath:        'MAIN'
      FileOffset:      46
      Replacements:
        - FilePath:        'MAIN'
          Offset:          46
          Length:          4
          ReplacementText: nullptr
    Level:           Warning
    BuildDirectory:  'BUILD'
  - DiagnosticName:  readability-braces-around-statements
    DiagnosticMessage:
      Message:         'statement should be inside braces, it''s safer'
      FilePath:        'MAIN'
      FileOffset:      51
      Replacements:
        - FilePath:        'MAIN'
          Offset:          51
          Length:          0
          ReplacementText: ' {'
        - FilePath:        'MAIN'
          Offset:          61
          Length:          0
          ReplacementText: "\n}"
    Notes:
      - Message:         'see here'
        FilePath:        'MAIN'
        FileOffset:      0
        Replacements:    []
    Level:           Error
    BuildDirectory:  'BUILD'
...
"#;
const SOURCE: &str = "#include <cstddef>\nint f(int *p) {\n  if (p == NULL) return 0;\n  int unused = 1;\n  return *p;\n}\n";

#[test]
fn fixes_yaml_is_read_into_findings_with_protocol_positions() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("a.cpp");
    fs::write(&main, SOURCE).unwrap();
    let yaml = FIXES
        .replace("MAIN", &main.display().to_string().replace('\'', "''"))
        .replace("BUILD", "build");
    let document = parse_yaml(&yaml).unwrap();
    let mut texts = Texts::default();
    let found = findings_from_yaml(&document, &mut texts);
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].rule, "modernize-use-nullptr");
    assert_eq!(
        found[0].position,
        Position {
            line: 2,
            character: 11
        }
    );
    assert_eq!(found[0].fix[0].new_text, "nullptr");
    assert_eq!(
        found[0].fix[0].end,
        Position {
            line: 2,
            character: 15
        }
    );
    assert_eq!(
        found[1].message,
        "statement should be inside braces, it's safer"
    );
    assert_eq!(found[1].severity, 1);
    assert_eq!(found[1].fix[1].new_text, "\n}");
    assert_eq!(found[1].related[0].message, "see here");
    assert_eq!(
        found[1].related[0].position,
        Position {
            line: 0,
            character: 0
        }
    );
    assert_eq!(texts.hashes().len(), 1);
}

#[test]
fn text_output_is_the_fallback_and_counts_utf16_columns() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("b.cpp");
    fs::write(&main, "// ğ\nint x = NULL;\n").unwrap();
    let shown = main.display().to_string();
    let output = format!(
        "1 warning generated.\n{shown}:2:9: warning: use nullptr [modernize-use-nullptr]\n    2 | int x = NULL;\n{shown}:1:6: error: oops\n"
    );
    let found = findings_from_text(&output, &mut Texts::default());
    assert_eq!(found.len(), 2);
    assert_eq!(
        found[0].position,
        Position {
            line: 1,
            character: 8
        }
    );
    assert_eq!(found[0].rule, "modernize-use-nullptr");
    // Byte column 6 follows the two-byte ğ: the fifth UTF-16 unit.
    assert_eq!(
        found[1].position,
        Position {
            line: 0,
            character: 4
        }
    );
    assert_eq!(found[1].rule, "");
    assert_eq!(found[1].severity, 1);
}

#[test]
fn scalars_and_broken_yaml() {
    assert_eq!(unquote(r#""a\tb\\c\"dç""#).unwrap(), "a\tb\\c\"dç");
    assert_eq!(unquote("'it''s'").unwrap(), "it's");
    assert_eq!(unquote("plain text").unwrap(), "plain text");
    assert!(unquote("'open").is_err());
    let folded = parse_yaml("A: 'one\n  two'\nB: x\n").unwrap();
    assert_eq!(folded.str("A"), Some("one two"));
    assert_eq!(folded.str("B"), Some("x"));
    assert!(parse_yaml("A: x\n    B: y\n").is_err());
    assert_eq!(parse_yaml("D: []\n").unwrap().items("D").len(), 0);
}

#[test]
fn database_files_stay_in_the_project_and_out_of_the_build_folder() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let build = root.join("build");
    fs::create_dir_all(&build).unwrap();
    fs::write(root.join("a.cpp"), "").unwrap();
    fs::write(build.join("gen.cpp"), "").unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("o.cpp"), "").unwrap();
    let entries = serde_json::json!([
        {"directory": build, "file": "../a.cpp"},
        {"directory": build, "file": root.join("a.cpp")},
        {"directory": build, "file": "gen.cpp"},
        {"directory": outside.path(), "file": "o.cpp"},
        {"directory": build, "file": "missing.cpp"},
    ]);
    let database = build.join("compile_commands.json");
    fs::write(&database, entries.to_string()).unwrap();
    let files = database_files(&database, &root, &build).unwrap();
    assert_eq!(files, vec![root.join("a.cpp")]);
}

#[test]
fn warning_flags_reach_every_kind_of_database_entry() {
    let text = r#"[
            {"directory":"/b","file":"a.cpp","command":"/usr/bin/g++ -Wno-unused -c a.cpp"},
            {"directory":"/b","file":"b.cpp","command":"\"C:/Program Files/g++.exe\" -c b.cpp"},
            {"directory":"/b","file":"c.cpp","arguments":["clang++","-c","c.cpp"]},
            {"directory":"/b","file":"d.cpp","command":"C:\\VC\\cl.exe /c d.cpp"}
        ]"#;
    let out: serde_json::Value =
        serde_json::from_str(&database_with_flags(text, &["-Wall", "-Wextra"]).unwrap()).unwrap();
    assert_eq!(
        out[0]["command"],
        "/usr/bin/g++ -Wall -Wextra -Wno-unused -c a.cpp"
    );
    assert_eq!(
        out[1]["command"],
        "\"C:/Program Files/g++.exe\" -Wall -Wextra -c b.cpp"
    );
    assert_eq!(
        out[2]["arguments"],
        serde_json::json!(["clang++", "-Wall", "-Wextra", "-c", "c.cpp"])
    );
    // For cl, -Wall would be every warning there is.
    assert_eq!(out[3]["command"], "C:\\VC\\cl.exe -W4 -Wextra /c d.cpp");
    assert!(database_with_flags("{}", &["-Wall"]).is_err());
}
#[test]
fn checks_apply_only_without_the_projects_own_file() {
    let dir = tempfile::tempdir().unwrap();
    let (with, without) = (dir.path().join("a"), dir.path().join("b"));
    fs::create_dir_all(with.join("src")).unwrap();
    fs::create_dir_all(&without).unwrap();
    fs::write(with.join(".clang-tidy"), "Checks: '-*'").unwrap();
    let settings = AnalysisSettings {
        default_checks: "bugprone-*".into(),
        warning_flags: "-Wall".into(),
        ..Default::default()
    };
    assert_eq!(
        tidy_arguments(&settings, &with.join("src/x.cpp"), false),
        ["--extra-arg=-Wall"]
    );
    assert_eq!(
        tidy_arguments(&settings, &without.join("x.cpp"), false),
        ["--checks=bugprone-*", "--extra-arg=-Wall"]
    );
    assert_eq!(
        tidy_arguments(&settings, &without.join("x.cpp"), true),
        ["--checks=bugprone-*", "--extra-arg=-W4"]
    );
}
#[test]
fn settings_only_take_checks_and_warnings() {
    let bad = [
        ("a b", "-Wall"),
        ("a;rm", "-Wall"),
        ("", "--load=evil.dll"),
        ("", "-Wall -o/tmp/x"),
        ("", "-Xclang"),
    ];
    for (default_checks, warning_flags) in bad {
        let settings = AnalysisSettings {
            default_checks: default_checks.into(),
            warning_flags: warning_flags.into(),
            ..Default::default()
        };
        assert!(
            settings.validate().is_err(),
            "{default_checks} {warning_flags}"
        );
    }
    let settings = AnalysisSettings {
        default_checks: "*,-llvmlibc-*,bugprone-*".into(),
        warning_flags: "-Wall -Wno-unused-parameter -Werror=return-type -pedantic".into(),
        ..Default::default()
    };
    assert!(settings.validate().is_ok());
}
#[test]
fn settings_are_validated() {
    let mut settings = AnalysisSettings::default();
    assert!(settings.validate().is_ok());
    assert!(settings.clang_tidy_enabled);
    settings.max_parallel_jobs = 0;
    assert!(settings.validate().is_err());
    let read: AnalysisSettings = serde_json::from_str(r#"{"autoAnalysis": "onSave"}"#).unwrap();
    assert_eq!(read.auto_analysis, AutoAnalysis::OnSave);
    assert_eq!(read.max_parallel_jobs, 2);
}

/// The real program, where it is installed: one file of a small compilation database.
#[test]
fn clang_tidy_reports_a_check_with_its_fix_when_installed() {
    let Some(program) = env::var_os("PATH").and_then(|paths| {
        env::split_paths(&paths)
            .map(|d| d.join(program_name()))
            .find(|p| crate::ide::lsp::executable(p))
    }) else {
        eprintln!("clang-tidy is not on PATH; skipped");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root = crate::ide::git::plain(&root);
    let build = root.join("build");
    fs::create_dir_all(&build).unwrap();
    fs::write(root.join("a.cpp"), SOURCE).unwrap();
    fs::write(
        root.join(".clang-tidy"),
        "Checks: '-*,modernize-use-nullptr'\n",
    )
    .unwrap();
    let entries = serde_json::json!([{
        "directory": build,
        "arguments": ["clang++", "-std=c++17", "-c", root.join("a.cpp")],
        "file": root.join("a.cpp"),
    }]);
    fs::write(build.join("compile_commands.json"), entries.to_string()).unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = events.clone();
    let sink: Arc<dyn Fn(AnalysisEvent) + Send + Sync> =
        Arc::new(move |event| lock(&seen).push(event));
    let (result, cancelled) = analyze(
        &Jobs::default(),
        "main",
        "test",
        &program,
        &build,
        &[],
        &build,
        &root.join("a.cpp"),
        &[],
        &sink,
    )
    .unwrap();
    assert!(!cancelled);
    let finding = result
        .findings
        .iter()
        .find(|f| f.rule == "modernize-use-nullptr")
        .expect("the nullptr check");
    assert_eq!(
        finding.position,
        Position {
            line: 2,
            character: 11
        }
    );
    assert_eq!(finding.fix[0].new_text, "nullptr");
    assert!(
        matches!(&lock(&events)[0], AnalysisEvent::Output { text } if text.starts_with("[clang-tidy]"))
    );
    // The fixes file is gone again.
    assert_eq!(
        fs::read_dir(&build).unwrap().count(),
        1,
        "only compile_commands.json is left"
    );
}
