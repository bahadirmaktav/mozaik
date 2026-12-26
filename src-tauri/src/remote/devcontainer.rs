//! `devcontainer.json` (decision 058): the subset Mozaik reads, turned into Docker argument
//! vectors. Nothing here runs: `docker.rs` builds and starts what the plan says, after the
//! user confirmed its risky options. Features and Compose are not supported.
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, path::Path};

/// JSON with comments (`//`, `/* */`) and trailing commas, as `devcontainer.json` allows.
pub fn jsonc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let (mut string, mut escaped) = (false, false);
    while let Some(c) = chars.next() {
        if string {
            out.push(c);
            match (escaped, c) {
                (true, _) => escaped = false,
                (false, '\\') => escaped = true,
                (false, '"') => string = false,
                _ => {}
            }
            continue;
        }
        match (c, chars.peek()) {
            ('"', _) => {
                string = true;
                out.push(c);
            }
            ('/', Some('/')) => {
                for c in chars.by_ref() {
                    if c == '\n' {
                        out.push('\n');
                        break;
                    }
                }
            }
            ('/', Some('*')) => {
                chars.next();
                let mut last = ' ';
                for c in chars.by_ref() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
            }
            _ => out.push(c),
        }
    }
    // A comma whose next non-blank character closes an object or array goes.
    let mut result = String::with_capacity(out.len());
    let bytes: Vec<char> = out.chars().collect();
    let mut string = false;
    let mut escaped = false;
    for (i, &c) in bytes.iter().enumerate() {
        if string {
            match (escaped, c) {
                (true, _) => escaped = false,
                (false, '\\') => escaped = true,
                (false, '"') => string = false,
                _ => {}
            }
        } else if c == '"' {
            string = true;
        } else if c == ','
            && bytes[i + 1..]
                .iter()
                .find(|c| !c.is_whitespace())
                .is_some_and(|c| *c == '}' || *c == ']')
        {
            continue;
        }
        result.push(c);
    }
    result
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Build {
    dockerfile: Option<String>,
    context: Option<String>,
    #[serde(default)]
    args: BTreeMap<String, String>,
    target: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Config {
    name: Option<String>,
    image: Option<String>,
    build: Option<Build>,
    workspace_folder: Option<String>,
    workspace_mount: Option<String>,
    #[serde(default)]
    mounts: Vec<Value>,
    #[serde(default)]
    container_env: BTreeMap<String, String>,
    container_user: Option<String>,
    remote_user: Option<String>,
    #[serde(default)]
    run_args: Vec<String>,
    post_create_command: Option<Value>,
    post_start_command: Option<Value>,
    features: Option<Value>,
    docker_compose_file: Option<Value>,
    #[serde(flatten)]
    other: BTreeMap<String, Value>,
}

/// Where the image comes from: a name Docker pulls, or a Dockerfile it builds.
#[derive(Debug, PartialEq)]
pub enum Image {
    Pull(String),
    Build {
        dockerfile: String,
        context: String,
        args: Vec<(String, String)>,
        target: Option<String>,
    },
}

#[derive(Debug)]
pub struct Plan {
    pub name: String,
    pub image: Image,
    /// `docker run` options (the image and the command keeping it running come after).
    pub run: Vec<String>,
    pub workspace: String,
    pub remote_user: Option<String>,
    /// Options that give the container power over the host; the user confirms them.
    pub risky: Vec<String>,
    /// Properties Mozaik does not use, for the output.
    pub ignored: Vec<String>,
    /// Each command's argument vectors, in order.
    pub post_create: Vec<Vec<String>>,
    pub post_start: Vec<Vec<String>>,
}

fn user(name: &Option<String>) -> Result<Option<String>, String> {
    match name {
        Some(n)
            if !n.is_empty()
                && n.len() <= 32
                && n.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-.:".contains(&b))
                && !n.starts_with('-') =>
        {
            Ok(Some(n.clone()))
        }
        Some(n) => Err(format!("{n:?} is not a user name")),
        None => Ok(None),
    }
}

/// `${localWorkspaceFolder}` and its relatives, and `${localEnv:NAME}`.
fn substitute(text: &str, local: &str, workspace: &str) -> String {
    let base = |p: &str| p.rsplit(['/', '\\']).next().unwrap_or(p).to_owned();
    let mut out = text
        .replace("${localWorkspaceFolderBasename}", &base(local))
        .replace("${localWorkspaceFolder}", local)
        .replace("${containerWorkspaceFolderBasename}", &base(workspace))
        .replace("${containerWorkspaceFolder}", workspace);
    while let Some(start) = out.find("${localEnv:") {
        let Some(end) = out[start..].find('}') else {
            break;
        };
        let spec = &out[start + 11..start + end];
        let (name, default) = spec.split_once(':').unwrap_or((spec, ""));
        let value = std::env::var(name).unwrap_or_else(|_| default.to_owned());
        out.replace_range(start..start + end + 1, &value);
    }
    out
}

/// A host path for comparing: `/` separators, `.` and `..` folded, lower case on Windows.
fn folded(path: &str) -> String {
    let path = path.trim_start_matches(r"\\?\").replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." if !parts.is_empty() => {}
            ".." => {
                if parts.len() > 1 {
                    parts.pop();
                }
            }
            part => parts.push(part),
        }
    }
    let joined = parts.join("/");
    let joined = if joined.is_empty() {
        "/".into()
    } else {
        joined
    };
    if cfg!(windows) {
        joined.to_lowercase()
    } else {
        joined
    }
}

