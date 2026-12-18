import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

// Plain-text rendering of server Markdown (hover, completion docs) through a fixed set of
// elements: no attributes, links, images or raw HTML survive.
const ALLOWED = new Set([
  "P",
  "PRE",
  "CODE",
  "EM",
  "STRONG",
  "UL",
  "OL",
  "LI",
  "HR",
  "BR",
  "H1",
  "H2",
  "H3",
  "H4",
  "BLOCKQUOTE",
  "SPAN",
  "DIV",
]);
/** A hover's code block language (`cpp`, `c`), if an editor has already loaded it. */
export function codeLanguage(name: string) {
  return (
    LanguageDescription.matchLanguageName(languages, name)?.support?.language ??
    null
  );
}

export function sanitize(html: string) {
  const source = new DOMParser().parseFromString(html, "text/html").body;
  const output = document.createElement("div");
  const copy = (from: Node, to: Node) => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE)
        to.appendChild(document.createTextNode(node.textContent ?? ""));
      else if (node instanceof Element) {
        if (ALLOWED.has(node.tagName)) {
          const clean = document.createElement(node.tagName.toLowerCase());
          // Keep only highlighting classes from the client's own renderer (CodeMirror
          // names them like `ͼ1a`).
          const classes = node.getAttribute("class");
          if (classes && /^[\p{L}\p{N}_\s-]+$/u.test(classes))
            clean.setAttribute("class", classes);
          to.appendChild(clean);
          copy(node, clean);
        } else if (
          !["SCRIPT", "STYLE", "IFRAME", "OBJECT"].includes(node.tagName)
        )
          copy(node, to);
      }
    }
  };
  copy(source, output);
  return output.innerHTML;
}
