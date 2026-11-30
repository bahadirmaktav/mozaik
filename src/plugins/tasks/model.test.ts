import { describe, expect, it } from "vitest";
import type { Selection, Task, TasksDocument } from "../../services/tasks";
import {
  allLabels,
  anchors,
  groups,
  jiraColumns,
  jiraStarted,
  labelColor,
  localDateTime,
  loggedShare,
  priorityLevel,
  projectColors,
  projectKey,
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
  preferences: { selection: selected, mode: "local" },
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

describe("the JIRA board", () => {
  const issue = (
    id: string,
    statusId: string,
    orderKey: number,
    onBoard = true,
  ) =>
    ({
      ...task(id, [], orderKey),
      jira: {
        origin: "o",
        key: id,
        url: "",
        statusId,
        statusName: "",
        priorityId: "",
        priorityName: "",
        descriptionWiki: "",
        updated: "",
        onBoard,
      },
    }) as Task;
  it("shows only issues, by board column in JIRA's order, the rest under Other", () => {
    const doc: TasksDocument = {
      ...document([
        task("local", ["Work"], 0),
        issue("B", "1", 1),
        issue("A", "1", 0),
        issue("C", "3", 2),
        issue("D", "9", 3),
        issue("E", "1", 4, false),
      ]),
      jiraBoard: {
        origin: "o",
        boardId: 1,
        refreshedAt: "",
        priorities: [],
        columns: [
          { name: "To Do", statusIds: ["1"], category: "todo" },
          { name: "Review", statusIds: ["3", "4"], category: "in_progress" },
        ],
      },
    };
    const columns = jiraColumns(doc);
    expect(columns.map((c) => [c.index, c.name, ids(c.tasks)])).toEqual([
      [0, "To Do", ["A", "B"]],
      [1, "Review", ["C"]],
      [null, "Other", ["D", "E"]],
    ]);
    // Labels and groups belong to each board.
    expect(allLabels(doc)).toEqual(["Work"]);
    const labelled: TasksDocument = {
      ...doc,
      tasks: doc.tasks.map((t) =>
        t.id === "A" || t.id === "D" ? { ...t, labels: ["ui"] } : t,
      ),
      preferences: {
        selection: work,
        jiraSelection: { kind: "label", name: "ui" },
        mode: "jira",
      },
    };
    expect(allLabels(labelled)).toEqual(["ui"]);
    expect(selection(labelled)).toEqual({ kind: "label", name: "ui" });
    expect(
      jiraColumns(labelled, selection(labelled)).map((c) => ids(c.tasks)),
    ).toEqual([["A"], [], ["D"]]);
    expect(
      jiraColumns(labelled, { kind: "unlabeled" }).map((c) => ids(c.tasks)),
    ).toEqual([["B"], ["C"], ["E"]]);
    expect(ids(groups(doc, { kind: "all" }).todo)).toEqual(["local"]);
    expect(priorityLevel("Blocker")).toBe("highest");
    expect(priorityLevel("critical")).toBe("high");
    expect(priorityLevel("Major")).toBe("medium");
    expect(priorityLevel("Minor")).toBe("low");
    expect(priorityLevel(" Lowest ")).toBe("lowest");
    expect(priorityLevel("Urgent")).toBe("medium");
  });
  it("gives each project of the board its own color", () => {
    const doc = document([
      issue("WEB-3", "1", 0),
      issue("MOZ-7", "1", 1),
      issue("MOZ-9", "1", 2),
      issue("OPS-1", "1", 3),
      task("LOCAL-1", [], 4),
    ]);
    const colors = projectColors(doc);
    expect([...colors.keys()]).toEqual(["MOZ", "OPS", "WEB"]);
    expect(new Set(colors.values()).size).toBe(3);
    expect(projectKey("MY-TEAM-12")).toBe("MY-TEAM");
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

describe("JIRA time tracking", () => {
  it("writes a local start time in JIRA's worklog format with its offset", () => {
    const local = localDateTime(new Date(2026, 10, 30, 9, 5));
    expect(local).toBe("2026-11-30T09:05");
    const started = jiraStarted(local)!;
    expect(started).toMatch(/^2026-11-30T09:05:00\.000[+-]\d{4}$/);
    // `|| 0`: in UTC the negated offset is -0, which toBe tells apart from 0.
    const offset = -new Date(2026, 10, 30, 9, 5).getTimezoneOffset() || 0;
    const sign = started.slice(-5, -4) === "-" ? -1 : 1;
    const minutes =
      sign * (Number(started.slice(-4, -2)) * 60 + Number(started.slice(-2)));
    expect(minutes).toBe(offset);
    expect(jiraStarted("")).toBeNull();
    expect(jiraStarted("2026-11-30")).toBeNull();
  });

  it("shares logged time against logged plus remaining", () => {
    const share = (
      spent: number | null,
      remaining: number | null,
      original: number | null,
    ) =>
      loggedShare({
        timeSpentSeconds: spent,
        remainingEstimateSeconds: remaining,
        originalEstimateSeconds: original,
      });
    expect(share(3600, 3600, 7200)).toBe(0.5);
    expect(share(7200, 0, 3600)).toBe(1);
    expect(share(null, null, 7200)).toBe(0);
    expect(share(null, null, null)).toBeNull();
    expect(share(1800, null, null)).toBe(1);
  });
});
