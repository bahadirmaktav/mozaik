//! A project's files and its text search, shared by Mozaik and its remote agent (decision 058):
//! the walk `.gitignore` shapes, the query's pattern and the matches with their previews.
//! Decoding is the caller's: Mozaik reads every encoding it supports, the agent UTF-8.
use ignore::{WalkBuilder, overrides::OverrideBuilder};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

// A project listing is for quick open and search, not an index: past this the result says
// it was cut short instead of using more memory.
pub const MAX_FILES: usize = 50_000;
pub const MAX_MATCHES: usize = 5_000;
// Larger files are skipped by project search; they can still be opened and searched alone.
pub const MAX_SEARCH_BYTES: u64 = 4 * 1024 * 1024;
const PREVIEW_CHARS: usize = 240;

/// `path` relative to `root`, with `/`.
pub fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// `ignore_files`: whether `.gitignore`, `.ignore` and `.git/info/exclude` leave files out.
pub fn walk_with(
    root: &Path,
    exclude: &[String],
    ignore_files: bool,
) -> Result<WalkBuilder, String> {
    let mut overrides = OverrideBuilder::new(root);
    for pattern in exclude {
        overrides
            .add(&format!("!{}", pattern.trim()))
            .map_err(|e| format!("Invalid exclude pattern {pattern}: {e}"))?;
    }
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .parents(false)
        .git_global(false)
        .require_git(false)
        .git_ignore(ignore_files)
        .git_exclude(ignore_files)
        .ignore(ignore_files)
        .follow_links(false)
        .overrides(overrides.build().map_err(|e| e.to_string())?)
        .filter_entry(|entry| entry.file_name() != ".git")
        .sort_by_file_path(|a, b| a.cmp(b));
    Ok(builder)
}

/// The project's files, relative, or with `ignored` only those `.gitignore` leaves out; and
/// whether the list stopped at [`MAX_FILES`].
pub fn files(
    root: &Path,
    exclude: &[String],
    ignored: bool,
) -> Result<(Vec<String>, bool), String> {
    let is_file = |entry: &ignore::DirEntry| entry.file_type().is_some_and(|t| t.is_file());
    let listed: std::collections::HashSet<PathBuf> = if ignored {
        walk_with(root, exclude, true)?
            .build()
            .flatten()
            .filter(is_file)
            .map(ignore::DirEntry::into_path)
            .collect()
    } else {
        Default::default()
    };
    let mut files = Vec::new();
    for entry in walk_with(root, exclude, !ignored)?.build() {
        let Ok(entry) = entry else { continue };
        if !is_file(&entry) || listed.contains(entry.path()) {
            continue;
        }
        if files.len() == MAX_FILES {
            return Ok((files, true));
        }
        files.push(relative(root, entry.path()));
    }
    Ok((files, false))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub text: String,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub whole_word: bool,
    /// Also search what `.gitignore` leaves out (the project's exclude patterns still apply).
    #[serde(default)]
    pub ignored: bool,
}
pub fn pattern(query: &Query) -> Result<Regex, String> {
    if query.text.is_empty() {
        return Err("Enter text to search for".into());
    }
    if query.text.contains('\n') {
        return Err("Search works within single lines".into());
    }
    let mut source = if query.regex {
        query.text.clone()
    } else {
        regex::escape(&query.text)
    };
    if query.whole_word {
        source = format!(r"\b(?:{source})\b");
    }
    RegexBuilder::new(&source)
        .case_insensitive(!query.match_case)
        .multi_line(false)
        .size_limit(1 << 20)
        .build()
        .map_err(|e| format!("Invalid regular expression: {e}"))
}
fn utf16(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

/// A match in a line. Columns and lengths are UTF-16 code units, the unit of editor offsets.
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
pub struct Match {
    pub line: u32,
    pub column: u32,
    pub length: u32,
    pub preview: String,
    /// Where the match starts within `preview`, in UTF-16 code units.
    pub offset: u32,
}
fn preview(line: &str, start: usize) -> (String, u32) {
    let before: Vec<char> = line[..start].chars().collect();
    let skip = before.len().saturating_sub(60);
    let text: String = line.chars().skip(skip).take(PREVIEW_CHARS).collect();
    let offset = utf16(&before[skip..].iter().collect::<String>());
    (text, offset)
}
pub fn matches(text: &str, pattern: &Regex, limit: usize) -> Vec<Match> {
    let mut found = Vec::new();
    for (index, line) in text.split('\n').enumerate() {
        for m in pattern.find_iter(line) {
            if m.is_empty() {
                continue;
            }
            if found.len() == limit {
                return found;
            }
            let (preview, offset) = preview(line, m.start());
            found.push(Match {
                line: index as u32 + 1,
                column: utf16(&line[..m.start()]),
                length: utf16(m.as_str()),
                preview,
                offset,
            });
        }
    }
    found
}

/// A file with matches: its path (here only), its path in the project and its revision.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Found {
    #[serde(skip)]
    pub path: PathBuf,
    pub relative: String,
    pub revision: String,
    pub matches: Vec<Match>,
}
#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq)]
pub struct Searched {
    pub found: Vec<Found>,
    pub truncated: bool,
    /// Files left out because they are not text this side can read, or too large.
    pub skipped: u32,
}

/// Searches the project's text files. `decode` gives a file's text (lines ending in `\n`)
/// and revision, or `None` for a file it cannot read as text.
pub fn search(
    root: &Path,
    query: &Query,
    exclude: &[String],
    decode: impl Fn(&Path, &[u8]) -> Option<(String, String)>,
) -> Result<Searched, String> {
    let pattern = pattern(query)?;
    let mut result = Searched::default();
    let mut total = 0;
    for entry in walk_with(root, exclude, !query.ignored)?.build() {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if entry.metadata().map(|m| m.len()).unwrap_or(u64::MAX) > MAX_SEARCH_BYTES {
            result.skipped += 1;
            continue;
        }
        let Some((text, revision)) = std::fs::read(entry.path())
            .ok()
            .and_then(|bytes| decode(entry.path(), &bytes))
        else {
            result.skipped += 1;
            continue;
        };
        let found = matches(&text, &pattern, MAX_MATCHES - total);
        if found.is_empty() {
            continue;
        }
        total += found.len();
        result.found.push(Found {
            path: entry.path().to_owned(),
            relative: relative(root, entry.path()),
            revision,
            matches: found,
        });
        if total == MAX_MATCHES {
            result.truncated = true;
            break;
        }
    }
    Ok(result)
}

/// The agent's decoding: UTF-8 text without a NUL, its line endings made `\n`.
pub fn utf8_text(bytes: &[u8]) -> Option<(String, String)> {
    let text = std::str::from_utf8(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).ok()?;
    if text.contains('\0') {
        return None;
    }
    Some((
        text.replace("\r\n", "\n").replace('\r', "\n"),
        crate::digest(bytes),
    ))
}
