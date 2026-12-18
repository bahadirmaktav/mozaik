# Product boundaries in full

The complete rules that `AGENTS.md` summarizes. They are as binding as `AGENTS.md`. Read the
sections of the modules you change, and "Offline and network" or "Processes" before any change
that sends a request or starts a program.

Mozaik V0.8 is an offline, minimalist desktop workspace built with Tauri 2, Rust, React,
TypeScript, Vite, CodeMirror 6, xterm.js, portable-pty, Excalidraw, Mermaid, an LSP client,
CMake and a DAP client.
It targets Windows and Linux Wayland.

These invariants must remain true:

## Windows and startup

- One OS window is one independent workspace. Every new window starts empty, except a window
  the user opens with the File Manager's **Open in IDE (New Window)**, `mozaik -i <path>` or
  Add to Workspace: IDE with Ctrl+Shift+Enter in a window in use, which starts with an IDE on
  that folder, a window opened for another module with Ctrl+Shift+Enter in the launcher or on a
  palette Add command, which starts with that module (`052`), one `mozaik -t <file>` opens outside a Mozaik terminal, which starts with that
  file, and a window the user reloads with **Developer: Reload Window**, which reopens its IDE
  folder (`docs/decisions/004-file-manager.md`, `022`, `030`). `mozaik -t` in a Mozaik terminal
  opens the file in that terminal's window through `requests.rs` (a per-process request
  folder, no socket).
- Never restore a previous panel layout at startup. Crash recovery restores document content,
  not the workspace layout or original file automatically. The only reopening is explicit:
  the first Excalidraw (or Mermaid) opened in a session reopens the drawing (or diagram) files
  that were open before (see `docs/decisions/006-excalidraw.md` and `008-mermaid.md`), and a
  layout template the user opens from the palette, which lays out fresh modules only
  (`docs/decisions/018-layout-templates.md`).

## Plugins

- The trusted built-in plugins are Text Editor, Terminal, File Manager, Tasks, Excalidraw,
  Mermaid, Notes, Calculator and the IDE. The IDE is one launcher entry whose panels (project sidebar,
  Code Editor, bottom panel with Problems/Output/Debug Console/Terminal/Run, status bar,
  Changes, file tabs, coding agents) open together or
  from it; only the sidebar is `listed`. A window with an IDE holds only the IDE: other
  modules are added in a new window, only the File Manager and Text Editor it opens on a folder
  float beside it, and an IDE does not join other modules
  (`docs/decisions/027-ide-as-a-whole.md`, `052`).
  Keep plugin type, instance, document, session, and view concepts separate. Do not add a
  runtime plugin loader or speculative SDK.

## Offline and network

- The application is offline: no accounts, cloud sync, telemetry, updater, remote assets,
  analytics, CDN resources, or implicit network requests. The one exception is the IDE's
  SonarQube view (`docs/decisions/028-sonarqube.md`): Rust sends read-only GET requests to the
  SonarQube server the user entered, only when the user connects or refreshes, with a user
  token kept in Mozaik's `credentials.json` (`docs/decisions/037-tokens-in-app-config.md`). No polling, no code sent, no scanner, nothing
  written on the server; the renderer's CSP stays closed to the network. The other exception
  is the Tasks agent board (`docs/decisions/036-tasks-agent-board.md`): Rust's GitLab and JIRA
  requests (tokens in `credentials.json`, same-origin redirects only) and remote
  tasks' `git clone`/`git push` and the task branch's `--ff-only` pull before an instruction
  and on Done (`docs/decisions/047-tasks-one-merge-request-and-finish.md`), only on the user's
  connect, search, start, publish, retry, instruction, merge request refresh or Done, and JIRA requests for search, adding and refreshing issues, and its status list while Settings shows the connected JIRA section. When explicitly enabled in
  Tasks settings, an agent start may transition its JIRA issue and Done may have the same
  session's agent write a report of the work, added as a comment, and then move the issue to
  a chosen status (`docs/decisions/046-tasks-workflow-and-mcp.md`, `047`); nothing polls.

## Processes

