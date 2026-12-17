# Native release qualification

Run separately on Windows 10/11 x64 + WebView2, Hyprland + WebKitGTK 4.1, and Ubuntu
GNOME Wayland + WebKitGTK 4.1. Record OS/runtime versions, keyboard layout, scale factor,
compositor modifier bindings, package hash, observed result and any reproducer. Do not
mark a platform passed based on browser unit tests or a successful build alone.

1. Start installed package offline: empty dark workspace, no former layout. Start it again
   and use Ctrl+Alt+N: each window is empty and independent. Close one without affecting the other.
2. Add tabs/splits; reject a split below minimum without converting it to a tab. Resize via
   mouse and keyboard. Maximize/restore preserves ratios and the tab strip.
3. Hold the workspace key (Right Ctrl by default since V0.6), move focus with arrows and type
   in the focused editor after release. Switch to another app while it is down; return and
   confirm normal typing. Test AltGraph on a layout that uses it. Repeat with Left Ctrl and
   Left Alt; no OS-global hook should be needed.
4. Drag panel headers (tabs included) while holding Ctrl+Shift; release it before mouse release. Confirm center swap,
   four edge placements, tab center merge, tab edge detach (including own panel), reorder,
   invalid outside drop, and tree collapse when the last tab moves/closes.
5. Open UTF-8 LF and BOM+CRLF fixtures using the native picker and OS file drop. Drop at
   100% and high DPI scaling onto different panels; the target receives tabs. Open the same
   canonical path again: focus the existing instance. Exercise clipboard and IME composition.
6. Save, Save As, cancel picker, read-only directory/file and disk write failure: no silent
   modification or lost local edits. Save unchanged BOM+CRLF and byte-compare the result.
7. Edit then close a tab, a panel's last tab and the native window. Test Save/Discard/Cancel, picker
   cancellation and failed save. When editing continues during Save, newer edits must still
   require a decision. Only the closing window's documents should be involved.
8. Externally edit and atomically replace a clean file: auto-reload. Do it while dirty:
   preserve local edits, show conflict; Save As preserves them, Reload requires confirmation.
   Delete/rename the source: display an error and keep editor content. Repeat with two
   Mozaik windows/processes saving the same original revision: a stale save must fail.
9. Type continuously for several seconds, then terminate the test process unexpectedly.
   Restart: empty layout plus recoverable-content offer, not automatic restore. Recover,
   verify recent checkpoint text, Save As, close normally, restart and confirm no stale offer.
   Leave a second process alive: its checkpoints must not be offered as crashed content.
10. Open binary, invalid UTF-8, mixed-ending and >64 MiB files: explicit rejection, unchanged
    originals. Open ~1 MiB and ~4 MiB text: lightweight indicator, usable editing and undo;
    switch tabs and verify content. Test long lines as well as many short lines.
11. Disconnect networking before launch. All workspace, editor and file actions remain local.
    Inspect native process sockets separately from OS WebView runtime background behavior.
12. Record cold/warm startup, idle CPU/RSS (including webview children), 1/10/30 editors,
    drag/resize responsiveness and close/disposal changes. No arbitrary numeric pass threshold;
    investigate regressions and resource growth. Repeat installation/removal on a disposable
    machine; preserve user recovery data unless removal was explicitly requested.
13. Create local and JIRA tasks in the installed previous release, including labels, agent
    prompts and a schedule. Install the new release over it without removing app data: all
    tasks and schedules remain byte-valid and visible. Uninstall/reinstall without requesting
    user-data removal and repeat. Record the app data path and compare `tasks.json`.

## V0.2 terminal qualification

Run on Windows 10/11 (PowerShell 7, Windows PowerShell, CMD, Git Bash if installed) and on
both Wayland environments (Bash, Zsh, Fish where installed). Record shell versions too.

13. First launch with no shell setting: Settings shows detected shells and the system default.
    A new terminal starts that shell in the home directory (`pwd` / `Get-Location`). Choose
    another shell; only terminals opened afterwards use it. Uninstall/rename the chosen
    shell (or edit `shell.json` in the app config directory): a new terminal shows the
    missing-shell error and its one-off system-default start, never a silent substitution.
14. Interactive use: `cd`, `git status`, history (arrows), line editing, Tab completion,
    colors (`ls --color`, `Get-ChildItem`), Unicode/emoji/CJK output and IME input. Run
    `vim` and `htop` on Linux and an interactive console program on Windows; resize the
    panel while they run and confirm their layout follows.
15. Ctrl+C interrupts a running `ping`/`sleep`; with a selection it copies instead.
    Ctrl+Shift+C, Ctrl+Shift+V and (Windows) Ctrl+V; confirm Ctrl+Shift+V on WebKitGTK and a
    multi-line paste with bracketed paste. Scroll back through long output with the wheel.
16. Two terminals hold different state (`cd` and a variable in one, not visible in the
    other). Move a running terminal tab to another panel, to an edge split and back while
    `ping` runs: same PID (`echo $$` / `$PID`), no restart, output continues.
17. Exit the shell (`exit 2`): the tab reads `(exited)` and the code is shown; nothing
    restarts. Close a terminal tab while a child runs (`sleep 1000`, `ping -t`): check with
    `ps`/Task Manager that the shell and child are gone. Close the window and quit Mozaik
    with several terminals open: no shell, child, conhost/OpenConsole or PTY leaks.
