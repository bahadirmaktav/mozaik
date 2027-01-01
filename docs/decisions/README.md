# Decisions by topic

Read only the records of what you change. A later record wins over an earlier one on the same
topic. Add each new record here.

## Core, layout and shortcuts

- [001](001-foundation.md): Foundation
- [007](007-workspace-shortcuts.md): Workspace control key (V0.6)
- [014](014-mozaik.md): The name Mozaik
- [018](018-layout-templates.md): Layout templates
- [019](019-fonts.md): Fonts
- [021](021-themes-and-zoom.md): Color themes and IDE zoom
- [022](022-reload-and-command-line.md): Reload Window and `mozaik -ide <path>`
- [034](034-module-boundaries.md): Module boundaries
- [044](044-window-toasts.md): Window messages as toasts
- [052](052-add-in-a-new-window.md): Ctrl+Shift+Enter adds a module in a new window
- [053](053-web-addresses.md): Web addresses open in the system's browser
- [060](060-copying-selected-text.md): Copying selected text: a Copy menu and a "Copied" tip

## Text Editor and shared editor parts

- [002](002-editor-and-data.md): Editor, interaction and data decisions
- [016](016-tabs-and-editors.md): Tab menu, editor split and shared editing keys
- [029](029-markdown-links-and-themes.md): Markdown preview links and pictures, recent projects, VS Code-like dark themes
- [031](031-editor-structure-and-diagrams.md): Text Editor folding and brackets, diagrams in Markdown previews, Copy Path
- [043](043-text-encodings.md): Text files in other encodings

## Terminal

- [003](003-terminal.md): Terminal module (V0.2)
- [020](020-powershell-prompt.md): PowerShell prompt
- [023](023-conpty.md): Ship Microsoft's current ConPTY on Windows
- [054](054-terminal-tab-names.md): Terminal tabs are named by their folder

## File Manager

- [004](004-file-manager.md): File Manager (V0.3)
- [025](025-file-undo.md): Undo and Redo of file operations
- [045](045-file-manager-programs.md): The File Manager starts programs

## Tasks

- [005](005-tasks.md): Tasks (V0.4)
- [036](036-tasks-agent-board.md): Tasks agent board: Kanban, coding agents, GitLab and JIRA
- [037](037-tokens-in-app-config.md): Tokens in the app config folder, not the system's credential store
- [038](038-tasks-labels.md): Tasks labels instead of lists
- [039](039-tasks-jira-board.md): Tasks: a local board and a JIRA board
- [040](040-tasks-one-board.md): Tasks: one board, JIRA issues added one by one
- [041](041-tasks-scheduled-start.md): Tasks: a scheduled Start work
- [042](042-tasks-label-agent-settings.md): Tasks: Start work settings kept per label
- [046](046-tasks-workflow-and-mcp.md): Tasks: opt-in JIRA workflow writes and a narrow MCP bridge
- [047](047-tasks-one-merge-request-and-finish.md): Tasks: one merge request per task, Finish, and a JIRA report from the agent
- [048](048-task-agents-in-a-terminal.md): Tasks: the agent runs in a terminal the user can write to
- [049](049-tasks-stopped-agents-and-session-view.md): Tasks: stopped agents, the session view and the commit message
- [050](050-tasks-cancel-clear-and-notices.md): Tasks: Cancel, Clear Done, even fields and corner notices
- [051](051-tasks-claude-profiles.md): Tasks: Claude profiles
- [055](055-tasks-folders-and-saved-prompts.md): Tasks: work without a repository, saved prompts

## Excalidraw, Mermaid, Notes and Calculator

- [006](006-excalidraw.md): Excalidraw (V0.5)
- [008](008-mermaid.md): Mermaid diagrams (V0.6)
- [056](056-plantuml.md): PlantUML beside Mermaid
- [009](009-notes.md): Notes (V0.6, notes folder in the twelfth review)
- [035](035-calculator.md): Calculator

## IDE

- [010](010-ide.md): IDE module (V0.7)
- [011](011-cmake.md): CMake in the IDE
- [012](012-debugging.md): Debugging (V0.8)
- [013](013-testing.md): Testing view (CTest)
- [015](015-coverage.md): Coverage view
- [017](017-code-analysis.md): Code analysis: clang-tidy, and SonarLint deferred
- [024](024-ide-features.md): IDE features can be turned off
- [026](026-ide-and-file-manager-requests.md): IDE and File Manager requests after v0.11.0
- [027](027-ide-as-a-whole.md): The IDE as a whole, editor groups, file tabs (its coding agents replaced by 059)
- [057](057-agent-sessions-return.md): The IDE's agent sessions return with their project (replaced by 059)
- [028](028-sonarqube.md): SonarQube: the server's analysis in the IDE
- [030](030-cmake-starter-and-command-line.md): A starter CMake project, a floating IDE in a new window, `mozaik -i` and `mozaik -t`
- [032](032-explorer-syntax-motion-and-folders.md): Explorer refresh, Text Editor syntax, panel motion, typed folders, deletes without a Recycle Bin
- [033](033-rust.md): Rust in the IDE
- [058](058-remote-targets.md): Remote targets: Dev Containers and Remote - SSH

## Agent

- [059](059-agent-module.md): Agent: Claude Code, Codex and OpenCode in a chat
