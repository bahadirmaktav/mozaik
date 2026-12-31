# Status

The current state, kept short: edit the lines of the module that changed instead of appending a
section per change. What each release delivered and the checks run for it up to v0.28.0 are in
[the archive](history/status-to-v0.28.md); later ones are in Git's history and the release notes.
The manual checks are listed in [VALIDATION](VALIDATION.md), the reasons in
[the decisions](decisions/README.md).

Current release: **v0.31.0** (2026-12-27).

## Automated checks

Unit tests, the production offline test, Rust tests, Clippy and the Playwright suite pass on
Windows. Playwright runs in headless Edge with a faked backend: it proves neither WebView2 nor
WebKitGTK behavior. CI runs the same checks on Windows and Ubuntu 24.04.

## Modules

Every module below is implemented and covered by unit or browser tests. "Native" says what was
exercised in the desktop app or with the real tools; everything else is still open there.

| Module                     | Native evidence                                                                                                                                                                                                                                                                                                                                      | Open                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Workspace                  | The app builds and starts on Windows                                                                                                                                                                                                                                                                                                                 | Two windows, modifier keys and AltGr, crash recovery, a module opened in a new window                                     |
| Text Editor                | File reads, saves and encodings in Rust tests                                                                                                                                                                                                                                                                                                        | Dialogs, drag and drop, IME, recent lists                                                                                 |
| Terminal                   | -                                                                                                                                                                                                                                                                                                                                                    | [Terminal](validation/terminal.md)                                                                                        |
| File Manager               | File operations in Rust tests                                                                                                                                                                                                                                                                                                                        | [File Manager](validation/file-manager.md)                                                                                |
| Tasks                      | The sandbox's fake `claude` and JIRA mock in the Windows app: start, commit, interrupt, Stop, failed turn, Continue, Done, restart after a crash                                                                                                                                                                                                     | A real Claude, Codex or OpenCode turn, GitLab, a real JIRA, a second Claude profile                                       |
| Excalidraw, Mermaid, Notes | -                                                                                                                                                                                                                                                                                                                                                    | [Excalidraw](validation/excalidraw.md), [Mermaid and Notes](validation/notes-and-mermaid.md)                              |
| Calculator                 | -                                                                                                                                                                                                                                                                                                                                                    | [Calculator](validation/calculator.md)                                                                                    |
| Agent                      | Outside the app: Claude Code 2.1.358's stream-json (a turn, an allowed permission, a mode change, an interrupt) read by the chat's model; a real codex-cli 0.172.0 turn through `agent/codex.rs` (a command run in its sandbox); a real OpenCode 1.19.6 turn through `agent/opencode.rs` (an allowed command) and its list, read, rename and archive | The sessions in the Windows app with real Claude, Codex and OpenCode, continued, renamed and removed conversations, Linux |
| IDE                        | Outside the app: a GDB 16.3 session on a MinGW program, real Cargo and lldb-dap                                                                                                                                                                                                                                                                      | [IDE](validation/ide.md), [debugging](validation/ide-debugging.md), a SonarQube Server                                    |
| IDE remote targets         | In the Windows app: a container's CMake target run and debugged, an SSH connection (one password question); Rust tests on real Docker and SSH                                                                                                                                                                                                        | Linux, an installed package's agents, the release workflow's agent job ([IDE](validation/ide.md))                         |

## Platform checks still required

- Windows 10/11 WebView2: input/IME, clipboard, native picker/drop, Right Ctrl/AltGr reporting,
  crash recovery, independent windows and installer smoke.
- Hyprland and GNOME Wayland: the same checks, compositor modifier conflicts, GTK file dialogs and
  WebKitGTK rendering.
- Startup, idle memory/CPU, resizing and large files measured on each target.

Known limits: [limits](validation/limits.md).
