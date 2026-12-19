import { describe, expect, it } from "vitest";
import type { Selection, Task, TasksDocument } from "../../services/tasks";
import {
  addedPrompt,
  agentPrompt,
  extraPrompt,
  allLabels,
  anchors,
  branchSlug,
  branchTemplate,
  fillBranch,
  labelAgentDefaults,
  groups,
  labelColor,
  priorityLevel,
  projectColors,
  projectKey,
  selection,
  step,
  taskPrompt,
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
  schemaVersion: 3,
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

describe("JIRA tasks on the board", () => {
  const issue = (id: string, orderKey: number, status = "todo") =>
    ({
      ...task(id, [], orderKey, status),
      jira: {
        origin: "o",
        key: id,
        url: "",
        descriptionMarkdown: "",
        statusName: "",
        priorityName: "",
        updated: "",
        missing: false,
      },
    }) as Task;
  it("share the four columns, the order and the label filter with local tasks", () => {
    const doc = document([
      task("local", ["Work"], 0),
      { ...issue("MOZ-1", 1), labels: ["ui"] },
      issue("MOZ-2", 0, "in_review"),
      task("review", [], 1, "in_review"),
    ]);
    const all = groups(doc, { kind: "all" });
    expect(Object.keys(all)).toEqual([
      "todo",
      "in_progress",
      "in_review",
      "done",
    ]);
    expect(ids(all.todo)).toEqual(["local", "MOZ-1"]);
    expect(ids(all.in_review)).toEqual(["MOZ-2", "review"]);
    // JIRA's labels filter like local ones.
    expect(allLabels(doc)).toEqual(["ui", "Work"]);
    expect(ids(groups(doc, { kind: "label", name: "ui" }).todo)).toEqual([
      "MOZ-1",
    ]);
    expect(
      selection(document(doc.tasks, { kind: "label", name: "ui" })),
    ).toEqual({ kind: "label", name: "ui" });
    expect(priorityLevel("Blocker")).toBe("highest");
    expect(priorityLevel("critical")).toBe("high");
    expect(priorityLevel("Major")).toBe("medium");
    expect(priorityLevel("Minor")).toBe("low");
    expect(priorityLevel(" Lowest ")).toBe("lowest");
    expect(priorityLevel("Urgent")).toBe("medium");
  });
  it("give the agent the issue and JIRA's description, then the user's text", () => {
    const jira = issue("MOZ-1", 0);
    jira.title = "Fix it";
    expect(agentPrompt(jira)).toBe("Task: MOZ-1 Fix it");
    jira.jira!.descriptionMarkdown = " Steps ";
    expect(agentPrompt(jira)).toBe("Task: MOZ-1 Fix it\n\nSteps");
    jira.agentPrompt = "Only the backend";
    expect(agentPrompt(jira)).toBe(
      "Task: MOZ-1 Fix it\n\nSteps\n\nOnly the backend",
    );
    // A whole prompt saved by an earlier version is not given twice.
    jira.agentPrompt = "Task: MOZ-1 Fix it\n\nSteps\n\nAnd tests";
    expect(extraPrompt(jira)).toBe("And tests");
    expect(taskPrompt(jira)).toBe("Task: MOZ-1 Fix it\n\nSteps");
    const local = { ...task("a", [], 0), descriptionMarkdown: "Why" };
    expect(agentPrompt(local)).toBe("Task: a\n\nWhy");
  });
  it("gives each JIRA project its own color", () => {
    const doc = document([
      issue("WEB-3", 0),
      issue("MOZ-7", 1),
      issue("MOZ-9", 2),
      issue("OPS-1", 3),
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

describe("label agent settings", () => {
  it("come from the task's first label that kept some", () => {
    const doc = document([task("a", ["Home", "Work"], 1)]);
    expect(labelAgentDefaults(doc, doc.tasks[0])).toBeNull();
    doc.preferences.agentDefaults = {
      Work: { mode: "local", provider: "claude", repository: "C:/repo" },
    };
    expect(labelAgentDefaults(doc, doc.tasks[0])).toEqual({
      label: "Work",
      defaults: doc.preferences.agentDefaults.Work,
    });
  });
  it("keep a new branch's folder and give each task its own name", () => {
    const one = { ...task("a", [], 1), title: "Fix the Login!" };
    expect(branchSlug(one)).toBe("fix-the-login");
    expect(
      branchTemplate("feature/fix-the-login", "fix-the-login", false),
    ).toBe("feature/{task}");
    expect(branchTemplate("feature/login-fix", "fix-the-login", false)).toBe(
      "feature/{task}",
    );
    expect(branchTemplate("develop", "fix-the-login", true)).toBe("develop");
    expect(fillBranch("feature/{task}-wip", "next")).toBe("feature/next-wip");
  });
  it("transliterates Turkish titles and prefixes JIRA branches with the issue key", () => {
    const local = {
      ...task("a", [], 1),
      title: "Çağrı ışığı için ölçüm",
    };
    expect(branchSlug(local)).toBe("cagri-isigi-icin-olcum");
    const jira = {
      ...local,
      jira: {
        origin: "o",
        key: "MOZ-42",
        url: "",
        descriptionMarkdown: "",
        statusName: "",
        priorityName: "",
        updated: "",
        missing: false,
      },
    } as Task;
    expect(branchSlug(jira)).toBe("MOZ-42-cagri-isigi-icin-olcum");
  });
});

describe("saved prompts", () => {
  it("adds the picked ones as they read now, before the task's own text", () => {
    const picked = task("a", [], 1) as Task;
    picked.agentPrompts = ["Tests", "Gone"];
    picked.agentPrompt = "Be brief.";
    const saved = [
      { name: "Other", text: "No." },
      { name: "Tests", text: "Run them." },
    ];
    expect(addedPrompt(picked, saved)).toBe("Run them.\n\nBe brief.");
  });
});
