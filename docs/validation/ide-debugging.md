# Native checks: IDE: debugging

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
