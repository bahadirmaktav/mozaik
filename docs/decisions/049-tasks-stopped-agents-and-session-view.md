# 049 — Tasks: stopped agents, the session view and the commit message

On 2026-12-17 the user found the task statuses inconsistent and asked for a sign of an active
session on the card, a clearer session view, commits that say what was done and a JIRA comment
whose heading is in the comment's language. The rules below change
[040](040-tasks-one-board.md), [047](047-tasks-one-merge-request-and-finish.md) and
[048](048-task-agents-in-a-terminal.md) where they differ.

## Statuses

Before, a task whose agent was stopped, failed or ended stayed in In Progress with no way out but
a new turn, Cancel left its card there without a session, and a Done card could not go back.

- **A working agent moves its card; a stopped one's card is the user's**, on the board or with
  Status. A move means what its column says:

  | To          | What happens                                                             |
  | ----------- | ------------------------------------------------------------------------ |
  | In Progress | Only the card moves                                                      |
  | In Review   | To Review: the changes are committed and published                       |
  | Done        | Finish; it asks first when the last turn was not committed               |
  | To Do       | After a question the session and its clean folder go; work starts afresh |

- A **Done** task goes back to To Do only, which removes the record of its closed session.
- Rust allows through `tasks_move_task` and `tasks_update_task` only what changes the column
  alone (`AgentWork`), so MCP cannot skip the rest.
- A failed publish is now saved as **Publish Failed**. The state machine refused the change from
  Running, so the session stayed Running and its error and Retry were lost.
- **At start** a session left working by a crash is Interrupted, and one that was writing its
  JIRA report closes without it. `task-agents/owner.lock` is held while Mozaik runs, so a second
  Mozaik on the same data leaves the first one's agents alone.

## A Done task's session always closes

Done ends the agent's terminal at once. The session closes when the JIRA comment is sent, or at
once without one. Two cases could leave it open:

- **The comment's turn hangs or waits for an answer**: after 10 minutes its process is ended, the
  issue still moves to the status for Done, and the session closes without a comment. A process
  that ends before its answer closes the same way.
- **The folder cannot be checked or removed**: the session closes with Cleanup Required, and the
  folder stays.

## The session on the card and in the details

- A small **dot** at the card's right, on the title's line and centered above the priority icon: blinking while the agent works, amber when it
  needs the user, red after a failure, green while its terminal is open, gray when only the
  conversation is kept, none without a session or once it closed. The words beside it stay only where the column
  does not say it already. Screen readers get them as the card's description.
- The card has **no drag handle**: a press that moves more than 4 px carries it from anywhere, and
  a click opens its details. This replaces the handle of [005](005-tasks.md).
- Cancelled is now called **Stopped**. Cancel also moves the task back to To Do, and Continue and
  To Review are there after a failed turn too.
- A new look of the details (title and Status above the tabs, opening on Session, a session bar
  with one primary action and a menu) was tried and **taken back the same day**: the user did not
  like it and will name the changes one by one. The details look as before; do not bring it back.

## Commit message

The agent is told to end its answer with a commit message, and Mozaik commits. An answer without
one was committed as `chore: apply agent changes`.

- A message in an earlier text of the turn, or in a block without the `commit` tag, counts.
- With changes and no message, the agent is asked for it once, in its terminal, before the commit.
  A draft the user was typing there at that moment is sent with the request; this was accepted as
  rare.
- Without an answer the subject comes from the task's title.

## JIRA comment

The whole comment is in the language of the issue, its heading too (`h3. Değişiklikler`).

## Trying it without an agent

`npm run tasks:sandbox` runs Mozaik with a fake `claude`, the JIRA mock, a demo repository and its
own app data. Words in the prompt end its turn in another way (`nocommit`, `fail`, `interrupt`,
`slow`). It covers local work only, not GitLab.
