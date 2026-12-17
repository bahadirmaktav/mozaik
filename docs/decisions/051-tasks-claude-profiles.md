# 051 — Tasks: Claude profiles

A user with two Claude accounts keeps the second in a folder of its own and starts it through a
shell alias (`claude2` sets `CLAUDE_CONFIG_DIR` to `~/.claude2`). Mozaik starts the program itself,
so an alias does not exist for it, and every task used the first account.

- Start work shows **Claude profile** when Claude is the agent and the home folder has another
  profile than the one Claude uses by itself. A profile is a folder whose name starts with
  `.claude` and that Claude has used (`.credentials.json`, `.claude.json` or `projects` in it).
  There is no setting to keep in step: a new profile appears once it was signed in to.
- The renderer sends only the folder's name. Rust accepts it only when it is one of those offered
  and sets `CLAUDE_CONFIG_DIR` for that program. `.claude` is started without the variable: named
  by it, Claude looks for its account file inside the folder instead of beside it.
- The profile is kept with the session, because the conversation lies in its folder: Continue and
  the JIRA report use it too. It is also kept with the task's choices, its labels and a schedule.
- Profiles elsewhere than the home folder, and `CODEX_HOME`, are not offered; nobody asked for them.
