# 054: Terminal tabs are named by their folder

Status: accepted (2026-12-18). The user asked that a terminal's tab show the folder it is in,
follow it when it changes, and still be renamable.

- **The shell says where it is.** PowerShell does not move its process with `Set-Location`, so the
  process cannot be asked. Each prompt prints the folder as OSC 9;9: a wrapper around PowerShell's
  prompt (after the profile and the prompt script of the settings, whose text stays as it is), and
  the `PROMPT` and `PROMPT_COMMAND` variables of Command Prompt and Bash, whose own values are
  kept. OSC 7, which some shells print themselves, is read too. Zsh and others that report
  nothing keep the name of the folder they started in.
- **The name.** The folder's last part; a name the user gave wins, and an emptied one gives the
  folder back. Coding agents, programs and debug output keep their own names.
- **Only a name.** The report is text any program can print: it is checked to be a plain path and
  is only shown, never opened or run. Nothing else of shell integration (command marks) is added.
