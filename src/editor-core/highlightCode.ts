import { LanguageDescription, type Language } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";

/**
 * A code block's text in the theme's highlighting colors, outside an editor (a Markdown
 * answer's fenced code): the language is found by its fence name (`ts`, `rust`, `bash`…) and
 * loaded on demand, as the editors load it. The classes are styled in `markdown.css` with the
 * same `--syntax-*` colors as `syntax.ts`.
 */
const classes = tagHighlighter([
  {
    tag: [
      tags.keyword,
      tags.modifier,
      tags.controlKeyword,
      tags.operatorKeyword,
    ],
    class: "tok-keyword",
  },
  { tag: [tags.typeName, tags.className, tags.namespace], class: "tok-type" },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.macroName,
    ],
    class: "tok-function",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    class: "tok-string",
  },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], class: "tok-number" },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    class: "tok-comment",
  },
  { tag: [tags.processingInstruction, tags.meta], class: "tok-meta" },
  {
    tag: [
      tags.propertyName,
      tags.attributeName,
      tags.special(tags.variableName),
    ],
    class: "tok-property",
  },
  { tag: tags.heading, class: "tok-heading" },
  { tag: tags.invalid, class: "tok-invalid" },
]);

/** Longer code stays plain: highlighting it would hold the view. */
const MAX_CODE = 100_000;
const loaded = new Map<string, Promise<Language | null>>();

function language(name: string) {
  const key = name.trim().toLowerCase();
  let pending = loaded.get(key);
  if (!pending) {
    const found = key
      ? LanguageDescription.matchLanguageName(languages, key, true)
      : null;
    pending = found
      ? found.load().then(
          (support) => support.language,
          () => null,
        )
      : Promise.resolve(null);
    loaded.set(key, pending);
  }
  return pending;
}

export interface Token {
  text: string;
  /** Empty for text no tag colors. */
  className: string;
}

/** The code as colored pieces, or null when its language is unknown or it is too long. */
export async function highlightCode(
  code: string,
  name: string,
): Promise<Token[] | null> {
  if (!name || code.length > MAX_CODE) return null;
  const found = await language(name);
  if (!found) return null;
  const tokens: Token[] = [];
  let at = 0;
  highlightTree(found.parser.parse(code), classes, (from, to, className) => {
    if (from > at) tokens.push({ text: code.slice(at, from), className: "" });
    tokens.push({ text: code.slice(from, to), className });
    at = to;
  });
  if (at < code.length) tokens.push({ text: code.slice(at), className: "" });
  return tokens;
}
