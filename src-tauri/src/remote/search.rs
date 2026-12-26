//! Quick open, project search and replace in a remote project (decision 058): the walk and
//! the search run on the target (`files_core::search`, UTF-8 files there), replace reads and
//! saves each file through the agent with the local rules.
use super::{address, files, location, target};
use crate::{
    files::{FileData, SaveRequest},
    ide::project::{
        FileMatches, ProjectFiles, Query, Replaced, SearchResult, Target, replace_each,
    },
};

fn root_of(root: &str) -> Result<(String, String), String> {
    let at = location(root).unwrap_or_else(|| Err("Not a remote project".into()))?;
    Ok((
        at.target.to_owned(),
        at.path.trim_end_matches('/').to_owned(),
    ))
}

pub fn files(root: &str, exclude: &[String], ignored: bool) -> Result<ProjectFiles, String> {
    let (id, folder) = root_of(root)?;
    let (files, truncated) = target(&id)?.connection.files(&folder, exclude, ignored)?;
    Ok(ProjectFiles { files, truncated })
}

pub fn search(root: &str, query: &Query, exclude: &[String]) -> Result<SearchResult, String> {
    let (id, folder) = root_of(root)?;
    let searched = target(&id)?.connection.search(&folder, query, exclude)?;
    Ok(SearchResult {
        files: searched
            .found
            .into_iter()
            .map(|found| FileMatches {
                path: address(&id, &format!("{folder}/{}", found.relative)),
                relative: found.relative,
                revision: found.revision,
                matches: found.matches,
            })
            .collect(),
        truncated: searched.truncated,
        skipped: searched.skipped,
    })
}

/// A file of the project: on its target, under its folder, without `..`.
fn inside(root: &str, path: &str) -> Result<(), String> {
    let (id, folder) = root_of(root)?;
    let at = location(path).unwrap_or_else(|| Err("Not a remote file".into()))?;
    let base = format!("{folder}/");
    if at.target != id || !at.path.starts_with(&base) || at.path.split('/').any(|p| p == "..") {
        return Err("The file is outside the project".into());
    }
    Ok(())
}

pub fn replace(
    root: &str,
    query: &Query,
    replacement: &str,
    targets: &[Target],
) -> Result<Vec<Replaced>, String> {
    replace_each(
        query,
        replacement,
        targets,
        |path| -> Result<FileData, String> {
            inside(root, path)?;
            files::read(path, None)
        },
        |path, request, revision| {
            inside(root, path)?;
            let request = SaveRequest {
                path: Some(path.to_owned()),
                revision: Some(revision.to_owned()),
                text: request.text.clone(),
                bom: request.bom,
                ending: request.ending.clone(),
                encoding: request.encoding.clone(),
                name: request.name.clone(),
                excluded_paths: Vec::new(),
            };
            files::save(path, &request)
        },
    )
}
