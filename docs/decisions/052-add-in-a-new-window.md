# 052 — Ctrl+Shift+Enter adds a module in a new window

On 2026-12-17 the user asked that a module added with Ctrl+Shift+Enter no longer opens as a
floating panel tied to its window, but in a window of its own. This changes
[002](002-editor-and-data.md#floating-panels), [007](007-workspace-shortcuts.md) and
[027](027-ide-as-a-whole.md) where they differ. The IDE already worked this way.

- In the launcher and on the palette's Add commands, **Ctrl+Shift+Enter** opens a new window with
  that module (`new_workspace` with a module ID, which Rust checks against a fixed list). An IDE
  still asks for its folder first. In an empty window the module opens there, since that window is
  already one of its own.
- Tasks and Notes have one panel in the application. When a window shows it, that window comes
  forward and no new one opens.
- A module with its own `float` size (Calculator) gives the new window that size.
- **Floating panels stay** for what is already open: **Float Panel** and Dock, saved layouts, and
  the File Manager and Text Editor that the IDE opens beside itself on a folder (the Explorer's
  Reveal in File Manager, [032](032-explorer-syntax-motion-and-folders.md)).
- Beside an IDE, Enter and Ctrl+Enter are still refused; the notice names Ctrl+Shift+Enter.
