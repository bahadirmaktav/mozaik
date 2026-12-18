use super::*;

#[test]
fn clangd_runs_only_recorded_compilers_outside_the_project() {
    let outside = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let file = |dir: &Path, name: &str| {
        let path = dir.join(name);
        std::fs::write(&path, b"").unwrap();
        path
    };
    let gxx = file(outside.path(), "x86_64-w64-mingw32-g++.exe");
    assert!(trusted_driver(project.path(), &gxx));
    assert!(trusted_driver(
        project.path(),
        &file(outside.path(), "clang++-17")
    ));
    assert!(trusted_driver(project.path(), &file(outside.path(), "cc")));
    // A program committed in the repository, a program that is not a compiler, a glob.
    assert!(!trusted_driver(
        project.path(),
        &file(project.path(), "g++.exe")
    ));
    assert!(!trusted_driver(
        project.path(),
        &file(outside.path(), "cmd.exe")
    ));
    assert!(!trusted_driver(project.path(), &outside.path().join("*")));
    assert!(!trusted_driver(
        project.path(),
        &outside.path().join("missing-gcc")
    ));
}

fn kit() -> Kit {
    Kit {
        id: "k".into(),
        name: "GCC 13".into(),
        slug: "gcc-13".into(),
        kind: KitKind::Gcc,
        c: Some(PathBuf::from("/usr/bin/gcc")),
        cxx: PathBuf::from("/usr/bin/g++"),
        version: "13".into(),
        target: "x86_64-linux-gnu".into(),
        vs: None,
    }
}
fn active(generator: &str) -> Active {
    Active {
        source: PathBuf::from("/p"),
        build: PathBuf::from("/p/build/gcc-13-Debug"),
        kit: Some(kit()),
        preset: None,
        build_preset: None,
        generator: Some(generator.into()),
        variant: "Debug".into(),
        multi: multi_config(Some(generator)),
    }
}

#[test]
fn kit_mode_command_lines() {
    let ninja = active("Ninja");
    let args = ninja.configure_args(false);
    assert!(args.contains(&"-DCMAKE_BUILD_TYPE=Debug".into()));
    assert!(args.contains(&"-DCMAKE_CXX_COMPILER=/usr/bin/g++".into()));
    assert!(args.contains(&"-DCMAKE_EXPORT_COMPILE_COMMANDS=ON".into()));
    assert!(!args.contains(&"--fresh".into()));
    assert!(ninja.configure_args(true).contains(&"--fresh".into()));
    assert_eq!(
        ninja.build_args(Some("app"), false, 8),
        [
            "--build",
            "/p/build/gcc-13-Debug",
            "--target",
            "app",
            "--parallel",
            "8"
        ]
    );
    let multi = active("Ninja Multi-Config");
    assert!(
        !multi
            .configure_args(false)
            .iter()
            .any(|a| a.starts_with("-DCMAKE_BUILD_TYPE"))
    );
    assert_eq!(
        multi.build_args(None, true, 0),
        [
            "--build",
            "/p/build/gcc-13-Debug",
            "--config",
            "Debug",
            "--clean-first"
        ]
    );
}

#[test]
fn build_folders_and_choices_are_checked() {
    let source = Path::new("/src");
    assert_eq!(
        expand_build_dir(
            "${sourceDir}/build/${kit}-${variant}",
            source,
            "gcc-13",
            "Debug"
        )
        .unwrap(),
        PathBuf::from("/src/build/gcc-13-Debug")
    );
    assert_eq!(
        expand_build_dir("out", source, "k", "v").unwrap(),
        source.join("out")
    );
    assert!(expand_build_dir("${home}/x", source, "k", "v").is_err());
    let mut cmake = ProjectCMake::default();
    assert!(cmake.validate().is_ok());
    cmake.variant = "Fast".into();
    assert!(cmake.validate().is_err());
    cmake.variant = "Release".into();
    cmake.launch.insert(
        "app".into(),
        Launch {
            args: vec!["a\0b".into()],
            cwd: String::new(),
        },
    );
    assert!(cmake.validate().is_err());
    let settings = CMakeSettings {
        generator: "Borland".into(),
        ..Default::default()
    };
    assert!(settings.validate().is_err());
}

