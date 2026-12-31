# 016: Tab menu, editor split and shared editing keys

Status: accepted (tenth review). The user asked, with VS Code as the reference, for tabs that
close with the middle button and offer Close, Close Others, Close All and Split from a right
click; a split for the Code Editor and the Text Editor; new text tabs from a double click on
the tab strip and a `+`; the Code Editor's text shortcuts in the Text Editor; split
terminals in the IDE bottom panel; and Kanban-like task dragging.

## Decisions

- **The tab menu belongs to the workspace tab strip** (`WorkspaceView.tsx`), so every tabbed
  panel has it. Close, Close Others and Close All go through App's ordinary close, so unsaved
  documents still ask and the IDE still keeps its empty code area (decision 010), which has no
  tab at all. The middle button
  closes a tab where its close button would; its mousedown is prevented so WebView2's
  autoscroll never starts.
- **Split Right / Split Down moves the tab** into a new panel on that side, as dragging it to
  that edge does. A text or code editor alone in its panel opens a new, empty editor of its
  kind there instead.
- **Text Editor groups** (thirteenth review): the user asked for the Text Editor's split to
  be a feature of the Text Editor, its panel divided by a line, rather than another module
  beside it. A split of a Text Editor tab, and a Text Editor tab dropped at an edge of a
  Text Editor, now make **editor groups** as in Sublime Text: a split node marked `group`
  in the workspace model, drawn as one panel frame with a 1 px line (`GROUP_GAP`) instead
  of the 6 px gap between panels. Each group is still a workspace panel with its own tab
  strip, so tab drags, menus, focus and saving are unchanged. The groups act as one Text
  Editor: Maximize shows them all, Close Panel closes them all, and a module added, docked
  or dropped at an edge while a group is focused goes beside the outermost group
  (`splitTarget`), never between groups. A group whose last tab closes goes away with its
  line; a new group from Split of a lone tab starts as a page to write on, and that page is
  closable because closing it removes the group. Code Editors keep the workspace split (the
  IDE's own layout depends on it). The groups are not restored at startup, like every layout. VS Code shows the same file in both groups; here a tab owns its
  document (instance ID = document ID) and a file is open in one document only (decision
  [010](010-ide.md)), and two live views of one document would need shared undo, close and
  recovery rules. Floating panels offer no split (they have no edges).
- **New and opened files**: a panel whose active tab is a Text Editor (or a Code Editor) shows a
  `+` before its panel buttons. As in Sublime Text's File menu it offers **New File** (Ctrl+N)
  and **Open File…** (Ctrl+O); both add the tab to that panel, an opened file as text or code
  like the panel. A double click on the free part of the tab strip adds a new file at once.
  The palette's "New Text Tab" became "New File" (same ID, so saved bindings stay).
- **A Text Editor panel is a page to write on** (thirteenth review), as in Sublime Text: a
  Text Editor added to the workspace in a panel of its own has no tab, only an editor that
  takes typing. The first text (or a Save As) turns it into an ordinary **Untitled** tab,
  which stays even if the text is deleted again. Closing a panel's last tab (Close Tab, Close
  All, the middle button) leaves such a page, so the panel and its folder stay; only
  **Close Panel** (Ctrl+Shift+C) and the page's ✕ in the panel bar (fourteenth review: the
  bar keeps its ✕ even without a tab) remove the panel. A page gives way to the next tab added,
  opened or dropped there, and **New File** (Ctrl+N) always adds a visible Untitled tab. The
  page reuses the IDE's tabless empty code area in App (`emptyArea`), with its marker in
  `documents.ts` (`markBlank`), so the workspace model is unchanged. A tab dragged out
  of a panel still leaves the panel when it was the last one, as before.
