import { test, expect } from "@playwright/test";
import { closeSettings } from "./settings";
import {
  start,
  openProject,
  tree,
  code,
  openFile,
  codeMenu,
} from "./ide-support";

test("changes open as a diff of the open document and editing works without a language server", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd unavailable");
  const view = code(page, "main.cpp");
  await view.click();
  await page.keyboard.type("// still editable\n");
  await expect(view).toContainText("// still editable");
  await codeMenu(page, "Open Changes");
  await expect(
    page.getByRole("tab", { name: "main.cpp (changes)" }),
  ).toBeVisible();
  // The working tree change: the staged text against the current one.
  await expect(
    page.getByRole("textbox", { name: "Staged version" }),
  ).toContainText("return 0;");
  await expect(
    page.getByRole("textbox", { name: "Current version" }),
  ).toContainText("// still editable");
  // The staged side is read only (a cursor selects and finds there, typing changes
  // nothing); the current one is the document.
  const staged = page.getByRole("textbox", { name: "Staged version" });
  await expect(staged).toHaveAttribute("aria-readonly", "true");
  await staged.getByText("return 0;").click();
  await page.keyboard.type("typed");
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+c");
  await expect(staged).not.toContainText("typed");
  await expect(staged).not.toContainText("// return 0;");
  await expect(
    page.getByRole("textbox", { name: "Current version" }),
  ).not.toHaveAttribute("aria-readonly", "true");
});

test("a comparison edits its file: the code tab opens behind it and arrows revert changes", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await page.getByRole("tab", { name: "Source Control" }).click();
  await page
    .getByRole("list", { name: "Changes", exact: true })
    .getByRole("button", { name: /^main\.cpp/ })
    .click();
  const current = page.getByRole("textbox", { name: "Current version" });
  await expect(current).toHaveAttribute("contenteditable", "true");
  await expect(
    page.getByRole("tab", { name: "main.cpp", exact: true }),
  ).toHaveCount(0);
  await current.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("// edited here");
  // The edit is the file's document: its code tab opens behind the comparison, unsaved.
  await expect(page.getByRole("tab", { name: "main.cpp •" })).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "main.cpp (changes) •" }),
  ).toHaveAttribute("aria-selected", "true");
  // The arrow beside a change puts the staged lines back.
  const arrows = page.locator(".cm-merge-revert button");
  const before = await arrows.count();
  expect(before).toBeGreaterThan(1);
  await arrows.last().click();
  await expect.poll(() => arrows.count()).toBeLessThan(before);
  await expect(current).not.toContainText("// edited here");
  await expect(
    page.getByRole("tab", { name: "main.cpp", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "main.cpp", exact: true }).click();
  await expect(code(page, "main.cpp")).not.toContainText("// edited here");
  await expect(code(page, "main.cpp")).toContainText("return total;");
});

test("a comparison's current side goes to definitions and references, also without its code tab", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  await codeMenu(page, "Open Changes");
  const current = page.getByRole("textbox", { name: "Current version" });
  await expect(current).toContainText("return total;");
  await page
    .getByRole("button", { name: "Close main.cpp", exact: true })
    .click();
  await current.getByText("total").first().click();
  await page.keyboard.press("F12");
  await expect(code(page, "foo.h")).toBeFocused();
  await page.getByRole("tab", { name: "main.cpp (changes)" }).click();
  await current
    .getByText("total")
    .first()
    .click({ modifiers: ["Control"] });
  await expect(code(page, "foo.h")).toBeFocused();
  await page.getByRole("tab", { name: "main.cpp (changes)" }).click();
  await current.getByText("total").first().click();
  await page.keyboard.press("Shift+F12");
  await expect(page.getByText(/^References to /)).toBeVisible();
});

