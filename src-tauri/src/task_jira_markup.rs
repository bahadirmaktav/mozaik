//! JIRA Server/Data Center wiki markup to Markdown, for an imported issue's description.
//! It covers the common notation; anything else stays as plain text, and text inside code
//! blocks and `{{monospace}}` is never changed.

pub(crate) fn wiki_to_markdown(source: &str) -> String {
    let text = separate_code(&source.replace("\r\n", "\n").replace('\r', "\n"));
    let mut out: Vec<String> = Vec::new();
    // The closing tag of the open code block, and whether a quote or a table is open.
    let mut code: Option<&str> = None;
    // Where the open (or last) code block's fence is in `out`.
    let mut fence = 0;
    let mut quote = false;
    let mut table = false;
    let mut list = false;
    for line in text.lines() {
        if let Some(close) = code {
            match line.find(close) {
                Some(end) => {
                    if !line[..end].is_empty() {
                        push(&mut out, quote, line[..end].into());
                    }
                    close_fence(&mut out, quote, fence);
                    code = None;
                    let rest = line[end + close.len()..].trim();
                    if !rest.is_empty() {
                        push(&mut out, quote, inline(rest));
                    }
                }
                None => push(&mut out, quote, line.into()),
            }
            continue;
        }
        let trimmed = line.trim();
        if let Some((close, language, rest)) = code_open(trimmed) {
            gap(&mut out);
            table = false;
            list = false;
            fence = out.len();
            push(&mut out, quote, format!("```{language}"));
            match rest.find(close) {
                Some(end) => {
                    if !rest[..end].is_empty() {
                        push(&mut out, quote, rest[..end].into());
                    }
                    close_fence(&mut out, quote, fence);
                }
                None => {
                    if !rest.is_empty() {
                        push(&mut out, quote, rest.into());
                    }
                    code = Some(close);
                }
            }
            continue;
        }
        if let Some(rest) = quote_toggle(trimmed) {
            if quote {
                quote = false;
                out.push(String::new());
            } else {
                gap(&mut out);
                quote = true;
            }
            table = false;
            list = false;
            if !rest.is_empty() {
                push(&mut out, quote, inline(rest));
            }
            continue;
        }
        if trimmed.is_empty() {
            table = false;
            list = false;
            push(&mut out, quote, String::new());
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("bq. ") {
            gap(&mut out);
            out.push(format!("> {}", inline(rest)));
            out.push(String::new());
            continue;
        }
        if let Some((level, rest)) = heading(trimmed) {
            gap(&mut out);
            table = false;
            list = false;
            push(
                &mut out,
                quote,
                format!("{} {}", "#".repeat(level), inline(rest)),
            );
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("||") {
            if !table {
                gap(&mut out);
            }
            let cells = cells(rest.trim_end_matches("||"), "||");
            let count = cells.len();
            push(&mut out, quote, row(&cells));
            push(&mut out, quote, row(&vec!["---".into(); count]));
            table = true;
            list = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('|') {
            let cells = cells(rest.trim_end_matches('|'), "|");
            if !table {
                // Markdown tables need a header row.
                gap(&mut out);
                push(&mut out, quote, row(&vec![String::new(); cells.len()]));
                push(&mut out, quote, row(&vec!["---".into(); cells.len()]));
                table = true;
            }
            push(&mut out, quote, row(&cells));
            list = false;
            continue;
        }
        if let Some((markers, rest)) = list_item(trimmed) {
            if !list {
                gap(&mut out);
            }
            let indent: String = markers[..markers.len() - 1]
                .chars()
                .map(|marker| if marker == '#' { "   " } else { "  " })
                .collect();
            let bullet = if markers.ends_with('#') { "1." } else { "-" };
            push(
                &mut out,
                quote,
                format!("{indent}{bullet} {}", inline(rest)),
            );
            list = true;
            table = false;
            continue;
        }
        if table || list {
            gap(&mut out);
        }
        table = false;
        list = false;
        let text = if trimmed == "----" {
            "---".to_string()
        } else {
            inline(line.trim_end())
        };
        push(&mut out, quote, text);
    }
    if code.is_some() {
        close_fence(&mut out, quote, fence);
    }
    let joined = out.join("\n");
    joined.trim_matches('\n').to_string()
}

/// Puts each code block on lines of its own. JIRA takes `{code}` and `{noformat}` anywhere in a
/// line (`Log: {noformat}`); read line by line, the closing tag of such a block would open one
/// and turn code and text around. In a table row a block of one line becomes `{{monospace}}`,
/// as a Markdown cell holds no block.
fn separate_code(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((start, body, close)) = find_code(rest) {
        // A block that is never closed stays as it is.
        let Some(length) = rest[body..].find(close) else {
            break;
        };
        let end = body + length + close.len();
        out.push_str(&rest[..start]);
        let line = out.rsplit('\n').next().unwrap_or("").trim();
        let in_table = line.starts_with('|');
        let code = rest[body..body + length].trim();
        if in_table && !code.contains('\n') {
            out.push_str(&format!("{{{{{code}}}}}"));
            rest = &rest[end..];
            continue;
        }
        if !line.is_empty() {
            out.push('\n');
        }
        out.push_str(&rest[start..end]);
        rest = rest[end..].trim_start_matches([' ', '\t']);
        if in_table {
            // Only the row's closing bar is left of it.
            rest = rest.strip_prefix('|').unwrap_or(rest);
        }
        if !rest.is_empty() && !rest.starts_with('\n') {
            out.push('\n');
        }
    }
    out.push_str(rest);
    out
}

/// The next code tag outside `{{monospace}}`: where it starts, where its text starts and its
/// closing tag.
fn find_code(text: &str) -> Option<(usize, usize, &'static str)> {
    let mut at = 0;
    while let Some(found) = text[at..].find('{') {
        let start = at + found;
        let line = text[start..].lines().next().unwrap_or("");
        if let Some(inner) = line.strip_prefix("{{") {
            at = start + 2 + inner.find("}}").map_or(0, |end| end + 2);
        } else if let Some((close, _, rest)) = code_open(line) {
            return Some((start, start + line.len() - rest.len(), close));
        } else {
            at = start + 1;
        }
    }
    None
}

/// Closes the code block opened at `open`, with a fence longer than any run of backticks in
/// its text, so the text cannot end it.
fn close_fence(out: &mut Vec<String>, quote: bool, open: usize) {
    let longest = out[open + 1..]
        .iter()
        .flat_map(|line| line.split(|c| c != '`').map(str::len))
        .max()
        .unwrap_or(0);
    let fence = "`".repeat(longest.max(2) + 1);
    out[open] = out[open].replacen("```", &fence, 1);
    push(out, quote, fence);
}

fn push(out: &mut Vec<String>, quote: bool, line: String) {
    out.push(if !quote {
        line
    } else if line.is_empty() {
        ">".into()
    } else {
        format!("> {line}")
    });
}

/// A blank line before a block, so it never continues the paragraph above.
fn gap(out: &mut Vec<String>) {
    if out
        .last()
        .is_some_and(|line| !line.is_empty() && line != ">")
    {
        out.push(String::new());
    }
}

/// `{code}`, `{code:java}`, `{code:title=x|language=sql}` or `{noformat}`: the closing tag,
/// the fence language and the text after the tag.
fn code_open(line: &str) -> Option<(&'static str, String, &str)> {
    if let Some(rest) = line.strip_prefix("{noformat") {
        let end = rest.find('}')?;
        return Some(("{noformat}", String::new(), &rest[end + 1..]));
    }
    let rest = line.strip_prefix("{code")?;
    let end = rest.find('}')?;
    let parameters = &rest[..end];
    if !(parameters.is_empty() || parameters.starts_with(':')) {
        return None;
    }
    let language = parameters
        .trim_start_matches(':')
        .split('|')
        .find_map(|part| match part.split_once('=') {
            Some(("language", value)) => Some(value),
            Some(_) => None,
            None => Some(part),
        })
        .unwrap_or("")
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '#' | '-'))
        .collect();
    Some(("{code}", language, &rest[end + 1..]))
}

/// A `{quote}` or `{panel…}` tag alone at the start of a line, and the text after it.
fn quote_toggle(line: &str) -> Option<&str> {
    if let Some(rest) = line.strip_prefix("{quote}") {
        return Some(rest.trim());
    }
    let rest = line.strip_prefix("{panel")?;
    if !(rest.starts_with('}') || rest.starts_with(':')) {
        return None;
    }
    let end = rest.find('}')?;
    Some(rest[end + 1..].trim())
}

fn heading(line: &str) -> Option<(usize, &str)> {
    let rest = line.strip_prefix('h')?;
    let level = rest.chars().next()?.to_digit(10)? as usize;
    let rest = rest[1..].strip_prefix(". ")?;
    (1..=6).contains(&level).then_some((level, rest.trim()))
}

fn list_item(line: &str) -> Option<(&str, &str)> {
    let end = line
        .find(|c: char| !matches!(c, '*' | '#' | '-'))
        .unwrap_or(line.len());
    let (markers, rest) = line.split_at(end);
    // `-` lists only one level deep, so `----` stays a rule and `--` a dash.
    let valid =
        !markers.is_empty() && (markers == "-" || !markers.contains('-')) && rest.starts_with(' ');
    valid.then(|| (markers, rest.trim()))
}

/// Splits a table row at `separator`, but not inside `[link|text]` or `{{code}}`.
fn cells(row: &str, separator: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut current = String::new();
    let mut depth = 0usize;
    let mut rest = row;
    while !rest.is_empty() {
        if depth == 0 && rest.starts_with(separator) {
            cells.push(inline(current.trim()));
            current.clear();
            rest = &rest[separator.len()..];
            continue;
        }
        let c = rest.chars().next().unwrap();
        match c {
            '[' | '{' => depth += 1,
            ']' | '}' => depth = depth.saturating_sub(1),
            _ => {}
        }
        current.push(c);
        rest = &rest[c.len_utf8()..];
    }
    cells.push(inline(current.trim()));
    cells
}

fn row(cells: &[String]) -> String {
    format!("| {} |", cells.join(" | "))
}

/// Inline notation. `{{code}}`, links and images become finished pieces first, so the
/// emphasis rules never change their text.
fn inline(text: &str) -> String {
    let mut out = String::new();
    let mut plain = String::new();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        if let Some(inner) = rest.strip_prefix("{{")
            && let Some(end) = inner.find("}}")
        {
            out.push_str(&emphasis(&plain));
            plain.clear();
            let code = &inner[..end];
            let fence = if code.contains('`') { "``" } else { "`" };
            out.push_str(&format!("{fence}{code}{fence}"));
            rest = &inner[end + 2..];
            continue;
        }
        if c == '['
            && let Some(end) = rest.find(']')
            && let Some(link) = link(&rest[1..end])
        {
            out.push_str(&emphasis(&plain));
            plain.clear();
            out.push_str(&link);
            rest = &rest[end + 1..];
            continue;
        }
        if c == '!'
            && let Some(end) = rest[1..].find('!')
            && let Some(image) = image(&rest[1..end + 1])
        {
            out.push_str(&emphasis(&plain));
            plain.clear();
            out.push_str(&image);
            rest = &rest[end + 2..];
            continue;
        }
        plain.push(c);
        rest = &rest[c.len_utf8()..];
    }
    out.push_str(&emphasis(&plain));
    out
}

