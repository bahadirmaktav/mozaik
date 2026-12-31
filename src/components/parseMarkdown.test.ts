import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./parseMarkdown";

describe("Markdown", () => {
  it("reads tables into rows of header and body cells", () => {
    const [table] = parseMarkdown("| A | *B* |\n|---|---|\n| 1 | 2 |\n");
    expect(table).toEqual({
      tag: "table",
      children: [
        {
          tag: "tbody",
          children: [
            {
              tag: "tr",
              children: [
                { tag: "th", children: ["A"] },
                {
                  tag: "th",
                  children: [{ tag: "em", children: ["B"] }],
                },
              ],
            },
            {
              tag: "tr",
              children: [
                { tag: "td", children: ["1"] },
                { tag: "td", children: ["2"] },
              ],
            },
          ],
        },
      ],
    });
  });
});

describe("Markdown with HTML", () => {
  it("keeps raw HTML as text unless asked for", () => {
    const [p] = parseMarkdown("a <b>bold</b> b");
    expect(p).toEqual({
      tag: "p",
      children: ["a ", "<b>", "bold", "</b>", " b"],
    });
  });

  it("reads a README's centered pictures, links and captions", () => {
    const nodes = parseMarkdown(
      '<p align="center">\n  <a href="shot.webp"><img src="shot.webp" alt="Shot" width="100%" onerror="x()"></a>\n  <br><sub>Caption &amp; more</sub>\n</p>\n',
      { html: true },
    );
    expect(nodes).toEqual([
      {
        tag: "p",
        align: "center",
        children: [
          {
            tag: "link",
            href: "shot.webp",
            children: [
              {
                tag: "image",
                src: "shot.webp",
                alt: "Shot",
                width: "100%",
                children: [],
              },
            ],
          },
          { tag: "br", children: [] },
          { tag: "sub", children: ["Caption & more"] },
        ],
      },
    ]);
  });

  it("drops scripts and unknown attributes, and keeps the text of unknown tags", () => {
    const nodes = parseMarkdown(
      '<div onclick="x()"><script>window.hacked = 1</script><font color="red">kept</font></div>\n\nText <i>in</i> a <span style="color:red">line</span><script>no</script>.\n',
      { html: true },
    );
    expect(nodes).toEqual([
      { tag: "div", children: ["kept"] },
      {
        tag: "p",
        children: [
          "Text ",
          { tag: "em", children: ["in"] },
          " a ",
          { tag: "span", children: ["line"] },
          ".",
        ],
      },
    ]);
  });

  it("nests HTML around Markdown blocks and skips layout whitespace", () => {
    const nodes = parseMarkdown(
      '<details>\n<summary>More</summary>\n\n- one\n\n</details>\n\n<table>\n  <tr>\n    <td width="50%">x</td>\n  </tr>\n</table>\n',
      { html: true },
    );
    expect(nodes).toEqual([
      {
        tag: "details",
        children: [
          { tag: "summary", children: ["More"] },
          {
            tag: "ul",
            children: [
              { tag: "li", children: [{ tag: "p", children: ["one"] }] },
            ],
          },
        ],
      },
      {
        tag: "table",
        children: [
          {
            tag: "tbody",
            children: [
              {
                tag: "tr",
                children: [{ tag: "td", width: "50%", children: ["x"] }],
              },
            ],
          },
        ],
      },
    ]);
  });

  it("gives Markdown links and images their address", () => {
    const [p] = parseMarkdown(
      '[Agents](AGENTS.md "The rules") ![A *b*](a.png)',
    );
    expect(p.children).toEqual([
      {
        tag: "link",
        href: "AGENTS.md",
        title: "AGENTS.md",
        children: ["Agents"],
      },
      " ",
      {
        tag: "image",
        src: "a.png",
        title: "a.png",
        alt: "A b",
        children: ["A ", { tag: "em", children: ["b"] }],
      },
    ]);
  });
});

describe("Markdown diagrams", () => {
  it("reads mermaid and svg code blocks as diagrams, other blocks as code", () => {
    const nodes = parseMarkdown(
      "```mermaid\ngraph TD\n  A --> B\n```\n\n```SVG\n<svg/>\n```\n\n```js\nx()\n```\n",
    );
    expect(nodes).toEqual([
      {
        tag: "diagram",
        diagram: "mermaid",
        code: "graph TD\n  A --> B",
        children: [],
      },
      { tag: "diagram", diagram: "svg", code: "<svg/>", children: [] },
      { tag: "pre", language: "js", children: ["x()"] },
    ]);
  });

  it("reads plantuml and puml code blocks as PlantUML", () => {
    for (const language of ["plantuml", "PUML"])
      expect(parseMarkdown(`\`\`\`${language}\nA -> B\n\`\`\`\n`)).toEqual([
        { tag: "diagram", diagram: "plantuml", code: "A -> B", children: [] },
      ]);
  });

  it("keeps an svg HTML block whole as one diagram, never as elements", () => {
    const svg =
      '<svg viewBox="0 0 10 10"><script>alert(1)</script><rect width="10" height="10"/></svg>';
    expect(parseMarkdown(`${svg}\n\nafter\n`, { html: true })).toEqual([
      { tag: "diagram", diagram: "svg", code: svg, children: [] },
      { tag: "p", children: ["after"] },
    ]);
    // Without HTML it stays source text, as other HTML does.
    expect(parseMarkdown(svg)[0]).not.toHaveProperty("diagram");
  });

  it("keeps the lines of a code block in a quote or a list", () => {
    const pre = { tag: "pre", children: ["a\n\n  b\nc"] };
    expect(
      parseMarkdown("> ```\n> a\n>\n>   b\n> c\n> ```\n")[0].children,
    ).toEqual([pre]);
    expect(parseMarkdown("```\na\n\n  b\nc\n```\n")).toEqual([pre]);
  });

  it("takes an svg written over several lines", () => {
    const svg = '<svg viewBox="0 0 4 4">\n  <circle r="2"/>\n</svg>';
    expect(parseMarkdown(`${svg}\n`, { html: true })).toEqual([
      { tag: "diagram", diagram: "svg", code: svg, children: [] },
    ]);
  });

  it("drops an unclosed svg tag with its content, as before", () => {
    expect(parseMarkdown('<svg width="4">\n', { html: true })).toEqual([]);
  });
});