18. Stress: `yes | head -c 200M`, `cat` of a large file, `Get-ChildItem -Recurse C:\` —
    the UI stays responsive, output order holds, Ctrl+C interrupts, memory stays bounded.
    Open and close ~50 terminals rapidly and compare process/handle counts before/after.
    Hide a busy terminal behind another tab, return, and confirm output was not lost
    beyond the 5,000-line scrollback.

## V0.3 File Manager qualification

Run on Windows 10/11 (NTFS system drive plus a USB/exFAT drive and, if available, a
network share) and on at least one Linux desktop per required environment (record
distribution, desktop, file systems and mount points). Do not generalize one distribution's
Trash or opener behavior to all of Linux.

19. A new File Manager opens in home; a second one is independent (navigate one, Back stays
    disabled in the other). Back/Forward/Up, breadcrumb clicks, Ctrl+L with Enter/Escape,
    `~`, `D:` and `\\server\share` (Windows) or `/mnt/...` (Linux). Unreadable folders
    (`/root`, `C:\System Volume Information`) show an error and keep the current listing.
    Move the panel and switch tabs: location, history, sort and selection remain.
20. Open a folder with 50,000+ entries and a slow/USB drive: the UI stays responsive while
    loading, scrolling is smooth, Ctrl+A/filter/sort remain fast. Navigate away while a slow
    folder loads: the newer folder wins. Record memory and listing time.
21. Hidden files: dotfiles on Linux, Hidden-attribute files on Windows (and dotfiles stay
    visible on Windows). Toggle in one window: other panels and windows follow; restart and
    confirm the preference persisted.
22. Links: Linux symlinks to files/folders, a broken link and a two-link loop; Windows
    symbolic links and junctions (`mklink /D`, `mklink /J`). Each is marked, navigable/openable
    when valid, and broken/looping ones neither crash nor hang. Copy a folder containing links:
    links are recreated (Windows: confirm the Developer Mode message when unprivileged).
23. Double-click/Enter opens files in the OS default application (text, image, PDF, a name
    with spaces, `&`, `%`, quotes, a leading dash, Unicode). `.exe/.bat/.ps1/.lnk/.desktop/.sh`
    are refused with the Terminal hint. Linux: verify with `xdg-open` on GNOME and KDE/Hyprland.
24. Create, rename (including a case-only rename on Windows), copy, cut/paste and drag-move
    files and folders. Paste into an existing name: Skip, Keep Both ("name (2)"), Replace
    (the old item appears in the Trash/Recycle Bin), and "apply to remaining" with several
    conflicts. Windows reserved names, trailing dots and `CON` are rejected.
25. Move across volumes (NTFS→exFAT, `/home`→USB): the destination is complete before the
    source disappears. Pull the USB drive or fill it during a large copy: the source stays
    intact, the staging `.mozaik-*.partial` item is removed or reported. Cancel a large copy.
26. Delete sends items to the Recycle Bin/Trash and they can be restored with their names and
    (Linux) deletion dates. On a drive or share without a Recycle Bin, Delete must fail with
    an explanation, never delete permanently. Shift+Delete asks first; Cancel keeps the item.
    Try to delete/move home, `C:\`, `/` and `C:\Windows`: refused.
27. External changes (create/rename/delete in Explorer, a terminal or `touch`) appear without
    Refresh, including bursts (`git checkout`, extracting an archive). Delete the displayed
    folder externally: the panel moves to its parent with a notice.
28. Pins: pin files and folders from both panels and both windows; reorder; restart Mozaik:
    same pins in the same order. Delete a pinned target externally: it shows "Missing" and can
    be unpinned. Activate a pinned folder (navigates) and file (default app).
29. Keyboard: Ctrl+C/X/V, F2, Delete, Shift+Delete, Enter, Ctrl+A, Escape, Backspace,
    Shift+F10/Menu key, F5, arrows/Home/End/PageUp/PageDown with Shift. None of them act
    while typing in the filter or path field or in dialogs.
30. Close File Manager tabs and windows during and after watching: watcher handles return to
    their baseline (Windows handle count, Linux `inotify` watches in `/proc/<pid>/fdinfo`).

## V0.4 Tasks qualification

Run on Windows 10/11 and both Wayland environments with the installed package. Record the
app data directory used and keep a copy of `tasks.json` before destructive file tests.

31. First launch: Tasks shows "No tasks yet"; `tasks.json` does not exist until the first
    change, then contains the Inbox. Open Tasks again from the launcher: the existing panel is
    focused. Open a second window (Ctrl+Alt+N) and open Tasks there: the first window comes to
    the front with its panel focused, also when it was minimized. Close the panel, open it in
    the second window. Move and resize the panel; reject a split below its minimum.
32. Lists: create, rename (including a case-only rename), reject duplicates in other cases,
    empty names, "Inbox" and "All Lists"; delete a list with tasks and confirm they appear in
    the Inbox; delete the selected list and land on the Inbox. Restart: the last selected list
    is shown, in list view, with Done collapsed.
33. Quick add with Enter/Escape in every section and in All Lists (the list selector defaults
    to the Inbox); IME composition in titles and descriptions must not commit early. Edit
    title, list, status, priority and a long Markdown description; restart and compare.
34. Drag within a section, across sections, onto an empty and a collapsed section, in All
    Lists and in a single list (other lists' tasks keep their places), at 100% and high-DPI
    scaling. Escape mid-drag and drop outside: nothing changes. Ctrl+Up/Down and Delete on a
    focused row; Delete inside the title, the Markdown editor and dialogs never deletes.
35. Preview: Markdown with HTML, `<script>`, `javascript:` links and remote images renders as
    text; no network request is made (check with the network disconnected).
36. File faults: make `tasks.json` read-only (and on Linux a read-only directory); edits show
    "Not saved", the tab is modified, closing asks Save/Discard/Cancel; restore permissions and
    Retry. Replace the file with invalid JSON, `"schemaVersion": 2`, and a task with an unknown
    list: the first two are reported and left byte-identical; the third shows the task in the
    Inbox. Kill Mozaik repeatedly while dragging and typing: `tasks.json` always parses.
37. Two Mozaik processes editing tasks at once: no lost or interleaved writes (each change
    re-reads the file); the other process shows the change after it regains focus.

## V0.5 Excalidraw qualification

Run on Windows 10/11 and both Wayland environments with the installed package, once with the
network disconnected. Keep copies of the drawings used for file-fault tests.

38. New drawing: Excalidraw from the launcher opens `Untitled` with no dialog; a second one is
    `Untitled 2`. Ctrl+S shows the native Save dialog filtered to `.excalidraw`; cancel keeps
    the drawing; save as `plan` (no extension) writes `plan.excalidraw`, and the tab is renamed.
    Saving onto a file that another drawing (also in another window) shows is refused.
39. Autosave: draw, drag continuously for several seconds, add text and an image; the file is
    written after pauses, never during the drag, and always parses. Ctrl+Shift+S moves the
    drawing to a new file; later edits go there. Kill Mozaik during rapid edits: the file is
    either the previous or the new version, never truncated.
40. Open: Excalidraw menu Open…, Ctrl+O in a drawing, File Manager double-click, a pinned
    drawing and an OS drop of a `.excalidraw` file open it; opening it again (also from a second
    window) focuses the existing tab or window. A damaged, foreign (`.excalidrawlib` renamed)
    or inaccessible file shows an error and stays byte-identical.
41. Images: insert with the image tool, paste from the clipboard and drop png/jpeg/svg/gif
    files from the OS onto the canvas at different points; save, close, reopen: all images
    show. Dropping a text file onto a drawing opens it in the Text Editor.
42. Conflicts: edit the open file externally while the drawing is clean (it reloads) and
    while it has unsaved edits (Save As / Reload; nothing overwrites the external version).
    Make the file read-only: "Not saved" with Retry; restore permissions and Retry.
43. Export: Excalidraw's export dialog → PNG and SVG (with and without background, dark mode
    and embedded scene) show native Save dialogs; the files open in other applications; the
    `.excalidraw` file, its tab name and saved state are unchanged. Export with CJK text works
    offline. Library export saves `.excalidrawlib`.
44. Sessions: with saved drawings open in two windows, close the second window, then the
    first; relaunch: the window is empty. Open Excalidraw: the first window's drawings reopen
    as tabs; a second Excalidraw is a new `Untitled`. Kill Mozaik with an unsaved `Untitled`
    drawing: after relaunch the recovery bar offers it, Recover restores the scene as a new
    unsaved drawing, Discard removes it. Closing with Discard leaves nothing to recover.
45. Keyboard and focus: Excalidraw shortcuts (tools, Ctrl+Z/Y, Ctrl+D, Ctrl+K link, Ctrl+F
    search, ?, Escape) act only in the focused drawing; with a Text Editor, Terminal, File
    Manager or Tasks focused they never reach a drawing. Ctrl+N/W, Ctrl+Alt+N and modifier+arrow
    focus still work from a drawing. IME composition in Excalidraw text. With Left Alt as the
    workspace key, note Excalidraw's Alt gestures (Alt+drag duplicate) and the WM.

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

## V0.7 IDE qualification

Run on Windows 10/11 and both Wayland environments with the installed package. Use a CMake
C++ project with `compile_commands.json` (for example `cmake -DCMAKE_EXPORT_COMPILE_COMMANDS=ON`)
inside a Git repository, plus one folder without Git. Note the clangd version.

53. Project: launcher → IDE Project → Open Folder… shows the native folder picker. The tree
    lists folders first, hides `.git`, shows the branch and colours modified/untracked files;
    `git status` output matches. Create a file and a folder, rename a file that is open (the tab
    follows and still saves), drag a file into a folder, Trash a file after confirming. No
    console window flashes on Windows.
54. Editor: syntax colours for C++, CMake, Python and JSON; folding, bracket matching,
    auto-indent, Ctrl+D / Ctrl+click / Alt+drag multiple cursors; Ctrl+F replace in the file;
    Ctrl+G. Type Turkish AltGr characters (`@ { [ ] } \ |`): they appear. IME composition and
    clipboard work. Open a second file to the side.
55. clangd: with clangd on `PATH` the status reaches "clangd ready" only after a C/C++ file is
    opened. Check completion, hover, signature help, F12 into a header of the project and of the
    standard library, Back/Forward, Shift+F12 references, Go to Implementation on a virtual
    method, a quick fix (missing include or typo), F2 rename across several files (closed files
    are listed before they are written; `git diff` shows exactly the rename), Format Document
    with a `.clang-format`, format on save, Problems click-through, and the Outline.
56. Server lifecycle: close the project panel and the window — no clangd process remains
    (Task Manager / `pgrep clangd`). Kill clangd: the status shows the failure with its log
    lines; Restart server recovers. Rename the clangd program away: "not found", editing still
    works; Choose program… picks it in a native dialog and survives a restart of Mozaik.
57. Search: Go to file in a large repository; project search with match case, whole word and a
    regular expression; Replace All in a mix of open and closed files, then edit a closed file
    externally between search and replace: that file is reported and unchanged. CRLF and BOM
    files keep their bytes apart from the replacement.
58. Git and safety: Open Changes for a modified and an untracked file; switch branches in a
    terminal — branch and colours update on focus. Edit an open file externally while clean
    (reloads) and dirty (conflict). Close a dirty code tab and the window (Save / Discard /
    Cancel). Kill Mozaik with unsaved code: recovery offers it. Project settings stay out of
    the repository (`ide-projects.json` in the app config directory).
59. Top bar and sidebar: the window still drags and double-click maximizes on the open strip on
    both sides of the command control, which does neither; clicking it opens the palette under
    it, Escape returns focus to the editor or terminal, and Close Tab / Save act on that tool.
    It and the Windows taskbar/window switcher title show the IDE project name, an opened layout
    template's name in a non-IDE window, or Mozaik. The sidebar icons switch Explorer and Search
    with keyboard and pointer.
60. IDE as one module: the launcher shows only IDE; it opens the sidebar and the bottom panel;
    the first file opens above the panel and the panel never spans the sidebar. The Terminal
    view starts the default shell in the project folder (also a folder with spaces or non-ASCII
    characters, and a Windows `\\?\` path), keeps running while Problems is shown, ends when the
    panel or window closes, and Restart Terminal works after `exit`. The status bar branch and
    counts follow the project.
61. Docked IDE: the IDE opens with sidebar, empty code editor, bottom panel and a status bar
    under all of them; minimizing leaves the 40 px activity bar and the 30 px panel bar and
    restoring brings the previous sizes back; Ctrl+W on any part closes the whole IDE. A second
    Mozaik start reopens the last folder in the first IDE. Ignored folders (`build/`,
    `node_modules/`) are dimmed; Source Control lists changes and opens comparisons.
62. Shortcuts and window: in a C++ file Ctrl+click and Alt+O open the definition and header,
    Ctrl+L grows the selection, Ctrl+Alt+Up/Down add cursors (also on a layout with AltGr; no
    graphics-driver hotkey takes them). Rebind a shortcut, restart, and check it is kept and
    that a second window follows at once. Window opacity at 50 % shows the desktop through the
    window on WebView2, GNOME Wayland and Hyprland, with dialogs opaque. Right-click in an
    editor shows no WebView menu. Saving leaves no `.mozaik-*.lock` in the folder.
63. CMake with kits: in a CMake project nothing runs until Configure; Configure asks for a
    kit; with MSVC (Ninja and the Visual Studio generator), MinGW GCC, Clang and clang-cl it
    configures into separate build folders, lists targets, builds the chosen target, shows
    compiler errors in Output and Problems (clicking opens the line), cleans, and Cancel
    during a long build leaves no compiler processes. Settings → IDE: generator, build folder,
    parallel jobs and Scan for kits apply. On GNOME Wayland and Hyprland: GCC and Clang.
64. CMake presets and run: a project with `CMakePresets.json` (Ninja + cl, so the Visual
    Studio environment is needed) lists only visible presets, configures with `--preset` and
    builds with build presets. Run builds the run target and starts it in the Run view with
    its arguments and working folder; input works, Stop ends it, Run Again restarts it.
    After configure clangd uses the compilation database (no missing STL or Windows SDK
    headers with MSVC; system headers with MinGW through `--query-driver`).
65. Palette and settings: the top command control and Ctrl+Shift+P open commands, Ctrl+P files
    of the IDE project, Ctrl+Shift+O symbols (`@`); in a drawing Ctrl+Shift+P is Excalidraw's;
    Ctrl+P never prints. Workspace Settings: search finds shortcuts and settings of every
    tab, sections fold, nothing applies before Save, Cancel with changes asks, Reset to
    Default resets the shown tab, the default shell and CMake values apply after Save.
66. Source Control on a real repository: Staged Changes and Changes match `git status`;
    stage, unstage (also before the first commit) and discard (tracked files get the staged
    text; untracked ones are in the Trash) work for single files and the group buttons; the
    activity bar count follows; a change opens as a tab with syntax colours and red/green
    lines; folders above changes are coloured. Bottom panel: + and ⌄ start terminals with the
    default and a chosen shell (PowerShell, cmd, Git Bash; bash/zsh on Linux), the list
    switches between them and × ends one. A failed Go to Definition shows in Output → IDE and
    the status bar, with no notice over the workspace. Ctrl+hover underlines a symbol.
67. Window without a title bar: the strip above the panels moves the window and double-click
    maximizes/restores; the edges resize; Win+Down (or the compositor) minimizes. Right
    Ctrl+E closes the window, asking for unsaved work; Right Ctrl+C closes the focused panel,
    and on an IDE part (code editor included) asks before closing the whole IDE. Closing the
    last code tab of an open IDE leaves an empty editor without a close button. Turn off Show
    the top bar: the strip is gone in every window, the panels reach the top, Ctrl+Shift+P
    still opens the palette and View: Toggle Top Bar brings it back; on Windows Win+arrows
    move the window, on Hyprland the compositor tiles it, and the choice survives a restart.
68. Editable comparison on a real repository: typing in the current side opens the file's
    code tab behind it marked modified; Ctrl+S on the comparison saves the file; an arrow
    reverts one change; closing the code tab with edits asks; the comparison follows edits
    made in the code tab.

## V0.8 debugging qualification

69. Windows MinGW GCC + GDB: in a configured CMake project, a breakpoint in the gutter, then
    Start Debugging builds the run target (Output → CMake) and pauses there; the paused line
    and arrow show; Variables lists locals with `std::vector`/`std::map`/`std::string` readable
    (libstdc++ pretty-printers); a large vector pages with Show more without freezing; Watch,
    Debug Hover and the Debug Console evaluate; Set Value changes a local; Step Over/Into/Out,
    Continue, Pause (in a loop), Restart (builds again) and Stop work; the program's output is in
    `Debug: <target>`.
70. Breakpoint kinds on GDB: conditional, hit count (stops from the Nth hit), logpoint (prints
    in the Debug Console without pausing); an unbindable line shows the adapter's message;
    breakpoints and watches are back after reopening Mozaik; disabling all and Deactivate work.
71. Windows Clang + lldb-dap, Linux GCC + GDB and Linux Clang + lldb-dap: the same flow as 69
    on GNOME Wayland and Hyprland; on Linux check that GDB does not try debuginfod.
72. Failures: a failed build starts no session; an MSVC kit says MSVC debugging is not
    supported and builds nothing; no debugger installed explains and Select Debugger… picks a
    program in a native dialog; killing the adapter process ends the session with a message;
    a crash (null dereference) pauses on the signal with the Call Stack; Debug while debugging
    asks to stop first; a second window cannot start another session.
73. `.mozaik/debug.json`: the ⚙ dialog writes args/cwd/env for a target, the program receives
    them (also `${workspaceFolder}`), a hand-made syntax error is reported and never
    overwritten, and editing the file in the Code Editor with unsaved changes blocks the dialog.
74. Sixth V0.7 review in the desktop app: dragging the edges between Explorer and Outline and
    between the Run and Debug sections; folded sections and heights kept across views;
    Alt+Left/Right in WebView2 and WebKitGTK (never the WebView's own history); Ctrl+D; Ctrl+`
    on a US and a Turkish Q layout, also while the terminal has focus; the jump highlight after
    F12 into another file; TODOs on a real repository (gitignored files left out, a saved edit
    refreshes the list, custom tags from Workspace Settings colored in the editor); the
    program's output in the Debug Console with GDB; the keyboard button's menu in the status
    line.
