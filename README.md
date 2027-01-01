<p align="center">
  <img src="docs/assets/banner.svg" alt="Mozaik: a desktop workspace you tile yourself" width="100%">
</p>

Mozaik is a calm, offline desktop workspace. Open the tools you need, tile them side by side
like the pieces of a mosaic, and get to work. Three of them go further than the rest: an
**IDE** for C/C++ and Rust, the **Agent**, a chat for Claude Code, Codex and OpenCode, and a
**Tasks** board that hands work to those agents.

It runs on Windows and Linux (Wayland) and is built with Tauri 2, Rust and React.

## What's inside

Every tool is a panel you tile, tab, float or close. The IDE, the Agent and Tasks come first.

<p align="center">
  <a href="docs/assets/screenshots/mozaik-ide.webp"><img src="docs/assets/screenshots/mozaik-ide.webp" alt="The IDE: Explorer, Outline, a C++ file with clangd and clang-tidy, and Problems"></a>
</p>

### The IDE

A code editor, a build system, a debugger and a test runner in one set of panels, without
leaving the workspace or sending a line of code anywhere.

- **Code:** clangd for C/C++ and rust-analyzer for Rust give completion, diagnostics, go to
  definition, rename and formatting. Outline, symbol and file search, minimap and a
  Markdown preview with Mermaid come with the editor.
- **Build and run:** CMake kits, presets and targets, or Cargo, with problems parsed from the
  compiler's output. Run a target in the bottom panel.
- **Debug:** GDB or `lldb-dap` with breakpoints, watches, the call stack and Debug Hover.
- **Test and measure:** CTest results with a failure's output, coverage reports from your own
  CMake target, clang-tidy findings with quick fixes, and a SonarQube view of the server's
  issues and Quality Gate.
- **Git:** Source Control with staging, discarding, a commit graph and side-by-side
  comparisons.
