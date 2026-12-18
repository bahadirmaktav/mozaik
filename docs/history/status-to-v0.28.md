# Status history up to v0.28.0

What was delivered and which checks ran, as recorded at the time. Not maintained: the current
state is in [STATUS](../STATUS.md). Search it (`grep -n '^## '`) instead of reading it whole.

## V0.1 implementation and validation

Specification: local `.plans/TESSERA_V0.1_PLAN.md` (intentionally gitignored).

Work proceeds in the specification's order: foundation, layout model, interactions,
editor, data safety, packaging/validation. Platform results must be recorded from actual
runs; the existence of a config or test does not prove platform support.

## Implemented

| Stage | Delivered                                                                                                                                 | Qualification                                                                                 |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 0     | Official Tauri 2 scaffold, dark shell, independent windows, constrained CSP/navigation                                                    | Windows build and process/window launch observed; native UI inspection blocked by tool access |
| 1     | Pure serializable binary split tree; open, close, resize, swap, move, reorder, spatial focus, maximize                                    | 13 domain tests                                                                               |
| 2     | Splitters, tabs, pointer capture, previews, configurable held modifier, launcher                                                          | Browser interaction coverage                                                                  |
| 3     | Built-in contract, lazy CodeMirror adapter, documents separate from views, undo/redo, indentation, syntax, line navigation                | Browser coverage including hidden state and focus                                             |
| 4     | Native picker/read/save, atomic replacement, revision conflicts, notify directory watchers, recovery, UTF-8/BOM/endings, lightweight mode | 5 Rust and 5 frontend boundary tests; native end-to-end scenarios still pending               |
| 5     | Dark tokens, custom title bar, focus/dialog handling, error boundary, local icons, Windows NSIS, CI for Windows/Ubuntu                    | Cross-platform qualification remains open                                                     |

## Runs on 2026-10-29

Environment: Windows x64; Node 24.14.1; npm 11.11.0; Rust 1.92.0; MSVC toolchain
resolved by Cargo. Linux/Wayland was not available.

- `npm test`: **18 passed** (13 layout, 5 file/document boundary).
- `npm run test:e2e`: **7 passed**, Microsoft Edge headless (not native WebView2).
- `npm run test:production`: **1 passed**, release frontend with external requests blocked;
  workspace and dynamically loaded editor assets stayed local.
- `npm run build`: TypeScript and Vite successful. Editor is a separate lazy chunk (~602 kB
  minified, ~212 kB gzip); Vite's 500 kB advisory remains visible, not suppressed.
- `cargo test --manifest-path src-tauri/Cargo.toml --offline`: **5 passed**.
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --offline -- -D warnings`: passed.
- `npm run tauri dev`: compiled and launched a native `Mozaik` window.
- `npm run tauri build -- --bundles nsis`: release executable and x64 NSIS installer generated.
  Installer execution/installation is not verified.
- UI screenshot from browser tests inspected: opaque editors, compact shared tab bars,
  subtle focus, no overlapping content at 1200×800.
- Parser experiment and measured fallback rationale: [decision 002](../decisions/002-editor-and-data.md).

Native UI access returned `Computer Use was not approved to use mozaik`. No native
interaction result is inferred from the successful browser tests. The generated CI workflow
has not been run remotely; its Ubuntu job does not prove Wayland compatibility.

Artifacts (ignored by Git):

```text
src-tauri/target/release/mozaik.exe
src-tauri/target/release/bundle/nsis/Mozaik_0.1.0_x64-setup.exe
```

## V0.2 terminal module

Specification: local `.plans/Tessera_V0.2_Plan.md`. Design: [decision 003](../decisions/003-terminal.md).

| Stage | Delivered                                                                                                    | Qualification                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| A     | Plugin contract generalized (title, modified, subscribe); launcher lists Terminal                            | Existing browser suite still passes                              |
| B     | Rust `TerminalSessions`: portable-pty, ordered UTF-8 channel, backpressure, close/exit cleanup, shell list   | 6 Rust tests, 2 of them spawn real CMD sessions on Windows       |
| C     | xterm.js 6.0.0 + FitAddon 0.11.0 view, emulator kept across remounts, copy/paste, scrollback, token theme    | Browser test of failure state, tab move and close; no native run |
| D     | Independent sessions, Default Shell setting, missing-shell error with one-off fallback, home directory start | Build and browser tests only                                     |
| E     | Release build                                                                                                | See runs below; native interactive qualification is pending      |

Runs on 2026-10-29, Windows x64 (same toolchain as the V0.1 runs above):

- `cargo test`: **11 passed**, including a real ConPTY + `cmd.exe` session that runs a
  command, reports exit and closes idempotently, and window/app-wide cleanup of three sessions.
- Linux-specific terminal code (`getpwuid_r`, SIGKILL path) was type-checked and linted with
  `cargo check`/`cargo clippy --target x86_64-unknown-linux-gnu` on an extracted copy of the
  module. It has **not run** on Linux.
- `npm test`: 18 passed. `npm run test:e2e`: **9 passed** (Edge headless; no native PTY).
- `npm run test:production`: 1 passed; editor and terminal chunks load without external requests.
- `npm run build`: terminal view is a separate lazy chunk (~336 kB, ~85 kB gzip).
- `npm run tauri build -- --bundles nsis`: release executable and x64 NSIS installer
  (1.75 MiB) generated with the terminal module. Neither was launched or installed.

Not yet exercised in the native app on any platform: typing into a live shell, TUI programs,
resize propagation, clipboard, ConPTY cursor handshake through xterm.js, Settings shell
switching, process cleanup on tab/window/app close, and high-volume output. Use the
[V0.2 checklist](../validation/terminal.md#v02-terminal-qualification).

## V0.3 File Manager

Specification: local `.plans/Tessera_v0.3_File_Manager_Plan.md`. Design and deliberate
deviations (no restart restoration, Alt+arrow precedence, program files not launched):
[decision 004](../decisions/004-file-manager.md).

| Phase | Delivered                                                                                                        | Qualification                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 0     | Integration map; third built-in plugin on the existing contract, store and watcher                               | No duplicate panel host or persistence store                       |
| 1     | Home start, Back/Forward/Up, breadcrumb, Ctrl+L path entry, Details view, virtualized rows, loading/error states | Browser tests with a fake backend; 3 Rust listing/path tests       |
| 2     | Hidden toggle (persisted), folders-first column sort, current-folder filter, link/broken markers, multi-select   | 6 model tests; browser test with 5,000 entries (<80 rows mounted)  |
| 3     | Create, rename, copy/cut/paste, move, Trash, confirmed permanent delete, context menu, default-app open          | 7 Rust operation tests in temp dirs; browser conflict/delete tests |
| 4     | Shared pin registry (persisted order, missing state, cross-window event) and toolbar Pin menu                    | 2 Rust pin tests; browser test across two panels                   |
| 5     | Internal drag-to-folder moves, displayed-folder watcher with coalesced refresh and cleanup                       | Browser drag test; native watcher not exercised                    |
| 6     | Hardening: request tokens, ancestor fallback, protected paths, no-replace placement                              | Platform QA pending (see checklist items 19–30)                    |

Runs on 2026-10-29, Windows x64 (same toolchain as above):

- `cargo test`: **25 passed** (14 new: listing, hidden attribute, path normalization, names,
  protected paths, no-replace rename, conflicts, Keep Both series, Replace via a Trash double,
  same-volume folder move, interrupted staging cleanup, pins persistence/damage).
- Unix-only code (`renameat2`, dot-file hidden rule, symlink and non-UTF-8 tests) was
  type-checked with `cargo check --target x86_64-unknown-linux-gnu` on an extracted copy of
  the modules. It has **not run** on Linux.
- `cargo clippy --all-targets -- -D warnings` and `cargo fmt --check`: passed.
- `npm test`: **24 passed**. `npm run test:e2e`: **17 passed** (8 new File Manager scenarios,
  Edge headless, in-memory fake backend — no native filesystem I/O).
- `npm run test:production`: 1 passed; the File Manager chunk (~21 kB) loads offline.
- `npm run tauri build -- --bundles nsis`: release executable and x64 NSIS installer
  (1.85 MiB) generated with the File Manager and the `trash`/`open` crates. Neither was launched
  or installed.

Not yet exercised natively on any platform: real listings and watchers, Trash/Recycle Bin,
default-app opening, conflict flows on disk, cross-volume moves, links/junctions, pins across
restarts and windows. Use the [V0.3 checklist](../validation/file-manager.md#v03-file-manager-qualification).

## V0.4 Tasks

Specification: local `.plans/Tessera_v0.4_Tasks_Plan.md`. Design and adaptations (no layout
rehydration, per-process singleton, no optimistic UI): [decision 005](../decisions/005-tasks.md).

| Phase | Delivered                                                                                                  | Qualification                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1     | Integration map; fourth built-in plugin; optional `claim`/`save` contract members; shared popup menu       | Existing suites still pass                                         |
| 2     | Rust `tasks.rs`: versioned JSON, Inbox, validation, repair, locked atomic saves, damaged/newer refusal     | 8 Rust tests in temp dirs                                          |
| 3     | Single panel (window owner + `focus-plugin`), list picker, All Lists, list create/rename/delete, selection | Browser tests with a fake backend; cross-window focus not run      |
| 4     | Todo/In Progress/Done sections, default collapse, rows with priority and list label, quick add, empty      | Browser tests                                                      |
| 5     | In-panel details, autosaved title/description drafts, selects, safe Markdown preview, confirmed deletes    | 2 Markdown tests (HTML/script/link inertness); browser tests       |
| 6     | Handle drag within/across sections by neighbour anchors, collapsed-section drop, Ctrl+Up/Down              | 3 model tests, 1 Rust order test, browser drag test                |
| 7     | Failed-save state with Retry, close confirmation for drafts, IME guards, offline bundle                    | Browser failure/close test; native file faults and restart pending |

Runs on 2026-10-29, Windows x64 (same toolchain as above):

- `cargo test`: **33 passed** (8 new: Inbox and name rules, append order and Medium default,
  moves without list change and stale anchors, list deletion into the Inbox, round trip with
  an orphaned temp file, damaged/unknown/newer files left byte-identical, load repair, a
  read-only file reported without changes). `cargo clippy -D warnings` and `cargo fmt --check`
  passed. The module has no platform-specific code; it has **not run** on Linux.
- `npm test`: **29 passed** (5 new). `npm run test:e2e`: **22 passed** (5 new Tasks scenarios,
  Edge headless, in-memory fake backend — no native JSON I/O), stable over 6 consecutive full
  runs after a File Manager test was made to wait for focus restoration.
- `npm run test:production`: 1 passed; the Tasks chunk (~17 kB) and the shared Markdown parser
  chunk load offline.
- `npm run tauri build -- --bundles nsis`: release executable and x64 NSIS installer
  (1.91 MiB) generated. Neither was launched or installed.

Not yet exercised natively on any platform: `tasks.json` creation and restart persistence,
cross-window focusing of the single panel, file permission and corruption handling, two
processes writing at once, and IME input. Use the [V0.4 checklist](../validation/tasks.md#v04-tasks-qualification).

## V0.5 Excalidraw

Specification: local `.plans/Tessera_v0.5_Excalidraw_Plan.md`. Design and adaptations
(reopen on use instead of at startup, Mozaik-owned file actions, export through a native
dialog, one dark theme): [decision 006](../decisions/006-excalidraw.md).

| Step | Delivered                                                                                                | Qualification                                                        |
| ---- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 2    | Fifth built-in plugin, pinned `@excalidraw/excalidraw` 0.18.1, `Untitled`/`Untitled 2` naming, own roots | Browser tests; 1 unit test                                           |
| 3    | Rust open with validation, one tab per canonical path across windows, File Manager and OS drop routing   | 1 Rust test; browser tests with a fake backend; cross-window not run |
| 4    | Save, Save As (extension, open-target refusal), serialized scene with embedded images                    | 1 Rust test; unit and browser tests                                  |
| 5    | Debounced queued autosave with revisions, conflict/error states, `settle` before close confirmation      | 6 unit tests; browser autosave/conflict tests                        |
| 6    | Session list in `drawings.json`, reopen on first launch, recovery snapshots of unsaved drawings          | 1 Rust test; browser test; crash recovery not run natively           |
| 7    | Dark theme, keyboard isolation, Ctrl+O/S/Shift+S/K routing, PNG/SVG export, image drop, offline fonts    | Browser tests; production offline test                               |

Runs on 2026-10-29, Windows x64 (same toolchain as above):

- `cargo test`: **37 passed** (4 new: valid/damaged/foreign drawing files left unchanged,
  extension appending that never bypasses the replace confirmation, session list kept until
  registered and ignored when damaged, path and export-name validation). `cargo clippy -D
warnings` and `cargo fmt --check` passed.
- `npm test`: **38 passed** (9 new: names, one drawing per file, cancelled Save As, ordered
  autosaves keeping later edits dirty, conflict stops autosave, failed save keeps edits, settle
  before close, clean reload vs. dirty conflict, own write during a disk check).
- `npm run test:e2e`: **31 passed** (9 new Excalidraw scenarios in Edge headless with the real
  Excalidraw and an in-memory fake backend: Untitled without dialog, dark theme, toolbar
  shortcut, local fonts; first save, cancelled Save As, autosave, Save As; Ctrl+O and the menu's
  Open focus the open drawing; separate undo per drawing and no drawing keys from a Text Editor;
  Save/Discard/Cancel; reopening the last session's drawing, clean reload and dirty conflict
  without overwriting; PNG and SVG export through Excalidraw's dialog; a dropped image saved
  as a data URL and reopened; scene and undo across tab switches).
- `npm run test:production`: 1 passed; Excalidraw, Excalifont and Xiaolai (CJK) fonts load
  from `/excalidraw/fonts/` with external requests blocked. The release bundle grows by about
  14 MB of fonts and 3 MB of Excalidraw code (lazy chunks). `vite preview` applies no CSP, so
  the Tauri CSP is not exercised by this test.
- `npm run tauri build -- --bundles nsis`: release executable and x64 NSIS installer
  (16.85 MiB, up from 1.91 MiB with the bundled Excalidraw code and fonts) generated. Neither
  was launched or installed.
- Full browser suite repeated 3 times: 31 passed each run.

Not yet exercised natively on any platform: native open/save/export dialogs, `.excalidraw`
writes and autosave on disk, the disk watcher, `drawings.json` across a restart, crash
recovery of an unsaved drawing, cross-window focusing, OS image drops, WebView2/WebKitGTK
rendering under the app CSP, IME in Excalidraw text, and clipboard. Use the
[V0.5 checklist](../validation/excalidraw.md#v05-excalidraw-qualification).

## V0.6 Mermaid, Notes and workspace key

Specification: local `.plans/Tessera_v0.6_Plan.md`. Designs: [workspace key](../decisions/007-workspace-shortcuts.md),
[Mermaid](../decisions/008-mermaid.md), [Notes](../decisions/009-notes.md).

| Plan step | Delivered                                                                                                    | Qualification                                     |
| --------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| 2         | Physical workspace key (Right Ctrl default; Left Ctrl, Left Alt), K/arrows only, migrated setting, no F12    | 3 unit tests, 1 Rust test, browser tests          |
| 3         | Mermaid 12.2.0 (pinned, lazy), split view with resizable/stacking divider, debounced race-safe preview       | Browser tests                                     |
| 4         | `.mmd` lifecycle on the shared drawing path: Untitled, Save As, autosave, one tab per file, reopen, recovery | 1 Rust test, 2 unit tests, browser tests          |
| 5         | Strict security, non-overridable directives, SVG/PNG export through the native dialog, offline bundle        | Browser XSS/export tests; production offline test |
| 6         | `notes.json` with schema version, locked atomic writes, idempotent QuickNotes seed, CRUD and ordering        | 3 Rust tests                                      |
| 7         | Notes panel: list, drag and keyboard order, Edit/Preview, confirmed delete, autosave, narrow layout          | Browser tests with a fake backend                 |

Runs on 2026-10-29, Windows x64 (same toolchain as above):

- `cargo test`: **42 passed** (5 new: legacy modifier values migrate to physical keys;
  `.mmd`/`.mermaid` open as text with their own session list and are refused as drawings;
  QuickNotes is seeded once and never recreated; note title validation, ordering and selection
  after delete; damaged or newer `notes.json` left byte-identical). `cargo clippy -D warnings`
  and `cargo fmt --check` passed.
- `npm test`: **43 passed** (5 new: only K and arrows are taken while the physical key is held,
  extra modifiers/AltGr/missed keyup ignored, Left Alt and non-Latin layouts; an untouched new
  diagram saves its starter as kind `mermaid`; diagrams keep names and session lists apart from
  drawings).
- `npm run test:e2e`: **47 passed** (16 new, Edge headless; Mermaid and Notes use in-memory fake
  backends): Right Ctrl+K/arrows versus Left Ctrl+K, Left Ctrl+arrow, Right Ctrl+A and Ctrl+Z in
  the editor, launcher focus return, the settings choice with warnings and a disabled Right Alt;
  Mermaid split, sequence/class/state diagrams, divider drag and keys, syntax error with the
  last diagram dimmed, latest render wins, script/HTML/click/directive injection inert with no
  requests, Untitled → Save As → autosave → Save As, open/menu/File Manager opener focusing one
  tab per file, SVG/PNG export leaving the file untouched, session reopen, close prompt, clean
  reload and dirty conflict; Notes seed and independent pages, autosave and safe preview,
  drag/keyboard order across a reload, title and confirmed delete, fast switching with slow
  saves and close without loss, narrow stacking. The fast-switching test found that typing
  right after a click could reach the previous note; selection is now immediate.
  Runs used a separate Vite server on port 1431 because port 1420 was serving the user's
  `tauri dev` session.
- `npm run test:production`: 1 passed; Mermaid renders a class diagram and Notes loads with
  external requests blocked.
- `npm run build`: passed; Mermaid is split into lazy chunks.
- `npm run tauri build -- --bundles nsis`: release executable and x64 NSIS installer
  (17.90 MiB, up from 16.85 MiB with Mermaid) generated. Neither was launched or installed.

Not exercised natively on any platform: Right Ctrl/AltGr/Left Alt reporting in WebView2 and
WebKitGTK, Mermaid dialogs, autosave, watcher, `diagrams.json`, PNG export and crash recovery,
`notes.json` across restarts and processes, and IME/clipboard in both modules. Use the
[V0.6 checklist](../validation/notes-and-mermaid.md#v06-qualification).

## V0.7 IDE

Specification: local `.plans/tessera-v0.7-plan.md`. Design: [decision 010](../decisions/010-ide.md).

| Plan phase | Delivered                                                                                                                                                                               | Qualification                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1          | IDE Project, Code Editor, Problems and Changes panels in the normal workspace; explorer with create/rename/move/Trash; split, unsaved                                                   | 1 layout test, 7 unit tests, browser tests                                                         |
| 2          | Quick open, in-file and project search/replace (revision-checked writes), back/forward history, watcher reuse                                                                           | 3 Rust tests, browser tests                                                                        |
| 3          | clangd process manager; LSP completion, hover, signature help, definition/declaration/implementation/references, rename, quick fix, diagnostics, Outline, formatting and format on save | 3 Rust tests (one with the real clangd), browser tests with a fake server and with the real clangd |
| 4          | Read-only Git: branch, file states, last commit ↔ current diff; per-project settings outside the repository                                                                             | 2 Rust tests (one with a real repository), browser tests                                           |

Runs on 2026-10-29, Windows x64 (same toolchain as above; clangd from MinGW-w64 and Git for
Windows on `PATH`):

- `cargo test`: **50 passed** (8 new: listing honours `.gitignore`, excludes and skips `.git`;
  search reports UTF-16 columns and skips binary files; replace keeps BOM/CRLF, expands groups
  only for regular expressions and refuses changed or outside files; porcelain v2 parsing;
  status and committed text of a real temporary repository; LSP framing and size limits;
  unknown servers, bad IDs and foreign windows refused; the real clangd answers `initialize`
  and exits when its window's servers close). `cargo clippy -D warnings` and `cargo fmt --check`
  passed.
- `npm test`: **51 passed** (8 new: Windows canonical/plain path keys and file URIs, explorer
  rows and Git folder marks, quick open ranking, back/forward, LSP edits in UTF-16 with overlap
  and file-operation refusal; opening with a share and below the whole layout).
- `npm run test:e2e`: **55 passed** (8 new, Edge headless). Seven use an in-memory project, Git
  and a fake language server: sidebar beside the editor, Git marks and branch, multiple
  cursors, bracket matching, folding, unsaved markers and close prompt; open to the side and
  quick open; project search and replace with one closed file written and open files left
  unsaved; completion, diagnostics in the editor and Problems, quick fix, outline, definition,
  back/forward and references; rename asking before closed files are written, formatting and
  format on save; the diff view and editing without a server; create, rename (tab follows) and
  confirmed Trash, and a pointer drag that moves an open file into a folder. One runs the **real clangd** through Playwright instead of Tauri IPC:
  readiness, outline, an undeclared identifier diagnostic, go to definition into the header,
  Back, and a rename applied to both open files.
- `npm run test:production`: 1 passed; the IDE and Code Editor load with external requests
  blocked.
- `npm run build`: passed. The main chunk grows by about 14 kB; the code editor, language
  modes, LSP client and merge view are lazy chunks.
- `npm run tauri build -- --bundles nsis`: release executable and x64 NSIS installer
  (18.76 MiB, up from 17.90 MiB) generated before the explorer drag switched to pointer events (a renderer-only change). Neither was launched or installed.

Not exercised natively on any platform: clangd and Git started by the Tauri app, their exit
with the window, the folder and program dialogs, watcher-driven refresh, Windows `\\?\` paths
through clangd, and IME/clipboard in the code editor. Use the
[V0.7 checklist](../validation/ide.md#v07-ide-qualification).

Review changes on 2026-10-29: the project sidebar switches views with an icon bar on its left
edge; the New File, New Folder, Refresh and Go to file buttons are gone (the tree's right-click
menu and the project ⋯ menu keep the actions); a command palette field sits in the middle of the
title bar ([decision 007](../decisions/007-workspace-shortcuts.md#command-palette)). `npm test`
51 passed, `npm run build` passed, `npm run test:e2e` **56 passed** (1 new: the palette filters,
cancels and runs a command on the focused editor). The title bar field and drag region were not
checked in the Tauri window.

Second review round (2026-10-29): the launcher lists only **IDE**; it opens the project sidebar
with a bottom panel (Problems / Terminal views over a status bar with branch and error/warning
counts). The bottom panel sits under the code editors, not the sidebar; the project status line
is gone (server state stays in the code editor bar). The IDE terminal starts in the project
folder (`create_terminal` takes an optional, validated directory). `cargo test` **51 passed**
(1 new: only existing absolute folders), Clippy and `cargo fmt --check` passed; `npm test` 51
passed (the layout test now covers opening above a panel); `npm run test:e2e` **57 passed** (1
new: one IDE launcher entry, Problems/Terminal views; layout checks the panel under the code);
`npm run test:production` passed. The project terminal was not started natively.

Third review round (2026-10-29):

- **IDE layout**: the sidebar, bottom panel and a separate status bar are docked tools ([decision
  010](../decisions/010-ide.md#panels-not-a-second-workspace)): their own bars instead of tab
  strips, no close or maximize, minimize to their bar. The IDE opens with an empty Code Editor
  and, in the first IDE of a window, the folder opened last. Source Control lists Git changes
  (read-only), ignored files are dimmed and the branch left the sidebar header.
- **Code editor keys**: Ctrl+click definition, Ctrl+L, Ctrl+Alt+Up/Down, Alt+O
  header/source; Alt+click adds a cursor.
- **Workspace**: every tab has a close button; save locks moved from the file's folder to the
  app data; the WebView's context menu is suppressed; the status line shows date and time.
  Every shortcut is rebindable in Settings and a window opacity setting fades the whole window
  ([decision 007](../decisions/007-workspace-shortcuts.md#rebindable-shortcuts)).
- **Checks**: `cargo test` **52 passed** (new: preferences validation; Git ignored entries
  and no lock file beside a saved file are covered in existing tests), Clippy and `cargo fmt
