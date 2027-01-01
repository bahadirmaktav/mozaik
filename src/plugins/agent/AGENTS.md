# Agent module

The rules for `src/plugins/agent/`, `src/services/agent.ts` and `src-tauri/src/agent.rs` (with
`agent/`). The specification is `docs/decisions/059-agent-module.md`; read it before changing
what the chat starts, sends or shows.

- Only Claude Code (`claude` with the stream-json arguments of `chat_args`), Codex
  (`codex app-server --stdio` with Tasks' `CODEX_TASK_CONFIG` and `sandbox_path`) and OpenCode
  (`opencode serve` on 127.0.0.1 with a new password, `opencode::serve`) run. Rust builds
  the whole command line; the renderer gives an agent, a folder, a conversation id and names
  Rust checks (model and effort through Tasks' `agent_options`, a mode from `MODES`, a profile
  Tasks offers). Never pass the renderer's text as an argument, and never offer
  `bypassPermissions` or Codex's `danger-full-access`/`never`.
- Codex's server requests other than the two approvals are refused at once in `codex::observe`;
  add one only with its own answer, built in Rust. OpenCode's questions are rejected at once in `opencode::observe`, and its requests go only to
  the loopback server Rust started.
- The renderer never writes protocol messages. A new kind of message to Claude is a new Rust
  command that builds it; a permission answer allows only the input Claude asked about.
- Local folders only: the Agent does not run on a remote target (decision 058).
- Claude's lines and conversation files, Codex's messages and OpenCode's events are not
  documented interfaces. `transcript.ts`, `codex.ts` and `opencode.ts` must
  ignore what it does not know and never throw; keep its tests on real line shapes, and say which
  Claude Code version a change was checked against.
- Answers go through the shared `Markdown` component with this module's loaders: local pictures
  only, links opened by the workspace or the browser. Add no remote loading.
- Mozaik keeps only the list of sessions opened before (`agent-sessions.json` in app data:
  agent, folder, conversation id, title, last use, open); never a conversation. Open ones come
  back in the list, but nothing starts until the user uses one (only a new Claude session starts as it shows). The only writes to Claude's files are a rename (the
  `custom-title` line Claude's `/rename` appends) and a delete (to the Trash, after a confirmation
  in the row); Codex's go through its protocol (`thread/name/set`, `thread/archive`), OpenCode's
  through its API (`PATCH /session/{id}`: its title, or archived). Neither is
  offered for a conversation a session runs. Closing a tab or window ends its process.
- Mozaik makes no request for the Agent (usage and limits come from Claude, its `get_usage` included). What
  the view asks Claude's running process beyond a turn is `claude::Control` only (its context
  usage, its limits, its MCP servers' list, a server turned on or off or reconnected).
- Besides a session's process, Rust runs only `claude auth status --json`, `login` and `logout`
  for a profile Tasks offers (`agent/auth.rs`), never with the renderer's text.
- No explanatory text in the view: short labels, icons and tooltips.