- Shell execution exists only as user-driven interactive PTY sessions in the Terminal plugin,
  the IDE bottom panel's Terminal view (the same sessions, started in the project folder
  the first time that view is shown) and the IDE's coding agent panels, where the user's press
  makes the user's shell run `claude`, `codex` or `opencode` in the project folder, names Rust checks
  (`docs/decisions/027-ide-as-a-whole.md`).
  The File Manager starts the programs the user opens in it (decision 045).
  The only other processes are language servers Rust knows by name (clangd, rust-analyzer),
  found on `PATH` (rust-analyzer also through rustup's `rustup which`, never another app's copy)
  or chosen in a native dialog, started when a project file needs them and stopped with their
  panel or window; rust-analyzer gets its settings from Rust only, never a command override,
  and runs offline (`docs/decisions/033-rust.md`), the fixed `git` commands of `ide/git.rs` (read-only ones, plus stage, unstage
  and discard of files the user picks in Source Control), and CMake (`cmake/`, see
  `docs/decisions/011-cmake.md`): the user-started configure/build/clean steps, the kit
  scan's fixed queries (`vswhere`, `<compiler> --version`, `vcvarsall.bat <arch> && set`) and
  a built executable target run in the bottom panel, and CTest (`ide/cmake/ctest.rs`, see
  `docs/decisions/013-testing.md`): listing and running the build folder's tests from the
  IDE's Testing view. Cargo (`ide/cargo.rs`, see `docs/decisions/033-rust.md`) is alike: the
  user-started build/check/clippy/clean steps, the fixed queries `cargo metadata --no-deps
--offline`, `rustc -vV`, `rustc --print sysroot` and `rustup which rust-analyzer`, and a
  built binary or example run in the bottom panel. Rust builds every command line from the
  user's choices; the renderer supplies only names Rust checks (kit, preset, variant, target)
  and a run target's or test's arguments and test names, never a program. Nothing CMake runs on
  its own: no automatic configure or build, and tests are only listed when the Testing
  view is shown (Debug and test runs build their target first because the user asked). The
  debug adapters (`ide/debug.rs`, see `docs/decisions/012-debugging.md`) are GDB's DAP
  interpreter and lldb-dap, found or chosen in a native dialog, one session in the whole
  application; Rust builds their launch request and passes on only the DAP requests the UI
  needs (no `launch`/`attach` from the renderer, no `repl` evaluation, no `runInTerminal`).
  Coverage (`ide/coverage.rs`, see `docs/decisions/015-coverage.md`) only reads an LCOV or
  Cobertura report the user chose in a native dialog; Mozaik runs no coverage tool (a CMake
  target the user builds writes the report). clang-tidy (`ide/analysis.rs`, see
  `docs/decisions/017-code-analysis.md`), found on `PATH` or chosen in a native dialog, runs
  on one file or the files of the active build folder's `compile_commands.json` when the user
  asks (or, if chosen in settings, on a C/C++ file just saved), a few at a time and
  cancellable; clangd gets `--clang-tidy` for the live checks. The settings' default checks and
  compiler warnings are validated names and `-W` flags, never free arguments; clangd reads a
  copy of the compilation database with those warnings from the app's cache
  (`docs/decisions/026-ide-and-file-manager-requests.md`). SonarLint is not shipped (its
  feasibility gate was not passed; SonarQube for IDE's CFamily analyzer is licensed only as
  part of that extension), and Mozaik runs no SonarScanner: SonarQube issues are the server's,
  of the analysis CI made (`docs/decisions/028-sonarqube.md`). A PowerShell terminal may run the one prompt file the
  user chose in Workspace Settings, after their profile (`docs/decisions/020-powershell-prompt.md`);
  Mozaik ships no prompt itself. A Tasks agent (`tasks/agent_terminals.rs`, decision 048) runs
  the user's `claude`, `codex` or `opencode` in an application-owned terminal (OpenCode attached
  to its own `opencode serve` on loopback with a random password; the JIRA report's turn runs
  without a terminal, `tasks/agent_processes.rs`) in the task's own worktree or cache clone, started by the user's Start work, at
  once or at the time the user scheduled while Mozaik runs (`tasks/schedules.rs`, decision 041; Claude with
  the user's picked profile folder, validated by Rust, as `CLAUDE_CONFIG_DIR`, decision 051; whose
  form lists models through `codex app-server`'s `model/list` or `opencode models`, and a chosen
  repository's branches through `git for-each-ref` and its checked-out ones through
  `git worktree list --porcelain`); Git
  writes (worktree add/remove, clone, add, commit, push, and a fetch with `merge --ff-only`)
  happen only in those Mozaik-owned task
  folders, with fixed argument vectors. `mozaik --mcp` exposes only the Tasks tools of decision
  046 and the Notes tools of decision 009, and sends authenticated requests to a running Mozaik process; it opens no port and starts
  work only on an explicit MCP tool call. Settings → General → MCP may run `codex`/`claude`
  `--version` and their fixed `mcp get/add/remove mozaik` commands, or edit OpenCode's global
  config, only to register that server on the user's press (`tasks/mcp_clients.rs`). Do not add background command runners, shell integration,
  terminal path/Git indicators, session persistence, SSH management, custom drawing tools,
  PlantUML or other external renderers, MSVC debugging, attach-to-process, remote or container
  debugging, several debug sessions, debugger downloads, test frameworks other than CTest's tests,
  coverage collection or merging, remote or container builds, other Git write operations (commit, push, branches outside the task folders above), language server
  downloads, or other post-V0.8 modules (the Calculator is the one added since, by
  `docs/decisions/035-calculator.md`: Scientific and Programmer modes, session-only, no Rust).