75. Seventh V0.7 review in the desktop app: Ctrl+Shift+I, Ctrl+Shift+, (on a US and a
    Turkish Q layout, where the comma key types `;` with Shift), Ctrl+Shift+C and
    Ctrl+Shift+E from every module; WebView2 must not open its DevTools or another browser
    action for them; in a drawing Ctrl+Shift+, and Ctrl+Shift+E stay Excalidraw's; in a
    terminal Ctrl+Shift+C copies; a panel moves only while Ctrl+Shift is held; the palette
    lists Add to Workspace: <tool> and the commands of the open modules, focused first; the
    breakpoint gutter keeps its width while scrolling with the mouse wheel; clangd's hover
    . Eighth V0.7 review in the desktop app: Ctrl+Shift+Enter in the launcher and on a
    palette Add command opens a floating panel; it moves, resizes, comes to the front, takes a
    dragged tab and docks back, also with a terminal, a drawing and a code editor inside;
    Text Editor word wrap and its status bar; the opacity slider in 1 % steps; the Testing
    view on debug-playground with MinGW GCC: Find Tests lists basic_tests and fixture_tests
    by suite, running a test, a suite and all builds first and shows results (the disabled
    test ⊘), a failing test's output, debugging StockedInventory.CountsTags with GDB stops at
    its breakpoint, double-click opens the TEST_F line; the same with an MSVC and a Linux
    kit.
