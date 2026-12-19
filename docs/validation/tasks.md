# Native checks: Tasks

## V0.4 Tasks qualification

Run on Windows 10/11 and both Wayland environments with the installed package. Record the
app data directory used and keep a copy of `tasks.json` before destructive file tests.

31. First launch: Tasks shows "No tasks yet"; `tasks.json` does not exist until the first
    change, then contains the Inbox. Open Tasks again from the launcher: the existing panel is
    focused. Open a second window (Ctrl+Alt+N) and open Tasks there: the first window comes to
    the front with its panel focused, also when it was minimized. Close the panel, open it in
    the second window. Move and resize the panel; reject a split below its minimum.
32. Lists: create, rename (including a case-only rename), reject duplicates in other cases,
    empty names, "Inbox" and "All Lists"; delete a list with tasks and confirm they appear in
    the Inbox; delete the selected list and land on the Inbox. Restart: the last selected list
    is shown, in list view, with Done collapsed.
33. Quick add with Enter/Escape in every section and in All Lists (the list selector defaults
    to the Inbox); IME composition in titles and descriptions must not commit early. Edit
    title, list, status, priority and a long Markdown description; restart and compare.
34. Drag within a section, across sections, onto an empty and a collapsed section, in All
    Lists and in a single list (other lists' tasks keep their places), at 100% and high-DPI
    scaling. Escape mid-drag and drop outside: nothing changes. Ctrl+Up/Down and Delete on a
    focused row; Delete inside the title, the Markdown editor and dialogs never deletes.
35. Preview: Markdown with HTML, `<script>`, `javascript:` links and remote images renders as
    text; no network request is made (check with the network disconnected).
36. File faults: make `tasks.json` read-only (and on Linux a read-only directory); edits show
    "Not saved", the tab is modified, closing asks Save/Discard/Cancel; restore permissions and
    Retry. Replace the file with invalid JSON, `"schemaVersion": 2`, and a task with an unknown
    list: the first two are reported and left byte-identical; the third shows the task in the
    Inbox. Kill Mozaik repeatedly while dragging and typing: `tasks.json` always parses.
37. Two Mozaik processes editing tasks at once: no lost or interleaved writes (each change
    re-reads the file); the other process shows the change after it regains focus.

## Tasks agent board ([036](../decisions/036-tasks-agent-board.md))

Run on Windows and on Linux Wayland, with Git's credential helper or SSH agent set up:

1. Widen Tasks past 900 px: three columns; narrow it: the list again. Drag between columns.
2. Start work → Cancel at each step: no worktree, clone, branch, process or request appears.
3. Local: with uncommitted changes in the chosen clone, start a Codex, a Claude and an OpenCode
   task in parallel. Each runs in its own `task-agents/worktrees/<id>`; the main checkout,
   its branch and its changes are unchanged. Ordinary edits and commands run without asking (auto modes); each shows in its Session tab's terminal
   ([048](../decisions/048-task-agents-in-a-terminal.md)). For each agent: the prompt arrives
   whole (also one over 16,000 characters), the folder trust question shows Needs Input, the turn's end
   commits and moves the card to In Review, a message typed there moves it back to In Progress,
   Escape gives Cancelled, To Review ends it, Stop and Open Terminal return to the same
   conversation, also after restarting Mozaik. The terminal goes on while the panel or its window is
   closed, and resizing the details resizes it.
   In Review, Open in IDE opens the project folder (merge the task
   branch there) and Open Worktree the worktree, each in a new IDE window. Each turn with changes
   adds one commit to the task branch (visible with `git log <branch>` in the main checkout), a
   turn without changes none; a failing commit hook keeps the changes and says so. Without Git
   `user.name`/`user.email` Start is refused and no worktree appears.
4. Done: a clean worktree is removed and its branch kept (and mergeable in the main checkout); a
   dirty one stays, Cleanup Required. Deleting a task with agent work removes its clean worktree
   and session (the branch stays); with uncommitted changes the delete is refused. Worktrees
   of tasks deleted before that are gone after restarting Mozaik. The Repository field's list
   shows no task worktree, also after Open Worktree.
5. GitLab (GitLab.com and self-managed): connect with a token, search projects past one page,
   clone over SSH and HTTPS, a turn without changes shows No changes, a turn with changes
   commits, pushes and opens one non-draft merge request; a follow-up adds a commit to it. Make
   the API fail after a push: Publish Failed, Retry opens or links the merge request once.
6. ([047](../decisions/047-tasks-one-merge-request-and-finish.md)) Push a commit to the task
   branch from another clone, then send an instruction: the session says the commit was pulled,
   the agent mentions it, and the turn's push succeeds onto the same merge request. Close the
   merge request on GitLab, send another: it is pushed, no second merge request opens. Merge it
   on GitLab: the card shows MR Merged after opening the board or the details (or Refresh), the
   instruction box and Continue are gone, and Rust refuses a follow-up. Make both sides commit:
   the instruction is refused with nothing changed. Finish (and a drop on Done) of an unmerged
   task asks nothing; an unpushed or dirty clone is kept with Cleanup Required; the session is
   Closed. Drag a task with agent work to other columns: refused with a notice. Set Start work
   choices on a new task, drag it from To Do to In Progress: the agent starts with them.
7. JIRA Server/Data Center ([040](../decisions/040-tasks-one-board.md)): connect with the origin
   and a token only. A column's + → JIRA lists your open assigned issues; typing searches
   them (words, an issue key in any case); one already on the board cannot be added again;
   the issue added shows JIRA's summary, priority, labels, status and description (wiki
   markup converted) read only. Start work's Prompt holds the key, summary and JIRA
   description; edit it, close and reopen the task: the edit stays, Reset brings the made one
   back, and Start gives the agent the prompt shown. Move it between columns: nothing changes in JIRA. Starting the
   agent moves the card to In Progress, the turn's end to In Review; Done stays the user's
   and runs the checks; the merge request links the issue. Change the issue in JIRA, then
   Refresh: the new fields show and the column and edited prompt stay; delete or unassign it in JIRA
   so it is no longer visible: Refresh marks it not found.
