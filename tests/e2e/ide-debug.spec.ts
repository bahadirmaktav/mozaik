import { test, expect } from "@playwright/test";
import {
  start,
  fake,
  openProject,
  tree,
  code,
  openFile,
  gutterClick,
  configureWithGcc,
} from "./ide-support";

test("code gutter: problem markers, breakpoints, line numbers, then fold chevrons; Ctrl+hover marks a definition link", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  const gutters = page.locator(".code-editor .cm-gutter");
  expect(
    await gutters.evaluateAll((list) =>
      list.map((g) =>
        [
          "cm-breakpoint-gutter",
          "cm-gutter-lint",
          "cm-lineNumbers",
          "cm-git-gutter",
          "cm-foldGutter",
        ].find((c) => g.classList.contains(c)),
      ),
    ),
  ).toEqual([
    "cm-gutter-lint",
    "cm-breakpoint-gutter",
    "cm-lineNumbers",
    "cm-git-gutter",
    "cm-foldGutter",
    undefined,
  ]);
  // An open fold chevron shows only while the pointer is over the gutter.
  const marker = page.locator(".code-editor .cm-fold-marker.open").first();
  await expect(marker).toHaveCSS("opacity", "0");
  await page.locator(".code-editor .cm-lineNumbers").hover();
  await expect(marker).toHaveCSS("opacity", "1");
  await marker.click();
  // (The gutter's hidden spacer holds a folded marker too.)
  const folded = page.locator(
    ".code-editor .cm-fold-marker.folded >> visible=true",
  );
  await expect(folded).toHaveCount(1);
  await expect(page.locator(".code-editor .cm-foldPlaceholder")).toBeVisible();
  await folded.click();
  await expect(page.locator(".code-editor .cm-foldPlaceholder")).toHaveCount(0);
  // With Ctrl held, the word under the pointer looks like a link.
  const at = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".code-editor .cm-line")].find(
      (l) => l.textContent!.includes("foo(1)"),
    )!;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const index = node.data.indexOf("foo");
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index + 1);
      range.setEnd(node, index + 2);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    return null;
  });
  await page.mouse.move(at!.x, at!.y);
  await page.keyboard.down("Control");
  await expect(page.locator(".code-editor .cm-definition-link")).toHaveText(
    "foo",
  );
  await page.keyboard.up("Control");
  await expect(page.locator(".code-editor .cm-definition-link")).toHaveCount(0);
  // Without Ctrl the server's hover shows, its code highlighted as in the editor.
  const hover = page.locator(".cm-lsp-hover-tooltip");
  await expect(hover).toContainText("int foo(int value)");
  const colors = await hover
    .locator("span[class]")
    .evaluateAll((spans) => spans.map((s) => getComputedStyle(s).color));
  expect(new Set(colors).size).toBeGreaterThan(1);

  // The breakpoint gutter has an element on every line, not only the cursor's, so it keeps
  // its width when the cursor line scrolls out of view and the numbers never slide over it.
  const lines = await page
    .locator(".code-editor .cm-lineNumbers .cm-gutterElement >> visible=true")
    .count();
  await expect(
    page.locator(".code-editor .cm-breakpoint-gutter .cm-gutterElement"),
  ).toHaveCount(lines);
  const width = await page
    .locator(".code-editor .cm-breakpoint-gutter")
    .evaluate((g) => g.getBoundingClientRect().width);
  expect(width).toBe(14);
});

