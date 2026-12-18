//! PlantUML diagrams (decision 056): the user's own `plantuml.jar`, chosen in Settings, run by
//! the Java on `PATH`. The diagram goes in and the SVG comes out through pipes. PlantUML's
//! SANDBOX profile keeps it from files and addresses a diagram names (`!include`, pictures).
use crate::{background::NoWindow, directory::blocking};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const MAX_SOURCE: usize = 1024 * 1024;
const MAX_OUTPUT: u64 = 32 * 1024 * 1024;
const MAX_ERRORS: u64 = 64 * 1024;
/// Java starts in about a second; a diagram that needs this long is given up.
const LIMIT: Duration = Duration::from_secs(30);

/// `java` on `PATH`, or the one `JAVA_HOME` names.
fn java() -> Option<PathBuf> {
    let name = if cfg!(windows) { "java.exe" } else { "java" };
    let on_path = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    let home = std::env::var_os("JAVA_HOME").map(|home| PathBuf::from(home).join("bin"));
    on_path
        .into_iter()
        .chain(home)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(name))
        .find(|program| crate::ide::lsp::executable(program))
}

fn command(java: &Path, jar: &Path) -> Command {
    let mut command = Command::new(java);
    command
        .args([
            "-Djava.awt.headless=true",
            "-Dfile.encoding=UTF-8",
            "-DPLANTUML_SECURITY_PROFILE=SANDBOX",
            "-jar",
        ])
        .arg(jar)
        // Smetana is PlantUML's own layout: no Graphviz is needed or started.
        .args(["-tsvg", "-pipe", "-charset", "UTF-8", "-Playout=smetana"]);
    command
}

fn read_all(source: impl Read, limit: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    let _ = source.take(limit).read_to_end(&mut bytes);
    bytes
}

/// Runs the command with `input` and returns what it printed, or its error text.
fn run(mut command: Command, input: String, limit: Duration) -> Result<String, String> {
    let mut child = command
        .no_window()
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Java could not be started: {error}"))?;
    let (mut stdin, stdout, stderr) =
        match (child.stdin.take(), child.stdout.take(), child.stderr.take()) {
            (Some(stdin), Some(stdout), Some(stderr)) => (stdin, stdout, stderr),
            _ => return Err("Java could not be started".into()),
        };
    // Each pipe on its own thread: a full one would stop the program and this.
    std::thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let output = std::thread::spawn(move || read_all(stdout, MAX_OUTPUT));
    let errors = std::thread::spawn(move || read_all(stderr, MAX_ERRORS));
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait().map_err(|error| error.to_string())? {
            Some(status) => break status,
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "PlantUML did not finish in {} seconds",
                    limit.as_secs()
                ));
            }
            None => std::thread::sleep(Duration::from_millis(15)),
        }
    };
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    let output = text(output.join().map_err(|_| "PlantUML's output was lost")?);
    let errors = text(errors.join().map_err(|_| "PlantUML's output was lost")?);
    if status.success() {
        return Ok(output);
    }
    let errors = errors.trim();
    Err(if errors.is_empty() {
        format!("PlantUML failed ({status})")
    } else {
        errors.to_owned()
    })
}

/// The SVG element alone, without the XML declaration and what may surround it.
fn svg(output: &str) -> Result<String, String> {
    let found = output.find("<svg").and_then(|start| {
        let end = output.rfind("</svg>")? + "</svg>".len();
        output.get(start..end)
    });
    found
        .map(str::to_owned)
        .ok_or_else(|| "PlantUML drew nothing. A diagram starts with @startuml.".into())
}

#[tauri::command]
pub async fn plantuml_render(app: tauri::AppHandle, source: String) -> Result<String, String> {
    if source.len() > MAX_SOURCE {
        return Err("The diagram is too large".into());
    }
    blocking(move || {
        let jar = crate::preferences::plantuml_jar(&app)?
            .ok_or("Choose plantuml.jar in Settings → Diagrams to draw PlantUML")?;
        if !jar.is_file() {
            return Err(format!("{} is missing", jar.display()));
        }
        let java = java().ok_or("Java was not found. Install it and make sure java is on PATH.")?;
        svg(&run(command(&java, &jar), source, LIMIT)?)
    })
    .await
}

/// The .jar picked in the native dialog for the setting; the draft keeps it until Save.
#[tauri::command]
pub async fn choose_plantuml_jar() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Choose plantuml.jar")
        .add_filter("Java archive", &["jar"])
        .pick_file()
        .await
        .map(|file| file.path().to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A program of the system in Java's place: these tests are of the pipes, not of PlantUML.
    fn system(windows: [&str; 3], unix: [&str; 3]) -> Command {
        let [program, first, second] = if cfg!(windows) { windows } else { unix };
        let mut command = Command::new(program);
        command.args([first, second]);
        command
    }

    #[test]
    fn the_diagram_goes_through_the_program_and_failures_are_told() {
        let echo = || system(["cmd", "/c", "findstr x"], ["sh", "-c", "cat"]);
        let source = "<?xml?><svg>x</svg>\n";
        let output = run(echo(), source.into(), Duration::from_secs(20)).unwrap();
        assert_eq!(svg(&output).unwrap(), "<svg>x</svg>");
        assert!(svg("nothing").is_err());

        let fail = system(
            ["cmd", "/c", "echo ERROR line 2 1>&2 & exit 3"],
            ["sh", "-c", "echo ERROR line 2 >&2; exit 3"],
        );
        let error = run(fail, String::new(), Duration::from_secs(20)).unwrap_err();
        assert_eq!(error, "ERROR line 2");

        let missing = Command::new("mozaik-no-such-java");
        assert!(run(missing, String::new(), LIMIT).is_err());
    }

    #[test]
    fn a_program_that_hangs_is_ended() {
        let hang = system(["ping", "-n", "30"], ["sleep", "30", "0"]);
        let mut hang = hang;
        if cfg!(windows) {
            hang.arg("127.0.0.1");
        }
        let started = Instant::now();
        let error = run(hang, String::new(), Duration::from_millis(400)).unwrap_err();
        assert!(error.contains("did not finish"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn plantuml_runs_closed_to_files_and_the_network() {
        let command = command(Path::new("java"), Path::new("plantuml.jar"));
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        let jar = args.iter().position(|arg| arg == "-jar").unwrap();
        // Properties count only before -jar.
        assert!(args[..jar].contains(&"-DPLANTUML_SECURITY_PROFILE=SANDBOX".into()));
        assert_eq!(args[jar + 1], "plantuml.jar");
    }
}
