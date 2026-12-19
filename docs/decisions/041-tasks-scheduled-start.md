# 041 — Tasks: a scheduled Start work

The user asked on 2026-12-05 to choose, in a card's Agent section, a date and time at which the
task's agent work starts, and to have it start then.

> Since 2026-12-19 the time is a calendar icon and Start / Schedule a play icon in the details'
> header, on every tab while the task has no agent work, instead of the form's action row with
> **Run at**. Start first saves what is being typed. Delete is an icon there too, and the header
> says only what is not saved. The calendar is colored
> while a time is chosen, and its Clear goes back to now. The details have a close button only
> where they cover the whole panel (under 620 px).

## Decision

- **Where:** Start work's action row has **Run at**, a field beside the button that opens
  Mozaik's own date picker (a month of days, the past ones disabled, then the hour and minute,
  Clear and Done; `DateTimeField.tsx`) in the theme's colors instead of the WebView's
  `datetime-local` popup, which WebView2 and WebKitGTK draw in their own style. Empty, the button is **Start** and starts at once, as before. With a time, the button
  is **Schedule**: the same start request (workspace, agent, model, effort, repository or
  project, branches and the prompt) is kept to run at that time. The time is the user's local
  time, sent to Rust as milliseconds since the Unix epoch.
- **Kept by Rust:** `tasks/schedules.rs` keeps one entry per task in `task-schedules.json` in app
  data (atomic save, under a gate and a `task-schedules.lock` shared with other Mozaik
  processes; a damaged file is left unchanged and refused). Scheduling checks what Start would
  check before anything runs: a future time within a year, the task exists, is not Done and has
  no agent session, a non-empty prompt, the branch name rule, and that a local repository is not
  one of Mozaik's task folders. A new time for the same task replaces the kept one.
- **Started by Rust:** one thread per process waits for the earliest kept time (woken when the
  entries change, and looking at the clock at least every 30 s, because a suspended computer's
  sleep does not count in a timed wait). A due entry is taken out of the file under the lock (so
  one process starts it) and runs through the same `task_agent_start_local` /
  `task_agent_start_remote` as the user's Start. Nothing else runs: no network request and no
  process until the time the user chose.
- **Only while Mozaik runs.** A time that passed while Mozaik was closed starts at Mozaik's next
  start: the user asked for the work to run, and starting it late is closer to that than
  dropping it silently. The detail says so.
- **Failure waits for the user.** A start that fails at its time (the task was set Done, an
  agent session exists, Git or GitLab refused) keeps its entry with the error and is never
  retried on its own. The card shows **Schedule Failed** and the detail the error, with
  **Dismiss**. A deleted task's schedule goes with it (`task_agent_discard`), also one found
  due after the task was deleted.
- **In place of the form:** while a task has a schedule (and no session), its Agent section
  shows the scheduled time and the start's settings with **Cancel Schedule**; the card shows a
  **Scheduled** badge with its local date and time. To change the time or settings the user
  cancels and schedules again; cancelling restores that schedule's complete form request,
  including a branch name the user typed, rather than rebuilding the form from defaults.
  Windows follow `task-schedules-changed` events.

## Not done

Repeating schedules, a schedule for a follow-up turn, waking the computer, or running while
Mozaik is closed (that would need an OS scheduler entry, a background command runner the
product boundaries exclude).
