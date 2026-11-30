# 038 — Tasks labels instead of lists

Decision [005](005-tasks.md) gave every task exactly one list, with a permanent Inbox, and kept
tags out of scope. With JIRA imports ([036](036-tasks-agent-board.md)) that no longer fit: an
imported issue landed in the Inbox and its JIRA labels were dropped, so the user sorted every
issue by hand into a list that said less than JIRA already did. The user asked for labels that
are JIRA's on JIRA tasks (2026-11-30).

## Decision

- A task has **labels**: names in the order given, each once (compared exactly, as JIRA does;
  case is kept), trimmed, 1–80 characters, no control characters, at most 50. A task may have
  none. There is no label registry: the labels shown are those some task has, so no empty
  label lingers and none needs managing, renaming or deleting.
- A **JIRA task's labels are JIRA's**: read-only in Mozaik (Rust refuses a change) and replaced
  by every import, as its title, description and priority are. Invalid JIRA labels are left
  out rather than refused. A local task's labels are the user's. (Since decision
  [039](039-tasks-jira-board.md) JIRA issues are on a board of their own, where their labels
  are edited and saved in JIRA and filter that board with a selection of its own.)
- The panel shows **All Tasks**, **No Label** (the tasks without one, what the Inbox was) or
  **one label**; the selection is kept in `tasks.json` (`preferences.selection`), and a label
  no task has any more shows All Tasks. A task added while a label is shown gets that label.
- Cards show their labels as colored chips (a stable theme color per name, nothing stored).
  The details show them with a remove button each and an **Add label** field that suggests
  the labels in use (Enter or leaving the field adds).
- New List, Manage Lists and the quick add's list choice are gone.
- Order is unchanged: one `orderKey` per status across all tasks; a label shows its
  subsequence, and dragging never changes labels.

## Data

`tasks.json` is schema **2**: `tasks[].labels` replaces `tasks[].listId`; `lists` and
`preferences.selectedListId` are gone; `preferences.selection` is `{"kind":"all"}`,
`{"kind":"unlabeled"}` or `{"kind":"label","name":…}`.

A schema 1 file is converted when read: a task's list name becomes its one label, an Inbox
task (or one whose list is missing) gets none, the selected Inbox becomes No Label and another
selected list its label. Reading changes nothing on disk. Before the first save as schema 2,
the schema 1 file is copied to `tasks-v1.json` beside it (only once; a later copy never
replaces it). A list without tasks has nothing to carry and is not kept.

An older Mozaik refuses a schema 2 file as "saved by a newer Mozaik" and leaves it unchanged
(decision 005's rule); going back means restoring `tasks-v1.json`, which loses the changes
made since.

## Out of scope

Label colors chosen by the user, renaming or deleting a label across tasks, several labels
selected at once, label search, and Mozaik labels added to a JIRA task.