## IDE

- The IDE is panels in the normal workspace, never a second tab or split system (see
  `docs/decisions/010-ide.md`); its code panels are editor groups, as a Text Editor's are, and one
  file can show in several (`docs/decisions/027-ide-as-a-whole.md`). Its built-in features can be turned off in Settings → IDE →
  Features (`features.ts`, `docs/decisions/024-ide-features.md`); they stay trusted code, not
  loaded plugins. Sidebar, bottom panel and status bar are docked tools: alone
  in their panel, with their own bar instead of a tab strip, no close or maximize, and
  minimized to that bar (the sidebar to its activity bar). Sidebar and bottom panel switch views
  (Explorer/Search/Source Control/Run and Debug/Testing/Coverage/SonarQube/TODOs, Problems/Output/Debug Console/Terminal/Run);
  sidebar views stack folding, resizable sections whose state survives switching views; files
  are never inner tabs. The bottom
  panel sits under the code editors, not under the sidebar; the status bar under the whole IDE.
  Source Control groups Staged Changes and Changes; it stages, unstages and discards (confirmed,
  untracked files to the Trash) but never commits. Changes, search results, images and other files
  that are not text, and a coverage report's files
  (read only) open as tabs among the code editors; a working tree comparison edits the file's document (its code tab opens
  behind it) and reverts single changes. While an IDE is open its code editor area stays (an
  empty area without a tab replaces the last closed tab; a double click on its tab bar adds a
  new file); closing the last IDE closes its code editors and
  comparisons too. IDE messages go to Output → IDE and the status bar, not workspace notices.
  Code documents share the text document store and its save,
  conflict and recovery rules. Server or search edits change open documents in their editors
  (unsaved) and write closed files only after confirmation with a revision check. Project
  settings live in the app config directory, never in the user's repository; the one
  exception is the optional, shareable `.mozaik/debug.json` (a target's args, cwd and env,
  written only by the user's Save in the debug configuration dialog). Breakpoints, watches
  and debugger choices stay in app data. The Text Editor
  stays the simple editor (word wrap and its own status bar, see
  `docs/decisions/002-editor-and-data.md`): it shares the Code Editor's editing shortcuts,
  Find / Replace (`docs/decisions/016-tabs-and-editors.md`), Markdown preview and its
  grammar-based folding and bracket matching (`docs/decisions/031-editor-structure-and-diagrams.md`),
  and may show a folder at the left
  of its panel (a plain tree that opens files, as in Sublime Text), but no language features,
  Git or file operations there.

## File Manager

- The File Manager browses local folders in one Details view. It never deletes permanently
  without an explicit confirmed action, never overwrites without a Replace decision, never
  runs scripts (it opens text files, scripts included, as Text Editor tabs, other files in
  their default application), and starts only the programs the user opens there (`.exe`,
  `.msi`, `.msix`, `.msc`, an executable ELF on Linux; with no arguments, as Explorer does; a
  `.lnk` is read, not launched, and one that points to a program starts that program; see
  `docs/decisions/045-file-manager-programs.md`), shares cut and copied files with every window, searches names (not contents) in the shown folder and its subfolders
  from its search box, lists drives on its This PC page, and keeps content search, previews,
  archives, remote
  file systems and OS drag-and-drop out of scope (see `docs/decisions/004-file-manager.md`).

## Tasks

- Tasks is one application-wide panel over tasks with labels (shown all, without a label or
  by one label; `docs/decisions/038-tasks-labels.md`), four statuses (To Do, In Progress, In
  Review, Done), manual order,
  priorities and a Markdown description, stored in one local JSON file owned by
  Rust. Never delete a task without confirmation, never overwrite a damaged or newer
  `tasks.json`, and keep search, other filters, due dates, reminders, subtasks, task context
  menus, sync and SQLite out of scope (see `docs/decisions/005-tasks.md`). From 900 px it is a
  Kanban board whose tasks can be handed to one coding agent session each, in a local worktree
  or a GitLab clone that publishes one merge request and never opens another; agent work moves
  its card to In Progress and In Review, the user moves it only while the agent is stopped (In
  Review commits and publishes, Done finishes whatever its merge request's state, To Do, as
  Cancel, ends the session after a question and keeps unfinished work: committed to the local task
  branch, or its folder set aside), a Done task's session is closed, deleting a Done task never
  fails over its folder, and dirty or unpushed task
  folders are never removed (`docs/decisions/036-tasks-agent-board.md`, `047`, `049`, `050`).
  A task without agent work moves freely, and To Do → In Progress starts its agent with the
  Start work choices kept for it. A new task is local or
  one of the user's assigned JIRA issues, picked by searching; a JIRA task's title,
  description, priority and labels are JIRA's and read only, Start work's prompt is made from
  the task and the user may only add to it, its choices are read only once started, and its column is Mozaik's alone (`docs/decisions/040-tasks-one-board.md`).

## Excalidraw

- Excalidraw is the unmodified Excalidraw editor in a panel, pinned to an exact version. Its
  toolbar, canvas, menus and shortcuts stay as they are; only file actions that would write
  outside Mozaik's save path are replaced. Drawings are local `.excalidraw` files with one
  tab per file, autosave only once bound to a file, revision checks and atomic saves. No
  collaboration, online services, web embeds or remote fonts (see
  `docs/decisions/006-excalidraw.md`).

## Mermaid

- Mermaid renders local `.mmd` files with a pinned, lazy-loaded Mermaid at `securityLevel:
"strict"` with SVG labels; file directives must not lower security. Its preview zooms with
  Ctrl+wheel and moves by dragging. Diagrams follow the drawing
  file rules (Save As for new ones, autosave once bound, one tab per file, revision checks) and
  export SVG/PNG through a native dialog (see `docs/decisions/008-mermaid.md`).

## Notes

- Notes is one application-wide panel over a notes folder chosen in Workspace Settings:
  each note is a `.md` file named by its title and each group a subfolder (hidden entries
  skipped; no tags, search, links or sync). Rust resolves every path inside that folder, saves with revision checks and atomic replaces, never replaces an existing
  name, and only moves notes or groups to the Trash after confirmation. A note changed on disk
  while it has unsaved text waits for Reload or Overwrite (see `docs/decisions/009-notes.md`).

## Permissions and claims

- Do not expose broad filesystem, process, shell, or navigation permissions to the renderer.
  Native capabilities belong behind narrow, validated Rust commands and minimal Tauri
  permissions.
- Never describe configuration, a successful build, browser tests, or CI YAML as proof that a
  native platform works. Record only tests that were actually run in that environment.
