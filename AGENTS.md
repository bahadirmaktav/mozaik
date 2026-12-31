# AGENTS.md

This file is the working agreement for coding agents contributing to Mozaik. It applies to
the whole repository. Keep it tool-agnostic so it works with Codex, Claude, and other agents.

## Read before changing code

1. Read this file and inspect `git status` before editing. Preserve unrelated user changes.
2. Treat `.plans/TESSERA_V0.1_PLAN.md` as the V0.1 product specification,
   `.plans/Tessera_V0.2_Plan.md` as the V0.2 terminal module specification,
   `.plans/Tessera_v0.3_File_Manager_Plan.md` as the V0.3 File Manager specification,
   `.plans/Tessera_v0.4_Tasks_Plan.md` as the V0.4 Tasks specification,
   `.plans/Tessera_v0.5_Excalidraw_Plan.md` as the V0.5 Excalidraw specification,
   `.plans/Tessera_v0.6_Plan.md` as the V0.6 Mermaid, Notes and workspace key specification,
   `.plans/tessera-v0.7-plan.md` as the V0.7 IDE specification,
   `.plans/tessera-v0.8-plan.md` as the V0.8 debugging specification,
   `.plans/tessera-v0.9-remote-plan.md` as the V0.9 remote development (Dev Containers,
   Remote - SSH) specification and
   `.plans/Mozaik_Code_Quality_Integration_Plan.md` as the code analysis (clang-tidy,
   SonarLint) specification. V0.1
   `[KESİN]` decisions are requirements; `[ÖNERİ]` items may change with a documented reason;
   resolve `[TBD]` items with the smallest testable decision that protects user data and scope.
3. Before changing architecture, interaction, editor, persistence, or recovery behavior, find
   the records of that topic in `docs/decisions/README.md` and read only those.
4. Use `docs/STATUS.md` (short, current) and the area's file in `docs/validation/` to distinguish
   implemented behavior from behavior that has actually been verified on a native platform. Do not
   read `docs/history/` unless you need what an old release did.

The plan predates the implementation. It remains the specification, while the code and
decision records describe the current implementation. If they conflict, preserve explicit
product requirements and either fix the implementation or document a deliberate product
decision. Do not silently reinterpret the plan.

## Detailed rules: read the part you change

This file holds what every change needs. The complete rules are in `docs/agents/` and, for one
module, in its folder's `AGENTS.md` (with a `CLAUDE.md` that includes it), as
binding as this file. Before you edit, read the sections that match the change, not the whole files:

| Before changing                                                                              | Read                             |
| -------------------------------------------------------------------------------------------- | -------------------------------- |
| Tasks, File Manager, Excalidraw, Mermaid, Notes, the IDE or the Agent, with their Rust files | `src/plugins/<module>/AGENTS.md` |
| Windows, network requests, started processes                                                 | `docs/agents/boundaries.md`      |
| The workspace, shared layers and the other modules, or where new code belongs                | `docs/agents/architecture.md`    |
| Layout, tabs, shortcuts, the top strip, the palette, styling                                 | `docs/agents/interaction.md`     |

`grep -n '^## ' docs/agents/*.md` lists their sections. Put new module detail in the
module's file, and keep only rules that apply to every change here.

## Product boundaries

Mozaik V0.8 is an offline, minimalist desktop workspace built with Tauri 2, Rust, React,
TypeScript, Vite, CodeMirror 6, xterm.js, portable-pty, Excalidraw, Mermaid, an LSP client,
CMake and a DAP client. It targets Windows and Linux Wayland.

These invariants must remain true; their exact terms and exceptions are in
`docs/agents/boundaries.md` and the modules' `AGENTS.md`:

- One OS window is one independent workspace and starts empty. Never restore a previous panel
  layout at startup; crash recovery restores document content only.
- The plugins are trusted built-in modules compiled into the application and listed in
  `src/plugins/registry.ts`: today Text Editor, Terminal, File Manager, Tasks, Excalidraw,
  Diagrams (Mermaid and PlantUML), Notes, Calculator, the IDE and the Agent. A new module is added
  the same way, specified by a plan in `.plans/` or its decision record, with its own `AGENTS.md`, and keeps every
  other invariant here. No runtime plugin loader or speculative SDK.
