# Architecture map

Where each part lives and what it owns. Read the sections of the files you change, and update
them when a file is added, moved or given another job.

Tasks, the File Manager, Excalidraw, Mermaid, Notes and the IDE describe themselves, their Rust
files included, in `src/plugins/<module>/AGENTS.md`.

## Workspace

- `src/workspace/model.ts`: pure, deterministic, serializable binary split-tree state (a
  split marked `group` divides a Text Editor into editor groups), the floating panels over
  it, and actions. Keep layout math and validity rules independent from React, DOM, and Rust IPC.
- `src/workspace/templates.ts`, `src/services/layouts.ts` and `src-tauri/src/layouts.rs`:
  layout templates (modules and their places, no content) in `layouts.json`.
- `src/App.tsx`: assembles the window; what it does is split in `src/workspace/app/`, one `create…`
  function per job that names what it needs from the App: `texts.ts`, `ides.ts`,
  `editorGroups.ts`, `idePanels.ts`, `closing.ts`, `templates.ts` and the palette's
  `commands.ts`.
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

## Text Editor and Terminal

- `src/plugins/text-editor/`: view state, lazy CodeMirror adapter, syntax selection and the
  per-panel folder sidebar (`folders.ts`, `FolderSidebar.tsx`). Hidden views may unmount; document text, selection, and undo state
  must survive tab switches.
- `src/terminal-core/` (the Terminal module's sessions and view): session store independent of views, lazy xterm.js runtime whose
  emulator node is re-parented across remounts, input serialization, output acknowledgements,
  and the default shell setting. Only an explicit tab close may end a session.
- `src/editor-core/MarkdownPreview.tsx` and `diagrams.ts`: the Text and Code Editors'
  Markdown preview (a Markdown file opens as it; Mermaid, PlantUML and SVG blocks are drawn as pictures),
  beside or instead of the source, through the safe `components/Markdown.tsx`.

## Shared components

- `src/components/Menu.tsx`: shared popup menu. `src/components/PanZoom.tsx` with pure
  `panZoomModel.ts`: a picture to zoom and move (Mermaid previews, image tabs). `src/components/Markdown.tsx` with
  `parseMarkdown.ts`: the safe Markdown preview shared by Tasks and Notes.
- `src/plugins/shared/`: `boundFiles.ts`, the store factory for files that autosave once bound
  (identity, path, dirty/saving/conflict state, queued saves, session reopen), used by
  Excalidraw and Mermaid; `order.ts`, order anchors for manual reordering.

## Calculator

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
  `src/workspace/Settings.tsx` (its items in `settingsGeneral.tsx`, `settingsIde.tsx` and
  `settingsModules.tsx`, the fields in `settingsFonts.tsx` and `settingsLanguages.tsx`): Workspace Settings, a search over tabs (General, then one per
  module: Text Editor, IDE, Terminal, File Manager, Tasks, Notes and Calculator) with folding sections;
  each module's shortcuts are in its tab. Changes are a draft until Save; Reset to Default
  resets the shown settings. Programs chosen in a native dialog apply at once. General → MCP
  (`McpSettings.tsx`, `services/mcp.ts`) registers the app-wide `mozaik --mcp` server in coding
  agents; a module's future MCP tools extend that one server.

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

- `src-tauri/src/files.rs`: validated reads, encoding, BOM and line-ending fidelity, on top of
  `src-tauri/crates/files-core` (no Tauri): bounded reads, revisions, cross-process Mozaik locks,
  revision-checked atomic replacement and the project walk and search (`search.rs`), shared with
  the remote agent of decision 058.
- `src-tauri/crates/mozaik-remote`: that agent (decision 058) and Mozaik's client for it: framed
  stdio, a closed list of requests and programs (`process.rs`: terminals, flow control),
  absolute paths only. `node scripts/remote-agent.mjs` builds
  its Linux (musl) binary in Docker; `--example probe` checks it on a real container or host.
- `src-tauri/src/recovery.rs`: local crash snapshots and live-session exclusion. Recovery data
  is separate from user files and layout state.
- `src-tauri/src/rename.rs`: copies the data of the former name (Tessera) once at start
  (see `docs/decisions/014-mozaik.md`).
- `src-tauri/src/watching.rs`: reference-counted directory watches and disk-change events.
  Documents and File Manager views share it; events carry the changed paths.
- `src-tauri/src/directory.rs`: lexical path resolution, non-recursive listings, name
  validation, protected paths, no-replace rename, create/rename, default-app opening and the
  File Manager's program start.
- `src-tauri/src/operations.rs`: conflict planning and staged copy/move, Trash without
  permanent fallback, confirmed permanent delete and cancellation.
- `src-tauri/src/panels.rs`: the per-process owner of single-panel plugins (Tasks, Notes).
- `src-tauri/src/pins.rs`: app-wide pinned items with their names, locking and missing-target
  state. `src-tauri/src/file_clipboard.rs`: cut and copied paths shared by all windows.
  `src-tauri/src/shortcuts.rs`: reads what a Windows shortcut points at; starts nothing.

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

- `src/styles/index.css`: every stylesheet in cascade order; a module's styles are in its folder
  and listed there. Changing the order changes which rule wins.
- `src/styles/tokens.css`: visual tokens. Prefer tokens over scattered color/spacing literals.
  `src/workspace/themes.ts`: the color themes that replace them (`docs/decisions/021-themes-and-zoom.md`).
- `tests/e2e/`: browser interaction coverage. It does not replace native WebView2/WebKitGTK
  testing.

Keep state ownership clear: transient workspace interaction lives in React, editor documents
live in the plugin runtime, and filesystem/recovery/PTY operations live in Rust. Do not introduce
Rust IPC into pointer-move, drag, split-resize, or other hot UI paths.