test("a comparison shows the whole file with an overview of its changes, or only the changes", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    // A long file with one line changed near its end.
    const lines = Array.from({ length: 200 }, (_, i) => `int v${i} = ${i};`);
    fake.head.set("/proj/src/main.cpp", lines.join("\n") + "\n");
    lines[180] = "int v180 = -1;";
    fake.disk.set("/proj/src/main.cpp", {
      text: lines.join("\n") + "\n",
      revision: "long",
    });
  });
  await page.getByRole("tab", { name: "Source Control" }).click();
  await page
    .getByRole("list", { name: "Changes", exact: true })
    .getByRole("button", { name: /^main\.cpp/ })
    .click();
  const current = page.getByRole("textbox", { name: "Current version" });
  await expect(current).toBeVisible();
  // The whole file by default: nothing folded, the change marked in the overview.
  const diff = page.locator(".diff-compare");
  await expect(diff.locator(".cm-collapsedLines")).toHaveCount(0);
  const overview = diff.locator(".diff-overview");
  await expect(overview).toBeVisible();
  const slider = overview.locator(".diff-overview-slider");
  await expect(slider).toBeVisible();
  const host = diff.locator(".diff-host");
  expect(await host.evaluate((e) => e.scrollTop)).toBe(0);
  // A press near the overview's end scrolls there.
  const box = (await overview.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.9);
  await expect.poll(() => host.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  await expect(current).toContainText("int v180 = -1;");
  // Changes Only folds the unchanged lines; pressed again, the whole file is back.
  const toggle = diff.getByRole("button", { name: "Changes Only" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(diff.locator(".cm-merge-b .cm-collapsedLines")).toHaveCount(2);
  await toggle.click();
  await expect(diff.locator(".cm-collapsedLines")).toHaveCount(0);
});

test("a comparison's sides have the Code Editor's selection keys and VS Code's find widget", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    const lines = ["int one = 1;", "int two = one;", "int three = one;"];
    fake.head.set("/proj/src/main.cpp", lines.join("\n") + "\n");
    lines[2] = "int three = one + 2;";
    fake.disk.set("/proj/src/main.cpp", {
      text: lines.join("\n") + "\n",
      revision: "find",
    });
  });
  await page.getByRole("tab", { name: "Source Control" }).click();
  await page
    .getByRole("list", { name: "Changes", exact: true })
    .getByRole("button", { name: /^main\.cpp/ })
    .click();
  const current = page.getByRole("textbox", { name: "Current version" });
  await expect(current).toContainText("one + 2");
  const sideB = page.locator(".diff-compare .cm-merge-b");
  // Ctrl+D adds the next match of the word: typing changes both.
  await current.getByText("int one = 1;").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+ArrowRight");
  await page.keyboard.press("Control+ArrowRight");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+d");
  await page.keyboard.type("uno");
  await expect(current).toContainText("int uno = 1;");
  await expect(current).toContainText("int two = uno;");
  // Undo brings the text back.
  await page.keyboard.press("Control+z");
  await expect(current).toContainText("int two = one;");
  // Ctrl+F: the widget counts the matches and steps through them.
  await page.keyboard.press("Control+f");
  const widget = sideB.locator(".cm-find");
  await expect(widget).toBeVisible();
  const find = widget.getByRole("textbox", { name: "Find" });
  await find.fill("one");
  // Undo kept Ctrl+D's selections; the added one is the main one, as in VS Code.
  await expect(widget.locator(".cm-find-count")).toHaveText(/[?12] of 3/);
  await find.press("Enter");
  await expect(widget.locator(".cm-find-count")).toHaveText(/of 3/);
  await widget.getByRole("button", { name: "Match Whole Word" }).click();
  await find.fill("on");
  await expect(widget.locator(".cm-find-count")).toHaveText("No results");
  // Ctrl+H shows Replace; Preserve Case keeps the match's case.
  await find.fill("one");
  await page.keyboard.press("Control+h");
  const replace = widget.getByRole("textbox", { name: "Replace" });
  await expect(replace).toBeVisible();
  await replace.fill("first");
  await widget.getByRole("button", { name: "Replace All" }).click();
  await expect(current).toContainText("int two = first;");
  await expect(current).toContainText("int three = first + 2;");
  await page.keyboard.press("Escape");
  await expect(widget).toHaveCount(0);
  // The read-only side finds, but has no Replace.
  const staged = page.getByRole("textbox", { name: "Staged version" });
  await staged.getByText("int one = 1;").click();
  await page.keyboard.press("Control+h");
  const other = page.locator(".diff-compare .cm-merge-a .cm-find");
  await expect(other).toBeVisible();
  await expect(other.getByRole("textbox", { name: "Replace" })).toBeHidden();
  await expect(staged).toContainText("int two = one;");
});

