# 036 — Tasks agent board: Kanban, coding agents, GitLab and JIRA

> Since [040](040-tasks-one-board.md) (2026-12-03) the board has four columns (To Do, In
> Progress, In Review, Done), JIRA issues are added one by one, and agent work moves its card
> to In Progress and In Review (never into or out of Done). The rules below on columns, JIRA and
> moves are updated by it. Since [047](047-tasks-one-merge-request-and-finish.md) (2026-12-13) a
> task keeps one merge request for good, Done is never held back by it, and the task branch is
> pulled (`--ff-only`) before each instruction and on Done.

The user approved a plan (kept outside the repository) that turns Tasks into a board where a
task can be handed to a coding agent and reviewed. It deliberately extends V0.4 (decision
[005](005-tasks.md)), which kept Kanban and JIRA out of scope, and the offline and process
boundaries of `AGENTS.md`. This record is the specification of what was built on
`feature/tasks-agent-board`.

## Board

- At a panel width of 900 px or more (a container query), the three status groups become
  `Todo / In Progress / Done` columns. Rows, order anchors and drag stay the same, so resizing
  never changes data; a narrow panel keeps the vertical list. Columns and cards look like a
  JIRA board: the title on top, the labels, issue key, agent state and priority below it.
- A card opens its details in a panel that slides in from the right over the board (the whole
  width of a narrow panel), not a separate page: the board stays, the open card is marked,
  another card replaces the panel after its edits saved, and ×, Escape or pressing the open card again closes it.
- The toolbar's right side shows the GitLab and JIRA connections Workspace Settings → Tasks
  saved (a filled dot for a connection with a token, read from local settings only: nothing
  asks either server) and, on the JIRA board, its **Refresh** ([039](039-tasks-jira-board.md)).
- Local tasks need no GitLab or JIRA connection.

## Agent sessions

- A task has at most one session (`task_agents.rs`), with a provider (Claude, Codex or
  OpenCode) and a work mode (`local` or `remote`) that never change. The agent state (Idle,
  Starting, Running, Needs Approval, Review, Publish Failed, Failed, Cancelled,
  Interrupted; Needs Input is only read from sessions saved before agents stopped asking) is
  separate from the task's workflow status.
- **Interrupted** means the task's provider process ended its output before its turn ended;
  the session then notes the exit status and the end of the provider's error output. Only the
  task's current process can interrupt it: output that ends after a turn's end, Stop or Done
  ended the process, or after a follow-up started another (on Windows a program the agent
  started can keep the old output open for minutes), changes nothing. A line that is not
  UTF-8 is read with replacement characters instead of ending the reading. A turn that ends
  while an approval still waits reaches Review (or Failed); the unanswered request goes, with
  a note (2026-11-30).
