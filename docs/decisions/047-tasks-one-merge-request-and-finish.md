# 047 — Tasks: one merge request per task, Finish, and a JIRA report from the agent

On 2026-12-13 the user described how they work with remote tasks. After the agent's turn the
task is In Review with an open merge request. The user reviews it, then may ask for more in the
task's details or push changes themselves from elsewhere, merges the merge request on GitLab,
and finally marks the task Done. Done adds a JIRA comment or work log.

Three problems got in the way:

- A follow-up after the merge request was merged (or closed) opened a second, pointless merge
  request. `publish` only looked for an _open_ merge request of the branch and ignored the
  one the task already had.
- Commits pushed from elsewhere left the task's clone behind, so its next push was refused.
- The JIRA comment on Done was the session's last summary, which says little after a few
  follow-up questions.

The rules below change [036](036-tasks-agent-board.md), [040](040-tasks-one-board.md) and
[046](046-tasks-workflow-and-mcp.md) where they differ.

## Decision

- **One merge request per task.** The first publish with commits takes the branch's open merge
  request or opens one. Its `iid` is kept, and every later publish only pushes to it: Mozaik
  never opens another one, whatever its state. Each publish first reads its state again
  (`GET …/merge_requests/:iid`).
  - A **merged** merge request takes no more pushes. A turn's commit stays in the clone, and the
    session says so.
  - A **closed** (unmerged) one is pushed to but not reopened; the user may reopen it on GitLab.
- **The merge request's state is shown** on the card and in the details: Open, Merged or Closed.
  The details also have its Refresh. Nothing polls. The state is read only:
  - when the board opens, for its In Review tasks;
  - when the details open;
  - before an instruction is sent;
  - on Refresh;
  - at a turn's publish;
  - on Finish.
- **A merged merge request ends the work.** No instruction can be sent (Rust refuses it too),
  and Continue goes away. Only Finish is left.
- **Pulled before acting.** Before an instruction, and on Finish, the task branch is pulled
  with `--ff-only`:
  - a clone's branch from `origin`;
  - a local worktree's branch from its upstream, only when the user gave it one.

  This is a fetch of that one branch, then `git merge --ff-only FETCH_HEAD`, so the commits it
  brought can be listed. The session notes them. The agent gets their `git log --oneline` and
  `git diff --stat` before the user's text, while the session keeps the user's text as written.
  A branch that cannot be fast-forwarded is refused with nothing changed. A branch deleted
  with its merge is no error.

- **Columns by hand.** A task without an agent session moves freely, with one exception: To Do
  → In Progress starts the agent when Start work choices were kept for it. A task _with_ an
  agent session moves between columns only with its agent (start or instruction to In
  Progress, a turn's end to In Review), plus In Review → Done by hand or with **Finish**. The
  user may still reorder it inside its column. Rust refuses other moves
  (`tasks_move_task`, `tasks_update_task`, so MCP as well). The details' Status disables them.
- **Start work choices stay with the task** (`agentStart` in `tasks.json`, additive). These are
  the agent, model, effort, repository and base ref or project and target branch, and the
  branch as named there. They are written shortly after the user changes one in the details;
  lists that load and fill a field do not count. Moving the card from To Do to In Progress
  starts with them, or with its label's kept settings when it has none (the form offers
  those too), and with the prompt as the details show it. A start waiting for its time is
  replaced. Without either, the card just moves. A start that cannot run leaves the card in
  To Do and says why.
- **Finish (= a move to Done) is never held back by the merge request.** Rust:
  1. ends the agent's process;
  2. pulls the branch;
  3. reads the merge request's state;
  4. moves the task to Done;
  5. then either has the agent write the JIRA report, or closes the session at once.

  Closing removes the worktree or clone when it is clean (and, for a clone, pushed); otherwise
  the folder is kept with Cleanup Required. A Done task's session is **Closed**: nothing
  continues it.

- **The JIRA report is the agent's.** Settings → Tasks → _When the task is marked Done_ has
  **Add a comment** and **Then move the issue to** (a JIRA status, as _When agent work starts_
  has). Log work was removed (2026-12-15); an older Done choice of a work log reads as a
  comment, and its time is ignored. With the comment on, Done of a JIRA task sends the same
  session one more prompt. It asks the agent to review the branch's commits since the commit
  the work started from (`base_sha`, kept at start) and the merge request, change nothing, and
  answer in JIRA wiki markup with a short summary (no heading) and an `h3. Changes` bullet
  list, no other sections. When that turn ends, Mozaik adds the answer as a comment, moves the
  issue to the chosen status (also without a comment, or when the comment failed), and closes
  the session. While the agent writes, the card and the session header show **Writing JIRA
  Comment** in the running color; the card goes to the top of Done. The token stays in Rust,
  and the agent gets no GitLab or JIRA access. A failed or stopped report turn sends nothing.
  A JIRA failure is a message in the session; Done is not undone.
- **Errors show as the workspace's notice** (bottom right, decision
  [044](044-window-toasts.md)). Tasks' save failures, Done/Finish warnings and refused moves
  no longer use a banner above the board or the WebView's `alert`.

## Not done

- No polling of GitLab, no webhook, no merge or approval from Mozaik, no new merge request for
  a merged task (start a new task for new work).
- No rebase, no merge commit: a branch that both sides changed is left to the user.
- The report is not shown for approval before it is sent.