8. Open Tasks with a `tasks.json` from v0.20.1 that has lists: each task shows its list as a
   label, Inbox tasks none; `tasks-v1.json` appears after the first change. Add a label with
   the suggestions list (WebView2, WebKitGTK). Open Tasks with a v0.21.0 `tasks.json` that has
   a mirrored JIRA board: its issues are gone except those with agent work, which are cards
   with JIRA's description read only; `tasks-v2.json` appears after the first change.
9. Clear Done with a task whose worktree has uncommitted changes: that task stays, with the
   reason; the others and their clean worktrees go.
10. With the window unfocused, an approval request shows an OS notification.
11. Close the last window while an agent runs: Back to Work keeps it; Stop Agents and Exit
    stops it after the unsaved-document questions. Closing another window does not ask.
12. On Windows, Start work with Claude Code, Codex and OpenCode (and listing models, a
    worktree, a GitLab clone and push): no console window opens, also while the agent runs
    commands; Stop still ends the agent.
13. On Windows, give an agent work that builds C++ (MSBuild or a debug build), let it reach
    Review and send a follow-up at once: the follow-up's turn reaches Review, not Interrupted.
    End an agent's process from Task Manager: Interrupted, with the exit status noted.
14. Tokens never appear in logs, clone URLs, `tasks-gitlab.json` or the renderer's state.
15. Scheduled start ([041](../decisions/041-tasks-scheduled-start.md)): pick a start time two minutes
    ahead with the calendar icon of the details' header (WebView2, WebKitGTK) and Schedule, local and remote:
    the card shows Scheduled and the detail the time; at that time the agent starts as with
    Start, in every window. Cancel Schedule brings the form back.
16. Schedule a start, close Mozaik past its time and start it again: the agent starts then.
    Schedule one, suspend the computer past its time and resume: it starts within 30 s.
17. Schedule a start, then set the task Done: at its time the card shows Schedule Failed with
    the reason, and Dismiss clears it. Deleting a scheduled task leaves no entry in
    `task-schedules.json`. With two Mozaik processes open, a due start runs once.
18. Label settings ([042](../decisions/042-tasks-label-agent-settings.md)): start a task with a
    label, then open another task with that label: its Start work form shows the same agent,
    model, effort and repository or project, and a branch in the same folder named for it.
19. Schedule with a hand-edited branch, cancel it, and verify the full form (especially branch
    and time) returns unchanged. A JIRA title with `ç, ğ, ı, ö, ş, ü` gets readable ASCII and
    the default `mozaik/<key>-<title>` branch. The Scheduled badge includes its local time.
20. Resize Description and Prompt from their lower-right handles. Fold Task and Agent in both
    orders: the other section begins immediately after the folded heading and no field grows.
21. Remove or move a clean agent worktree's `.git` link before Done: Done succeeds, preserves
    the unverifiable folder and warns instead of exposing a raw Git/Tauri error.
22. With a test JIRA, verify the disabled workflow makes no POST. Enable an In Progress status,
    then Comment, Worklog and both in turn: on Done the session shows the report prompt, the
    agent changes no file, and its answer is added once as each chosen kind (047); stop the
    report turn and verify nothing is posted; inspect transition/comment/worklog once each,
    including a refused transition. Run `mozaik --mcp` from an MCP client, list tasks, add a JIRA
    issue, and start local and remote work; stop Mozaik and verify the tools refuse safely.
