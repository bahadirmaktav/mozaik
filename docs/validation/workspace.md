# Native checks: Workspace, files and release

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

## Copying selected text ([060](../decisions/060-copying-selected-text.md))

1. Select part of an answer in the Agent, press Ctrl+C: "Copied" shows at the pointer, and the text
   pastes into another application. The same with a right click and **Copy**.
2. The same in a terminal with a shell's output, a Markdown preview, and a text in a dialog.
3. In the Text Editor, a right click on a selection copies it; the selection and the focus stay.

## Adding a module in a new window ([052](../decisions/052-add-in-a-new-window.md))

1. In a window in use, Ctrl+Shift+Enter in the launcher and on a palette Add command opens each
   module in a new, focused window; Calculator's window is small. The first window is unchanged.
2. In an empty window the module opens there. Beside an IDE, Enter is refused with a notice and
   Ctrl+Shift+Enter opens the new window.
3. With Tasks (then Notes) open in a window, also a minimized one, adding it with
   Ctrl+Shift+Enter brings that window forward and opens no other.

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
