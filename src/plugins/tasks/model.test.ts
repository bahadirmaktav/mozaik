import { describe, expect, it } from "vitest";
import type { Selection, Task, TasksDocument } from "../../services/tasks";
import {
  allLabels,
  anchors,
  groups,
  labelColor,
  selection,
  step,
} from "./model";
import {
  parseMarkdown,
  type MarkdownNode,
} from "../../components/parseMarkdown";

const task = (
  id: string,
  labels: string[],
  orderKey: number,
  status = "todo",
) =>
  ({
    id,
    labels,
    orderKey,
    status,
    title: id,
    descriptionMarkdown: "",
    priority: "medium",
    createdAt: "",
    updatedAt: "",
  }) as Task;
const document = (
  tasks: Task[],
  selected: Selection = { kind: "all" },
): TasksDocument => ({
  schemaVersion: 2,
  revision: 1,
  tasks,
  preferences: { selection: selected },
});
const work: Selection = { kind: "label", name: "Work" };

describe("labels", () => {
  it("get a stable theme color and are listed once, by name", () => {
    expect(labelColor("Work")).toMatch(/^var\(--syntax-/);
    expect(labelColor("Work")).toBe(labelColor("Work"));
    const doc = document([
      task("a", ["work", "Home"], 0),
      task("b", ["Work", "home"], 1),
    ]);
    expect(allLabels(doc)).toEqual(["Home", "home", "work", "Work"]);
  });
});
const ids = (tasks: Task[]) => tasks.map((t) => t.id);

describe("task grouping and ordering", () => {
  const doc = document([
    task("c", [], 2),
    task("a", [], 0),
    task("b", ["Work"], 1),
    task("d", ["Work", "Home"], 3),
    task("x", ["Work"], 0, "done"),
  ]);
  it("merges All by the shared status order and filters by label or none", () => {
    expect(ids(groups(doc, { kind: "all" }).todo)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(ids(groups(doc, work).todo)).toEqual(["b", "d"]);
    expect(ids(groups(doc, work).done)).toEqual(["x"]);
    expect(ids(groups(doc, { kind: "label", name: "Home" }).todo)).toEqual([
      "d",
    ]);
    expect(ids(groups(doc, { kind: "unlabeled" }).todo)).toEqual(["a", "c"]);
  });
  it("falls back to All for a label no task has", () => {
    expect(selection(document([task("a", ["Work"], 0)], work))).toEqual(work);
    expect(selection(document([], work))).toEqual({ kind: "all" });
  });
  it("anchors drops to visible neighbours", () => {
    const visible = groups(doc, work).todo;
    expect(anchors(visible, 0)).toEqual({ before: "b", after: null });
    expect(anchors(visible, 2)).toEqual({ before: null, after: "d" });
    expect(anchors([], 0)).toEqual({ before: null, after: null });
    expect(step(visible, "b", 1)).toEqual({ before: null, after: "d" });
    expect(step(visible, "d", -1)).toEqual({ before: "b", after: null });
    expect(step(visible, "b", -1)).toBeNull();
  });
});

describe("markdown preview", () => {
  const tags = (nodes: (MarkdownNode | string)[]): string[] =>
    nodes.flatMap((n) =>
      typeof n === "string" ? [] : [n.tag, ...tags(n.children)],
    );
  const text = (nodes: (MarkdownNode | string)[]): string =>
    nodes.map((n) => (typeof n === "string" ? n : text(n.children))).join("");
  it("renders common Markdown with a fixed set of elements", () => {
    const nodes = parseMarkdown(
      "# Title\n\nSome **bold**, _em_, ~~old~~ and `code`.\n\n- [x] done\n- [ ] open\n\n3. three\n\n> quote\n\n```js\nlet a = 1;\n```",
    );
    expect(tags(nodes)).toEqual([
      "h1",
      "p",
      "strong",
      "em",
      "del",
      "code",
      "ul",
      "li",
      "task",
      "li",
      "task",
      "ol",
      "li",
      "p",
      "blockquote",
      "p",
      "pre",
    ]);
    expect(text(nodes)).toContain("Some bold, em, old and code.");
    expect(nodes[3]).toMatchObject({ tag: "ol", start: 3 });
    expect(text([nodes[5]])).toBe("let a = 1;");
  });
  it("keeps HTML, scripts, links and images inert", () => {
    const nodes = parseMarkdown(
      '<script>alert(1)</script>\n\nA <img src=x onerror=alert(1)> [link](javascript:alert(1) "t") ![pic](http://example.com/a.png) &lt;b&gt; \\*',
    );
    expect(tags(nodes)).toEqual(["p", "p", "link", "image"]);
    expect(text(nodes)).toContain("<script>alert(1)</script>");
    expect(text(nodes)).toContain("<img src=x onerror=alert(1)>");
    expect(text(nodes)).toContain("link pic <b> *");
    const paragraph = nodes[1] as MarkdownNode;
    expect(paragraph.children).toContainEqual({
      tag: "link",
      title: "javascript:alert(1)",
      // Only an owner that opens links reads it; Tasks renders none.
      href: "javascript:alert(1)",
      children: ["link"],
    });
  });
});