76. Ninth review in the desktop app: the app starts as Mozaik with the new icon (taskbar,
    installer) and keeps the settings, tasks and notes of the former Tessera data folders;
    Left/Right between dialog buttons; showing the Testing view lists the tests by suite
    without Find Tests, a failure shows a red cross and a skip a grey one; a moved floating
    Excalidraw draws under the pointer (WebView2 and WebKitGTK); Ctrl+K Ctrl+C / Ctrl+K
    Ctrl+U in C++ files; debug-playground's `coverage` target with MinGW GCC and gcovr, its
    `coverage.info` (and `coverage.xml`) in the Coverage view, reloaded after a second
    run, a file's coloured lines, and a file edited after the report marked ●.
77. Tenth review in the desktop app: Command Prompt, PowerShell and Git Bash IDE terminals
    start in the project folder (PowerShell without a `Microsoft.PowerShell.Core\FileSystem::`
    prompt); two split terminals type and resize independently; the middle button closes a
    tab without WebView2 autoscroll; the tab menu, Split Right/Down and the `+` / double
    click new tab; the Text Editor's Ctrl+Alt+Up/Down with an AltGr layout; a Tasks card
    follows the pointer at 100% and 150% scaling and a drop outside the window changes
    nothing.
78. Eleventh review in the desktop app: the new icon in the taskbar, title of the installer
    and the status line; Ctrl+Shift+' opens Add to Workspace on US and Turkish Q layouts and
    its label shows the layout's key (`'`, İ); Ctrl+Shift+, opens settings on both; the
    palette's recent commands survive a restart and appear in a second window; terminal and
    File Manager start folders (and home when that folder was deleted); the IDE's empty code
    area and a double click on its tab bar. clang-tidy on Windows MinGW, Linux GCC and Linux
    Clang projects: live checks of a `.clang-tidy` in clangd, Run Current File and Run
    Entire Project with 1 and 4 parallel analyses, Cancel during a long run (no clang-tidy
    process left), the error without `compile_commands.json` and with a missing program, a
    Visual Studio kit's environment, Fix… and Apply Fixes in Current File (preview, apply,
    Ctrl+Z, refusal after an unsaved edit or a changed file), analysis on save, and turning
    the checks off restarting clangd without them. Measure a large CMake project's run time
    and memory.
79. Twelfth review in the desktop app: Ctrl+Alt+N and the palette's New Window open a usable
    second window on Windows (not white) and on Linux Wayland; the status line mark at 100%
    and 150% scaling; a Text Editor panel's + → Open File… and Open Folder… with the native
    dialogs, a folder's tree following files created, renamed and deleted outside Mozaik, and
    the folder closing with its panel. Notes: choosing the notes folder from the panel and in
    Settings, notes and groups created, renamed (also only in case on Windows), moved and
    moved to the Trash (Recycle Bin, never deleted), an edit in another editor reloading a
    clean note and offering Reload from Disk / Overwrite for a note with unsaved text, a
    missing notes folder, and the Notes panel claim across two windows.
80. Thirteenth review in the desktop app: editor groups (split, drag to an edge, resize the
    line, maximize, Close Panel) at 100% and 150% scaling; the Text Editor page (typing,
    closing the last tab with a folder open); highlighting of C++, Python, YAML and CMake files
    in the Text Editor; a File Manager double click on a text file, an image, a PDF and a
    binary file, and a drag onto a Text Editor; File Manager New file from the right-click
    menu; Notes' inline new note, new group and rename; Save, Open (with an unsaved file) and
    Delete Layout Template, a template shared between two windows, a template with Tasks open
    in another window, and `layouts.json` after a restart.
81. Fourteenth review in the desktop app: File Manager inline New file, New folder and F2
    rename (a name in use, Escape); Open in Terminal on a folder and on the folder shown, with
    and without a Terminal in the workspace (the shell starts in that folder); Open in IDE
    (New Window) on a folder (the new window opens its IDE there; a reload of that window
    starts empty); a Terminal panel's + with PowerShell, CMD and Git Bash; renaming a terminal
    tab; the tab look and the status bar path at 100% and 150% scaling.
82. Fifteenth review in the desktop app: an installed and a missing font in each module's
    Font field (the suggestion list, the not-found note); the General font with and without
    Use for all modules in a Text Editor, an IDE code editor and Output, a running terminal
    (it refits), File Manager, Tasks and Notes; a second window following the change; the
    terminal colors and a prompt's icons with a Nerd Font on PowerShell and Git Bash.
83. Sixteenth review in the desktop app: choosing the example PowerShell prompt in Settings →
    Terminal (the native dialog); a new Windows PowerShell and PowerShell 7 terminal, and the
    IDE's terminal, showing it after the profile (colors, `❯❯`, branch, venv); CMD and Git
    Bash unchanged; a missing or larger than 8 KiB file (the yellow line, the shell's own
    prompt); a CMake run target unaffected.
84. Review after v0.10.0 in the desktop app: Ctrl+Shift+M and the palette's Minimize Window
    minimize the window from every module (a terminal, a drawing, a code editor) on Windows
    and both Wayland sessions; the taskbar or dock brings it back with focus where it was.
    In a note's Edit page: Ctrl+D, Ctrl+L, Ctrl+Alt+Up/Down, Alt+click and Ctrl+F; Turkish
    Q AltGr characters (`@`, `#`, `{`) and IME input type normally; Reload from Disk and
    Overwrite after an outside change; the Notes font from Settings applies.

## Known implementation limits

