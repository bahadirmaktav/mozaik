//! Opens a web address the user clicked in the system's default browser. Mozaik itself sends
//! no request; the address goes to the system as it is, never through a shell.

const MAX_ADDRESS: usize = 8192;

/// The address, if it is an ordinary web one.
fn web_address(url: &str) -> Result<String, String> {
    let refused = || "Only http and https addresses can be opened".to_owned();
    if url.len() > MAX_ADDRESS || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(refused());
    }
    let parsed = reqwest::Url::parse(url).map_err(|_| refused())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(refused());
    }
    Ok(parsed.into())
}

#[tauri::command]
pub async fn open_web_address(url: String) -> Result<(), String> {
    let address = web_address(&url)?;
    crate::directory::blocking(move || {
        open::that_detached(&address).map_err(|e| format!("The browser could not be opened: {e}"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::web_address;

    #[test]
    fn only_web_addresses_reach_the_system() {
        assert_eq!(
            web_address("https://example.com/a?b=1#c").unwrap(),
            "https://example.com/a?b=1#c"
        );
        for refused in [
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\System32\\calc.exe",
            "\\\\server\\share",
            "javascript:alert(1)",
            "ms-settings:display",
            "https://exa mple.com",
            "https://example.com/\nnext",
            "",
        ] {
            assert!(web_address(refused).is_err(), "{refused}");
        }
    }
}
