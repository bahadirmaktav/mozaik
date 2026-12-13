# Code signing policy

> [!NOTE]
> **Status: applied, not yet approved.** Mozaik has applied to the SignPath Foundation's free
> code signing program for open source projects. Until the application is approved and this
> note is removed, Mozaik's releases are **not** code-signed.

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

## What is signed

Once signing is in place, the Windows files of each release are signed:

- `mozaik.exe`, the application, and
- `Mozaik_<version>_x64-setup.exe`, its installer.

Only files built from this repository's source code are signed. The Microsoft ConPTY files the
installer ships beside `mozaik.exe` keep Microsoft's own signature. The Linux `.deb` and
AppImage are not signed.

## How releases are built

Releases are built only by the [Release workflow](.github/workflows/release.yml), on
GitHub-hosted runners, from the `main` branch of this public repository, with locked
dependencies. The workflow runs the checks first and then creates a draft release with each
file's SHA-256 checksum. Nothing built on a personal machine is signed.

## Team roles

- Committers and reviewers: [bahadirmaktav](https://github.com/bahadirmaktav)
- Approvers: [bahadirmaktav](https://github.com/bahadirmaktav)

Every signing request is approved by hand, release by release. Changes proposed by anyone
else, such as pull requests, are reviewed before they are merged.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it.

Mozaik has no accounts, telemetry, analytics, updater or cloud sync. It connects only to the
servers the user enters (such as a SonarQube, GitLab or JIRA server) and only when the user
asks, and it starts the programs the user chooses (such as Git or a coding agent). Those
servers and programs are governed by their own privacy policies.
