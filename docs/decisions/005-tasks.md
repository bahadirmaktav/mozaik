# 005 — Tasks (V0.4)

Specification: local `.plans/Tessera_v0.4_Tasks_Plan.md` (gitignored like earlier plans).

Since 2026-11-30 a task has labels instead of one list, and the Inbox is the No Label
selection ([038](038-tasks-labels.md)); the sections below are updated where lists were.
Since 2026-12-03 there are four statuses, To Do, In Progress, In Review and Done, on one board
with JIRA issues the user adds ([040](040-tasks-one-board.md)).

## Integration map (phase 1)

| Plan concept        | Implementation                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Panel type          | Fourth built-in `PluginDefinition` (`tasks`) in `src/plugins/registry.ts`, minimum 260×200           |
| TasksPanel          | `src/plugins/tasks/Tasks.tsx`: board and detail side panel, dialogs; lazy chunk                      |
| TaskListView        | `ListScreen` in the same file: picker, sections, quick add, rows, drag and collapse state            |
| TaskDetailView      | `TaskDetail`: title, status, priority, labels, Markdown Edit/Preview, Delete                         |
| Panel state         | `src/plugins/tasks/store.ts`: shared document, per-view screen and collapse state, unsaved drafts    |
| Pure logic          | `src/plugins/tasks/model.ts` (grouping, order anchors) and `markdown.ts` (safe Markdown tree)        |
| TasksService        | `src-tauri/src/tasks.rs` `Document` methods: every domain rule and validation                        |
| TasksJsonRepository | `src-tauri/src/tasks.rs` `Tasks`: load, repair, lock, atomic save                                    |
| IPC bridge          | `src/services/tasks.ts`; the view never calls commands directly                                      |
| Singleton           | `PanelOwner` in Rust plus two optional contract members, `claim` and `save` (see below)              |
| Menu                | The File Manager popup menu moved to `src/components/Menu.tsx`, shared by both plugins, not modified |

## Deliberate adaptations

- **No layout restoration, so no rehydration.** Mozaik never restores panels at startup
  (V0.1 `[KESİN]`), so duplicate Tasks panels cannot be rehydrated. "Reopen" means opening
  the panel again: it starts in list view with Todo/In Progress expanded and Done collapsed,
  while the selected label comes from `tasks.json`.
- **Singleton per process.** Rust records which window shows the Tasks panel. Opening Tasks
  in another window raises that window and asks it (event `focus-plugin`) to activate the
  panel; the owner is released when the tab closes or the window is destroyed. A second
  Mozaik _process_ has its own owner, so two processes can each show one panel. Both
  processes still write the same file safely (see storage).
- **No in-memory master copy.** Rust is authoritative, but it re-reads the file under the
  lock for every snapshot and mutation instead of caching it, so a second process can never
  be overwritten with stale data. The document is small; this is not a hot path.
- **No optimistic UI.** Drags, selects, label changes and new tasks are shown after the save
  succeeded. Every saved document carries a `revision`; older snapshots arriving late are
  ignored.
- **Ctrl+N is unchanged.** Tasks adds no Ctrl+N; the workspace Ctrl+N (new Text Editor tab)
  still works while Tasks is focused.

## Storage

- `tasks.json` in the Tauri app data directory (`%APPDATA%\<identifier>` on Windows,
  `~/.local/share/<identifier>` on Linux), next to the existing `recovery` folder. Fields:
  `schemaVersion` (2), `revision`, `tasks` (with `labels`), `preferences.selection`; a
  schema 1 file (`lists`, `listId`) is converted on load and kept as `tasks-v1.json` before
  the first save ([038](038-tasks-labels.md)). Status is `todo | in_progress | done`; priority
  `low | medium | high`.
- **Missing** file: a fresh, empty document; it is written on the first change.
  **Damaged** JSON, an unknown schema version, or duplicate task IDs: an error naming the
  file, and every mutation is refused, so it is never overwritten. A **newer** schema is
  reported as such. **Repairs** on load, written with the next change: invalid labels are left
  out, and a selected label no task has becomes All Tasks.
- Each mutation: in-process mutex + cross-process `tasks.lock` (fs2), re-read, validate,
  increment `revision`, then `files::atomic_write` (same-directory temporary file, `fsync`,
  atomic rename, directory sync on Linux). A read-only file is refused up front. The command
  returns only after the rename, and the `tasks-changed` event carries the saved document.