- Non-UTF-8 encodings are rejected, not converted. Mixed line endings become one kind (the
  most used) when the user saves such a file in an editor.
- File replacement preserves permission bits, not all ACL/owner/extended metadata. Validate
  platform-specific expectations before treating this as a production-safe general editor.
- Cooperating Mozaik writers are locked. A non-cooperating external program can still
  race the final filesystem check/replace; no filesystem-level compare-and-swap is claimed.
- Per-second snapshots can lose the most recent interval/in-flight edit on process death.
- Parser measurements are Node-based. Native rendering/memory thresholds need target tests.
- Terminal processes that detach from their terminal (daemons, `nohup`, `start`) are not
  tracked and can outlive the tab. Windows has no Job Object containment.
- Terminal scrollback (5,000 lines) and backpressure thresholds are provisional, not measured.
- File Manager: names that are not valid Unicode are listed but cannot be acted on. Copy
  and move preserve permission bits and (where `std` allows) modification times, not owners,
  ACLs, extended attributes or alternate data streams. Cancellation takes effect between
  files, so one very large file finishes copying first. On Linux file systems without
  `RENAME_NOREPLACE` a narrow check-then-rename race remains. Items larger than the Windows
  Recycle Bin quota rely on the OS permanent-delete warning (not yet observed).
- The cut/copy clipboard is internal to one Mozaik window; it does not use the OS clipboard.
- Tasks: the single-panel rule is per process; a second Mozaik process can show its own
  Tasks panel (writes stay serialized by the file lock). List-name uniqueness uses
  `to_lowercase`, not full Unicode case folding. Orphaned temporary files from an interrupted
  save are left in the data directory.
- The Windows installer requires preinstalled WebView2. Since v0.13.0 the `Release` workflow
  also builds a Linux `.deb` and AppImage on Ubuntu 22.04 and runs the Rust tests there; the same
  build succeeded in WSL (Ubuntu 24.04), but the packages have not been installed or run on a
  Linux desktop, and that build is not a substitute for Wayland smoke. First steps there: start
  the AppImage and install the `.deb`; open each module; middle-click a tab while text is
  selected in another editor and see that nothing is pasted (WebKitGTK); connect SonarQube and
  find the token in `~/.config/dev.mozaik.desktop/credentials.json` with mode `0600`.
- Excalidraw: the library is not persisted between sessions and its "Browse libraries" web
  page is not opened. Web embeds and web links on elements are disabled offline. Excalidraw's
  internal HTML5 drags (library item onto the canvas) may be blocked on Windows by the native
  drop handler. Undo history is per session and is cleared when a clean drawing reloads after
  an external change. Changes made before the first input in a drawing (font measurement) are
  not saved until the drawing is edited. Drawings above 64 MiB (embedded images) are refused.
  The open-drawings list is per process; two Mozaik processes may each open the same file,
  and their saves then conflict instead of overwriting each other.
- Workspace key: physical left/right detection relies on `KeyboardEvent.code` from the WebView;
  it is browser-tested only. Keyboards without a Right Ctrl need another choice in Settings
  (`Ctrl+,` works with either Ctrl).
- Mermaid: diagram support is that of the pinned Mermaid 12.2.0; full UML coverage is not
  claimed. A diagram type that embeds HTML cannot be exported as PNG (SVG works). Undo history
  is cleared when a clean diagram reloads after an external change.
- Notes: one JSON document is rewritten on every save; a crash can lose up to the last 500 ms of
  typing. Like Tasks, the single-panel rule is per process.
- IDE: one root per project panel (multi-root is undecided). Quick open lists at most 50,000
  files; project search skips files over 4 MiB and stops at 5,000 matches, and matches within
  lines only. Regular expressions use Rust syntax (`${1}` before letters). Multi-file edits are
  applied file by file: a failure in one closed file is reported, the others stay changed.
  Edits that create, rename or delete files are refused. Explorer and Git refresh follow
  watched folders (the root, expanded folders and `.git`); deeper changes appear on focus or
  Refresh. clangd keeps its own background index (by default under `.cache/clangd` in the
  project). Language servers other than clangd, downloads and version management are not
  implemented. The Code Editor shares the Text Editor's large-document limits.
- Code analysis: findings of clang-tidy runs are listed in Problems, not drawn in the editor
  (clangd draws the live ones). The fixes file is read by a reader for LLVM's own YAML output,
  not a general YAML parser; when it cannot be read, findings come from the text output
  without fixes. A file is limited to 1000 findings. Parallelism is a fixed number of
  processes, not tuned to the machine; large-project limits are not measured. SonarLint is
  not implemented (decision 017).
