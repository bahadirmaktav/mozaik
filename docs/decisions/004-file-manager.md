# 004 — File Manager (V0.3)

Specification: local `.plans/Tessera_v0.3_File_Manager_Plan.md` (gitignored like earlier plans).

## Integration map (phase 0)

The plan's illustrative names map onto the existing architecture; no second panel host,
persistence store or plugin loader was added.

| Plan concept         | Implementation                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| Panel type           | Third built-in `PluginDefinition` (`file-manager`) in `src/plugins/registry.ts`, minimum 320×180          |
| Panel state          | `src/plugins/file-manager/instances.ts`, a store independent of views (like terminal sessions)            |
| Pure logic           | `src/plugins/file-manager/model.ts`: sort, filter, history, selection, path identity                      |
| FileSystemService    | `src-tauri/src/directory.rs`: listing, path resolution, create, rename, open, hidden-files preference     |
| FileOperationService | `src-tauri/src/operations.rs`: plan, copy/move with conflicts, Trash, permanent delete, cancellation      |
| FileWatcherService   | `src-tauri/src/watching.rs`: the existing reference-counted watcher, now also keyed by File Manager views |
| PinRegistry          | `src-tauri/src/pins.rs` + `src/services/pins.ts` (list/add/remove/reorder/subscribe), no panel dependency |
| Typed IPC bridge     | `src/services/filesystem.ts`; panels never call the commands directly                                     |

## Deliberate deviations from the plan

- **No restart restoration.** The plan asks to restore panel location and sort "with the
  existing layout persistence". Mozaik has none by a V0.1 `[KESİN]` invariant: every launch
  and window starts empty. The plan's restoration therefore applies to what Mozaik has:
  a File Manager keeps location, history, sort, filter and selection across tab switches,
  panel moves and view remounts, and every _new_ panel opens in home (since the eleventh
  review: in the Start folder of Workspace Settings → File Manager when one is set and exists). When the displayed
  folder disappears, the next refresh shows the nearest existing ancestor (or home) with a
  notice — the plan's "missing folder" fallback.
- **Alt+Left/Right/Up.** With the default workspace modifier (Alt), Alt+arrows stay spatial
  panel focus, as for the Terminal. Back/Forward/Up remain available through the toolbar,
  mouse back/forward buttons, Backspace (Up), and Alt+arrows when another modifier is chosen.
  Since V0.6 the default workspace key is Right Ctrl ([decision 007](007-workspace-shortcuts.md)),
  so Alt+arrows navigate the File Manager unless Left Alt is chosen.
- **Program files are not launched.** Opening runs the OS default handler, which for
  executables and scripts (`.exe`, `.bat`, `.ps1`, `.lnk`, `.desktop`, `.sh`, `.AppImage`, `.py`, `.msc`, `.msix`, …)
  would run a program. Mozaik only executes programs in an interactive Terminal, so these
  are refused with an explanation. Since [045](045-file-manager-programs.md) a double click
  starts applications and installers (scripts still open as text and run only in a Terminal).

## Paths

