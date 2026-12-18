# 046 — Tasks: opt-in JIRA workflow writes and a narrow MCP bridge

The one-board decision made JIRA issues read only and left workflow writes for later. The user
asked on 2026-12-07 to optionally align an agent's start and completion with JIRA, and to let an
external coding agent add a JIRA issue to Mozaik and start its work.

## Decision

- Settings → Tasks keeps three optional JIRA workflow choices in `tasks-jira.json`:
  - an empty **When agent work starts** value does nothing; otherwise Rust reads the issue's
    current status and available transitions, then applies the transition whose destination
    status (case-insensitive) or ID matches the value. The value is picked from a list, not
    typed: while Settings shows a connected JIRA, Rust reads `/rest/api/2/status` (one GET,
    each name once, in JIRA's order) and the list offers each as "Move to <status>". A
    saved value JIRA no longer lists stays offered as saved;
  - **When the task is marked Done** is Nothing, Comment, or Worklog. Comment sends the same
    agent session's final summary. Worklog sends that summary and the explicit JIRA duration
    saved beside the setting (for example `1h 30m`, with `adjustEstimate=auto`). Since
    [047](047-tasks-one-merge-request-and-finish.md) Comment and Worklog are two independent
    choices, and the text is a report the session's agent writes on Done after reviewing the
    branch and its merge request, not its last summary.
- These writes run only after an agent state change caused by Start/Schedule/follow-up or the
  user's Done action. They never poll. A JIRA failure is recorded on the agent session or
  returned as a warning; it never rolls back local Done or deletes preserved work.
- Title, description, priority and labels remain JIRA-owned and read only in Mozaik.
- `mozaik --mcp` is a stdio MCP server in the existing executable. It exposes only
  five Tasks tools, each what the panel does, through its commands and checks; few tools,
  since other modules will add theirs to the same server:
  - `tasks_list`: the board, the scheduled starts (with an RFC 3339 `atUtc`) and each agent
    session without its conversation (its count, pending approvals and summary stay).
  - `tasks_add`: a local task (title, optional description, priority, labels) or a JIRA issue
    by its key, as the panel adds one (it need not be assigned to the user), at the end of To Do.
  - `tasks_update`: a local task's title, description, priority and labels, and the column
    (To Do, In Progress, In Review) of a task that is not done. Done and deletion stay the
    user's in the panel: Done removes an agent's worktree or clone, deletion asks first, and
    the agents Mozaik starts may have this server too.
  - `tasks_start`: now, or at `at` (RFC 3339 with an offset; one without is refused since the
    agent's and Mozaik's time zones may differ) as the form's Schedule, in a local repository
    or a GitLab project named by its path in the group. The form's defaults apply: an existing
    local branch is worked on, a new one starts from the checked-out branch unless a base ref
    is given, and the target is the project's default branch unless one is given.
  - `tasks_cancel_schedule`: cancels or clears a task's schedule.

  Each JIRA or GitLab request is one tool call's, as a search or start in the panel is the
  user's; nothing polls. A short-lived
  The same server has the Notes tools of decision 009.
  A short-lived token and a watched app-local folder forward each explicit call to one running Mozaik
  process, where the normal Tasks/JIRA/agent validation and storage code runs. It opens no
  socket, gives the renderer no permission, and refuses action when Mozaik is not running.
  The stdio endpoint supports both the modern `2026-07-28` `server/discover` flow and the
  legacy `2025-11-25` `initialize` flow.

- Settings → General → MCP lists Codex, Claude and OpenCode and adds, repairs or removes a
  user-level `mozaik` server that runs this Mozaik executable with `--mcp`, only when the user
  presses a button (`tasks/mcp_clients.rs`). The renderer names only a known client and action.
  Codex and Claude are changed through their own `mcp get/add/remove` commands (Claude with
  `--scope user`); OpenCode's global `opencode.json` gets `mcp.mozaik` with an atomic write,
  and a config that is not plain JSON (comments, trailing commas) is left unchanged. A
  `mozaik` entry that does not run `mozaik --mcp` is a name conflict and is never changed; one
  pointing to another Mozaik path is offered as Repair. The setting is in General, not Tasks:
  the registered server belongs to the application, and tools other modules add later extend
  the same `mozaik` server, so the registration is never repeated per module.

## Network and data safety

JIRA POSTs use the configured origin, bearer token and same-origin redirect policy. MCP never
receives a JIRA or GitLab token and never edits `tasks.json` itself. Worktree, branch-name,
provider and prompt checks are exactly those of the normal Start commands.