--check` passed; `npm test` **56 passed** (new: docked tools collapse and never share,
  ignored paths, keybindings); `npm run test:e2e` **62 passed** (new: tab close button and
  context menu, rebinding, opacity and clock, recent folder with Source Control, code
  shortcuts); `npm run build` and `npm run test:production` passed.
- **Not run in Tauri**: transparent windows, minimize, the recent folder, the shortcuts in the
  WebView and the lock directory.

CMake (2026-10-29, [decision 011](../decisions/011-cmake.md)):

- **Implemented**: kits (MSVC x64/x86/arm64, MinGW GCC, Clang, clang-cl, GCC) or presets,
  variants, manual configure / Delete Cache and Reconfigure, File API targets, build, build
  all, clean, clean rebuild, cancel, run in the bottom panel, Output channel, build problems,
  clangd with the compilation database; status bar and palette; Workspace Settings in tabs
  (General, Shortcuts, Terminal, IDE).
- **Checks**: `cargo test` **62 passed, 1 ignored** (new: kit drivers/versions/`set` output,
  presets with includes/inheritance/conditions, macro refusal, File API reply, command lines,
  build folders, source folder bounds, a real configure + build + cancel with this machine's
  MinGW Clang, a real MSVC configure + build through `vcvarsall`); Clippy and `cargo fmt
--check` passed. `npm test` **58 passed** (new: compiler/CMake problem lines, bounded
  output). `npm run test:e2e` **63 passed** (new: CMake kit, configure, problems, targets, run,
  palette and settings with a scripted backend). `npm run build`, `npm run test:production`
  and `format:check` passed. The kit scan here found Visual Studio 2019 Build Tools, 2022 and
  2026 (x64, x86), MinGW GCC 15.2, Clang 21.1 and clang-cl.
- **Not run in Tauri**: the CMake status bar, Output and Run view, clangd with the
  compilation database, Linux kits.

Fourth V0.7 review (2026-10-30, [decision 010](../decisions/010-ide.md#palette-output-and-terminals-fourth-v07-review)):

- **Implemented**: no title bar palette field; the palette by Ctrl+Shift+P (`>`), Ctrl+P (files)
  and Ctrl+Shift+O (`@` symbols). Workspace Settings: search, module tabs (General, Text
  Editor, IDE, Terminal, File Manager, Tasks and Notes) with their shortcuts, folding sections,
  Save / Cancel / Reset to Default. Source Control: Staged Changes and Changes, stage, unstage,
  discard (confirmed; untracked to the Trash), change count on the activity bar, comparisons
  as tabs with syntax colours and visible change colours; folders coloured after their
  changes; Explorer file section folds and the folded Outline stays at the bottom. Output
  channels IDE and CMake, IDE messages there and in the status bar. Several terminals per
  bottom panel with a shell choice. Code Editor: tab close button on the tab's background,
  gutter as markers | numbers | fold chevrons on hover, Ctrl+hover definition links.
- **Checks**: `cargo test` **63 passed, 1 ignored** (new: stage/unstage/discard on a real
  repository, before and after the first commit, with literal pathspecs and a refused path
  outside it); Clippy and `cargo fmt --check` passed. `npm test` **58 passed** (folder
  decorations updated). `npm run test:e2e` **64 passed** (new: gutter, fold and Ctrl+hover;
  changed: palette by keys, settings tabs/search/save/reset, Source Control groups and
  actions, terminals). `npm run build` and `format:check` passed.
- **Not run in Tauri**: Git stage/unstage/discard from the app, the shell picker and several
  terminals, the settings dialog, the palette keys in WebView2 (Ctrl+P is the WebView's print
  otherwise), the Ctrl+hover link.

Fifth V0.7 review (2026-10-30, [decision 007](../decisions/007-workspace-shortcuts.md#behavior),
[decision 010](../decisions/010-ide.md#git)):

- **Implemented**: no title bar or window buttons, a 10 px drag strip (double-click
  maximizes), the Mozaik mark in the status line; workspace key+E closes the window and
  key+C the focused panel (an IDE part asks, then closes the whole IDE; the last IDE takes its
  code editors). The IDE's code area stays: an empty editor replaces the last closed tab and
  has no close button. Working tree comparisons edit the file's document (its code tab opens
  behind) and revert single changes with arrows.
- **Checks**: `npm test` **58 passed** (workspace key C/E). `npm run test:e2e` **66 passed**
  (new: editable comparison and revert, kept code editor and key+C; changed: Close IDE takes
  the code editor, key+C on a text panel, no window buttons). `npm run build`,
  `npm run test:production` and `format:check` passed.
- **Not run in Tauri**: dragging, double-click maximize and edge resizing without decorations
  on Windows and both Wayland sessions (GNOME has no minimize without buttons), Right Ctrl+C/E
  in WebView2, the editable comparison against real Git.

## V0.8 debugging

Plan: `.plans/tessera-v0.8-plan.md`; decisions in [012](../decisions/012-debugging.md).

- **Implemented**: Run and Debug sidebar view (launch target, Start, Select Debugger, the
  `.mozaik/debug.json` editor; Variables, Watch, Call Stack with threads, Breakpoints), a
  floating toolbar (Continue/Pause, Step Over/Into/Out, Restart, Stop), breakpoint gutter
  (line, conditional, hit count, logpoint; verification and refusals shown), paused line,
  Debug Hover, Set Value, paged children, Debug Console (messages, logpoints, expressions),
  program output in `Debug: <target>`, `Debug: …` palette commands and a status bar button.
  Debug builds the run target first, never configures; one session in the application; MSVC
  refused before building; GDB's DAP or lldb-dap found next to the compiler, on PATH or chosen
  in a dialog; breakpoints, watches and the debugger choice in app data per project.
- **Checks (2026-10-30, Windows 11)**: `cargo test` **70 passed** (new: the request allowlist,
  `debug.json` parsing and variables, Run/debug.json merging, compiler detection, one
  session, and **a real GDB 16.3 DAP session** on a program built with this machine's MinGW
  g++: hit count, conditional and line breakpoints, a logpoint, a pretty-printed
  `std::vector`, evaluation, program output, exit code). `cargo clippy` clean. `npm test`
  **65 passed** (new: breakpoint toggling/moving/kinds, hit count translation, refused
  abilities, hover expressions, console bound). `npm run test:e2e` **68 passed** (new: the
  whole flow against a scripted adapter — gutter breakpoints, hit count dialog, persistence,
  build before debug, setBreakpoints contents, Call Stack, paused line, Variables with paging,
  Hover, Watch, Set Value, Debug Console, Step Over, Continue to exit, program output, cleanup;
  and the missing-debugger refusal without a build plus the configuration dialog writing
  `debug.json`). `npm run build`, `npm run test:production`, `format:check` passed.
- **Not run**: the desktop app against a real adapter (WebView2 or WebKitGTK), lldb-dap
  (not installed here; its hit count semantics are taken from its source), Linux GDB/LLDB,
  Pause of a running program, crash/signal stops, killing the adapter. See
  [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) items 69–73.
- **Limits**: the program has no keyboard input (GDB's DAP gives it `/dev/null`, and Mozaik
  does not run `runInTerminal` commands); GDB's own messages share the program's output
  stream; exception breakpoint filters and function breakpoints are not offered.

Sixth V0.7 review (2026-10-30, [decision 010](../decisions/010-ide.md),
[decision 007](../decisions/007-workspace-shortcuts.md#behavior),
[decision 012](../decisions/012-debugging.md#decisions)):

- **Implemented**: resizable, folding sidebar sections (Explorer files/Outline, Run and Debug)
  whose folds and heights survive switching views (Source Control and TODOs groups too); a
  TODOs view after Todo Tree with tags from Workspace Settings → IDE, grouping by file or tag
  and tag colors in the editor; Alt+Left/Right instead of the editor bar's back/forward
  buttons; a fading highlight where definitions, references, results and symbols land;
  Ctrl+D; Ctrl+`and View: Toggle Terminal; a bug icon for Run and Debug, icons in the IDE
status bar and a Git branch icon; the code file's line ending and encoding in the IDE status
bar; a keyboard button with the workspace keys instead of the status line hint; breakpoints
right beside the line numbers; the debugged program's output in the Debug Console instead
of a`Debug: <target>` tab.
- **Checks**: `cargo test` **70 passed** (TODO tags in preferences), `cargo clippy` clean.
  `npm test` **70 passed** (new: TODO patterns, parsing, colors). `npm run test:e2e`
  **69 passed** (new: sections fold/resize and keep that, TODOs by file and tag, editor tag
  colors, Ctrl+D, Ctrl+`; changed: Alt+Left/Right and the jump highlight, gutter order,
status bar texts, program output in the console, the keyboard menu). `npm run build`
  passed.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 74.

Seventh V0.7 review (2026-10-30, [decision 007](../decisions/007-workspace-shortcuts.md#behavior)):

- **Implemented**: the command palette serves the whole workspace: Add to Workspace: <tool>
  for every launcher entry and the commands of the modules in the workspace (File Manager,
  Tasks, Notes, Mermaid, IDE, Code Editor), registered by their views. The launcher is
  Ctrl+Shift+I, Workspace Settings Ctrl+Shift+, (both also palette commands), Close Panel
  Ctrl+Shift+C and Close Window Ctrl+Shift+E (Ctrl+Shift+W since the sidebar keys); the workspace key keeps only focus (Right
  Ctrl+arrows); whole-panel drag holds Ctrl+Shift on the panel header (no grip). Shifted punctuation keys are named by
  their unshifted key on the layout. Fixed: the breakpoint gutter collapsed (and the line
  numbers slid over it) when the cursor line scrolled out of view; code in language server
  hovers lost its highlighting (the sanitizer dropped CodeMirror's class names).
- **Checks**: `npm test` **71 passed** (new: Ctrl+Shift keys, the comma key under Shift, old
  `Mod+…` changes dropped). `npm run test:e2e` **70 passed** (new: Tasks palette commands,
  Add to Workspace and settings from the palette, hover highlighting, gutter width; changed:
  every launcher, settings and close key, Ctrl+Shift panel drag, Left Alt focus). `npm run
build` and `format:check` passed.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 75.

Eighth V0.7 review (2026-10-30, [decisions 002](../decisions/002-editor-and-data.md#floating-panels)
and [013](../decisions/013-testing.md)):

- **Implemented**: floating panels (Ctrl+Shift+Enter in the launcher and on the palette's
  Add commands, moved by the header, resized at the edges, tabs dropped on them, Dock/Float
  Panel); the IDE **Testing** view over CTest (by program and GoogleTest suite, run a test,
  suite, program or all after building, failed test output, debug one test, go to its
  `TEST` line, `Test: …` commands, Output → Tests); Text Editor word wrap under the
  indentation (a setting, on by default) and its own status bar (Ln/Col, ending, encoding,
  Modified), a drawing's autosave state in its own bar; window opacity in 1 % steps; the
  status line's keyboard button is gone. debug-playground got GoogleTest examples (with and
  without a fixture, a parameterized table and a disabled test).
- **Checks**: `npm test` **78 passed** (new: floating panel model, test grouping and CTest
  output). `npm run test:e2e` **73 passed** (new: floating panels, Testing view, word wrap and
  the editor's status bar). `cargo test` **73 passed** (new: CTest listing and filters, and a
  real CTest project configured, built, listed and run with this machine's MinGW GCC and
  CMake 4.1.2), Clippy and `cargo fmt --check` clean. `npm run build` and `format:check`
  passed.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 76.

Ninth review (2026-10-31, decisions [014](../decisions/014-mozaik.md),
[015](../decisions/015-coverage.md) and [013](../decisions/013-testing.md)):

- **Implemented**: the application is **Mozaik** (names, identifier `dev.mozaik.desktop`,
  `.mozaik/debug.json`, a mosaic "M" logo and icons; the former Tessera config and data
  folders are copied once at start); Left/Right move between a dialog's buttons, and a
  dialog focuses its intended button (Cancel, Skip) instead of the first one; the Testing
  view lists tests when shown and groups them by suite only, a failure is a red cross and a
  skip a grey slashed circle; a moved floating Excalidraw keeps the pen under the pointer;
  Ctrl+K Ctrl+C / Ctrl+K Ctrl+U add and remove line comments (keybindings learn chords,
  recorded as two presses); the IDE **Coverage** view over LCOV and Cobertura reports with
  a read-only, coloured tab per file. debug-playground got a `gcc-coverage` preset and a
  `coverage` target (gcov + gcovr) writing `build/gcc-coverage/coverage/coverage.info`.
- **Checks**: `npm test` **84 passed** (new: chords, CTest skip states, coverage parsers
  and tree). `npm run test:e2e` **75 passed** (new: dialog arrows, floating drawing pointer,
  Coverage view; changed: Testing view, code shortcuts, shortcut settings).
  `npm run test:production` passed after its launcher key was updated. `cargo test` **76
  passed** (new: data adoption, coverage report store), Clippy and `cargo fmt --check`
  clean. `npm run build` and `format:check` passed. debug-playground's `gcc-coverage` build
  and CTest run wrote gcov counters with this machine's MinGW GCC 15.2; gcovr was not
  installed, so the report itself was not generated.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 76.

Tenth review (2026-10-31, decision [016](../decisions/016-tabs-and-editors.md)):

- **Implemented**: tabs close with the middle button and have a right-click menu (Close,
  Close Others, Close All, Split Right, Split Down); a Text Editor panel adds tabs from a `+`
  and a double click on its tab strip; the Text Editor shares the Code Editor's editing
  shortcuts and Find / Replace; the Code Editor bar lost its `⋯`; IDE terminals start in the
  plain project folder (no `\\?\` prefix for Command Prompt and PowerShell); the bottom
  panel's terminals split side by side from their list (Split and Kill on hover), the bar's
  Kill button is gone and the shell chooser sits against New Terminal; Tasks shows its
  sections without tasks and without "+ Add Task" rows, and a dragged task is a card that
  follows the pointer while the list opens a slot.
- **Checks**: `npm test` **84 passed**. `npm run test:e2e` **77 passed** (new: tab menu,
  middle click, split and new tabs; Text Editor shortcuts; changed: IDE terminal list and
  split, Tasks empty state and card drag, Code Editor actions through the palette).
  `cargo test` **76 passed**, Clippy and `cargo fmt --check` clean, `npm run build` passed.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 77.

Eleventh review (2026-10-31, decision [017](../decisions/017-code-analysis.md); changes in
[003](../decisions/003-terminal.md), [004](../decisions/004-file-manager.md),
[007](../decisions/007-workspace-shortcuts.md) and [010](../decisions/010-ide.md)):

- **Implemented**: the empty workspace names only the palette key and shows the new mark;
  a new icon (the four-tile design recoloured to Mozaik's sage and sand) for the app, the
  status line and the empty workspace; the launcher is Ctrl+Shift+' (VS Code's `oem_7`, a key
  position written `[Quote]`), settings stay Ctrl+Shift+, (`oem_comma`); the palette and the
  launcher scroll the selected entry into view; palette commands list the five run last,
  a line, then the rest by match and alphabetically; the IDE's code area starts and stays
  empty without an "Untitled" tab, a double click on its tab bar adds a file; Workspace
  Settings name the start folder of new terminals and File Managers. Code analysis
  (Mozaik_Code_Quality_Integration_Plan stage 1 and 3): clangd's live clang-tidy checks
  (`--clang-tidy`), clang-tidy on the current file or the whole compilation database with
  parallel workers and Cancel, findings with rule and source in Problems (grouped across
  sources, stale after edits or another build folder), a Problems filter, fixes after a diff
  preview and a hash check, Output → Analysis, a status bar state, settings and palette
  commands. SonarLint (stage 2) is not shipped: its feasibility gate was not passed.
- **Checks**: `npm test` **91 passed**. `npm run test:e2e` **79 passed, 1 failed**: "panels
  keep independent history but share pins" (File Manager) fails the same way on a clean
  checkout of `HEAD` in this environment, so it is not caused by these changes (the pin
  mock does not reach the module instance the app uses). New E2E: recent and alphabetical
  palette with scrolling, start folders, empty code area with double click, clang-tidy run →
  Problems filter → fix preview → stale. `npm run test:production` **1 passed**.
  `cargo test` **82 passed** (1 ignored), among them one that runs this machine's real
  clang-tidy 21.1.4 (MinGW) on a small compilation database and reads its fix; Clippy and
  `cargo fmt --check` clean; `npm run build` and `format:check` passed.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 78.

Twelfth review (2026-10-31, decisions [009](../decisions/009-notes.md) and
[016](../decisions/016-tabs-and-editors.md); a change in [017](../decisions/017-code-analysis.md)):

- **Implemented**: New Window builds its window from an async command (a synchronous one
  deadlocks WebView2 on Windows and left the new window white); the status line's mark and
  clock line up with the panels' outer edges; the palette lists the IDE's command groups
  (CMake, Test, Coverage, Analysis, Debug) only while an IDE is in the workspace (Debug also
  while a session runs); the Problems filter sits at the right of the bottom panel's bar, and
  the dock toggles no longer carry the workspace `panel` class; a Text Editor panel's `+`
  offers New File, Open File… and Open Folder… ("New Text Tab" is now "New File"), and an
  opened folder shows at the left of the panel as in Sublime Text; Notes keep their notes as
  Markdown files of a notes folder with subfolders as groups (no `notes.json`).
- **Checks**: `npm test` **91 passed**. `npm run test:e2e` **81 passed** (new: + menu, Open
  File and Open Folder, IDE commands hidden without an IDE, Problems filter in the bar, and
  the notes folder: choose folder, groups, rename, move, Trash, changed-on-disk decision).
  `cargo test` **84 passed** (1 ignored; new: folder scan, paths inside the folder, revision
  checked saves, no-replace create/rename/move), Clippy and `cargo fmt --check` clean,
  `npm run build` and `format:check` passed.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 79.

Thirteenth review (2026-11-01, decisions [016](../decisions/016-tabs-and-editors.md),
[018](../decisions/018-layout-templates.md); changes in [002](../decisions/002-editor-and-data.md),
[004](../decisions/004-file-manager.md) and [009](../decisions/009-notes.md)):

- **Implemented**: a Text Editor tab's Split Right/Down, or a text tab dropped at an edge of a
  Text Editor, divides the panel into editor groups with a line between them (a split marked
  `group`), which maximize and close together and never hold other modules; a Text Editor
  added to the workspace is a page to write on without a tab, typing makes it an Untitled
  tab, and closing the last tab leaves the page (and the panel's folder) instead of closing
  the panel; the Text Editor highlights by file name with the Code Editor's grammars (no
  language server needed); Notes drop the word "vault" and the comparison with Obsidian;
  Notes' header has new-note and new-group icon buttons and names new items and renames in
  the tree instead of a dialog; the File Manager's right-click menu has New file and New
  folder (a file's name is typed with its extension); a File Manager double click, Enter or
  pin opens a text file as a tab of the workspace's Text Editor (or a new one beside), files
  dragged onto a Text Editor open there, and other files still go to their default
  application; layout templates (Save Layout as Template…, Open Layout Template…, Delete
  Layout Template…) keep modules and their places in `layouts.json`.
- **Checks**: `npm test` **96 passed** (new: editor groups in the model, templates to and
  from workspaces). `npm run test:e2e` **84 passed** (new: editor groups, the page to write
  on, File Manager open and drag into the Text Editor, context menu New file, inline Notes
  naming, layout templates). `cargo test` **86 passed** (1 ignored; new: template validation,
  no silent replace, damaged file). Clippy and `cargo fmt --check` clean, `npm run build`
  and `format:check` passed. Browser runs used a fresh Vite server on another port: the
  running `tauri dev` server's hot-reloaded modules made the File Manager's pin test fail
  with two module instances.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 80.

Fourteenth review (2026-11-01; changes in [002](../decisions/002-editor-and-data.md),
[003](../decisions/003-terminal.md), [004](../decisions/004-file-manager.md) and
[016](../decisions/016-tabs-and-editors.md)):

- **Implemented**: the File Manager names new files and folders in a row at the top of its
  list and renames in the row (F2), without a dialog (the field is shared with Notes); its
  right-click menu adds **Open in Terminal** (a tab of the workspace's Terminal, or a new one
  beside) and **Open in IDE (New Window)** (a new window that starts with an IDE on the
  folder, checked by Rust and taken once by that window); a Text Editor page keeps the ✕ in
  its panel bar, which closes the panel; tabs have soft top corners and the selected tab joins
  its content without the line under it, as in VS Code; the Text Editor's status bar shows
  the active file's path at its left; a Terminal panel's **+** lists the detected shells and
  adds the chosen one as a tab; terminal tabs can be renamed in place from the tab menu.
- **Checks**: `npm test` **96 passed**. `npm run test:e2e` **86 passed** (new: a terminal
  panel's shell menu and tab rename, File Manager Open in Terminal and Open in IDE; updated:
  inline File Manager naming, the page's close button, the status bar path). `cargo test`
  **86 passed** (1 ignored). Clippy and `cargo fmt --check` clean, `npm run build` and
  `format:check` passed. Browser runs again used a fresh Vite server on another port.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 81.

Fifteenth review (2026-11-01; changes in [003](../decisions/003-terminal.md) and the new
[019](../decisions/019-fonts.md)):

- **Implemented**: the terminal's 16 ANSI colors follow the user's prompt colors and
  installed Nerd Fonts are tried first; Workspace Settings → General → Font (the interface
  font) with **Use for all modules**, and a Font field in the Text Editor, IDE, Terminal and
  File Manager tabs and two (Tasks, Notes) in Tasks and Notes. Fonts apply at once to open
  editors and running terminals and are kept in `preferences.json`.
- **Checks**: `npm test` **100 passed** (new: font variables, "all", fallbacks, rejected
  names). `npm run test:e2e` **87 passed** (new: a module font, a rejected name, the General
  font for all modules). `cargo test` preferences test passed (fonts kept and validated).
  Clippy and `cargo fmt --check` clean, `npm run build` and `format:check` passed.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 82.

Sixteenth review (2026-11-01; changes in [003](../decisions/003-terminal.md) and the new
[020](../decisions/020-powershell-prompt.md)):

- **Implemented**: Workspace Settings → Terminal → **PowerShell prompt**, a `.ps1` file new
  PowerShell terminals run after the profile (`-NoExit -EncodedCommand`, at most 8 KiB, a
  warning line when it cannot be read); the dependency-free example
  `examples/powershell/path-venv-git-prompt.ps1` (folder, venv/Conda, Git branch, `❯❯`).
  References to oh-my-posh were removed; Mozaik never depended on it.
- **Checks**: `npm test` **100 passed**. `npm run test:e2e` **87 passed** (updated: the
  prompt field rejects a non-`.ps1` path and saves a trimmed one). `cargo test` **87 passed**
  (1 ignored; new: PowerShell detection, Base64 of UTF-16LE, the prompt file's path, BOM, size
  and encoding checks). Clippy and `cargo fmt --check` clean, `npm run build` and
  `format:check` passed. The example was run in Windows PowerShell 5.1 (`-NoProfile`): the
  prompt text in the repository (`git(main)`), home, `C:\`, a deep folder and with a venv,
  `$LASTEXITCODE` kept. With the execution policy `Restricted`, `-File` was refused and
  `-EncodedCommand` ran it. PowerShell 7 is not installed here.
- **Not run in Tauri**: see [VALIDATION](../validation/ide-debugging.md#v08-debugging-qualification) item 83.

Seventeenth review (2026-11-01; changes in [003](../decisions/003-terminal.md),
[007](../decisions/007-workspace-shortcuts.md) and [018](../decisions/018-layout-templates.md)):

- **Implemented**: font fields list every installed font when opened (a datalist showed
  only the ones matching the chosen font) and filter as the user types; a module font set by
  General → Use for all modules is dimmed and says why on hover. The Workspace key no
  longer lists Right Alt. Save Layout as Template, the IDE's New File/New Folder/Rename and
  Tasks' New List ask for the name in a palette-style prompt (`NamePrompt`, replacing
  `NameDialog`); replacing, opening and deleting a template are confirmed in a palette pick
  list. In a terminal Ctrl+Shift+C still copies a selection and closes the panel without one.
- **Checks**: `npm test` **100 passed**. `npm run test:e2e` **88 passed** (new: Ctrl+Shift+C
  in a terminal; updated: the font list after a pick, the disabled font's hint, the template,
  explorer and Tasks name prompts). `npm run build` and `format:check` passed. Not run in
  Tauri: the native tooltip and the terminal's copy with a real selection.

## v0.8.0 release preparation

- Version 0.8.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json`; the first
  public release.
- Licensed GPL-3.0-or-later (`LICENSE`), with `THIRD_PARTY_NOTICES.md` for bundled software
  and Excalidraw's fonts. elkjs (EPL-2.0, Mermaid's optional `layout: elk`) is replaced at
  build time by `src/plugins/mermaid/no-elk.ts`; diagrams use Mermaid's dagre layout (Mermaid 12
  defaults to ELK) and a file asking for `layout: elk` shows a message.
