# 050 — Tasks: Cancel, Clear Done, even fields and corner notices

On 2026-12-17 the user asked for the changes below. They change
[036](036-tasks-agent-board.md), [044](044-window-toasts.md) and
[049](049-tasks-stopped-agents-and-session-view.md) where they differ.

## Cancel abandons the work

Cancel was offered only after the agent stopped, and a folder with changes refused it, which is
what a cancelled turn nearly always leaves.

- Cancel is there **while the agent works too**. After a question it stops the agent, removes the
  session and its folder, and moves the task to To Do (`task_agent_cancel`). Moving a card to To Do
  does the same.
- **Nothing written is lost.** A local task's unfinished changes are committed to its task branch
  (`chore: keep unfinished work on <title>`), then the worktree goes. Nothing is pushed. A folder
  that still cannot be removed, and a clone with unpushed work, is renamed to `<task id>-kept-<n>`
  beside its place, so the task can start again; a notice names it.
- A clone with commits that were never pushed (a first push that failed) now counts as unpushed.

## A Done task always goes

Clear, and Delete on a Done task, removed nothing when the task's folder had changes or its Git
link was broken. The task and its session now go in every case. The folder is removed only when
it is verified clean; otherwise it stays on the disk and a notice says where. Deleting a task that
is not Done is refused as before.

## Notices in the corner

- Tasks asked with the WebView's own `confirm` at the top of the window. Its questions are now
  toasts (`confirmAction`). Unlike a file conflict, the user's own press brings one up, so it takes
  the focus, on the button that changes nothing; Escape is the same answer.
- Failed actions, saves and starts are the window's notice instead of lines in the panel. What a
  field refuses as it is typed (an empty title, the branch rule, a branch conflict) and the saved
  state of a schedule or a publish that failed stay where they are.

## The details

- Title, Status, Priority and Labels have one height and text size; the last three are equal
  columns. The description reaches the panel's bottom and scrolls inside its box.
- JIRA's priority is the local select, disabled.
- The header is framed on all four sides in its source's color: the JIRA project's, or the accent for a
  local task.
- The session's actions are icons, named on hover and for screen readers.
- Base ref is called **Base branch**.
