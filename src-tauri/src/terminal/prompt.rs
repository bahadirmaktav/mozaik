//! What a shell is given for its prompt: the PowerShell prompt script of the settings, and the
//! report of its current folder that names the tab (decision 054).
use super::shell_stem;
use std::path::Path;

/// PowerShell's prompt, the user's or the shell's own, also prints its folder as OSC 9;9. The
/// user's prompt runs first, so it still sees the last command's `$?`.
pub(super) const REPORT_FOLDER: &str = r#"$global:__MozaikPrompt = $function:prompt
function global:prompt {
  $text = & $global:__MozaikPrompt
  $at = $ExecutionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath
  [Console]::Write("$([char]27)]9;9;`"$at`"$([char]27)\")
  $text
}
"#;

/// PSReadLine marks a completion menu's chosen entry, and selected text, black on white
/// (`ESC[30;47m`), a solid light block in the terminal. While that default stands, the entry is
/// bold underlined cyan instead: text only, as the light themes swap the palette's black and
/// white. A selection color of the user's own is kept.
pub(super) const SELECTION_COLOR: &str = r#"if ((Get-Module PSReadLine) -and (Get-PSReadLineOption).SelectionColor -eq "$([char]27)[30;47m") {
  Set-PSReadLineOption -Colors @{ Selection = "$([char]27)[1;4;36m" }
}
"#;

/// The variable that makes Command Prompt or Bash print its folder with each prompt. Other
/// shells take none; those that report their folder themselves (OSC 7) are heard too.
pub(super) fn folder_env(program: &str) -> Option<(String, String)> {
    let set = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    match shell_stem(program).as_str() {
        "cmd" => {
            let own = set("PROMPT").unwrap_or_else(|| "$P$G".into());
            Some(("PROMPT".into(), format!("$e]9;9;$P$e\\{own}")))
        }
        "bash" => {
            let report = r#"printf '\033]9;9;"%s"\033\\' "$PWD""#;
            let command = match set("PROMPT_COMMAND") {
                Some(own) => format!("{own}; {report}"),
                None => report.to_owned(),
            };
            Some(("PROMPT_COMMAND".into(), command))
        }
        _ => None,
    }
}

/// Windows PowerShell or PowerShell 7, the shells the prompt setting applies to.
pub(super) fn powershell(program: &str) -> bool {
    Path::new(program).file_stem().is_some_and(|s| {
        matches!(
            s.to_string_lossy().to_lowercase().as_str(),
            "pwsh" | "powershell"
        )
    })
}
/// Runs the prompt script after the user's profile and stays interactive. The text goes
/// encoded, never joined into a command line, and as a command it is not subject to the
/// script execution policy (Windows PowerShell's default refuses every `-File`).
pub(super) fn prompt_args(script: &str) -> [String; 3] {
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    ["-NoExit".into(), "-EncodedCommand".into(), base64(&utf16)]
}
pub(super) fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..4 {
            text.push(if i <= chunk.len() {
                DIGITS[(n >> (18 - 6 * i) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    text
}