- **Remote:** open a folder in a Linux container (Dev Containers, a running container or a
  project's `devcontainer.json`) or on a Linux host over SSH (Remote - SSH). Files, terminals,
  CMake, CTest, GDB, clangd and Git then work there, through a small agent Mozaik ships and
  copies only after you confirm it.
- **Coding agents:** **IDE: Open in Agent…** starts a session of the Agent in the project's
  folder.

Each part is optional and uses the tools you already have installed (see
[Optional tools](#optional-tools)); Mozaik never downloads one.

### The Agent

A chat for coding agents: Claude Code, Codex and OpenCode, side by side in one panel.

- **Sessions by folder:** each session is one agent in one folder, shown with its Git branch. The list keeps them, the
  open ones come back when you open Mozaik again, and a folder's earlier conversations can be
  continued, renamed or removed (Claude's to the Trash, Codex's and OpenCode's archived).
- **Readable answers:** Markdown with tables, code highlighted with a copy button, Mermaid
  diagrams and local pictures; the steps between
  two answers fold into one line that opens with a click.
- **You decide:** a permission mode per session (Ask, Accept edits, Plan, Auto), Allow, Allow
  for this session or Deny on each request, and Stop at any time.
- **At hand:** the agent's models with their effort on a slider, its slash commands,
  screenshots pasted into the message, and the context and usage limits it reports. For
  Claude, also its MCP servers, each with a switch, and its profiles with their accounts.

It runs the agents you have installed and signed in to; Mozaik itself sends no request.

<p align="center">
  <a href="docs/assets/screenshots/mozaik-agent.webp"><img src="docs/assets/screenshots/mozaik-agent.webp" alt="The Agent: sessions of Claude Code, Codex and OpenCode by folder, and a Claude Code answer with a table and highlighted code"></a>
</p>

### Tasks

A Kanban board (To Do, In Progress, In Review, Done) for your own tasks and your assigned JIRA
issues, with labels, priorities and Markdown descriptions. Start work on a task and the board
follows the agent:

- **Hand a task to an agent** (Claude Code, Codex or OpenCode) in its own local worktree or in
  a GitLab clone, at once or at a time you schedule while Mozaik runs.
- **One merge request per task:** the agent's branch is published to a single merge request,
  and its state shows on the card. Send more instructions and the branch is pulled
  (fast-forward only) first.
- **You stay in charge:** work moves its card to In Progress and In Review, and only you move
  it to Done, after review. Nothing is ever deleted without asking.
- **JIRA:** add issues by searching for them. If you turn it on, starting work can transition
  the issue, and Done has the agent write a short report as a comment and move the issue to
  the status you chose.
- **MCP:** `mozaik --mcp` lets your coding agents list, add, update and start tasks, and read
  and write notes (see [Security](#security)).

<p align="center">
  <a href="docs/assets/screenshots/mozaik-tasks.webp"><img src="docs/assets/screenshots/mozaik-tasks.webp" alt="The Tasks board with tasks handed to Claude Code, Codex and OpenCode, and Claude Code's terminal for one of them"></a>
</p>

### And the rest

| Also in the box  | What it's for                                                               |
| ---------------- | --------------------------------------------------------------------------- |
| **Text Editor**  | Plain, simple text editing that keeps your encoding and line endings intact |
| **Terminal**     | Your own shell in as many tabs as you like                                  |
| **File Manager** | Browse, copy, move and rename local files; deletes go to the Trash          |
| **Notes**        | Quick Markdown pages that save themselves                                   |
| **Excalidraw**   | The original Excalidraw whiteboard                                          |
| **Diagrams**     | Mermaid and PlantUML diagrams written as text, with a live preview          |
| **Calculator**   | Scientific and Programmer modes, with history and memory                    |

Every window is its own workspace and starts empty. Split panels, drag tabs around, float a
panel on top, and close it when you're done.

## A look around

<table>
  <tr>
    <td width="50%"><a href="docs/assets/screenshots/mozaik-debugging.webp"><img src="docs/assets/screenshots/mozaik-debugging.webp" alt="Paused at a breakpoint in Cart::total with variables, watches and the call stack"></a><br><sub>Debugging with GDB: variables, watches and the call stack</sub></td>
    <td width="50%"><a href="docs/assets/screenshots/mozaik-source-control.webp"><img src="docs/assets/screenshots/mozaik-source-control.webp" alt="Source Control with its graph and a change compared side by side"></a><br><sub>Source Control: changes, the commit graph and a side-by-side comparison</sub></td>
  </tr>
</table>

<p align="center">
  <a href="docs/assets/screenshots/mozaik-workspace.webp"><img src="docs/assets/screenshots/mozaik-workspace.webp" alt="A Mermaid class diagram next to a Markdown note"></a>
  <br><sub>A class diagram next to the design note it belongs to</sub>
</p>

<sub>Every screenshot shows the same made-up example: <code>cart</code>, a small C++ shopping cart library, with its notes, tasks and agent sessions. They are made with <code>npm run screenshots</code>, on the browser tests' stand-ins for the native side.</sub>

## Getting started

Grab the Windows installer (or the Linux `.deb` and AppImage) from the
[Releases](../../releases) page, or [build it yourself](#build-from-source). Each file comes
with its SHA-256 checksum.

> [!NOTE]
> The installer isn't code-signed yet, so Windows SmartScreen may warn you the first time.
> Choose **More info → Run anyway**. Mozaik has applied for free code signing from the
> SignPath Foundation; see the [code signing policy](CODE_SIGNING_POLICY.md). Mozaik needs the Microsoft Edge WebView2 runtime, which
> Windows 10 and 11 usually already have; the installer doesn't download it.

The [user guide](docs/USER_GUIDE.md) explains every tool in detail.

## Optional tools

Mozaik itself needs nothing else. The IDE uses developer tools you already have installed; it
finds them on your `PATH` (or you pick them in **Settings → IDE**) and never downloads
anything. Each one is optional and only unlocks its own feature:

| Tool                                                     | Unlocks                                                        |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| [Git](https://git-scm.com)                               | File states, Source Control, comparisons                       |
| [clangd](https://clangd.llvm.org)                        | C/C++ completion, diagnostics, go to definition                |
| [CMake](https://cmake.org) and a compiler                | Configure, build, run and test (MSVC, MinGW GCC, Clang or GCC) |
| [GDB](https://www.sourceware.org/gdb/) 14+ or `lldb-dap` | Debugging (GDB needs Python; MSVC builds can't be debugged)    |
| [clang-tidy](https://clang.llvm.org/extra/clang-tidy/)   | Code analysis and quick fixes                                  |
| gcovr or llvm-cov (run from your own CMake target)       | Coverage reports Mozaik can show                               |
| `rust-analyzer` (`rustup component add rust-analyzer`)   | Rust completion, diagnostics, go to definition, formatting     |
| [Cargo](https://rustup.rs) (through rustup)              | Build, check, Clippy, run and debug Rust targets               |
| Claude Code, Codex or OpenCode, signed in                | The Agent, and coding agents on the Tasks board                |
| A GitLab or JIRA personal access token                   | Tasks that publish a merge request, or adding JIRA issues      |
| [Docker](https://www.docker.com) (Docker Desktop)        | Dev Containers: open a folder in a Linux container             |
| OpenSSH's `ssh` (built into Windows 10/11 and Linux)     | Remote - SSH: open a folder on a Linux host                    |

## Build from source

You need [Node.js](https://nodejs.org) 22.12 or newer and stable [Rust](https://rustup.rs).

- **Windows:** Visual Studio C++ Build Tools with the Windows SDK, and WebView2.
- **Linux:** WebKitGTK 4.1 and its friends, for example on Ubuntu/Debian:
  `sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf`

See [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/) if anything is missing.

```sh
npm ci
npm run conpty                            # Windows: current ConPTY beside the dev build
npm run tauri dev                         # run the app
npm run package:windows                   # Windows installer (with ConPTY, see decision 023)
npm run tauri build -- --bundles deb,appimage   # Linux packages (run on Linux)
```

On PowerShell with script execution disabled, use `npm.cmd` instead of `npm`.

## Security

Mozaik works offline: no accounts, telemetry, updater or remote assets. There are three
exceptions, all only when you act: Remote - SSH connects with your own OpenSSH, keys and
`ssh_config` to the host you enter (its password or code questions are asked in the palette and
never stored); the IDE's SonarQube view sends read-only requests to the
server you enter when you connect or refresh, and the Tasks board talks to the GitLab or JIRA
server you entered when you connect, search, start, publish or finish a task, search for or
add a JIRA issue, or refresh the JIRA tasks (also when the panel opens). If you enable the
workflow choices in Settings → Tasks, starting agent work may transition its issue and Done
has the task's agent write a report of the work, added as a JIRA comment, and then moves the
issue to the status you chose.
A GitLab task clones its branch, pushes it to its one merge request and pulls it
(fast-forward only) before each instruction and on Done. Nothing polls, and every token stays in
`credentials.json` in Mozaik's config folder, read only by Mozaik's native side.

`mozaik --mcp` starts a stdio MCP server with five Tasks tools (list the board, add a local
task or a JIRA issue by its key, edit a task or move it (not to Done), start or schedule agent
work on a task, and cancel a schedule) and three Notes tools (list the notes, read one, and
add, append to or replace one, never deleting). Keep the desktop app running while using it;
the MCP process opens no port and forwards each call through Mozaik's normal validation.
**Settings → General → MCP** registers it in Codex, Claude Code or OpenCode only when you
press Add (or Repair, Remove) there.

Mozaik only starts programs you ask for: your shell in a Terminal, in the IDE the tools
listed above, and in the Agent the agent of a session when you write to it, in the folder you
chose, with the permission mode you picked (OpenCode's local server listens only on
127.0.0.1, with a password of its own). A PowerShell terminal also runs the prompt file you chose in Settings → Terminal
(an example is in [examples/powershell](examples/powershell/path-venv-git-prompt.ps1)). The
File Manager starts the program you open there (`.exe`, an installer, `.msc`, a Linux
executable), with no arguments, as Explorer does; it never runs scripts, which open as text.
Like VS Code, rust-analyzer runs a project's
build scripts and procedural macros; turn that off in **Settings → IDE → Rust** for code you
don't trust. A task you hand to an agent, at once or at the time you scheduled while Mozaik
runs, runs it in that agent's auto mode, in a worktree or
clone Mozaik made for the task: Codex in its sandbox, Claude Code with its permission
classifier, OpenCode without a sandbox. Review what an agent did before you merge it.
Settings, tasks and notes live in your local app data folder.

## Status

The current release is **v0.33.0**. It's developed and tested on Windows, where the automated
tests pass. Linux Wayland builds and several native flows (dialogs, drag and drop, the
installer) haven't been checked by hand yet, so expect rough edges there. [STATUS](docs/STATUS.md) and [VALIDATION](docs/VALIDATION.md) track
exactly what has been verified, and [docs/decisions](docs/decisions/) explains why things work
the way they do.

Found a bug or have an idea? Please open an issue.

## Contributing

```sh
npm run check            # format, lint, file sizes, types and unit tests (-- --rust adds Rust)
npm run test:e2e         # browser interaction tests
npm run test:production  # checks the production build loads only bundled assets
npm run screenshots      # remakes the README's screenshots in docs/assets/screenshots
```

On Linux, run `npx playwright install --with-deps chromium` before the browser tests.
[AGENTS.md](AGENTS.md) and [docs/agents](docs/agents) describe the architecture and the rules the code follows.

## License

Mozaik is free software under the [GNU General Public License v3.0 or later](LICENSE). It
builds on many open-source projects; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
