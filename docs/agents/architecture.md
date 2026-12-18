# Architecture map

Where each part lives and what it owns. Read the sections of the files you change, and update
them when a file is added, moved or given another job.

## Workspace

- `src/workspace/model.ts`: pure, deterministic, serializable binary split-tree state (a
  split marked `group` divides a Text Editor into editor groups), the floating panels over
  it, and actions. Keep layout math and validity rules independent from React, DOM, and Rust IPC.
- `src/workspace/templates.ts`, `src/services/layouts.ts` and `src-tauri/src/layouts.rs`:
  layout templates (modules and their places, no content) in `layouts.json`.
- `src/workspace/WorkspaceView.tsx`: recursive workspace rendering, panel/tab interaction,
  pointer capture, drop previews, splitters, spatial focus, and maximize presentation.

## Plugin contract and shared layers

- `src/plugins/contract/`: the small typed built-in plugin contract. Extend it only for a
  current, concrete plugin requirement. `workspace.ts` is what the workspace does for modules
  (open text files, a terminal, a module's own files; a palette pick): the App sets each
  handler, and a module reaches another only through it. `src/plugins/boundaries.test.ts`
  fails when a module imports another module's files. Each module defines itself in its `definition.ts`;
  `src/plugins/registry.ts` lists them.
- Modules in `src/plugins/<module>/` import the core (`src/workspace`, `src/services`,
  `src/components`), the shared layers below and `contract`/`shared`, not each other's files
  (`docs/decisions/034-module-boundaries.md`). Shared code that several modules need lives in:
  `src/lib/` (pure helpers: `paths.ts` path keys and URIs, `tree.ts` folder rows, `text.ts`,
  `images.ts`); `src/documents/` (the text document store shared by the Text Editor, IDE and
  File Manager, the window's syntax choices and the large-document policy); and
  `src/editor-core/` (the editors' CodeMirror parts: `editing.ts`, `find.ts` the VS Code-like
  Find / Replace widget, also on a comparison's sides, `theme.ts`, `folding.ts`, `syntax.ts`
  highlighting by file name with `cmakeLanguage.ts`, `places.ts` where a file was left in the
  window's memory, `MarkdownPreview.tsx` with `diagrams.ts`, `markdownLinks.ts` and
  `mermaid.ts`, the pinned lazy Mermaid renderer); `src/terminal-core/` (the terminal sessions,
  xterm.js runtime and view that the Terminal module and the IDE's bottom panel and agents
  share); and `src/files/` (the window's Undo/Redo history of file operations, `history.ts`,
  and the cut and copied files, `clipboard.ts`, shared by File Managers and the IDE Explorer).
  `src/lib/selection.ts` is the row selection of lists.

## Text Editor, Terminal and File Manager

- `src/plugins/text-editor/`: view state, lazy CodeMirror adapter, syntax selection and the
  per-panel folder sidebar (`folders.ts`, `FolderSidebar.tsx`). Hidden views may unmount; document text, selection, and undo state
  must survive tab switches.
- `src/terminal-core/` (the Terminal module's sessions and view): session store independent of views, lazy xterm.js runtime whose
  emulator node is re-parented across remounts, input serialization, output acknowledgements,
  and the default shell setting. Only an explicit tab close may end a session.
- `src/plugins/file-manager/`: per-panel store (location, history, sort, filter, selection)
  independent of views, pure sort/filter/history model, virtualized Details view,
  menus, conflict dialogs and internal drag. Responses carry request tokens; keep stale
  listings from overriding newer navigation.
- `src/editor-core/MarkdownPreview.tsx` and `diagrams.ts`: the Text and Code Editors'
  Markdown preview (a Markdown file opens as it; Mermaid and SVG blocks are drawn as pictures),
  beside or instead of the source, through the safe `components/Markdown.tsx`.
- `src/services/filesystem.ts` and `src/services/pins.ts`: typed adapters for the native
  File Manager commands and the shared pin registry. They must not depend on a panel.

## Tasks and shared components

- `src/plugins/tasks/`: shared tasks document, per-view screen/collapse state and unsaved
  drafts, pure grouping, list/detail view with handle drag. Show saved state only; a draft
  stays until the exact text was saved. `agentSessions.ts` (the task agent sessions from Rust
  events, notifications) and `IntegrationSettings.tsx` (GitLab and JIRA connections).
- `src/services/tasks.ts`: typed adapter for the native tasks commands; `taskAgents.ts`,
  `taskGitlab.ts` and `taskJira.ts` for the agent board.
- `src/components/Menu.tsx`: shared popup menu. `src/components/PanZoom.tsx` with pure
  `panZoomModel.ts`: a picture to zoom and move (Mermaid previews, image tabs). `src/components/Markdown.tsx` with
  `parseMarkdown.ts`: the safe Markdown preview shared by Tasks and Notes.
- `src/plugins/shared/`: `boundFiles.ts`, the store factory for files that autosave once bound
  (identity, path, dirty/saving/conflict state, queued saves, session reopen), used by
  Excalidraw and Mermaid; `order.ts`, order anchors for manual reordering.

## Excalidraw, Mermaid, Notes and Calculator

- `src/plugins/excalidraw/`: drawing store (identity, path, serialized scene, dirty/saving/
  conflict state, queued autosave, session reopen), one React root per drawing re-parented
  across views, Mozaik menu items, and the `browser-fs-access` replacement that sends
  Excalidraw's exports to a native save dialog. Never let Excalidraw write a drawing itself.
- `src/plugins/mermaid/`: diagram store on `boundFiles`, CodeMirror source with live preview
  split, serialized race-checked rendering and SVG/PNG export (`render.ts`).
- `src/plugins/notes/` and `src/services/notes.ts`: the notes folder listing, note texts read
  on demand, unsaved drafts with conflict state, folder watches, and the group tree/page view with
  Edit/Preview.
- `src/plugins/calculator/`: per-instance calculators kept outside the view (`store.ts`), the
  shared expression engine without `eval` (`engine.ts`), Scientific doubles (`scientific.ts`),
  Programmer `bigint`s of a word size (`programmer.ts`), the typed keys (`keys.ts`) and the
  keypad view. Nothing is saved.

## Shortcuts, preferences and Settings

- `src/workspace/shortcuts.ts`: the physical workspace key and the only combinations it takes.
  `src/workspace/keybindings.ts`: the registry of every Mozaik shortcut and the user's changes
  (`matches`), edited in `ShortcutSettings.tsx`; `src/services/preferences.ts` and
  `src-tauri/src/preferences.rs` keep them, the window opacity, the fonts (`fonts.ts`: the
  General font and one per module, see `docs/decisions/019-fonts.md`), the font sizes
  (`moduleZoom.ts`, `ideZoom.ts`, see `docs/decisions/021-themes-and-zoom.md`), the PowerShell prompt
  file, the terminals' scrollback (`terminal-core/scrollback.ts`) and the start folders of new
  terminals and File Managers (empty is home) for all
  windows. `examples/powershell/` holds an example prompt file.
  `src/workspace/Settings.tsx`: Workspace Settings, a search over tabs (General, then one per
  module: Text Editor, IDE, Terminal, File Manager, Tasks, Notes and Calculator) with folding sections;
  each module's shortcuts are in its tab. Changes are a draft until Save; Reset to Default
  resets the shown settings. Programs chosen in a native dialog apply at once. General → MCP
  (`McpSettings.tsx`, `services/mcp.ts`) registers the app-wide `mozaik --mcp` server in coding
  agents; a module's future MCP tools extend that one server.

## IDE

- `src/plugins/ide/`: IDE panels. `codeViews.ts` (a file's other views in editor groups),
  `fileTabs.ts` and `FileTab.tsx` (images and other files that are not text), `agents.ts` and
  `AgentPanel.tsx` (a project's Claude Code, Codex and OpenCode sessions beside the code; minimized, the
  panel leaves the layout and the sessions go on),
  `projects.ts` (per-panel root, lazy tree, Git state, search),
  `panels.ts` (a project's bottom panel: its view, output channel and terminals, created
  lazily; its status bars), `quick.ts` (the palette's file and symbol modes), `diffs.ts` and
  `Diff.tsx` (staged or working tree comparisons),
  `editors.ts` (view registry, reveal and back/forward history, diagnostics, results, the App
  host), `lsp.ts` (servers per project root, a workspace that keeps files open while their
  document is open, navigation, confirmed multi-file edits, formatting, symbols), pure
  `model.ts`, and the lazy views. `src/services/ide.ts` is its typed adapter.
  `cmake.ts` (per-project CMake state, pick lists, configure/build/run actions), `channels.ts`
  and `Output.tsx` (output channels IDE and CMake), pure `buildOutput.ts` (compiler/CMake problems,
  bounded lines) and `IdeSettings.tsx`; `src/services/cmake.ts` is the CMake adapter.
  Debugging: `debug.ts` (the one session, DAP client, breakpoints and watches per project),
  pure `debugModel.ts`, `debugEditor.ts` (breakpoint gutter, paused line, Debug Hover),
  `RunAndDebug.tsx`, `DebugValues.tsx` and `DebugConsole.tsx` (console and floating
  toolbar); `src/services/debug.ts` is its adapter. Testing: `testing.ts` (per-project
  tests and results), pure `testModel.ts` (grouping, CTest output) and `TestingView.tsx`. Coverage:
  `coverage.ts` (per-project report, reload on change, stale files, coverage tabs), pure
  `coverageModel.ts` (LCOV and Cobertura, totals, folder tree), `CoverageView.tsx` and the
  read-only `CoverageFile.tsx` tab; `src/services/coverage.ts` is its adapter. Analysis:
  `analysis.ts` (clang-tidy runs per project, stale findings, fix previews), pure
  `analysisModel.ts` (providers, grouping, Problems filter, combined fixes, preview hunks),
  `Problems.tsx` and `FixPreview.tsx`; `src/services/analysis.ts` is its adapter. SonarQube:
  `sonar.ts` (per-project connection, the fetched analysis, issues placed in the working tree
  through Git and the editor's text, refreshes compared), pure `sonarModel.ts` (open, changed,
  unmatched; moved lines) and `SonarView.tsx`; `src/services/sonar.ts` is its adapter. `lint.ts`
  draws a code editor's problems: the language server's and other marks together. The editor's
  Git and overview: `gitGutter.ts` (lines differing from the staged text), `minimap.ts`,
  `GitGraph.tsx` with pure `graphModel.ts` (the Source Control graph). C++ colors:
  `cppThemes.ts` and `semanticTokens.ts` (clangd's tokens).

## Service adapters

- `src/services/drawings.ts`: typed adapter for the native drawing commands; Excalidraw and
  Mermaid pass a `kind`.
- `src/services/windows.ts`: new windows (`new_workspace` in `lib.rs`, optionally with a
  folder for its IDE) and what a window was opened for (`take_window_start`, once: an IDE
  folder or a text file). `src-tauri/src/requests.rs`: `mozaik -t <file>` from a Mozaik
  terminal, a request file in the process's watched folder, sent to the session's window.
- `src/services/native.ts`: typed renderer adapter for native files, saves, conflicts,
  watchers, and recovery commands. Preserve its per-document save serialization and stale
  async-result checks.

## Rust: files, recovery and watching

- `src-tauri/src/files.rs`: validated reads, UTF-8/BOM/line-ending fidelity, revision checks,
  cross-process Mozaik locks, and safe replacement.
- `src-tauri/src/recovery.rs`: local crash snapshots and live-session exclusion. Recovery data
  is separate from user files and layout state.
- `src-tauri/src/ide/coverage.rs`: the coverage report chosen per project in a native dialog
  (path in app data `coverage.json`), read with a size limit, and source file times.
- `src-tauri/src/rename.rs`: copies the data of the former name (Tessera) once at start
  (see `docs/decisions/014-mozaik.md`).
- `src-tauri/src/watching.rs`: reference-counted directory watches and disk-change events.
  Documents and File Manager views share it; events carry the changed paths.
- `src-tauri/src/directory.rs`: lexical path resolution, non-recursive listings, name
  validation, protected paths, no-replace rename, create/rename, default-app opening and the
  File Manager's program start.
- `src-tauri/src/operations.rs`: conflict planning and staged copy/move, Trash without
  permanent fallback, confirmed permanent delete and cancellation.
- `src-tauri/src/pins.rs`: app-wide pinned items with their names, locking and missing-target
  state. `src-tauri/src/file_clipboard.rs`: cut and copied paths shared by all windows.
  `src-tauri/src/shortcuts.rs`: reads what a Windows shortcut points at; starts nothing.

## Rust: Tasks and Notes

- `src-tauri/src/tasks/mod.rs`: versioned `tasks.json`, domain validation, load repair, locked
  read-modify-write with atomic save. `src-tauri/src/panels.rs`: the per-process owner of
  single-panel plugins (Tasks, Notes). `tasks/agents.rs`: per-task agent sessions and local
  worktrees in app data; `tasks/agent_terminals.rs`: the agents' terminals, their
  command lines and the conversation files that say when a turn ends; `tasks/agent_processes.rs`:
  starts, a turn's end, OpenCode's server, the report turn, publish and Done cleanup; `tasks/gitlab.rs` and `tasks/jira.rs`: the GitLab connection and
  the JIRA search, add and refresh of the issues on the board. `tasks/schedules.rs`: the scheduled
  Start work requests (`task-schedules.json`) and the thread that starts them at their time.
- `src-tauri/src/notes.rs`: the notes folder (`notesFolder` preference): scan, path
  resolution inside it, revision-checked note saves, no-replace create/rename/move and Trash.

## Rust: IDE

- `src-tauri/src/ide/cargo.rs`: Rust (`docs/decisions/033-rust.md`): rustup's tools,
  rust-analyzer's settings (built in Rust, its configuration requests answered there),
  Cargo's targets from metadata, build steps, run launches and the debugger toolchain.
  `src/plugins/ide/build/cargo.ts` (per-project Cargo state, pick lists, steps, run),
  `cargoModel.ts` (rustc's messages), `buildSystem.ts` (CMake or Cargo for Run and Debug),
  `inlayHints.ts` and `refresh.ts` (server refresh requests); `src/services/rust.ts` is
  the adapter.
- `src-tauri/src/ide/project.rs`: project roots, `.gitignore`-aware file walk, line search and
  revision-checked replace, per-project settings (including CMake choices).
  `src-tauri/src/cmake/`: kits, presets, File API targets, configure/build jobs with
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

## Rust: drawings and terminals

- `src-tauri/src/drawings.rs`: per kind (Excalidraw, Mermaid) validated reads, saves only to
  dialog-chosen or window-registered paths, PNG/SVG/library export, image reads for drops, and
  the open-files lists (`drawings.json`, `diagrams.json`) reopened by the next session.
- `src-tauri/src/terminal.rs`: window-scoped PTY sessions, ordered UTF-8 output channel with
  backpressure, hang-up then kill shutdown, shell detection, and window/app-exit cleanup.
  Only detected shells may be started; never accept an arbitrary executable from the renderer.
  The Windows installer ships Microsoft's ConPTY beside `mozaik.exe` (`scripts/conpty.mjs`,
  `docs/decisions/023-conpty.md`).

## Styles, tests and state ownership

- `src/styles/tokens.css`: visual tokens. Prefer tokens over scattered color/spacing literals.
  `src/workspace/themes.ts`: the color themes that replace them (`docs/decisions/021-themes-and-zoom.md`).
- `tests/e2e/`: browser interaction coverage. It does not replace native WebView2/WebKitGTK
  testing.

Keep state ownership clear: transient workspace interaction lives in React, editor documents
live in the plugin runtime, and filesystem/recovery/PTY operations live in Rust. Do not introduce
Rust IPC into pointer-move, drag, split-resize, or other hot UI paths.
