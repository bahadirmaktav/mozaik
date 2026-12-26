//! The container transport: the user's `docker` CLI with fixed argument vectors. Container
//! ids come from `docker ps` and are checked as hex before they reach a command line; nothing
//! runs inside a container but Mozaik's own agent.
use crate::background::NoWindow;
use serde::{Deserialize, Serialize};
use std::{
    env,
    io::Write,
    path::PathBuf,
    process::{Child, Command, Stdio},
};

/// Where the agent lives in a container: `/tmp` exists in every Linux image and needs no
/// home folder; a cleaned `/tmp` only means copying the agent again.
const HOME: &str = "/tmp/.mozaik-server";

fn executable(path: &std::path::Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file())
}

/// `docker` on PATH, else Docker Desktop's own folders (a per-user install is not on the
/// PATH of programs started before it).
fn program() -> Result<PathBuf, String> {
    let name = if cfg!(windows) {
        "docker.exe"
    } else {
        "docker"
    };
    let on_path = env::var_os("PATH")
        .into_iter()
        .flat_map(|path| env::split_paths(&path).collect::<Vec<_>>())
        .map(|dir| dir.join(name));
    let known = [
        env::var_os("LOCALAPPDATA")
            .map(|d| PathBuf::from(d).join("Programs/DockerDesktop/resources/bin/docker.exe")),
        env::var_os("ProgramFiles")
            .map(|d| PathBuf::from(d).join("Docker/Docker/resources/bin/docker.exe")),
    ];
    on_path
        .chain(known.into_iter().flatten().filter(|_| cfg!(windows)))
        .find(|path| executable(path))
        .ok_or_else(|| "Docker was not found; install Docker or add it to PATH".into())
}

fn docker() -> Result<Command, String> {
    let mut command = Command::new(program()?);
    command.no_window().stdin(Stdio::null());
    Ok(command)
}