test("a comparison's sides resize by their line and scroll sideways together from bars at the bottom", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    const lines = Array.from({ length: 120 }, (_, i) => `int v${i} = ${i};`);
    // The old side is wide too, less than the new one.
    lines[5] = `int v5 = ${"5 + ".repeat(40)}5;`;
    fake.head.set("/proj/src/main.cpp", lines.join("\n") + "\n");
    lines[2] = `int v2 = ${"1 + ".repeat(80)}2; // the end of a long line`;
    fake.disk.set("/proj/src/main.cpp", {
      text: lines.join("\n") + "\n",
      revision: "wide",
    });
  });
  await page.getByRole("tab", { name: "Source Control" }).click();
  await page
    .getByRole("list", { name: "Changes", exact: true })
    .getByRole("button", { name: /^main\.cpp/ })
    .click();
  const diff = page.locator(".diff-compare");
  const sideA = diff.locator(".cm-mergeViewEditor").first();
  await expect(diff.locator(".cm-merge-b")).toContainText("long line");
  // The line between the sides moves with a drag; a double click centers it again.
  const splitter = diff.getByRole("separator", {
    name: "Resize the comparison's sides",
  });
  const width = (await sideA.boundingBox())!.width;
  const line = (await splitter.boundingBox())!;
  await page.mouse.move(line.x + line.width / 2, line.y + 20);
  await page.mouse.down();
  await page.mouse.move(line.x - 120, line.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => (await sideA.boundingBox())!.width)
    .toBeLessThan(width - 100);
  await splitter.dblclick();
  await expect
    .poll(async () => Math.abs((await sideA.boundingBox())!.width - width))
    .toBeLessThan(2);
  // The new side's long line scrolls from its bar under the view, not under its last line.
  const bars = diff.locator(".diff-hbars");
  await expect(bars).toBeVisible();
  const host = (await diff.locator(".diff-host").boundingBox())!;
  const barBox = (await bars.boundingBox())!;
  expect(barBox.y).toBeGreaterThanOrEqual(host.y + host.height - 1);
  expect(barBox.y).toBeLessThan(host.y + host.height + 20);
  const barB = bars.locator(".diff-hbar").nth(1);
  await barB.evaluate((e) => (e.scrollLeft = 200));
  await expect
    .poll(() =>
      diff.locator(".cm-merge-b .cm-scroller").evaluate((e) => e.scrollLeft),
    )
    .toBe(200);
  // As in VS Code, the sides scroll sideways together.
  const scrollerA = diff.locator(".cm-merge-a .cm-scroller");
  await expect.poll(() => scrollerA.evaluate((e) => e.scrollLeft)).toBe(200);
  // Past the old side's end, it stops there and the new side keeps its place.
  await barB.evaluate((e) => (e.scrollLeft = e.scrollWidth));
  const endA = await scrollerA.evaluate((e) => e.scrollWidth - e.clientWidth);
  await expect.poll(() => scrollerA.evaluate((e) => e.scrollLeft)).toBe(endA);
  const scrollerB = diff.locator(".cm-merge-b .cm-scroller");
  const endB = await scrollerB.evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(endB).toBeGreaterThan(endA);
  await page.waitForTimeout(100);
  expect(await scrollerB.evaluate((e) => e.scrollLeft)).toBe(endB);

  // A sideways wheel or touchpad scroll over a side moves both in the same frame.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await barB.evaluate((e) => (e.scrollLeft = 0));
  await expect.poll(() => scrollerA.evaluate((e) => e.scrollLeft)).toBe(0);
  await expect.poll(() => scrollerB.evaluate((e) => e.scrollLeft)).toBe(0);
  await page.evaluate(() => {
    const side = (name: string) =>
      document.querySelector(`.diff-compare .cm-merge-${name} .cm-scroller`)!;
    const frames: number[][] = ((window as any).__frames = []);
    const read = () => {
      frames.push([side("a").scrollLeft, side("b").scrollLeft]);
      if (frames.length < 60) requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  });
  const over = (await scrollerB.boundingBox())!;
  await page.mouse.move(over.x + 60, over.y + 60);
  for (const delta of [10, 14, 20, 120]) await page.mouse.wheel(delta, 0);
  await expect.poll(() => scrollerB.evaluate((e) => e.scrollLeft)).toBe(164);
  await expect
    .poll(() => page.evaluate(() => (window as any).__frames.length))
    .toBe(60);
  const frames: number[][] = await page.evaluate(
    () => (window as any).__frames,
  );
  expect(frames.filter(([a, b]) => Math.abs(a - b) > 1)).toEqual([]);
  // A mouse wheel's notch glides there instead of jumping.
  expect(new Set(frames.map(([, b]) => Math.round(b))).size).toBeGreaterThan(5);
  // Over the old side, stopped at its end, the new side still scrolls on.
  const left = (await scrollerA.boundingBox())!;
  await page.mouse.move(left.x + 60, left.y + 60);
  await page.mouse.wheel(endB, 0);
  await expect.poll(() => scrollerB.evaluate((e) => e.scrollLeft)).toBe(endB);
  expect(await scrollerA.evaluate((e) => e.scrollLeft)).toBe(endA);
});

