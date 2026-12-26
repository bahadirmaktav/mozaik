//! CTest in a remote project (decision 058): the target's `ctest` in the build folder, as the
//! project's one cancellable job, with the local listing parser and name filter.
use super::{
    cmake::{Place, Remote, job, place},
    location,
};
use crate::ide::cmake::{
    ctest::{TestInfo, name_filter, parse_list},
    fileapi::{self, Target},
    jobs::{Finished, JobEvent},
};
use mozaik_remote::message::Program;
use std::sync::{Arc, Mutex};

/// The configured targets with their programs as paths on the target, as CTest names them.
fn targets(place: &Place) -> Result<Vec<Target>, String> {
    let targets = fileapi::targets_from(&Remote { place }, None)?
        .ok_or("Configure the project before looking for tests")?;
    Ok(targets
        .into_iter()
        .map(|mut t| {
            t.artifact = t
                .artifact
                .and_then(|a| location(&a).and_then(Result::ok).map(|l| l.path.to_owned()));
            t
        })
        .collect())
}

/// Lists the build folder's tests. GoogleTest's discovery may run the test programs to list
/// their tests, so this is a user's action like a build.
pub fn tests(app: &tauri::AppHandle, root: &str) -> Result<Vec<TestInfo>, String> {
    tests_at(&place(app, root)?, root)
}

pub(super) fn tests_at(place: &Place, root: &str) -> Result<Vec<TestInfo>, String> {
    let targets = targets(place)?;
    let output = Arc::new(Mutex::new(String::new()));
    let collected = output.clone();
    let sink: Arc<dyn Fn(JobEvent) + Send + Sync> = Arc::new(move |event| {
        let JobEvent::Output { text } = event;
        collected
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push_str(&text);
    });
    let args = vec!["--show-only=json-v1".to_owned()];
    let finished = job(place, root, Program::Ctest { args }, &place.build, &sink)?;
    let output = output.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if finished.cancelled {
        return Err("Test discovery was cancelled".into());
    }
    if finished.code != Some(0) {
        return Err(format!(
            "CTest could not list the tests: {}",
            output.trim().lines().last().unwrap_or("")
        ));
    }
    parse_list(&output, &targets)
}

/// Runs the named tests (all without names) to their end, streaming CTest's output.
pub fn run(
    app: &tauri::AppHandle,
    root: &str,
    tests: Option<Vec<String>>,
    sink: Arc<dyn Fn(JobEvent) + Send + Sync>,
) -> Result<Finished, String> {
    run_at(&place(app, root)?, root, tests, sink)
}

pub(super) fn run_at(
    place: &Place,
    root: &str,
    tests: Option<Vec<String>>,
    sink: Arc<dyn Fn(JobEvent) + Send + Sync>,
) -> Result<Finished, String> {
    let mut args = vec!["--output-on-failure".to_owned()];
    if let Some(names) = &tests {
        args.extend(["-R".to_owned(), name_filter(names)?]);
    }
    sink(JobEvent::Output {
        text: format!("[test] ctest {}\n", args.join(" ")),
    });
    let finished = job(place, root, Program::Ctest { args }, &place.build, &sink)?;
    sink(JobEvent::Output {
        text: if finished.cancelled {
            "[test] Cancelled\n".into()
        } else {
            format!(
                "[test] Finished with exit code {}\n",
                finished.code.map_or("?".into(), |c| c.to_string())
            )
        },
    });
    Ok(finished)
}
