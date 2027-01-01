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
  Changes, file tabs) open together or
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
  The IDE's remote targets (`docs/decisions/058-remote-targets.md`)
  add Rust's `ssh` connection to a host the user connects to, authenticated by the user's
  OpenSSH with nothing stored by Mozaik, and Docker's image pulls and builds on the user's
  Open Folder in Container or Rebuild; nothing reconnects at startup. While one `ssh` runs, its
  askpass questions reach Mozaik over a loopback listener guarded by a random token, closed
  when that `ssh` ends.

- A click on an http(s) address opens it in the system's default browser (`links.rs`,
  `docs/decisions/053-web-addresses.md`). Mozaik sends no request itself, and no other scheme opens.

## Processes

- PlantUML diagrams are drawn by the user's own `plantuml.jar`, chosen in Settings, with the Java on
  `PATH` (`plantuml.rs`, `docs/decisions/056-plantuml.md`): started for a shown diagram or a
  shown Markdown preview's PlantUML block, in its SANDBOX profile, ended after 30 seconds. Mozaik downloads neither.
- Shell execution exists only as user-driven interactive PTY sessions in the Terminal plugin,
  the IDE bottom panel's Terminal view (the same sessions, started in the project folder
  the first time that view is shown). The IDE runs no coding agent itself: its Open in Agent
  command hands the folder to the Agent module (decision 059).
  The File Manager starts the programs the user opens in it (decision 045).
  The only other processes are language servers Rust knows by name (clangd, rust-analyzer),
  found on `PATH` (rust-analyzer also through rustup's `rustup which`, never another app's copy)
  or chosen in a native dialog, started when a project file needs them and stopped with their
  panel or window; rust-analyzer gets its settings from Rust only, never a command override,
  and runs offline (`docs/decisions/033-rust.md`), the fixed `git` commands of `ide/git.rs` (read-only ones, plus stage, unstage
  and discard of files the user picks in Source Control), and CMake (`ide/cmake/`, see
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
  config, only to register that server on the user's press (`tasks/mcp_clients.rs`). An Agent
  session (`agent.rs`, decision 059) runs the user's `claude` with its fixed stream-json arguments, or
  `codex app-server --stdio` with Tasks' Codex limits, or `opencode serve` on a loopback port with
  its own password and the mode's permissions, in the local folder the user chose, started by
  the session's first message (or by the next one after a choice that needs a new start; Claude
  also by a new session as it shows, a `/`, the context ring or the MCP servers opened before it, without a turn) and ended
  with its row, tab or window; a short-lived `codex app-server` lists Codex's models and a folder's
  threads, reads, names or archives one, as a short-lived `opencode serve` (and `opencode models`)
  does for OpenCode's, on the user's action. The Agent's profile menu runs `claude auth status
--json` for each Claude profile when it opens, and `claude auth login` (Claude opens the
  browser; at most ten minutes) or `claude auth logout` for one on the user's press,
  each with that profile's `CLAUDE_CONFIG_DIR` (`agent/auth.rs`). Do not add background command runners, shell integration
  (except the folder report that names a terminal's tab, `docs/decisions/054-terminal-tab-names.md`),
  terminal path/Git indicators, session persistence, SSH management or remote and container
  builds and debugging beyond decision 058's IDE targets, custom drawing tools,
  PlantUML or other external renderers, MSVC debugging, attach-to-process, several debug sessions, debugger downloads, test frameworks other than CTest's tests,
  coverage collection or merging, other Git write operations (commit, push, branches outside the task folders above), language server
  downloads, or a module without its decision record (the Calculator, 035, and the Agent, 059,
  are the ones added since V0.8).

- Decision 058 lets the IDE run on a Linux container or SSH host
  through Mozaik's shipped `mozaik-remote` agent, started by `docker exec -i`/`podman exec -i`
  or `ssh` with argument vectors Rust builds from validated names. On the target the agent
  starts only the processes this list allows locally, never the coding agents or Tasks
  agents, and runs no free command; `devcontainer.json`'s post-create commands run only after
  the user confirms their exact text.

## Modules

What each module does, may do and leaves out: `src/plugins/<module>/AGENTS.md` (Tasks, File Manager,
Excalidraw, Mermaid, Notes, IDE), as binding as this file.

## Permissions and claims

- Do not expose broad filesystem, process, shell, or navigation permissions to the renderer.
  Native capabilities belong behind narrow, validated Rust commands and minimal Tauri
  permissions.
- Never describe configuration, a successful build, browser tests, or CI YAML as proof that a
  native platform works. Record only tests that were actually run in that environment.
