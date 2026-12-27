//! The commit message and the merge request description an agent writes, and the ones made
//! without it.
use super::{Session, Workspace};

/// The commit message in the agent's answer, and where it is: the last fenced block tagged
/// `commit` (`AUTONOMY` asks for it), or the last one of another tag, that starts with a
/// Conventional Commits subject.
pub(super) fn commit_block(answer: &str) -> Option<(usize, usize, String)> {
    let mut blocks = Vec::new();
    let mut open: Option<(usize, usize, bool)> = None;
    let mut at = 0;
    for line in answer.split_inclusive('\n') {
        let start = at;
        at += line.len();
        let Some(tag) = line.trim().strip_prefix("```") else {
            continue;
        };
        match open.take() {
            Some((from, body, tagged)) if tag.is_empty() => {
                let text = answer[body..start].replace("\r\n", "\n").trim().to_owned();
                let end = start + line.trim_end().len();
                if conventional(text.lines().next().unwrap_or_default()) {
                    blocks.push((from, end, text, tagged));
                }
            }
            // A fence with a tag inside a block is the block's text.
            Some(block) => open = Some(block),
            None => open = Some((start, at, tag.trim().eq_ignore_ascii_case("commit"))),
        }
    }
    let found = blocks
        .iter()
        .rposition(|block| block.3)
        .or_else(|| blocks.len().checked_sub(1))?;
    let (start, end, text, _) = blocks.swap_remove(found);
    Some((start, end, text))
}

/// The commit message an answer states, as the block it is asked for.
pub fn stated_commit(answer: &str) -> Option<String> {
    commit_block(answer).map(|(_, _, text)| format!("```commit\n{text}\n```"))
}

/// The agent's answer to `COMMIT_REQUEST`, where a bare message counts too.
pub fn requested_commit(answer: &str) -> Option<String> {
    stated_commit(answer).or_else(|| {
        let text = answer.trim();
        conventional(text.lines().next()?.trim_end()).then(|| format!("```commit\n{text}\n```"))
    })
}

/// The agent's answer without its commit block (for the merge request's description).
pub fn without_commit_block(answer: &str) -> String {
    match commit_block(answer) {
        Some((start, end, _)) => format!("{}{}", &answer[..start], &answer[end..])
            .trim()
            .to_owned(),
        None => answer.trim().to_owned(),
    }
}

/// A Conventional Commits subject line: a known type, an optional scope, `!`, a summary.
pub(super) fn conventional(subject: &str) -> bool {
    let Some((head, summary)) = subject.split_once(": ") else {
        return false;
    };
    let head = head.strip_suffix('!').unwrap_or(head);
    let (kind, scope_ok) = match head.split_once('(') {
        Some((kind, scope)) => (
            kind,
            scope
                .strip_suffix(')')
                .is_some_and(|scope| !scope.is_empty() && !scope.contains(['(', ')'])),
        ),
        None => (head, true),
    };
    const TYPES: [&str; 11] = [
        "feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore",
        "revert",
    ];
    TYPES.contains(&kind)
        && scope_ok
        && !summary.trim().is_empty()
        && summary == summary.trim()
        && subject.chars().count() <= 200
}

/// The message used when the agent gave none even when asked: the task's title says more than
/// a fixed text.
pub(super) fn fallback_commit(title: &str) -> String {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if conventional(&title) {
        return title;
    }
    if title.is_empty() {
        return "chore: apply agent changes".into();
    }
    let short: String = title.chars().take(64).collect();
    let cut = if short.len() < title.len() { "…" } else { "" };
    format!("chore: {}{cut}", short.trim_end())
}

/// The message a turn's changes are committed with: the agent's own, otherwise one from the
/// task's title (the flag says which). A JIRA task's key is added as a `JIRA: <key>` footer
/// unless the message has that line already, so the commit is linked to the issue.
pub fn commit_message(answer: &str, title: &str, jira_key: Option<&str>) -> (String, bool) {
    let agent = commit_block(answer).map(|(_, _, body)| body);
    let from_agent = agent.is_some();
    let mut message = agent.unwrap_or_else(|| fallback_commit(title));
    if let Some(key) = jira_key {
        let footer = format!("JIRA: {key}");
        if !message.lines().any(|line| line.trim() == footer) {
            message = format!("{message}\n\n{footer}");
        }
    }
    (message, from_agent)
}

/// Sent to the agent when its turn left changes and no commit message.
pub const COMMIT_REQUEST: &str = "Your answer has no commit message for the changes you made. Do \
     not change any files and do not run git commit. Answer only with the commit message for them, \
     in English and following Conventional Commits 1.0.0, in a fenced code block whose info string \
     is `commit`.";

/// Added to the first prompt of work that is published as a merge request.
const MERGE_REQUEST_RULES: &str = "Mozaik publishes this work as a GitLab merge request. Right \
     before the commit block, end your answer with the merge request's description in a fenced \
     code block whose info string is `merge-request`, with no other fenced block inside it. Write \
     it in GitLab Markdown, in the language of the task's title and description, for a reviewer \
     who has not seen this conversation. It has exactly three sections, their headings in that \
     language: `## Summary` (what was done and why, in a few plain sentences), `## Changes` (a \
     bullet list of the changes that matter to a reviewer) and `## Tests` (a bullet list of the \
     checks you actually ran, with their results; say so if you ran none).";

/// The task's prompt as the agent gets it first.
pub fn first_prompt(session: &Session) -> Option<String> {
    let prompt = session.messages.first()?.text.trim();
    Some(match session.workspace {
        Workspace::Remote(_) => format!("{prompt}\n\n{MERGE_REQUEST_RULES}"),
        Workspace::Local(_) | Workspace::Folder(_) => prompt.to_owned(),
    })
}

/// The answer without its last `merge-request` block, and that block's text.
pub fn split_merge_request(answer: &str) -> (String, Option<String>) {
    let mut found = None;
    let mut open = None;
    let mut at = 0;
    for line in answer.split_inclusive('\n') {
        let start = at;
        at += line.len();
        let Some(tag) = line.trim().strip_prefix("```") else {
            continue;
        };
        match open.take() {
            Some((from, body, wanted)) if tag.is_empty() => {
                if wanted {
                    found = Some((from, body, start, start + line.trim_end().len()));
                }
            }
            Some(block) => open = Some(block),
            None => open = Some((start, at, tag.trim().eq_ignore_ascii_case("merge-request"))),
        }
    }
    let Some((from, body, close, end)) = found else {
        return (answer.trim().to_owned(), None);
    };
    let text = answer[body..close].replace("\r\n", "\n").trim().to_owned();
    let rest = format!("{}{}", &answer[..from], &answer[end..]);
    (rest.trim().to_owned(), (!text.is_empty()).then_some(text))
}

/// The merge request's description: the JIRA issue's link and a `Closes <key>` line, then
/// what the agent wrote for it or, without that, its answer as the summary. GitLab's JIRA
/// integration reads `Closes <key>` (a bare key: a link is not matched) and transitions the
/// issue when the merge request is merged into the default branch; the commits only carry a
/// `JIRA: <key>` reference.
pub fn merge_request_description(
    written: Option<&str>,
    summary: &str,
    jira: Option<(&str, &str)>,
) -> String {
    let body = match written {
        Some(text) => text.to_owned(),
        None if summary.trim().is_empty() => String::new(),
        None => format!("## Summary\n\n{}", summary.trim()),
    };
    match jira {
        Some((key, url)) => format!("JIRA: [{key}]({url})\n\nCloses {key}\n\n{body}")
            .trim()
            .to_owned(),
        None => body,
    }
}
