# 044 — Window messages as toasts

The user asked on 2026-12-05 that the window's messages stop appearing as cards above the
panels: a card took room from the workspace (the panels moved down and back), and a plain
error stayed until its × was pressed.

## Decision

- **Over the corner, not in the layout.** The window's messages (`components/Toast.tsx`) lie
  over the bottom-right corner, above the IDE status bar, and slide in and out (transform and
  opacity only; without motion under `prefers-reduced-motion`). The panels never move or shrink.
- **A plain notice goes by itself.** `report()` messages leave after 5–12 seconds by their
  length, wait while the pointer or the focus is on them, and keep their × (Dismiss
  notification). The same text reported again starts its time again.
- **A choice waits.** A file conflict (Save As, Reload) and Recoverable work (Recover,
  Discard) are toasts of the same look that never leave by themselves and have no ×: they go
  when the choice is made or the cause is gone (the file came back, the last recovery was
  handled). The conflict names its document and follows the active tab.
- **Not a modal pop-up.** A conflict usually arrives while the user types; a dialog that took
  the focus could turn a typed Enter or Space into Reload or another choice. A toast takes no
  focus. A leaving toast is inert and hidden from assistive technology at once.
- **Kept as before.** Modules' own notices inside their panels (File Manager, Tasks, Notes)
  and the IDE's messages in its status bar and Output → IDE (decision 010).
