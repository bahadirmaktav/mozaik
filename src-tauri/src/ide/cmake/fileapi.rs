//! The CMake File API: Mozaik's query in the build folder and the targets of the reply.
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};

const CLIENT: &str = "client-mozaik";
// Reply files are CMake's own; this only guards against reading something unexpected.
const MAX_REPLY_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub name: String,
    /// `EXECUTABLE`, `STATIC_LIBRARY`, `SHARED_LIBRARY`, `MODULE_LIBRARY`, `OBJECT_LIBRARY`,
    /// `INTERFACE_LIBRARY` or `UTILITY`.
    pub kind: String,
    /// The program of an executable, absolute.
    pub artifact: Option<String>,
}

/// Asks CMake to write the code model on its next configure. The only file Mozaik writes
/// into a build folder.
pub fn write_query(build: &Path) -> Result<(), String> {
    let dir = build.join(".cmake/api/v1/query").join(CLIENT);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    std::fs::write(
        dir.join("query.json"),
        br#"{"requests":[{"kind":"codemodel","version":2}]}"#,
    )
    .map_err(|e| e.to_string())
}

/// Where a File API reply is read from: a local build folder, or one on a remote target
/// (`remote/cmake.rs`). Names reaching `read` were checked to be plain file names.
pub trait Reply {
    /// The reply folder's file names; `None` when it does not exist yet.
    fn names(&self) -> Option<Vec<String>>;
    fn read(&self, name: &str) -> Result<Vec<u8>, String>;
    /// An artifact's path as the reply gives it, made absolute against the build folder.
    fn artifact(&self, path: &str) -> String;
}

struct Local<'a> {
    build: &'a Path,
    reply: PathBuf,
}
impl Reply for Local<'_> {
    fn names(&self) -> Option<Vec<String>> {
        let entries = std::fs::read_dir(&self.reply).ok()?;
        Some(
            entries
                .flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .collect(),
        )
    }
    fn read(&self, name: &str) -> Result<Vec<u8>, String> {
        let path = self.reply.join(name);
        let meta = std::fs::metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        if meta.len() > MAX_REPLY_BYTES {
            return Err(format!("{} is too large", path.display()));
        }
        std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))
    }
    fn artifact(&self, path: &str) -> String {
        let path = Path::new(path);
        let path = if path.is_relative() {
            self.build.join(path)
        } else {
            path.to_owned()
        };
        path.to_string_lossy().into_owned()
    }
}

fn read_json(reply: &impl Reply, name: &str) -> Result<Value, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
        return Err(format!("Unexpected File API reply file {name}"));
    }
    serde_json::from_slice(&reply.read(name)?).map_err(|e| format!("{name}: {e}"))
}

/// The targets of the configuration (`config` for multi-config generators; otherwise the
/// only one). `None` when the folder has no reply yet.
pub fn targets(build: &Path, config: Option<&str>) -> Result<Option<Vec<Target>>, String> {
    let reply = Local {
        build,
        reply: build.join(".cmake/api/v1/reply"),
    };
    targets_from(&reply, config)
}

pub fn targets_from(
    reply: &impl Reply,
    config: Option<&str>,
) -> Result<Option<Vec<Target>>, String> {
    let Some(names) = reply.names() else {
        return Ok(None);
    };
    let Some(index) = names
        .into_iter()
        .filter(|n| n.starts_with("index-") && n.ends_with(".json"))
        .max()
    else {
        return Ok(None);
    };
    let index = read_json(reply, &index)?;
    let codemodel = index["reply"][CLIENT]["query.json"]["responses"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(index["objects"].as_array().into_iter().flatten())
        .find(|o| o["kind"] == "codemodel")
        .and_then(|o| o["jsonFile"].as_str())
        .ok_or("The CMake reply has no code model")?
        .to_owned();
    let model = read_json(reply, &codemodel)?;
    let configurations = model["configurations"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let configuration = config
        .and_then(|c| configurations.iter().find(|x| x["name"] == c))
        .or_else(|| configurations.first())
        .ok_or("The CMake code model has no configuration")?;
    let mut list = Vec::new();
    for target in configuration["targets"].as_array().into_iter().flatten() {
        let (Some(name), Some(file)) = (target["name"].as_str(), target["jsonFile"].as_str())
        else {
            continue;
        };
        let detail = read_json(reply, file)?;
        let kind = detail["type"].as_str().unwrap_or("UTILITY").to_owned();
        let artifact = (kind == "EXECUTABLE")
            .then(|| detail["artifacts"][0]["path"].as_str())
            .flatten()
            .map(|p| reply.artifact(p));
        list.push(Target {
            name: name.to_owned(),
            kind,
            artifact,
        });
    }
    list.sort_by_key(|a| a.name.to_lowercase());
    Ok(Some(list))
}

/// The query file's place and text, for a build folder elsewhere (a remote target).
pub const QUERY_FILE: &str = ".cmake/api/v1/query/client-mozaik/query.json";
pub const QUERY: &[u8] = br#"{"requests":[{"kind":"codemodel","version":2}]}"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reply_targets_are_read_and_names_checked() {
        let dir = tempfile::tempdir().unwrap();
        let build = dir.path();
        assert_eq!(targets(build, None).unwrap(), None);
        write_query(build).unwrap();
        assert!(
            build
                .join(".cmake/api/v1/query/client-mozaik/query.json")
                .is_file()
        );
        let reply = build.join(".cmake/api/v1/reply");
        std::fs::create_dir_all(&reply).unwrap();
        std::fs::write(
            reply.join("index-1.json"),
            r#"{"objects":[{"kind":"codemodel","jsonFile":"codemodel-v2-a.json"}]}"#,
        )
        .unwrap();
        std::fs::write(
            reply.join("codemodel-v2-a.json"),
            r#"{"configurations":[
                {"name":"Debug","targets":[{"name":"app","jsonFile":"t-app.json"},
                                           {"name":"Lib","jsonFile":"t-lib.json"}]},
                {"name":"Release","targets":[]}]}"#,
        )
        .unwrap();
        std::fs::write(
            reply.join("t-app.json"),
            r#"{"type":"EXECUTABLE","artifacts":[{"path":"bin/app.exe"}]}"#,
        )
        .unwrap();
        std::fs::write(reply.join("t-lib.json"), r#"{"type":"STATIC_LIBRARY"}"#).unwrap();
        let list = targets(build, Some("Debug")).unwrap().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].kind, "EXECUTABLE");
        assert_eq!(
            list[0].artifact.as_deref(),
            Some(build.join("bin/app.exe").to_string_lossy().as_ref())
        );
        assert_eq!(list[1].artifact, None);
        assert!(targets(build, Some("Release")).unwrap().unwrap().is_empty());
        std::fs::write(
            reply.join("index-2.json"),
            r#"{"objects":[{"kind":"codemodel","jsonFile":"../x.json"}]}"#,
        )
        .unwrap();
        assert!(targets(build, None).is_err());
    }
}