fn link(inner: &str) -> Option<String> {
    let (label, target) = match inner.split_once('|') {
        Some((label, target)) => (label.trim(), target.trim()),
        None => ("", inner.trim()),
    };
    if let Some(user) = target.strip_prefix('~') {
        return Some(format!("@{user}"));
    }
    let web = ["http://", "https://", "mailto:"]
        .iter()
        .any(|scheme| target.starts_with(scheme));
    if !web || target.contains(char::is_whitespace) {
        return None;
    }
    Some(if label.is_empty() {
        format!("<{target}>")
    } else {
        format!("[{label}]({target})")
    })
}

/// `!file.png!` or `!file.png|thumbnail!`: attachments are not imported, so only the name.
fn image(inner: &str) -> Option<String> {
    let name = inner.split('|').next()?.trim();
    let file = name.rsplit('/').next()?;
    (!name.is_empty() && !name.contains(char::is_whitespace) && file.contains('.'))
        .then(|| format!("(image: {file})"))
}

fn emphasis(text: &str) -> String {
    let text = strip_color(text);
    let text = wrap(&text, '*', "**");
    let text = wrap(&text, '-', "~~");
    let text = wrap(&text, '+', "");
    text.replace("\\\\", "  \n")
}

fn strip_color(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("{color") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 6..];
        match after.find('}') {
            Some(end) if after.starts_with('}') || after.starts_with(':') => {
                rest = &after[end + 1..];
            }
            _ => {
                out.push_str("{color");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// `*text*`-style emphasis: the marks sit at word edges and hug the text inside.
fn wrap(text: &str, mark: char, replacement: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let opens = chars[i] == mark
            && (i == 0 || !chars[i - 1].is_alphanumeric())
            && chars
                .get(i + 1)
                .is_some_and(|c| !c.is_whitespace() && *c != mark);
        if opens
            && let Some(end) = (i + 2..chars.len()).find(|&j| {
                chars[j] == mark
                    && !chars[j - 1].is_whitespace()
                    && chars.get(j + 1).is_none_or(|c| !c.is_alphanumeric())
            })
        {
            out.push_str(replacement);
            out.extend(&chars[i + 1..end]);
            out.push_str(replacement);
            i = end + 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::wiki_to_markdown as md;

    #[test]
    fn headings_and_emphasis() {
        assert_eq!(md("h1. Title"), "# Title");
        assert_eq!(md("h3. *Deep*"), "### **Deep**");
        assert_eq!(md("a *bold* and _it_ word"), "a **bold** and _it_ word");
        assert_eq!(
            md("-gone- but well-known x-y-z"),
            "~~gone~~ but well-known x-y-z"
        );
        assert_eq!(md("+under+ 2*3*4"), "under 2*3*4");
        assert_eq!(md("{color:red}red{color} text"), "red text");
        assert_eq!(md("one\\\\two"), "one  \ntwo");
    }

    #[test]
    fn monospace_links_and_images_are_kept_intact() {
        assert_eq!(md("run {{a *b* -c-}} now"), "run `a *b* -c-` now");
        assert_eq!(
            md("see [the docs|https://x.org/a-b-c_d] or [https://y.org]"),
            "see [the docs](https://x.org/a-b-c_d) or <https://y.org>"
        );
        assert_eq!(md("ask [~jdoe]"), "ask @jdoe");
        assert_eq!(md("[not a link] stays"), "[not a link] stays");
        assert_eq!(
            md("!shot.png|thumbnail! Wow! ok!"),
            "(image: shot.png) Wow! ok!"
        );
    }

    #[test]
    fn code_blocks_are_fenced_and_untouched() {
        assert_eq!(
            md("{code:java}\nint *a* = -1;\n{code}"),
            "```java\nint *a* = -1;\n```"
        );
        assert_eq!(
            md("{code:title=A.sql|language=sql}select 1{code}"),
            "```sql\nselect 1\n```"
        );
        assert_eq!(md("{noformat}\n*raw*\n{noformat}"), "```\n*raw*\n```");
        assert_eq!(md("{code}\nunclosed"), "```\nunclosed\n```");
    }

    #[test]
    fn code_blocks_start_and_end_anywhere_in_a_line() {
        assert_eq!(
            md("Log: {noformat}a *b*\n\n  c{noformat} then *this*\nend"),
            "Log:\n\n```\na *b*\n\n  c\n```\nthen **this**\nend"
        );
        assert_eq!(
            md("{noformat}x{noformat} and {code:sql}y{code}"),
            "```\nx\n```\nand\n\n```sql\ny\n```"
        );
        assert_eq!(
            md("* run {noformat}\nx\n{noformat}\n* next"),
            "- run\n\n```\nx\n```\n\n- next"
        );
        assert_eq!(
            md("{panel}{noformat}\nx\n{noformat}{panel}\nafter"),
            "> ```\n> x\n> ```\n\nafter"
        );
        assert_eq!(
            md("|a|{noformat}x y{noformat}|"),
            "|  |  |\n| --- | --- |\n| a | `x y` |"
        );
        // A tag in monospace or never closed is text.
        assert_eq!(
            md("{{a {code} b}} and {{c {code} d}}"),
            "`a {code} b` and `c {code} d`"
        );
        assert_eq!(md("a {noformat} b\nc"), "a {noformat} b\nc");
        // Backticks in the text never end the block.
        assert_eq!(
            md("{noformat}\n```\nx\n```\n{noformat}"),
            "````\n```\nx\n```\n````"
        );
    }

    #[test]
    fn lists_quotes_and_tables() {
        assert_eq!(
            md("intro\n* one\n** nested\n# first\n## sub\n- dash"),
            "intro\n\n- one\n  - nested\n1. first\n   1. sub\n- dash"
        );
        assert_eq!(md("----"), "---");
        assert_eq!(md("bq. said"), "> said");
        assert_eq!(
            md("{quote}\nhello\n\nthere\n{quote}\nafter"),
            "> hello\n>\n> there\n\nafter"
        );
        assert_eq!(md("{panel:title=Note}\nbody\n{panel}"), "> body");
        assert_eq!(
            md("||A||B||\n|1|[x|https://a.b]|"),
            "| A | B |\n| --- | --- |\n| 1 | [x](https://a.b) |"
        );
        assert_eq!(md("|a|b|"), "|  |  |\n| --- | --- |\n| a | b |");
    }

    #[test]
    fn a_mixed_description() {
        let source = "h2. Steps\r\n# Open *Tasks*\r\n# Import\r\n\r\nExpected: {{ok}}\r\n{code:bash}\r\nnpm test\r\n{code}";
        assert_eq!(
            md(source),
            "## Steps\n\n1. Open **Tasks**\n1. Import\n\nExpected: `ok`\n\n```bash\nnpm test\n```"
        );
    }
}
