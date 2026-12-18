//! A prompt too long for a command line goes to the agent through a file.
use super::*;

/// A longer prompt goes through a file: Windows takes at most 32767 characters of command line.
const PROMPT_ARGUMENT: usize = 16_000;

pub(super) fn prompt_file(app: &tauri::AppHandle, task_id: &str) -> PathBuf {
    app.state::<Sessions>()
        .prompts()
        .join(format!("{task_id}.md"))
}

/// The prompt as an argument, or, when it is too long for a command line, a request to read
/// it from a file of Mozaik's.
pub(super) fn prompt_argument(
    app: &tauri::AppHandle,
    task_id: &str,
    prompt: &str,
) -> Result<(String, bool), String> {
    if prompt.encode_utf16().count() <= PROMPT_ARGUMENT {
        return Ok((prompt.to_owned(), false));
    }
    let file = prompt_file(app, task_id);
    fs::create_dir_all(app.state::<Sessions>().prompts())
        .and_then(|_| fs::write(&file, prompt))
        .map_err(|error| format!("The prompt could not be written: {error}"))?;
    let shown = crate::ide::git::plain(&file);
    Ok((
        format!(
            "Your whole task is written in Markdown in the file {}. Read all of it first, then do it.",
            shown.display()
        ),
        true,
    ))
}
