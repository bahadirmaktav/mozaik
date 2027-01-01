# Mozaik user guide

Everything Mozaik does, tool by tool. The [README](../README.md) has the short version.

## The workspace

Open the launcher with **Ctrl+Shift+'** (the key right of the semicolon on US layouts, i on
Turkish Q), search for a tool, and press **Enter** to add it as
an automatic split, **Ctrl+Enter** to add it as a tab or **Ctrl+Shift+Enter** to open it
in a **new window** (in an empty window it opens there; Tasks and Notes come forward where they
are already open). `Float Panel` in the palette lifts the focused panel over the layout as a
**floating panel**: it moves by its header, resizes at its edges, takes tabs dropped on it and
goes back into the layout with its dock button (or `Dock Panel`). **Ctrl+N** adds a Text
Editor tab; **Ctrl+Shift+N** adds an automatic split.
Drag tabs to merge, reorder or split. A Text Editor splits inside its own panel, as in Sublime
Text: **Split Right** / **Split Down** in a tab's right-click menu, or a text tab dragged to
an edge of a Text Editor, divides the panel into editor groups with a line between them.
Each group has its own tabs; a group goes away with its last tab, while Maximize and
**Ctrl+Shift+C** act on the whole Text Editor. Other tools are placed beside it, never
between its groups. Hold **Ctrl+Shift** and drag the panel grip to move a
whole panel: drop at another panel's center to swap, or at an edge to split. **Right
Ctrl+arrows** moves focus spatially; only these keys belong to the held workspace key, and
Settings offer Left Ctrl or Left Alt instead, for keyboards without a Right Ctrl. Right Alt
(AltGr) is not offered because it types characters on many layouts.

## Files, settings and the command palette

Right-click selected text for **Copy**, where a tool has no menu of its own. Copying text that is
only read, or from a terminal, says **Copied** at the pointer.

