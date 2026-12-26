//! CMake in a remote project (decision 058): the target's own `cmake` and default compiler,
//! started by the agent with argument vectors built here, the build folder and File API reply
//! read through the agent. Presets and kits are local choices and are not used on a target.
use super::{Target, address, location, target, terminal::text};
use crate::ide::cmake::{
    ProjectInfo, Step, StepResult,
    fileapi::{self, Reply},
    jobs::{Finished, JobEvent},
};
use mozaik_remote::{client::Event, message::Program};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Instant,
};

/// A project's place on its target.
pub(super) struct Place {
    target: Arc<Target>,
    pub(super) id: String,
    source: String,
    pub(super) build: String,
    variant: String,
}

pub(super) fn place(app: &tauri::AppHandle, root: &str) -> Result<Place, String> {
    let cmake = crate::ide::project::settings_for(app, Path::new(root))?.cmake;
    place_with(root, &cmake)
}

pub(super) fn place_with(
    root: &str,
    cmake: &crate::ide::cmake::ProjectCMake,
) -> Result<Place, String> {
    let at = location(root).unwrap_or_else(|| Err("Not a remote project".into()))?;
    let relative = cmake.source_directory.trim_matches('/');
    if relative.split('/').any(|part| part == "..") {
        return Err("The CMake source folder must be inside the project".into());
    }
    let base = at.path.trim_end_matches('/');
    let source = match relative {
        "" => base.to_owned(),
        relative => format!("{base}/{relative}"),
    };
    let variant = match cmake.variant.as_str() {
        "" => "Debug".to_owned(),
        v if v.len() <= 32 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') => {
            v.to_owned()
        }
        _ => return Err("Unsupported build variant".into()),
    };
    Ok(Place {
        target: target(at.target)?,
        id: at.target.to_owned(),
        build: format!("{source}/build/{variant}"),
        source,
        variant,
    })
}

pub(super) struct Remote<'a> {
    pub(super) place: &'a Place,
}
impl Reply for Remote<'_> {
    fn names(&self) -> Option<Vec<String>> {
        let reply = format!("{}/.cmake/api/v1/reply", self.place.build);
        let entries = self.place.target.connection.list(&reply).ok()?;
        Some(entries.into_iter().map(|e| e.name).collect())
    }
    fn read(&self, name: &str) -> Result<Vec<u8>, String> {
        let path = format!("{}/.cmake/api/v1/reply/{name}", self.place.build);
        Ok(self.place.target.connection.read(&path)?.0)
    }
    fn artifact(&self, path: &str) -> String {
        let path = if path.starts_with('/') {
            path.to_owned()
        } else {
            format!("{}/{path}", self.place.build)
        };
        address(&self.place.id, &path)
    }
}

fn exists(place: &Place, path: &str) -> Result<bool, String> {
    Ok(place.target.connection.stat(path)?.is_some())
}

pub fn project(app: &tauri::AppHandle, root: &str) -> Result<ProjectInfo, String> {
    project_at(&place(app, root)?)
}

pub(super) fn project_at(place: &Place) -> Result<ProjectInfo, String> {
    let mut info = ProjectInfo {
        cmake: exists(place, &format!("{}/CMakeLists.txt", place.source))?,
        source: address(&place.id, &place.source),
        presets: false,
        configure_presets: Vec::new(),
        build_presets: Vec::new(),
        build_dir: Some(address(&place.id, &place.build)),
        generator: None,
        targets: None,
        compile_commands: false,
        error: None,
    };
    if info.cmake {
        match fileapi::targets_from(&Remote { place }, None) {
            Ok(targets) => info.targets = targets,
            Err(error) => info.error = Some(error),
        }
        info.compile_commands = exists(place, &format!("{}/compile_commands.json", place.build))?;
    }
    Ok(info)
}

