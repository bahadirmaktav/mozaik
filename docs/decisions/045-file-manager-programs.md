# 045 — The File Manager starts programs

The user asked on 2026-12-05 that a double click in the File Manager start an application, as
Windows Explorer does: the File Manager is meant to stand in for Explorer, and refusing every
program (decision 004, "Program files are not launched") made it fall short of that.

## Decision

- **Programs start.** A double click, Enter, Open in the context menu or a pin on a program
  starts it (`launch_entry` in `directory.rs`), with no arguments, in its own folder, and
  Mozaik neither waits for it nor keeps it. On Windows a program is an `.exe`, `.msi`,
  `.msix`/`.msixbundle`, `.appx`/`.appxbundle` or `.msc`, started through `ShellExecuteExW`,
  so Windows asks for elevation when the program needs it and shows its own warnings
  (SmartScreen, a downloaded file's mark). On Linux it is an ELF file (an AppImage too) with
  an execute bit, started directly in a process group of its own. Mozaik asks nothing first,
  as Explorer does not.
- **Scripts do not start.** `.ps1`, `.bat`/`.cmd`, `.sh`, `.py`, `.vbs` and other scripts are
  text: they open as Text Editor tabs, as before (Explorer, too, opens `.ps1` in an editor).
  A script runs only in a Terminal the user types in. A script that is not readable as text is
  refused by `open_entry` as before.
- **Shortcuts.** A `.lnk` that points to a program starts that program, read from the
  shortcut by Mozaik (`shortcuts.rs`), never the shortcut itself: its arguments and working
  folder are not used, so a shortcut cannot run a command line (`cmd.exe /c …`) through it. A
  shortcut to a script is refused with a notice.
- **Only the File Manager.** The IDE Explorer, an IDE file tab's "open in default application",
  a Markdown link and `mozaik -t` keep `open_entry`, which still refuses every program and
  script (`launchable`). Dragging a program onto a Text Editor does not start it.
- **Still refused.** File types that reach the network or change the system without being a
  program (`.url`, `.appref-ms`, `.application`, `.appinstaller`, `.reg`, `.inf`, `.hta`,
  `.jar`, `.scr`, `.cpl`, `.desktop`, …) keep being refused, as in decision 004.

## Why

A double click is the user's explicit request, the program is the one in the listed row, and
Windows' own protections stay in place; refusing it only sent the user to Explorer. Scripts
differ: a repository is full of them, a stray double click would run one without any visible
output, and the user usually wants to read or edit them.