- Sessions, messages, approvals, the workspace and the publish state are one JSON
  file per task in app data (`task-agents/<task id>.json`), validated ids, atomic saves; a
  damaged file is kept, not replaced. The conversation is kept whole, but only the newest 200
  step lines (a log of commands and edits). An update that changes nothing (Codex reports
  the same activity again) is neither saved nor sent. Windows get a view of the session: the
  agent's last message, the 20 newest messages and the pending approvals, which is all the
  details show; sending the whole conversation with every step made each update grow with
  the run (v0.20.0). The commands that wait on a process or a provider (Stop, an approval's
  answer, the sessions list, a remote start's handshake) run off the main thread.
- Providers are driven by their structured protocols, never by reading a terminal
  (`task_agent_processes.rs`): `codex app-server --stdio` (JSON-RPC `thread/start`,
  `turn/start`, approvals), `claude -p --input-format stream-json
--output-format stream-json --permission-mode auto --permission-prompt-tool stdio --disallowedTools AskUserQuestion` with its own
  `--session-id`, and `opencode serve` on a free loopback port with a random password
  (`/api/session`, `/api/event`, permission replies). The installed CLIs' own logins are used;
  Mozaik keeps no provider key. Different tasks run in parallel, each in its own folder.
  On Windows, where Rust finds only `<name>.exe` on `PATH`, an npm `<name>.cmd` shim that runs
  an `.exe` below its own folder (`opencode-ai`) starts that executable directly; the shim is
  never run through cmd.exe, whose end on Stop would leave the agent running.
- Agents run in their auto modes, so they ask rarely: Codex in its `workspace-write` sandbox
  with `approvalsReviewer: "auto_review"` (its own reviewer decides what would leave the
  sandbox), Claude with `--permission-mode auto` (its classifier allows or blocks each action)
  and OpenCode with `edit`, `bash` and `webfetch` allowed in `OPENCODE_CONFIG_CONTENT` (no
  sandbox: the task folder is a worktree or a cache clone). What they still ask appears in the
  task's details.
- Codex works in the task folder only: its computer use and browser features are turned off
  (`-c features.computer_use=false`, `browser_use`, `browser_use_external`, `in_app_browser`;
  when its commands failed it moved to driving the desktop). On Windows its PATH leaves out the
  Store's app execution aliases (`…\Microsoft\WindowsApps`): the sandbox's restricted token
  cannot start them (`CreateProcessAsUserW failed: 5`), and Codex preferred the Store `pwsh`
  found there; without them it uses Windows PowerShell. Task agents never use Mozaik's
  terminal or its default shell: they are hidden provider processes, and each runs its
  commands in the shell it chooses.
- Agents never ask the user a question and wait: work in the background must not stop for an
  answer the user may give hours later, and no agent reliably asks through its question tool.
  Every agent is told (Codex's `developerInstructions`, Claude's `--append-system-prompt`,
  the start of OpenCode's first message) to make the most reasonable choice where something is
  unclear, finish the turn and list its assumptions, which the user corrects with the next
  message in Review. Claude's AskUserQuestion is disallowed; Codex offers `request_user_input`
  only in Plan mode, and one that comes anyway gets "no answer, decide yourself" for each
  question (Claude's likewise, denied), noted in the conversation. A question written in a
  last message is answered the same way, with the next message.
- The task's details have the tabs **Task**, **Agent** and **Session**; all stay mounted, so
  what was typed in one is there on return, and work that starts while the card is open shows
  Session. Without a session Agent holds **Start work** (no dialog), which asks for the workspace mode, provider, model and effort. The agent
  is given the task's title and description (`Task: <title>`, then the description), followed
  by what the user wrote under **Additional prompt**, which starts empty. Once started, Agent
  shows the same form locked (the choices are kept with the session; older sessions show "Not
  recorded") and Session holds the agent's work. The details' left edge is dragged (or moved with the
  arrow keys) to resize them; the width is kept in the WebView's local storage, and a double
  click restores the default. Model and Effort sit beside Agent; Default keeps
  the provider's own choice. Codex's models and their effort levels come from its app-server's
  `model/list` (asked once per session when the form shows Codex; the server is then ended, a
  watchdog ends it after 20 s), Claude's are its aliases (`fable`, `opus`, `sonnet`, `haiku`)
  with `low`–`max`, OpenCode's from `opencode models` without effort. Rust checks the names
  (no leading `-`, a small character set) and passes them as Codex's `thread/start` `model`
  and first `turn/start` `effort`, Claude's `--model`/`--effort` and OpenCode's
  `OPENCODE_CONFIG_CONTENT` model. Cancel before Start has no
  side effect: no Git, clone, worktree, branch, process or service call. Start moves no card
  (since 2026-11-30, [039](039-tasks-jira-board.md)): the user places it, and the agent state
  on the card says how the work goes.
- The Session tab then holds the agent's work: its state and buttons, its latest output only
  (the conversation is kept, but one output reads better than a growing log): the agent's last
  message and, under it, the newest note after it (a commit, for example) or step line, one per action: Codex's commands, file changes, tool calls and
  web searches when they finish, Claude's tool calls as it makes them; OpenCode shows text
  only; the user's own instructions are not repeated), while it runs what it is doing now (a running command, for example), pending approvals answered in place, and a message field enabled
  in Review. A successful turn leaves the task where it is, with **Review**; a message sent
  there continues the same session. Every turn's end also ends the provider process, before
  the commit, so no agent idles in Review (and none writes while Mozaik commits); the next
  message, and a process that ended otherwise (a restart, an interruption), make Mozaik start it again on the saved conversation in the task's folder
  (Codex `thread/resume`, Claude `--resume <id>`, OpenCode's saved session) with that
  message; the conversation keeps its own model. There is no separate session view and no
  Finish: Stop, or Done, ends a provider process that still runs. A stopped (Cancelled) or Interrupted session
  shows **Continue**, which resumes the same conversation with an instruction to go on, as a
  message sent there does; a task in Done does not offer it. **Cancel** beside it (also on a
  Failed session) ends the session after a confirmation, as deleting the task does: its clean
  worktree or clone and the session go (a local branch and its commits, and a merge request,
  stay), and the details show Start work again; a folder with uncommitted or unpushed changes
  keeps itself and the session. Approvals also show on the
  card, in the Tasks notification count and, when the window is not focused, as an OS
  notification (the WebView's `Notification`, asked for permission the first time).
- Only the user moves a task to Done, from its status menu or by dropping it on Done (on the
  JIRA board, a column whose category is Done); both run the same completion checks (below),
  and on the JIRA board the transition follows only after they passed.
- Closing the **last** window while an agent runs asks _Back to Work_ / _Stop Agents and Exit_
  in App's close handler, before its unsaved-document questions; agents are stopped only after
  those questions allowed the close. Closing another window leaves the application-wide agents
  running. (A Rust `CloseRequested` guard could not work: App's handler closes with
  `destroy()`.)

## Local repository

- The user picks a Git clone in the palette, as Add to Workspace: IDE picks a project: Browse…,
  then the tasks' repositories (used last first) and the IDE's recent folders, existing ones
  only and never Mozaik's own task folders (worktrees, remote clones; an IDE opened on a
  worktree remembers it), listed by Rust (`task_recent_repositories`), which also refuses such
  a folder as a repository. Browse… is the palette's folder browser (the one Add to Workspace:
  IDE uses, from the new terminals' start folder; the workspace contract's `browseFolder`, not
  the system's folder dialog). Then a base ref from its local and remote-tracking branches
  (`git for-each-ref refs/heads refs/remotes`, read when the folder is chosen; the checked-out
  branch is preselected) and a branch: its field lists the local branches (all when it opens,
  filtered once the user types); a name that is one of them works on that branch (Base ref is
  then not used), any other name is a new branch from the base ref, as the hint under the field
  says (no separate checkbox). The branch is the task's own: one already checked out in a
  worktree (`git worktree list --porcelain`; the repository's own folder included, where Git
  would refuse a second checkout) or one named as the base ref is refused, in the form and again
  in Rust on start or schedule, with a request for a new branch; Mozaik never forces a second
  checkout of a branch. Mozaik adds a worktree
  under app data (`task-agents/worktrees/<task id>`) with fixed `git` argument vectors; the
  main checkout, its branch and its staged or unstaged changes are untouched. The agent works
  only there. In Review, **Open in IDE** opens the project folder in a new IDE window (the
  branch is merged there: Git checks a branch out in one worktree only) and **Open Worktree**
  the worktree.
- After each successful turn, Mozaik stages all tracked and non-ignored changes in the worktree
  and commits them once to the task branch (see **Commit messages**; no empty commit), so the
  user reviews commits and asks for more in the same session. The worktree shares the
  repository's `.git`, so the branch is visible in the main checkout at once; merging it is the
  user's. A failed commit (a hook, for example) keeps the changes and says so on the card.
  Start is refused without Git `user.name`/`user.email`; Mozaik never changes Git config.
- Mozaik does not push, merge or open a merge request in local mode.
- On Done, a stopped session's clean worktree is removed and its branch kept; a dirty or
  staged worktree is kept and the task shows **Cleanup Required**.
- Deleting a task (confirmed) deletes its agent work first (`task_agent_discard`): the process
  ends, the clean worktree (or a remote task's clean, pushed clone) is removed, the branch is
  kept, and the session file goes. A folder with uncommitted or unpushed changes refuses the
  delete and keeps task and session; Clear Done treats each of its tasks the same way. Sessions whose task was deleted before this (their
  worktrees lingered) are discarded the same way when Mozaik starts; one with changes stays.
  A damaged session file is left unchanged and out of the list, no longer hiding the others;
  `in_terminal`, written by a reverted build, reads as Review.

## Remote repository (GitLab)

- Workspace Settings → Tasks → Integrations holds the GitLab origin (GitLab.com or self-managed),
  the default SSH/HTTPS clone protocol and a group (an ID or a path) (`tasks-gitlab.json` in app config). The personal
  access token is in `credentials.json` (`mozaik.tasks.gitlab`, decision
  [037](037-tokens-in-app-config.md)), read only by Rust, sent
  as `PRIVATE-TOKEN` to that origin only (redirects to another origin are refused) and never
  written into a clone URL, log, environment or renderer state. Clone and push use the
  system's Git credential helper or SSH agent.
- The settings show the saved origin, group, protocol and JIRA board again, and which
  connection is made. A kept token never returns to the renderer: its field says "Kept for
  this server", and Connect with it empty reconnects with that token (the same origin only),
  so the JIRA board can change without typing the token again.
- Start asks for no connection: it lists the projects of the settings' group and its subgroups
  (`/groups/{group}/projects`, unarchived, paged), picked in the command palette, which
  searches them, and, without a group, points to Settings. It
  offers the chosen project's branches with its default as target, proposes a source branch (checked with `git check-ref-format`, and refused when it is the
  target branch: a merge request needs two branches)
  and says that successful turns commit and push. Start is refused without Git
  `user.name`/`user.email`; Mozaik never changes Git config.
- **Commit messages** are the agent's: every agent is told (with its autonomy instruction)
  not to run `git add`/`commit`/`push` and to end its answer with the turn's commit message in
  a fenced `commit` block, in English and Conventional Commits 1.0.0. Mozaik still runs the
  commit, because Codex's `workspace-write` sandbox keeps `.git` read-only (tried with
  `codex sandbox`: `git add` and `git commit` are refused in a worktree and in a clone, and a
  writable root does not lift it). A first line that is not a Conventional Commits subject,
  or no block, gives `chore: apply agent changes` and a note on the card. A JIRA task's
  commits end with the footer `JIRA: <key>` (added unless the agent wrote it), which links
  them to the issue; the block is left out of the merge request's description.
- **Branch name rule:** Settings → Tasks → Agent work takes one regular expression (the
  team's convention, such as a GitLab push rule's branch name rule; preference
  `taskBranchRule`). A new task branch, local or a remote source branch, must match it: Start
  work shows the refusal and stays disabled, and Rust checks it again with the `regex` crate
  (RE2 syntax, as GitLab's) before any Git command. An existing local branch is not checked;
  it was already made. Branches are linked to a JIRA issue by its key in their name, so a rule
  that requires the key keeps every JIRA task's branch linked from its first push; Mozaik does
  not create branches through JIRA.
- The project is cloned into a task folder in the app cache (`task-repositories/<task id>`). A
  failed clone or start leaves the task in Todo and removes the partial clone. The clone URL
  comes from GitLab's answer, so it must have the chosen protocol's form (an `http(s)://` URL,
  or `ssh://` / `user@host:path`; no `::` helper syntax, leading `-` or local path), and the
  task's Git commands run with `GIT_ALLOW_PROTOCOL=https:http:ssh`, so no other transport
  (`ext::`, `file://`) can run or read anything local (v0.20.0).
- After each successful turn: no change → **Review · No changes**, no empty commit; otherwise
  all tracked and non-ignored changes are staged, committed once for the turn, pushed to the
  source branch, and the first push opens one normal (not draft) merge request. Later turns
  add commits to it. An open merge request for the source branch is reused. Push succeeded but
  the API failed → **Publish Failed** with an idempotent Retry. Mozaik never approves, merges,
  closes or deletes a merge request or remote branch.
- On Done Mozaik reads the merge request (since 047 only to show its state; an unmerged one no
  longer asks). The cache clone is removed only when the session stopped, the tree is clean and the last commit
  is pushed; otherwise the task is Done with **Cleanup Required**.

## JIRA (Server/Data Center)

- Origin and board id in settings, token in its own credential record (`mozaik.tasks.jira`,
  Bearer, same-origin redirects only).
- Since 2026-11-30 JIRA issues are a board of their own, the JIRA board of decision
  [039](039-tasks-jira-board.md): the board's columns, moves through JIRA's transitions,
  title, description (wiki markup), priority and labels edited in Mozaik and saved in JIRA,
  read on Refresh or when the board is shown. The import into the local board, its status and
  priority rules, and the transitions offered on Start, Done and a hand move are gone.
- The description's wiki markup is previewed as Markdown (`task_jira_markup.rs`: headings,
  emphasis, monospace, code and noformat blocks, quotes and panels, lists, links, tables;
  images become their file name, other macros stay as text), cut with a note at the
  description limit. Code and noformat blocks may start and end anywhere in a line, as in
  JIRA. Description and prompt previews scroll in their own box; the details never scroll
  sideways.
- A remote JIRA task's merge request description links the issue.

## Network and processes

These are the only network requests besides SonarQube ([028](028-sonarqube.md)): GitLab and
JIRA requests made by Rust when the user connects, searches, starts, publishes, retries or
completes, and the JIRA board's refresh, moves and edits ([039](039-tasks-jira-board.md)), and the `git clone`/`git push` of remote tasks. Nothing polls. The
renderer's CSP stays closed. The provider processes above, `git worktree`/`clone`/`add`/
`commit`/`push` in Mozaik's own task folders, and the read-only `git` queries they need are the
only new processes. They run in the background: on Windows each starts without a console
window (`background.rs`, as `git.rs` and the language servers already did), and what they
start shares that hidden console.

## Not verified

Recorded in `docs/VALIDATION.md`: real GitLab clone, push and merge requests, JIRA
board's refresh, moves and edits, the credential store, OS notifications, provider sessions with real CLIs and
cleanup on Windows and Linux have not been exercised natively.