- `npm audit` reports no vulnerabilities: `overrides` raise lodash-es and, inside
  Excalidraw's pinned tree, nanoid and KaTeX to fixed releases. Excalidraw stays 0.18.1.
- The File Manager also refuses to open Python scripts, MMC consoles, CHM help, MSIX/APPX
  packages and Windows shell link types.
- The README is a short introduction; the per-tool text moved to `docs/USER_GUIDE.md`.
- The Windows installer is built by the `Release` workflow, started by hand from GitHub
  Actions on `main`: it checks that the three versions agree and that no `v<version>` tag or
  release exists, runs the `Validate` checks, builds the NSIS installer and creates a draft
  release with it and its SHA-256 file. The tag is created only when the draft is published,
  so a failed run leaves nothing behind. The workflow has not run on GitHub yet.
- `Validate` runs on Windows only for v0.8.0. On ubuntu-24.04 two browser tests failed
  (Close Others left all tabs open; the Delete key on a note row opened no dialog) and could
  not be reproduced on Windows; the Linux job returns after they are checked on Linux.

## v0.9.0 release preparation

- Version 0.9.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the
  lock files). A minor release: the reviews since v0.8.0 add features within the V0.8
  scope (no new plan module) and change how Notes stores its data.
- **Upgrading from v0.8.0:** Notes now keeps each note as a Markdown file in a folder chosen in
  Workspace Settings; the old `notes.json` in app data is not read or migrated and stays where
  it was ([009](../decisions/009-notes.md)). Release notes must say so.
- Main changes since v0.8.0: Text Editor editor groups, a folder beside the editor, a page to
  write on, New File/Open File from **+**, highlighting by file type and the path in its
  status bar; layout templates from the palette; fonts per module or for all; a PowerShell
  prompt file; picking a terminal's shell and renaming terminal tabs; File Manager file and
  folder creation in the list, opening files in the Text Editor and folders in a terminal or a
  new IDE window; names asked in the palette's place.
- Since the seventeenth review a module that is still loading shows an empty panel instead of
  "Opening…", and every font field lists its default first (System font, Default or General
  font, with the family it shows), so a chosen font can be undone.
- Security check: `npm audit` reports no vulnerabilities; `cargo audit` reports no
  vulnerabilities, only warnings for unmaintained or unsound crates in the Linux GTK/D-Bus
  tree of Tauri (`proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`, `glib`
  0.18), which Mozaik does not use directly. The capabilities and CSP are unchanged since
  v0.8.0. The Rust commands added since v0.8.0 (layout templates, Notes files, fonts, the
  PowerShell prompt file, `choose_folder`, `take_window_start`) validate their input; font
  names cannot leave the CSS value, and the prompt file must be an absolute `.ps1` path of at
  most 8 KiB, passed Base64-encoded, never joined into a command line. A Notes group that is a
  link or junction out of the notes folder was still accepted for new notes, new groups, moves
  and Trash (notes already checked this); groups are now checked the same way.
- The prompt file runs with the user's rights, like their profile, and `-EncodedCommand` is
  not subject to the execution policy ([020](../decisions/020-powershell-prompt.md)). Changing
  the setting needs the renderer, which can already type into a terminal, so it adds no new
  way to run code.

## Eighteenth review (after v0.9.0)

- Color themes and IDE zoom ([021](../decisions/021-themes-and-zoom.md)); the IDE status bar
  uses a smaller font and cuts long CMake choices with an ellipsis (the full text is in the
  tooltip); Source Control no longer repeats the branch above Changes (the status bar shows
  it); code hovers and completions float in their own popup color with an edge and shadow.
  Browser checks only; native WebView2/WebKitGTK rendering of the themes is not yet verified.
- Developer: Reload Window and `mozaik -ide <path>`
  ([022](../decisions/022-reload-and-command-line.md)). The argument parsing has a Rust test;
  the reload and the command line were not run natively.
- IDE Explorer: Ctrl/Shift multi-selection, cut/copy/paste shared with the File Manager
  (a name in use asks Keep Both, Replace or Skip), a drag preview next to the pointer,
  vscode-icons-style kind icons drawn in Mozaik, and New File/New Folder/Refresh/Collapse
  Folders on the title while hovered (E2E with a fake backend).
- File Manager search through subfolders and the This PC page
  ([004](../decisions/004-file-manager.md)): Rust tests and E2E with a fake backend; not yet run
  on native Windows or Linux.
- File Manager files open as a tab in the File Manager's panel when the workspace has no Text
  Editor (E2E). Drawings and diagrams clicked in the IDE Explorer open in Excalidraw or
  Mermaid as a tab among the code editors (not covered by E2E yet).
- clangd gets `--query-driver` for the compilers CMake recorded in the build folder, not only
  for a chosen kit, so a preset that picks MinGW lets clangd find its standard library. Paths
  from CMake's record use the platform's separators, so GDB found next to the compiler is
  `C:\…\bin\gdb.exe`, not `C:/…/bin\gdb.exe`. Rust tests; not yet run against a native MinGW
  preset project. A recorded compiler is passed only when it exists outside the project, is
  named like a compiler and holds no glob characters: a repository could commit a build folder
  whose record and `compile_commands.json` name its own program, which clangd would then run
  when a file is opened (found in the v0.10.0 security check).
- The Windows installer ships Microsoft's current ConPTY (`conpty.dll`, `OpenConsole.exe`)
  so full-screen terminal programs (opencode, Claude Code) scroll back as in Windows Terminal
  ([023](../decisions/023-conpty.md)). The download script ran here; the installer build and the
  programs in a native Mozaik terminal were not run.
- CMake files get Mozaik's own highlighting and completion (commands, keywords, variables,
  the file's targets): unit tests and E2E.
- IDE features can be turned off in Settings → IDE → Features
  ([024](../decisions/024-ide-features.md)): E2E for the sidebar, status bar, panel, gutter and
  palette; a Rust test for the preference. That no clangd or Git process starts was not
  observed natively.
- Undo and Redo of file operations, shared by the File Managers and the IDE Explorer
  ([025](../decisions/025-file-undo.md)), and same-folder pastes without a question: E2E with fake
  file systems and a Rust test for the transfer report. Restoring from the real Recycle Bin
  or freedesktop Trash was not exercised natively.
- IDE Explorer: names typed in the tree's rows, no text selection while dragging, a click
  on the empty space clears the selection, file icon themes from the palette with preview,
  and a Settings gear in the activity bar: E2E.

## v0.10.0 release preparation

- Version 0.10.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the
  lock files). A minor release: the reviews since v0.9.0 add features within the V0.8 scope.
  Build the Windows installer with `npm.cmd run package:windows` (it ships ConPTY,
  [023](../decisions/023-conpty.md)); a plain `tauri build` leaves it out.
- **Upgrading from v0.9.0:** nothing to migrate. `preferences.json` gains `ideDisabledFeatures`
  and `ideIconTheme`; files without them get every IDE feature on and the Seti icons. The
  Explorer's box-shaped file badges are replaced by the Seti icon theme.
- Main changes since v0.9.0: color themes and IDE zoom; Developer: Reload Window and
  `mozaik -ide <path>`; File Manager search through subfolders, a This PC page, Undo/Redo of
  file operations (shared with the IDE Explorer) and same-folder pastes without a question;
  IDE Explorer multi-selection, cut/copy/paste, rename in place and file icon themes; CMake
  highlighting and completion; IDE features that can be turned off; clangd finding MinGW's
  headers with presets; the current ConPTY in the installer; colored task priorities.
- Security check: `npm audit` reports no vulnerabilities. `cargo audit` reports no
  vulnerabilities; its warnings are the unmaintained or unsound crates of Tauri's Linux
  GTK/D-Bus tree listed for v0.9.0, and `async-executor` 1.14.0 being yanked, now 1.14.1. The
  capabilities and CSP are unchanged since v0.9.0. The Rust commands added since v0.9.0 —
  `list_drives`, `search_directory`/`cancel_search` (names only, links not followed, at most
  5000 results, cancellable, query up to 260 characters), `reload_window` (a folder checked as
  a project root, which `project_open` already accepts) and `restore_from_trash` (only to a
  free path, never replacing) — validate their input and give the renderer nothing it could
  not already do. One finding was fixed: clangd's `--query-driver` took the compilers named in
  the build folder's CMake record, so a repository that commits a build folder could have
  clangd run its own program when a file is opened; recorded compilers must now exist outside
  the project and be named like compilers. ConPTY is downloaded only by the build script, with
  a pinned SHA-256. Starting the debugger still runs GDB found next to the recorded compiler;
  debugging builds and runs the project's code anyway, so it already trusts the project.
- Checks run for this release: Rust tests, Clippy, `cargo fmt`, vitest, the full Playwright
  suite, the production offline test and the format check. The installer was not built and
  nothing was run natively here.

## Review after v0.10.0

- **Ctrl+Shift+M** Minimize Window, also a palette command and rebindable
  ([007](../decisions/007-workspace-shortcuts.md)). The Code Editor no longer opens CodeMirror's
  lint panel with it. Unit-tested key matching only; minimizing was not run in Tauri.
- A note's Edit page is a CodeMirror editor with the editing shortcuts of the text and code
  editors (Ctrl+L, Ctrl+D, Ctrl+Alt+Up/Down, Alt+click, line comment chords, Find / Replace)
  and Markdown highlighting ([009](../decisions/009-notes.md)). Browser-tested (Notes and
  Settings scenarios); IME and AltGr typing in a note were not checked natively.
- IDE zoom scales the whole IDE as in VS Code, not only the code text: its panels, tabs,
  menus, docked bars, Output lines and bottom panel terminals
  ([021](../decisions/021-themes-and-zoom.md)). Browser-tested (IDE zoom scenario and the full
  E2E suite); WebView2/WebKitGTK rendering at other sizes was not checked natively.

## v0.11.0 release preparation

- Version 0.11.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the
  lock files). A minor release: the changes since v0.10.0 add features within the V0.8 scope.
  Build the Windows installer with `npm.cmd run package:windows` (it ships ConPTY,
  [023](../decisions/023-conpty.md)); a plain `tauri build` leaves it out.
- **Upgrading from v0.10.0:** nothing to migrate; no stored file changed its format. The
  existing `ideFontSize` now sizes the whole IDE (its ratio to 13px), so a user who enlarged
  the code text will see the sidebar, tabs, bottom panel and status bar grow with it.
- Main changes since v0.10.0: IDE zoom scales the whole IDE as in VS Code (panels, tabs,
  menus, docked bars, Output lines and bottom panel terminals); Ctrl+Shift+M Minimize Window;
  a note's Edit page is a CodeMirror editor with the text and code editors' editing
  shortcuts, Find / Replace and Markdown highlighting; centered C++ pluses and badges on
  well-known folders in the Explorer icons.
- Security check: `npm audit` reports no vulnerabilities. `cargo audit` (advisory database
  of 1403 advisories) reports no vulnerabilities; its five warnings are the unmaintained or
  unsound crates of Tauri's Linux GTK/D-Bus tree listed for v0.9.0 (`proc-macro-error`,
  `zbus_names`, `zvariant`, `zvariant_derive`, `glib` 0.18), which Mozaik does not use
  directly. Nothing under `src-tauri` changed since v0.10.0 except the version: no new Rust
  commands, and the capabilities and CSP are the same (Minimize Window uses the
  `core:window:allow-minimize` permission the window already had). No dependency was added
  or updated. The renderer changes add no network access, no HTML injection (the existing
  `innerHTML` uses are CodeMirror markers, sanitized LSP Markdown and Mermaid's strict SVG,
  unchanged) and no new native calls; the IDE zoom is a CSS variable set from a number the
  preferences already validate (8–32).
- Checks run for this release: Rust tests (94 passed, 1 ignored), Clippy with `-D warnings`,
  `cargo fmt --check`, vitest (108), the full Playwright suite (96), the production offline
  test and the format check. The installer was not built and nothing was run natively here.

## Twenty-first review (after v0.11.0)

The user's list of IDE and File Manager requests ([026](../decisions/026-ide-and-file-manager-requests.md)).

Run on Windows 11 in this workspace: `cargo test` (105 passed, one ignored), `cargo clippy`,
`cargo fmt`, `npm test` (125 passed), `npm run build`, the production offline test, and the full
Playwright suite in Edge (110 passed) with fake native backends. The real clangd test also passed
against the clangd on this machine: its semantic tokens color names, and with `-Wall` as a fallback
flag an unused variable shows a warning. `clangd --check` showed the flags reach the compile command
from a compilation database, and clang-tidy reported the unused variable with `--checks` and
`--extra-arg=-Wall`.

**Not run in the desktop app (Tauri, WebView2):** copying, cutting and pasting between two windows and
two processes; a real `.lnk` from Windows (the format's reader is unit-tested on built bytes);
`navigator.clipboard` in the code menu and Copy Path, which only ran in Edge with permission granted;
F5 and Ctrl+R against WebView2's own accelerators (only Edge's); the minimap's rendering, scale factors
and speed on large files; `git log` through the app, on a real repository.

## v0.12.0 release preparation

- Version 0.12.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release: the changes since v0.11.0 add features within the V0.8
  scope. Build the Windows installer with `npm.cmd run package:windows` (it ships ConPTY,
  [023](../decisions/023-conpty.md)); a plain `tauri build` leaves it out.
- **Upgrading from v0.11.0:** nothing to migrate. Stored files gain fields with defaults (a pin's
  label, the new preferences, the analysis settings), and older files load. Behavior a user will
  notice: a click in the Explorer no longer moves the focus to the editor (double click or Enter
  does); F5 and Ctrl+R no longer reload the window; clangd and clang-tidy get `-Wall -Wextra` by
  default, so existing projects may show more warnings (Settings → IDE → C/C++).
- Main changes since v0.11.0 ([026](../decisions/026-ide-and-file-manager-requests.md)): the minimap with
  Git's changes as bands and the scrollbar right of it, themed scrollbars, Git marks beside the line
  numbers, the Source Control graph, refresh and multi-select, VS Code's Search with ignored files on
  request, Markdown preview in the Text and Code Editors, C++ highlight themes over clangd's semantic
  tokens, compiler warnings and default clang-tidy checks, a file clipboard shared by all windows,
  opening Windows shortcuts, named pins and their list, centered jumps, and the code menu's Cut, Copy
  and Paste.
- **Security check.** `npm audit` reports no vulnerabilities. `cargo audit` (1409 advisories, 502
  crates) reports no vulnerabilities; its five warnings are the unmaintained or unsound crates of
  Tauri's Linux GTK/D-Bus tree listed for earlier releases (`proc-macro-error`, `zbus_names`,
  `zvariant`, `zvariant_derive`, `glib` 0.18), which Mozaik does not use directly. Capabilities, CSP
  and CI workflows are the same as v0.11.0. The only dependency change is `uuid`'s `v5` feature, which
  adds `sha1_smol` (BSD-3-Clause, covered by the notices); it names a cache folder and protects nothing.
  The diff since v0.11.0 was read for new commands, process arguments, HTML sinks and network access.
  It adds no HTML sink or network request; the Markdown tables stay React elements with plain text.
  New process arguments are validated (check names, `-W…` flags without a comma, so no `-Wl,`), and
  commit text from `git log` is only ever rendered as text.
- **Found and fixed by that review** ([026](../decisions/026-ide-and-file-manager-requests.md)):
  - A shortcut naming `run.cmd.` or `run.cmd ` passed the extension check, and ShellExecute runs such
    a name (a probe with a harmless script on this machine showed it; not run through the app), against
    the rule that the File Manager runs no programs. Reachable only through shortcuts, new in this
    release.
  - A shortcut's target on a network path was looked up, which connects to that host. Found by reading
    the code, with no host to try it against; a test now shows such targets are refused.
  - `git status`, which Mozaik runs by itself, started a clean filter from the opened folder's own
    `.git/config` (a probe and a test with real Git showed it). The fixed command was not new in this
    release, so earlier releases very likely have it too; they were not run to confirm. `git add` and
    `git restore`, which the user starts, keep their filters on purpose.
- **Not changed, for a later decision:** the release workflow uses actions by tag (`actions/*@v4`,
  `dtolnay/rust-toolchain@stable`), not by commit, in a job that can write releases; the installer is
  not code-signed; the CSP keeps `style-src 'unsafe-inline'`. Configure, build, clangd and clang-tidy
  read a project's own files as before, so a project one does not trust should not be built.
- Checks run for this release: Rust tests (108 passed, 1 ignored), Clippy with `-D warnings`,
  `cargo fmt --check`, vitest (125), the full Playwright suite (111), now with scrollbars shown, the
  production offline test and the format check on the committed files. The installer was not built and
  nothing was run natively here: the steps in `docs/VALIDATION.md` after v0.11.0 are still open.

## After v0.12.0: errors on the minimap, large C++ files

