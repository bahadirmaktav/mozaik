# Native checks: Mermaid, Notes and the workspace key

## V0.6 qualification

Run on Windows 10/11 and both Wayland environments with the installed package, once with the
network disconnected. Note the keyboard layout (include Turkish Q) and whether the keyboard
has a Right Ctrl key.

46. Workspace key: Right Ctrl+K opens the launcher from a Text Editor, Terminal, File Manager,
    Tasks, Excalidraw, Mermaid and Notes panel; Escape returns focus where it was. Right
    Ctrl+arrows move focus to the neighbouring panel only. In a terminal, Right Ctrl+K and Right
    Ctrl+arrows send nothing to the shell (check with `cat -v` / `showkey -a`), while Right
    Ctrl+C still interrupts. Left Ctrl+K reaches the module (Excalidraw link dialog; nothing in
    the launcher). Left Ctrl+Z/Y, Left Ctrl+arrows and Excalidraw tool keys work as before.
47. Held state: hold Right Ctrl and Alt+Tab away, release, come back; arrows move the caret and
    a panel header needs Ctrl+Shift again. Drag a panel by its header with Ctrl+Shift, releasing
    the keys mid-drag. Repeat after locking the screen.
48. Settings: choose Left Ctrl and Left Alt in turn (warnings shown, Right Alt unavailable),
    restart: the choice is kept and the old key no longer acts. With Left Ctrl selected and a
    Turkish layout, type `@ € { [ ] } \ |` with AltGr in the Text Editor, Notes and Excalidraw
    text: characters appear and no workspace command runs. An older `modifier.json` containing
    `"Alt"` loads as Left Alt.
49. Mermaid files: new diagram shows the example without a dialog; Ctrl+S shows the native
    dialog filtered to `.mmd`/`.mermaid`; save as `flow` writes `flow.mmd`; edits autosave after
    pauses; Ctrl+Shift+S moves to a new file and the old file stops changing. Open via the ⋯
    menu, Ctrl+O, File Manager double-click, a pin and an OS drop; opening again (also from a
    second window) focuses the existing tab. A CRLF/BOM file keeps its bytes apart from edits; a
    binary `.mmd` is refused unchanged.
50. Mermaid conflicts and recovery: edit the file externally while clean (reloads) and dirty
    (Save As / Reload). Make it read-only (Not saved, Retry). Kill Mozaik with an unsaved
    Untitled diagram: the recovery bar offers it. Relaunch with saved diagrams open: the window
    is empty; the first Mermaid reopens them.
51. Mermaid rendering and export: flowchart, sequence, class, state, ER, gantt and a syntax
    error (text kept, last diagram dimmed). Export SVG and PNG with the network off; open both
    in other applications; the `.mmd` file is unchanged. Under the app CSP, inspect the console
    for blocked styles or images.
52. Notes: first launch shows one empty QuickNotes; create GitNotes and LinuxNotes, write long
    Markdown (headings, lists, fenced code, links) and switch quickly between notes while
    typing. Restart: content, titles and the dragged order are kept and no second QuickNotes
    appears. Delete asks first. Two windows: opening Notes in the second focuses the first.
    Kill Mozaik half a second after typing stops: the text is in `notes.json`. A damaged
    `notes.json` shows an error and stays byte-identical. IME composition and clipboard in the
    note editor and title.

## Open since 2026-12-18

- PlantUML with a real `plantuml.jar` and Java: never run, neither in Diagrams nor in a Markdown preview;
  only the process handling (pipes, errors, time limit) was tested, with system programs.
- In the desktop app: dragging notes and groups, the note's split view, and the same file actions
  in the Text Editor's folder (create, rename, drag, Trash).
