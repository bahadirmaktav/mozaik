# Native checks: Excalidraw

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