- The minimap marks lines with errors. Git's marks compare whole lines, the Problems view renders only
  the rows in view, and Outline re-renders only with a new answer ([026](../decisions/026-ide-and-file-manager-requests.md#large-files)).
- Measured with a CPU profile in Edge on 6,000 lines of C++ and the real clangd 23, in Vite's dev build,
  time from the click to the editor showing or to typing 30 characters: open with a reformatted base
  37.2 s → 0.21 s; with every third line changed 2.5 s → 0.23 s; typing with 1,844 problems 3.5 s →
  0.49 s. Plain opening was already 0.2 s, unchanged.
- Checks run: vitest (131), `tests/e2e/ide.spec.ts` and `ide-clangd.spec.ts` (38), build, format check.
  **Not run in the desktop app (Tauri, WebView2)**, so the user's own file has not been measured.

## Calculator (2026-11-21)

- New module ([035](../decisions/035-calculator.md)): Scientific and Programmer modes with on-screen
  keys and the keyboard, any number of panels, history and memory for the session only. Pure
  renderer code: no Rust command, file or network request.
- Checks run: vitest (206, 17 of them the calculator's), the full Playwright suite (151, 3 new in
  `tests/e2e/calculator.spec.ts`, Edge headless), the production offline test, build and format
  check. **Not run in the desktop app (Tauri, WebView2)**; the
  steps in `docs/VALIDATION.md` → Calculator are open.

## Acceptance coverage

| Criteria         | Current evidence                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| AC-01, 03–18, 24 | Pure model and/or browser tests; native modifier behavior remains to be checked                    |
| AC-02            | Independent renderer construction implemented; two native windows not manually exercised           |
| AC-19            | Snapshot persistence and live-session lock implemented; actual kill/relaunch recovery flow pending |
| AC-20–22         | Revision, encoding and clean/dirty boundary tests; actual native watcher/dialog flow pending       |
| AC-23            | Binary/encoding rejection and large-document fallback tested                                       |
| AC-25            | Bundled frontend external-request audit passed; native disconnected-machine run pending            |
| AC-26            | View teardown, state disposal and watcher refcounts implemented; native resource profiling pending |
| AC-27            | Windows native and both Linux/Wayland smoke matrices pending                                       |

See [manual validation checklist](../VALIDATION.md) for the remaining reproducible steps.

## After v0.12.0: the IDE as a whole

A window with an IDE holds only the IDE (other modules float beside it, Ctrl+Shift+Enter), code panels are editor groups (one file can show in several), every file opens as a tab among the code editors (images in a viewer), Claude Code and Codex run beside the code, each module has a font size, and Mermaid previews zoom and move ([027](../decisions/027-ide-as-a-whole.md), [021](../decisions/021-themes-and-zoom.md), [008](../decisions/008-mermaid.md)). Verified in browser tests only; the native steps are in [VALIDATION](../VALIDATION.md).

## SonarQube ([028](../decisions/028-sonarqube.md))

- **Implemented**: a SonarQube view in the IDE's activity bar connects a project to a server
  (address and project key from `sonar-project.properties`, a user token in the system's
  credential store) and shows the issues and Quality Gate of the analysis CI made for the local
  branch's merge request, else the branch, else the main branch. Issues are placed in the
  working tree through Git and the editor's text (as analyzed, moved, changed, unmatched), drawn
  in the editor, listed in Problems as `SonarQube`, and two refreshes are compared (fixed, new).
  Read-only GET requests through Rust on Connect and Refresh only; no scanner, no local analysis.
- **Checks**: `cargo test` **125 passed** (1 ignored), among them a stand-in server on 127.0.0.1
  modeled on SonarQube Cloud's public responses and a real temporary Git repository; Clippy and
  `cargo fmt --check` clean. `npm test` **147 passed**, `npm run test:e2e` **124 passed** (new:
  the SonarQube view, Problems, editor marks, tracking while editing, compared refreshes),
  `npm run test:production` **1 passed**, `npm run build` and `format:check` passed.
- **Not run in the desktop app (Tauri)** and not against a SonarQube Server: see
  [VALIDATION](../validation/ide.md#sonarqube-028).

## v0.13.0 release preparation

- Version 0.13.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release. Build the Windows installer with
  `npm.cmd run package:windows` (it ships ConPTY, [023](../decisions/023-conpty.md)).
- **Linux packages.** The `Release` workflow now also builds a `.deb` and an AppImage on Ubuntu
  22.04, after running the Rust tests there, and attaches them to the draft with their SHA-256
  files; the release notes say they are untried. A failed Linux job leaves them out and keeps
  the Windows installer. Only the draft job may write to the repository now (before, the Windows
  build job could). The workflow has not run on GitHub with these changes.
- **First Linux build, in WSL (Ubuntu 24.04, WSLg) on this machine:** the same commands built
  `Mozaik_0.13.0_amd64.deb` (21.8 MiB) and `Mozaik_0.13.0_amd64.AppImage` (96.8 MiB); the app was
  not started from them. There, Rust tests 125 passed (1 ignored) after two tests that parsed
  Windows paths on Linux were fixed (the code was right), Clippy was clean, and vitest (147), the
  build, the format check, the full Playwright suite (124 passed, the clangd test skipped without
  clangd) and the production offline test passed. Playwright's Chromium ran with NSS from Ubuntu's
  packages unpacked into a cache folder, as `sudo` was not available.
- **Found on Linux and fixed:** releasing the middle button pastes Linux's primary selection into
  the focused editor in Chromium, so closing a tab with it added the last selected text to another
  file (unsaved, undoable). A probe and a new browser test showed it; the release's default is now
  prevented on workspace and agent session tabs, and the test also fails on Windows without the
  fix. This was the "Close Others" failure that kept Linux out of `Validate` since v0.8.0: it
  failed only after another test of the same browser had selected text. The other one (Delete on a
  note row) passed. `Validate` runs on ubuntu-24.04 again. Whether WebKitGTK pastes the same way
  is not known: the app was not run on Linux.
- **Upgrading from v0.12.0:** nothing to migrate. New files are added only when used
  (`sonar.json`; the token in the credential store), and the new preferences (module font sizes)
  have defaults. Behavior a user will notice: a window with an IDE holds only the IDE, code panels
  split into editor groups, and every file opens as a tab among the code editors
  ([027](../decisions/027-ide-as-a-whole.md)).
- Main changes since v0.12.0: the IDE as a whole with editor groups and file tabs, Claude Code and
  Codex sessions beside the code, a font size per module, Mermaid previews that zoom and move,
  errors on the minimap and faster large C++ files, and the SonarQube view
  ([028](../decisions/028-sonarqube.md)), the one network access, to the user's own server.
- **Security check.** `npm audit` reports no vulnerabilities. `cargo audit` (1422 advisories, 565
  crates) reports no vulnerabilities. Its eight warnings are the five listed for v0.12.0 and three
  new ones of the same kind: keyring's Secret Service on Linux brings zbus 4 (`zbus_names` 3,
  `zvariant` 4, `zvariant_derive` 4, unmaintained like the zbus 5 crates Tauri already uses).
  - **New dependencies.** `reqwest` with `native-tls` (SChannel on Windows, the system's OpenSSL
    on Linux) and `keyring` add 60 crates, all under MIT, Apache-2.0 or BSD-3-Clause and covered
    by the notices. `dbus-secret-service` is in the lock file only as an optional dependency that
    is not built.
  - **Unchanged.** Capabilities and CSP are as in v0.12.0: the renderer still cannot reach the
    network. The workflows changed only as described above (Linux packages, Linux in `Validate`).
  - **What the review of the diff since v0.12.0 found.** It was read for new commands, process
    arguments, HTML sinks and network access, and adds no HTML sink: the server's texts render
    as text, with no links. The SonarQube requests are GETs to the saved address only. A token
    stays with the address it was saved for, and is never returned to the renderer or logged. A
    redirect to another scheme, host or port is not followed (tested). Issue paths outside the
    analyzed folder are dropped (tested). The new Git commands take only 7–64 hex digit commit
    names, and `git diff` starts none of the repository's own filters (now tested, like `status`).
- **Found and fixed by that review** ([027](../decisions/027-ide-as-a-whole.md#coding-agents)):
  - With Command Prompt as the shell, an agent's `cmd /k claude` ran a `claude.bat` at the top of
    the opened project instead of the installed Claude Code, because Command Prompt looks in the
    current folder first. A probe with a harmless script on this machine showed it, outside the
    app; a Windows test shows `NoDefaultCurrentDirectoryInExePath=1`, now set for those sessions,
    stops it. The agents are new in this release, so no released version had this.
- **Not changed, for a later decision**, as in v0.12.0: the release workflow uses actions by tag,
  the installer is not code-signed, and the CSP keeps `style-src 'unsafe-inline'`. An `http://`
  SonarQube address sends the token unencrypted; the view warns about it but still allows it.
- **Checks run for this release:**
  - Rust: tests (125 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`.
  - Front end: vitest (147), the full Playwright suite (125 with the middle-click test), the
    production offline test, the build and the format check.
  - On Linux (WSL): as listed above.
  - Not done: the Windows installer was not built, and the app was not run natively on either
    system. The steps in `docs/VALIDATION.md` after v0.11.0 and v0.12.0, and for SonarQube, are
    still open.

## Window identity and command control (2026-11-07)

- **Implemented:** the centered control in the custom top strip opens the existing command
  palette and shows the IDE project name, the explicitly opened layout template name, or
  Mozaik. The document and native window title use the same identity (`<name> — Mozaik`). The
  renderer received only Tauri's narrow `allow-set-title` permission.
- **Checks:** TypeScript, production frontend build, format check, Vitest (**147 passed**),
  `cargo check`, and three focused Playwright scenarios for the control, layout title and IDE
  project title passed.
- **Not run natively:** the title and control were not inspected in WebView2 or the Windows
  taskbar/window switcher; this remains in [VALIDATION](../validation/ide.md#v07-ide-qualification).

## Command control text and a second IDE (2026-11-07)

- **Implemented:** the command control sits centered in the visible strip above the panels
  and shows the focused IDE's project name, or Command Palette without an IDE; a layout name
  stays in the OS window title only while the window holds panels. A second IDE splits the
  whole window and opens on the right, keeping the first sidebar's width; a third is refused
  (decision [027](../decisions/027-ide-as-a-whole.md)).
- **Checks:** TypeScript, production frontend build, format check, Vitest (**148 passed**)
  and the full Playwright suite (**127 passed**).
- **Fixed:** closing one of two IDEs from its code editor (Ctrl+Shift+C) left its code
  editors open; they now close with it.
- **Not run natively:** the control's vertical placement and two IDEs side by side were not
  inspected in WebView2.

## Markdown links and pictures, VS Code-like dark themes (2026-11-07)

- **Markdown preview** ([029](../decisions/029-markdown-links-and-themes.md)): a README's allowed
  HTML layout renders; heading links scroll, local file links open the file (code beside code,
  else a Text Editor tab), local pictures show from blobs. Web links and pictures stay text.
- **Themes:** Dark Modern, Dark+, Monokai, One Dark, Dracula, Solarized Dark, Abyss, Tomorrow
  Night Blue, Kimbie Dark and High Contrast Dark.
- **Checks:** TypeScript, production frontend build, format check, Vitest (**156 passed**)
  and the full Playwright suite (**128 passed**; a new scenario covers pictures, heading and
  file links and inert scripts in the IDE preview).
- **Not run natively:** pictures read through `drawings_read_image` in WebView2, the Text
  Editor's link opening (only the IDE's is browser-tested) and the new themes' look.

## Recent projects in Add to Workspace: IDE (2026-11-07)

- **Palette:** Add to Workspace: IDE lists Empty Project, then the ten folders opened last
  (`ide-recent.json` now keeps a list, still readable by earlier versions)
  ([029](../decisions/029-markdown-links-and-themes.md)).
- **Checks:** cargo fmt, Clippy, Rust tests (**126 passed**, 1 ignored), TypeScript, build,
  format check, Vitest (**156 passed**) and the full Playwright suite (**129 passed**).
- **Not run natively:** the list read from the real `ide-recent.json` in WebView2.

## Starter CMake project, floating IDE in a new window, `mozaik -i` and `-t` (2026-11-08)

- **IDE:** CMake: New Project in Empty Folder (palette) and New CMake Project (sidebar menu)
  write `CMakeLists.txt` and `main.cpp` into an empty project folder (hidden entries allowed,
  `create_new`, no replace) ([030](../decisions/030-cmake-starter-and-command-line.md)).
- **Workspace:** Add to Workspace: IDE with Ctrl+Shift+Enter in a window with panels (palette or
  launcher) opens the chosen folder in a new window, past the two-IDE limit.
- **Command line:** `-i`/`-ide`/`--ide`; `mozaik -t <file>`/`--text` in a Mozaik terminal
  opens the file in that window (beside the Terminal tab, or in the IDE's code editors) through
  a per-process request folder (`requests.rs`), elsewhere in a new window.
- **Checks:** cargo fmt, Clippy, Rust tests (**129 passed**, 1 ignored), TypeScript, build,
  format check, Vitest (**157 passed**) and the full Playwright suite (**131 passed**).
- **Not run natively:** `mozaik -t` from Terminal, IDE and agent sessions (env variables,
  watcher events on Windows and Linux), the new window from Ctrl+Shift+Enter, and the starter
  project configured and built with a real kit.

## Explorer: Reveal in File Manager and Open in Integrated Terminal (2026-11-08)

- **IDE:** the Explorer's menu on a file or folder opens that folder (a file's folder) in a
  floating File Manager beside the IDE, or in a new terminal of the project's bottom panel.
  Both are off while several rows are marked.
- **Checks:** TypeScript, build, format check, Vitest (**157 passed**) and the full Playwright
  suite (**132 passed**).
- **Not run natively:** the File Manager and the shell started in the chosen folder on Windows
  and Linux.

## Files in their own IDE, faint inactive C++ code (2026-11-08)

- **IDE:** with two IDEs in a window, a file from one IDE's Explorer (or any jump into its
  project) opens among that IDE's code editors, not the ones focused last
  ([027](../decisions/027-ide-as-a-whole.md)).
- **C++:** lines an `#if`/`#ifdef` leaves out show faintly, from clangd's inactive regions
  (clangd 17+) or its `comment` tokens (older) ([026](../decisions/026-ide-and-file-manager-requests.md)).
- **Checks:** see the commit; the Playwright tests use a fake clangd.
- **Not run natively:** dimming with a real clangd (17+ or older) in the desktop app.

## v0.16.0 release preparation

- Version 0.16.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release: new features, no breaking change. Build the Windows
  installer with `npm.cmd run package:windows` (it ships ConPTY, [023](../decisions/023-conpty.md));
  the release workflow also drafts the Linux `.deb` and AppImage.
- **Upgrading from v0.15.0:** nothing to migrate. `preferences.json` gains `ideMinimapWidth`,
  `ideMinimapScale` and `ideDiffChangesOnly`, which take their defaults when missing. Behavior a
  user will notice:
  - Comparisons open on the whole file. **Changes Only**, or the new setting, folds the
    unchanged lines.
  - In the IDE's terminals Ctrl+F opens Find instead of reaching the shell. The Terminal
    module's terminals are unchanged.
  - Ctrl+F, F3 and Ctrl+G never open the WebView's find bar.
  - Windows appear only once their theme is applied.
- Main changes since v0.15.0:
  - VS Code's find widget in every editor and in comparisons.
  - Find in the IDE's terminals.
  - Comparisons: whole files with an overview, resizable sides, and marks by lines.
  - A commit's changes from the Source Control graph.
  - Minimap width and scale.
  - Multi-select in the Testing view, and VS Code's debug keys.
  - `#include` folder completion.
  - CMake: Debug.
  - Ten more dark themes.
  - The IDE status bar cursor.
  - Windows that start hidden until themed.
- **Security check.** `npm audit` reports no vulnerabilities. `cargo audit` (1446 advisories, 565
  crates) reports none; its eight warnings are those of v0.15.0 (`proc-macro-error`, the
  `zbus_names`/`zvariant` family and `glib`, all through Tauri's Linux stack). The only new
  dependency is `@xterm/addon-search` 0.16.0, pinned (MIT, from the xterm.js project, no
  dependencies of its own); `Cargo.lock` changed only in Mozaik's own version.
  - **Changed configuration:** windows start with `visible: false`, and the capability gains
    `core:window:allow-show` and `core:window:allow-set-focus`. The capability is scoped to
    Mozaik's own windows, and these only show and focus them. The CSP, the network rules and
    the release workflow are unchanged.
  - **What the review of the diff since v0.15.0 found.** It was read for new commands,
    process arguments, file writes, paths and what crosses between processes. Nothing needed
    a fix:
    - `git_commit_files` and `git_commit_text` only read. They accept a revision of 7–64
      hexadecimal characters, so no option or revision expression can reach Git. Paths go
      through the existing pathspec check: inside the repository, no `..`, a literal
      pathspec. They run under the same fixed `git()` with fsmonitor off and no prompt, and
      `diff-tree` gets `--no-ext-diff --no-textconv`, so no repository-configured program
      starts. `cat-file blob` applies no filters, and the blob goes through the usual text
      decode, which rejects binary data.
    - The new preferences are range-checked in Rust: minimap width 40–240, scale 1–3.
    - `show_later` only shows a window that is still hidden after 4 s.
    - The front end adds no HTML injection. Commit authors and terminal text are rendered
      as text. The Find regular expressions are the user's own and run only on the user's
      own text.
- **Not changed, for a later decision**, as in v0.15.0:
  - The release workflow uses actions by tag.
  - The installer is not code-signed.
  - The CSP keeps `style-src 'unsafe-inline'`.
  - An `http://` SonarQube address sends the token unencrypted (the view warns).
  - The File Manager's program types are a deny list.
- **Checks run for this release:**
  - Rust: tests (130 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`.
  - Front end: vitest (171), the full Playwright suite (140), the production offline test, the
    build and the format check.
  - Not done: the installer was not built, and nothing was run natively here. The steps in
    `docs/VALIDATION.md` after v0.11.0 and still open are:
    - The v0.15.0 items.
    - The 2026-11-10 sections: find widgets, terminal Find, hidden start, comparisons,
      themes, Testing, debug keys, minimap and commit changes.

## Find widget and comparison keys (2026-11-10)

- **Find / Replace** ([016](../decisions/016-tabs-and-editors.md), `find.ts`): VS Code's find
  widget in the Text Editor, the Code Editor, Notes and comparisons: toggles, count, Find in
  Selection, Preserve Case, history; Find (Ctrl+F) and Replace (Ctrl+H) in Workspace Settings.
- **Comparison sides** (`Diff.tsx`): the Code Editor's selection keys, Go to line and Find on
  both sides; undo, comments, brackets and Replace on the current side; the read-only side
  takes a cursor but no change.
- **Checks:** tsc, Prettier, vitest, the full Playwright suite (139 tests, a comparison test
  for the keys and the widget); a screenshot of the widget.
- **Not run natively:** the widget and the keys in WebView2 or WebKitGTK.

## Windows start hidden until themed (2026-11-10)

- Every window (the first one and `new_workspace`) is built with `visible: false`. The page
  shows it (`core:window:allow-show`, `allow-set-focus`) once its preferences and theme are
  applied, so the WebView's white surface never flashes before the dark UI. If the page never
  gets there, Rust shows the window after 4 s (`show_later` in `lib.rs`).
- **Checks:** cargo fmt, Clippy, cargo test, tsc, Prettier, vitest (171), build, Playwright
  `workspace.spec.ts` (30). **Not checked natively:** that the flash is gone and the window
  shows on WebView2 and WebKitGTK (Wayland); browser tests do not create windows.

## Terminal Find and find widget placement (2026-11-10)

- **IDE terminal Find** (`TerminalFind.tsx`, `@xterm/addon-search` 0.16.0, pinned): Ctrl+F
  (`terminal.find`, rebindable) in the bottom panel's Terminal and Run views shows a widget like
  VS Code's terminal find: Match Case, Whole Word, Regular Expression, the count (up to 1000),
  previous/next, Escape. No Replace. The Terminal module's terminals keep Ctrl+F for the shell.
- **Find widget** stays left of the minimap at any minimap width.
- **WebView find bar:** Ctrl+F, F3 and Ctrl+G (with or without Shift) that no module took are
  stopped (`opensFindBar` in `shortcuts.ts`), so WebView2's find bar never opens.
- **Checks:** tsc, Prettier, vitest (171), build, the full Playwright suite (140 tests; a new one
  for the widget's place, the stopped keys and the terminal Find). Matching and counting on
  terminal text were checked once with text written into xterm.js in the browser, with a
  screenshot; there is no shell in the browser tests.
- **Not run natively:** whether WebView2 leaves its find bar closed for these keys (Chromium
  honors `preventDefault` for them, as for the reload keys) and the terminal Find in WebView2 or
  WebKitGTK.

## More dark themes (2026-11-10)

- **Themes** ([029](../decisions/029-markdown-links-and-themes.md)): Nord, Gruvbox Dark, Tokyo
  Night, Catppuccin Mocha, GitHub Dark, Ayu Mirage, Everforest Dark, Rosé Pine, Night Owl and
  Material Palenight, token sets in `themes.ts`.
- **Checks:** tsc, Prettier, vitest and the settings Playwright tests; screenshots of a few.
- **Not run natively:** the themes in WebView2 or WebKitGTK.

## Comparison sides (2026-11-10)

- **Resizable sides** (`diffSides.ts`): the line between a comparison's sides moves with a
  drag (each side keeps at least a tenth), a double click centers it; the share stays for the
  next comparison while the window lasts.
- **Horizontal scrolling:** the merge view makes each side as tall as its text, so a side's
  horizontal scrollbar lay under its last line. Each side now has a bar under it at the
  bottom of the view, kept in step with the side (Shift+wheel and touchpads scroll the side
  itself, as before); the sides' own bars are hidden. Since 2026-11-17 the sides scroll
  sideways together, as in VS Code (a narrower side stops at its end without pulling the
  other back); up and down they always did, the merge view being one scroller.
- **Checks:** a Playwright test (drag, double click, the bars' place and scrolling), the other
  comparison and Source Control tests, a screenshot of the layout, tsc, Prettier, vitest.
- **Not run natively:** dragging and the bars in WebView2 or WebKitGTK.

## CMake: Debug, comparison overview and whole files (2026-11-10)

- **CMake: Debug** in the palette starts debugging, as Debug: Start Debugging (CMake Tools'
  name for it), while no session runs.
- **Comparisons** show the whole file by default; **Changes Only** in a comparison's bar folds
  the unchanged lines (three around each change), and Settings → IDE → Editor → **Comparisons
  show changes only** makes that the start of every comparison (`ideDiffChangesOnly`).
- **Overview** (`diffOverview.ts`): at a comparison's right, after VS Code's diff editor,
  the whole comparison in one column, removed lines red at its left and added lines green at
  its right, no code; the visible part is a slider. It replaces the comparison's scrollbar: a
  press centers that place, a drag moves the slider, the wheel scrolls.
- **Checks:** a Playwright test (whole file, overview scrolls, Changes Only folds and
  unfolds), the Source Control, settings, minimap and debug Playwright tests, vitest, tsc,
  Prettier, `cargo fmt`, the Rust preferences test.
- **Not run natively:** the overview and the hidden scrollbar in WebView2 or WebKitGTK, and
  CMake: Debug starting a real debugger.

## Comparisons by lines (2026-11-10)

- **Source Control comparisons** mark only the lines that differ, as `git diff` does. The
  merge view diffed characters with a scan limit (500); past it, on a larger file with edits
  spread through it, it marked everything between the first and last edit as one change (a
  180 KB file with ten 60-character edits showed some 4,000 changed lines). Lines are now
  paired first (the Git gutter's `alignment`), and characters are compared only inside a
  changed block, for the inline highlights (`lineDiff.ts`).
- **Checks:** vitest (the old diff marks the test file as one change, the new one finds its
  twelve), the Source Control and comparison Playwright tests. About 10 ms for 1,500 changed
  lines and 120 ms for a whole reindented 180 KB file, in Node.
- **Not run natively:** a comparison of a large changed file in the desktop app.

## Testing selection, debug keys and values, floating panels, includes, centering (2026-11-10)

- **Testing:** Ctrl/Shift marks several tests (Ctrl+A, arrows, Escape), a marked row's ▶ or
  the bar's counted ▶ runs them together; Collapse All / Expand All folds every suite.
- **Debugging** ([012](../decisions/012-debugging.md)): VS Code's keys (F5, F6, F10, F11,
  Shift+F11, Shift+F5, Ctrl+Shift+F5, F9), acting only while they can and not in a terminal,
  File Manager or drawing; the toolbar moves by its grip, its buttons name their keys. Locals
  that GDB cannot read together are read one at a time (reproduced with GDB 18.1: junk locals
  before their constructor failed the whole scope). Debug Hover hides the language server's
  hover beside it and evaluates a hovered selection.
- **Floating panels:** a panel moved past the window's edge no longer makes the page
  scrollable (the workspace area clips).
- **`#include` completion:** clangd already offers folders (checked with clangd 23); choosing
  one now opens the completions inside it, as in VS Code.
- **Centering:** Undo/Redo and Back/Forward bring an off-screen place to the middle of the view
  and leave an on-screen one still.
- **Checks:** vitest, the Testing, Run and Debug, floating panel, `#include` and centering
  Playwright tests (each new assertion fails without its change), `tsc`. The GDB and clangd
  behavior was checked by driving them over DAP/LSP from Node, not through the app.
- **Not run natively:** the debug keys (F10 and F11 in WebView2 and WebKitGTK), the toolbar drag,
  Locals and the hover against a real session in the desktop app, the floating panel at the
  window's edge, include completion with clangd in the app.

## Status bar cursor, Problems folding, minimap settings, commit changes (2026-11-10)

- **IDE status bar:** the code editor's `Ln, Col` at the right, before line ending and encoding.
- **Problems:** a file's row folds its problems, per project, as search results do.
- **Minimap:** width (40–240 px) and scale (1×–3×) in Settings → IDE → Editor. A drag no longer
  follows the line under the pointer while the minimap itself scrolls (which jumped back and
  forth): a press centers that line, then the drag moves the slider by the pointer's distance,
  scrolls apply once per frame and the theme colors are read only when they change.
- **Testing:** a suite's tests are indented under it.
- **Source Control graph:** a commit opens to its changed files, a file opens a read-only
  comparison with the parent ([026](../decisions/026-ide-and-file-manager-requests.md)); a button
  shows or hides the authors.
- **Drawings in the IDE:** an Excalidraw drawing or Mermaid diagram opened from the Explorer, among
  the code editors, has the IDE's size for its tab and status bar (IDE zoom), as the code tabs
  beside it; floating panels keep their module's size.
- **Folding:** a block whose closing bracket starts its line folds up to the line before it, as in
  VS Code, so an `else` stays on its own line.
- **Checks:** `cargo test` (preferences, Git: commit files and text in a real repository), vitest
  for the folding ranges, the Source Control Playwright test (graph, comparison, authors), `tsc`.
- **Not run natively:** the minimap drag and the commit comparison in the desktop app.

## v0.15.0 release preparation

- Version 0.15.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release: new features, no breaking change. Build the Windows
  installer with `npm.cmd run package:windows` (it ships ConPTY, [023](../decisions/023-conpty.md));
  the release workflow also drafts the Linux `.deb` and AppImage.
- **Upgrading from v0.14.0:** nothing to migrate; no stored file changed its format. `-ide` still
  works beside the new `-i`. Behavior a user will notice: every terminal's environment now has
  `MOZAIK_REQUESTS` and `MOZAIK_TERMINAL`, and C++ code an `#ifdef` leaves out is faint.
- Main changes since v0.14.0: a starter CMake project in an empty folder, an IDE in a new window
  from Add to Workspace, `mozaik -i <folder>` and `mozaik -t <file>`
  ([030](../decisions/030-cmake-starter-and-command-line.md)), Reveal in File Manager and Open in
  Integrated Terminal in the Explorer, files opening in their own IDE when two share a window
  ([027](../decisions/027-ide-as-a-whole.md)), faint inactive C++ code
  ([026](../decisions/026-ide-and-file-manager-requests.md)), and Escape closing Excalidraw's export
  dialog after an export.
- **Security check.** `npm audit` reports no vulnerabilities. `cargo audit` (1422 advisories, 565
  crates) reports none; its eight warnings are those of v0.14.0. No dependency changed since
  v0.14.0 (neither lock file, apart from Mozaik's own version).
  - **Unchanged:** the CSP, the network rules, the Tauri capabilities and the release workflow.
  - **What the review of the diff since v0.14.0 found.** It was read for new commands, process
    arguments, file writes, paths and what crosses between processes. Nothing needed a fix:
    - `project_create_cmake` writes only `CMakeLists.txt` and `main.cpp` in a validated project
      root that holds nothing but hidden entries, with `create_new`, so no file (or link in its
      place) is replaced or followed. The folder's name reaches `CMakeLists.txt` as letters,
      digits and `_` only.
    - `requests.rs`: the request folder is under the user's own local app data, one per process,
      replaced at start and removed at exit. A request is read only from a regular `.json` file
      (not a link) of at most 64 KiB, needs a valid terminal session ID and an absolute path, and
      only opens that path as text in the session's window, through the usual validated read; it
      runs nothing and opens nothing in another application. Writing one needs the folder and a
      session ID, which only processes started in that terminal get: they can already do what the
      user can, so this gives them nothing more. That includes a `\\host\share` path, which such a
      process could reach itself.
    - Open in Integrated Terminal passes a folder that goes through the existing
      `start_directory` check; the shell is still chosen from the detected list.
    - Inactive regions from clangd become line decorations only, bounded by the document.
- **Not changed, for a later decision**, as in v0.14.0: the release workflow uses actions by tag,
  the installer is not code-signed, the CSP keeps `style-src 'unsafe-inline'`, an `http://`
  SonarQube address sends the token unencrypted (the view warns), and the File Manager's program
  types are a deny list.
- **Checks run for this release:**
  - Rust: tests (129 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`.
  - Front end: vitest (160), the full Playwright suite (134), the production offline test, the
    build and the format check.
  - Not done: the installer was not built, and nothing was run natively here. The steps in
    `docs/VALIDATION.md` after v0.11.0 and v0.12.0, for SonarQube, Markdown links and pictures,
    `mozaik -t`, the Explorer's new commands and inactive C++ code are still open.

## v0.14.0 release preparation

- Version 0.14.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release. Build the Windows installer with
  `npm.cmd run package:windows` (it ships ConPTY, [023](../decisions/023-conpty.md)); the release
  workflow also drafts the Linux `.deb` and AppImage.
- **Upgrading from v0.13.0:** nothing to migrate. `ide-recent.json` now keeps a list and still
  writes `root`, so v0.13.0 reads it. Behavior a user will notice: other modules float beside an
  IDE, a second IDE opens beside the first, the command control in the top strip, the Markdown
  preview's links and pictures and the new dark themes.
- Main changes since v0.13.0: window names and the command control, floating modules beside an
  IDE and a second IDE ([027](../decisions/027-ide-as-a-whole.md)), Markdown preview links, local
  pictures and a README's HTML layout, VS Code-like dark themes and recent projects in Add to
  Workspace: IDE ([029](../decisions/029-markdown-links-and-themes.md)).
- **Security check.** `npm audit` reports no vulnerabilities. `cargo audit` (1422 advisories, 565
  crates) reports none; its eight warnings are those of v0.13.0. No dependency changed since
  v0.13.0 (neither lock file).
  - **Unchanged:** the CSP and the network rules. The renderer gained only Tauri's
    `core:window:allow-set-title`. One new command, `project_recents`, reads the app's own
    `ide-recent.json` and returns the folders that still exist.
  - **Release workflow** (changed after the v0.13.0 check, in that tag): the workflow's default
    stays `contents: read`; only the new `draft` job may write, and it builds nothing, it only
    creates a draft from the uploaded packages and checks each expected file.
  - **What the review of the diff since v0.13.0 found.** It was read for new commands,
    permissions, process arguments, HTML sinks and paths. The README HTML of the preview never
    reaches the page as markup: a fixed tag list becomes React elements with validated
    attributes only (sizes are numbers, px or %, spans 2–1000), links are spans, not `<a>`, and
    pictures are blobs in `<img>`, where an SVG's scripts do not run. No link or picture of a
    local document can name another computer, so a README cannot make Windows send the user's
    NTLM hash to a share; the code already refused it, and a test now covers eleven spellings
    (`\\server`, `//server`, `file://server`, percent-encoded, `\\?\UNC\`…).
- **Found and fixed by that review** ([029](../decisions/029-markdown-links-and-themes.md)):
  - In a Text Editor's preview, a link to a file that is not text opened it in its default
    application with one click. The program list keeps `.exe`, `.bat` and the like out, but not
    types that act on their own (`.rdp` connects to a server and asks for a password, `.iqy`
    fetches a web query, `.docm` macros, `.iso` mounts), and a link's text and `title` can hide
    its target. Such a link now only shows a notice; the File Manager still opens these files,
    by their real name. A Playwright test fails without the fix. Links are new in this release,
    so no released version had this. (The IDE's preview already opened them as file tabs.)
- **Not changed, for a later decision**, as in v0.13.0: the release workflow uses actions by tag,
  the installer is not code-signed, the CSP keeps `style-src 'unsafe-inline'`, and an `http://`
  SonarQube address sends the token unencrypted (the view warns). The File Manager's list of
  program types is a deny list: `.rdp`, `.iqy`, `.docm`, `.iso`-like types still open there in
  their default application after the user's double click, as in every release.
- **Checks run for this release:**
  - Rust: tests (126 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`.
  - Front end: vitest (157), the full Playwright suite (130), the production offline test, the
    build and the format check.
  - Not done: the installer was not built, and nothing was run natively here. The steps in
    `docs/VALIDATION.md` after v0.11.0 and v0.12.0, for SonarQube and for Markdown links and
    pictures are still open.

## Install target, folder tab, Ctrl+D, delete progress, deleted files (2026-11-17)

- **CMake:** the build target list offers `install` after `all` (`cmake --build … --target
install`); the File API does not list it, so Rust accepts that one name besides the
  configured targets.
- **Text Editor:** a page to write on with a folder beside it shows a tab named after the
  folder (no close button; the panel's ✕ still closes it). Long names are not shortened.
- **Ctrl+D** works as VS Code's Add Selection to Next Find Match: a cursor selects its word,
  then whole, same-case words are added; begun from a selection, Match Case and Whole Word
  come from the find widget (case-insensitive by default). The added match becomes the main
  selection, the search wraps, and an open find widget shows the text.
- **File Manager:** Delete and Shift+Delete show "Moving to Trash · 3 of 120 items" (or
  "Deleting …") in the status bar while they run, like a paste (without Cancel).
- **IDE Explorer:** a folder listing that answers after a newer one is dropped, so a listing
  read while a delete was going on can no longer bring the deleted item back until a reload;
  expanded folders that are gone fold and lose their watches. A delete in the Explorer closes
  the tabs of the deleted files (and of files in deleted folders), as in VS Code; tabs with
  unsaved changes stay. An open document whose file is gone shows one plain notice (Save As,
  no Reload) instead of the raw read error, and the notice goes if the file comes back.
- **Checks:** vitest (174, with Ctrl+D tests), the full Playwright suite (140), `cargo test`,
  Clippy, `cargo fmt --check`, the build and the format check.
- **Not run natively:** the install target with a real CMake project, delete progress with the
  real Recycle Bin, and the Explorer delete race on Windows.

## Comparison scroll, test suites marked, folder in a Text Editor (2026-11-17)

- **Comparisons** (Source Control, commits): the two sides scroll sideways together, as in
  VS Code; a side narrower than the other stops at its end and does not pull the other back.
  Up and down they already moved together.
- **Testing:** suites are marked like tests (click, Ctrl+click, Shift+click ranges over suites
  and tests, Ctrl+A); a plain click on a suite also opens or folds it, → and ← do from the
  keyboard. ▶ on a marked row, or the bar's counted ▶, runs every marked test and all tests
  of the marked suites. The earlier Ctrl+click on a suite that marked its tests is gone.
- **File Manager:** the context menu adds **Open in Text Editor** for the right-clicked
  folder (or the folder shown): a new Text Editor panel beside, with the folder at its left
  and a tab named after it; floating beside an IDE.
- **Checks:** the build, vitest (174), the format check and the full Playwright suite (140),
  with new steps in the comparison, Testing and File Manager tests.
- **Not run natively:** sideways scrolling with a touchpad or Shift+wheel in WebView2.

## Line endings, value menus, OpenCode (2026-11-18)

- **Line endings** ([002](../decisions/002-editor-and-data.md)): CR-only files open in the Text
  and Code Editors and save as CR. A file that mixes endings opens with the one most of its
  lines use (ties: CRLF, LF, CR), as VS Code does; the status bar says `Mixed → CRLF` and only
  the user's save writes that ending on every line. Search replace and the language server's
  multi-file edits refuse to rewrite a closed file that mixes them. A drawing or diagram that
  mixes them takes one kind on its first autosave after an edit.
- **Debugging** ([012](../decisions/012-debugging.md)): a right-click on a value in Variables,
  Watch or Debug Hover offers Set Value, Copy Value, Copy as Expression and Add to Watch; a
  watch adds Add, Edit, Copy and Remove Expression and Remove All Expressions. Copy Value
  evaluates in DAP's `clipboard` context where the adapter announces it (Rust's allowlist now
  passes that context; `repl` stays rejected). The Code Editor's menu and the palette have
  **Add to Watch** for a one-line selection or the expression at the cursor.
- **OpenCode** ([027](../decisions/027-ide-as-a-whole.md)): a third coding agent beside Claude
  Code and Codex; Rust's `Agent` enum adds the fixed program name `opencode`. When an agent's
  last session closes, the panel shows another agent that still has sessions.
- **Checks:** `cargo test` (131), Clippy, `cargo fmt --check`, vitest (174), the build, the
  format check and the full Playwright suite (140), with new steps for the value menus and
  OpenCode against the fake adapter.
- **Not run natively:** opening and saving mixed or CR-only files in the desktop app, Copy
  Value with GDB and lldb-dap, and `opencode` starting through each shell.

## Text Editor folding, diagrams in Markdown previews, Copy Path (2026-11-19)

- **Text Editor** ([031](../decisions/031-editor-structure-and-diagrams.md)): the Code Editor's
  grammar-based folding (chevrons, Ctrl+Shift+[ / ]), bracket matching, selection matches and,
  in a file with a grammar, closing brackets.
- **Markdown previews** ([031](../decisions/031-editor-structure-and-diagrams.md)): a Markdown
  file opens as its preview in the Text and Code Editors (a new document keeps its source);
  `mermaid` and `svg` blocks and a README's `<svg>` are drawn as blob pictures, inert.
- **File Manager**: Copy Path in the row menu.
- **Checks:** vitest (178), the build, the format check and the full Playwright suite (142;
  new scenarios for the Text Editor's folding and brackets, Mermaid and SVG in its preview, and
  Copy Path).
- **Not run natively:** Mermaid and SVG pictures from blobs in WebView2 and WebKitGTK, and
  Copy Path's clipboard in the desktop app.

## v0.17.0 release preparation

- Version 0.17.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release: new features, no breaking change. Build the Windows
  installer with `npm.cmd run package:windows` (it ships ConPTY, [023](../decisions/023-conpty.md));
  the release workflow also drafts the Linux `.deb` and AppImage.
- **Upgrading from v0.16.0:** nothing to migrate; no stored file changed shape. Behavior a
  user will notice:
  - Files with mixed or CR-only line endings open instead of being refused. Saving a mixed
    one writes one kind on every line.
  - Ctrl+D adds the next match as VS Code does (whole, same-case words from a cursor).
  - In the Testing view, suites are marked like tests; the former Ctrl+click on a suite that
    marked its tests is gone.
  - A delete in the IDE Explorer closes the tabs of the deleted files (unsaved ones stay).
- Main changes since v0.16.0:
  - Mixed and CR-only line endings.
  - Debugging: value menus with Copy Value, Copy as Expression and Add to Watch, and Add to
    Watch from the code.
  - OpenCode beside Claude Code and Codex.
  - File Manager: Open in Text Editor for a folder, and delete progress.
  - CMake: the `install` target.
  - Testing: suites marked and run together with tests.
  - Comparisons scroll sideways together.
  - Ctrl+D as in VS Code; a folder page's tab is named after its folder.
- **Security check.**
  - **`npm audit`** reports one high advisory, in `picomatch` (GHSA-fc5q-39xc-vjpf, ReDoS
    through repeated extglobs). It covers every published version (`<=4.0.7`), so there is
    no fix to install. `npm audit fix --force` would only downgrade Excalidraw to 0.17.6, and
    it stays pinned. `picomatch` comes in through build tools only: Vite, Vitest, and
    Excalidraw's declared `sass` → `chokidar`. None of them is in the shipped bundle;
    `dist` has no `picomatch`, `anymatch` or `readdirp` code. Its globs are the build's own
    patterns, never user input. To check again when a fixed version appears.
  - **`cargo audit`** (1533 advisories, 565 crates) reports no vulnerability. It has nine
    warnings:
    - The eight of v0.16.0: `proc-macro-error`, the `zbus_names`/`zvariant` family and
      `glib`, all through Tauri's Linux stack.
    - One new one: `chrono` 0.4.45 is marked unmaintained (RUSTSEC-2026-0543, an
      "unmaintained" notice, not a vulnerability), through `trash` 5.2.9. Left as it is
      until `trash` moves off it.
  - **Dependencies:** none was added or changed. `package-lock.json` and `Cargo.lock`
    changed only in Mozaik's own version. The CSP, the capability, the network rules and the
    release workflow are unchanged.
  - **What the review of the diff since v0.16.0 found.** It was read for new commands,
    process arguments, file writes, paths and what crosses between processes. It found one
    issue, now fixed:
    - **Fixed:** Copy Value's `evaluate` in the `clipboard` context was rejected by Rust's
      DAP allowlist. The UI then copied the shown text, so the full value was never copied.
      The allowlist now passes `clipboard`, an expression context like `watch` and `hover`.
      `repl`, which runs debugger commands such as `shell`, stays rejected, and the Rust test
      covers both.
    - The new `opencode` agent is a fixed program name in Rust's `Agent` enum, so the
      renderer still names no program.
    - The CMake `install` target is the one literal name accepted besides the configured
      targets, and only on a build the user starts. It writes to the project's own
      `CMAKE_INSTALL_PREFIX`, as `cmake --install` would.
    - Line endings: decoding now accepts CR and mixed endings and still rejects binary data
      and invalid UTF-8. Writes keep the revision checks and atomic replace. Search replace
      and LSP edits refuse a closed file with mixed endings rather than changing its endings
      without the user's save.
    - The delete progress channel only reports counts and names of items the user chose.
    - The front end adds no HTML injection. Values, expressions and folder names are rendered
      as text, and the clipboard write is the user's own action.
- **Not changed, for a later decision**, as in v0.16.0:
  - The release workflow uses actions by tag.
  - The installer is not code-signed.
  - The CSP keeps `style-src 'unsafe-inline'`.
  - An `http://` SonarQube address sends the token unencrypted (the view warns).
  - The File Manager's program types are a deny list.
- **Checks run for this release:**
  - Rust: tests (131 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`.
  - Front end: vitest (174), the full Playwright suite (140), the production offline test, the
    build and the format check.
  - Not done: the installer was not built, and nothing was run natively here. The steps in
    `docs/VALIDATION.md` after v0.11.0 and still open are:
    - The v0.16.0 items.
    - The 2026-11-17 and 2026-11-18 sections: install target, delete progress, folder in a
      Text Editor, line endings, value menus and OpenCode.

## Explorer refresh, syntax choice, panel motion, typed folders (2026-11-19)

All in [032](../decisions/032-explorer-syntax-motion-and-folders.md).

- **IDE Explorer**: Collapse Folders no longer drops the root's watch, Refresh always lists
  the root, and changes reported within the 200 ms debounce add up instead of replacing each
  other, so files a coding agent writes show.
- **Text Editor**: the status bar's language button and Text Editor: Select Syntax… choose a
  document's syntax (Auto Detect, then every language); `.jsonc`/`.json5` read as JSON.
- **Workspace**: panels glide to their new places and new ones grow in when the layout's
  structure changes; the drop preview glides. Off with reduced motion.
- **Typed folders**: Browse… in the Open Project lists, and Open Folder… of the IDE sidebar
  and the Text Editor, type a folder in the palette with Tab completion, starting in the
  terminals' start folder.
- **File Manager**: items on a drive without a Recycle Bin are deleted permanently only after
  a confirmation that says so (also in the IDE Explorer); text files open in a Text Editor or
  the Notes panel, else in a new panel beside, no longer as a tab of the File Manager's panel.
- **Checks:** vitest (181), Rust tests (131 passed, 1 ignored), Clippy with `-D warnings`,
  `cargo fmt`, the build and the full Playwright suite (146; the existing scenarios run with
  reduced motion, new ones for panel motion, the syntax choice, the folder browser, the
  Explorer after Collapse Folders and deletes without a Recycle Bin).
- **Not run natively:** the watcher with a coding agent writing files, panel motion with
  terminals and editors in WebView2 and WebKitGTK, and a delete on a real network share.

## Rust: rust-analyzer (2026-11-19)

All in [033](../decisions/033-rust.md).

- **Language server**: rust-analyzer for `.rs` files beside clangd, found through rustup
  (`rustup which`, the project's toolchain) or chosen; never another application's copy. Rust builds its
  settings (Settings → IDE → Rust) and answers its configuration requests; it runs offline.
- **Editor**: completion, hover, diagnostics (pulled, with check-on-save's pushed ones),
  inlay hints, semantic tokens, navigation, rename, formatting, and the extension's Expand
  Macro Recursively, Locate Parent Module, Open Cargo.toml, Join Lines, Reload Workspace and
  Rebuild Build Dependencies.
- **Features**: C/C++ and Rust language servers turn off separately.
- **Checks:** Rust tests with rustup's rust-analyzer 1.92 (found through `rustup which`,
  the same version as the toolchain; skipped without the component), vitest, the build, and
  Playwright with that rust-analyzer (outline, inlay hints, definition, parent module, macro
  expansion, a pulled error) and with the real clangd.
- **Not run natively:** rust-analyzer started by the Tauri app, `rustup which` with a
  `rust-toolchain.toml`, check on save.

## Rust: Cargo, Run and Debug (2026-11-19)

All in [033](../decisions/033-rust.md).

- **Cargo**: profile, build and run targets from `cargo metadata`, Build/Check/Clippy/Clean
  with rustc's messages in Problems, Run in the bottom panel, status bar and palette.
- **Debug**: Cargo's run target, LLDB for Rust's MSVC toolchain, Rust's pretty-printers for
  LLDB and GDB from the toolchain.
- **Checks:** Rust tests with the real Cargo (metadata, a build from Mozaik's arguments, the
  program where Run looks) and the real lldb-dap (a Cargo program with PDB debug information
  stops at a breakpoint in `add`, its stack and a value are read through Mozaik's launch
  request); vitest; Playwright with a scripted Cargo (status bar, build problems, pick lists,
  Run, Clippy from the palette, Debug of the Cargo target) and the whole IDE suite.
- **Not run natively:** Cargo, Run and Debug started from the Tauri app; GDB with Rust's
  pretty-printers (a GNU toolchain); LLDB's pretty-printers (this machine's lldb-dap has no
  Python, so values show as raw structures).

## v0.18.0 release preparation

- Version 0.18.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release: new features, no breaking change. Build the Windows
  installer with `npm.cmd run package:windows` (it ships ConPTY, [023](../decisions/023-conpty.md));
  the release workflow also drafts the Linux `.deb` and AppImage.
- **Upgrading from v0.17.0:** nothing to migrate. Rust settings go to a new `rust.json` in the
  app config directory, and a project's settings gain a `cargo` entry that older files read as
  empty. Behavior a user will notice:
  - A Markdown file opens as its preview in the Text and Code Editors (Ctrl+Shift+V steps
    back to the source).
  - A text file opened from a File Manager goes to a Text Editor or the Notes panel, else to
    a new panel beside, no longer to a tab of the File Manager's panel.
  - On a drive without a Recycle Bin, Delete offers a permanent delete after a confirmation
    that says so, in the File Manager and the IDE Explorer.
  - Panels glide to their new places when the layout changes (off with reduced motion).
- Main changes since v0.17.0:
  - Rust: rust-analyzer, and Cargo's Build/Check/Clippy/Clean, Run and Debug
    ([033](../decisions/033-rust.md)).
  - Text Editor: grammar-based folding, bracket matching and a syntax choice.
  - Markdown previews draw Mermaid and SVG blocks as pictures.
  - Typed folders in the palette for Open Folder… and Browse….
  - File Manager: Copy Path, deletes where no Recycle Bin is.
  - IDE Explorer: Collapse Folders and Refresh keep the root watched.
- **Security check.**
  - **`npm audit`** reports no vulnerability. The `picomatch` advisory of v0.17.0 is no
    longer reported for the installed versions (2.3.2 and 4.0.7, unchanged in the lock file).
  - **`cargo audit`** (1550 advisories, 565 crates) reports no vulnerability. Its nine
    warnings are those of v0.17.0: `proc-macro-error`, the `zbus_names`/`zvariant` family and
    `glib` through Tauri's Linux stack, and `chrono` (unmaintained) through `trash`.
  - **Dependencies:** none was added or changed. `package-lock.json` and `Cargo.lock`
    changed only in Mozaik's own version. The CSP, the capability, the network rules and the
    release workflow are unchanged.
  - **What the review of the diff since v0.17.0 found.** It was read for new commands,
    process arguments, file writes, paths and what crosses between processes. It found one
    issue, now fixed:
    - **Fixed:** rust-analyzer's settings could be reached from the renderer. Rust looked
      for the literal text `"initialize"` and `didChangeConfiguration` before parsing a
      message, so the same request with its method in JSON escapes (`"initialize"`)
      passed unread, and its `initializationOptions` could name a `check.overrideCommand`
      for rust-analyzer to run. A forged answer to rust-analyzer's `workspace/configuration`
      could also race Rust's own. Rust now parses every renderer message and lets the
      renderer answer only server requests it was given, once; Rust tests cover the escaped
      methods and the forged answers ([033](../decisions/033-rust.md)).
    - Cargo: the renderer names only a project root, a step and a target id that Rust checks
      against `cargo metadata`; Run's program must lie in the target directory. Cargo's and
      rustc's queries are fixed argument lists. `rust_choose_cargo` takes its path from a
      native dialog only.
    - Debugging Rust: LLDB's `initCommands` and GDB's `--directory`/auto-load path are built
      in Rust from `rustc --print sysroot`, never from the renderer.
    - `without_trash` only reports which given paths have no Recycle Bin; it deletes nothing.
    - Markdown previews draw Mermaid (strict security) and SVG blocks as `<img>` blobs, so
      their scripts never run and they load nothing; the CSP already allowed `blob:` images.
      The one new `innerHTML` is a constant fold chevron.
    - rust-analyzer runs build scripts and procedural macros by default (as VS Code does
      once a folder is trusted); Settings → IDE → Rust turns them off. Recorded in 033.
- **Not changed, for a later decision**, as in v0.17.0:
  - The release workflow uses actions by tag.
  - The installer is not code-signed.
  - The CSP keeps `style-src 'unsafe-inline'`.
  - An `http://` SonarQube address sends the token unencrypted (the view warns).
  - The File Manager's program types are a deny list.
- **Checks run for this release:**
  - Rust: tests (143 passed, 1 ignored; with the real rust-analyzer, Cargo and lldb-dap),
    Clippy with `-D warnings`, `cargo fmt --check`.
  - Front end: vitest (187), the full Playwright suite (148), the production offline
    test, the build and the format check.
  - Not done: the installer was not built, and nothing was run natively here. The steps in
    `docs/VALIDATION.md` after v0.11.0 and still open are:
    - The v0.16.0 and v0.17.0 items.
    - The 2026-11-19 sections: Explorer refresh, syntax, motion, typed folders and network
      deletes; rust-analyzer; Cargo, Run and Debug.

## v0.19.0 release preparation

- Version 0.19.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release: a new module and shortcuts, nothing to migrate.
- **Upgrading from v0.18.0:** nothing to migrate; the Calculator saves nothing. Behavior a
  user will notice:
  - **Close Window is Ctrl+Shift+W**, no longer Ctrl+Shift+E (VS Code's key). With an IDE
    open, Ctrl+Shift+E/F/G/D show its Explorer, Search, Source Control and Run and Debug
    ([007](../decisions/007-workspace-shortcuts.md)).
- Main changes since v0.18.0:
  - Calculator: Scientific and Programmer modes, history, memory, a mode menu button
    ([035](../decisions/035-calculator.md)).
  - Modules reach each other only through the workspace contract; shared code moved to
    `src/lib`, `src/documents`, `src/editor-core`, `src/terminal-core` and `src/files`
    ([034](../decisions/034-module-boundaries.md)). No behavior change.
  - Panel glide uses a clip; docked tools stay unstretched while they minimize or restore.
  - README: the Calculator, Rust tools, Linux packages and checksums, the offline rule and
    its SonarQube exception, and rust-analyzer's build scripts.
- **Security check.**
  - **`npm audit`** reports no vulnerability.
  - **`cargo audit`** (1566 advisories, 565 crates) found **two new vulnerabilities**, both
    published after v0.18.0 and both reached only through Tauri, now **fixed** by a lock file
    update (`cargo update -p cookie -p url`):
    - `cookie` 0.18.2 → 0.18.3, RUSTSEC-2026-0594 (private cookie nonces can repeat in
      processes that fork; medium).
    - `url` 2.5.8 → 2.5.9 (with `form_urlencoded` 1.2.3), RUSTSEC-2026-0592 (stack overflow
      in `Url::origin()` on nested `blob:` URLs).
    - After the update it reports no vulnerability; its nine warnings are those of v0.18.0
      (`proc-macro-error`, the `zbus_names`/`zvariant` family and `glib` through Tauri's
      Linux stack, `chrono` unmaintained through `trash`).
  - **Dependencies:** no direct dependency was added or changed. `package-lock.json` changed
    only in Mozaik's own version; `Cargo.lock` in the three crates above and the version. The
    CSP, the capability, the network rules, `src-tauri` code and the release workflow are
    unchanged since v0.18.0.
  - **What the review of the diff since v0.18.0 found.** Every change is in the front end. It
    was read for new IPC commands, `eval`/`Function`, `innerHTML`, network, storage and
    clipboard use: there is none new except the Calculator's clipboard. One issue, now fixed:
    - **Fixed:** a Calculator paste typed every character of its first line as a key, and
      every key copies the expression, so a large clipboard text (megabytes of `1+1+…`) held
      the window. A first line over 1000 characters is now refused; a vitest case covers it.
    - The Calculator evaluates no text as code: keys build a list that a precedence reducer
      evaluates. Programmer values wrap to the word size after every operation, shifts are
      clamped to it and there is no power operator, so `bigint`s stay small; Scientific
      factorials stop at 170 and its results are checked for NaN and infinity.
    - `src/files/clipboard.ts` and the other moved files are the same code in new places;
      `boundaries.test.ts` checks that modules import no other module's files.
    - The sidebar keys act only with an IDE open and stay Excalidraw's in a drawing.
- **Not changed, for a later decision**, as in v0.18.0:
  - The release workflow uses actions by tag.
  - The installer is not code-signed.
  - The CSP keeps `style-src 'unsafe-inline'`.
  - An `http://` SonarQube address sends the token unencrypted (the view warns).
  - The File Manager's program types are a deny list.
  - The build warns that `AgentPanel.tsx` is imported both statically and lazily (as in
    v0.18.0), so its lazy chunk has no effect.
- **Checks run for this release:**
  - Rust: tests (143 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`,
    after the lock file update.
  - Front end: vitest (208), the full Playwright suite (151), the production offline test,
    the build and the format check.
  - Not done: the installer was not built, and nothing was run natively here. Open in
    `docs/VALIDATION.md`: the v0.16.0–v0.18.0 items, the Calculator section and the new
    sidebar keys and Close Window section.

## Tasks agent board ([036](../decisions/036-tasks-agent-board.md), branch `feature/tasks-agent-board`)

Specification: the user's approved plan (outside the repository), recorded in decision 036.
Merged into `main` for v0.20.0.

- **Delivered:** Kanban from 900 px; per-task agent sessions (Claude stream-json, Codex
  app-server, OpenCode serve) with Review, follow-ups and approvals answered in
  Tasks; local worktrees under app data; GitLab remote mode (project/branch search, cache
  clone, commit and push per turn, one merge request, Publish Failed Retry, Done cleanup);
  JIRA Server/Data Center import, Start and Done transitions; the last window's close asks
  before stopping agents; dropping agent work on Done runs the same checks as its menu.
- **Checks run (2026-11-28, Windows, this workspace):** Rust tests (152 passed, 1 ignored,
  including real-Git worktree isolation and a local GitLab HTTP double for 401/403 and rate
  limits without echoing the token), Clippy with `-D warnings`, `cargo fmt --check`; vitest (208), the
  full Playwright suite (152, new: Start work mode switch and side-effect-free Cancel), the
  production offline test, the build and the format check.
- **Not covered by tests yet:** redirects, project paging, idempotent merge request creation,
  fake provider processes and the full Review-to-Done flow in Playwright.
- **Not run:** any real GitLab, JIRA or provider session, OS notifications, the credential
  store, and the Tauri window close flow; see `docs/VALIDATION.md`.

## v0.20.0 release preparation

- Version 0.20.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A minor release: the Tasks agent board (decision 036, now merged
  into `main`) and a new Terminal setting.
- **Upgrading from v0.19.0:** nothing to migrate. Behavior a user will notice:
  - **Terminals keep 1,000 lines of scrollback**, no longer 5,000. Settings → Terminal →
    Scrollback chooses 500 to 50,000 ([003](../decisions/003-terminal.md)).
- Main changes since v0.19.0: the Tasks agent board (Kanban, Claude Code/Codex/OpenCode
  sessions in task worktrees or GitLab clones, JIRA import), the palette's repository pick,
  README screenshots of an example C++ project.
- **Memory and responsiveness.** Measured in Edge on the production build (`vite preview`):
  an empty window's JS heap after GC is about 3.3 MB; opening and closing each module (Text
  Editor, Excalidraw, Mermaid, Calculator, File Manager, Terminal) 40 times returns its DOM
  nodes and listeners, and the heap levels off (+0.2 MB over cycles 10–40, code caches), so
  no leak was found there. The running v0.19 install's process tree (one window with an IDE,
  terminals and agent panels) used about 810 MB private memory: WebView GPU process ~260 MB,
  renderers ~314 and ~127 MB, Rust ~27 MB. Fixed:
  - Task agent sessions: every step reread and rewrote the whole session file and sent the
    whole conversation to every window, and any agent's step re-rendered the whole board.
    Now at most 200 step lines are kept, unchanged updates are neither saved nor sent,
    windows get only the last agent message, the 20 newest messages and pending approvals,
    and a card re-renders only for its own session ([036](../decisions/036-tasks-agent-board.md)).
  - Commands that blocked the main thread now run on the blocking pool: the agent sessions
    list (read on every window focus), Stop, an approval's answer (OpenCode's HTTP reply),
    `lsp_servers`/`lsp_reset_server` (`rustup which`), the GitLab and JIRA settings
    (credential store); a remote start's provider handshake left the async runtime.
  - Terminal scrollback 5,000 → 1,000 by default (12 bytes a cell: a full
    200-column terminal held ~12 MB at 5,000 lines, ~2.4 MB at 1,000), as a setting.
  - The task details panel no longer keeps a lasting `will-change` GPU layer.
  - **Not changed, for a later decision:** an empty window still loads the IDE's editor, LSP,
    debug and CMake code (~500 KB of JS with CodeMirror) because `App.tsx` imports them
    statically; splitting it is a larger refactor. The GPU process size was not
    investigated natively.
- **Security check.**
  - **`npm audit`**: no vulnerability. **`cargo audit`** (1571 advisories, 565 crates): no
    vulnerability; its nine warnings are those of v0.19.0.
  - **Dependencies:** none added; `reqwest` gained its `json` and `blocking` features for the
    agent board (since v0.19.0). The CSP and the capability are unchanged.
  - **Review of the diff since v0.19.0** (task agents, GitLab, JIRA, the Tasks UI): task ids
    are UUIDs before any path; Git runs with fixed argument vectors and refs that cannot start
    with `-`; worktrees and clones are checked to be inside Mozaik's folders before Git or a
    removal touches them; tokens stay in the credential store and go only to their origin
    (redirects elsewhere refused); merge request links must match the GitLab origin; JIRA keys
    are validated; agent text is shown through the safe Markdown component; no new `eval`,
    `innerHTML` or network use in the renderer. One hardening, now done:
    - **Fixed:** the GitLab clone URL from the server's answer went to `git clone` as it was.
      It must now have the chosen protocol's form, and task Git commands run with
      `GIT_ALLOW_PROTOCOL=https:http:ssh` (no `ext::` or `file://`); a Rust test covers it.
  - **Not changed, for a later decision**, as in v0.19.0: actions by tag in the release
    workflow, the unsigned installer, `style-src 'unsafe-inline'`, an `http://` SonarQube or
    GitLab/JIRA address sends its token unencrypted, the File Manager's program deny list.
    New: agents run in their auto modes (OpenCode without a sandbox), as decision 036 chose;
    the README now says so. Provider handshakes have no timeout of their own.
- **Checks run for this release (2026-11-29, Windows):** Rust tests (177 passed, 1 ignored),
  Clippy with `-D warnings`, `cargo fmt --check`; vitest (209), the full Playwright suite
  (157), the production offline test, the build and the format check.
  - Not done: the installer was not built, and nothing was run natively here. Open in
    `docs/VALIDATION.md`: the earlier items, the Tasks agent board and the new Memory and
    responsiveness section.

## Tokens in the app config folder ([037](../decisions/037-tokens-in-app-config.md), 2026-11-30)

- SonarQube, GitLab and JIRA tokens moved from the system's credential store to
  `credentials.json` in the app config folder (`src-tauri/src/secrets.rs`); `keyring` removed.
  Reason: Windows with `DisableDomainCreds = 1` refused the credential ("No such logon
  session") and GitLab could not be connected. Tokens kept by earlier versions are entered again.
- Checks: Rust tests for keeping/removing tokens and a damaged file left unchanged (the `0600`
  test runs on Unix only), Clippy with `-D warnings`, `cargo fmt`. Not run natively: connecting
  GitLab, JIRA and SonarQube on Windows or Linux.

## Tasks agents installed with npm on Windows ([036](../decisions/036-tasks-agent-board.md), 2026-11-30)

- A Tasks OpenCode agent failed with "program not found" when `opencode` came from
  `npm i -g opencode-ai`: npm puts `opencode.cmd`, not an `.exe`, on `PATH`. Rust now starts the
  `.exe` such a shim runs (`agent_program` in `task_agent_processes.rs`), for Claude, Codex and
  OpenCode alike; Node-script shims are not resolved.
- Checks: a Rust test of the shim reading; on Windows 11 the resolver found the npm
  `opencode.exe` (1.19.6), `codex.exe` and `claude.exe` on the real `PATH` and each ran
  `--version`. Not run natively: a Tasks agent started with OpenCode from the app.

## v0.20.1 release preparation

- Version 0.20.1 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README. A patch release: the two fixes above, so GitLab can be connected
  where Windows refuses the credential store and a Tasks OpenCode agent installed with npm
  starts.
- **Upgrading from v0.20.0:** SonarQube, GitLab and JIRA tokens kept in the credential store
  are not migrated: Settings shows those connections without a token, and the user enters it
  again ([037](../decisions/037-tokens-in-app-config.md)).
- **Security check.** `npm audit`: no vulnerability. `cargo audit` (1590 advisories, 521
  crates): no vulnerability, six allowed warnings (nine in v0.20.0; `keyring` and its Secret
  Service stack were removed). No dependency added; the CSP and the capability are unchanged.
  Tokens are now plain text in the user's profile, as decision 037 records.
- **Checks run for this release (2026-11-30, Windows):** Rust tests (180 passed, 1 ignored),
  Clippy with `-D warnings`, `cargo fmt --check`; vitest (209), the full Playwright suite
  (157), the production offline test, the build and the format check.
  - Not done: the installer was not built here, and connecting GitLab or starting a Tasks
    OpenCode agent was not run natively.

## JIRA status follows on import ([036](../decisions/036-tasks-agent-board.md), 2026-11-30)

- A re-import moved nothing: only the first import placed a task by JIRA's status, and the
  search (`resolution = Unresolved`) no longer returned issues resolved in JIRA. Each JIRA task
  now keeps the status category Mozaik last saw; an import moves the task when JIRA's changed
  since (JIRA wins when both changed), a transition Mozaik applies records the status reached,
  and known issues missing from the search are read by key (up to 100, not those Done on both
  sides). Tasks with agent work keep their column.
- Checks: Rust tests for following, holding agent work, recorded transitions and the keys to
  read; Clippy with `-D warnings`, `cargo fmt`, Rust tests (182), vitest (209), the build, the
  format check and the Tasks Playwright scenarios (12). Not run natively: an import against a
  real JIRA.

## JIRA priority on import ([036](../decisions/036-tasks-agent-board.md), 2026-11-30)

- A JIRA task's priority is now JIRA's: imports read the `priority` field and map its name
  (Highest/High/Blocker/Critical → High, Low/Lowest/Minor/Trivial → Low, others → Medium); the
  details' Priority is disabled for JIRA tasks and Rust refuses a change.
- Checks: Rust tests for the name mapping and the refused change; Clippy with `-D warnings`,
  `cargo fmt`, Rust tests (182), vitest, the build, the format check and the Tasks Playwright
  scenarios. Not run natively: an import against a real JIRA.

## Clear Done in Tasks ([005](../decisions/005-tasks.md), 2026-11-30)

- The Done header's Clear button and Tasks: Clear Done Tasks… delete the shown Done tasks after
  a confirmation (JIRA is not changed; agent work goes as for a single delete, a folder with
  changes keeps its task). Rust deletes only those still Done.
- The task details Playwright scenario now waits for the closed card to take the focus back
  before focusing another row; it deleted the wrong task when that frame came late.
- Checks: a Rust test for clearing only tasks still Done; Clippy with `-D warnings`,
  `cargo fmt`, Rust tests (183), vitest, the build, the format check and the Tasks Playwright
  scenarios (13, the details scenario ten times). Not run natively: Clear Done with agent work.

## Tasks labels instead of lists ([038](../decisions/038-tasks-labels.md), 2026-11-30)

- A task has labels (none or several) instead of one list; the panel shows All Tasks, No Label
  or one label, a task added while a label is shown gets it, and the details add (with
  suggestions) and remove labels. A JIRA task's labels are JIRA's, read-only and refreshed by
  every import. New List and Manage Lists are gone.
- `tasks.json` is schema 2: a schema 1 file is converted when read (a list becomes a label,
  the Inbox none) and copied to `tasks-v1.json` before the first save. An older Mozaik refuses
  the schema 2 file without changing it.
- Checks: Rust tests for label validation, the selection, the schema 1 conversion and its
  backup, and JIRA labels; Clippy with `-D warnings`, `cargo fmt`, Rust tests (183), vitest
  (209), the build, the format check and the full Playwright suite (157 passed; the File
  Manager's "drive without a Recycle Bin" scenario failed once and passed three times on its
  own, unrelated to Tasks). Not run natively: converting a real schema 1 `tasks.json`, the
  label suggestions in WebView2 and WebKitGTK, an import against a real JIRA.

## Tasks: a local board and a JIRA board ([039](../decisions/039-tasks-jira-board.md), 2026-11-30)

- The Tasks toolbar switches between **Local** and **JIRA**. The local board is the labels
  board; the JIRA board shows the issues assigned to the user on the configured board (open,
  or resolved in the last 14 days) in the board's own columns and order. Dragging a card to
  another column, or its Status, applies JIRA's transition; title, description (edited as
  wiki markup, previewed as Markdown), priority (JIRA's list) and labels are saved in JIRA,
  refused when JIRA's copy changed since Mozaik read it. The board is read on Refresh and when
  it is shown; nothing polls. The JIRA board filters by its issues' labels (all, no label, one
  label), with its own kept selection.
- Agent work moves no card on either board; Start's JIRA transition and Done's comment and
  worklog are gone. Done with agent work still runs the completion checks, then (JIRA) the
  transition. The import and its status and priority rules (the three sections above) are
  replaced by this board.
- Checks: Rust tests for the board refresh (order, issues dropped or kept for agent work), the
  guards that keep JIRA issues off local changes, the column and priority parsing, edit
  validation and JIRA's error reasons; vitest for the board columns; Playwright scenarios for
  the board, its edits and a drag to another column, with a fake JIRA adapter. Clippy with
  `-D warnings`, `cargo fmt`, Rust tests (185), vitest (210), the build, the format check and
  the full Playwright suite (157 passed; the File Manager's "drive without a Recycle Bin"
  scenario failed again, and once in three runs alone: intermittent, outside Tasks) passed. Not run: anything against a real JIRA (board configuration, transitions, a refused
  transition's reason, edits, the `updated` check), and the board in WebView2 or WebKitGTK.

## Tasks: JIRA time tracking and Log work ([039](../decisions/039-tasks-jira-board.md), 2026-11-30)

- A JIRA issue's details show, under the description, its logged time, remaining and original
  estimate as JIRA writes them, with a bar, read only (`timetracking`, read with the board).
  **Log work** there sends a worklog (time spent in JIRA's format, start time, now by
  default, optional comment) with `adjustEstimate=auto`, whenever the user likes; Done is unchanged. The
  user guide's stale import/Done worklog paragraph now describes the JIRA board.
- Checks: Rust tests for reading `timetracking` and for the duration, start time and body
  validation; vitest for the start time's offset and the bar's share; a Playwright scenario
  with a fake JIRA adapter (times shown, Escape cancels, a refused entry, a logged one).
  Clippy with `-D warnings`, `cargo fmt`, Rust tests (191), vitest (213), the build, the
  format check and the Tasks Playwright suite (16 passed). Not run: Log work against a real
  JIRA, and the form in WebView2 or WebKitGTK (`VALIDATION.md`, agent board item 7).

## Tasks agents without a console window (2026-11-30)

- On Windows the Tasks agents (`claude`, `codex app-server`, `opencode serve`/`models`) and
  the task folders' `git` commands opened a console window beside Mozaik; they now start with
  `CREATE_NO_WINDOW` (`background.rs`). Clippy and the Rust tests (185) passed; the hidden
  window itself is not verified on Windows (`VALIDATION.md`, agent board item 12).

## Tasks agents: Review instead of Interrupted (2026-11-30)

- A finished turn could show **Interrupted**: an old process's output, kept open on Windows by
  a program the agent started, ended after a follow-up had started and marked the new turn
  interrupted (which then could not reach Review); a turn that ended while an approval waited
  could not leave Needs Approval; a line that was not UTF-8 ended the reading. Now only the
  current process interrupts, a turn's end settles a waiting approval, lines are read as bytes,
  and an interruption notes the exit status and the end of the provider's error output.
- Checks: Rust tests for the approval at a turn's end, a line that is not UTF-8 and the kept
  error output; Clippy and the Rust tests (188) passed. Not run: real Claude, Codex or OpenCode
  turns on Windows or Linux (`VALIDATION.md`, agent board item 13).

## Tasks agents: a searchable project picker (2026-11-30)

- Start work's remote **Project** is picked in the command palette, as a local repository is,
  so a group with many projects is searched by typing instead of scrolled through.
- Checks: the Tasks E2E scenarios (13) with the project search, Vitest (210), the build and
  Prettier passed. Not run on a native WebView.

## Tasks details: Labels beside Status and Priority (2026-11-30)

- A task's **Labels** sit in the Status and Priority row, taking the rest of it and wrapping
  under them in a narrow panel; chips and Add label sit in one box as tall as the selects,
  which grows when they wrap. The name no longer overlaps the chips. A JIRA card's status,
  priority and labels stay editable there (a read-only version was tried and dropped).
- Checks: the Tasks E2E scenarios (13), Vitest (210), `tsc`, the build and Prettier passed;
  the details were looked at in Playwright's Chromium. Not run on a native WebView.

## Tasks agents: a branch name rule (2026-11-30)

- Settings → Tasks → **Branch name rule** takes a regular expression (for example the GitLab
  push rule's branch name rule). Start work refuses a new local branch or a remote source
  branch that does not match it, in the form and again in Rust (`regex`, RE2 syntax) before
  any Git command; an existing local branch is not checked.
- Checks: the Tasks E2E scenarios (14) with the refusal, the workspace E2E scenarios (32),
  Vitest (210), the build, Prettier, `cargo fmt`, Clippy and the Rust tests (189, one ignored) passed. Not
  run in the desktop app or against a GitLab push rule.

## Tasks agents: the agent writes the commit message (2026-11-30)

- Agents end their answer with the turn's commit message in a fenced `commit` block, in
  English and Conventional Commits; Mozaik commits with it (Codex's sandbox keeps `.git`
  read-only, so the agent cannot commit itself) and adds `JIRA: <key>` to a JIRA task's
  commits. Without a valid message the commit is `chore: apply agent changes` and the card
  says so. The block is left out of the merge request description.
- Checks: Rust tests for the message (agent's, footer, fallback) and the local commit,
  `cargo fmt`, Clippy and the Rust tests (190, one ignored) passed. Not run: a real Claude,
  Codex or OpenCode turn writing the block, a push to GitLab.

## Tasks settings: saved connections stay shown (2026-11-30)

- Settings → Tasks shows each connection's state; an empty token field says "Kept for this
  server" and Connect reuses that token for the same origin (GitLab and JIRA).
- Checks: Tasks e2e (15) passed, tsc, Prettier, `cargo fmt` and Clippy clean. Not run: a
  reconnect against a real GitLab or JIRA server.

## Tasks cards: priorities as colored icons (2026-11-30)

- A card shows its priority as an icon in its color instead of a text chip: JIRA's five levels
  (and its older names) and the local three, named on hover and for screen readers.
- Checks: Vitest (210), Tasks e2e (15), tsc, build and Prettier passed; a browser
  screenshot of the five icons was looked at. Not run: the desktop app (WebView2).

## Tasks cards: a new card layout (2026-11-30)

- Board cards: the title, the labels, then a footer of the JIRA key (after a square in its
  project's color), the agent's state and the priority. Local cards drop the redundant
  Local tag. The JIRA mock serves 18 issues of three projects (MOZ, WEB, OPS) with more labels.
- Checks: Vitest (211), Tasks e2e (15), tsc, build and Prettier passed; browser screenshots
  of the board and the list width were looked at. Not run: the desktop app (WebView2).

## Tasks Start work: one branch field (2026-11-30)

- A local task's Branch field lists the repository's local branches; a name among them is that
  existing branch (Base ref is disabled), any other is a new branch from the base ref. A hint
  under the field says which. The Use an existing branch checkbox is gone; Rust still gets
  the explicit choice and checks it against the repository.
- Checks: Tasks e2e (15), Vitest (211), tsc, Prettier, `cargo fmt`, the `task_agents` Rust
  tests and Clippy passed; browser
  screenshots of the open list were looked at. Not run: the desktop app (WebView2) with a
  real repository.

## Tasks agent: Cancel after Stop (2026-11-30)

- A Cancelled, Interrupted or Failed agent session (task not Done) shows **Cancel** left of
  Continue. After a confirmation it runs the delete path's discard: the clean worktree or clone
  and the session go (branch, commits and merge request stay) and the details show Start work
  again; a folder with changes is kept with its session and the error says so.
- Checks: tsc, Prettier, `cargo fmt` and Clippy passed. Not run: no browser test covers agent
  sessions (they come only from Tauri events), and the desktop app (WebView2) was not run.

## v0.21.0 release preparation

- Version 0.21.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and the README (its Tasks row and the network paragraph now describe the two boards).
  A minor release for Tasks: labels instead of lists
  ([038](../decisions/038-tasks-labels.md)), a local board and a JIRA board mirror with label
  filters, edits saved in JIRA, time tracking and Log work
  ([039](../decisions/039-tasks-jira-board.md)), Clear Done, priority icons and the new card
  layout, the GitLab project search in the palette, one branch field, agent commits with the
  agent's Conventional Commits message, cancelling a stopped session, and the agent fixes
  (no console window on Windows, Review instead of Interrupted).
- **Upgrading from v0.20.x:** `tasks.json` becomes schema 2 on the first change (lists become
  labels; the old file is kept as `tasks-v1.json`). v0.20.x refuses the new file without
  changing it; going back means restoring `tasks-v1.json`. JIRA tasks imported by v0.20.x
  move to the JIRA board on its first Refresh.
- **Security check.** `npm audit`: no vulnerability. `cargo audit`: no vulnerability, six
  allowed warnings (as in v0.20.1). No dependency added; the CSP and the capability are
  unchanged. New network requests, only on the user's action: the JIRA board's refresh,
  moves, edits and Log work (decision 039).
- **Checks run for this release (2026-11-30, Windows):** Rust tests (191 passed, 1 ignored),
  Clippy with `-D warnings`, `cargo fmt --check`; vitest (213), the production offline test,
  the format check and `npm audit`. The full Playwright suite: 160 passed, 1 failed (the
  rust-analyzer outline/inlay hints scenario of `ide-rust.spec.ts`, unchanged since
  v0.20.1), which then passed three times out of three on its own.
  - Not done: the installer was not built here, and nothing ran against a real JIRA (board,
    transitions, edits, Log work) or in WebView2/WebKitGTK for the new Tasks views.

## Tasks: one board, JIRA issues added one by one ([040](../decisions/040-tasks-one-board.md), 2026-12-03)

- **One board, four columns:** To Do, In Progress, In Review and Done. The Local/JIRA toggle
  and the mirrored JIRA board are gone.
- **Adding JIRA issues:** a column's + offers Local or JIRA when JIRA is connected; JIRA
  searches the user's open assigned issues (`task_jira_search`) and adds the one picked
  (`task_jira_add`).
- **JIRA tasks are read only:** their title, priority, labels and description are shown as text.
- **The agent's prompt** is made from the task (a JIRA task's key, summary and description),
  followed by **Additional prompt**, the last field of Start work (Markdown, Edit and Preview,
  empty at first), saved with the task (`agentPrompt`).
- **Refresh** (`task_jira_refresh`) re-reads only the issues on the board and marks missing ones.
- **Removed:** moves, edits, Log work, time tracking and the board ID.
- **Agent work moves the card:** a start or follow-up moves it to In Progress, the turn's end
  to In Review (Rust, `task_agent_processes.rs`). Done stays the user's.
- **`tasks.json` is schema 3:** a schema 2 file drops its mirrored issues, except those with
  agent work, and keeps `tasks-v2.json`.
- **Tests:** `tasks.rs` (four columns, migration, read-only JIRA fields, refresh, agent moves),
  `task_jira.rs` (search JQL, parsing), vitest (grouping, labels, agent prompt), and Playwright
  `tasks.spec.ts` (four columns; adding a JIRA issue by search; read-only details; a move sends
  nothing to JIRA; removal).
- **Not run:** a real JIRA (search, add, refresh), a v0.21.0 `tasks.json` migrated in the
  desktop app, an agent turn moving a card in WebView2/WebKitGTK.
- Since then: Refresh is an icon with the date and time of the last refresh, and it turns at
  least once while presses wait. The details show the priority's icon, and a JIRA task's
  priority sits in the middle of its row.

## v0.22.0 release preparation

- Version 0.22.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and in the README's Status. The README's Tasks row and network paragraph already
  describe the one board.
- **What it brings:** a minor release for Tasks
  ([040](../decisions/040-tasks-one-board.md)):
  - one board with To Do, In Progress, In Review and Done;
  - JIRA issues added one by one by searching the user's open assigned issues, read only,
    and nothing written to JIRA;
  - agent work moving its card to In Progress and In Review;
  - the agent's whole prompt shown and editable in Start work;
  - Refresh as an icon with the time of the last refresh.
  - Removed: the mirrored JIRA board, JIRA moves, edits, time tracking, Log work and the board
    ID.
- **Upgrading from v0.21.0:** `tasks.json` becomes schema 3 on the first change, and the old
  file is kept as `tasks-v2.json`.
  - The JIRA board's mirrored issues are dropped, except those with agent work, which become
    cards. Other issues are added again from a column's +.
  - v0.21.0 refuses the new file without changing it; going back means restoring
    `tasks-v2.json`.
  - An old `tasks-jira.json` with a board ID still reads; the ID is ignored.
- **Security check.**
  - **`npm audit`:** one new critical advisory, `cross-spawn` 7.0.6 (GHSA-ghv9-86vm-4v8m,
    command injection when spawning batch files on Windows). It is reached only through
    `cross-env`, a command-line tool that `@excalidraw/excalidraw` depends on, so nothing in
    the app bundle uses it. `npm audit fix` moved the lock file to 7.1.2; now no
    vulnerability.
  - **`cargo audit`** (1596 advisories, 521 crates): no vulnerability.
    - Its new warning, `pin-project-lite` 0.2.17 yanked (through `zbus`), is gone after
      `cargo update -p pin-project-lite` (0.2.19).
    - The six allowed warnings are those of v0.21.0.
  - No dependency added. The CSP and the capability are unchanged.
  - **The network** has fewer requests than v0.21.0: connect, the user's search, add, and the
    refresh of the issues on the board (decision 040). No JIRA write is left.
  - **Review of the diff since v0.21.0.** It was read for how typed text reaches JIRA. A
    search query reaches JQL only as one quoted `text ~` literal, with quotes, backslashes
    and JQL's special characters turned into spaces (tested). Keys reach JQL only after the
    issue key check. Nothing found.
- **Checks run for this release (2026-12-03, Windows):**
  - Rust: tests (190 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`;
  - vitest (212), the production offline test, the format check, `npm audit`;
  - the full Playwright suite: 160 passed.
  - Not done: the installer was not built here. Nothing ran against a real JIRA, nor in
    WebView2/WebKitGTK for the new board, the migration of a real v0.21.0 `tasks.json`, or an
    agent turn moving a card.

## Tasks: scheduled Start work, Base ref beside Branch, saved tokens ([041](../decisions/041-tasks-scheduled-start.md), 2026-12-05)

- **Scheduled start:** Start work's **Run at** takes a local date and time; with one, the
  button is **Schedule** and Rust (`task_schedules.rs`, `task-schedules.json`) starts the same
  request at that time through the user's start commands, while Mozaik runs (a time missed
  while it was closed runs at its next start). The card shows **Scheduled** or **Schedule
  Failed**; the detail shows the time and settings with Cancel Schedule or, after a failure,
  the error with Dismiss. Deleting a task drops its schedule.
- **Start work:** Base ref and Branch side by side, the branch hint under both. The Tasks
  module's selects (detail, Start work, Settings → Tasks) use the Branch field's ▾
  (`Select.tsx`).
- **Settings → Tasks:** each connection's name has a **✓ Connected** (or Not connected) badge;
  a saved token's field shows dots in a green border (never the token); a click empties it for a
  new token, and left empty it shows the dots again (Connect reconnects with the saved token).
- **Checks run (2026-12-05, Windows):** Rust tests for the schedule file (claim once, failed
  entries wait, damaged file untouched, round trip), Clippy with `-D warnings`, `cargo fmt`;
  `tsc`; the Tasks Playwright suite (16 passed, with a new scheduling test and the updated
  token test). Not done: a scheduled start in the Tauri app (WebView2 or WebKitGTK), the
  `datetime-local` picker there, or a start after sleep or restart (`VALIDATION.md`, agent
  board items 15–17).

## Tasks: label settings, date picker, details closed from the board ([042](../decisions/042-tasks-label-agent-settings.md), 2026-12-05)

- **Label settings:** Start or Schedule keeps a labelled task's agent, model, effort and
  repository, base ref and branch (or GitLab project, target and source branch) for each of
  its labels in `tasks.json`'s `preferences.agentDefaults` (Rust, `tasks_remember_agent`). The
  next task with such a label opens Start work with them, names the label, and gets its own
  branch in the same folder (`feature/{task}`).
- **Run at:** Mozaik's own date and time picker (`DateTimeField.tsx`) in the theme's colors
  replaces the WebView's `datetime-local` popup; Escape closes only the picker.
- **Details:** a press on the board beside the cards closes the open card's details (as
  pressing the card again does). A JIRA task's details header shows a line and its key in the
  project's color, as its card does.
- **Checks run (2026-12-05, Windows):** Rust tests (194 passed, 1 ignored, a new one for the
  label settings), Clippy with `-D warnings`, `cargo fmt --check`; `tsc`, vitest (214), the
  format check, the build; the Tasks Playwright suite (17 passed, with new tests for the label
  settings and the board press, and the scheduling test through the new picker). Not done:
  the picker and label settings in the Tauri app (WebView2 or WebKitGTK; `VALIDATION.md`,
  agent board items 15 and 18).

## Find in Markdown previews (2026-12-05)

- **Find:** Ctrl+F (the editors' Find, rebindable) in a focused Markdown preview of the Text
  or Code Editor opens the find widget over the rendered text (`PreviewFind.tsx`, pure
  matching in `previewSearch.ts`): Match Case, Whole Word and Regular Expression (Alt+C/W/R),
  a count, Enter/Shift+Enter/F3 to step, Escape to close. Matches are drawn with the CSS
  Custom Highlight API, so the preview's DOM is never changed, and are searched again when the
  preview redraws. The terminal's and the preview's widgets share `components/FindParts.tsx`.
- **Checks run (2026-12-05, Windows):** `tsc`, vitest (217, three new matching tests), the
  format check, the build, the Markdown preview and terminal find Playwright scenarios (one
  new, one extended). Not done: the highlights in the Tauri app (WebView2, WebKitGTK).

## Text encodings and File Manager columns (2026-12-05)

- **Encodings:** a text file that is not UTF-8 opens in the legacy encoding its bytes suggest
  (`chardetng`, `encoding_rs`) or UTF-16 by its BOM, and saves in it; the status bars' encoding
  reopens or saves it in another (`docs/decisions/043-text-encodings.md`).
- **Columns:** the File Manager's Details columns resize at their header's right edge, as in
  Windows Explorer (a double click restores the default); rows wider than the panel scroll
  sideways with the header. Widths stay while the panel lives.
- **Checks run (2026-12-05, Windows):** Rust tests (195 passed, 1 ignored, a new one for
  Windows-1254 and UTF-16 round trips), Clippy with `-D warnings`, `cargo fmt --check`; `tsc`,
  vitest, the File Manager Playwright suite (22 passed, the column drag added). Not done: a
  legacy file opened and saved, and the column drag, in the Tauri app (WebView2, WebKitGTK).

## Five themes with live preview in settings (2026-12-05)

- **Themes:** Mozaik Dark, Mozaik Dim, Warm Dark, Mozaik Light and Paper remain; the 21 others
  were removed (a saved one shows Mozaik Dark). Settings → General → Theme is a radio group of
  swatches: the theme under the pointer shows, the arrow keys or a click choose and show it
  without Enter, Save keeps it (`docs/decisions/021-themes-and-zoom.md`).
- **Checks run (2026-12-05, Windows):** `tsc`, vitest, the format check, the build, the new
  Playwright theme preview test and the C++ highlight theme test. Not done: the swatches in
  the Tauri app (WebView2, WebKitGTK).

## Window messages as toasts ([044](../decisions/044-window-toasts.md), 2026-12-05)

- **Toasts:** the window's notice, a file conflict and Recoverable work lie over the
  bottom-right corner instead of a card above the panels, which no longer move. A plain notice
  slides out after 5–12 seconds (held while pointed at or focused); a conflict or recovery
  waits for its choice.
- **Checks run (2026-12-05, Windows):** the build, vitest (219 passed), the format check and
  the full Playwright suite (165 passed, a new test for the toast's place and timing). Not
  done: the toasts, a file conflict and recovery in the Tauri app (WebView2, WebKitGTK).

## IDE settings by language (2026-12-05)

- **Sections:** Settings → IDE keeps Features, Font, Editor, Explorer, CMake and TODO Tree, and
  gathers each language's settings under its name: **C/C++** (clangd, the C++ highlight theme,
  clang-tidy and its checks) and **Rust** (rust-analyzer, Cargo and its checks). The Language
  server, Code Analysis and Kits sections are gone; the compilers are under CMake.
- **Checks run (2026-12-05, Windows):** the build, vitest (219 passed), the format check and
  the IDE Playwright suite (60 passed). Not done: the settings dialog in the Tauri app.

## The File Manager starts programs ([045](../decisions/045-file-manager-programs.md), 2026-12-05)

- **Programs:** a double click, Enter or a pin on an `.exe`, `.msi`, `.msix`/`.appx` or
  `.msc` (on Linux an ELF file with an execute bit) starts it in its own folder, as Explorer
  does; a `.lnk` to a program starts that program without the shortcut's arguments. Scripts
  still open as Text Editor tabs, and a shortcut to a script is refused. The IDE and other
  openers still refuse programs.
- **Checks run (2026-12-05, Windows):** Rust tests (a new one for which files start), the
  File Manager Playwright suite. Not done: starting a program, an installer with UAC and a
  downloaded program in the Tauri app on Windows, and an executable or AppImage on Linux.

## v0.23.0 release preparation

- Version 0.23.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and in the README's Status. The README's Security section now says the File Manager
  starts the programs opened there (decision 045) and that an agent may start at a scheduled
  time.
- **What it brings:** a minor release.
  - Tasks: Start work at a scheduled time ([041](../decisions/041-tasks-scheduled-start.md)),
    Start work settings kept per label and Mozaik's own date and time picker
    ([042](../decisions/042-tasks-label-agent-settings.md)), Base ref beside Branch, saved
    tokens and a Connected badge in Settings → Tasks, details closed by a press on the board.
  - Text files in UTF-16 and legacy encodings, opened and saved in their own encoding, and
    reopened or saved in another from the status bar
    ([043](../decisions/043-text-encodings.md)).
  - The File Manager starts programs as Explorer does
    ([045](../decisions/045-file-manager-programs.md)), and its Details columns resize at their
    header edges.
  - Find (Ctrl+F) in a Markdown preview.
  - Window notices, conflicts and recovery as toasts over the bottom-right corner
    ([044](../decisions/044-window-toasts.md)).
  - Five themes with a live preview in Settings → General; the window's mark opens About
    Mozaik; a panel moves by its header with Ctrl+Shift instead of a grip; Settings → IDE
    groups the language settings by language.
- **Upgrading from v0.22.0:**
  - A saved theme that is no longer offered shows Mozaik Dark; choosing one of the five and
    Save replaces it.
  - `tasks.json` keeps schema 3: the label settings are an additive
    `preferences.agentDefaults`. v0.22.0 reads the file and ignores them, and drops them on
    its next change.
  - Schedules are a new file, `task-schedules.json`, that v0.22.0 ignores: a schedule does not
    start under v0.22.0 and starts at the next start of v0.23.0 if it is still there.
- **Security check.**
  - **`npm audit`:** one new high advisory, `dompurify` 3.4.17 (GHSA-qm7q-q8h9-jg8q,
    GHSA-hrxw-jjj6-2g2j: a `SAFE_FOR_TEMPLATES` bypass when sanitized output is parsed again).
    It is in the app bundle through Mermaid, whose `mermaid.core.mjs` imports the `dompurify`
    package and does not set `SAFE_FOR_TEMPLATES`, so Mozaik's diagrams did not reach the
    flaw. `npm audit fix` moved the lock file to 3.5.1; now no vulnerability.
  - **`cargo audit`** (1617 advisories, 526 crates): no vulnerability; the six allowed
    warnings are those of v0.21.0.
  - **Dependencies added:** `chardetng` 1.0 and `encoding_rs` 0.8 (Apache-2.0 OR MIT;
    `encoding_rs` also BSD-3-Clause for its data), pure Rust, for the encodings; the
    `windows-sys` feature `Win32_System_Registry`, which `SHELLEXECUTEINFOW`'s class key
    field needs. The CSP and the capability are unchanged.
  - **The network:** no new request. A scheduled start makes the requests of the Start work
    the user asked for, at the chosen time.
  - **Review of the diff since v0.22.0.** It was read for the two new ways a process starts.
    The File Manager's `launch_entry` resolves the path in Rust, starts only a regular file
    of the listed program types (never a name with a `:` stream, trailing dots or spaces
    trimmed as Windows does) or, on Linux, an ELF file with an execute bit, through
    `ShellExecuteExW`'s `open` verb or an argument-free `Command`; scripts are not started (they
    open as text), and
    a `.lnk`'s arguments are never passed. A scheduled start calls the same
    `task_agent_start_local`/`task_agent_start_remote` commands, with their checks, as Start
    work does. Nothing found.
- **Checks run for this release (2026-12-05, Windows):**
  - Rust: tests (196 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`,
    `cargo audit`;
  - vitest (219), the format check, `npm audit`, the build and the production offline test
    (after the `dompurify` update);
  - the full Playwright suite: 163 passed, 2 failed. The rust-analyzer outline/inlay hints
    scenario of `ide-rust.spec.ts` (flaky since v0.20.1) then passed three times out of three
    on its own. The workspace key test still expected one button in the window's strip,
    though the mark has been a button since About Mozaik moved to it; the test now names both
    buttons, and `workspace.spec.ts` passed (34).
  - Not done: the installer was not built here. Nothing in this release ran in
    WebView2/WebKitGTK: a scheduled start, the date picker, a legacy-encoded file opened and
    saved, a program or installer started from the File Manager, the toasts, the themes'
    swatches, or the Markdown preview's find highlights.

## Tasks workflow, scheduling fixes and MCP (2026-12-07)

- Cancelling a scheduled start restores its exact form request; the card badge includes the
  scheduled local date/time. JIRA branches default to `mozaik/<key>-<title>` and Turkish letters
  are transliterated before Git-safe slugging.
- Description and Prompt textareas resize vertically; folding either details section no longer
  stretches the other. Done preserves an unverifiable worktree and warns instead of failing on
  a missing `.git` link.
- Settings → Tasks can optionally transition JIRA when agent work starts and add the same
  session's final summary as a comment or fixed-duration worklog on Done ([046](../decisions/046-tasks-workflow-and-mcp.md)).
- `mozaik --mcp` exposes four narrow Tasks tools to list tasks, add a JIRA issue and start local
  or remote agent work through a running Mozaik process. Settings → General → MCP adds, repairs
  or removes that server in Codex, Claude and OpenCode's user configuration on the user's press.
  Rust tests, Clippy, `npm test` and the build passed on Windows; the buttons themselves have
  not been run against the real clients yet.
- Upgrades keep `tasks.json` under the unchanged `dev.mozaik.desktop` app-data identifier; the
  installer/native upgrade scenario remains to be run.
- Checks so far: `npx tsc --noEmit` and `cargo check --all-targets` passed. Vite/Vitest could not
  start their helper process inside the sandbox (`spawn EPERM`). Real JIRA, MCP client,
  WebView2/WebKitGTK and installer checks have not run.
- Follow-ups the same day: the MCP setting moved to Settings → General (the server belongs to
  the application, and later modules' tools extend it); Add, Repair, Remove and Add to Available
  Agents show their progress; **When agent work starts** is picked from JIRA's status list
  (`/rest/api/2/status`, read while Settings shows the connected JIRA) as "Move to <status>",
  in JIRA's order. `scripts/jira-mock.mjs` accepts the comment and worklog POSTs.

## v0.24.0 release preparation

- Version 0.24.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and in the README's Status. The README's Security section now says Settings →
  General → MCP registers the server only on the user's press.
- **What it brings:** a minor release.
  - Tasks: optional JIRA workflow writes, a transition when agent work starts and a comment
    or worklog with the agent's final summary on Done
    ([046](../decisions/046-tasks-workflow-and-mcp.md)); JIRA branches default to
    `mozaik/<key>-<title>` with Turkish letters transliterated; a cancelled schedule gives its
    form back unchanged and the Scheduled badge shows its time; resizable Description and
    Prompt; Done keeps an unverifiable worktree and warns.
  - `mozaik --mcp`, a stdio MCP server with four Tasks tools, and Settings → General → MCP,
    which adds, repairs or removes it in Codex, Claude Code and OpenCode.
- **Upgrading from v0.23.0:**
  - The workflow choices are new, optional fields in `tasks-jira.json`, empty by default:
    nothing is written to JIRA until the user chooses. v0.23.0 reads the file and ignores them,
    and drops them when it saves a JIRA connection.
  - `tasks.json` and `task-schedules.json` are unchanged.
  - A `mozaik` MCP entry added to an agent points at this executable's path; after the
    installer moves Mozaik, Settings → General → MCP offers Repair.
- **Security check.**
  - **`cargo audit`** (1627 advisories, 526 crates): two new advisories of 2026-12-06 in
    `serde_json` 1.0.154 (RUSTSEC-2026-0649, `RawValue` from a map skips validation;
    RUSTSEC-2026-0650, stack overflow when parsing a `Value` from untrusted input). Mozaik
    parses JIRA, GitLab, SonarQube and MCP stdio JSON into `Value`, so the second one was
    reachable from a server's or a client's response. `cargo update -p serde_json` moved the
    lock file to 1.0.157; now no vulnerability. The six allowed warnings are those of v0.21.0.
  - **`npm audit`:** no vulnerability.
  - **Dependencies added:** none. The CSP and the capability are unchanged.
  - **The network:** the JIRA status list (one GET while Settings shows the connected JIRA),
    and, only when the user enabled them, a transition POST at an agent's start and a comment
    or worklog POST on Done, all to the configured origin with its token and same-origin
    redirects. MCP opens no socket.
  - **Review of the diff since v0.23.0.** It was read for the new process starts and inputs.
    `mcp_clients.rs` runs only `codex`/`claude` `--version` and the fixed
    `mcp get/add/remove mozaik` argument vectors on the user's press, the renderer naming
    only a known client and action, and edits OpenCode's `opencode.json` only when it is
    plain JSON, atomically, never a `mozaik` entry that is not Mozaik's. `mcp.rs` forwards a
    tool call with a short-lived token through an app-local folder to the running process,
    where the normal Tasks and agent commands validate it; the MCP process never receives a
    JIRA or GitLab token and never edits `tasks.json`. Nothing found.
- **Checks run for this release (2026-12-07, Windows):**
  - Rust: tests (200 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`,
    `cargo audit` (after the `serde_json` update);
  - vitest (220), the format check, `npm audit`, the build and the production offline test;
  - the full Playwright suite: 164 passed, 1 failed, the rust-analyzer outline/inlay hints
    scenario of `ide-rust.spec.ts` (flaky since v0.20.1; this time `cargo metadata` exited
    with 101); it then passed three times out of three on its own.
  - Not done: the installer was not built here. Nothing in this release ran in
    WebView2/WebKitGTK against a real JIRA or real agents: the workflow writes, the status
    list, the MCP tools from a client, and the MCP buttons with installed Codex, Claude Code
    and OpenCode. The mock JIRA server was started for a hand check of the settings.

## After v0.24.0

- Start work refuses a task branch that is checked out in a worktree (the repository's own
  folder included; `git worktree add` failed there), one named as its base ref, and a GitLab
  source branch equal to its target: the form says so and disables Start, and Rust refuses
  them again on start and schedule, MCP calls included
  ([036](../decisions/036-tasks-agent-board.md)).
- `mozaik --mcp` has five tools: `tasks_list` (with schedules and agent sessions),
  `tasks_add` (local or a JIRA key), `tasks_update` (fields and columns, not Done),
  `tasks_start` (local or GitLab, now or at an RFC 3339 time with an offset) and
  `tasks_cancel_schedule`, each on the existing commands and their checks
  ([046](../decisions/046-tasks-workflow-and-mcp.md)), and three Notes tools: `notes_list`,
  `notes_read` and `notes_write` (create with groups, append, or replace at a read revision;
  [009](../decisions/009-notes.md)). A v0.23.0 app does not answer
  `mozaik --mcp` at all ("Mozaik is not running"): its bridge came with v0.24.0.
- Checks (2026-12-09, Windows): Rust tests (206 passed, 1 ignored), Clippy, the Rust
  format check, vitest, the build and the Tasks Playwright file (17 passed). The installed
  v0.24.0 answered `tasks_list` from Claude Code. The new tools have not been called from a client
  against a running app of this build.

## v0.25.0 release preparation

- Version 0.25.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and in the README's Status.
- **What it brings:** a minor release.
  - Tasks: Start work refuses a branch that is checked out or equals its base, and a GitLab
    source equal to its target.
  - `mozaik --mcp` grows from four tools to eight: five Tasks tools that mirror the panel
    (list, add local or by JIRA key, edit and move except to Done, start or schedule, cancel a
    schedule) and three Notes tools (list, read, write).
- **Upgrading from v0.24.0:** `tasks.json`, `task-schedules.json` and the notes folder are
  unchanged. Of v0.24.0's tools only `tasks_list` keeps its name; `tasks_add_jira`,
  `tasks_start_local` and `tasks_start_remote` became `tasks_add` and `tasks_start`. An MCP
  client sees the new list after it restarts its `mozaik --mcp`. Both the app and `mozaik --mcp` must be this version.
- **Security check.**
  - **`cargo audit`** (1630 advisories, 526 crates): no vulnerability. `serde`, `serde_core`
    and `serde_derive` 1.0.229 had been yanked; `cargo update` moved them to 1.0.230. The six
    allowed warnings are those of v0.21.0.
  - **`npm audit`:** no vulnerability.
  - **Dependencies added:** none. The CSP and the capability are unchanged.
  - **The network:** nothing new. `tasks_add` with a JIRA key and `tasks_start` with GitLab
    make the requests the panel's same actions make.
  - **Review of the diff since v0.24.0.** One new process start: the fixed, read-only
    `git worktree list --porcelain` in the repository the user chose for a local task. The new
    MCP tools reach only the existing Tasks, agent, schedule and Notes commands, which validate
    them: a note path is resolved inside the notes folder and checked as the panel's names
    are, a new note never replaces an existing name, a replace needs the revision just read,
    and nothing deletes, renames or moves. Done stays with the user. Nothing found.
- **Checks run for this release (2026-12-09, Windows):**
  - Rust: tests (206 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`,
    `cargo audit` (after the `serde` update);
  - vitest (220), the format check, `npm audit`, the build and the production offline test;
  - the full Playwright suite: 164 passed, 1 failed, the rust-analyzer outline/inlay hints
    scenario of `ide-rust.spec.ts` (flaky since v0.20.1); it then passed three times out of
    three on its own.
  - Not done: the installer was not built here. The new MCP tools were not called from a
    client against a running app of this build.

## Tasks: one merge request, Finish and the agent's JIRA report ([047](../decisions/047-tasks-one-merge-request-and-finish.md), 2026-12-13)

- A task keeps its one merge request: later publishes only push to it (a merged one takes no
  more pushes), and nothing opens a second one. Its state (Open, Merged, Closed) shows on the
  card and in the details with a Refresh, read when the board or the details open, before an
  instruction, at a publish and on Finish; nothing polls. A merged one ends instructions.
- The task branch is pulled with `--ff-only` (fetch, then `merge --ff-only FETCH_HEAD`) before
  an instruction and on Finish; the agent is told which commits came from outside. A local
  worktree pulls only from an upstream the user set.
- A task with an agent session moves by hand only from In Review to Done, or with the new
  **Finish**; Done never asks about the merge request. A task without one moves freely, and To
  Do → In Progress starts its agent with the Start work choices now kept per task
  (`agentStart`) or its label's. A Done task's session is **Closed**.
- Settings → Tasks → _When the task is marked Done_ is two choices, Add a comment and Log
  work; on Done the session's agent writes the report (reviewing the branch since its start
  commit and the merge request) and Mozaik adds it, then the session closes. The old single
  setting is read into the new ones.
- Tasks errors, Done warnings and refused moves are the workspace's bottom-right notice
  instead of a banner or the WebView's `alert`.
- Checks: `cargo test` (new: move rule and kept choices, `Closed` transitions, `--ff-only`
  pull against real local Git repositories, JIRA setting migration), `npm test`, the Tasks
  Playwright suite (new: kept choices start the agent from a drag) passed on Windows. Not run:
  a real GitLab merge request across these steps, a real JIRA report, and the native
  WebView2/WebKitGTK panel ([VALIDATION](../VALIDATION.md) Tasks items 6 and 22).

## The top bar can be hidden (2026-12-13)

- Settings → General → Window → **Show the top bar** (on by default) and the palette command
  **View: Toggle Top Bar** hide the strip above the panels (the Mozaik mark, the command control,
  the clock and the window's drag strip) in every window, for tiling window managers. The panels
  then start 8 px from the top like the other edges; the palette's shortcuts and Help: About
  Mozaik still work. Kept as `topBar` in `preferences.json` (older files show the bar).
- Checks: `cargo test` (preference default), Clippy, `npm test`, the workspace Playwright suite
  (new: hide in settings, bring back from the palette) passed on Windows. Not run natively:
  WebView2 without the strip, Hyprland/GNOME Wayland tiling ([VALIDATION](../VALIDATION.md) 67).

## v0.26.0 release preparation

- Version 0.26.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and in the README's Status.
- **What it brings:** a minor release.
  - Tasks ([047](../decisions/047-tasks-one-merge-request-and-finish.md)): one merge request per
    task, its state on the card, the task branch pulled `--ff-only` before an instruction and
    on Finish, Finish (= a move to Done) from In Review never held back by the merge request,
    Start work choices kept per task and used by To Do → In Progress, and the session's agent
    writing the JIRA report (a comment, a worklog or both) on Done. Tasks errors are the
    workspace's notice.
  - The top bar can be hidden (Settings → General → Window, or View: Toggle Top Bar).
  - Found in the review before this release: `task_agent_complete` now refuses, in Rust too, a
    task that is not In Review, as the board and decision 047 already did.
- **Upgrading from v0.25.0:** `tasks.json` gains the additive `agentStart`; agent sessions gain
  the `closed` state, `closing` and `baseSha` (a session started before has no start commit, so
  its report reviews the branch since its base ref or target branch). The old single JIRA
  Done setting is read into Add a comment and Log work. `preferences.json` gains `topBar`
  (absent shows the bar). The MCP tools keep their names; `tasks_update` now refuses column
  moves of a task with agent work.
- **Security check.**
  - **`cargo audit`** (1641 advisories, 526 crates): no vulnerability, nothing yanked. The six
    allowed warnings are those of v0.21.0.
  - **`npm audit`:** no vulnerability.
  - **Dependencies added:** none. The CSP and the capability are unchanged.
  - **The network:** GitLab's merge request GET, on the user's actions and when the board or a
    task's details open (no timer); the task branch's fetch from GitLab, or from the upstream
    the user set for a local task branch, before an instruction and on Finish; the JIRA
    comment or worklog on Done when the user enabled it. All are in decision 047 and AGENTS.md.
  - **Review of the diff since v0.25.0.** New process starts are fixed Git argument vectors in
    the task's own folder: `config --get branch.<name>.remote/.merge`, `fetch --no-tags`,
    `rev-parse`, `merge-base --is-ancestor`, `merge --ff-only FETCH_HEAD`, `log --oneline` and
    `diff --stat`; remote and branch names pass `check_ref` (no leading `-`), and GitLab
    clones keep `GIT_ALLOW_PROTOCOL`. A branch that cannot be fast-forwarded is refused with
    nothing changed. The report turn's prompt tells the agent to change no files; a folder it
    left dirty is kept (Cleanup Required), never removed. Nothing else found.
- **Checks run for this release (2026-12-13, Windows):**
  - Rust: tests (209 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`,
    `cargo audit`;
  - vitest (220), the format check, `npm audit`, the build and the production offline test;
  - the full Playwright suite: 167 passed.
  - Not done: the installer was not built here. A real GitLab merge request and a real JIRA
    report across the new steps, and the native WebView2/WebKitGTK panel, were not run
    ([VALIDATION](../VALIDATION.md) Tasks items 6 and 22, and item 67).

## Tasks: JIRA Done comment, Done status and scrolling descriptions ([047](../decisions/047-tasks-one-merge-request-and-finish.md), 2026-12-15)

- Log work is removed from _When the task is marked Done_; an older work log choice reads as
  a comment. The report prompt asks for a short summary (no heading) and an `h3. Changes`
  list only. New **Then move the issue to** setting: after the comment (or without it) the
  JIRA issue is moved through the workflow's transition. The card shows **Writing JIRA
  Comment** in the running color and goes to the top of Done.
- A task's description (JIRA's and the Preview) and Markdown code blocks and tables scroll
  inside their own boxes, both ways.
- Checks: Rust tests for tasks and JIRA (64 passed), Clippy `-D warnings`, `tsc`, Prettier.
  Not run: a real JIRA transition after a comment, and the WebView2 layout of long blocks.

## v0.27.0 release preparation

- Version 0.27.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and in the README's Status.
- **What it brings:** a minor release.
  - Tasks ([047](../decisions/047-tasks-one-merge-request-and-finish.md)): Log work is removed
    from the JIRA Done settings; the Done comment is a short summary and a Changes list; the
    new **Then move the issue to** setting moves the JIRA issue to a chosen status after the
    comment; the card shows Writing JIRA Comment and lands on top of Done.
  - Long task descriptions and Markdown code blocks and tables scroll inside their own boxes.
  - The diff's Find widget stays in view and the sides scroll sideways smoothly.
  - `CODE_SIGNING_POLICY.md` (SignPath Foundation application) and the contributors as the
    package author.
- **Upgrading from v0.26.0:** an older JIRA work log choice is read as a comment. No file
  format changes.
- **Security check.**
  - **`cargo audit`** (1650 advisories, 526 crates): no vulnerability. The six allowed
    warnings are those of v0.21.0.
  - **`npm audit`:** no vulnerability.
  - **Dependencies added:** none. The CSP and the capability are unchanged.
  - **The network:** one more JIRA request, the transition of the issue on Done, only when the
    user enabled it (decision 047, AGENTS.md).
- **Checks run for this release (2026-12-15, Windows):**
  - Rust: tests (209 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`,
    `cargo audit`;
  - vitest (220), the format check, `npm audit`, the build and the production offline test;
  - the full Playwright suite: 166 passed and 1 failed at first (`file-manager.spec.ts` "items on
    a drive without a Recycle Bin go permanently" pressed Delete before the dialog had given
    the focus back to the list: a race in the test, which now waits for it); that test and the
    File Manager spec passed after the fix.
  - Not done: the installer was not built here. A real JIRA transition after a comment and
    the WebView2 layout of long blocks were not run ([VALIDATION](../VALIDATION.md) item 67).

## Tasks details: Agent, Session and width (2026-12-17)

- **Implemented**: the details have Task, Agent and Session tabs. Start work's prompt field
  holds only the user's additional text; the form no longer says where its kept choices come
  from. Once started, Agent shows the same form locked and Session the agent's work. The details are resized at their left edge.
- **Tested**: Playwright `tasks.spec.ts` (browser, faked backend) and vitest. Not run in the
  native app: a real agent start and its saved choices, and resizing in WebView2.

## Task agents in a terminal (2026-12-17)

- **Implemented** ([048](../decisions/048-task-agents-in-a-terminal.md)): Start work runs the agent's
  own interface in an application-owned terminal shown in the Session tab; its turns move the
  card.
- **Tested**: Rust unit tests of the command lines, the conversation files' lines and the paste;
  Playwright with a faked backend (attach, keys, tab switches, Expand). The options were
  accepted by the installed CLIs' argument parsers (`--help`), and the kinds of lines were taken
  from existing Claude and Codex conversation files, except Codex's `turn_aborted`.
- **Not run**: any real agent in this terminal. No Claude, Codex or OpenCode turn was started, so
  starting, following turns, resuming and OpenCode's attach are unverified.

## Stopped agents, card dots and commit messages (2026-12-17)

- **Implemented** ([049](../decisions/049-tasks-stopped-agents-and-session-view.md)): a stopped
  agent's card is moved by hand, failed publishes are kept, sessions left by a crash are
  Interrupted, the card's dot, the request for a missing commit message, the
  JIRA comment's language and `npm run tasks:sandbox`.
- **Tested in the native Windows app** with the sandbox's fake `claude` and JIRA mock, on a local
  repository: start, commit with the agent's message, the request for a missing one, interrupt and
  To Review, Stop, a failed turn, Continue, Done with the JIRA comment, a move back to To Do, and
  a killed app's session after a restart.
- **Not run**: a real Claude, Codex or OpenCode turn, GitLab (a failed publish is covered only by
  a unit test of the transition), and the comment's language with a real agent.

## Platform checks still required

- Windows 10/11 WebView2: input/IME, clipboard, native picker/drop, Right Ctrl/AltGr reporting,
  crash recovery, independent windows and installer smoke.
- Hyprland and GNOME Wayland: the same checks, compositor modifier conflicts,
  GTK file dialogs and WebKitGTK rendering. No Linux session is available in this workspace.
- Measure startup, idle memory/CPU, resizing and large files on each target; no arbitrary
  performance acceptance threshold.

## Tasks: Cancel, Clear Done and corner notices (2026-12-17)

- **Implemented** ([050](../decisions/050-tasks-cancel-clear-and-notices.md)): Cancel stops a working
  agent and takes its task to To Do, keeping unfinished changes; Clear and Delete always remove a
  Done task; questions and failures are toasts; even fields, a full-height description, icon
  actions, the local header's color and Base branch.
- **Verified**: Rust tests (the release of a dirty and of a broken worktree with real Git), Clippy,
  unit tests, the production build and the Playwright suite with a fake backend.
- **Not verified**: the native app with a real agent, and cancelling a GitLab clone.

## Claude profiles, editor history and comparison scrolling (2026-12-17)

- **Implemented** ([051](../decisions/051-tasks-claude-profiles.md)): Start work picks a Claude
  profile; Alt+Left/Right follow VS Code's rules; a comparison's sides scroll sideways in the same
  frame. `scripts/jira-mock.mjs` starts without issues; `--sample` (the tasks sandbox) adds one.
- **Verified**: the Rust task tests, Clippy, the history's unit tests and the related Playwright
  scenarios with a fake backend.
- **Not verified**: the native app, a real Claude started with a second profile, and a real
  touchpad or mouse wheel in a comparison.

## v0.28.0 release preparation

- Version 0.28.0 in `package.json`, `src-tauri/Cargo.toml` and `tauri.conf.json` (and the lock
  files), and in the README's Status.
- **What it brings:** a minor release.
  - Tasks ([048](../decisions/048-task-agents-in-a-terminal.md) to
    [051](../decisions/051-tasks-claude-profiles.md)): the agent runs in a terminal the user can
    write to; Task, Agent and Session tabs; a stopped agent's card is moved by hand; Cancel keeps
    unfinished work; Clear always removes Done tasks; a Claude profile can be picked.
  - Ctrl+Shift+Enter adds a module in a new window instead of a floating panel
    ([052](../decisions/052-add-in-a-new-window.md)).
  - The Text Editor's Open File and Open Folder list its own recent files and folders
    ([016](../decisions/016-tabs-and-editors.md)).
  - Go back and Go forward follow VS Code's rules; a comparison's sides scroll sideways together.
- **Upgrading from v0.27.0:** tasks and sessions are read as they are. A saved agent prompt that
  starts with the task's text keeps only what the user added. The Text Editor's recent lists start
  empty (`text-recent.json`); Open Folder no longer lists the IDE's folders.
- **Security check.**
  - **`cargo audit`** (1659 advisories, 526 crates): no vulnerability; six allowed warnings.
  - **`npm audit`:** vite 8.3.0 to 8.3.6 had a critical advisory for its development server
    (GHSA-p4f5-76q4-ffq7); it is now 8.4.4 and no vulnerability is left.
  - **Dependencies added:** none. The CSP and the capability are unchanged.
- **Checks run for this release (2026-12-17, Windows):**
  - Rust: tests (221 passed, 1 ignored), Clippy with `-D warnings`, `cargo fmt --check`,
    `cargo audit`;
  - `npm ci`, vitest (222), the format check, `npm audit`, the build and the production offline
    test;
  - the full Playwright suite: 175 passed.
  - Not done: the installer was not built here. Opening a module in a new window and the recent
    lists were not run in the native app ([VALIDATION](../VALIDATION.md)), nor was a real Claude, Codex
    or OpenCode turn in the new terminal.