test("Source Control marks rows with Ctrl and Shift, stages them together, refreshes and shows the graph", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  const status: unknown[] = [];
  await page.exposeFunction("__statusAsked", () => status.push(1));
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { ideBackend } = await import(loaded("/src/services/ide.ts"));
    const staged = new Set<string>();
    ideBackend.gitStatus = async () => {
      (window as any).__statusAsked();
      return {
        root: "/proj",
        branch: "main",
        head: "m1",
        ignored: [],
        changes: ["a", "b", "c"]
          .map((n) => `/proj/${n}.txt`)
          .map((path) =>
            staged.has(path)
              ? { path, status: "M", staged: "M", unstaged: null }
              : { path, status: "M", staged: null, unstaged: "M" },
          ),
      };
    };
    ideBackend.stage = async (_root: string, paths: string[]) => {
      paths.forEach((p: string) => staged.add(p));
    };
    // The files of a commit and their text on both sides of it.
    ideBackend.commitFiles = async (_root: string, hash: string) =>
      hash === "a1"
        ? [{ path: "/proj/src/main.cpp", oldPath: null, status: "M" }]
        : [];
    ideBackend.commitText = async (_root: string, hash: string) =>
      hash === "a1" ? "int main() { return 0; }\n" : "int main() {}\n";
  });
  await page.getByRole("tab", { name: "Source Control" }).click();
  // Opening the view asks Git again.
  await expect.poll(() => status.length).toBeGreaterThan(0);
  const before = status.length;
  await page.getByRole("button", { name: "Refresh Source Control" }).click();
  await expect.poll(() => status.length).toBeGreaterThan(before);

  const changes = page.getByRole("list", { name: "Changes", exact: true });
  const row = (name: string) => changes.locator(".scm-row", { hasText: name });
  await row("a.txt").locator(".project-row").click();
  await row("c.txt")
    .locator(".project-row")
    .click({ modifiers: ["Shift"] });
  await expect(changes.locator(".scm-row.selected")).toHaveCount(3);
  await row("b.txt")
    .locator(".project-row")
    .click({ modifiers: ["Control"] });
  await expect(changes.locator(".scm-row.selected")).toHaveCount(2);
  await expect(row("b.txt")).not.toHaveClass(/selected/);
  // The menu of a marked row stages every marked row.
  await row("a.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Stage 2 Files" }).click();
  const staged = page.getByRole("list", { name: "Staged Changes" });
  await expect(staged.locator(".scm-row")).toHaveCount(2);
  await expect(row("b.txt")).toBeVisible();

  // The graph lists the history with its references.
  const commits = page.getByRole("list", { name: "Commits" });
  await expect(commits.locator(".git-graph-row")).toHaveCount(4);
  await expect(commits.locator(".git-graph-subject").first()).toHaveText(
    "Merge feature",
  );
  await expect(commits.locator(".ref-head")).toHaveText("main");
  await expect(commits.locator(".ref-tag")).toHaveText("v1");
  // The authors hide and show again from the Graph section's button.
  await expect(commits.locator(".git-graph-author").first()).toHaveText("Ada");
  await page.getByRole("button", { name: "Hide Commit Authors" }).click();
  await expect(commits.locator(".git-graph-author")).toHaveCount(0);
  await page.getByRole("button", { name: "Show Commit Authors" }).click();
  await expect(commits.locator(".git-graph-author")).toHaveCount(4);
  // A commit opens to its files; a file opens the commit's comparison among the code.
  await commits.locator(".git-graph-row", { hasText: "Fix the build" }).click();
  const file = commits.locator(".git-graph-file", { hasText: "main.cpp" });
  await expect(file).toContainText("M");
  await file.click();
  await expect(
    page.getByRole("tab", { name: /main\.cpp \(a1\)/ }),
  ).toBeVisible();
  await expect(page.locator(".diff .code-status")).toHaveText("r1 ↔ a1");
  await expect(page.getByLabel("Commit version")).toContainText("return 0");
  await expect(page.getByLabel("Parent version")).toContainText(
    "int main() {}",
  );
  await page.screenshot({ path: "test-results/ide-source-control.png" });
});