/// Configures and builds a small project with a real GCC or Clang kit and CMake when both
/// are installed: File API targets, the compilation database, the program, and cancel.
#[test]
fn configures_builds_and_cancels_with_a_real_kit() {
    let Some(kit) = kits::scan()
        .into_iter()
        .find(|k| matches!(k.kind, KitKind::Gcc | KitKind::Clang))
    else {
        eprintln!("no GCC or Clang kit; skipped");
        return;
    };
    build_with(kit, true);
}

/// The Visual Studio environment (vcvarsall) with Ninja, when Visual Studio is installed.
#[test]
fn msvc_kit_builds_when_installed() {
    let Some(kit) = kits::scan()
        .into_iter()
        .find(|k| k.kind == KitKind::Msvc && k.target == "x64")
    else {
        eprintln!("no MSVC kit; skipped");
        return;
    };
    let env = kits::environment(&kit).unwrap();
    assert!(env.iter().any(|(n, _)| n.eq_ignore_ascii_case("INCLUDE")));
    build_with(kit, false);
}

fn build_with(kit: Kit, cancel: bool) {
    let Some(cmake) = kits::find_on(&kits::path_of(&[]), "cmake") else {
        eprintln!("cmake is not installed; skipped");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let source = crate::ide::git::plain(&dir.path().canonicalize().unwrap());
    fs::write(
            source.join("CMakeLists.txt"),
            "cmake_minimum_required(VERSION 3.16)\nproject(t CXX)\nadd_library(core STATIC core.cpp)\nadd_executable(app main.cpp)\ntarget_link_libraries(app core)\nadd_custom_target(slow COMMAND ${CMAKE_COMMAND} -E sleep 30)\n",
        )
        .unwrap();
    fs::write(source.join("core.cpp"), "int core() { return 1; }\n").unwrap();
    fs::write(
        source.join("main.cpp"),
        "int core();\nint main() { return core() - 1; }\n",
    )
    .unwrap();
    let mut active = active("Ninja");
    active.generator = default_generator(Some(&kit));
    active.multi = false;
    active.source = source.clone();
    active.build = source.join("build");
    active.kit = Some(kit.clone());
    let env = kits::environment(&kit).unwrap();
    let jobs = jobs::Jobs::default();
    let output = Arc::new(Mutex::new(String::new()));
    let sink_output = output.clone();
    let sink: Arc<dyn Fn(jobs::JobEvent) + Send + Sync> = Arc::new(move |event| {
        let jobs::JobEvent::Output { text } = event;
        sink_output.lock().unwrap().push_str(&text);
    });
    fs::create_dir_all(&active.build).unwrap();
    fileapi::write_query(&active.build).unwrap();
    let run = |args: Vec<String>| {
        jobs.run("main", "p", &cmake, &args, &source, &env, sink.clone())
            .unwrap()
    };
    let configured = run(active.configure_args(false));
    assert_eq!(configured.code, Some(0), "{}", output.lock().unwrap());
    assert!(active.build.join("compile_commands.json").is_file());
    let targets = active.targets().unwrap().unwrap();
    let kinds: Vec<(&str, &str)> = targets
        .iter()
        .map(|t| (t.name.as_str(), t.kind.as_str()))
        .collect();
    assert_eq!(
        kinds,
        [
            ("app", "EXECUTABLE"),
            ("core", "STATIC_LIBRARY"),
            ("slow", "UTILITY")
        ]
    );
    let built = run(active.build_args(Some("app"), false, 2));
    assert_eq!(built.code, Some(0), "{}", output.lock().unwrap());
    assert!(Path::new(targets[0].artifact.as_ref().unwrap()).is_file());
    if !cancel {
        return;
    }
    // Cancel ends the step and its children (CMake's sleep) promptly.
    let canceller = jobs.clone();
    let started = std::time::Instant::now();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        canceller.cancel("main", "p");
    });
    let cancelled = run(active.build_args(Some("slow"), false, 0));
    assert!(cancelled.cancelled);
    assert!(started.elapsed() < std::time::Duration::from_secs(20));
}

#[test]
fn source_folder_stays_inside_the_project() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::create_dir(root.join("cpp")).unwrap();
    let mut cmake = ProjectCMake {
        source_directory: "cpp".into(),
        ..Default::default()
    };
    assert_eq!(
        source_dir(&root, &cmake).unwrap(),
        crate::ide::git::plain(&root.join("cpp"))
    );
    cmake.source_directory = "..".into();
    assert!(source_dir(&root, &cmake).is_err());
}
