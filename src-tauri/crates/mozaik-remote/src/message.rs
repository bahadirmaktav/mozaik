//! The protocol's messages. The list of requests is closed: the agent does nothing else.
use files_core::search::{Query, Searched};
use serde::{Deserialize, Serialize};

/// Raised when a message changes meaning. Both sides come from one build, so a mismatch means
/// an old agent was left on the target.
pub const PROTOCOL: u32 = 11;

/// A request or reply with the id that pairs them.
#[derive(Debug, Serialize, Deserialize)]
pub struct Envelope<T> {
    pub id: u64,
    #[serde(flatten)]
    pub message: T,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    Hello {
        protocol: u32,
    },
    /// A path's metadata; `None` when nothing is there.
    Stat {
        path: String,
    },
    /// A regular file's bytes (in the reply's body) and revision.
    Read {
        path: String,
    },
    /// Replaces the file with the request's body if it still has revision `expected`, or only
    /// creates it when `expected` is `None` (`files_core::replace`).
    Replace {
        path: String,
        expected: Option<String>,
    },
    /// A folder's entries, links not followed.
    List {
        path: String,
    },
    /// The path with links and `..` resolved.
    Canonical {
        path: String,
    },
    /// Creates the folder and its missing parents (a CMake build folder).
    CreateFolder {
        path: String,
    },
    /// A project's files, relative (`files_core::search::files`).
    Files {
        root: String,
        exclude: Vec<String>,
        ignored: bool,
    },
    /// A project's text search, on UTF-8 files (`files_core::search::search`).
    Search {
        root: String,
        query: Query,
        exclude: Vec<String>,
    },
    /// Watches a folder (not its subfolders) until `Unwatch`.
    Watch {
        folder: String,
    },
    Unwatch {
        watch: u64,
    },
    /// Creates an empty file or a folder; fails when anything is there.
    Create {
        path: String,
        folder: bool,
    },
    /// Renames within its folder; fails when `to` exists.
    Rename {
        from: String,
        to: String,
    },
    /// Deletes permanently (a target has no Trash): a folder with its contents, a link itself.
    /// Mozaik asks the user first.
    Delete {
        path: String,
    },
    /// Starts a program of the closed list in `cwd`. With `pty`, on a terminal of that size.
    Spawn {
        program: Program,
        cwd: String,
        pty: Option<Size>,
    },
    /// Bytes for the process's input (the request's body).
    Input {
        process: u64,
    },
    Resize {
        process: u64,
        size: Size,
    },
    /// Mozaik showed `bytes` of the process's output: the agent may send that much more.
    Ack {
        process: u64,
        bytes: u64,
    },
    /// Hangs up the process (a terminal's close), then ends it if it does not exit.
    Kill {
        process: u64,
    },
}

/// The programs the agent starts. Mozaik never names a program's path: the agent finds each
/// one itself. Arguments are those Mozaik's Rust builds from validated choices, never the
/// renderer's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Program {
    /// The user's login shell (`$SHELL`, `/etc/passwd`, else `/bin/sh`), for a terminal.
    Shell,
    /// `cmake` on the target's `PATH`: configure, build and clean steps.
    Cmake { args: Vec<String> },
    /// `ctest` on the target's `PATH`: listing and running the build folder's tests.
    Ctest { args: Vec<String> },
    /// `gdb` on the target's `PATH`, as a debug adapter (`--interpreter=dap`).
    Gdb { args: Vec<String> },
    /// `clangd` on the target's `PATH`, the C and C++ language server.
    Clangd { args: Vec<String> },
    /// `git` on the target's `PATH`, for the IDE's fixed Git commands; it never prompts and
    /// takes no optional locks, as a local one.
    Git { args: Vec<String> },
    /// A program the project built: its path is the CMake File API's artifact, which Mozaik
    /// checked to be inside the project or its build folder.
    Target { path: String, args: Vec<String> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "reply", rename_all = "camelCase")]
pub enum Reply {
    Hello {
        protocol: u32,
        home: Option<String>,
        os: String,
        arch: String,
    },
    Stat {
        meta: Option<Meta>,
    },
    Read {
        revision: String,
    },
    Replaced {
        revision: String,
    },
    List {
        entries: Vec<Entry>,
    },
    Path {
        path: String,
    },
    Files {
        files: Vec<String>,
        truncated: bool,
    },
    Searched {
        result: Searched,
    },
    Watching {
        watch: u64,
    },
    /// Unasked, with id 0: paths in watched folders changed; none means anything may have.
    Changed {
        paths: Vec<String>,
    },
    Spawned {
        process: u64,
        /// The program that runs, such as `/bin/bash`.
        program: String,
    },
    Done,
    /// Unasked, with id 0: output of a process (the body); `err` for its standard error.
    Output {
        process: u64,
        #[serde(default)]
        err: bool,
    },
    /// Unasked, with id 0, after the process's last output.
    Exited {
        process: u64,
        code: Option<i32>,
        signal: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    File,
    Folder,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    /// What the path leads to; a broken link is `Other`.
    pub kind: Kind,
    /// The path itself is a symbolic link.
    pub link: bool,
    pub size: u64,
    /// Milliseconds since the Unix epoch.
    pub modified: Option<u64>,
    pub readonly: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    #[serde(flatten)]
    pub meta: Meta,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelopes_carry_the_tag_beside_the_id() {
        let json = serde_json::to_string(&Envelope {
            id: 7,
            message: Request::Replace {
                path: "/w/a.txt".into(),
                expected: None,
            },
        })
        .unwrap();
        assert_eq!(
            json,
            r#"{"id":7,"op":"replace","path":"/w/a.txt","expected":null}"#
        );
        let back: Envelope<Request> = serde_json::from_str(&json).unwrap();
        assert_eq!(back.id, 7);
        assert!(serde_json::from_str::<Envelope<Request>>(r#"{"id":1,"op":"exec"}"#).is_err());
    }
}
