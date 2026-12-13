# 040 — Tasks: one board, JIRA issues added one by one

> The read-only workflow boundary below is extended only by the opt-in agent workflow writes of
> [046](046-tasks-workflow-and-mcp.md). JIRA-owned task fields remain read only.

Decision [039](039-tasks-jira-board.md) gave Tasks two boards that never mix: a local one and a
JIRA board that mirrored every issue assigned to the user on a configured JIRA board, with
JIRA's columns, transitions, edits and Log work. In use this split the work in two. An issue
worked on with an agent and a local task never shared a column, and the JIRA board showed every
assigned issue rather than the ones the user was working on. The user asked on 2026-12-03 for
one board with fixed columns, where a new task is either local or a JIRA issue the user picks,
JIRA's fields are only shown, and the agent's work moves the card.

## Decision

- **One board, four columns:** To Do, In Progress, In Review and Done (`todo`, `in_progress`,
  `in_review`, `done`). From 900 px they are Kanban columns; below that they are sections, as
  before. Local tasks and JIRA tasks share the columns, the manual order, the label filter (All
  / No Label / one label), Clear Done and Delete. The Local/JIRA toggle and the mirrored board
  are gone.
- **Adding:** a column's `+` (or the palette's New Task) opens the quick add. With JIRA
  connected it offers **Local | JIRA** (the palette also has Add JIRA Task):
  - **Local** is a title, as before.
  - **JIRA** searches the user's open assigned issues
    (`assignee = currentUser() AND resolution = Unresolved`). It lists them all when the form
    opens, and as the user types (after 400 ms) a JQL `text ~` search. A query shaped like an
    issue key (`moz-12`) also asks for that key alone, because JIRA refuses a JQL key that does
    not exist.
  - An issue already on the board is listed but cannot be added again (Rust refuses it too).
    The issue picked goes to the end of that column.
- **A JIRA task is JIRA's, read only:** title (its summary), priority (JIRA's name, with
  Mozaik's Low/Medium/High level from it for the card's icon), labels and description
  (converted from wiki markup to Markdown by `task_jira_markup.rs`). Rust refuses a title,
  description, priority or label change of a JIRA task.
  - The details show these as text, with the issue key, its URL in the tooltip and JIRA's
    status as a badge.
  - JIRA's description is the task's description; the task's own `descriptionMarkdown` stays
    empty.
- **The agent's prompt is the last field of Start work, under Agent** (the user asked on
  2026-12-03, replacing a separate "agent brief" field in the task's details). It shows the
  whole text the agent is given, so nothing is added out of sight. It is Markdown in the
  description's box: shown as a preview, with Edit and Preview at its bottom right.
  - Made from the task until the user edits it: `Task: KEY summary` and JIRA's description for
    a JIRA task, `Task: title` and the description for a local one.
  - Edited, it is the task's `agentPrompt`, saved 600 ms after typing pauses and on Start; a
    refresh or a description change leaves it. **Reset** forgets it (`agentPrompt: null`) and
    the made prompt shows again, with the task's current text.
  - Start needs a prompt that is not empty. How the agent works (on its own, without asking)
    stays Rust's instruction to every agent.
- **Status is the board's.** Moving a JIRA card (drag, the details' Status, the agent) changes
  nothing in JIRA. Writing the column back to JIRA through a transition may become a setting
  later; it is not part of this decision.
- **Agent work moves its card** (this reverses 039's "agent work never moves a card"):
  - Starting the agent, or a follow-up, moves the card from To Do or In Review to In Progress.
  - The end of a turn (the session's Review, also after a remote merge request was opened or a
    publish retried) moves it from To Do or In Progress to In Review.
  - Done stays the user's: an agent never moves a card into or out of Done. Dropping agent work
    on Done still runs the completion checks and cleanup of decision
    [036](036-tasks-agent-board.md) first. Since [047](047-tasks-one-merge-request-and-finish.md)
    a card with agent work is moved by hand only from In Review to Done (or Finish), and a Done
    task's session is closed.
  - Rust makes the move where the session's state changes (`task_agent_processes.rs`, `update`
    and the two starts), so it happens whether or not the panel is open. It is the end of that
    column. A failed save leaves the agent work as it was.
- **Refresh** reads the JIRA tasks on the board again (`issuekey in (…)`, 100 at a time; if
  JIRA refuses the batch because a key no longer exists, each issue is read on its own). It
  runs on the toolbar's refresh button (an icon, with the date and time of the last successful
  refresh of this session beside it, as `05/12/2026-08:53`; it turns at least once, and a press while it turns does
  nothing), the palette's Refresh JIRA Tasks, and when the panel opens
  with JIRA tasks on the board. It updates the read-only fields and keeps the column, the order
  and the edited prompt. An issue JIRA no longer returns is marked "not found" and kept until the user
  removes it. Nothing polls.
- **Removing** a JIRA task (Delete in the details, the Delete key, Clear Done) takes only its
  card off the board; the issue stays in JIRA. A task with agent work loses it first, as a
  local one does.
- **Connection:** Settings → Tasks asks for the JIRA origin and a personal access token only.
  The board ID is no longer needed; an old `tasks-jira.json` with one still reads.

## Data

`tasks.json` is schema 3:

- `Status` gains `in_review`.
- A JIRA task's `jira` is `{origin, key, url, descriptionMarkdown, statusName, priorityName,
updated, missing}`. The task's `title`, `labels` and `priority` mirror JIRA's, and its
  `descriptionMarkdown` is empty.
- Every task may have `agentPrompt`, the prompt the user wrote in Start work (below).
- `preferences` holds only `selection`. `jiraBoard`, `preferences.mode` and
  `preferences.jiraSelection` are gone.

A schema 2 file is converted on load (a schema 1 file through 2 to 3). The JIRA board's
mirrored issues are dropped, except those with an agent session (a `task-agents/<id>.json`
beside `tasks.json`). Dropping those would leave their worktree or clone behind, and a task
folder with changes is never removed silently. They become cards:

- at the end of their status column;
- with JIRA's converted description kept read only.

On the first save the old file is kept as `tasks-v2.json`, as 038 kept `tasks-v1.json`. An
older Mozaik refuses the new file without changing it.

## Network

The JIRA requests are now only these, each on the user's action:

- connect: `GET /rest/api/2/myself`;
- search, as the user types in the add form: `GET /rest/api/2/search`;
- add: `GET /rest/api/2/issue/{key}`;
- refresh: `GET /rest/api/2/search` with `issuekey in (…)`, or the issue on its own.

Nothing is written to JIRA. The agile board API, transitions, edits, worklogs and the
wiki-markup preview command are gone.

## Out of scope

- Writing the column, fields, comments or worklogs to JIRA, and time tracking.
- Issues not assigned to the user, and periodic refresh.
- Mozaik's own labels or priority on a JIRA task.