test("the gutter and the minimap show changed lines, and the minimap has a setting", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    const text = fake.disk.get("/proj/src/main.cpp").text;
    // Git's staged text lacks the file's first line and has one more at its end.
    fake.head.set(
      "/proj/src/main.cpp",
      `${text.split("\n").slice(1).join("\n")}// only in Git\n`,
    );
  });
  await tree(page).getByRole("treeitem", { name: /^src/ }).click();
  await tree(page)
    .getByRole("treeitem", { name: /^main.cpp/ })
    .dblclick();
  const view = code(page, "main.cpp");
  await expect(view).toBeFocused();
  const editor = page.locator(".code-editor .cm-editor");
  await expect(editor.locator(".cm-git-gutter .cm-git-added")).toHaveCount(1);
  // Typing is followed; Git's text itself does not change.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("// new line");
  await expect
    .poll(() => editor.locator(".cm-git-gutter .cm-git-added").count())
    .toBeGreaterThan(1);
  // The gutter lies between the line numbers and the fold chevrons.
  const order = await page.evaluate(() =>
    [...document.querySelectorAll(".code-editor .cm-gutter")].map(
      (g) => g.className,
    ),
  );
  const numbers = order.findIndex((c) => c.includes("cm-lineNumbers"));
  expect(order[numbers + 1]).toContain("cm-git-gutter");

  // The minimap draws the code at the right, leaving the scroller room.
  const minimap = editor.locator(".cm-minimap");
  await expect(minimap.locator("canvas")).toBeVisible();
  const drawn = await minimap.locator("canvas").evaluate((c) => {
    const canvas = c as HTMLCanvasElement;
    const data = canvas
      .getContext("2d")!
      .getImageData(0, 0, canvas.width, Math.min(canvas.height, 90)).data;
    return data.some((v) => v !== 0);
  });
  expect(drawn).toBe(true);
  const mapBox = (await minimap.boundingBox())!;
  const scroller = (await editor.locator(".cm-scroller").boundingBox())!;
  expect(scroller.x + scroller.width).toBeLessThanOrEqual(mapBox.x + 1);
  // The scrollbar lies right of the minimap, at the editor's edge.
  const barBox = (await editor.locator(".cm-code-scrollbar").boundingBox())!;
  const editorBox = (await editor.boundingBox())!;
  expect(barBox.x).toBeGreaterThanOrEqual(mapBox.x + mapBox.width - 1);
  expect(barBox.x + barBox.width).toBeCloseTo(editorBox.x + editorBox.width, 0);
  await page.screenshot({ path: "test-results/ide-minimap.png" });

  // Off in Settings, it leaves.
  await page.keyboard.press("Control+Shift+Comma");
  await page.getByRole("tab", { name: "IDE" }).click();
  await page.getByRole("checkbox", { name: "Minimap" }).uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(editor.locator(".cm-minimap")).toHaveCount(0);
});
