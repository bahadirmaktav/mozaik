# 058: Remote targets: Dev Containers and Remote - SSH

Status: accepted and implemented (user's request, 2026-12-26/27). A project opens in a running
container, from its `devcontainer.json`, or on an SSH host; there its files are read, saved,
listed, created, renamed, deleted, searched and watched, the IDE's terminals run the user's
shell, CMake configures, builds, cleans and runs targets, CTest runs the tests, GDB debugs,
clangd serves the code editors and Git backs Source Control. Not on a target yet: debug
configurations (`debug.json`), LLDB, rust-analyzer and Cargo, Coverage, clang-tidy runs, copy
or move between places, and WSL.

The user asked for what VS Code's Dev Containers and Remote - SSH extensions do, built into the
IDE. This lifts three items of the former "do not add" list in `docs/agents/boundaries.md`:
SSH management, remote or container builds, and remote or container debugging, for the IDE only.

## Decisions

- **A remote agent, as VS Code Server.** A small static Rust program, `mozaik-remote`
  (`x86_64`/`aarch64-unknown-linux-musl`), runs on the target and speaks a versioned,
  multiplexed protocol over stdio. A target differs only in the command that starts it:
  `docker exec -i` (or `podman exec -i`) for a container, `ssh <host>` for a host. Other options
  were rejected: a bind mount with path mapping does not reach SSH and leaves a second code path
  for ever; one remote shell command per operation (`cat`, `stat`, `mv`) cannot keep the save,
  revision and encoding guarantees and is slow for walks and search.
- **Two features.** Settings → IDE → Features gets **Dev Containers** (`devContainers`) and
  **Remote - SSH** (`remoteSsh`), switched separately (024). The agent and protocol are their
  shared base, not a feature. A feature cannot be turned off while one of its connections is
  open, so turning it off never drops a dirty remote document.
- **Only the IDE goes remote.** The workspace's Terminal, Text Editor, File Manager, Tasks and
  Notes stay local. The IDE's coding agent panels and Tasks agents do not run on a remote
  target. One window may hold local and remote IDE projects; the target belongs to the project.
- **The agent runs no free commands.** It accepts the protocol's fixed file operations and
  starts only the programs the "Processes" list allows locally (language servers, the fixed Git
  commands, CMake/CTest, Cargo's queries and steps, the debug adapters, clang-tidy, a built
  target, the user's login shell), with argument vectors Rust builds. It checks the program
  kind against its own closed list again.
- **VS Code's behaviour.** Flows follow VS Code's Dev Containers and Remote - SSH unless this
  record or the plan says otherwise.
- **Network, only on the user's action.** Mozaik's Rust starts `ssh` when the user connects;
  nothing reconnects at startup or polls. Authentication is the user's OpenSSH (`ssh_config`,
  keys, agent, ProxyJump). As in VS Code, `ssh`'s prompts (host key, password, passphrase,
  one-time code) are asked in the palette's input box through `SSH_ASKPASS` (`mozaik --askpass`,
  answering only its own connection); Mozaik keeps no password, passphrase or token. Docker pulls or builds
  images only on the user's Reopen in Container or Rebuild.
- **Shipped, never downloaded.** The agent comes with the installer and is copied to
  `~/.mozaik-server/<version>/` (or into the container) after the user's confirmation, checked
  by SHA-256; its version must match the application's exactly. The release workflow's `agent` job
  builds it once on Linux for x86_64 and, under QEMU, aarch64 (`scripts/remote-agent.mjs`,
  static musl, checked with `file`) and hands both to the Windows and Linux packages, which
  ship them as resources (`src-tauri/tauri.remote.conf.json`, `remote-agent/<arch>/`).
  `package:windows` and `package:linux` refuse to start without both (`--check`), so no package
  ships without the remote features.
- **Same file safety.** A shared crate holds revision checks, the same-directory temporary file,
  fsync and atomic rename, and the ignore-aware walk, used by Mozaik and the agent. Decoding
  (encodings, BOM, line endings) stays local; the agent moves bytes and revisions. Recovery
  snapshots, project settings and debug state stay in local app data, keyed by target and path;
  `.mozaik/debug.json` stays the one file in the project. A remote target has no Trash: every
  remote delete, Source Control's discard of untracked files included, asks for a permanent
  delete (`without_trash` names remote items). Renames never replace (`renameat2` with
  `RENAME_NOREPLACE`), and the agent never deletes `/` or a folder right under it.