/// A remote run target's program, arguments and working folder (POSIX paths on the target),
/// from the last configure's code model, as `ide::cmake::run_launch` finds a local one.
pub fn run_launch(
    app: &tauri::AppHandle,
    root: &str,
    target: &str,
) -> Result<(String, Vec<String>, String), String> {
    let cmake = crate::ide::project::settings_for(app, Path::new(root))?.cmake;
    let place = place_with(root, &cmake)?;
    let targets = fileapi::targets_from(&Remote { place: &place }, None)?
        .ok_or("Configure the project before running a target")?;
    let artifact = targets
        .iter()
        .find(|t| t.name == target && t.kind == "EXECUTABLE")
        .and_then(|t| t.artifact.clone())
        .ok_or_else(|| format!("{target} is not an executable target"))?;
    let at = location(&artifact).unwrap_or_else(|| Err("Not a remote program".into()))?;
    let program = place.target.connection.canonical(at.path)?;
    let inside = |folder: &str| program.starts_with(&format!("{}/", folder.trim_end_matches('/')));
    let root_path = location(root)
        .and_then(Result::ok)
        .map(|l| l.path)
        .unwrap_or("/");
    if !inside(&place.build) && !inside(root_path) {
        return Err("The program is outside the project and its build folder".into());
    }
    let launch = cmake.launch.get(target).cloned().unwrap_or_default();
    let cwd = match launch.cwd.trim().trim_matches('/') {
        "" => program
            .rsplit_once('/')
            .map_or("/", |(dir, _)| dir)
            .to_owned(),
        relative if relative.split('/').any(|p| p == "..") => {
            return Err("The working folder must be inside the source folder".into());
        }
        relative => format!("{}/{relative}", place.source),
    };
    match place.target.connection.stat(&cwd)? {
        Some(meta) if meta.kind == mozaik_remote::message::Kind::Folder => {}
        _ => return Err(format!("The working folder {cwd} does not exist")),
    }
    Ok((program, launch.args, cwd))
}

/// The running step of each remote project, so a cancel can end it.
struct Running {
    target: Arc<Target>,
    process: Option<u64>,
    cancelled: Arc<AtomicBool>,
}
static RUNNING: LazyLock<Mutex<HashMap<String, Running>>> = LazyLock::new(Default::default);

/// CMake's install target: made by the build system, not listed by the File API.
const INSTALL: &str = "install";

fn arguments(place: &Place, step: Step, target: Option<&str>) -> Result<Vec<String>, String> {
    let owned = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
    Ok(match step {
        Step::Configure | Step::Reconfigure => {
            let mut args = owned(&["-S", &place.source, "-B", &place.build]);
            args.push(format!("-DCMAKE_BUILD_TYPE={}", place.variant));
            args.push("-DCMAKE_EXPORT_COMPILE_COMMANDS=ON".into());
            if step == Step::Reconfigure {
                args.push("--fresh".into());
            }
            args
        }
        Step::Build | Step::CleanRebuild => {
            let mut args = owned(&["--build", &place.build, "--parallel"]);
            if let Some(name) = target.filter(|n| *n != INSTALL) {
                let known = fileapi::targets_from(&Remote { place }, None)?.unwrap_or_default();
                if !known.iter().any(|t| t.name == name) {
                    return Err(format!("Unknown target {name}. Configure again?"));
                }
            }
            if let Some(name) = target {
                args.extend(owned(&["--target", name]));
            }
            if step == Step::CleanRebuild {
                args.push("--clean-first".into());
            }
            args
        }
        Step::Clean => owned(&["--build", &place.build, "--target", "clean"]),
    })
}

/// Runs one CMake step on the target to its end, streaming its output as a local step does.
pub fn run(
    app: &tauri::AppHandle,
    root: &str,
    step: Step,
    target: Option<String>,
    sink: Arc<dyn Fn(JobEvent) + Send + Sync>,
) -> Result<StepResult, String> {
    run_at(&place(app, root)?, root, step, target, sink)
}

