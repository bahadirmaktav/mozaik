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
    saved beside the setting (for example `1h 30m`, with `adjustEstimate=auto`).
- These writes run only after an agent state change caused by Start/Schedule/follow-up or the
  user's Done action. They never poll. A JIRA failure is recorded on the agent session or
  returned as a warning; it never rolls back local Done or deletes preserved work.
- Title, description, priority and labels remain JIRA-owned and read only in Mozaik.
- `mozaik --mcp` is a stdio MCP server in the existing executable. It exposes only
  the Tasks tools: `tasks_list`, `tasks_add_local` (a local task at the end of To Do, with
  an optional description, priority and labels), `tasks_search_jira` (the same search of the
  user's open assigned issues as the add dialog), `tasks_add_jira`,
  `tasks_list_gitlab_projects` (the group's projects, as the Start work form reads them),
  `tasks_start_local`, `tasks_start_remote`, `tasks_schedule_local` and
  `tasks_schedule_remote` (the Start work form's Schedule: the same checks and
  `task-schedules.json`; the time is RFC 3339 with an offset, one without is refused since the
  agent's and Mozaik's time zones may differ), `tasks_list_schedules` and
  `tasks_cancel_schedule`. Each JIRA or GitLab request is one tool call's, as a search or start
  in the panel is the user's; nothing polls. MCP does not move, edit or delete tasks: Done
  and deletion stay the user's in the panel. A short-lived
  token and a watched app-local folder forward each explicit call to one running Mozaik
  process, where the normal Tasks/JIRA/agent validation and storage code runs. It opens no
  socket, gives the renderer no permission, and refuses action when Mozaik is not running.
  The stdio endpoint supports both the modern `2026-07-28` `server/discover` flow and the
  legacy `2025-11-25` `initialize` flow.
- Settings → General → MCP lists Codex, Claude and OpenCode and adds, repairs or removes a
  user-level `mozaik` server that runs this Mozaik executable with `--mcp`, only when the user
  presses a button (`mcp_clients.rs`). The renderer names only a known client and action.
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
