# Native checks: IDE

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

## After v0.11.0 ([026](../decisions/026-ide-and-file-manager-requests.md))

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

## After v0.12.0 ([027](../decisions/027-ide-as-a-whole.md))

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

## SonarQube ([028](../decisions/028-sonarqube.md))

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

## Markdown links and pictures ([029](../decisions/029-markdown-links-and-themes.md))

1. Open a README with local pictures (PNG, SVG with a `<script>`), heading links and file links in
   a Text Editor and in an IDE: pictures show (the SVG's script does not run), headings scroll, a
   linked `.md` opens as a tab. In the Text Editor a link to a `.rdp`, `.docm` or `.iso` opens no
   application, only the notice.
2. On Windows, with a capture of SMB traffic (or a firewall log) running, preview a README with
   `<img src="\192.0.2.1\s\x.png">`, `//host/s/x.png` and `file://host/s/x.png`: no connection to
   port 445 is attempted.

## Starter CMake project and `mozaik -t` ([030](../decisions/030-cmake-starter-and-command-line.md))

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

## IDE sidebar keys and Close Window (v0.19.0)

1. With an IDE open, Ctrl+Shift+E, F, G and D show and focus Explorer, Search, Source Control
   and Run and Debug; pressed again, the sidebar minimizes and the code editor takes the
   focus. WebView2 must not open DevTools, a find bar or another browser action for them.
2. Without an IDE, and in a drawing, the four keys stay with the focused module (Ctrl+Shift+E
   is Excalidraw's image export).
3. Ctrl+Shift+W closes the window after its usual questions about unsaved documents;
   Ctrl+Shift+E no longer does.

## Agent sessions return with their project (decision 057)

1. With each shell as the default: start two Claude Code sessions and a Codex one, say something in each,
   name one, close the window, start Mozaik and open the project. The IDE opens without the panel and the
   icons show 2 and 1, dimmed. Press one: all three open on their own conversations, one after another.
2. Close one with ✕ and leave a new one untouched; after closing the IDE and opening the project again
   neither returns.
3. End Mozaik from the Task Manager: the sessions return as well.
4. Open the same project in a second Mozaik while the first shows the sessions: it counts and opens none.
5. Delete one conversation's file under `~/.claude/projects`: the notice names that session, it leaves the
   list and the others open.
6. Start two new Codex sessions and send a message in both at once: they return on their own conversations
   or on Codex's list, never on each other's.

## Dev Containers, first step (decision 058)

Run on Windows 11 with Docker Desktop 29.10.2 (linux/amd64), 2026-12-26, outside the app:

- `node scripts/remote-agent.mjs` built the agent in `rust:1-alpine`; `files-core` and
  `mozaik-remote` tests passed on Linux in that container as well as on Windows.
- `remote::tests::container_attach_install_and_files` (ignored test, run by hand) passed against an
  `alpine:3` container as root and as uid 1000: an agent build not yet copied is reported missing,
  `docker cp -` places it (0755, `locks` 1777), the attach answers, a windows-1254 CRLF file saves
  and reads back byte for byte, a stale save is refused, listing and folder resolution work, and a
  disconnected target reports that instead of failing silently.

- Terminals: `mozaik-remote`'s terminal tests passed on Linux (a shell on a terminal in its folder,
  `stty size` after a resize, the exit code, a close hanging up `sleep 60`), and the container test
  above ran a shell in the project folder as uid 1000 and got its exit code back.

- CMake: `remote::tests::cmake_configures_lists_targets_and_builds_in_a_container` passed in an
  `alpine:3` container with `cmake`, `make` and `g++`: configure (exit 0, `compile_commands.json`),
  the File API's `hello` executable with its path on the target, build (exit 0, the program there),
  the program run on a terminal (its output, exit 0), a source file refused as a program, and
  CTest: two tests listed (one with its `hello` target), one run by name (exit 0), all run (the
  failing one reported), and GDB 16.3: a breakpoint set by its remote path stopped the program
  there, the frame came back with its remote path, `repl` evaluation was refused, and the program
  ran to its end; clangd 23 with the build folder's database reported an undeclared name of an
  opened file under that file's remote URI; Git: a changed file's state, its `HEAD` text, stage,
  unstage, discard and the log through the IDE's commands, and a `..` path refused as a pathspec;
  Explorer: a file and a folder created, a rename refused onto an existing name and done to a
  free one, the items reported without Trash and deleted; the project's file list, a search (its
  remote path, two matches), a replace with the searched revision, and a stale replace refused;
  a watched folder reported a file written by `docker exec` outside Mozaik.

