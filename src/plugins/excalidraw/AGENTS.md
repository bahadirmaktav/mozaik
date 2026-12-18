# Excalidraw

The repository's `AGENTS.md` applies too. Paths are from the repository root unless they are
files of this folder.

## Boundaries

- Excalidraw is the unmodified Excalidraw editor in a panel, pinned to an exact version. Its
  toolbar, canvas, menus and shortcuts stay as they are; only file actions that would write
  outside Mozaik's save path are replaced. Drawings are local `.excalidraw` files with one
  tab per file, autosave only once bound to a file, revision checks and atomic saves. No
  collaboration, online services, web embeds or remote fonts (see
  `docs/decisions/006-excalidraw.md`).

## Files

- The drawing store (identity, path, serialized scene, dirty/saving/conflict state, queued
  autosave, session reopen), one React root per drawing re-parented across views, Mozaik menu
  items, and the `browser-fs-access` replacement that sends Excalidraw's exports to a native save
  dialog. Never let Excalidraw write a drawing itself.
- `src/plugins/shared/boundFiles.ts` (shared with Mermaid), `src/services/drawings.ts` and
  `src-tauri/src/drawings.rs`.

## Checks

`npm run check`, then `npx playwright test excalidraw`. Decisions: `docs/decisions/README.md`; native checks:
`docs/validation/excalidraw.md`.
