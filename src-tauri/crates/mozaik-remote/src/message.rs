//! The protocol's messages. The list of requests is closed: the agent does nothing else.
use serde::{Deserialize, Serialize};

/// Raised when a message changes meaning. Both sides come from one build, so a mismatch means
/// an old agent was left on the target.
pub const PROTOCOL: u32 = 1;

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