- Dev containers (2026-12-27): `remote::tests::dev_container_is_made_found_again_and_rebuilt`
  passed with Docker Desktop: an `alpine:3` config with comments and a trailing comma made a
  container with the project mounted at `/workspaces/<name>` (a folder name with a space), a
  second open found the same container, the confirmed `postCreateCommand` ran, a changed config
  was refused on the old confirmation, and Rebuild with a Dockerfile made a new container from
  the built image.

- Remote - SSH (2026-12-27): `remote::tests::ssh_asks_through_askpass_copies_the_agent_once_and_connects`
  passed from Windows' OpenSSH 9.5 to an OpenSSH server in an `alpine:3` container: the host key
  question and the password came through `target/debug/mozaik`'s askpass mode (the password
  marked secret), the first probe reported the agent missing, the confirmed copy put it in
  `~/.mozaik-server`, a file saved and read back in `/home/dev`, and the next connection copied
  nothing. The test used its own `known_hosts` and an empty config; the user's were untouched.
  After the change to one session (2026-12-27) it passed again with the password asked exactly
  once across the probe, the confirmed copy and the agent's start.

- Packaging (2026-12-27): both agents built with `scripts/remote-agent.mjs` on Windows (aarch64
  under Docker Desktop's emulation, about 6 minutes; `file`: x86_64 static-pie, aarch64
  statically linked; the aarch64 one answered `--version` in an arm64 container), and
  `npm run package:windows` made `Mozaik_0.30.0_x64-setup.exe` whose NSIS script installs both
  as `remote-agent/<arch>/mozaik-remote`, byte for byte the built ones. Not yet run: the release
  workflow's `agent` job, the Linux packages, and a Dev Containers or SSH connection from an
  installed Mozaik.

The user attached to a container in the app (2026-12-26), and on 2026-12-27 in
`npm run tauri dev` on Windows ran a CMake target and debugged it in a container (after the
fixes that let a remote project save its run target and read no `debug.json`). The same day the user
connected over Remote - SSH to an OpenSSH server in a container from the app (the new host and
password questions in the palette, the password asked once after the one-session change) and
reported the Dev Containers and Remote - SSH checks done. Not yet run in the app: opening and
saving a remote file in a code editor, the IDE's Terminal view in a remote project, the Settings switch held while a remote project is open, Linux
Wayland with Docker or Podman.

1. Start a container (`docker run -d --name dev gcc:15 sleep infinity`), run Dev Containers: Attach
   to Running Container…, choose it, confirm Copy Agent, walk to a folder and open it. A new IDE shows
   the container's folder.
2. Open a file, edit it, save: the container's file changes and keeps its mode; change it in the
   container (`docker exec`) and save again: Mozaik refuses and keeps the edits.
3. Git, language servers, builds, search and Explorer changes say "Not available in a remote
   project yet"; nothing is created on the local disk.
4. Show the bottom panel's Terminal view: the container's shell starts in the project folder;
   colors, Ctrl+C, resizing and `vim` work; `yes` scrolls without freezing Mozaik; closing the tab
   ends the shell (`docker exec <c> ps` no longer lists it).
5. Open a CMake project in a container with CMake and a compiler: the status bar shows no kit;
   Configure, Build (all and one target), Clean and Cancel during a long build work, output
   streams to Output → CMake, and the targets list fills after Configure. Run a target: it builds,
   then runs in the bottom panel with its launch arguments and working folder. The Testing view
   lists the tests and runs one, several and all of them. With `gdb` in the container, Debug stops at
   a breakpoint, shows variables, watches and the call stack, steps, opens the frame's file and
   stops; a local debug session cannot start meanwhile. With `clangd` in the container, code
   editors show diagnostics, completion, hover, Go to Definition into the container's headers
   (they open as remote files), rename across files and formatting. In a Git repository, Source
   Control lists changes, stages, unstages and discards (confirmed), the gutter marks changed lines,
   comparisons open and the graph shows the history. The Explorer creates, renames and deletes
   (one Delete permanently answer after Move to Trash) files and folders in the container. Go to
   File, Search (with Replace All on closed and open files) and the TODOs view find its files.
   A file changed in the container (`docker exec`) reloads in a clean editor and offers the
   conflict choice in a dirty one; a file added there appears in the Explorer.
6. In a local project with `.devcontainer/devcontainer.json`, run Dev Containers: Open Folder in
   Container: risky options and the post-create command are shown before they run, Output →
   Dev Containers shows the build, and the container's folder opens as a new IDE. Run it again:
   the same container opens; Rebuild asks first and makes a new one.
7. Remote-SSH: Connect to Host… to a Linux host by an ssh_config alias and by `user@host:port`:
   the host key and password questions appear in the palette (the password hidden), Copy Agent
   is asked once, the home folder walk opens a project, and a key with ssh-agent asks nothing.
8. Settings → IDE → Features: Dev Containers and Remote - SSH cannot be turned off while the IDE is open; close it,
   the agent process ends, and the switch works.
