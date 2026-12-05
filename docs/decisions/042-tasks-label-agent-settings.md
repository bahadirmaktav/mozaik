# 042 — Tasks: Start work settings kept per label

The user asked on 2026-12-05 that a task's labels bring the agent settings an earlier task with
the same label was started with: agent, model, effort, repository, base ref and branch.

## Decision

- **Kept when work starts.** A Start (or a Schedule) of a task with labels keeps its settings
  for each of those labels, replacing what the label kept before: the workspace (local or
  remote), agent, model and effort, then the repository, base ref and branch, or the GitLab
  project, target branch and source branch. Nothing is asked; the last start wins.
- **In `tasks.json`.** The settings live in the document's `preferences.agentDefaults`, by label,
  written by Rust (`tasks_remember_agent`) under the same lock and atomic save as every other
  change. The field is optional and ignored when absent, so the schema keeps version 3; an older
  Mozaik that saves the file drops it, which loses only these defaults. Rust checks the
  workspace and agent names and the text lengths and keeps at most 200 labels. A label no task
  has any more keeps its settings, so it brings them back when it is used again.
- **The branch is the task's own.** A new branch keeps its folder: `feature/fix-login` of the
  task "Fix login" is kept as `feature/{task}`, and the next task gets `feature/<its title>`
  (a name without the title keeps the part before its last `/`). An existing branch the agent
  worked on is kept as it is, for tasks that all go to one branch.
- **Offered, not forced.** The Start work form of a task with such a label starts with those
  settings (its first label that has some) and says which label they came from. A model, base
  ref, project or target branch that is no longer listed falls back to the usual default. The
  prompt is never kept: it is always the task's.

## Not done

A settings page to edit or forget a label's settings; settings by JIRA project or for tasks
without a label.