test("Run and Debug: build, pause at a breakpoint, inspect, step, set a value and end", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await configureWithGcc(page);
  await openFile(page, "src", "main.cpp");
  // A click left of the line numbers sets a breakpoint; a right-click edits one.
  await gutterClick(page, 4);
  await expect(page.locator(".code-editor .cm-breakpoint.line")).toHaveCount(1);
  await gutterClick(page, 5, "right");
  await page
    .getByRole("menuitem", { name: "Add Hit Count Breakpoint…" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: /Add breakpoint · main.cpp:5/,
  });
  await dialog.getByRole("textbox", { name: "Hit count" }).fill("x");
  await expect(dialog.getByRole("alert")).toContainText(
    "positive whole number",
  );
  await dialog.getByRole("textbox", { name: "Hit count" }).fill("2");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(
    page.locator(".code-editor .cm-breakpoint.hitCount"),
  ).toHaveCount(1);

  // Run and Debug lists them; watch expressions are kept with them.
  await page.getByRole("tab", { name: "Run and Debug" }).click();
  const view = page.locator(".debug-view");
  await expect(view.locator(".debug-breakpoint")).toHaveText([
    /main\.cpp\s*4/,
    /main\.cpp\s*5\s*from hit 2/,
  ]);
  await view.getByRole("button", { name: "Add Expression" }).click();
  await page
    .getByRole("textbox", { name: "Expression to watch" })
    .fill("total");
  await page.keyboard.press("Enter");
  await expect(view.locator(".debug-watch")).toContainText(
    "total: not available",
  );
  await expect
    .poll(async () => (await fake(page)).debug.saved?.watches)
    .toEqual(["total"]);
  expect((await fake(page)).debug.saved.breakpoints).toMatchObject([
    { path: "/proj/src/main.cpp", line: 4, enabled: true },
    { path: "/proj/src/main.cpp", line: 5, hitCondition: "2" },
  ]);

  // Debug builds the run target first (never configures), then pauses at the breakpoint.
  await view.getByRole("button", { name: "▶ Start Debugging" }).click();
  await page
    .getByRole("dialog", { name: "Select a run target" })
    .getByRole("option", { name: /app/ })
    .click();
  const toolbar = page.getByRole("toolbar", { name: "Debug" });
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Continue" })).toBeVisible();
  expect((await fake(page)).cmake.steps).toEqual([
    "configure:all",
    "build:app",
  ]);
  // GDB counts ignored hits: "from the 2nd hit" is sent as 1.
  const sent = (await fake(page)).debug.requests.find(
    (r: any) => r.command === "setBreakpoints",
  );
  expect(sent.arguments.breakpoints).toEqual([
    { line: 4 },
    { line: 5, hitCondition: "1" },
  ]);
  await expect(view.locator(".debug-frame")).toHaveText([
    /main\s*main\.cpp:4/,
    /__libc_start_main\s*no source/,
  ]);
  await expect(page.locator(".code-editor .cm-debug-paused")).toContainText(
    "int total = foo(1);",
  );
  await expect(page.locator(".code-editor .cm-debug-arrow")).toHaveCount(1);
  const variables = page.getByRole("tree", { name: "Variables" });
  // GDB refused the locals together: they are read one at a time, the unreadable one
  // shown with its reason instead of hiding the rest.
  await expect(variables.getByRole("treeitem")).toHaveText([
    "Locals",
    "total: 3",
    "values: std::vector of length 3",
    "#3: list index out of range",
  ]);
  // Debug Hover shows a value under the pointer while paused.
  const word = await page.evaluate(() => {
    const line = document.querySelector(".code-editor .cm-debug-paused")!;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const index = node.data.indexOf("total");
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index + 1);
      range.setEnd(node, index + 2);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    return null;
  });
  await page.mouse.move(word!.x, word!.y);
  await expect(page.locator(".debug-hover")).toContainText("total: 3");
  await page.mouse.move(5, 5);
  await variables.getByRole("treeitem", { name: /values/ }).click();
  await expect(variables.getByRole("treeitem")).toHaveCount(7);
  await expect(view.locator(".debug-watch")).toContainText("total: 3");
  // Set Value: double-click a value.
  await variables
    .locator(".debug-value", { hasText: /^3$/ })
    .first()
    .dblclick();
  await page.getByRole("textbox", { name: "New value of total" }).fill("5");
  await page.keyboard.press("Enter");
  await expect(variables.getByRole("treeitem", { name: /total/ })).toHaveText(
    "total: 5",
  );
  await expect(view.locator(".debug-watch")).toContainText("total: 5");
  // A value's menu copies it or its expression and adds it to Watch, as in VS Code.
  await page.evaluate(() => {
    const copied: string[] = ((window as any).__copied = []);
    navigator.clipboard.writeText = async (text: string) =>
      void copied.push(text);
  });
  await variables
    .getByRole("treeitem", { name: /total/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Value" }).click();
  const element = variables.getByRole("treeitem", { name: "[1]: 2" });
  await element.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy as Expression" }).click();
  expect(await page.evaluate(() => (window as any).__copied)).toEqual([
    "5",
    "values[1]",
  ]);
  await element.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to Watch" }).click();
  const watches = view.locator(".debug-watch");
  await expect(watches).toHaveCount(2);
  await expect(watches.nth(1)).toContainText("values[1]: No symbol");
  // The code's menu watches the expression at the cursor.
  const foo = await page.evaluate(() => {
    const line = document.querySelector(".code-editor .cm-debug-paused")!;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const index = node.data.indexOf("foo");
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index + 1);
      range.setEnd(node, index + 2);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    return null;
  });
  await page.mouse.click(foo!.x, foo!.y, { button: "right" });
  await page
    .getByRole("menu", { name: "Code actions" })
    .getByRole("menuitem", { name: "Add to Watch" })
    .click();
  await expect(watches).toHaveCount(3);
  await expect(watches.nth(2)).toContainText("foo: No symbol");
  await expect
    .poll(async () => (await fake(page)).debug.saved?.watches)
    .toEqual(["total", "values[1]", "foo"]);
  // A watch's menu removes it.
  await watches.nth(2).locator(".debug-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove Expression" }).click();
  await watches.nth(1).locator(".debug-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove Expression" }).click();
  await expect(watches).toHaveCount(1);
  // The Debug Console evaluates expressions, and shows the errors too.
  const panel = page.locator(".ide-panel");
  await expect(
    panel.getByRole("tab", { name: "Debug Console" }),
  ).toHaveAttribute("aria-selected", "true");
  const input = page.getByRole("textbox", { name: "Evaluate expression" });
  await input.fill("total");
  await page.keyboard.press("Enter");
  await input.fill("nothing");
  await page.keyboard.press("Enter");
  const log = page.getByRole("log", { name: "Debug Console" });
  await expect(log).toContainText("› total");
  await expect(log.locator(".debug-console-line.result")).toHaveText("5");
  await expect(log.locator(".debug-console-line.error")).toContainText(
    'No symbol "nothing"',
  );
  // The toolbar moves by its grip and goes back on a double-click; its buttons name
  // VS Code's keys.
  await expect(
    toolbar.getByRole("button", { name: "Step Over" }),
  ).toHaveAttribute("title", "Step Over (F10)");
  const before = (await toolbar.boundingBox())!;
  const grip = toolbar.getByRole("button", { name: "Move Debug Toolbar" });
  const at = (await grip.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x - 150, at.y + 120, { steps: 4 });
  await page.mouse.up();
  const moved = (await toolbar.boundingBox())!;
  expect(Math.round(moved.x - before.x)).toBe(-150 - Math.round(at.width / 2));
  expect(Math.round(moved.y - before.y)).toBe(120 - Math.round(at.height / 2));
  await grip.dblclick();
  await expect
    .poll(async () => (await toolbar.boundingBox())!.y)
    .toBe(before.y);
  // F10 steps over (the focus is in the Debug Console's input); F5 runs to the end.
  await page.keyboard.press("F10");
  await expect(page.locator(".code-editor .cm-debug-paused")).toContainText(
    "return total;",
  );
  await page.keyboard.press("F5");
  await expect(toolbar).toHaveCount(0);
  // The program's output is in the console, which keeps the session's history; there is
  // no separate output tab.
  await expect(log.locator(".debug-console-line.program")).toContainText([
    "total 5",
  ]);
  await expect(log).toContainText("The program exited with code 0.");
  await expect(panel.getByRole("tab", { name: /^Debug: / })).toHaveCount(0);
  // Afterwards: no paused line or runtime data; breakpoints and watches stay.
  await expect(page.locator(".code-editor .cm-debug-paused")).toHaveCount(0);
  await expect(
    view.getByText("Variables appear while the program is paused."),
  ).toBeVisible();
  await expect(view.locator(".debug-watch")).toContainText(
    "total: not available",
  );
  await expect(page.locator(".code-editor .cm-breakpoint")).toHaveCount(2);
  await expect(
    page.getByRole("tab", { name: "Run and Debug" }),
  ).toHaveAttribute("aria-selected", "true");
});

