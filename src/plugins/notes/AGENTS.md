# Notes

The repository's `AGENTS.md` applies too. Paths are from the repository root unless they are
files of this folder.

## Boundaries

- Notes is one application-wide panel over a notes folder chosen in Workspace Settings:
  each note is a `.md` file named by its title and each group a subfolder (hidden entries
  skipped; no tags, search, links or sync). Rust resolves every path inside that folder, saves with revision checks and atomic replaces, never replaces an existing
  name, and only moves notes or groups to the Trash after confirmation. A note changed on disk
  while it has unsaved text waits for Reload or Overwrite (see `docs/decisions/009-notes.md`).

## Files

- The notes folder listing, note texts read on demand, unsaved drafts with conflict state, folder
  watches, the group tree (dragging moves a note or group) and the page with the Text Editor's
  bar (Source/Split/Preview).
- `src/services/notes.ts` and `src-tauri/src/notes.rs`: the folder scan, path resolution inside it,
  revision-checked saves, no-replace create/rename/move and Trash.

## Checks

`npm run check`, then `npx playwright test notes`. Decisions: `docs/decisions/README.md`; native checks:
`docs/validation/notes-and-mermaid.md`.
