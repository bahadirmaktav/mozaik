# 048 — Tasks: the agent runs in a terminal the user can write to

On 2026-12-17 the user asked that started work no longer runs silently in the background. Its
session should be a terminal they can stop, write to, and write to again in Review, with the
card going back to In Progress by itself. This replaces how
[036](036-tasks-agent-board.md) drives agents and shows their work.

## Decision

- **The agent's own interface.** Start work opens `claude`, `codex` or `opencode` in a terminal
  in the task's folder, with the task's prompt. Rust builds the command line: the program is
  found by its fixed name, the model, effort and conversation are checked names, and `--` comes
  before the prompt. On Windows only an `.exe` is started, never a script shim, because cmd.exe
  would read the prompt's characters itself. A prompt too long for a command line is written to
  `task-agents/prompts/<task id>.md`, and the agent is told to read that file.
- **Same limits as before.** Claude runs in its auto permission mode, Codex in its
  `workspace-write` sandbox with its own reviewer and without computer use or browsers, and
  OpenCode with edits, commands and fetches allowed. The agent is still told to decide itself
  instead of asking, and to end with a commit message.
- **The terminal is the application's.** It belongs to no window, goes on when the details, the
  tab or the panel closes, and keeps its last 1 MB of output. A view that attaches gets that
  output, then what follows. It ends with Stop, Cancel, Done, deleting the task, leaving the
  agent in the terminal, or Mozaik's exit. It stays open in Review, so an agent then idles there.
- **The card follows the agent, not the screen.** Nothing reads the terminal's text. Claude's and
  Codex's turns are followed in the conversation file each writes itself
  (`<config>/projects/*/<id>.jsonl`, `<home>/sessions/<y>/<m>/<d>/rollout-*-<id>.jsonl`), and
  OpenCode's through the events of its server, which the terminal attaches to
  (`opencode attach`). An answer that begins is Running and In Progress; a turn's end commits
  (and publishes) and is In Review; a turn the user interrupts is Cancelled.
  These files are not a documented interface. If a new version changes them, the terminal goes
  on working and **To Review** ends the turn by hand.
- **Hooks were not used.** Claude's Stop hook does not run when the user interrupts, and Codex
  runs a hook only after the user trusts it, or with a flag that also trusts a project's hooks.
- **Waiting for the user.** An agent that does not take its first prompt within 20 seconds is
  Needs Input: it may be asking whether the folder is trusted. Mozaik never trusts a folder for
  the user. A permission that Claude or Codex asks for later shows in the terminal only, not on
  the card.
- **Session tab.** The terminal fills the tab; **Expand** puts the details over the whole board.
  The message field is gone. **Open Terminal** opens the saved conversation again after a
  restart or after the user left the agent. **Continue** tells a stopped agent to go on.
- **The JIRA report stays a background turn** through the structured protocols of 036, after the
  terminal ended, since its answer is sent to JIRA and needs no one.

## Consequences

- The task branch is pulled before Continue and on Done, but not before words typed in the
  terminal. A commit pushed from elsewhere in between makes the next publish fail with
  **Publish Failed**.
- The last window's close asks only while an agent's turn (or a report) runs.
- The first attempt at a terminal (2026-11-29, reverted) opened one only after Review, as a
  separate Terminal tab, and returned to Review when that tab closed.
