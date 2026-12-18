# 055: Tasks: work without a repository, and saved prompts

Status: accepted (2026-12-18). The user has tasks that belong to no repository, and texts they add
to the prompts of many tasks.

## Work without a repository

- **Workspace → No Repository** asks for no repository, branch or project. The agent starts in an
  empty folder named by the task, beside the worktrees in Mozaik's agents folder. It is told that
  the files there are the result; nothing is committed and no commit message is asked for.
- **Only an empty folder is removed.** On Done a folder with files stays and the notice says where
  it is; it is no cleanup to do. Cancel sets it aside (`<task id>-kept-1`), so the task can start
  again. Deleting a task that is not Done is refused while its folder has files, as with a worktree.
- A JIRA task's comment on Done is written from the session and the folder's files. A scheduled
  start, the choices kept by label and a move to In Progress work as with a repository.
- Not done: the MCP server's `tasks_start` still needs a repository or a GitLab project.

## Saved prompts

- **Saved Prompts** above the additional prompt lists them: a press adds the text after what the
  task has, the field below saves the task's text under a name, and the bin deletes one after a
  question. A name in use is written over only after a question too.
- They live in `tasks.json` (`preferences.prompts`), written by Rust under the same lock and atomic
  save; at most 100, 32 KiB each. The field is optional, so the schema keeps its version. A task
  gets a copy: changing or deleting a saved prompt changes no task.