- SonarQube (decision 028): issues come from the server's last analysis, never from a local
  one; at most 10 000 per refresh (the API's limit). Issues are matched by whole lines; one
  whose own lines changed waits as "Changed" until CI analyzes again. Without the analyzed
  commit in the local repository (for example a merged-results pipeline's merge commit) all
  issues are unmatched. Tested against a stand-in server modeled on SonarQube Cloud's
  responses, not against a SonarQube Server.

## After v0.11.0 ([026](decisions/026-ide-and-file-manager-requests.md))

1. Two windows (Ctrl+Alt+N): cut a file in one's File Manager, see it faded in the other's IDE
   Explorer, press Escape and see it return; cut again and paste in the other window. Repeat with
   a window of another process (`mozaik -ide <path>`), which sees the cut when it gets focus.
2. Open shortcuts made by Windows' File Explorer: to a folder, a text file, a PDF and a program, with
   and without non-English letters in the path. The program must not start. A shortcut to a network
   path reports that it is not on this computer, without a connection to that host.
3. Press F5 and Ctrl+R with an IDE open, in a code editor, a File Manager and a terminal: nothing
   reloads, the File Manager refreshes, and the shell receives them.
4. Copy Path, and the code menu's Cut, Copy and Paste: no permission prompt, correct text.
5. A folder with tens of thousands of items, through This PC and after making the panel larger: every
   row can be reached; the empty space under the last row has the folder's menu.
6. Minimap at 100% and 150% scale on a file of 50,000 lines: smooth scrolling and typing; change the
   color theme and the C++ theme while it shows. The scrollbar right of it follows a drag, a track
   press and the wheel; the app's other scrollbars follow the color theme (also on WebKitGTK). A
   line with a compiler error shows as a red band with a solid right edge, and leaves when fixed.
   A C++ file of about 6,000 lines in a real CMake project with live clang-tidy checks, changed
   against Git in many places: it opens without a freeze, and typing with the Problems view open
   stays smooth with thousands of problems (measured only in Edge so far, decision 026).
7. Source Control on a real repository with merges: the graph's lines, Load More Commits, and marks in
   the gutter that clear when the file is staged.

## After v0.12.0 ([027](decisions/027-ide-as-a-whole.md))

1. Press the Claude Code, Codex and OpenCode icons in a code panel's header, with each shell as the default
   (PowerShell with and without a prompt file, Command Prompt, Git Bash, Bash, Zsh, Fish): the agent
   starts in the project's folder, minimizing and restoring keeps its session and redraws at the
   right size, and with the program missing the shell's own message shows.
   While a Claude Code session prints, minimize the panel and open it again from the icon: the same
   session continues with what it printed meanwhile, at the panel's width. Add a second session
   with the icon on the panel and switch between the session tabs: each keeps its screen, resized
   correctly, and the count on the icon follows. With Command Prompt as the shell and a
   `claude.bat` that only echoes at the top of the project, the installed Claude Code starts, not
   the script.
2. Open an image and a PDF from the Explorer; change the image on disk while its tab shows.
3. Split one file into groups with clangd running: completion, hover and diagnostics in each view.
4. Drop a file from the OS onto a window with an IDE. Ctrl+wheel over a Mermaid preview and an image
   does not zoom the WebView.
5. Font sizes in Settings for each module, with several windows open; a terminal refits, a File
   Manager keeps its selection in view.

## SonarQube ([028](decisions/028-sonarqube.md))

1. Connect a project to a real SonarQube Server (the company's) from the SonarQube view, with
   `sonar-project.properties` filling in the address and key: a wrong token, a project the token
   cannot see and a wrong address each say so; an `https://` server whose certificate comes from
   a company CA the system trusts connects, one with an untrusted certificate is refused. Check the
   token in `credentials.json` in the app config folder, and that Disconnect removes it when
   no other project uses the server.
2. On a branch with a merge request that CI analyzed: the view shows that merge request, its
   commit and Quality Gate; on a branch without one, the branch or the main branch. Compare the
   issues with the server's web page for the same merge request.
3. Edit around and on issues, save, commit and switch branches: issues move, wait under Changed,
   and are placed again; with the analyzed commit not fetched the view asks for `git fetch`. Note
   whether CI uses a merged-results pipeline and what the view shows then.
4. Push, let CI analyze again and Refresh: the fixed and new counts match the server.
5. With networking disconnected and with no connection set, no request is made (check with a
   proxy or the firewall log); Output → SonarQube lists every request of a refresh.

## Markdown links and pictures ([029](decisions/029-markdown-links-and-themes.md))

1. Open a README with local pictures (PNG, SVG with a `<script>`), heading links and file links in
   a Text Editor and in an IDE: pictures show (the SVG's script does not run), headings scroll, a
   linked `.md` opens as a tab. In the Text Editor a link to a `.rdp`, `.docm` or `.iso` opens no
   application, only the notice.
2. On Windows, with a capture of SMB traffic (or a firewall log) running, preview a README with
   `<img src="\192.0.2.1\s\x.png">`, `//host/s/x.png` and `file://host/s/x.png`: no connection to
   port 445 is attempted.

## Starter CMake project and `mozaik -t` ([030](decisions/030-cmake-starter-and-command-line.md))

1. Open an empty folder (with only `.git`) in the IDE, run CMake: New Project in Empty Folder:
   `CMakeLists.txt` and `main.cpp` appear, `main.cpp` opens, the status bar shows CMake;
   configure, build and run print the greeting. In a folder with a file the command refuses.
2. With an IDE open, Add to Workspace: IDE with Ctrl+Shift+Enter: Open Folder… and a recent
   folder each open a new window with an IDE; the first window is unchanged.
3. `mozaik -i .`, `mozaik --ide .` and `mozaik -ide .` each open an IDE on the folder.
4. In a Terminal panel, `mozaik -t notes.txt` opens a Text Editor tab in that panel; in the IDE
   bottom panel's terminal and in a coding agent session it opens among the code editors; in
   the other window's terminal it opens there. No extra process remains (Task Manager / `ps`).
5. `mozaik -t notes.txt` from a terminal outside Mozaik, and from a shell whose Mozaik was
   closed, opens a new window with the file. A binary file shows the notice and opens nothing.

## Explorer: Reveal in File Manager and Open in Integrated Terminal

1. In the IDE Explorer, right-click a file: Reveal in File Manager opens a floating File Manager
   on the file's folder; on a folder, on that folder.
2. Open in Integrated Terminal on a folder (and on a file) starts a new terminal in the bottom
   panel whose shell is in that folder (`pwd` / `Get-Location`); the earlier terminals stay.

## Testing selection, debug keys and values, floating panels, includes (2026-11-10)

1. Testing: Ctrl+click and Shift+click several tests, then ▶ on one of them: only those run.
   Collapse All folds every suite; the button then expands them.
2. Debug a program paused at a function's first line whose later locals are STL containers:
   Locals lists the readable ones and a row with the reason for each unreadable one.
3. While paused, hover a variable: only its value shows (no clangd text beside it). Select an
   expression and hover it: its value shows.
4. Press F10, F11, Shift+F11, F5, F6, Shift+F5, Ctrl+Shift+F5 and F9 in the code editor: each
   acts as in VS Code, and F10 does not open a Windows menu. In a terminal and a File Manager
   these keys stay theirs (F5 refreshes the File Manager). Drag the toolbar by its grip; it stays
   inside the window and keeps its place after a restart; double-click puts it back.
5. Move a floating panel partly past the window's bottom and right: the wheel scrolls nothing.
6. Type `#include <bo` in a project with Boost: `boost/` is offered; choosing it lists the
   headers and folders inside.
7. Edit a line far down a file, go to the top, Ctrl+Z: the line comes to the middle. Alt+← and
   Alt+→ to a place on screen do not scroll.

## Status bar cursor, minimap, commit changes, folding (2026-11-10)

1. Move the cursor in a code editor: the IDE status bar shows `Ln, Col` at its right and follows
   it, also after switching tabs or editor groups.
2. In a long file, press on the minimap away from the slider: that line comes to the middle. Keep
   dragging: the code scrolls smoothly with the pointer, without jumping back. Drag the slider
   itself and the scrollbar thumb likewise. Change the minimap width and scale in Settings → IDE →
   Editor and Save: open editors follow.
3. In Source Control, click a commit of the graph: its files are listed; click one: a read-only
   comparison with the parent opens among the code editors. Try a renamed file, a deleted file and
   the first commit. The person button hides and shows the authors, and the choice survives a
   restart.
4. Fold an `if (…) {` whose block ends in `} else {`: the `else` line stays visible.
5. In Problems, click a file row: its problems fold away and come back.
6. Zoom the IDE in, then open an `.excalidraw` file from the Explorer: its tab and status bar have
   the size of the code tabs beside it.

## Find, start window, comparisons, themes (2026-11-10)

1. Start Mozaik and open a new window with Ctrl+Alt+N, on Windows and on Wayland. No white
   surface shows before the dark UI, and the new window has focus.
2. In a Text Editor, Code Editor, Note and comparison, press Ctrl+F and Ctrl+H. The find widget
   opens left of the minimap, and its toggles, count, Find in Selection and Preserve Case work.
   Where no module takes Ctrl+F, F3 or Ctrl+G (a File Manager, the empty canvas), WebView2's own
   find bar never opens.
3. In the IDE bottom panel's Terminal, print some text and press Ctrl+F. Matches are
   highlighted and counted, Enter and Shift+Enter step through them, and Escape gives the
   focus back to the shell. In a Terminal module tab, Ctrl+F still reaches the shell.
4. Open a Source Control comparison of a large file with edits spread through it. Only the
   changed lines are marked, and the overview at the right shows them.
   - Pressing and dragging the overview scrolls the comparison.
   - **Changes Only** folds the unchanged lines.
   - Dragging the line between the sides resizes them; a double click centers it.
   - The bars under each side scroll long lines.
5. CMake: Debug from the palette starts a real debug session.
6. Pick a few of the new themes (Nord, Tokyo Night, Rosé Pine…) and check that the window
   follows them.

## Line endings, value menus, OpenCode, delete progress (2026-11-17, 2026-11-18)

1. Open a CR-only file and a file mixing CRLF and LF in the Text Editor and the Code Editor.
   - Both open. The status bar shows `CR` for the first and `Mixed → <ending>` for the second.
   - Save the mixed file and check its bytes: every line has that ending.
   - A project search replace touching the closed mixed file is refused, and the file is
     unchanged.
2. Debug a program with GDB and with lldb-dap, then right-click a long `std::string` in
   Variables and choose Copy Value.
   - The pasted text is the whole value where the adapter supports the clipboard context.
   - Copy as Expression and Add to Watch work.
   - Add to Watch from the code's context menu works.
3. With `opencode` installed, press the OpenCode icon in a code panel's header, with
   PowerShell, cmd and Git Bash (Windows) and bash (Linux) as the default shell. OpenCode
   starts in the project folder.
4. CMake: build the `install` target of a project with `install()` rules and a writable
   `CMAKE_INSTALL_PREFIX`.
5. Delete a folder with many files in a File Manager: the status bar counts the items as they
   go to the Recycle Bin.
6. In a File Manager, right-click a folder and choose Open in Text Editor. A Text Editor opens
   with that folder at its left and a tab named after it.

## Files in their own IDE, inactive C++ code

1. Open two IDEs side by side on different folders. Focus a code tab of the right IDE, then open a
   file from the left IDE's Explorer: it opens among the left IDE's code editors.
2. In a C++ file with `#ifdef SOMETHING_UNDEFINED … #else … #endif`, with clangd 17 or later and
   with an older clangd: the lines of the branch the build leaves out are faint, the directive
   lines and the other branch are not. Define the macro in `CMakeLists.txt`, configure: the faint
   branch changes.

## Explorer refresh, syntax, motion, typed folders, network deletes (2026-11-19)

1. Open an IDE on a Git project, press Collapse Folders, then let Claude Code (or a shell)
   create a file and a folder in the project root and in an expanded subfolder. Both show
   without Refresh; Refresh also shows them.
2. In a Text Editor open a `.jsonc` file: the status bar says JSON and comments do not break
   the highlighting of what follows. Choose another syntax from the status bar; Auto Detect
   goes back.
3. Add, split, drag, minimize and close panels with a terminal and an editor open, on Windows
   and Hyprland/GNOME: panels glide without flicker, the terminal resizes once, and with the
   system's reduced motion setting nothing animates.
4. Add to Workspace: IDE → Browse…: type `C:Us`, Tab, Enter on Open: the project opens.
   With a terminal start folder set in Workspace Settings, the browser starts there.
5. In a File Manager on a network share (a mapped drive or `\servershare`), delete a file:
   the confirmation says there is no Recycle Bin; Cancel keeps it, Delete permanently removes
   it. On a local drive the file still goes to the Recycle Bin without that question.
6. With a Notes panel and no Text Editor, open a text file from a File Manager: it opens as a
   tab of the Notes panel; with neither, in a new panel beside the File Manager.

## Rust: rust-analyzer

1. Install rust-analyzer (`rustup component add rust-analyzer`). Workspace Settings → IDE →
   Rust → rust-analyzer shows the toolchain's program, not rustup's proxy. Remove
   the component: it says to add it, also when VS Code's rust-analyzer extension is installed.
2. Open an IDE on a Cargo project using serde's derive. The editor's status says
   rust-analyzer; types show as faint hints, `#[derive(Serialize)]` types complete their
   methods. Turn off Build scripts and procedural macros: rust-analyzer restarts and derive
   methods are unknown.
3. Save a file with an unused variable: a warning from rustc appears in Problems after the
   check; choose Clippy as the check command and save: Clippy's lints appear.
4. In a project with dependencies not downloaded yet, no network request is made by
   rust-analyzer (watch with a firewall or proxy); Cargo's Build downloads them.
5. Turn off Rust Language Server in Features: no rust-analyzer process remains (Task
   Manager); turn it on and open a `.rs` file: it starts again.

## Rust: Cargo, Run and Debug

1. Open an IDE on a Cargo workspace with two members, a binary and an example. The status
   bar shows dev, Build, [default], ▶, ⛭ and [no target]; no cargo process ran yet.
2. Build: Output → Cargo shows the build; add an unused variable and build again: its
   warning is in Problems and opens the file at its line. Choose release: the next build
   has `--release`.
3. Run: the pick list shows the binary and the example (with their packages); the program
   starts in the Run view with the arguments of Project Settings.
4. With Rust's MSVC toolchain on Windows, set a breakpoint in a function and press ⛭: LLDB
   starts, stops there and shows the variables. With an LLDB built with Python, a `Vec`
   and a `String` show their contents.
5. On Linux with a GNU toolchain, Debug uses GDB and shows a `Vec` through Rust's
   pretty-printers.
6. With Offline builds on and a dependency not downloaded, Build fails without network
   access; off, it downloads it.

## Calculator

1. Add Calculator from the launcher as a split, a tab (Ctrl+Enter) and a floating panel
   (Ctrl+Shift+Enter); type `2*(3+4)^2` and Enter on a US and a Turkish Q keyboard: 98.
2. On the numeric keypad type `3,5*2` and Enter: 7. Ctrl+C, then paste into a Text Editor: 7.
3. Programmer, BYTE, DEC: `127+1` Enter gives -128; F5 shows 80 in HEX; Alt+2 returns to
   Scientific with its own history.
4. With an IDE debug session paused, F5 and F9 in a focused calculator change the base and the
   sign; they do not continue the program or set a breakpoint.
5. Copy a text file of a few megabytes and press Ctrl+V in a calculator: nothing is typed and
   the window stays responsive; a short expression still pastes.

## IDE sidebar keys and Close Window (v0.19.0)

1. With an IDE open, Ctrl+Shift+E, F, G and D show and focus Explorer, Search, Source Control
   and Run and Debug; pressed again, the sidebar minimizes and the code editor takes the
   focus. WebView2 must not open DevTools, a find bar or another browser action for them.
2. Without an IDE, and in a drawing, the four keys stay with the focused module (Ctrl+Shift+E
   is Excalidraw's image export).
3. Ctrl+Shift+W closes the window after its usual questions about unsaved documents;
   Ctrl+Shift+E no longer does.

## Adding a module in a new window ([052](decisions/052-add-in-a-new-window.md))

1. In a window in use, Ctrl+Shift+Enter in the launcher and on a palette Add command opens each
   module in a new, focused window; Calculator's window is small. The first window is unchanged.
2. In an empty window the module opens there. Beside an IDE, Enter is refused with a notice and
   Ctrl+Shift+Enter opens the new window.
3. With Tasks (then Notes) open in a window, also a minimized one, adding it with
   Ctrl+Shift+Enter brings that window forward and opens no other.

## Text Editor: recent files and folders

1. Open File and Open Folder in a Text Editor list Browse… and what the Text Editor opened last,
   newest first, also after a restart and from another window; the IDE's projects are not among them.
2. A deleted file or folder is no longer listed. Files opened as code in an IDE are not added.

## Tasks agent board ([036](decisions/036-tasks-agent-board.md))

Run on Windows and on Linux Wayland, with Git's credential helper or SSH agent set up:

1. Widen Tasks past 900 px: three columns; narrow it: the list again. Drag between columns.
2. Start work → Cancel at each step: no worktree, clone, branch, process or request appears.
3. Local: with uncommitted changes in the chosen clone, start a Codex, a Claude and an OpenCode
   task in parallel. Each runs in its own `task-agents/worktrees/<id>`; the main checkout,
   its branch and its changes are unchanged. Ordinary edits and commands run without asking (auto modes); each shows in its Session tab's terminal
   ([048](decisions/048-task-agents-in-a-terminal.md)). For each agent: the prompt arrives
   whole (also one over 16,000 characters), the folder trust question shows Needs Input, the turn's end
   commits and moves the card to In Review, a message typed there moves it back to In Progress,
   Escape gives Cancelled, To Review ends it, Stop and Open Terminal return to the same
   conversation, also after restarting Mozaik. The terminal goes on while the panel or its window is
   closed, and resizing the details resizes it.
   In Review, Open in IDE opens the project folder (merge the task
   branch there) and Open Worktree the worktree, each in a new IDE window. Each turn with changes
   adds one commit to the task branch (visible with `git log <branch>` in the main checkout), a
   turn without changes none; a failing commit hook keeps the changes and says so. Without Git
   `user.name`/`user.email` Start is refused and no worktree appears.
4. Done: a clean worktree is removed and its branch kept (and mergeable in the main checkout); a
   dirty one stays, Cleanup Required. Deleting a task with agent work removes its clean worktree
   and session (the branch stays); with uncommitted changes the delete is refused. Worktrees
   of tasks deleted before that are gone after restarting Mozaik. The Repository field's list
   shows no task worktree, also after Open Worktree.
5. GitLab (GitLab.com and self-managed): connect with a token, search projects past one page,
   clone over SSH and HTTPS, a turn without changes shows No changes, a turn with changes
   commits, pushes and opens one non-draft merge request; a follow-up adds a commit to it. Make
   the API fail after a push: Publish Failed, Retry opens or links the merge request once.
6. ([047](decisions/047-tasks-one-merge-request-and-finish.md)) Push a commit to the task
   branch from another clone, then send an instruction: the session says the commit was pulled,
   the agent mentions it, and the turn's push succeeds onto the same merge request. Close the
   merge request on GitLab, send another: it is pushed, no second merge request opens. Merge it
   on GitLab: the card shows MR Merged after opening the board or the details (or Refresh), the
   instruction box and Continue are gone, and Rust refuses a follow-up. Make both sides commit:
   the instruction is refused with nothing changed. Finish (and a drop on Done) of an unmerged
   task asks nothing; an unpushed or dirty clone is kept with Cleanup Required; the session is
   Closed. Drag a task with agent work to other columns: refused with a notice. Set Start work
   choices on a new task, drag it from To Do to In Progress: the agent starts with them.
7. JIRA Server/Data Center ([040](decisions/040-tasks-one-board.md)): connect with the origin
   and a token only. A column's + → JIRA lists your open assigned issues; typing searches
   them (words, an issue key in any case); one already on the board cannot be added again;
   the issue added shows JIRA's summary, priority, labels, status and description (wiki
   markup converted) read only. Start work's Prompt holds the key, summary and JIRA
   description; edit it, close and reopen the task: the edit stays, Reset brings the made one
   back, and Start gives the agent the prompt shown. Move it between columns: nothing changes in JIRA. Starting the
   agent moves the card to In Progress, the turn's end to In Review; Done stays the user's
   and runs the checks; the merge request links the issue. Change the issue in JIRA, then
   Refresh: the new fields show and the column and edited prompt stay; delete or unassign it in JIRA
   so it is no longer visible: Refresh marks it not found.
8. Open Tasks with a `tasks.json` from v0.20.1 that has lists: each task shows its list as a
   label, Inbox tasks none; `tasks-v1.json` appears after the first change. Add a label with
   the suggestions list (WebView2, WebKitGTK). Open Tasks with a v0.21.0 `tasks.json` that has
   a mirrored JIRA board: its issues are gone except those with agent work, which are cards
   with JIRA's description read only; `tasks-v2.json` appears after the first change.
9. Clear Done with a task whose worktree has uncommitted changes: that task stays, with the
   reason; the others and their clean worktrees go.
10. With the window unfocused, an approval request shows an OS notification.
11. Close the last window while an agent runs: Back to Work keeps it; Stop Agents and Exit
    stops it after the unsaved-document questions. Closing another window does not ask.
12. On Windows, Start work with Claude Code, Codex and OpenCode (and listing models, a
    worktree, a GitLab clone and push): no console window opens, also while the agent runs
    commands; Stop still ends the agent.
13. On Windows, give an agent work that builds C++ (MSBuild or a debug build), let it reach
    Review and send a follow-up at once: the follow-up's turn reaches Review, not Interrupted.
    End an agent's process from Task Manager: Interrupted, with the exit status noted.
14. Tokens never appear in logs, clone URLs, `tasks-gitlab.json` or the renderer's state.
15. Scheduled start ([041](decisions/041-tasks-scheduled-start.md)): pick Run at two minutes
    ahead in Mozaik's date picker (WebView2, WebKitGTK) and Schedule, local and remote:
    the card shows Scheduled and the detail the time; at that time the agent starts as with
    Start, in every window. Cancel Schedule brings the form back.
16. Schedule a start, close Mozaik past its time and start it again: the agent starts then.
    Schedule one, suspend the computer past its time and resume: it starts within 30 s.
17. Schedule a start, then set the task Done: at its time the card shows Schedule Failed with
    the reason, and Dismiss clears it. Deleting a scheduled task leaves no entry in
    `task-schedules.json`. With two Mozaik processes open, a due start runs once.
18. Label settings ([042](decisions/042-tasks-label-agent-settings.md)): start a task with a
    label, then open another task with that label: its Start work form shows the same agent,
    model, effort and repository or project, and a branch in the same folder named for it.
19. Schedule with a hand-edited branch, cancel it, and verify the full form (especially branch
    and time) returns unchanged. A JIRA title with `ç, ğ, ı, ö, ş, ü` gets readable ASCII and
    the default `mozaik/<key>-<title>` branch. The Scheduled badge includes its local time.
20. Resize Description and Prompt from their lower-right handles. Fold Task and Agent in both
    orders: the other section begins immediately after the folded heading and no field grows.
21. Remove or move a clean agent worktree's `.git` link before Done: Done succeeds, preserves
    the unverifiable folder and warns instead of exposing a raw Git/Tauri error.
22. With a test JIRA, verify the disabled workflow makes no POST. Enable an In Progress status,
    then Comment, Worklog and both in turn: on Done the session shows the report prompt, the
    agent changes no file, and its answer is added once as each chosen kind (047); stop the
    report turn and verify nothing is posted; inspect transition/comment/worklog once each,
    including a refused transition. Run `mozaik --mcp` from an MCP client, list tasks, add a JIRA
    issue, and start local and remote work; stop Mozaik and verify the tools refuse safely.

## Memory and responsiveness (v0.20.0)

Run on Windows and on Linux Wayland:

1. Settings → Terminal → Scrollback shows 1,000 lines (default). In a wide terminal print
   5,000 numbered lines (`1..5000 | % { $_ }` or `seq 5000`): only the last 1,000 stay above
   the screen. Choose 5,000 and Save: the terminal keeps the next 5,000; choose 500 and Save:
   the oldest lines of every open terminal go at once. Note the WebView renderer's private
   memory with a few full terminals at 5,000 and at 1,000 lines.
2. Run a long Codex task (hundreds of commands): the Tasks board and the other windows stay
   responsive, the details show the last message and the newest step, and
   `task-agents/<task id>.json` keeps at most 200 step lines while its user and agent messages
   stay. After restarting Mozaik the details show the same.
3. Answer an OpenCode approval, and Stop an agent: the window stays responsive while Mozaik
   waits for the server or the process.
4. Settings → IDE lists rust-analyzer found through rustup without
   freezing the window.
5. A GitLab task still clones and pushes over SSH and over HTTPS (Git runs with
   `GIT_ALLOW_PROTOCOL=https:http:ssh`).

## File Manager programs ([045](decisions/045-file-manager-programs.md))

1. Windows: double-click an `.exe` (a GUI program and a console one): it starts with its own
   folder as current folder; a console program gets its own console window. An installer
   that needs administrator rights shows UAC; Cancel there shows no error.
2. A program downloaded from the internet shows Windows' SmartScreen or open-file warning.
3. An `.msi` and an `.msc` (`services.msc` copied to a folder) open; a `.ps1`, `.bat` and
   `.py` open as Text Editor tabs; a `.lnk` to an `.exe` starts it, a `.lnk` to a `.bat`
   shows the script notice.
4. Linux: an executable ELF and an AppImage start and keep running after Mozaik closes; an
   executable shell script opens as text.