- The renderer sends UTF-8 strings. Rust accepts only absolute paths (plus `~` and a bare
  Windows drive like `D:`), and normalizes `.`/`..` **lexically**. Links are not resolved, so
  a folder reached through a link keeps the path the user chose (like a shell's logical `cd`).
- Names that are not valid Unicode (non-UTF-8 Linux names, unpaired UTF-16 surrogates on
  Windows) are listed lossily and flagged `unsupported`; every action on them is disabled,
  because the lossy string would name a different or nonexistent file. No reversible byte
  encoding was added for V0.3.
- Identity is case-insensitive on Windows and exact elsewhere, for pins, conflicts and
  watcher events. Windows directories that are case-sensitive are not special-cased.
- Hidden: dot-prefix on Linux, `FILE_ATTRIBUTE_HIDDEN` on Windows. Hidden entries are off
  by default; the toggle is global, persisted in `file-manager.json` and broadcast to windows.

## Listing and view

- One non-recursive `read_dir` per folder. Directory size is never computed. Links report
  their target's size/date; a loop or missing target is a broken link, not an error.
  Unreadable entries are counted, not fatal.
- Rows have a fixed height of 26 px and only visible rows (plus 8 above/below) are mounted;
  no frontend dependency was added for virtualization.
- Sort: folders (including links to folders) first in every order; name uses a numeric,
  case-insensitive collator; ties fall back to name and then path. The filter is a substring
  match on names in the current listing, cleared when the folder changes.
- Every request gets a token; only the latest is applied. A refresh arriving during a
  navigation waits for it instead of overriding it.

## Operations

- Conflicts use **plan → decisions → execute**. `plan_transfer` validates the destination
  (exists, is a folder, writable via a probe file), sources, and cycles (lexically and via
  canonical paths), then returns conflicts. The user picks Replace / Keep Both / Skip per
  conflict, optionally for the rest. `transfer_entries` re-checks everything: a conflict
  that appears later without a decision fails that item; nothing is replaced implicitly.
- Every item is first staged in the destination as `.mozaik-<uuid>.partial` (a rename for
  same-volume moves, a copy otherwise) and placed with a **no-replace rename**
  (`MoveFileExW` without `REPLACE_EXISTING`; `renameat2(RENAME_NOREPLACE)` with a
  check-then-rename fallback on Linux file systems that lack it). A failed copy removes the
  staging item; a failed same-volume move renames it back.
- **Replace** sends the existing item to the Trash first, then places the new one. If the
  Trash refuses, nothing is replaced. Replacing an item with itself is not offered.
- **Cross-volume move**: copy to staging, place, then remove the source. A failed source
  removal is reported; both copies remain.
- **Keep Both** picks "name (2).ext", continuing an existing "(n)" series. Items pasted into
  their own folder keep both without asking, as in Windows; Ctrl+Z/Ctrl+Y undo and redo
  file operations ([025](025-file-undo.md)).
- Copies never follow links: links are recreated (on Windows this needs Developer Mode or
  elevation, otherwise that item fails), special files are refused. Permissions are kept;
  file modification times are restored where `std` allows. Owners, ACLs, extended
  attributes and alternate data streams are not promised.
- Progress is reported per file (throttled to 10/s) over a Tauri channel. Cancellation is
  checked between files: the current item's staging is removed, finished items stay.
  Trash and permanent delete report items done of the total the same way, without Cancel.
- **Trash** uses the `trash` crate. Windows first queries `SHQueryRecycleBinW` for the
  drive and refuses where no Recycle Bin exists, because Windows would otherwise delete
  permanently. Linux follows the freedesktop spec; when the per-volume trash is unusable the
  crate copies into the home Trash. Mozaik never falls back to permanent deletion on its
  own: since decision 032 a delete of items on a drive without a Recycle Bin (a network
  share) asks first, and only **Delete permanently** in that confirmation deletes them.
- **Permanent delete** is a separate action (Shift+Delete or overflow menu) with a
  confirmation whose default button is Cancel; the command also requires `confirmed`.
- Roots, the home folder, its ancestors and well-known system folders are refused for
  Trash, permanent delete, move and rename.
- The cut/copy clipboard is Mozaik-internal and shared by File Managers in one window. It
  does not read or write the OS clipboard.

## Watchers

The existing `Watches` map now keys File Manager views next to documents. A view watches
its displayed folder only while it is mounted, and releases it on navigation, unmount, tab
close and window destruction. `disk-change` events carry paths; a view refreshes when a path
is the folder or directly inside it, coalesced at 150 ms with at least one refresh per
second during bursts. Rescan events carry no paths and refresh every view. Watch failures
show a status message; F5 and the overflow menu always refresh manually.

## Pins

`pins.json` in the app config directory, written atomically under an in-process mutex and a
cross-process `pins.lock`. A damaged file is reported and left untouched. Pins are kept in
user order with an ID, path and the kind at pin time; missing targets stay listed as
"Missing" until unpinned. A `pins-changed` event updates all windows; another process is
picked up on window focus. Paths are not logged.

## Opening files

Since the thirteenth review a file opened with a double click, Enter or a pin opens in
Mozaik when it can: drawings and diagrams in their modules (as before), every other file as a
Text Editor tab (`src/plugins/text-editor/open.ts`, set by App). The tab joins the last
focused Text Editor panel, else any panel showing a Text Editor, else the Notes panel, else a
new panel beside the File Manager (decision 032; from the eighteenth review until then it was a
tab of the File Manager's own panel, which hid the folder the user was working in). Dragging files out of the list onto a panel showing a Text Editor opens them
there ("Open N files here"; folders are refused). Media, documents and archives (by
extension) and files Rust refuses as not text (binary, not UTF-8, over 64 MiB) go to their
default application as before, which still never runs executables or scripts (only the File
Manager's own open starts programs, decision 045).

## Open in Terminal and Open in IDE

Fourteenth review: the context menu (and the palette) adds **Open in Terminal** and **Open in
IDE (New Window)**, for the right-clicked folder or else the folder shown, as Windows
Explorer does. Open in Terminal starts the default shell in that folder as a tab of the last
focused Terminal panel (or any), else in a new Terminal panel beside
(`src/plugins/terminal/open.ts`, set by App). Open in IDE asks Rust for a new window
(`new_workspace` with the folder): Rust checks it is an existing folder (`project::root`) and
keeps it under the new window's label; that window takes it once at start
(`take_window_start`) and opens an IDE on it, so a reload starts empty like any window. No
program other than the detected shell runs.

**Open in Text Editor** (2026-11-17, the user asked for files' Text Editor opening for folders
too) opens a new Text Editor panel beside the File Manager, a page to write on with the folder
at its left (decision [016](016-tabs-and-editors.md)), as Sublime Text opens a folder in a
window of its own; beside an IDE the panel floats, as every other module there. A new panel,
not the last Text Editor: that one's folder would be replaced. App does it through the Text
Editor opener (`textFiles.openFolder`).

The default application is opened with `open::that_detached` with the `shellexecute-on-windows` feature: `ShellExecuteExW` on
Windows, `xdg-open`/`gio`/KDE launchers with argument vectors on Linux. No shell parses the
path. Folders open inside the panel instead.

## Search and This PC (eighteenth review)

The user asked for a search like Windows File Explorer's instead of the filter, and for a page
with the drives. This changes the earlier scope (recursive search was out):

- **Search names, not contents.** The box searches the shown folder and its subfolders
  (`ide/search.rs`): case-insensitive, text anywhere in the name, or `*`/`?` wildcards on the whole
  name. Links are not followed, hidden items follow Show hidden files, at most 5000 results,
  streamed in batches over a channel; a newer search of the panel (typing, 250 ms after the
  last key) cancels the older, and navigating or clearing the box cancels it. Results replace
  the list with an extra Folder column (relative to the searched folder) and support the
  usual open, rename, copy, move and delete. Content search stays out of scope.
- **This PC.** `list_drives` (`drives.rs`) returns the logical drives on Windows (type,
  label, size from `GetDiskFreeSpaceExW`; drives without a medium show no size) and on Linux
  `/`, `/home`, and mounts under `/media`, `/run/media` and `/mnt` from `/proc/mounts` with
  `statvfs`. The page is a history entry (`THIS_PC`), reached from the computer icon leading
  the path, the palette's **This PC** or Up from a drive root; nothing acts on the previous
  folder while it is shown. Rust tests cover matching, the walk, hidden folders,
  cancellation, mount parsing and that this computer lists a drive; native pages were not
  exercised manually.

## Drag and drop

Pointer events with capture, as for workspace tabs; HTML5 drag-and-drop would be
intercepted by the native window drop handler. Rows and breadcrumb segments of any File
Manager in the same window are targets. Dropping onto a selected item, a descendant of a
dragged folder, or the items' own folder is shown as invalid; the native plan rejects
cycles again. No OS or cross-module drag integration.

## Dependencies

| Crate         | Version | Reason                                                                     |
| ------------- | ------- | -------------------------------------------------------------------------- |
| `trash`       | 5.2.9   | Recycle Bin / freedesktop Trash; default features write `DeletionDate`     |
| `open`        | 5.4.5   | Default-app launch; `shellexecute-on-windows` avoids a PowerShell launcher |
| `windows-sys` | 0.61    | Already in the lock file; `MoveFileExW`, `SHQueryRecycleBinW`, attributes  |

`notify`, `tempfile`, `fs2`, `uuid` and `libc` were already dependencies.
