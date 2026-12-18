# File Manager

The repository's `AGENTS.md` applies too. Paths are from the repository root unless they are
files of this folder.

## Boundaries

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

## Files

- `instances.ts`: the per-panel store (location, history, sort, filter, selection), independent of
  views. Responses carry request tokens; keep stale listings from overriding newer navigation.
- `model.ts`: pure sort, filter and history. `FileManager.tsx`: the virtualized Details view and
  its keys and menus; `operations.ts`: opening, copying, moving, naming, deleting; `rowDrag.ts`:
  dragging rows; `Sidebar.tsx`: pins and drives; `PromptDialog.tsx`: conflicts and questions.
- `src/services/filesystem.ts`, `src/services/pins.ts`: the adapters; they must not depend on a
  panel. `src/files/`: Undo/Redo and the file clipboard, shared with the IDE's Explorer.
- Rust: `directory.rs`, `operations.rs`, `pins.rs`, `file_clipboard.rs`, `shortcuts.rs`, `drives.rs`
  (`docs/agents/architecture.md`, "Rust: files, recovery and watching").

## Checks

`npm run check`, then `npx playwright test file-manager`. Decisions: `docs/decisions/README.md`; native checks:
`docs/validation/file-manager.md`.