- The application is offline: no accounts, sync, telemetry, updater, remote assets or implicit
  requests. Only Rust makes requests (the coding agents Tasks and the Agent start make their own),
  only for the IDE's SonarQube view and the Tasks agent
  board (GitLab, JIRA, Git remotes) and the IDE's SSH remote target (decision 058), and only on the user's action. Nothing polls.
- Only the processes listed under "Processes" may run, started as described there. Rust builds
  every command line from validated choices; the renderer never supplies a program. Add no
  background command runner, tool download or shell integration beyond the folder report that
  names a terminal's tab (`054`).
- Git writes are only staging, unstaging and discarding in Source Control, and the fixed
  commands in Mozaik-owned task folders. Never remove a dirty or unpushed task folder.
- The File Manager never deletes permanently without an explicit confirmed action and never
  overwrites without a Replace decision. Tasks and Notes delete only after confirmation; notes
  go to the Trash.
- Project settings and tokens stay in Mozaik's app folders, never in the user's repository,
  except the optional `.mozaik/debug.json`.
- Do not expose broad filesystem, process, shell, or navigation permissions to the renderer.
  Native capabilities belong behind narrow, validated Rust commands and minimal Tauri
  permissions.
- Never describe configuration, a successful build, browser tests, or CI YAML as proof that a
  native platform works. Record only tests that were actually run in that environment.

## Architecture

- `src/workspace/`: the pure split-tree model, its views, shortcuts, palette commands, Settings.
- `src/plugins/<module>/`: one module each, defined in its `definition.ts` and listed in
  `src/plugins/registry.ts`. Modules import the core (`src/workspace`, `src/services`,
  `src/components`), the shared layers and `contract`/`shared`, never another module's files
  (`src/plugins/boundaries.test.ts`).
- Shared layers: `src/lib/` (pure helpers), `src/documents/` (text documents),
  `src/editor-core/` (CodeMirror parts), `src/terminal-core/` (terminal sessions), `src/files/`
  (file undo and clipboard).
- `src/services/`: typed adapters for the Rust commands. `src-tauri/src/`: the commands,
  with those of Tasks and the IDE in `tasks/` and `ide/`.
- `tests/e2e/`: browser interaction coverage, not a replacement for native testing.

Keep state ownership clear: transient workspace interaction lives in React, editor documents
live in the plugin runtime, and filesystem/recovery/PTY operations live in Rust. Keep layout math
independent from React, DOM and Rust IPC. Do not introduce Rust IPC into pointer-move, drag,
split-resize, or other hot UI paths.

## Interaction and visual rules

- Every shortcut Mozaik defines lives in `src/workspace/keybindings.ts` and is rebindable;
  handlers call `matches(event, id)` instead of testing keys. Check OS, WebView, shell and AltGr
  conflicts before adding one.
- There is no title bar. Add no window or toolbar buttons; workspace actions are commands of the
  command palette.
- Only an explicit tab close may end a terminal session. Document text, selection and undo state
  survive tab switches.
- Keep the dark UI compact and use the tokens of `src/styles/tokens.css` instead of literals.
  Respect reduced motion, keyboard focus visibility, dialog focus, and accessible names.

## Document and file safety

User data correctness has priority over convenience.

- Text documents are saved only by an explicit save action. Recovery checkpoints are not
  autosave. Excalidraw drawings and Mermaid diagrams bound to a file autosave (V0.5, V0.6); a new
  drawing or diagram is written only through Save As. Tasks saves automatically to its app data
  file; a Notes note saves automatically to its own Markdown file in the notes folder.
