# IDE

The repository's `AGENTS.md` applies too. Paths are from the repository root unless they are
files of this folder.

Processes it may start: `docs/agents/boundaries.md`, "Processes". Requests (SonarQube): "Offline
and network" there.

## Boundaries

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
  of its panel (a plain tree that opens, creates, renames, moves and trashes files), but no
  language features or Git there.

- Remote targets (`docs/decisions/058-remote-targets.md`): the
  Dev Containers and Remote - SSH features open an IDE project on a Linux container or SSH
  host through the `mozaik-remote` agent. The target belongs to the project; the coding agent
  panels are unavailable in a remote project. Remote files keep every save, revision,
  encoding and recovery rule; recovery and settings stay local. A feature cannot be turned off
  while one of its connections is open.

## Files

- The root holds the IDE as a whole: `definition.ts` (its panels), `panels.ts` and `Panel.tsx` (a
  project's bottom panel: view, output channel, terminals; its status bars), `Status.tsx`,
  `Sections.tsx`, `fileTabs.ts` and `FileTab.tsx` (images and other files that are not text),
  `agents.ts` and `AgentPanel.tsx` (Claude Code, Codex and OpenCode sessions; minimized, the panel
  leaves the layout and the sessions go on), `agentSaved.ts` (the sessions a project was left with;
  nothing of it may hold or fail the IDE's opening), `quick.ts` (the palette's file and symbol modes),
  `channels.ts` and `Output.tsx`, `features.ts`, `IdeSettings.tsx`, pure `model.ts`, `remote.ts`
  (Dev Containers: attach, the agent's copy after confirmation, the folder walk, disconnecting
  targets no project uses).
- `project/`: `projects.ts` (per-panel root, lazy tree, Git state, search), the sidebar
  `Project.tsx` with `Explorer.tsx`, `Search.tsx`, `SourceControl.tsx`, `Outline.tsx`;
  `refresh.ts` (server refresh requests).
- `editor/`: `CodeEditor.tsx`, `editors.ts` (view registry, reveal and back/forward history,
  diagnostics, results, the App host), `codeViews.ts` (a file's other views in editor groups),
  `lsp.ts` (servers per project root, a workspace that keeps files open while their document is
  open, navigation, confirmed multi-file edits, formatting, symbols), `minimap.ts`,
  `inlayHints.ts`, `cppThemes.ts` and `semanticTokens.ts` (clangd's tokens).
- `git/`: `diffs.ts` and `Diff.tsx` (comparisons), `gitGutter.ts` (lines differing from the staged
  text), `GitGraph.tsx` with pure `graphModel.ts`.
- `build/`: `cmake.ts` and `cargo.ts` (per-project state, pick lists, steps, run), `cargoModel.ts`
  (rustc's messages), `buildSystem.ts` (CMake or Cargo for Run and Debug), pure `buildOutput.ts`.
- `debug/`: `debug.ts` (the one session, DAP client, breakpoints and watches per project), pure
  `debugModel.ts`, `debugEditor.ts` (breakpoint gutter, paused line, Debug Hover),
  `RunAndDebug.tsx`, `DebugValues.tsx`, `DebugConsole.tsx` (console and floating toolbar).
- `testing/`: `testing.ts` (tests and results), pure `testModel.ts`, `TestingView.tsx`;
  `coverage.ts` (the report, stale files, tabs), pure `coverageModel.ts` (LCOV and Cobertura),
  `CoverageView.tsx`, the read-only `CoverageFile.tsx`.
- `analysis/`: `analysis.ts` (clang-tidy runs, stale findings, fix previews), pure
  `analysisModel.ts`, `Problems.tsx`, `FixPreview.tsx`, `lint.ts` (a code editor's marks, the
  server's and others together); `sonar.ts` (the fetched analysis, issues placed in the working
  tree through Git and the editor's text), pure `sonarModel.ts`, `SonarView.tsx`.
- `todos/`: the TODOs view and its marks.
- Adapters in `src/services/`: `ide.ts`, `cmake.ts`, `rust.ts`, `debug.ts`, `coverage.ts`,
  `analysis.ts`, `sonar.ts`. Styles: one file per folder, `ide.css` for the shell, `views.css` for
  the sidebar and bottom panel views.

## Rust

- `src-tauri/src/ide/cargo.rs`: Rust (`docs/decisions/033-rust.md`): rustup's tools,
  rust-analyzer's settings (built in Rust, its configuration requests answered there),
  Cargo's targets from metadata, build steps, run launches and the debugger toolchain.
- `src-tauri/src/ide/project.rs`: project roots, `.gitignore`-aware file walk, line search and
  revision-checked replace, per-project settings (including CMake choices).
  `src-tauri/src/ide/cmake/`: kits, presets, File API targets, configure/build jobs with
  cancellable process trees, run targets, CTest (`ctest.rs`) and clangd's compilation
  database.
  `src-tauri/src/ide/debug.rs`: debug adapter detection (compiler from CMake's record), the
  allowlisted DAP bridge on `ide/lsp.rs`'s processes, launch requests, `.mozaik/debug.json`
  and per-project `debug-state.json` in app data.
  `src-tauri/src/ide/git.rs`: fixed Git commands (status, committed and staged text, stage,
  unstage, discard with literal pathspecs; whether a commit exists, a file's text at a commit
  and the files changed since one, for SonarQube; a commit's changed files and their text, for
  the Source Control graph). `src-tauri/src/ide/sonar.rs`: the SonarQube
  connection per project (`sonar.json`), the token in `secrets.rs`'s `credentials.json`, read-only GETs
  with same-origin redirects only, `sonar-project.properties` read (never a token), target,
  issues and Quality Gate. `src-tauri/src/ide/lsp.rs`: window-owned language server processes with framed stdio.
  `src-tauri/src/ide/analysis.rs`: clang-tidy detection and settings (`analysis.json`), runs on
  `cmake::jobs` with `--export-fixes` read by a small LLVM-YAML reader, text fallback,
  protocol positions and SHA-256 checks before fixes apply.
- `src-tauri/src/ide/agent_sessions.rs`: which agent conversations a project was left with, which
  process shows them, and whether their files are still there (decision 057).
- `src-tauri/src/remote.rs` with `remote/`: `mozaik-remote://` locations, the connected targets,
  `docker.rs` (the CLI with fixed argument vectors, hex container ids, the agent copied as a tar
  stream), `files.rs` (remote read, save, listing with `files.rs`'s decoding), `terminal.rs`
  (the user's shell on the target, with `terminal.rs`'s events; `terminal-core/runtime.ts` uses
  the `remote_` commands for a remote folder), `cmake.rs` (configure, build and clean with the
  target's `cmake`, the File API reply through the agent; `ide/cmake/steps.rs` hands remote
  roots to it), `ctest.rs` (the target's `ctest`, with the local parser), `debug.rs` (the
  target's GDB over the agent, DAP paths translated; `ide/debug/adapters.rs` holds the local
  adapters and the request filter both use), `lsp.rs` (the target's clangd, URIs swapped),
  `framed.rs` (the framed stdio bridge both share), `git.rs` (the target's `git` for
  `ide/git.rs`'s `Top`), `search.rs` (quick open, search and replace), `watching.rs` (folder
  watches on the target, reported as `disk-change`), `devcontainer.rs` (the supported
  `devcontainer.json` subset as Docker options) and `up.rs` (Open Folder in Container: build,
  run, labels, confirmed lifecycle commands), `ssh.rs`, `askpass.rs` and `connect.rs` (Remote -
  SSH: the host check, the probe, the agent's copy, `ssh`'s questions through Mozaik's askpass
  mode). Local IDE
  commands refuse remote roots with `NOT_REMOTE` (`ide/project.rs`), as does `directory::resolve`.
- `src-tauri/src/ide/coverage.rs`: the coverage report chosen per project in a native dialog
  (path in app data `coverage.json`), read with a size limit, and source file times.

## Checks

`npm run check` (with `-- --rust` after a Rust change), then the feature's browser tests, for example
`npx playwright test ide-debug`; `ls tests/e2e` lists them, all with the fake backend of
`tests/e2e/ide-support.ts`. Decisions: `docs/decisions/README.md`; native checks: `docs/validation/ide.md`
and `ide-debugging.md`.
