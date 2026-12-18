# 039 — Tasks: a local board and a JIRA board

> **Superseded by [040](040-tasks-one-board.md) (2026-12-03):** one board with To Do, In Progress,
> In Review and Done; JIRA issues are added one by one and shown read only; agent work moves
> its card; nothing is written to JIRA. This record describes v0.21.0.

Until now JIRA issues were imported as tasks among local ones ([036](036-tasks-agent-board.md)).
A JIRA task was half JIRA's and half Mozaik's: its column could differ from JIRA's until the
next import, so imports needed rules for who wins, and Start and Done offered transitions on
top. The user asked for two separate boards instead (2026-11-30): a local one with Mozaik's
own labels and priorities, and a JIRA one that works like the JIRA board itself, where every
change goes to JIRA. The user also asked that starting or finishing agent work move no card:
the user places a card, and the agent state on it (Running, Review, …) says the rest.

## Decision

- The Tasks toolbar switches between **Local** and **JIRA**. The choice is kept in
  `tasks.json` (`preferences.mode`). The boards never mix: local tasks have no JIRA fields and
  JIRA issues are not on the local board, its labels, Clear Done or quick add.
- The **local board** is decision [005](005-tasks.md) with labels ([038](038-tasks-labels.md)):
  Todo / In Progress / Done, Low/Medium/High, manual order.
- The **JIRA board** shows the issues assigned to the user on the configured board
  (`assignee = currentUser()`), open or resolved in the last 14 days, in the board's order:
  - **Columns** are the board's (`/rest/agile/1.0/board/{id}/configuration`); each takes the
    status category of its first status (`/rest/api/2/status`), which says which column is
    Done. An issue whose status no column has, and one kept for agent work after it left the
    board, shows under **Other**, which takes no drops.
  - **Moving** a card to another column (drag or the details' Status) applies the issue's
    transition that leads to one of that column's statuses. Without one, or when JIRA refuses
    (a required field, for example), JIRA's reason is shown and the card stays. The order
    within a column is JIRA's rank; Mozaik does not reorder.
  - **Title, description, priority and labels** are edited in the details and saved in JIRA.
    The description is edited as JIRA keeps it, **wiki markup**, and previewed through Rust's
    converter (`tasks/jira_markup.rs`), so nothing is lost by a round trip through Markdown. It
    is saved when the field is left, not while typing (each save is an entry in JIRA's
    history). Priorities are JIRA's list (`/rest/api/2/priority`); JIRA refuses labels with
    spaces, so Mozaik does too.
  - **No overwrite:** before an edit Rust reads the issue's `updated`; if JIRA's changed since
    Mozaik read it, the issue is read again, the edit is refused, and the user changes it
    again on the fresh text. After every move or edit the issue is read again.
  - **Refresh** (toolbar or palette) reads the board, and so does showing the JIRA board
    (the panel opening on it, or switching to it). Nothing polls; JIRA's changes made
    meanwhile appear on the next refresh. An issue the refresh no longer returns goes, unless
    it has agent work: that one stays, off the board, until the user deletes Mozaik's copy.
    An issue on the board cannot be deleted in Mozaik.
- **Labels filter** the JIRA board as they do the local one (all, no label, one label),
  from JIRA's labels on the user's issues. Each board keeps its own selection
  (`preferences.selection` and `preferences.jiraSelection`); a label no issue has any more
  shows all. Columns stay when the filter empties them. (Added 2026-11-30 at the user's
  request.)
- **Agent work never moves a card**, on either board: Start no longer moves the task to In
  Progress or applies a JIRA transition, and a turn's end changes no column. Moving agent
  work to Done (a local Done, or a JIRA column whose category is Done) still runs the agent's
  completion checks and cleanup first (decision 036); on the JIRA board the transition follows
  only after they passed.
- Done no longer offers a JIRA comment or worklog.
- **Time tracking and Log work** (added 2026-11-30 at the user's request): the details show,
  under the description, the issue's `timetracking` (logged, remaining and original estimate
  as JIRA writes them, with JIRA's bar: logged against logged plus remaining), read only and
  read with the board. **Log work** there posts a worklog whenever the user likes, not tied
  to Done or any column: the time spent in JIRA's duration format (`w`/`d`/`h`/`m` parts,
  checked in Rust), the start time (the user's local time with its offset; now by default,
  as in JIRA's dialog) and an optional wiki-markup comment, with `adjustEstimate=auto` so JIRA lowers the remaining
  estimate as its own dialog does. The issue is read again after. Estimates are not edited in
  Mozaik and earlier worklogs are not listed. A worklog adds to the issue rather than
  replacing anything, so it needs no `updated` check.

## Data

`tasks.json` stays schema 2; the new fields have defaults, so the file the labels change wrote
reads as before. `preferences.mode` is `local` or `jira`; `preferences.jiraSelection` is the
JIRA board's label selection. A JIRA issue's task keeps its Mozaik
id (agent sessions are keyed by it) and has `jira.statusId`, `statusName`, `priorityId`,
`priorityName`, `descriptionWiki`, `updated`, `onBoard` and `timeTracking` (JIRA's strings and
seconds; empty by default); its `status` is the status
category and its `descriptionMarkdown` the converted preview. `jiraBoard` holds the columns,
priorities and refresh time. Tasks imported before this have none of the new fields: they
show under Other until the first refresh updates them by issue key or removes them.

## Network

Besides connect, the JIRA requests are the user's Refresh (or showing the JIRA board), a move
(transitions, then the issue), an edit (the issue's `updated`, the change, the issue) and the
user's Log work (`POST /rest/api/2/issue/{key}/worklog`, then the issue). The
import, transition list and Start/Done transitions are gone.

## Out of scope

Reordering by rank, issues not assigned to the user, other boards or quick filters, creating
or deleting issues, comments, editing estimates, listing or changing earlier worklogs, fields beyond title, description, priority and
labels, and periodic refresh.