/// Whether a host path lies inside the project folder `local`.
fn inside(local: &str, path: &str) -> bool {
    let (local, path) = (folded(local), folded(path));
    path == local || path.starts_with(&format!("{}/", local.trim_end_matches('/')))
}

/// A `--mount` value, with whether it reaches into the host in a risky way: a bind mount of
/// anything outside the project (the home folder, keys, the Docker socket) lets code of the
/// image read or change it.
fn mount(spec: &str, local: &str) -> Result<(String, bool), String> {
    let pairs: BTreeMap<String, String> = spec
        .split(',')
        .filter_map(|p| p.split_once('='))
        .map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_owned()))
        .collect();
    let target = pairs
        .get("target")
        .or_else(|| pairs.get("dst"))
        .or_else(|| pairs.get("destination"));
    if target.is_none_or(|t| !t.starts_with('/')) || spec.starts_with('-') {
        return Err(format!("The mount {spec:?} has no absolute target"));
    }
    let source = pairs
        .get("source")
        .or_else(|| pairs.get("src"))
        .cloned()
        .unwrap_or_default();
    let bind = pairs.get("type").is_none_or(|t| t == "bind");
    let risky = bind && !source.is_empty() && !inside(local, &source);
    Ok((spec.to_owned(), risky))
}

/// `runArgs` Mozaik passes on, each with whether it is risky; others are refused.
fn run_args(args: &[String]) -> Result<(Vec<String>, Vec<String>), String> {
    const PLAIN: [&str; 14] = [
        "--init",
        "--cap-drop",
        "--shm-size",
        "--ulimit",
        "--add-host",
        "--gpus",
        "-e",
        "--env",
        "--hostname",
        "-h",
        "--memory",
        "-m",
        "--cpus",
        "--label",
    ];
    const RISKY: [&str; 8] = [
        "--privileged",
        "--cap-add",
        "--security-opt",
        "--device",
        "--network",
        "--net",
        "--pid",
        "--ipc",
    ];
    let takes_value = |o: &str| !matches!(o, "--init" | "--privileged");
    let (mut out, mut risky) = (Vec::new(), Vec::new());
    let mut items = args.iter();
    while let Some(arg) = items.next() {
        let (option, inline) = match arg.split_once('=') {
            Some((o, v)) if o.starts_with('-') => (o, Some(v.to_owned())),
            _ => (arg.as_str(), None),
        };
        let value = if takes_value(option) {
            match inline {
                Some(v) => Some(v),
                None => Some(
                    items
                        .next()
                        .ok_or(format!("runArgs: {option} needs a value"))?
                        .clone(),
                ),
            }
        } else {
            None
        };
        let harmless_network = matches!(option, "--network" | "--net" | "--pid" | "--ipc")
            && value.as_deref().is_some_and(|v| v != "host");
        if RISKY.contains(&option) && !harmless_network {
            risky.push(match &value {
                Some(v) => format!("{option} {v}"),
                None => option.to_owned(),
            });
        } else if !PLAIN.contains(&option) && !harmless_network {
            return Err(format!("runArgs: {option} is not supported"));
        }
        out.push(option.to_owned());
        out.extend(value);
    }
    Ok((out, risky))
}

/// A lifecycle command: a string runs in `/bin/sh -c`, an array as it is, an object's values
/// one after another.
fn commands(value: &Option<Value>) -> Result<Vec<Vec<String>>, String> {
    fn one(value: &Value) -> Result<Vec<String>, String> {
        match value {
            Value::String(s) => Ok(vec!["/bin/sh".into(), "-c".into(), s.clone()]),
            Value::Array(items) => items
                .iter()
                .map(|i| {
                    i.as_str()
                        .map(str::to_owned)
                        .ok_or("Commands are strings".to_owned())
                })
                .collect(),
            _ => Err("A lifecycle command is a string or an array".into()),
        }
    }
    Ok(match value {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Object(map)) => map.values().map(one).collect::<Result<_, _>>()?,
        Some(other) => vec![one(other)?],
    })
}

