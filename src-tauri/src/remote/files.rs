//! Remote files with local rules: the agent moves bytes and revisions, and this side decodes
//! and encodes them exactly as `files.rs` does for a local file (decision 058).
use super::{Location, address, location, name, target};
use crate::{
    directory::{Crumb, Entry, Listing},
    files::{self, FileData, SaveRequest},
};
use encoding_rs::Encoding;
use mozaik_remote::message::{Kind, Meta};
use std::path::Path;

fn parse(path: &str) -> Result<Location<'_>, String> {
    location(path).unwrap_or_else(|| Err(format!("Not a remote location: {path}")))
}

/// `FileData` of the bytes `path` names, whatever `decode_as` filled in for the path.
fn data(path: &str, file: Location, mut data: FileData) -> FileData {
    data.path = path.to_owned();
    data.name = name(file.path);
    data
}

pub fn read(path: &str, chosen: Option<&'static Encoding>) -> Result<FileData, String> {
    let file = parse(path)?;
    let (bytes, _) = target(file.target)?.connection.read(file.path)?;
    let decoded = files::decode_as(Path::new(file.path), &bytes, chosen)?;
    Ok(data(path, file, decoded))
}

/// Saves on the target only if the file still has the request's revision (or, without one,
/// does not exist), and returns the exact text written, as a local save does.
pub fn save(path: &str, request: &SaveRequest) -> Result<FileData, String> {
    let file = parse(path)?;
    let (output, encoding) = files::prepare(Path::new(file.path), request)?;
    target(file.target)?
        .connection
        .replace(file.path, request.revision.as_deref(), &output)?;
    let written = files::decode_as(Path::new(file.path), &output, Some(encoding))?;
    Ok(data(path, file, written))
}

/// The parent of an absolute POSIX path; `None` at the root.
fn parent(path: &str) -> Option<&str> {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    Some(match trimmed.rfind('/') {
        Some(0) | None => "/",
        Some(slash) => &trimmed[..slash],
    })
}

fn join(folder: &str, name: &str) -> String {
    format!("{}/{name}", folder.trim_end_matches('/'))
}

fn entry(target: &str, folder: &str, name: String, meta: &Meta) -> Entry {
    let kind = |kind: Kind| match kind {
        Kind::File => "file",
        Kind::Folder => "directory",
        Kind::Other => "other",
    };
    Entry {
        path: address(target, &join(folder, &name)),
        hidden: name.starts_with('.'),
        name,
        kind: if meta.link {
            "symlink"
        } else {
            kind(meta.kind)
        },
        target_kind: meta.link.then(|| kind(meta.kind)).filter(|k| *k != "other"),
        size: (meta.kind == Kind::File).then_some(meta.size),
        modified: meta.modified.map(|m| m as f64),
        broken: meta.link && meta.kind == Kind::Other,
        unsupported: false,
    }
}

/// A remote folder as the File Manager's listing describes a local one. With `fallback`, a
/// folder that is gone shows its nearest existing ancestor.
pub fn listing(path: &str, fallback: bool) -> Result<Listing, String> {
    let requested = parse(path)?;
    let remote = target(requested.target)?;
    let mut folder = requested.path.to_owned();
    if fallback {
        while remote
            .connection
            .stat(&folder)?
            .is_none_or(|m| m.kind != Kind::Folder)
        {
            match parent(&folder) {
                Some(up) => folder = up.to_owned(),
                None => break,
            }
        }
    }
    let entries = remote.connection.list(&folder)?;
    let mut crumbs = vec![Crumb {
        name: "/".into(),
        path: address(requested.target, "/"),
    }];
    let mut walked = String::new();
    for part in folder.split('/').filter(|p| !p.is_empty()) {
        walked = format!("{walked}/{part}");
        crumbs.push(Crumb {
            name: part.into(),
            path: address(requested.target, &walked),
        });
    }
    Ok(Listing {
        directory: address(requested.target, &folder),
        parent: parent(&folder).map(|p| address(requested.target, p)),
        crumbs,
        separator: "/",
        entries: entries
            .into_iter()
            .map(|e| entry(requested.target, &folder, e.name, &e.meta))
            .collect(),
        unreadable: 0,
        fallback_from: (folder != requested.path).then(|| path.to_owned()),
    })
}

/// The entry of a remote item, as a listing describes it.
fn entry_of(path: &str) -> Result<Entry, String> {
    let at = parse(path)?;
    let meta = target(at.target)?
        .connection
        .stat(at.path)?
        .ok_or("The item no longer exists")?;
    let folder = parent(at.path).unwrap_or("/");
    Ok(entry(at.target, folder, name(at.path), &meta))
}

/// A new empty file or folder `name` in a remote folder; nothing is replaced.
pub fn create(parent_folder: &str, name: &str, folder: bool) -> Result<Entry, String> {
    let at = parse(parent_folder)?;
    let path = join(at.path, name);
    target(at.target)?.connection.create(&path, folder)?;
    entry_of(&address(at.target, &path))
}

/// Renames a remote item within its folder; an item of the new name is never replaced.
pub fn rename(path: &str, name: &str) -> Result<Entry, String> {
    let at = parse(path)?;
    let folder = parent(at.path).ok_or("This item cannot be renamed")?;
    let renamed = join(folder, name);
    if renamed != at.path {
        target(at.target)?.connection.rename(at.path, &renamed)?;
    }
    entry_of(&address(at.target, &renamed))
}

/// Deletes a remote item permanently; the renderer asked the user (a target has no Trash).
pub fn delete(path: &str) -> Result<(), String> {
    let at = parse(path)?;
    target(at.target)?.connection.delete(at.path)
}

/// A project folder on the target, resolved there: its canonical remote path.
pub fn folder(path: &str) -> Result<String, String> {
    let requested = parse(path)?;
    let remote = target(requested.target)?;
    let canonical = remote.connection.canonical(requested.path)?;
    match remote.connection.stat(&canonical)? {
        Some(meta) if meta.kind == Kind::Folder => Ok(address(requested.target, &canonical)),
        _ => Err("A project must be a folder".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn posix_parents_and_joins() {
        assert_eq!(parent("/a/b"), Some("/a"));
        assert_eq!(parent("/a/b/"), Some("/a"));
        assert_eq!(parent("/a"), Some("/"));
        assert_eq!(parent("/"), None);
        assert_eq!(join("/", "a"), "/a");
        assert_eq!(join("/w/", "a"), "/w/a");
    }
}
