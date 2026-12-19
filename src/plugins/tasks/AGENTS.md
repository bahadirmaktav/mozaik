# Tasks

The repository's `AGENTS.md` applies too. Paths are from the repository root unless they are
files of this folder.

## Boundaries

- Tasks is one application-wide panel over tasks with labels (shown all, without a label or
  by one label; `docs/decisions/038-tasks-labels.md`), four statuses (To Do, In Progress, In
  Review, Done), manual order,
  priorities and a Markdown description, stored in one local JSON file owned by
  Rust. Never delete a task without confirmation, never overwrite a damaged or newer
  `tasks.json`, and keep search, other filters, due dates, reminders, subtasks, task context
  menus, sync and SQLite out of scope (see `docs/decisions/005-tasks.md`). From 900 px it is a
  Kanban board whose tasks can be handed to one coding agent session each, in a local worktree
  or a GitLab clone that publishes one merge request and never opens another, or, without a
  repository, in an empty folder of the task's own whose files are never removed (`055`); agent work moves
  its card to In Progress and In Review, the user moves it only while the agent is stopped (In
  Review commits and publishes, Done finishes whatever its merge request's state, To Do, as
  Cancel, ends the session after a question and keeps unfinished work: committed to the local task
  branch, or its folder set aside), a Done task's session is closed, deleting a Done task never
  fails over its folder, and dirty or unpushed task
  folders are never removed (`docs/decisions/036-tasks-agent-board.md`, `047`, `049`, `050`).
  A task without agent work moves freely, and To Do → In Progress starts its agent with the
  Start work choices kept for it. A new task is local or
  one of the user's assigned JIRA issues, picked by searching; a JIRA task's title,
  description, priority and labels are JIRA's and read only, Start work's prompt is made from
  the task and the user may only add to it, its choices are read only once started, and its column is Mozaik's alone (`docs/decisions/040-tasks-one-board.md`).

## Files

- `Tasks.tsx`: the panel; `ListScreen.tsx`: the list and the board, with dragging; `TaskDetail.tsx`:
  the side panel; `QuickAdd.tsx`; `moves.ts`: what a move between columns does; `parts.tsx`: small
  shared pieces.
- `StartWorkForm.tsx` and `AgentSetup.tsx`: starting an agent and its choices once started;
  `StartActions.tsx`: Start and its time, in the details' header;
  `PromptBox.tsx`: the additional prompt and the saved ones;
  `SessionView.tsx`: the agent's session, whose terminal always reaches the details' bottom edge:
  nothing but the details' own size may change its size (`session.css`); `agentSessions.ts`: the sessions from Rust events and
  their notifications; `agentTerminals.ts`.
- `store.ts`: the shared document, per-view state and unsaved drafts; `model.ts`: pure grouping.
  Show saved state only; a draft stays until the exact text was saved.
- `IntegrationSettings.tsx`, `integrations.ts`: the GitLab and JIRA connections.
- `src/services/tasks.ts`, `taskAgents.ts`, `taskGitlab.ts`, `taskJira.ts`: the adapters.
- `src-tauri/src/tasks/mod.rs`: versioned `tasks.json`, validation, load repair, locked
  read-modify-write with atomic save; `saved.rs`: the settings kept by label and the saved prompts.
  `agents.rs`: sessions, with `agents/workspaces.rs` (worktrees and branches), `agents/folders.rs`
  (work without a repository), `agents/instructions.rs` (what every agent is told) and
  `agents/commits.rs` (commit messages and merge request descriptions). `agent_processes/`: `starts.rs` has Start work's commands, `launch.rs` starts,
  `output.rs` reads, `turns.rs` ends a turn (commit, push, JIRA report), `models.rs` lists models
  and profiles, `mod.rs` has the commands. `agent_terminals.rs`: the agents' terminals and the
  conversation files that say when a turn ends. `gitlab.rs`, `jira.rs`, `jira_markup.rs`:
  connections. `schedules.rs`: the scheduled starts (`task-schedules.json`). `mcp.rs`,
  `mcp_clients.rs`: `mozaik --mcp` and its registration.

## Checks

`npm run check`, then `npx playwright test tasks-`. Decisions: `docs/decisions/README.md`; native checks:
`docs/validation/tasks.md`.