- Interrupted saves leave the previous `tasks.json` intact; an orphaned temporary file
  (`.tmp*`) is ignored and not deleted automatically. No extra backup file is kept: the
  primary is never truncated in place, and a backup would need its own recovery rules.
- Order: one integer `orderKey` sequence per status across all tasks, renumbered on every
  move. All Tasks shows that order; a label or No Label shows its subsequence. A move is sent
  as the neighbours visible in the dropped-on view (`before`/`after`), never as an index, so
  hidden tasks keep their places. A stale neighbour fails without a change.
  New tasks and status changes made in the details append at the end of the status.

## Validation

- Labels: trimmed, 1–80 characters, no control characters, each once per task (exact
  comparison), at most 50 ([038](038-tasks-labels.md)).
- Titles: trimmed, 1–500 characters. Descriptions: up to 100,000 characters.
- **Clear Done** (2026-11-30; the Done header's Clear button and the palette's Tasks: Clear
  Done Tasks…) deletes the Done tasks shown (all, without a label, or of one label) after a confirmation
  that names their number. Rust deletes only those of the confirmed tasks that are still Done
  (`tasks_clear_done`), so one reopened meanwhile stays. It clears the local board only (JIRA
  issues are on their own board, [039](039-tasks-jira-board.md)). Agent work
  goes as for a single delete ([036](036-tasks-agent-board.md)); a task whose folder has
  changes stays and the reason is shown. Clearing is never automatic.

## Editing and saving

- Title saves on Enter or blur; Escape reverts to the saved title; an empty title shows a
  validation message and is never sent. The description saves 600 ms after typing pauses and
  on blur. Text typed during a save stays a draft until a save of exactly that text succeeds.
- A failed save keeps the draft, shows "Not saved" with the error and a Retry button, and
  marks the tab modified. Back waits for pending saves and stays on the details if one fails.
  Closing the tab or the window with drafts asks Save / Discard / Cancel, like the editor;
  Save retries through the optional plugin `save` member.
- Edit and Preview are explicit buttons. A task opens in Preview when it has a description,
  otherwise in Edit; focus never switches the mode.

## Markdown preview

Parsed with `@lezer/markdown` (already installed through `@codemirror/lang-markdown`; now a
direct dependency, shared chunk with the editor) into a fixed set of elements: headings,
paragraphs, emphasis, strong, strikethrough, inline/fenced code, lists, task-list markers
(disabled checkboxes), block quotes, rules and breaks. Raw HTML is shown as text. Links and
images are inert text with the URL as a tooltip: the panel never navigates or loads anything.
No `dangerouslySetInnerHTML` is used.

## Interaction

- Rows: a drag handle, the labels as colored chips, the title (full title as tooltip), and
  the priority as a colored icon (chevrons up for highest and high, two lines for medium,
  chevrons down for low and lowest, as JIRA draws them; JIRA's older Blocker … Trivial names
  map to the same five, others are medium), named on hover and for screen readers. Mozaik
  draws the icons itself: JIRA's icon URLs are never loaded. A JIRA issue's key follows a
  square in its project's color (the board's projects take the palette in name order, so up
  to six never share one); a local task names no source, since the local board shows only
  local tasks. On the board a card is the title (three lines at most), its labels, and a
  footer of the key, the agent's state and the priority at the right; at list width the same
  parts make one row. Clicking or Enter opens the
  details in the panel. No context menu.
- Drag starts on the handle and follows window pointer events (HTML5 drag-and-drop would be
  intercepted by the native window drop handler). Since the tenth review a card follows the
  pointer and the row leaves the list, which opens a slot at the drop position. Targets are positions between rows of any section and the
  header of a collapsed section (append). Escape, pointer cancellation or a drop outside the
  sections changes nothing. Labels never change by dragging.
- Keyboard: Up/Down move between rows; Ctrl+Up/Down moves the focused task within its
  section (with Left Ctrl as workspace key, Ctrl+arrows stay spatial focus, as for the File
  Manager; see [decision 007](007-workspace-shortcuts.md)); Delete on a focused row asks for confirmation. Inputs, the Markdown editor and
  dialogs never receive these actions. Status changes without dragging use the details.
- Quick add gives a new task the shown label, if one is shown, and none otherwise. A
  selection with no tasks shows the empty sections (tenth review); tasks are added
  from a section header's `+`.
