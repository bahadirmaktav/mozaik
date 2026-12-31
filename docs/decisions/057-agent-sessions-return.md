# 057: The IDE's agent sessions return with their project

**Replaced on 2027-01-01:** the IDE no longer runs coding agents (decision 059: the Agent module
keeps its own list of sessions, and the IDE's Open in Agent opens one). `agent_sessions.rs` and
`agentSaved.ts` were removed; what is kept in app data's `agent-sessions` folder stays there,
unused.

User's request, 2026-12-19: closing the window by mistake lost the open Claude Code and Codex
sessions. Opening the project in the IDE again brings them back.

## What is kept

- The agents keep their conversations on disk themselves and continue one by its ID
  (`claude --resume <id>`, `codex resume <id>`). Mozaik keeps only a list: which conversations a
  project had open, their names, numbers and which was shown. No process stays running.
- The list is one file per project in app data (`agent-sessions/<hash>.json`,
  `ide/agent_sessions.rs`), never in the repository, apart from the project settings.
- A session leaves the list with its own close (✕, middle click). One ended by closing the IDE or
  the window, or by a crash, stays. A tab nothing was said in does not return.

## How they return

- Opening a project reads the list after it and shows how many wait, dimmed, on the agents'
  icons. No agent starts and no panel opens: an agent still runs only after the user's press.
- The press on an icon (or an agent's command) opens the panel with all waiting sessions of both
  agents. The one shown starts first and the others a second apart, so many do not load at once.
  No message is sent to them. The agent pressed starts a new session if none of its own returned.
- Before that Rust looks for the conversations' files. One that is surely gone leaves the list;
  when the agent's folder is missing, unreadable or does not answer in two seconds, it stays.
  One notice names them all.
- Nothing of this is awaited by the IDE's opening, and every failure ends in a new session. A
  damaged list is set aside, not deleted, and said so.

## Which conversation it is

- Claude Code takes the ID Mozaik gives a new session (`--session-id`).
- Codex chooses its own. After the user pressed Enter in a new session, Rust looks every two
  seconds for a new file of Codex's own interface in that folder, until it finds one. One new file
  and one such session are a pair. With more of either nobody can tell, so those sessions return
  on Codex's own list (`codex resume`) instead of on a conversation that may be another's.
- OpenCode has no known way to tell its conversation from outside, so its sessions do not return.
- Every ID is checked as a UUID before it joins the shell's command.

## One window at a time

Each Mozaik start is a process of its own. It holds a locked file while it runs, and a listed
session names the process that shows it, so another window neither counts nor opens it. The lock
goes with the process, however it ended.

## Limits

- Work an agent was doing is cut off as before; only the conversation returns.
- `/clear` or `/resume` inside a session moves to a conversation Mozaik does not see: the first
  one returns.
- The agents' folders are found through `CLAUDE_CONFIG_DIR` and `CODEX_HOME` of Mozaik's own
  environment. When only the shell's profile sets another folder, the sessions do not return.
- A Codex started in the same folder outside Mozaik, at the moment a new session waits for its
  file, can be taken for it.
