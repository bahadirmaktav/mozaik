# Native release qualification

The manual checks, one file per area; read only the one you need. Older notes name items by number:
items 1 to 13 are in `workspace.md`, and `grep -rn '^67\.' docs/validation` finds a later one.

Run them separately on Windows 10/11 x64 + WebView2, Hyprland + WebKitGTK 4.1, and Ubuntu GNOME
Wayland + WebKitGTK 4.1, and record what `workspace.md` asks for. Do not mark a platform passed
based on browser tests or a successful build alone.

- [Workspace, files and release](validation/workspace.md)
- [Terminal](validation/terminal.md)
- [File Manager](validation/file-manager.md)
- [Tasks](validation/tasks.md)
- [Agent](validation/agent.md)
- [Excalidraw](validation/excalidraw.md)
- [Mermaid, Notes and the workspace key](validation/notes-and-mermaid.md)
- [IDE](validation/ide.md)
- [IDE: debugging](validation/ide-debugging.md)
- [Known implementation limits](validation/limits.md)
- [Calculator](validation/calculator.md)
- [Text Editor](validation/text-editor.md)
