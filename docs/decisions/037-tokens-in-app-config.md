# 037 — Tokens in the app config folder, not the system's credential store

Decisions [028](028-sonarqube.md) and [036](036-tasks-agent-board.md) kept the SonarQube,
GitLab and JIRA tokens in the system's credential store (`keyring`: Windows Credential
Manager, the Secret Service on Linux), with no fallback. That store is not always there:

- On Windows, `DisableDomainCreds = 1` under `HKLM\SYSTEM\CurrentControlSet\Control\Lsa`
  (set by policy or by hardening tools, also on Windows Home) makes Windows refuse the
  enterprise-persisted credential `keyring` writes. Connecting failed with "No such logon
  session", and the user could not connect GitLab at all.
- On Linux, a session without a Secret Service daemon (a bare Hyprland session) has no store,
  and a locked keyring stops the request until it is unlocked.

The store protects a token less than it seems: any program of the same user can read it.
What it adds is that the token is not plain text on disk, in backups or synced folders. Coding
agent CLIs (Claude Code on Windows and Linux, Codex, OpenCode) and tools such as npm, the AWS
CLI and kubectl keep their tokens in a file in the user's profile.

## Decision

- Tokens live in `credentials.json` in the app config folder (`%APPDATA%\dev.mozaik.desktop`,
  `~/.config/dev.mozaik.desktop`), apart from the settings files (`sonar.json`,
  `tasks-gitlab.json`, `tasks-jira.json`), so sharing or backing up settings does not take a
  token along. It maps a service (`Mozaik SonarQube`, `mozaik.tasks.gitlab`,
  `mozaik.tasks.jira`) and a server address to a token.
- Only Rust reads and writes it (`src-tauri/src/secrets.rs`); the renderer still sends a token
  once and gets back only whether one is kept. A token still goes only to its server.
- Writes are atomic replaces; on Unix the file is `0600`. A damaged file is reported and left
  unchanged, never overwritten. Tokens are never logged or put in error messages.
- The `keyring` dependency is removed; there is no credential store and no fallback order.
  Tokens kept in the store by earlier versions are not migrated: the user enters them again
  (Settings shows the connection without a token).

## Consequences

The token is plain text in the user's profile: a backup, sync or copy of the config folder
carries it, and an unencrypted disk exposes it. Disk encryption (BitLocker, LUKS) is the
protection. Connecting no longer depends on the platform's store or its policy.