- **Processes on the target.** The agent starts only the programs of its closed list
  (`Program`: the user's shell, `cmake`, `ctest`, `gdb`, `clangd`, `git`, a built target), finds the others itself on the
  target; a built target's path is the File API's artifact, which Rust checks to be inside the
  project or its build folder and the agent to be an executable file. Arguments are those Rust
  builds from the project's choices. A terminal's shell leads its own session on a terminal of its own; a tab's close
  hangs it up, then kills it. Output waits once 512 KiB are not yet acknowledged.
- **CMake on a target** uses the target's `cmake` and default compiler: kits and presets are
  local choices and do not apply (the status bar hides the kit). The build folder is
  `<source>/build/<variant>`; the File API query is the one file Mozaik writes there, and the
  reply is read through the agent with the local reader (`fileapi::Reply`).
- **Debugging on a target** uses its `gdb` (`--interpreter=dap`) in the one session of the
  application, with the local request filter. DAP `path` fields lose the target's address on
  the way out and get it back on the way in. The launch request carries no environment, so the
  program gets the target's own (a local launch's would be Mozaik's). LLDB, the debugger
  choice and `.mozaik/debug.json` are not used on a target yet.
- **clangd on a target** gets the build folder's compilation database. A remote file's URI is
  `mozaik-remote://<target>/<encoded path>` in the renderer (`toUri`); Rust swaps that prefix
  for `file:///` on the way out and back on the way in, in strings and in edit keys.
- **Search on a target.** The walk and the search are `files_core::search`, shared by Mozaik
  and the agent; the agent reads UTF-8 files only and counts the others as skipped, where a
  local search also reads legacy encodings. Replace reads and saves each file through the agent
  with the local revision check.
- **Watching on a target.** The agent watches the folders the IDE shows and the documents'
  folders with inotify, non-recursively as a local watch does, and its changes reach the
  windows as `disk-change` with remote paths: clean documents reload, dirty ones keep their
  edits and get the conflict choice.
- **Git on a target** runs the same fixed commands with the same settings (`ide::git::Top`):
  `core.fsmonitor` off, the repository's own clean filters off for status, no prompts or
  optional locks, pathspecs checked lexically against the repository folder.
- **Remote - SSH.** "Remote-SSH: Connect to Host…" lists `~/.ssh/config`'s hosts without
  wildcards or takes `user@host[:port]`, checked before it reaches `ssh` after `--`. A
  connection is one `ssh -T` session, as VS Code's, so `ssh` authenticates and asks once: a
  fixed `sh -c` script reports the host (Linux, its machine, the agents copied before) and waits
  for one line, `start <id>` or `install <id> <size>` with the agent's bytes (written to
  `~/.mozaik-server/<id>/` through a part file), then runs the agent on the same session. While
  the user decides about copying the agent the session waits, and Cancel ends it. The palette
  asks every question with its whole text above the choices (a new host's fingerprint: Yes,
  connect or No; copying the agent: Copy Agent or Cancel). `ssh`'s questions come through `SSH_ASKPASS`, which names
  Mozaik's own program: in that mode it hands the prompt to the running Mozaik over a loopback
  listener that lives only while that `ssh` runs and answers only its random token, and the
  palette asks it (passwords and codes typed hidden). Nothing is stored; keys and the agent
  need no question at all.
- **One connection per target.** Attaching to a container already connected reuses its
  connection, so its terminals, builds and sessions go on.
- **Connection loss loses nothing.** Remote processes end; documents stay open, saving fails
  with a clear error, recovery snapshots continue locally, and Reconnect compares revisions
  under the normal conflict rules.
- **Open Folder in Container.** "Dev Containers: Open Folder in Container" and "Rebuild and
  Open Folder in Container" build and start the active local project's container and open its
  workspace folder as a new IDE beside the local one: unlike VS Code's Reopen, the local IDE
  stays, so no unsaved document is at stake. The container carries labels with the local
  folder, the config's digest and its `remoteUser` (the agent runs as that user), so it is
  found again; a changed config is used only by Rebuild, which removes the old container after
  a confirmation. It keeps running `/bin/sh` with a wait loop, as VS Code's does. Lifecycle
  commands run with `docker exec`, not through the agent, as `remoteUser` in the workspace
  folder, after the user read and confirmed them; the renderer sends the confirmed digest and
  a config changed since is refused.
- **`devcontainer.json`, a subset.** `image`, `build.*`, workspace mount and folder, `mounts`,
  `containerEnv`/`remoteEnv`, users and a validated `runArgs` subset. Privileged or host-wide
  options need a separate confirmation: `--privileged`, added capabilities, devices, the host's
  network, PID or IPC, and anything that reaches outside the project folder, namely a bind mount
  of another host path (the home folder, keys, the Docker socket) or a build context or
  Dockerfile outside it, since the image's code could read those files and the build can reach
  the network. `postCreateCommand`/`postStartCommand` run only after the
  user sees and confirms the exact text, visibly in a remote terminal. `features` (an OCI
  download), Compose and port forwarding are out of V0.9.
- **Targets.** Linux only, from Windows and Linux Wayland. Docker by default, Podman (same
  command line) as a Settings choice. WSL and Windows containers are not in V0.9.
