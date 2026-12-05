/**
 * The Markdown preview's Find: matches in the rendered text, as the editors' Find takes them
 * (Match Case, Match Whole Word, Use Regular Expression). Pure, so the widget only maps the
 * offsets to DOM ranges.
 */
export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}
/** At most this many matches are counted and highlighted. */
export const MATCH_LIMIT = 10000;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = "[\\p{L}\\p{N}_]";

/** The search as a global expression, or null when a regular expression is invalid. */
export function findPattern(text: string, options: FindOptions): RegExp | null {
  const source = options.regex ? text : escape(text);
  const word = options.wholeWord
    ? `(?<!${WORD})(?:${source})(?!${WORD})`
    : source;
  try {
    return new RegExp(word, options.caseSensitive ? "gu" : "giu");
  } catch {
    return null;
  }
}

/** The [from, to) offsets of the non-empty matches in the text, in order. */
export function findMatches(text: string, pattern: RegExp): [number, number][] {
  const found: [number, number][] = [];
  pattern.lastIndex = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    if (m[0].length === 0) {
      pattern.lastIndex = m.index + 1;
      continue;
    }
    found.push([m.index, m.index + m[0].length]);
    if (found.length >= MATCH_LIMIT) break;
  }
  return found;
}
