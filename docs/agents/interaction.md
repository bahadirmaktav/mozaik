# Interaction and visual rules in full

The complete rules that `AGENTS.md` summarizes. They are as binding as `AGENTS.md`. Read the
matching section before changing layout, tabs, shortcuts, the top strip, the palette or styling.

## Panels, tabs and floating panels

- Preserve deterministic 50/50 initial splits, plugin minimum sizes, rejected invalid splits,
  empty-panel cleanup, ratios after resize, spatial focus, and maximize/restore semantics.
  A plugin's `dock` makes a docked tool: it never shares a panel and collapses to a fixed bar
  size along its split; `fixed` keeps it there.
- Tab drags are always available. A tab closes with the middle button; its right-click menu
  has Close, Close Others, Close All, Split Right and Split Down (split moves the tab; an
  editor alone opens a new empty one; a Text Editor splits into editor groups inside its
  panel, as in Sublime Text, divided by a line, closed and maximized together, and never
  holding other modules), and a Text Editor panel adds tabs from its `+` menu (New File, Open File) or a
  double click on its tab strip; with no tab left it stays a page to write on, which an
  Untitled tab replaces once typed in, and only Close Panel removes it (see
  `docs/decisions/016-tabs-and-editors.md`). Whole-panel drag starts only while Ctrl+Shift is held,
  then continues under pointer capture even if the keys are released.
- Floating panels (`Workspace.floating`) lie over the split tree: made with Float
  Panel (in the launcher and on a palette Add command Enter splits, Ctrl+Enter adds a tab and
  Ctrl+Shift+Enter opens a new window, `docs/decisions/052-add-in-a-new-window.md`), moved by their header without a modifier, resized at their edges, docked back with
  their button or Dock Panel. Tabs dropped on them join them; docked tools never float.

## Workspace key

- The workspace key is a physical key (`KeyboardEvent.code`): Right Ctrl by default, Left Ctrl
  and Left Alt as alternatives; Right Alt/AltGr is not offered. Only key+arrows (focus) are
  taken, in the capture phase; every other combination stays with the focused module.
  Exclude AltGraph, clear held state on blur, hidden windows and missed keyups, and never add
  an F12 or mode toggle (see `docs/decisions/007-workspace-shortcuts.md`). The launcher
  (Ctrl+Shift+', VS Code's oem_7 key position: `'` on US, i on Turkish Q), Workspace
  Settings (Ctrl+Shift+,, the comma key), Close Panel (Ctrl+Shift+C; a part of an
  IDE closes the whole IDE after asking), Close Window (Ctrl+Shift+W) and Minimize Window
  (Ctrl+Shift+M) are ordinary shortcuts and palette commands.

## Top strip and command palette