/// The plan of `text` (the config at `config` in the project `local`).
pub fn plan(local: &Path, config: &Path, text: &str) -> Result<Plan, String> {
    let parsed: Config =
        serde_json::from_str(&jsonc(text)).map_err(|e| format!("{}: {e}", config.display()))?;
    if parsed
        .features
        .as_ref()
        .is_some_and(|f| f.as_object().is_none_or(|o| !o.is_empty()))
    {
        return Err(
            "Dev container features are not supported: they are downloaded from a registry".into(),
        );
    }
    if parsed.docker_compose_file.is_some() {
        return Err("Docker Compose dev containers are not supported yet".into());
    }
    let local_text = local
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_owned();
    let base = local
        .file_name()
        .map_or("workspace".into(), |n| n.to_string_lossy().into_owned());
    let workspace = parsed
        .workspace_folder
        .as_deref()
        .map(|w| substitute(w, &local_text, ""))
        .unwrap_or_else(|| format!("/workspaces/{base}"));
    if !workspace.starts_with('/') {
        return Err("workspaceFolder must be an absolute path in the container".into());
    }
    let sub = |t: &str| substitute(t, &local_text, &workspace);
    let config_dir = config.parent().unwrap_or(local);
    let mut risky = Vec::new();
    let image = match (&parsed.image, &parsed.build) {
        (_, Some(build)) if build.dockerfile.is_some() => {
            let dockerfile = config_dir.join(sub(build.dockerfile.as_deref().unwrap_or_default()));
            let context = config_dir.join(sub(build.context.as_deref().unwrap_or(".")));
            // A build sees its whole context: one outside the project could copy the home
            // folder into the image, and the Dockerfile's steps can reach the network.
            for (what, path) in [("build context", &context), ("Dockerfile", &dockerfile)] {
                let path = path.to_string_lossy();
                if !inside(&local_text, &path) {
                    risky.push(format!("{what} outside the project: {}", folded(&path)));
                }
            }
            Image::Build {
                dockerfile: dockerfile.to_string_lossy().into_owned(),
                context: context.to_string_lossy().into_owned(),
                args: build
                    .args
                    .iter()
                    .map(|(k, v)| (k.clone(), sub(v)))
                    .collect(),
                target: build.target.clone(),
            }
        }
        (Some(image), _) if !image.starts_with('-') => Image::Pull(image.clone()),
        _ => return Err("devcontainer.json names neither an image nor a Dockerfile".into()),
    };
    let mut run = Vec::new();
    let (workspace_mount, bad) = mount(
        &match &parsed.workspace_mount {
            Some(m) => sub(m),
            None => format!("type=bind,source={local_text},target={workspace}"),
        },
        &local_text,
    )?;
    if bad {
        risky.push(format!("workspaceMount {workspace_mount}"));
    }
    run.extend(["--mount".into(), workspace_mount]);
    for item in &parsed.mounts {
        let spec = match item {
            Value::String(s) => sub(s),
            Value::Object(map) => map
                .iter()
                .filter_map(|(k, v)| Some(format!("{k}={}", sub(v.as_str()?))))
                .collect::<Vec<_>>()
                .join(","),
            _ => return Err("A mount is a string or an object".into()),
        };
        let (spec, bad) = mount(&spec, &local_text)?;
        if bad {
            risky.push(format!("mount {spec}"));
        }
        run.extend(["--mount".into(), spec]);
    }
    for (key, value) in &parsed.container_env {
        if key.is_empty() || key.contains('=') {
            return Err(format!("{key:?} is not an environment variable name"));
        }
        run.extend(["-e".into(), format!("{key}={}", sub(value))]);
    }
    if let Some(name) = user(&parsed.container_user)? {
        run.extend(["-u".into(), name]);
    }
    let (args, args_risky) = run_args(&parsed.run_args.iter().map(|a| sub(a)).collect::<Vec<_>>())?;
    run.extend(args);
    risky.extend(args_risky);
    Ok(Plan {
        name: parsed.name.unwrap_or(base),
        image,
        run,
        workspace,
        remote_user: user(&parsed.remote_user)?,
        risky,
        ignored: parsed
            .other
            .keys()
            .filter(|k| k.as_str() != "$schema")
            .cloned()
            .collect(),
        post_create: commands(&parsed.post_create_command)?,
        post_start: commands(&parsed.post_start_command)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_and_trailing_commas_are_read() {
        let text =
            "{\n // a comment\n \"image\": \"a//b\", /* more */\n \"runArgs\": [\"--init\",],\n}";
        let value: Value = serde_json::from_str(&jsonc(text)).unwrap();
        assert_eq!(value["image"], "a//b");
        assert_eq!(value["runArgs"][0], "--init");
    }

    #[test]
    fn a_config_becomes_run_options_with_its_risks() {
        let local = Path::new("/home/me/app");
        let config = Path::new("/home/me/app/.devcontainer/devcontainer.json");
        let text = r#"{
            "name": "App",
            "build": { "dockerfile": "Dockerfile", "context": "..", "args": { "V": "1" } },
            "containerEnv": { "HOME_DIR": "${containerWorkspaceFolder}" },
            "remoteUser": "vscode",
            "runArgs": ["--cap-add=SYS_PTRACE", "--network", "bridge", "--init"],
            "mounts": ["source=/var/run/docker.sock,target=/var/run/docker.sock,type=bind"],
            "postCreateCommand": "make setup",
            "forwardPorts": [3000]
        }"#;
        let plan = plan(local, config, text).unwrap();
        assert_eq!(plan.name, "App");
        assert_eq!(plan.workspace, "/workspaces/app");
        assert!(
            matches!(&plan.image, Image::Build { args, .. } if args == &[("V".into(), "1".into())])
        );
        assert_eq!(
            plan.run[..2],
            [
                "--mount",
                "type=bind,source=/home/me/app,target=/workspaces/app"
            ]
        );
        assert!(plan.run.contains(&"HOME_DIR=/workspaces/app".into()));
        assert_eq!(plan.risky.len(), 2, "{:?}", plan.risky);
        assert!(plan.risky.iter().any(|r| r.contains("docker.sock")));
        assert_eq!(plan.remote_user.as_deref(), Some("vscode"));
        assert_eq!(plan.post_create, [vec!["/bin/sh", "-c", "make setup"]]);
    }

    #[test]
    fn mounts_and_builds_outside_the_project_are_risky() {
        let at = |text: &str| {
            plan(
                Path::new("/home/me/app"),
                Path::new("/home/me/app/.devcontainer/devcontainer.json"),
                text,
            )
            .unwrap()
            .risky
        };
        assert!(at(r#"{"image": "x"}"#).is_empty());
        let home = at(r#"{"image": "x", "mounts": ["source=/home/me/.ssh,target=/k,type=bind"]}"#);
        assert_eq!(home.len(), 1);
        let sneaky =
            at(r#"{"image": "x", "mounts": ["source=/home/me/app/../.aws,target=/k,type=bind"]}"#);
        assert_eq!(sneaky.len(), 1);
        let inner =
            at(r#"{"image": "x", "mounts": ["source=/home/me/app/data,target=/d,type=bind"]}"#);
        assert!(inner.is_empty());
        let volume = at(r#"{"image": "x", "mounts": ["source=cache,target=/c,type=volume"]}"#);
        assert!(volume.is_empty());
        let context = at(r#"{"build": {"dockerfile": "Dockerfile", "context": "../../.."}}"#);
        assert_eq!(context.len(), 1, "{context:?}");
        assert!(at(r#"{"build": {"dockerfile": "Dockerfile", "context": ".."}}"#).is_empty());
        let mount =
            at(r#"{"image": "x", "workspaceMount": "source=/home/me,target=/w,type=bind"}"#);
        assert_eq!(mount.len(), 1);
    }

    #[test]
    fn unsupported_configs_and_options_are_refused() {
        let at = |text: &str| plan(Path::new("/p"), Path::new("/p/.devcontainer.json"), text);
        assert!(at(r#"{"image": "x", "features": {"ghcr.io/a/b:1": {}}}"#).is_err());
        assert!(at(r#"{"dockerComposeFile": "c.yml", "service": "a"}"#).is_err());
        assert!(at(r#"{"image": "x", "runArgs": ["-v", "/:/host"]}"#).is_err());
        assert!(at(r#"{"image": "x", "remoteUser": "-u root"}"#).is_err());
        assert!(at(r#"{"image": "--privileged"}"#).is_err());
        assert!(at(r#"{"image": "x", "workspaceFolder": "relative"}"#).is_err());
        assert!(
            at(r#"{"image": "x", "runArgs": ["--privileged"]}"#)
                .unwrap()
                .risky
                == ["--privileged"]
        );
    }
}
