//! Running a CMake step (configure, build, clean) to its end, here or on a remote target.
use super::*;

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Configure,
    Reconfigure,
    Build,
    Clean,
    CleanRebuild,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepResult {
    pub(crate) finished: jobs::Finished,
    pub(crate) info: ProjectInfo,
}

/// CMake's install target: made by the build system, not listed by the File API.
const INSTALL: &str = "install";

/// Runs one CMake step to its end, streaming its output. `target` (build only) must be a
/// target of the last configure or `install`; `None` builds all.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn cmake_run(
    app: tauri::AppHandle,
    window: WebviewWindow,
    jobs: State<'_, jobs::Jobs>,
    root: String,
    step: Step,
    target: Option<String>,
    events: Channel<jobs::JobEvent>,
) -> Result<StepResult, String> {
    if crate::remote::location(&root).is_some() {
        let sink: Arc<dyn Fn(jobs::JobEvent) + Send + Sync> = Arc::new(move |event| {
            let _ = events.send(event);
        });
        return blocking(move || crate::remote::cmake::run(&app, &root, step, target, sink)).await;
    }
    let jobs = jobs.inner().clone();
    let label = window.label().to_owned();
    blocking(move || {
        let root = crate::ide::project::root(&root)?;
        let key = format!("{label}|{}", root.display());
        if jobs.busy(&key) {
            return Err("A CMake task is already running for this project".into());
        }
        let sink: Arc<dyn Fn(jobs::JobEvent) + Send + Sync> = Arc::new(move |event| {
            let _ = events.send(event);
        });
        let say = |text: String| sink(jobs::JobEvent::Output { text: text + "\n" });
        let settings = stored(&app)?.settings;
        let cmake = crate::ide::project::settings_for(&app, &root)?.cmake;
        let active = resolve(&app, &root, &cmake)?;
        if !active.source.join("CMakeLists.txt").is_file() {
            return Err(format!("{} has no CMakeLists.txt", active.source.display()));
        }
        let program = require_cmake(&app)?;
        let args = match step {
            Step::Configure | Step::Reconfigure => {
                fs::create_dir_all(&active.build)
                    .map_err(|e| format!("{}: {e}", active.build.display()))?;
                fileapi::write_query(&active.build)?;
                active.configure_args(step == Step::Reconfigure)
            }
            Step::Build | Step::CleanRebuild => {
                if let Some(name) = target.as_ref().filter(|n| n.as_str() != INSTALL) {
                    let known = active.targets()?.unwrap_or_default();
                    if !known.iter().any(|t| &t.name == name) {
                        return Err(format!("Unknown target {name}. Configure again?"));
                    }
                }
                active.build_args(
                    target.as_deref(),
                    step == Step::CleanRebuild,
                    settings.parallel_jobs,
                )
            }
            Step::Clean => active.build_args(Some("clean"), false, 0),
        };
        if active.kit.as_ref().is_some_and(|k| k.vs.is_some()) {
            say("[env] Preparing the Visual Studio environment…".into());
        }
        let env = active.environment(&app)?;
        let name = format!("{step:?}").to_lowercase();
        say(format!("[{name}] {}", jobs::shown(&program, &args)));
        let started = std::time::Instant::now();
        let finished = jobs.run(&label, &key, &program, &args, &active.source, &env, sink.clone())?;
        say(if finished.cancelled {
            format!("[{name}] Cancelled")
        } else {
            format!(
                "[{name}] Finished with exit code {} ({:.1} s)",
                finished.code.map_or("?".into(), |c| c.to_string()),
                started.elapsed().as_secs_f32()
            )
        });
        if step != Step::Build
            && step != Step::Clean
            && active.generator.as_deref().is_some_and(|g| g.starts_with("Visual Studio"))
        {
            say("[info] The Visual Studio generator writes no compile_commands.json; clangd works without it.".into());
        }
        Ok(StepResult {
            finished,
            info: project_info(&app, &root)?,
        })
    })
    .await
}
#[tauri::command]
pub fn cmake_cancel(
    window: WebviewWindow,
    jobs: State<jobs::Jobs>,
    root: String,
) -> Result<(), String> {
    if crate::remote::location(&root).is_some() {
        crate::remote::cmake::cancel(&root);
        return Ok(());
    }
    let root = crate::ide::project::root(&root)?;
    jobs.cancel(
        window.label(),
        &format!("{}|{}", window.label(), root.display()),
    );
    Ok(())
}