pub(super) fn run_at(
    place: &Place,
    root: &str,
    step: Step,
    target: Option<String>,
    sink: Arc<dyn Fn(JobEvent) + Send + Sync>,
) -> Result<StepResult, String> {
    let say = |text: String| sink(JobEvent::Output { text: text + "\n" });
    if !exists(place, &format!("{}/CMakeLists.txt", place.source))? {
        return Err(format!("{} has no CMakeLists.txt", place.source));
    }
    let connection = &place.target.connection;
    if matches!(step, Step::Configure | Step::Reconfigure) {
        // The File API query, the only file Mozaik writes into a build folder.
        let query = format!("{}/{}", place.build, fileapi::QUERY_FILE);
        connection.create_folder(query.rsplit_once('/').map_or("/", |(dir, _)| dir))?;
        if !exists(place, &query)? {
            connection.replace(&query, None, fileapi::QUERY)?;
        }
    }
    let args = arguments(place, step, target.as_deref())?;
    let name = format!("{step:?}").to_lowercase();
    say(format!("[{name}] cmake {}", args.join(" ")));
    let started = Instant::now();
    let finished = job(place, root, Program::Cmake { args }, &place.source, &sink)?;
    say(if finished.cancelled {
        format!("[{name}] Cancelled")
    } else {
        format!(
            "[{name}] Finished with exit code {} ({:.1} s)",
            finished.code.map_or("?".into(), |c| c.to_string()),
            started.elapsed().as_secs_f32()
        )
    });
    Ok(StepResult {
        finished,
        info: project_at(place)?,
    })
}

/// Runs `program` in `cwd` as the project's one cancellable job, streaming its output.
pub(super) fn job(
    place: &Place,
    root: &str,
    program: Program,
    cwd: &str,
    sink: &Arc<dyn Fn(JobEvent) + Send + Sync>,
) -> Result<Finished, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
        if running.contains_key(root) {
            return Err("A CMake task is already running for this project".into());
        }
        running.insert(
            root.to_owned(),
            Running {
                target: place.target.clone(),
                process: None,
                cancelled: cancelled.clone(),
            },
        );
    }
    let result = stream(place, root, program, cwd, &cancelled, sink);
    if let Ok(mut running) = RUNNING.lock() {
        running.remove(root);
    }
    result
}

fn stream(
    place: &Place,
    root: &str,
    program: Program,
    cwd: &str,
    cancelled: &Arc<AtomicBool>,
    sink: &Arc<dyn Fn(JobEvent) + Send + Sync>,
) -> Result<Finished, String> {
    let connection = &place.target.connection;
    // Output and acks go through this thread: the reader thread may not wait on the agent.
    let (events, received) = mpsc::channel();
    let (process, _) =
        connection.spawn(program, cwd, None, move |event| drop(events.send(event)))?;
    if let Some(running) = RUNNING.lock().map_err(|e| e.to_string())?.get_mut(root) {
        running.process = Some(process);
    }
    // A cancel that came before the process was known.
    if cancelled.load(Ordering::SeqCst) {
        let _ = connection.kill(process);
    }
    let mut tail = Vec::new();
    let code = loop {
        match received.recv() {
            Ok(Event::Output(bytes) | Event::Stderr(bytes)) => {
                let text = text(&mut tail, &bytes);
                if !text.is_empty() {
                    sink(JobEvent::Output { text });
                }
                let _ = connection.ack(process, bytes.len() as u64);
            }
            Ok(Event::Exited { code, .. }) => break code,
            Err(_) => break None,
        }
    };
    Ok(Finished {
        code,
        cancelled: cancelled.load(Ordering::SeqCst),
    })
}

pub fn cancel(root: &str) {
    let Ok(running) = RUNNING.lock() else { return };
    if let Some(step) = running.get(root) {
        step.cancelled.store(true, Ordering::SeqCst);
        if let Some(process) = step.process {
            let _ = step.target.connection.kill(process);
        }
    }
}
