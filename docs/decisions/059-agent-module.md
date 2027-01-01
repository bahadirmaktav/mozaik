# 059 — Agent: Claude Code, Codex and OpenCode in a chat

On 2026-12-31 the user asked for a module that opens a coding agent in a folder they choose, in
an interface like the Claude, Codex and OpenCode desktop applications: a message box, answers
shown as rendered Markdown (tables, diagrams, pictures), and the model, effort, context and usage
limits at hand. The same day the rule "no new module" became "a new built-in module, with a plan
or decision record and its own `AGENTS.md`". No plan file describes it; this record is its
specification. The first version works with Claude Code only; Codex may follow through its
`app-server` protocol, which the Tasks module already speaks (036).

## Decision

- **A launcher module, `agent`, of sessions: one panel in the application**, as Tasks is
  (`agent_claim_panel` on `panels.rs`'s owner; added again, it shows the one there is, from another
  window too). The panel is its list (left, hidden with the header's button, its width dragged at its edge between
  160 and 480 pixels for the window, long titles cut to it) and the shown session; with none
  shown the right side stays empty. **New session** picks the agent, then the folder as the IDE
  picks a project: the palette's Browse…, then the folders the Agent opened sessions in
  (`agent-folders.json` in app data, newest first, at most 20, written when a session is opened). A folder of the list folds its sessions away with a click and has, on hover, its
  **Conversations** (both agents' conversations there, newest first: one picked opens as a session
  of the list and is shown), **Open in IDE** (that folder's IDE in a new window, as the File
  Manager's) and **+** (a session of either agent there). The session's header shows only its
  agent, title and folder. Each session is one agent in one folder, on one conversation, with its
  own process, and goes on working while another is shown. The view has no explanatory text.
  The agents' marks are those of their VS Code extensions in their own colors
  (`components/AgentIcon.tsx`).
- **The list keeps the sessions opened before.** `agent-sessions.json` in app data
  (`agent/recents.rs`) holds, at most 200 (the one used longest ago goes first), each session's agent, folder,
  conversation id, title, last use and whether it was open in the list, written when a message is
  sent or a conversation opened, renamed with it and taken out when it is removed. Only
  references are kept, as the IDE keeps its agent sessions (057); the conversations stay the
  agents'. Rows show the agent's mark (plain shapes, not the products' logos), the title, and when
  it was used or whether it works or waits for a permission; folders and rows keep
  their place, also after a restart, whatever is opened, used, closed or removed; a new session is
  the last of its folder and a new folder the last of the list (2027-01-01: they moved with their
  use before). A row is renamed in place (the agent's own name too, unless it runs); × closes an open
  one (it stays in the list) or takes one out of the list (its conversation stays).
- **Open sessions come back.** The sessions still open when the Agent or Mozaik was closed are
  back in the first Agent panel of a window, the newest shown. This is the module's own list, as
  Notes shows its notes; no panel layout is restored, and nothing starts: a session reads its
  conversation when it is shown and starts its agent with the next message. A conversation runs
  in one session at a time (Rust refuses a second start, from another window too).
- **Claude's structured protocol, not its terminal interface.** Rust starts `claude -p --verbose
--input-format stream-json --output-format stream-json --include-partial-messages
--permission-prompt-tool stdio --permission-mode <mode>` with `--session-id <new uuid>` or
  `--resume <uuid>`, and `--model`/`--effort` when picked (`src-tauri/src/agent.rs`). The program is
  found as Tasks finds it (`agent_program`: on Windows the `.exe` an npm shim runs, never
  cmd.exe). The model and effort are checked by Tasks' `agent_options`, the mode is one of
  `default`, `acceptEdits`, `plan` and `auto` (`bypassPermissions` is not offered), a profile is
  one of the `.claude*` folders Tasks offers (decision 051), and the conversation id is a UUID.
  The folder must be a local folder that exists; the Agent never runs on a remote target (058).
- **Codex's app-server, the same way** (`src-tauri/src/agent/codex.rs`, added the same day).
  Rust starts `codex app-server --stdio` with Tasks' limits (no computer use or browsers, and a
  PATH without the Store's app aliases its Windows sandbox cannot start, decision 036), sends
  `initialize`, then `thread/start` or `thread/resume` with the folder, the model and the mode's
  approval policy and sandbox: Ask is `untrusted` in `workspace-write`, Work in the folder is
  `on-request` in `workspace-write`, Read only is `on-request` in `read-only`, Auto adds Codex's
  `auto_review` reviewer. A message is `turn/start` with the model and effort (or `turn/steer`
  during a turn), Stop is `turn/interrupt`. Only `item/commandExecution/requestApproval` and
  `item/fileChange/requestApproval` wait for the user (Allow, Allow for this session, Deny as
  `accept`, `acceptForSession`, `decline`); any other request Codex makes is refused at once so
  it never waits. Codex's "Default" model is the one its `model/list` marks as default, never
  its configuration's (a configured model the account cannot use failed every turn). The
  conversation list, a thread's items, rename and removal go through `thread/list`,
  `thread/read`, `thread/name/set` and `thread/archive` of a short-lived app-server in the
  folder (30 seconds at most); removal archives, which Codex can undo. Checked against
  codex-cli 0.172.0.
- **OpenCode's local server, the same way** (`src-tauri/src/agent/opencode.rs`, added
  2027-01-01). Rust starts `opencode serve --hostname 127.0.0.1 --port <free port>` in the folder
  with a new password (`OPENCODE_PASSWORD`, basic auth) and the mode's permissions merged over the
  user's configuration (`OPENCODE_CONFIG_CONTENT`): Ask asks before edits, commands and fetches;
  Accept edits lets edits go ahead; Plan denies edits and runs OpenCode's `plan` agent; Auto lets
  edits, commands and fetches in the folder go ahead, as Tasks does. Anything else keeps the
  user's own rule. It uses OpenCode's documented HTTP API, not the newer `/api` one Tasks uses:
  that one's session runner refused OpenCode's own free model (`UnsupportedApiError`) when it was
  tried. A session is `POST /session` (or the saved one), a message
  `POST /session/{id}/prompt_async` with its text and pictures (`file` parts with a `data:` URL)
  and the picked `provider/model`, Stop `/abort`, a permission answer
  `/permission/{id}/reply` (`once`, `always`, `reject`). The view gets the session's events of
  `GET /event` (messages, parts and their deltas, permissions, status, errors); OpenCode's
  questions are rejected at once, so it never waits. Its models are `opencode models` (Tasks'
  list), its "Default" OpenCode's configured or default model; it takes no effort level. Its
  commands are those `GET /command` lists: `/compact` summarizes with the model, any other runs
  through `/session/{id}/command` with what was typed after it; Rust runs no name it does not list.
  The list, the messages, rename and removal go through `GET /session`, `/session/{id}/message`
  and `PATCH /session/{id}` (its `title`, or `time.archived`: removal archives) of a short-lived
  server in the folder. Checked against OpenCode 1.19.6 (a turn with a permission through Rust,
  and the list, a read, a rename and an archive).
- **Code in answers.** A fenced code block shows its language and a copy button, and is
  highlighted in the editors' colors by the fence's language (`editor-core/highlightCode.ts`,
  the CodeMirror grammars loaded on demand, nothing from the network); the shared `Markdown`
  component hands its code blocks to an owner that asks for them. An answer can be copied whole.
- **Slash commands.** A `/word` typed alone in the box lists the session's commands (those
  starting with it first, a few words for the usual ones), picked with the arrows and Enter or
  Tab, closed with Escape. Claude's are the answer to the `initialize` control request Rust
  starts it with, as its SDK does (each with its description, argument hint and aliases; 71 for
  this user against Claude Code 2.1.358), without the terminal-only ones its `init` line names
  and its internal `__` ones. A `/` typed before a session's first message starts Claude for
  them (no turn runs); a session counts as kept only once a turn's lines arrive, so that start
  is never resumed as a conversation. The commands Claude's terminal interface alone offers
  (`/resume`, `/permissions`, `/login`, …) are not among them, nor those the Agent's own
  controls do (`/model`, `/effort`, `/rename`). They go as messages: Claude answers them as text (`/context`, `/usage`, `/compact` checked with
  2.1.358). When `/clear` moves Claude to a new conversation, the session follows its id. Codex's
  are those its protocol has: `/compact` (`thread/compact/start`) and `/review` of the
  uncommitted changes (`review/start`), whose findings show as its answer; Rust runs no other.
- **Pictures.** A picture pasted into the message box (a screenshot or a copied image, Ctrl+V)
  joins the message, shown above its text and removable. Rust takes at most 8, PNG, JPEG, GIF or
  WebP, of at most 5 MB each, as base64, and sends them to Claude as image blocks before the text
  and to Codex as `image` inputs with a `data:` URL (both checked with Claude Code 2.1.358 and
  codex-cli 0.172.0). A message shows its pictures, a saved conversation too; a line's pictures
  are never cut with its long strings.
- **Rust writes only what it builds.** The renderer sends text; Rust wraps it as a user message.
  A permission answer names a request Claude made: Rust keeps each request's input and allows
  exactly that input (and, for "Allow for this session", the rules Claude suggested), or denies
  it. Interrupt and the permission mode are fixed control requests. Each line Claude writes goes
  to the chat's window as it is, with a tool result's long strings cut to 20,000 characters.
- **The view builds the conversation from those lines** (`src/plugins/agent/transcript.ts`, pure
  and tested): streaming text, thinking (collapsed), tool calls with their input and result (an
  edit as removed and added lines), permission requests with Allow, Allow for this session and
  Deny, interruptions and errors. Answers are rendered by the shared safe `Markdown` component:
  links open in the browser or in Mozaik (a file in a Text Editor or its module), pictures load
  only from local files, Mermaid, PlantUML and SVG blocks are drawn. No web picture loads.
- **The steps between two answers are one line** (2027-01-01, `steps.ts`), so that scrolling back
  shows the answers. Two or more tool calls, thinking and allowed permissions in a row become
  one line of what they did (`Edited store.ts, read 6 files, ran 2 commands, called serena 3
times`, and how many failed); while the agent works it names the step it is at. A click opens
  the steps, each with its own input and result. A failure does not open it. A permission that
  waits, was denied or expired is never folded. A command shows the description the agent gave it.
- **Context and limits come from Claude.** During a turn, the context is the last answer's
  input, cache and output tokens over `modelUsage.<model>.contextWindow` of the turn's result,
  and the limits are the `rate_limit_event`'s `unifiedWindows` (five hours, seven days: use
  and reset time). The ring is always there (decided 2027-01-01): Claude's start asks its
  process for `get_context_usage` (`totalTokens` over `maxTokens`) and `get_usage` (the
  `rate_limits` its `/usage` shows: each window's percent and `resets_at`), without a turn;
  opening the ring asks again, starting Claude when it does not run. `get_usage` is Claude's
  own request to its account, as its `/usage`; Mozaik sends none. A session that has not run
  yet shows the agent's and profile's last limits seen in this run of Mozaik, until their
  reset. Codex's and OpenCode's come only with their turns.
- **MCP servers (`/mcp`).** Claude's `/mcp` is a screen of its terminal interface, so in the
  Agent `/mcp` (typed or picked) and a plug button beside the ring open the session's MCP
  servers instead of sending a message: only those the user added (scope `user`, `project` or
  `local`; not a plugin's, a claude.ai connector's or the IDE's), each with its state, tool
  count and scope, a switch that turns it on or off and a reconnect button. They are the control
  requests `mcp_status`, `mcp_toggle` (`serverName`, `enabled`; kept by Claude as its own
  `/mcp` keeps it) and `mcp_reconnect` to the running process, built in Rust
  (`agent_control`), checked with Claude Code 2.1.358. Claude's start asks for the list too, and
  the plug shows how many of them are connected. The list is read again after each answer and,
  while a server connects, a few more times. Opening it starts Claude when it does not run.
  A new Claude session starts its process as it shows (decided 2027-01-01), without a turn, so the
  count, the context and the limits are there before the first message; a profile picked then
  starts it again. Sessions brought back from the list still start only when used. One start runs
  at a time for a session: a message sent meanwhile waits for it, and a saved conversation opened
  in the empty session ends that process first.
  Codex and OpenCode have no such panel yet. Adding servers, and Claude's plugin marketplace,
  stay in its terminal.
- **Profiles of kept sessions (decided 2027-01-01).** The list keeps the Claude profile of each
  session, so it is read and continued there, and Conversations lists every profile's. A session
  nothing was written to is not kept.
- **Branches (decided 2027-01-01).** Each folder of the list shows its branch faintly after its
  name (a detached commit by its short id), read by Rust from the repository's `HEAD` file, a
  worktree's too, without a Git process: as the list shows, on the window's focus and when a turn
  starts or ends. Nothing polls.
- **Accounts (decided 2027-01-01).** The profile menu (shown for Claude even with one profile)
  names each profile's account as `claude auth status --json` reports it (the plan as
  a mark by the name, the email or "Not logged in" under it), read when the menu opens, with an
  icon button at each row's end that logs in, or out after a second press: `claude auth login` or `claude auth logout` with its config folder, Claude opening
  the browser for the login. The profile's idle processes then end, since they hold the old
  account. Checked with Claude Code 2.1.358 (status of both profiles; login
  and logout were not run against the real account).
- **Choices.** Under the text, each its own small button opening its choices above it: the
  permission mode, then (past a divider) one button for the model and effort, with the agent's mark
  (`Opus · High`): its panel lists the models (Claude's aliases Fable, Opus, Sonnet, Haiku;
  Codex's `model/list`; OpenCode's `opencode models`) and stays open for the effort, a slider
  over its levels (low to max, or a Codex model's own); then Claude's profiles by their folder
  names when there is more than one. Claude's models are
  those its `initialize` answer lists (2027-01-01, checked with 2.1.358), named with their
  versions, the ones it marks `overflow` folded under "More models" (the list is the account's: a profile may have no Opus or Fable; a model its settings name is shown all the same, with the version the context answer gives), each with its own effort
  levels (none: no slider, and no effort is sent); before a first start the plain aliases show,
  or the version the conversation last ran as. No choice is called "Default" (decided 2027-01-01): the
  model, effort and profile the agent would use unpicked are the ones shown picked, and are not
  passed until the user picks another. Claude's are its profile's `settings.json` (`model`,
  then the model's `modelSettings` or the general `effortLevel`), a model id there named as
  `Opus 5.5`; without them Opus and High. Codex's are the model its list marks as default and
  that model's default effort; OpenCode's its `opencode.json` model, else the one its server
  reports, else the first of its list (`agent_defaults` reads only these settings files).
  The context ring beside the send button opens the context and the limits. An empty
  conversation shows the box in the middle. The mode changes in the running process for Claude;
  the other choices start the agent again on the same conversation with the next message, or (Codex's
  model and effort) go with it. A message sent while the agent works joins its turn.
- **Conversations.** Claude's list reads `<profile>/projects/<folder name>/<id>.jsonl` (each
  character of the folder but a letter or digit as `-`, Claude's naming), kept to the folder each
  names as `cwd`, the newest 50,. A conversation is titled by the user's name
  (Claude's `custom-title` line), else Claude's own (`ai-title`, or an older `summary`), else its
  first typed message; titles are read from the last 256 KB, where Claude appends them. Opening
  one shows its user and assistant lines (not subagents', not Claude Code's own meta lines), the
  newest 3,000, and the next message continues it.
- **Rename and delete.** Rename appends the one line Claude Code's own `/rename` writes
  (`{"type":"custom-title","customTitle":…,"sessionId":…}`), so `claude --resume` shows the name
  too; the name is one line of at most 200 characters. Delete asks in the conversation's row
  (or, for all the list shows, beside its search: those a session runs stay),
  then moves its file and the folder Claude keeps beside it (`<id>/`) to the Trash, never deletes
  permanently. Neither is offered for a conversation a chat runs. Nothing else writes to Claude's
  files. Claude Code itself may run the same conversation in a terminal at that moment: an
  appended line is one write, as Claude's own appends are.
- **Open in Agent.** The IDE's palette command `IDE: Open in Agent…` (local projects only) picks
  the agent (the one of the Agent's last used session comes picked), then asks Rust for that session (`agent_request_session`: one waiting request,
  the folder checked) and opens or raises the Agent's panel; the panel takes the request when it
  shows, or on the `agent-session-request` event if it shows already, and opens a new session
  of that agent in the folder. The IDE's own agent panels (027, 057), which ran the agents'
  terminal interfaces beside the code, were removed with it the same day: the Agent does what
  they did. Terminals no longer start an agent (`create_terminal` lost its `agent` and
  `conversation`).
- **Lifetime.** Closing a session's row, the panel or the window ends its process; Mozaik's exit
  ends all of them. Nothing is lost: the agent has written the conversation.
- **Shortcuts.** `agent.send` (Enter; Shift+Enter starts a new line) and `agent.interrupt`
  (Escape while Claude works), and `agent.details` (Alt+O: every step open with its input and
  result, again to close them, as Claude Code's Ctrl+O; what is read keeps its place. Ctrl+O is
  Mozaik's Open file), and `agent.previous`/`agent.next` (Alt+Up/Down: the user's message before
  or after the view's top, past the last one the end), rebindable in the Agent tab of Workspace Settings.

## Not included

Files attached to a message, a diff
view of the changes in the IDE, a cost display beyond the context meter's tooltip, and
any request of Mozaik's own for usage. They can come later, each by a decision.

## Consequences

- Claude Code's stream-json lines and its conversation files are not a stable interface. The
  model ignores what it does not know; a changed line shows less, never breaks the chat.
  Checked against Claude Code 2.1.358.
- Claude makes its own network requests, as in Tasks; Mozaik makes none for the Agent.
