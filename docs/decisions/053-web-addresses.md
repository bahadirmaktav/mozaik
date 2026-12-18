# 053: Web addresses open in the system's browser

Status: accepted (2026-12-18). The user asked that addresses in terminals (Claude sessions
included), the Text Editor and the Code Editor open in the default browser.

- **Where.** A click in a terminal (written out or as an OSC 8 link) and on a Markdown preview's
  link; Ctrl+click in an editor, where a plain click places the cursor, as in VS Code. An address
  wins over the Code Editor's Ctrl+click go to definition.
- **What.** Only `http` and `https`. The renderer passes the address to `open_web_address`
  (`src-tauri/src/links.rs`), which parses it again and hands it to the system without a shell.
  Files, `mailto:` and application schemes are refused: text in a terminal is not trusted.
- **Offline stays.** Mozaik itself requests nothing and no address opens without a click.
