# Mermaid

The repository's `AGENTS.md` applies too. Paths are from the repository root unless they are
files of this folder.

## Boundaries

- Mermaid renders local `.mmd` files with a pinned, lazy-loaded Mermaid at `securityLevel:
"strict"` with SVG labels; file directives must not lower security. Its preview zooms with
  Ctrl+wheel and moves by dragging. Diagrams follow the drawing
  file rules (Save As for new ones, autosave once bound, one tab per file, revision checks) and
  export SVG/PNG through a native dialog (see `docs/decisions/008-mermaid.md`).

## Files

- The diagram store on `src/plugins/shared/boundFiles.ts`, the CodeMirror source with a live
  preview split, and the view (`Diagram.tsx`).
- `src/editor-core/mermaid.ts`: the pinned lazy renderer, serialized and race-checked;
  `src/editor-core/diagrams.ts`: SVG and PNG files; `src/components/PanZoom.tsx`: the
  preview's zoom; `src/services/drawings.ts` with kind `mermaid`.

## Checks

`npm run check`, then `npx playwright test mermaid`. Decisions: `docs/decisions/README.md`; native checks:
`docs/validation/notes-and-mermaid.md`.