Use **Ctrl+O**, **Ctrl+S**, **Ctrl+Shift+S**, **Ctrl+W**, **Ctrl+G** to open, save, save as,
close and go to line. Undo/redo and Tab indentation are available. Long lines wrap at the
panel's width under their indentation, keeping one line number (Settings → Text Editor → Word
wrap). The Text Editor's own bar shows the active file's path at its left, then the cursor, line
ending, encoding and unsaved state;
a drawing's bar its autosave state. A Text Editor panel's **+** offers **New File**, **Open
File…** and **Open Folder…** (both also commands of the palette; without a Text Editor
in the window they open one. Beside an IDE, Open Folder needs a focused Text Editor). Both are picked in the palette: they offer **Browse…** (to type or browse to one; a
file starts in the panel's folder) and the ten files or folders the Text Editor opened last,
which are kept apart from the IDE's recent projects. As in Sublime
Text, an opened folder shows at the left of that
panel (✕ closes the folder). Its files open in one tab, named after the file: the next file
takes the place of the one before, unless that has unsaved changes. With no file open the tab
is named after the folder. As in Sublime Text, a new Text
Editor is a page without a tab: start typing and it becomes an **Untitled** tab; closing the
last tab leaves the page (and the folder), and its ✕ in the panel bar or **Ctrl+Shift+C**
closes the panel. The Text
Editor highlights files by their type and, where the type allows it, folds blocks from the gutter
(Ctrl+Shift+[ and Ctrl+Shift+]), marks a bracket's pair and closes brackets, as the Code Editor
does; otherwise it stays simple;
search, multiple cursors and language features are in the IDE's Code Editor. External plugins
and layout restoration are out of scope.
Use **Ctrl+Shift+,** to open Workspace Settings and **Ctrl+Alt+N** to create a new
independent window.
Settings have a search field and tabs: General, then one per module (Text Editor, IDE,
Terminal, File Manager, Tasks, Notes, Calculator), each with its own shortcuts in folding sections.
Click a shortcut and press new keys to change it, × removes it and ↺ restores the default.
Nothing applies until **Save**; **Reset to Default** resets the tab shown. **Theme** chooses
the colors (Mozaik Dark, Mozaik Dim, Night Blue, Warm Dark, Mozaik Light, Paper, and after VS Code
Dark Modern, Dark+, Monokai, One Dark, Dracula, Solarized Dark, Abyss, Tomorrow Night Blue,
Kimbie Dark and High Contrast Dark, and after well-known editor color schemes Nord, Gruvbox
Dark, Tokyo Night, Catppuccin Mocha, GitHub Dark, Ayu Mirage, Everforest Dark, Rosé Pine, Night
Owl and Material Palenight); the
palette's **Preferences: Color Theme…** previews each theme as you move through the list. A **Window
opacity** slider (1% steps) fades the whole window; settings apply to every window. The
status line shows the Mozaik mark and the date and time; a click on the mark (or **Help: About
Mozaik** in the palette) shows About Mozaik with the version. Every tab closes from its own × on hover.
There is no title bar: drag the thin strip above the panels to move the window and
double-click it to maximize. **Ctrl+Shift+C** closes the focused panel (in an IDE, after
asking, the whole IDE; in a terminal it copies) **Ctrl+Shift+W** closes the window and **Ctrl+Shift+M** minimizes it.
**Ctrl+Shift+P** opens the **command palette**: workspace commands (open, save, close, new
window, settings), **Add to Workspace: <tool>** for every tool (Enter, Ctrl+Enter or
Ctrl+Shift+Enter as in the launcher), and the commands of the tools
in the workspace (File Manager, Tasks, Notes, Mermaid, IDE, Code Editor, CMake, Debug, Test), the
focused tool's first. As in VS Code, **Ctrl+P** finds a file of the IDE project and
**Ctrl+Shift+O** (`@`) a symbol of the code file. **Developer: Reload Window** starts the
window again (after asking about unsaved files) and reopens its IDE folder. From a terminal,
`mozaik -i <path>` (also `-ide` or `--ide`; for example `mozaik -i .`) opens a window with an
IDE on that folder. `mozaik -t <file>` (also `--text`) run in a Mozaik terminal opens the file
in that window: as a Text Editor tab beside the terminal, or among the code editors when an
IDE terminal ran it; run anywhere else, it opens a new window with the file.
With an IDE or other panels in the window, **Add to Workspace: IDE** with Ctrl+Shift+Enter
asks for a folder (Open Folder… or a recent one) and opens it in a **new window** with its IDE.

**Layout templates** keep an arrangement of tools to open again. Run **Save Layout as
Template…** and type its name where the palette was, then press Enter: the tools of the window and their places are kept (not their
files, folders or sessions). **Open Layout Template…** closes the window's panels after
asking (and asking about unsaved files) and opens the same tools, fresh, in the same
places; **Delete Layout Template…** removes one. Templates are shared by all windows.

In Settings → General, **Command Palette → Size** enlarges or shrinks the palette, the
launcher and Workspace Settings. F5 and Ctrl+R do not reload the window; **Developer: Reload Window** does, after
asking about unsaved files.

## Terminal

Add a **Terminal** from the launcher to run your default shell (chosen in Settings) in an
interactive PTY that starts in your home directory. Several terminals run independently; moving
a terminal tab keeps its shell running, and closing the tab ends it. Ctrl+C copies a selection
and otherwise interrupts; Ctrl+Shift+C also copies a selection and otherwise closes the panel,
like in other tools; Ctrl+Shift+V pastes (Ctrl+V also pastes on Windows).
While a terminal has focus, Ctrl+N/O/S/W go to the shell. The **+** in a Terminal panel's bar
lists the shells found on your system (the default one marked) and adds the one you pick as a
new tab; a double click on the tab strip adds one with the default shell. Right-click a
terminal tab and choose **Rename** to name it (an empty name gives back the shell's).
A terminal keeps 1,000 lines above its screen; Settings → Terminal → **Scrollback** keeps more
(up to 50,000), at the cost of memory in every terminal.

## File Manager

Add a **File Manager** to browse local folders in a Details view (Name, Size, Modified). It
opens in your home folder; folders open in place. A double click (or Enter) opens a text file as
a tab of the Text Editor in the workspace, or as a tab beside the File Manager when there is none;
you can also drag files onto a Text Editor. Images, PDFs, archives and other files that are not
text open in their default application (programs and scripts are not launched). Use the breadcrumb or **Ctrl+L** to type a path,
**Backspace** for the parent folder. The search box finds names in the shown folder and its
subfolders as you type, like a file explorer's search (`*` and `?` are wildcards); results show
their folder and Escape clears it. The computer icon at the start of the path (also **Up** from
a drive) opens **This PC** (Computer on Linux) with the drives or mounted disks and their free
space; click one to open it. Right-click
for Open, Cut, Copy, Paste, Copy Path (full paths, one per line), Rename, Pin/Unpin, Delete, New file and New folder; the ⋯ menu has
New file and New folder too, Show hidden files and Delete permanently. As in a file explorer, a
new file or folder is named in a row at the top of the list and **F2** renames in the row: type
the name (a file's with its extension), **Enter** confirms and **Escape** cancels. Delete moves items to the Trash/Recycle Bin;
**Shift+Delete** deletes permanently after confirmation. Name collisions ask Replace, Keep Both
or Skip; pasting into the items' own folder adds numbered copies (`name (2).txt`) without
asking. **Ctrl+Z** undoes the last copy, move, rename, new item or delete (copies and new items
go to the Trash, deleted items come back from it) and **Ctrl+Y** redoes it; the File Managers
and the IDE Explorer share this history. A permanent delete cannot be undone. Drag items onto a folder to move them. **Open in Terminal** (right-click) starts a
terminal in the right-clicked folder, or the folder shown, as a tab of your Terminal (or a new
one beside); **Open in Text Editor** opens a new Text Editor panel beside with that folder at
its left (floating beside an IDE); **Open in IDE (New Window)** opens a new Mozaik window with
an IDE on that folder.
Pinned items are shared by all File Managers; the ✎ button in their list gives a pin its own
name. Settings → File Manager → **Show pinned items** keeps them behind the pin button or always
in a list at the left of the panel, whose right-click menu opens, renames, moves and unpins them;
drag its dividing line to resize it (each panel keeps its own width until it closes).
A Windows shortcut (`.lnk`) opens what it points at: a folder here, a file like any other file. A
shortcut to a program is not run, and the panel says so; nor does one go to a network path (go there
through the path box). Cut items look faded until they are
pasted; **Escape** calls off a cut. Cut, copied and pasted items work between all windows of
Mozaik and with the IDE Explorer. The list leaves room under its last row, to right-click there.
Every new File Manager starts in home: like other panels, it is not restored after a restart.

## Tasks

Add **Tasks** for a small personal task list. There is one Tasks panel per application; opening
it again focuses the existing one. The list picker switches between All Lists, the permanent
Inbox and your own lists, and offers New List and Manage Lists (rename, delete; a deleted
list's tasks move to the Inbox). Tasks are grouped into To Do, In Progress, In Review and Done; use
**+ Add Task** and **Enter** to add one at the end of a section (**Escape** cancels). Drag the
card to reorder or change status, or use **Ctrl+Up/Down** on a focused task. A wide panel
(900 px or more) shows the sections as a board of cards, as in JIRA. Click a task to open its
details in a panel that slides in from the right beside the board (close it with its ×,
**Escape** or by clicking the card again; another card replaces it): its title, list, status, priority (Medium by default, with the card's icon)
and Markdown description, with explicit Edit and Preview at the bottom right of its box. The details have three tabs: **Task** (title, status, priority, labels, description), **Agent** and **Session**. Drag their left edge to resize them. **Agent** starts work to hand the task to a coding agent (it is given the task's title and description): pick the agent and, beside it, its model and effort
(Default keeps the agent's own). Pressing the **Repository** field picks a local repository in the palette, as Add to Workspace: IDE picks a project: **Browse…** types or browses to a folder from the new terminals' start folder, then come the repositories of earlier tasks and the IDE's recent folders (never a task's own worktree). The repository offers its branches as the base ref; a
remote one offers the projects of the GitLab group set in Workspace Settings → Tasks and their
branches. A local task works in its own Git worktree of that repository, on the task's branch:
each successful turn is committed there (never pushed), so the main checkout sees the branch at
once. The agent does not stop to ask you anything: where something is unclear it makes the most reasonable choice and lists its assumptions at the end, for you to correct in Review. **Session** holds the agent's own terminal: watch it, press Escape there to stop its turn, and write to it at any time, also in Review, which moves the card back to In Progress. If the agent asks whether it may trust the folder, answer there (the card shows Needs Input). The terminal goes on when you close the details; **Expand** shows it over the whole board. **Stop** ends the agent; then **Continue** tells it to go on, **To Review** takes its work as it is, and **Open Terminal** opens the same conversation again, also after a restart. While the agent works it moves the card itself. Once it stopped you can move the card too: In Review commits and publishes its work, Done finishes the task, and To Do discards the session after a question. The small dot in a card's corner blinks while its agent works, is green while the session's terminal is open, amber when the agent needs you, red after a failure, and gray when only the conversation is kept. In Review, **Open Worktree** shows the agent's folder and **Open in IDE** opens your project folder, where you
merge the branch yourself (`git merge <branch>`) when you like it (the branch cannot be checked
out there while its worktree exists, and the worktree cannot check out your project's branch); Done removes the worktree
and keeps the branch. Start needs Git `user.name` and `user.email` set. **Delete** on a focused task and the Delete button ask first; deleting a task with agent work also stops its agent and removes its worktree or clone (the branch stays), unless that folder has uncommitted or unpushed changes, which keep the task. Every
change is saved automatically to a local `tasks.json`; the selected list survives a restart.
Priorities are colored (High red, Medium amber, Low green); under **All Lists** each task
starts with its list as a colored label (Inbox gray, other lists a fixed color each).

The toolbar's right side shows whether GitLab and JIRA are connected (a filled dot). With a JIRA
connection (its address and a personal access token in Workspace Settings → Tasks), a column's
**+** offers **Local** or **JIRA**: JIRA lists your open issues assigned to you and searches
them as you type (or type an issue key); **Enter** or a click adds the issue to that column
(the palette's Add JIRA Task does the same). A JIRA task's title, priority, labels and
description are JIRA's and shown read only, with its key and its JIRA status; its labels
filter the board as local ones do. Its column is the board's:
moving it changes nothing in JIRA. The toolbar's refresh button (and opening the panel) reads the JIRA tasks
again, and the date and time of the last refresh show beside it; one JIRA no longer returns is marked not found. Removing a JIRA task takes only its card
off the board. Starting the agent (or a follow-up) moves its card to In Progress, and the end
of its turn to In Review; only you move a card to Done.

## Agent

**Agent** is a chat with Claude Code, Codex or OpenCode in a folder of yours. Install the agents
yourself and log in to them; Mozaik runs the ones it finds and downloads nothing. There is one Agent
panel in the application: adding it again shows the one there is.

**Sessions.** **New session** asks for the agent, then the folder (a recent one or Browse…). The left
list groups sessions by folder, with the branch each folder is on. A folder's row also has its
earlier **Conversations** (open, rename, remove one or all of them), **Open in IDE** and **+** for another
session there. Claude's removed conversations go to the Trash, the others are archived.
Sessions you wrote to come back when Mozaik opens again, and continue with your next message; one you
never wrote to does not. Folders and sessions keep their place; a new session is the last of its
folder. Closing the Agent or its window ends what an agent was doing.

**Writing.** **Enter** sends and **Escape** stops the agent. Paste a screenshot or a picture with **Ctrl+V**.
Type `/` for the agent's commands. Answers show tables, diagrams, pictures in your folders and
highlighted code with a **Copy** button. When an agent needs your permission it asks in the
conversation: allow it once, for the session, or deny it.

**Reading.** What the agent did between two answers is one line, such as `Edited store.ts, read 6
files, called serena 3 times`; click it for the steps. **Alt+O** opens every step with its output
and closes them again. **Alt+Up** and **Alt+Down** go between your messages.

**Under the message box:**

- **Permissions**: what the agent may do without asking.
- **Model and effort**: the agent's own models, with the older Claude models under **More models**. Changing the
  model in a long conversation makes the agent read it all again once.
- **Profile** (Claude): each `.claude…` folder in your home folder with its account. The icon at a
  row's end logs in (in your browser) or out.
- **MCP servers** (Claude, also `/mcp`): the servers you added, each with a switch; the number is how
  many are connected.
- **The ring**: how full the context is, and your usage limits. Looking at it uses none of them.

A new Claude session starts Claude at once so these are known; nothing goes to the model until you send
a message.

## Excalidraw

Add **Excalidraw** to draw with the original Excalidraw editor (pinned 0.18.1), fully offline.
A new drawing opens as `Untitled` (`Untitled 2`, …) without a dialog. **Ctrl+S** asks where to
save it as a `.excalidraw` file; after that every change is saved automatically. **Ctrl+Shift+S**
saves to another file and **Ctrl+O** (or Open… in Excalidraw's menu) opens a drawing. A file is
open in only one tab: opening it again, also from the File Manager or by dropping it on the
window, focuses that tab. Images can be inserted, pasted or dropped onto a drawing and are
stored inside the file. Excalidraw's export dialog saves PNG and SVG through a native dialog
without touching the drawing. Excalidraw's own shortcuts work only while the drawing has focus;
Left Ctrl+K there edits a link. The first Excalidraw you open after a restart reopens the drawings
that were open before; the window itself still starts empty. Unsaved drawings are offered in
the recovery bar after a crash, and closing one asks Save, Discard or Cancel.

## Mermaid

Add **Mermaid** to write diagrams as text: the source is on the left and the rendered diagram
on the right, updated as you type (drag the divider to resize). Mermaid 12.2.0 is bundled, so
no Java, PlantUML or network is needed. A syntax error shows the message and keeps your text
and the last good diagram. A new diagram opens as `Untitled`; **Ctrl+S** saves it as a `.mmd`
file and later changes are saved automatically. Open, Save, Save as and Export SVG/PNG are in
the panel's ⋯ menu; opening a `.mmd` file (also from the File Manager) that is already open
focuses its tab. Diagrams render in Mermaid's strict mode: scripts, HTML and click actions in a
file never run. Diagrams use the dagre layout; ELK (`layout: elk`) is not included. Like
drawings, the first Mermaid after a restart reopens the previous
diagrams.

## Notes

Add **Notes** for long Markdown pages kept as files. Choose a
**notes folder** (from the panel, or in Workspace Settings → Notes): each note is a
`.md` file named by its title and each group a subfolder. The new-note and new-group buttons
(file and folder icons) open a name field in the selected group, as in a file explorer: type
the name and press Enter (Escape cancels); right-click a row (or use F2 and Delete) to rename it or move it to the
Trash after confirmation, and pick another **Group** on the page to move a note. Switch
between **Edit** and **Preview**; Edit has the editing shortcuts of the text and code editors
(Ctrl+D, Ctrl+L, Ctrl+Alt+Up/Down, Alt+click, Ctrl+F, Ctrl+H); typing is saved to the note's file automatically. If another
program changed the file, choose **Reload from Disk** or **Overwrite**. There is one Notes
panel per application.

## Calculator

Add **Calculator** for a calculator like Windows Calculator, as a tab, a split or in a
window of its own; each one keeps its own numbers. **Scientific** has the angle unit (DEG, RAD, GRAD),
**2nd** for the second functions (x³, ∛x, inverse sin, cos and tan…) and **hyp** for the
hyperbolic ones. **Programmer** works with whole numbers of a word size (QWORD, DWORD, WORD,
BYTE): choose HEX, DEC, OCT or BIN to type in, and see the value in all four. Type with the
keyboard: digits, `+ - * / ^ ( )`, Enter for the result, Escape to clear, Delete to clear the
entry, Backspace to erase a digit. In Scientific, S, O, T, L, N, Q, R, @ and P are sin, cos,
tan, log, ln, x², 1/x, √x and π; in Programmer `& | ^ ~ < >` are AND, OR, XOR, NOT and the
shifts. Alt+2 and Alt+4 switch the mode, F5–F8 the base, F9 changes the sign, Ctrl+C copies
the result and Ctrl+V pastes a number or an expression (Settings → Calculator). History and
memory stay until the panel closes; click a history entry to go on from it.

## IDE

Add the **IDE** from the launcher to work on code; the first IDE of a window reopens the folder
opened last. **Add to Workspace: IDE** in the command palette asks first: **Empty Project** (an IDE
without a folder), then the ten folders opened last, newest first, to open one at once. It opens as a project sidebar, an empty **Code Editor**, a bottom panel with
**Problems**, **Output** and **Terminal** views (the terminal starts in the project folder
the first time it is shown; + adds more terminals, ⌄ one with another shell) and a status bar under all of them with the Git branch and the error/warning
counts. The sidebar and the bottom panel have no close button: their ⌄/‹ button (or the shown
view's icon) minimizes them to their bar, and **Close IDE** in the sidebar's ⋯ menu (or
Ctrl+W) closes the whole IDE. The sidebar's icons switch between **Explorer** (the file tree
with Git states; what Git ignores is dimmed), **Search** (project search and replace) and
**Source Control** (Staged Changes and Changes: click a file to compare it, or stage,
unstage and discard it; the icon counts the changes; the current side of a comparison is
editable and its arrows revert single changes; both sides have the Code Editor's selection
keys (Ctrl+L, Ctrl+D, Ctrl+Alt+Up/Down, Alt+click), Ctrl+G and Find, the current side also
Replace, undo and line comments; a comparison shows the whole file, with an
overview at its right that marks removed lines red and added ones green and scrolls it, and
a drag on the line between its sides resizes them (a double click centers it), a bar under
each side at the bottom of the view scrolls its long lines sideways, **Changes Only** in its
bar folds the unchanged lines, as does the IDE setting **Comparisons
show changes only** for every new comparison), above the Outline of the current file;
**Go to File…** (Ctrl+P) finds files by name. New files
and folders come from the tree's right-click menu or the buttons that appear on the project's
title when you point at it (New File, New Folder, Refresh, Collapse Folders); their names, and
**F2** renames, are typed in the tree's row. A click on the empty space below the rows clears
the selection. Files show icons by their kind: **Preferences: File Icon Theme** in the palette
(or Settings → IDE → Explorer) chooses Seti (VS Code's glyphs), Seti with Folders (folders
such as src, include, tests and build also show a badge of their kind), Minimal or None, showing each at once while you move through the list. The gear at the bottom of the
activity bar opens Workspace Settings on the IDE tab. As in VS Code, **Ctrl+Shift+E**,
**Ctrl+Shift+F**, **Ctrl+Shift+G** and **Ctrl+Shift+D** show and focus the Explorer, Search,
Source Control and Run and Debug (the shown, focused view's key minimizes the sidebar again).
**Ctrl+Z**/**Ctrl+Y** undo and redo file
operations, as in the File Manager. Ctrl+click and Shift+click (or Shift+arrows) mark several rows;
**Ctrl+X**, **Ctrl+C** and **Ctrl+V** cut, copy and paste them (also to and from a File
Manager), and dragging rows onto a folder moves them, with the dragged items next to the
pointer. Files open in **Code Editor** tabs above
the bottom panel (`.excalidraw` drawings and `.mmd` diagrams open in Excalidraw or Mermaid,
as a tab among them): syntax colours, folding, bracket matching, multiple cursors (Ctrl+D,
Alt+click, Ctrl+Alt+Up/Down, Shift+Alt+drag), Ctrl+L line selection, Ctrl+K Ctrl+C / Ctrl+K Ctrl+U
line comments, Find (Ctrl+F) and Replace (Ctrl+H) and
Back/Forward. Find is VS Code's find widget at the top right of the text: Match Case (Alt+C),
Match Whole Word (Alt+W) and Regular Expression (Alt+R) in its field, the count ("3 of 12"),
Enter and Shift+Enter (or F3) for the next and previous match, Alt+Enter to select every
match, Find in Selection (Alt+L), Up and Down for earlier searches and Escape to close; its
twisty shows Replace with Preserve Case (Alt+P), Replace (Enter) and Replace All
(Ctrl+Alt+Enter). It stays left of the minimap, whatever the minimap's width. The Text Editor
and Notes have the same widget. Ctrl+F (also F3 and Ctrl+G) never opens the WebView's own
find bar: outside an editor or IDE terminal these keys do nothing. With [clangd](https://clangd.llvm.org) installed, C/C++ files get completion,
diagnostics (also in **Problems**), go to definition (F12 or Ctrl+click), references
(Shift+F12), rename (F2), header/source switching (Alt+O), quick fixes and formatting (also on
save, in Project Settings);
clangd uses the project's `compile_commands.json`. Without clangd everything else still
works. CMake files are highlighted and complete CMake's commands, keywords and variables and
the targets and variables the file defines, without a server. Every action is also in the editor's ⋯ and right-click menus. **Open Changes** compares
a file with the staged text. IDE messages (such as a definition not found) go to the
bottom panel's **Output → IDE** and briefly to the status bar. Code is saved only with
Ctrl+S; renames and replacements that reach closed files ask first. **IDE: Zoom In** and **Zoom
Out** (Ctrl+Shift++ and Ctrl+Shift+-) enlarge or shrink the whole IDE, as in VS Code: code,
sidebar, tabs, bottom panel, terminals and status bar. Settings → IDE → Font size sets the
same size; other modules keep theirs. Git commits are not part
of the IDE.

In the bottom panel's **Terminal** and **Run** views, **Ctrl+F** opens Find, as in VS Code's
terminal: Match Case (Alt+C), Match Whole Word (Alt+W), Regular Expression (Alt+R), the count
of matches in the scrollback, Enter and Shift+Enter (or the arrows) for the next and previous
match, and Escape to close. It has no Replace. Ctrl+F there no longer reaches the shell; the
Terminal module's own terminals keep it, and the key can be changed in Workspace Settings
(Terminal → Find).

A click on a file in the Explorer shows it and keeps the focus on the row, so **F2**, Delete and the
clipboard keys act on it; a double click or Enter goes to the editor. The Explorer's menu has **Reveal in
File Manager** (the folder, or a file's folder, in a floating File Manager), **Open in Integrated
Terminal** (a new terminal of the bottom panel started there), **Copy Path** and **Copy Relative
Path**. Cut files look faded and **Escape** calls off a cut.

**Search** works like VS Code's: the arrow beside the box shows **Replace**, the box has Match Case,
Whole Word, Regular Expression and **Search Files Ignored by Git**, and results fold by file.

**Source Control** has a Refresh button and asks Git each time it opens. Ctrl+click, Shift+click and
Shift+arrows mark several files (Ctrl+A marks all); the buttons and the right-click menu of a marked
file act on all of them. The **Graph** section below shows the history of every branch and tag. A
click on a commit lists the files it changed; a click on a file compares it with the commit's parent
in a read-only tab among the code editors. The person button in the Graph's bar shows or hides the
authors.

The code editor marks lines that differ from Git's staged text beside the line numbers: green for
added, blue for changed, a red mark where lines were deleted; a click opens the comparison. The
**minimap** at its right shows the code as faint lines, the same changes as colored bands and the
lines with errors as red bands with a solid right edge. A click brings that line to the middle and a
drag then moves the slider, as in VS Code. Settings → IDE → Editor turns it off and sets its width
and scale (1×–3×); the scrollbar lies right of it. The IDE status bar shows the cursor's line and
column. A folded block whose `}` stands alone on its line shows on one line, `void f() {…}`;
one whose `}` is followed by code keeps that line, so folding the `if` of `} else {` leaves
the `else` in view. The Problems view folds a file's problems under its row, and
the Testing view indents a suite's tests under it. Definitions, search results and Find matches land in the
middle of the view; Undo, Redo, Back and Forward (Alt+←/→) bring a place that is off screen to
the middle too and leave one on screen where it is, as in VS Code. In an `#include`, choosing a
folder from the completions (clangd lists folders such as `boost/` beside the headers) lists
what is in it next. Right-click also has **Cut**, **Copy** and **Paste**.

A Markdown file shows **Source**, **Split** and **Preview** buttons, in the Code Editor's bar and the
Text Editor's status bar; a Markdown file opens as its preview, and **Ctrl+Shift+V** steps through
them. Code blocks marked `mermaid`, `plantuml` (or `puml`) or `svg`, and an `<svg>` in the text, show as
pictures (with the reason when one cannot be drawn). Click a picture, or its **Enlarge** button, to
show it over the whole window: **Ctrl+wheel** zooms, dragging
moves it, a double click fits it again and **Escape** closes it; **Copy** and **Save As…** are at its
top right. Local pictures open the same way, in the Agent's answers and your messages to it too. PlantUML needs Java and the `plantuml.jar`
chosen in Settings → Diagrams. The preview follows unsaved text and
shows a README's HTML layout (centered pictures, tables, captions). A link to a heading scrolls to it,
a link to a local file opens that file (as code in the IDE), and local pictures show; web links and
pictures stay text, since Mozaik is offline. A link never starts another application: open a file that
is not text from the File Manager.

**Preferences: C++ Highlight Theme** (or Settings → IDE → C/C++) chooses colors for C and C++ apart
from the color theme: VS Code's, Visual Studio's, One or Monokai, each following whether the color
theme is dark or light. With clangd they also tell classes, parameters, enumerators and macros apart.

In Settings → IDE → C/C++, **Compiler warnings** (default `-Wall -Wextra`) are added for clangd
and clang-tidy, so an unused variable is reported without changing your build. **Checks without a
.clang-tidy** are what clang-tidy checks in a project with no `.clang-tidy` of its own. While you edit,
clangd reads only a project's own file, so turn on **Analyze on save** to see these checks as you work.

**IDE: Open in Agent…** in the command palette opens the project's folder in the [Agent](#agent) with
Claude Code, Codex or OpenCode. Terminals in the IDE run these programs' own interfaces too.

## Rust

Rust files (`.rs`) get rust-analyzer: completion, hover, problems while typing, inlay hints
(types and parameter names), go to definition, references, rename, formatting with rustfmt
and Outline. A Rust file's context menu (and the palette) adds **Expand Macro Recursively**,
**Locate Parent Module**, **Open Cargo.toml**, **Join Lines**, **Reload Workspace** and
**Rebuild Build Dependencies**. rust-analyzer comes from rustup (`rustup component add
rust-analyzer`, the official installation) or the program chosen in Workspace Settings →
IDE → Rust; `rustup update` updates it with Rust.

A folder with a `Cargo.toml` shows Cargo in the status bar: the profile (dev or release),
**Build**, the build target, **▶ Run**, **⛭ Debug** and the run target. The `Cargo:` palette
commands also check, run Clippy, clean and cancel. Build output is in Output → Cargo, its
errors and warnings in Problems. Run's arguments and working folder are in Project
Settings. Workspace Settings → IDE → Rust sets check on save (cargo check or Clippy), build
scripts and procedural macros (they run project code), inlay hints, building before Run,
offline builds and parallel jobs.

Debug uses LLDB for programs built with Rust's MSVC toolchain (Windows' default) and GDB
or LLDB otherwise, with Rust's pretty-printers when the debugger has Python.

## CMake

**CMake** projects (a `CMakeLists.txt` in the project, or in the folder named in Project
Settings) get CMake in the status bar and the command palette (`CMake: …`), after VS Code's
CMake Tools. Choose a kit (Visual Studio, MinGW GCC, Clang, clang-cl, GCC — found on this
system) and a variant, or presets when the project has `CMakePresets.json`. Configure only
runs when you ask; its targets then become build and run targets. Build and Clean show
their output in the bottom panel's **Output**, compiler errors also in **Problems**; Run
builds the run target and starts it in the panel's **Run** view (arguments and working
folder in Project Settings). The compilation database goes to clangd. The CMake program,
generator, build folder, parallel jobs and kits are in Workspace Settings → IDE → CMake. In an empty
project folder, **CMake: New Project in Empty Folder** (or **New CMake Project** in the
sidebar's `⋯` menu) writes a `CMakeLists.txt` and a `main.cpp` it builds as an executable;
hidden entries such as `.git` may already be there, nothing is ever replaced.

Workspace Settings → IDE → **Features** turns the IDE's features on and off, as extensions
are in VS Code: C/C++ Language Server (clangd), Rust Language Server (rust-analyzer), Source
Control (Git), CMake, Cargo, Run and Debug, Testing,
Coverage, Code Analysis (clang-tidy), SonarQube, and TODOs. A
feature that is off leaves the sidebar,
status bar, bottom panel, palette and menus, and starts no process; Run and Debug and Testing
need CMake.

## Run and Debug

**Run and Debug** (the sidebar's bug icon, the status bar's ⛭, `Debug: …` or **CMake: Debug** in
the palette)
debugs the CMake run target with GDB (14 or newer, with Python — MinGW and Linux GDBs are) or
LLVM's `lldb-dap`, whichever suits the compiler and is installed; **Select Debugger…** picks
another or a program on disk. Start Debugging builds the target first (it never configures).
Click left of a line number for a breakpoint; right-click there for conditions, hit counts
("from the Nth hit") and logpoints. While paused, the view shows Variables (STL containers
through the debugger's pretty-printers), Watch, Call Stack and Breakpoints, the paused line is
highlighted, hovering a name (or a selection) shows its value in place of the language
server's hover, a double-click sets a value, and the floating toolbar continues, steps,
restarts or stops. VS Code's keys work too: F5 starts or continues, F6 pauses, F10 steps over,
F11 into, Shift+F11 out, Shift+F5 stops, Ctrl+Shift+F5 restarts and F9 toggles a breakpoint
(not inside a terminal, File Manager or drawing). Drag the toolbar by its grip to move it;
double-click the grip to put it back. A local the debugger cannot read yet (one not constructed
at that line) shows its reason instead of hiding the other locals. The program's output appears in the bottom panel's
**Debug: <target>** view; the **Debug Console** has the debugger's messages, logpoints and
evaluates expressions. The ⚙ button edits the target's arguments, working folder and
environment in `.mozaik/debug.json`, a file meant to be shared through Git (no secrets);
breakpoints and watches stay in Mozaik's own data. Programs built with MSVC cannot be debugged
(they still build), the debugged program gets no keyboard input, and debuggers are never
downloaded.

## Testing

**Testing** (the sidebar's flask icon or `Test: …` in the palette) lists the tests CTest
knows in the configured build folder (`add_test`, GoogleTest's `gtest_discover_tests`) by
GoogleTest suite (a `TEST_F`'s fixture) as soon as it is shown; ↻ looks again. A test, a
suite or all of them run with ▶ after their program is built (when "Build the target before
Run" is set), with ✓, a red ✗ and a grey ⊘ (skipped) results and a failed test's output under the
list (all of CTest's output in **Output → Tests**). The bug button debugs one test alone:
its program with the arguments that select it. Double-click a test to open its `TEST` line.
Ctrl+click and Shift+click mark several suites and tests (Ctrl+A all; a plain click on a
suite also opens or folds it, and → / ← do from the keyboard); ▶ on a marked row, or the
counted ▶ in the bar, runs them all, a marked suite's tests all. **Collapse All** in the bar
folds every suite. Tests run only when you ask.

## Coverage

**Coverage** (the pie icon, or `Coverage: …` in the palette) shows an LCOV (`.info`) or
Cobertura (`.xml`) report that a coverage build wrote, for example a CMake target running
gcovr or llvm-cov: line, function and branch totals, then the report's files by folder with
their line coverage. Pick the report once with **Open Coverage Report…**; it is read again
whenever the file changes, and files changed after the report are marked ●. A file opens as
a read-only tab beside the code with covered lines green, partly covered ones (branches
left) yellow, uncovered ones red and hit counts in the gutter; ↑/↓ jump between uncovered
lines and **Open in Editor** opens the line in its code tab. Mozaik runs no coverage tool.

## SonarQube

**SonarQube** (the sidebar's arcs icon) shows the issues of the analysis your CI made on a SonarQube
server. Enter the server address, project key and a user token (My Account → Security on the server);
the address and key come from `sonar-project.properties` when it has them. The token is kept in
`credentials.json` in Mozaik's config folder (`%APPDATA%dev.mozaik.desktop` on Windows,
`~/.config/dev.mozaik.desktop` on Linux), never in the project. Mozaik picks the analysis of the current branch's merge request, else the branch, else the
main branch (**Main branch** forces it), and shows the Quality Gate and issues in the view, in
**Problems** and in the code. While you edit, issues move with their lines; one whose lines you changed
waits under **Changed, awaiting CI**, because only the next analysis can say it is fixed. After CI
analyzes again, **Refresh** says how many were fixed and how many are new. Mozaik only reads from the
server, only on Connect and Refresh, sends no code and runs no scanner.

## Your files are safe

UTF-8, BOM and LF/CRLF are preserved. Unsupported/binary/mixed-ending files are rejected
with a message; files above 64 MiB are rejected for allocation safety. Large text uses
a measured lightweight editor mode. Recovery checkpoints are local and never autosave
the original file. After an unexpected process exit, recoverable documents are offered
without restoring the previous layout.