- **A folder beside a Text Editor**, as in Sublime Text's sidebar (twelfth review): the `+`
  menu of a Text Editor panel adds **Open Folder…**. It and the Text Editor's **Open File…**
  are picked in the palette, as a task's repository is: both list Browse… and what
  the Text Editor opened last, Browse… types the path (`FolderBrowser`); for a file it starts in
  the panel's folder, else its file's folder. The recent files and folders are the Text Editor's
  own (user's request, 2026-12-17; before, Open Folder listed the IDE's): ten of each in
  `text-recent.json` (`text_recents.rs`), however they were opened there, and only those that
  still exist are offered. Without any, Browse… opens at once. Since 2027-01-01 the same holds
  for Excalidraw's and Diagrams' Open… (their files, however they were opened, in the file's
  `drawings` list; each module offers its own extensions, and Browse… is its open dialog) and
  for the IDE's Open Folder… (the IDE's recent folders, as Open Project lists them).
  The system dialogs stay for the IDE's code panels.
  The folder shows at the left of that panel while its active tab is a Text Editor: a lazy,
  watched tree (the File Manager's listing, the IDE explorer's rows; no Git, search or file
  operations), folders first, resized at its right edge, closed with its ✕. A click or Enter
  opens a file in that panel (an open file is only activated; since 2026-12-19 in one shared
  tab, see below); the tab moves on like any other. The folder belongs to the panel (`src/plugins/text-editor/folders.ts`), is
  dropped with it and is never restored at startup. A page to write on with a folder beside
  it shows a tab named after the folder (WorkspaceView's `label`), without a close button, so
  the panel says what it holds; typing turns it into the Untitled tab as before.
- **The Text Editor shares the editing shortcuts** of the Code Editor
  (`src/plugins/text-editor/editing.ts`): Ctrl+L, Ctrl+D, Ctrl+Alt+Up/Down, Alt+click and
  Shift+Alt+drag, Ctrl+K Ctrl+C / Ctrl+K Ctrl+U (in files whose language has comments) and
  CodeMirror's Find / Replace (Ctrl+F). In Workspace Settings these moved to the Editors
  scope (Text Editor tab, "text and code editors"); their IDs are unchanged, so saved
  bindings stay. Since 2026-11-10 Find / Replace is a widget like VS Code's
  (`src/plugins/text-editor/find.ts`, a CodeMirror search panel floating at the top right),
  with Find in Selection, Preserve Case, a match count and a search history, opened by the
  rebindable **Find** (Ctrl+F) and **Replace** (Ctrl+H); a comparison's sides have it and the
  selection shortcuts too, and its read-only side refuses every change. Since the review after v0.10.0 a note's Edit page has them too
  ([009](009-notes.md)). Language features (completion, servers, folding, brackets) stay in the
  Code Editor; this supersedes the "no search UI or multicursor" line of decision
  [002](002-editor-and-data.md).
- **Split terminals**: the bottom panel keeps terminal groups (`groups: string[][]`); a
  group is shown side by side. Hovering a terminal in the list offers Split (a shell of the
  same kind in the same folder, added to its group) and Kill; split terminals hang under the
  first of their group. The list is shown from the first terminal on, so a single terminal
  can be killed there; the bar's Kill Terminal button is gone. The shell chooser sits left
  of New Terminal, against it.
- **IDE terminals start in the plain folder**: project roots are canonical (`\\?\C:\…` on
  Windows). Command Prompt cannot use such a working directory and falls back to the
  Windows folder, and PowerShell shows it as a provider path, so `create_terminal` passes
  `git::plain` of the folder.
- **Tasks**: the sections are shown without tasks too, and the per-section "+ Add Task" rows
  are gone (each section header has its `+`). While a task is dragged, a card follows the
  pointer and the row leaves the list, which opens a slot where it would drop. The drag
  follows window pointer events instead of capture on the handle, because the handle leaves
  the layout with its row.
- The Code Editor bar has no `⋯` button any more; its actions are the right-click menu and
  the command palette (`Code Editor: …`).

## The folder's file actions (2026-12-18)

The folder beside a Text Editor creates, renames, moves (by dragging) and trashes files, from its
right click menu, F2 and Delete, and from buttons shown while it is hovered. It uses the File
Manager's commands and undo history, asks before the Trash and never replaces an item: a taken
name is an error. Open tabs follow a renamed or moved file.

The palette's **Open Folder…** needs no focused Text Editor (user's request, 2026-12-19), as Open
File: it uses the Text Editor focused last, or opens one with the folder. Beside an IDE it still
shows only while a Text Editor is focused, since the IDE's folder is its project.

## The folder's files share one tab (2026-12-19)

A file opened from the folder beside a Text Editor takes the place of the one opened from it
before, so going through a folder does not collect tabs (user's request; before, every file got a
tab of its own). The tab is named after the file, and after the folder while nothing is open. A
file with unsaved changes keeps its tab and the next one opens beside it. Files opened another way
(Open File, a drop) keep their tabs, and a file that is already open is only activated. The
folder remembers its tab (`shown` in `folders.ts`); `openFromFolder` in `texts.ts` replaces it.