/// The command's standard output, or its error text.
fn output(command: &mut Command) -> Result<String, String> {
    let output = command
        .output()
        .map_err(|e| format!("Docker could not be started: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let error = String::from_utf8_lossy(&output.stderr);
        Err(match error.trim() {
            "" => "Docker failed without a message".into(),
            error => format!("Docker: {error}"),
        })
    }
}

fn container_id(id: &str) -> Result<&str, String> {
    if (12..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(id)
    } else {
        Err("Not a container id".into())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
    pub status: String,
}

#[derive(Deserialize)]
struct Listed {
    #[serde(rename = "ID")]
    id: String,
    #[serde(rename = "Names")]
    names: String,
    #[serde(rename = "Image")]
    image: String,
    #[serde(rename = "Status")]
    status: String,
}

fn parse_containers(text: &str) -> Vec<Container> {
    text.lines()
        .filter_map(|line| serde_json::from_str::<Listed>(line).ok())
        .filter(|c| container_id(&c.id).is_ok())
        .map(|c| Container {
            id: c.id,
            name: c.names,
            image: c.image,
            status: c.status,
        })
        .collect()
}

pub fn containers() -> Result<Vec<Container>, String> {
    let text = output(docker()?.args(["ps", "--no-trunc", "--format", "{{json .}}"]))?;
    Ok(parse_containers(&text))
}

pub struct Info {
    pub id: String,
    pub name: String,
    pub arch: String,
    pub working_dir: String,
    /// A dev container's `remoteUser`, kept in its label by Mozaik.
    pub remote_user: Option<String>,
}

pub fn inspect(container: &str) -> Result<Info, String> {
    let id = container_id(container)?;
    let text = output(docker()?.args([
        "inspect",
        "--type",
        "container",
        "--format",
        "{{.Id}}\t{{.Name}}\t{{.State.Running}}\t{{.Image}}\t{{.Config.WorkingDir}}\t{{index .Config.Labels \"mozaik.remote_user\"}}",
        id,
    ]))?;
    let fields: Vec<&str> = text.trim_end_matches(['\r', '\n']).split('\t').collect();
    let [full, name, running, image, working_dir, remote_user] = fields[..] else {
        return Err("Docker described the container in an unexpected way".into());
    };
    if running != "true" {
        return Err("The container is not running; start it first".into());
    }
    let image = container_id(image.trim_start_matches("sha256:"))?;
    let architecture = output(docker()?.args([
        "image",
        "inspect",
        "--format",
        "{{.Os}}\t{{.Architecture}}",
        image,
    ]))?;
    let arch = match architecture.trim() {
        "linux\tamd64" => "x86_64",
        "linux\tarm64" => "aarch64",
        other => {
            return Err(format!(
                "Mozaik works in Linux x86_64 and arm64 containers, not {}",
                other.replace('\t', " ")
            ));
        }
    };
    Ok(Info {
        id: container_id(full)?.to_owned(),
        name: name.trim_start_matches('/').to_owned(),
        arch: arch.into(),
        working_dir: working_dir.to_owned(),
        remote_user: Some(remote_user.to_owned()).filter(|u| !u.is_empty() && u != "<no value>"),
    })
}

/// The agent's identity: its build's SHA-256, so another build is never mistaken for it.
pub fn ident(agent: &[u8]) -> String {
    files_core::digest(agent)[..16].to_owned()
}

/// Starts the agent in the container on stdio; a missing agent makes `docker exec` exit with
/// 126 or 127.
pub fn start(container: &str, ident: &str, user: Option<&str>) -> Result<Child, String> {
    let agent = format!("{HOME}/{ident}/mozaik-remote");
    let mut command = docker()?;
    command.args(["exec", "-i"]);
    // A dev container's remoteUser owns what the IDE creates there.
    if let Some(user) = user.filter(|u| !u.is_empty() && !u.starts_with('-')) {
        command.args(["-u", user]);
    }
    command
        .args([container_id(container)?, &agent, "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Docker could not be started: {e}"))
}

/// Copies the agent in as a tar stream on `docker cp`'s input: the archive carries the modes,
/// so the container needs no `chmod` or shell. The shared `locks` folder is writable by every
/// user, as `/tmp` is.
pub fn install(container: &str, agent: &[u8]) -> Result<(), String> {
    let ident = ident(agent);
    let archive = super::tar::archive(&[
        super::tar::Item::Folder(".mozaik-server", 0o755),
        super::tar::Item::Folder(".mozaik-server/locks", 0o1777),
        super::tar::Item::Folder(&format!(".mozaik-server/{ident}"), 0o755),
        super::tar::Item::File(
            &format!(".mozaik-server/{ident}/mozaik-remote"),
            0o755,
            agent,
        ),
    ]);
    let destination = format!("{}:/tmp", container_id(container)?);
    let mut child = docker()?
        .args(["cp", "-", &destination])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Docker could not be started: {e}"))?;
    let written = child
        .stdin
        .take()
        .ok_or("Docker has no input")?
        .write_all(&archive);
    let result = child.wait_with_output().map_err(|e| e.to_string())?;
    if result.status.success() && written.is_ok() {
        Ok(())
    } else {
        Err(format!(
            "The agent could not be copied into the container: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ))
    }
}

/// Runs a Docker command to its end, its output lines going to `say`; its exit code.
pub fn stream(args: &[String], say: &(dyn Fn(String) + Sync)) -> Result<Option<i32>, String> {
    use std::io::{BufRead, BufReader};
    let mut child = docker()?
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Docker could not be started: {e}"))?;
    let (out, err) = (child.stdout.take(), child.stderr.take());
    std::thread::scope(|scope| {
        if let Some(err) = err {
            scope.spawn(|| {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    say(line);
                }
            });
        }
        if let Some(out) = out {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                say(line);
            }
        }
    });
    child.wait().map(|s| s.code()).map_err(|e| e.to_string())
}

/// A container Mozaik made for a local folder: its id, whether it runs, its config's digest.
pub struct Made {
    pub id: String,
    pub running: bool,
    pub config: String,
}

pub fn made_for(local: &str) -> Result<Option<Made>, String> {
    let text = output(docker()?.args([
        "ps",
        "-a",
        "--no-trunc",
        "--filter",
        &format!("label=mozaik.local_folder={local}"),
        "--format",
        "{{.ID}}\t{{.State}}\t{{.Label \"mozaik.config\"}}",
    ]))?;
    Ok(text.lines().find_map(|line| {
        let mut fields = line.split('\t');
        let id = container_id(fields.next()?).ok()?.to_owned();
        let running = fields.next()? == "running";
        let config = fields.next().unwrap_or_default().to_owned();
        Some(Made {
            id,
            running,
            config,
        })
    }))
}

/// Starts a stopped container.
pub fn start_container(id: &str) -> Result<(), String> {
    output(docker()?.args(["start", container_id(id)?])).map(|_| ())
}

/// Removes a container Mozaik made, for a rebuild the user asked for.
pub fn remove(id: &str) -> Result<(), String> {
    output(docker()?.args(["rm", "-f", container_id(id)?])).map(|_| ())
}

/// `docker run -d` with the plan's options; the new container's id.
pub fn run(args: &[String]) -> Result<String, String> {
    let text = output(docker()?.args(args))?;
    container_id(text.trim()).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listed_containers_keep_only_hex_ids() {
        let text = concat!(
            r#"{"ID":"0123456789abcdef","Names":"app-dev","Image":"node:22","Status":"Up 2 hours"}"#,
            "\n",
            r#"{"ID":"--privileged","Names":"x","Image":"y","Status":"z"}"#,
            "\nnot json\n"
        );
        let list = parse_containers(text);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "app-dev");
        assert!(container_id("abc").is_err());
        assert!(container_id("0123456789ab -v").is_err());
    }
}