- Keep the exact text that completed a save so typing during a native dialog/save remains dirty.
- Never silently overwrite a stale, externally changed, deleted, or already-open destination.
- Preserve UTF-8 with or without BOM, UTF-16 and legacy encodings (read and saved in the
  file's own encoding, `docs/decisions/043-text-encodings.md`) and LF, CRLF or CR-only endings. A file that mixes line
  endings opens with the one most of its lines use (as VS Code does), its status bar says
  `Mixed → <ending>`, and only the user's save writes that ending on every line; search
  replace and multi-file edits never rewrite a closed file that mixes them. Reject binary data,
  and text an encoding cannot give back byte for byte, with a clear error instead of rewriting
  them.
- Save through a same-directory temporary file, sync it, preserve supported permission bits,
  and atomically replace the destination. Keep revision checks and cooperating-writer locks.
- Clean documents may reload after an external change. Dirty documents retain local edits and
  require an explicit conflict decision.
- Keep recovery snapshots local, validate recovery identifiers, exclude live sessions, wait for
  pending writes during clean close, and never delete corrupt snapshots silently.
- Large-document thresholds must be based on measurements. Do not claim native performance from
  a Node parser benchmark or browser run.

## Development workflow

Use the repository's existing libraries and patterns before adding dependencies. Avoid broad
refactors unless the requested behavior needs them. When a product or architectural choice is
not obvious, record the reason briefly in `docs/decisions/` (and its `README.md`). When
verification status changes, edit the module's line in `docs/STATUS.md` or its checks in
`docs/validation/`; do not append a section per change.

On Windows PowerShell, use `npm.cmd`/`npx.cmd` if script execution policy blocks the `.ps1`
wrappers. Useful commands:

```text
npm.cmd run check
npm.cmd run check -- --rust
npm.cmd test
npm.cmd run build
npm.cmd run test:e2e
npm.cmd run test:production
npm.cmd run format:check
npm.cmd run benchmark:editor
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm.cmd run tauri dev
npm.cmd run package:windows
node scripts/remote-agent.mjs x86_64   (and aarch64; Docker; before packaging)
```

`npm run check` runs the format, lint, file size, type and unit test checks (`--rust` adds cargo
fmt, Clippy and the Rust tests) and prints one line unless something fails. Prefer it to the
single commands: it keeps their output out of your context.

A source or test file has at most 800 lines; the larger ones in `scripts/file-sizes.json` may only
shrink. When one of them reaches a new size, run `node scripts/file-sizes.mjs --update`. Split by
responsibility, not by line count. Do not add to `eslint-suppressions.json`.

Choose checks in proportion to the change:

- Pure workspace/service logic: targeted tests, then `npm.cmd run check` and `npm.cmd run build`.
- UI or keyboard/pointer behavior: build plus the browser tests of that feature (one file per
  feature in `tests/e2e/`); run the full E2E suite for shared interaction changes.
- Rust/native behavior or permissions: `npm.cmd run check -- --rust`, and a Tauri build when
  config or capabilities change.
- Offline/bundling changes: production offline test.
- Packaging is required for release/package work, not for every CSS or documentation change.

Do not add tests that merely mirror implementation details. Add or update tests for layout
invariants, race/data-loss risks, and user-observable interactions. Keep generated output out of
Git: `node_modules`, `dist`, `src-tauri/target`, generated schemas, Playwright reports, and test
artifacts are ignored intentionally.

## Commits and handoff

Make small, coherent commits at verified milestones, without waiting to be asked. Use English
Conventional Commit messages, for example `feat: add ...`, `fix: prevent ...`, `test: cover ...`,
`docs: clarify ...`, or `style: align ...`. Do not add `Co-Authored-By` or any other attribution
trailer. Do not include unrelated user changes or rewrite existing history unless the user
explicitly asks.

Before handing off:

- Run the checks appropriate to the changed layers and report their actual results.
- Run `git diff --check` and inspect `git status`.
- Update documentation when behavior, shortcuts, constraints, artifacts, or validation status
  changed.
- State any remaining native/platform checks plainly. Never mark Windows, Hyprland, GNOME
  Wayland, installer, clipboard, IME, drag/drop, file-dialog, or crash-recovery flows as verified
  without exercising those exact flows.