test("Debug explains a missing debugger before building; the configuration is saved per target", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await page.evaluate(() => {
    const debug = (window as any).__ide.debug;
    debug.debuggers = {
      ...debug.debuggers,
      selected: null,
      error:
        "Debugging programs built with MSVC is not supported. Build with a GCC or Clang (GNU) kit to debug; MSVC builds still work.",
    };
  });
  const status = await configureWithGcc(page);
  await page.getByRole("tab", { name: "Run and Debug" }).click();
  const view = page.locator(".debug-view");
  await expect(view.getByRole("alert")).toContainText("MSVC is not supported");
  await status.getByRole("button", { name: "[no target]" }).click();
  await page
    .getByRole("dialog", { name: "Select a run target" })
    .getByRole("option", { name: /app/ })
    .click();
  await view.getByRole("button", { name: "▶ Start Debugging" }).click();
  await expect(page.locator(".ide-status-message")).toContainText(
    "MSVC is not supported",
  );
  // Nothing was built and no session started.
  expect((await fake(page)).cmake.steps).toEqual(["configure:all"]);
  await expect(page.getByRole("toolbar", { name: "Debug" })).toHaveCount(0);
  // The visual configuration writes the target's entry of .mozaik/debug.json.
  await view.getByRole("button", { name: "Debug configuration" }).click();
  const dialog = page.getByRole("dialog", { name: "Debug configuration" });
  await expect(dialog.getByRole("combobox", { name: "Target" })).toHaveValue(
    "app",
  );
  await dialog
    .getByRole("textbox", { name: "Program arguments" })
    .fill("--config\nconfig.json");
  await dialog
    .getByRole("textbox", { name: "Working folder" })
    .fill("${workspaceFolder}");
  await dialog
    .getByRole("textbox", { name: "Environment variables" })
    .fill("APP_MODE=development");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await fake(page)).debug.config).toEqual({
    version: 1,
    targets: {
      app: {
        args: ["--config", "config.json"],
        cwd: "${workspaceFolder}",
        env: { APP_MODE: "development" },
      },
    },
  });
});
