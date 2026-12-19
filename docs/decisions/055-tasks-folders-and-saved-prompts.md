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

- The field under the additional prompt saves its text under a name; a name in use is written over
  only after a question. **Saved prompts**, the form's last field, names the picked ones and opens
  a list: each has a checkbox for the task and a bin that deletes it after a question.
- The agent is given the task, the picked prompts in the list's order, then the additional prompt.
- They live in `tasks.json` (`preferences.prompts`), written by Rust under the same lock and atomic
  save; at most 100, 32 KiB each. The field is optional, so the schema keeps its version. A task
  keeps the names it picked (`agentPrompts`) and is given their text as it reads at the start:
  deleting one removes it from the tasks; a started or scheduled agent keeps what it was given.
  (Until 2026-12-19 a press copied the text into the additional prompt.)
