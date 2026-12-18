# Native checks: Known implementation limits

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
