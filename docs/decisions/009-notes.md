# 009 — Notes (V0.6, notes folder in the twelfth review)

Specification: local `.plans/Tessera_v0.6_Plan.md`, section 4. The twelfth review replaced
the original store (one `notes.json` in app data) with a folder of Markdown files. The
thirteenth review dropped the word "vault" and the comparison with other note apps: Mozaik
shows the notes of a folder the user chooses and adds nothing of another application.

## Model

- The user chooses a **notes folder** in Workspace Settings → Notes, or
  from the Notes panel while none is chosen. It is the `notesFolder` preference
  (`preferences.rs`), an absolute path.
- A **note** is a `.md` file of the notes folder; its file name without `.md` is its title and its text
  is the Markdown content. A **group** is a subfolder, and groups nest. Entries whose name
  starts with a dot (such as `.git` or `.trash`) and other files are not shown. Links are
  not followed.
- There is no `notes.json`, schema, seed note, manual order or saved selection any more:
  the files are the data. Groups come first, then notes, both by name. The old `notes.json`
  is not read or migrated (the user chose to drop it); it stays where it was.

## Storage (`notes.rs`)

- The renderer names notes and groups by their path relative to the notes folder, `/`-separated.
  Every command reads the notes folder from the preferences again and resolves the path component
  by component (valid names, no dot entries, no `..`); a note's canonical file must stay
  inside the folder.
- Reading and saving use the text document rules (`files.rs`): UTF-8 with or without BOM,
  LF/CRLF kept, binary or mixed line endings refused, a save only while the file still has
  the revision that was read, under the cooperating-writer lock, through an atomic replace.
- Creating, renaming and moving never replace an existing name (`create_new`,
  `rename_no_replace`); a change of case only is a plain rename. A group cannot move into
  itself.
- Removal moves a note, or a group with everything in it, to the Trash (never a permanent
  delete), after the panel asked.
- The scan stops at 16 levels and 20,000 entries and then says the folder is not listed
  completely.

## Panel

- One Notes panel per application, like Tasks: opening it again focuses the existing panel
  (also in another window).
- The tree beside the page lists groups and notes; a group opens with a click, Right/Left or
  Enter. The header's new-note and new-group buttons (file and folder icons) create in the
  selected group (the group of the selected note; a click on the free space selects the
  folder's top). As in a file explorer, and since the thirteenth review without a dialog, a
  name field opens first in that group: Enter or leaving it creates, Escape or an empty name
  cancels, and a refused name (such as one that exists) keeps the field open with the reason.
  Rename edits the name in its row the same way. The right-click menu offers New Note, New
  Group (on groups), Rename and Move to Trash; F2 and Delete do the same on a focused row. Below 460 px of width the tree stacks above the page.
- The page has the title (Enter or blur renames the file, Escape reverts), a **Group** select
  that moves the note, Edit / Preview and Move to Trash. A note opens in Preview when it has
  text and in Edit when empty; the choice is kept per note for the session. Preview is the
  safe Markdown renderer shared with Tasks.
- Edit is a CodeMirror editor (`NoteEditor.tsx`, since the review after v0.10.0; it was a
  plain text area) with Markdown highlighting and the editing shortcuts of the Text Editor
  and the Code Editor (`text-editor/editing.ts`, [016](016-tabs-and-editors.md)): Ctrl+L,
  Ctrl+D, Ctrl+Alt+Up/Down, Alt+click and Shift+Alt+drag, Ctrl+K Ctrl+C / Ctrl+K Ctrl+U,
  Find / Replace (Ctrl+F) and undo. They are rebound in the same Editors section of
  Workspace Settings. Text set by Reload from Disk is not a draft. Go to line, line numbers
  and language features stay in the editors.

## Autosave and safety

- Content saves 500 ms after typing pauses and on blur. A draft is shown until a save of
  exactly that text succeeds, so typing during a save stays pending.
- If the file changed on disk, the save is refused and the page offers **Reload from Disk**
  (drop the unsaved text) or **Overwrite** (write it over the file); nothing is overwritten
  without that choice.
- The folder and its groups are watched; another program's changes list again and reload notes
  without unsaved text. Renaming or moving saves unsaved text first.
- Closing the panel or the window waits for pending saves (`settle`); only a failed save
  leads to the Save / Discard / Cancel question.

## MCP

`mozaik --mcp` (decision 046) has three Notes tools, so an agent can file what the user works
on into the notes without permission to write the folder itself, under the panel's rules:

- `notes_list`: the groups and notes the panel lists (paths, titles, modification times).
- `notes_read`: a note's text and its revision.
- `notes_write` (`notes.rs`'s `put`): a new path creates the note and its missing groups,
  never replacing a file; an existing note gets the text appended after a blank line, or is
  replaced only with the revision it was read at. Names, folder bounds, the size limit
  (checked before anything is created), the note's encoding and line ending, and atomic saves
  are the panel's. The folder watch shows the change in an open panel; a note with unsaved
  text there waits for Reload or Overwrite as for any other program's change.

Renaming, moving and the Trash stay the panel's (the Trash asks first), and there is no search
tool: the names are listed and the agent reads the notes it needs.

## Not verified

Browser tests use an in-memory notes folder. The native dialog, real files and watcher, Trash,
case-only renames on Windows and the cross-window panel claim have not been exercised in the
desktop app ([VALIDATION](../VALIDATION.md)).

## Changed on 2026-12-18

- A note's page has the Text Editor's bar at its bottom: path, Source/Split/Preview (with the
  Markdown preview shortcut), cursor and unsaved state. Split shows the text beside its preview,
  and a link to another note shows that note.
- A note or group moves by dragging it onto a group or the free space; the group list of the page
  is gone, and Move to Trash is an icon. The list's buttons show while it is hovered, and the right
  click menu also adds notes and groups beside a note and on the free space.