- There is no title bar: a thin canvas strip above the panels moves the window and
  double-click maximizes it; there are no window buttons (Ctrl+Shift+W closes, Ctrl+Shift+M
  minimizes). The Mozaik mark sits at the left (a click opens About Mozaik) and the clock at the right; a centered command
  control shows the IDE project name (of the focused IDE), or Command Palette without an IDE,
  and opens the command palette when pressed. The OS window title uses the project name, the
  opened layout name while something is open, or Mozaik. Settings → General → Window → Show
  the top bar (or View: Toggle Top Bar) hides that whole strip for tiling window managers; the
  panels then reach the top, the canvas around them still moves the window and the palette
  stays on its shortcuts. A tool's own state stays in
  its own bar. Add no window or toolbar buttons. Workspace actions are commands of the command
  palette (`src/components/CommandPalette.tsx`), opened by that control or its shortcuts:
  Ctrl+Shift+P (`>` commands), Ctrl+P (files of the IDE project) and Ctrl+Shift+O (`@` symbols
  of the code file), as in VS Code. The palette lists the workspace actions, `Add to Workspace: <tool>`
  for every launcher entry, and the commands of the modules in the workspace: a view
  registers its menu actions with `useCommands` (`src/workspace/commands.ts`). Commands list
  the five run last first (remembered in the WebView's local storage), then the rest by match
  and alphabetically, as in VS Code. In a drawing
  Ctrl+Shift+P, Ctrl+Shift+, and Ctrl+Shift+E stay Excalidraw's; in a terminal Ctrl+Shift+C
  copies a selection and otherwise closes the panel (see `docs/decisions/007-workspace-shortcuts.md`).

## Shortcuts

- Every shortcut Mozaik defines lives in `keybindings.ts` and is rebindable in Workspace
  Settings; handlers call `matches(event, id)` instead of testing keys. Workspace-key
  shortcuts are written `Mod+…`. Fixed entries (mouse, terminal copy/paste) are listed only.
  With Shift a punctuation key is named unshifted, by its position on the user's layout; a
  key in brackets (`[Quote]`) is a physical position. Default shortcuts include Ctrl+Shift+'
  launcher, Right Ctrl+arrows focus, Ctrl+Shift+C
  close panel, Ctrl+Shift+W close window, Ctrl+Shift+M minimize window, Ctrl+N tab,
  Ctrl+Shift+N auto split, Ctrl+O open, Ctrl+S save, Ctrl+Shift+S save as, Ctrl+W close,
  Ctrl+G go to line, Ctrl+Shift+, settings, Ctrl+Shift+P palette, Ctrl+P go to file,
  Ctrl+Shift+E/F/G/D the IDE sidebar's Explorer, Search, Source Control and Run and Debug,
  Ctrl+Shift+O go to symbol, Ctrl+Alt+N new window and Ctrl+Shift++/- IDE zoom, and in the code area Ctrl+\ split, Ctrl+1/2/3 focus a group and
  Ctrl+Alt+Left/Right move a tab between groups. Inside a terminal Ctrl+N/O/S/W/P
  reach the shell (an IDE terminal takes Ctrl+F for its Find, `TerminalFind.tsx`; Ctrl+F, F3 and
  Ctrl+G nothing took are stopped so the WebView's find bar never opens) and Ctrl+C copies only with a selection (see `docs/decisions/003-terminal.md`).
  A focused File Manager adds Ctrl+L path, F5 refresh, Backspace up, F2 rename, Delete Trash,
  Shift+Delete permanent delete, Ctrl+A/C/X/V and Ctrl+Z/Ctrl+Y (undo/redo of file operations,
  one history shared with the IDE Explorer, `docs/decisions/025-file-undo.md`); none of them
  act inside text fields. A
  focused Tasks row adds Delete (confirmed) and Ctrl+Up/Down reorder; Tasks adds no Ctrl+N.
  In a drawing, Excalidraw's own shortcuts apply only while it has focus; Ctrl+O/S/Shift+S
  open and save drawings through Mozaik and Left Ctrl+K stays Excalidraw's link shortcut;
  Mermaid uses the same Ctrl+O/S/Shift+S. A focused Agent adds Alt+O (all steps with their output) and Alt+Up/Down (the user's messages). A focused Notes row adds Delete (Trash, confirmed) and
  F2 (rename); a note's editor has the Text Editor's editing shortcuts and Find / Replace. A focused
  Calculator takes typed digits and operators, Enter, Escape, Delete and Backspace, and its
  rebindable Alt+2/Alt+4 (mode), F5–F8 (base), F9 (sign), Ctrl+C/Ctrl+V (`keys.ts`). The Code Editor keeps CodeMirror's standard keys without its Ctrl+Alt
  bindings (AltGr) and adds F12, Shift+F12, F2, Ctrl+L (expand line selection),
  Ctrl+Alt+Up/Down (add cursor; arrows type nothing under AltGr), Ctrl+D (add next match),
  Alt+Left/Right (back/forward), Alt+O (switch header/source), the chords Ctrl+K Ctrl+C and
  Ctrl+K Ctrl+U (add/remove line comment; the key after Ctrl+K is never typed), Ctrl+click
  (definition) and Alt+click (add cursor); IDE actions also live in menus. Ctrl+` toggles the IDE terminal
(read by key position). A click in the Explorer keeps the focus on the row (double click or
Enter goes to the editor); Escape there and in a File Manager calls off a cut. Ctrl+Shift+V
steps a Markdown file through source, split and preview. F5 and Ctrl+R never reload the window:
they are stopped without stopping the event, so modules and shells still get them. CMake
actions are palette commands and status bar or view buttons without default shortcuts. The
Debug actions have VS Code's keys (F5 start or continue, F6 pause, F10, F11 and Shift+F11
steps, Shift+F5 stop, Ctrl+Shift+F5 restart, F9 breakpoint) only while they can act, and
never in a terminal, File Manager, drawing or calculator (see decision 012, debugging);
breakpoints are also set in the code gutter. Check
OS/WebView and shell conflicts before adding shortcuts. No WebView context menu appears
where a tool defines none, but a right click on selected text offers Copy everywhere
(`components/CopySelection.tsx`, decision 060); it also says "Copied" for read-only and terminal text.

## Visual rules

- Keep the dark UI compact and token-based. Editor content stays opaque by default; only the
  user's window opacity setting fades the whole window (dialogs stay opaque). Respect reduced
  motion, keyboard focus visibility, dialog focus, and accessible names.
