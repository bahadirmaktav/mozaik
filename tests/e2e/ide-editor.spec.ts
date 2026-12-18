import { test, expect } from "@playwright/test";
import { closeSettings } from "./settings";
import {
  start,
  fake,
  diskText,
  openProject,
  tree,
  code,
  openFile,
  codeMenu,
} from "./ide-support";

test("a project opens beside its code editor with the editing basics", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await start(page);
  await openProject(page);
  await expect(
    page.getByRole("button", { name: "Open command palette" }),
  ).toHaveText("proj");
  await expect(page).toHaveTitle("proj — Mozaik");
  // The branch is in the status bar only.
  await expect(page.locator(".project")).not.toContainText("main");
  // Git states: a modified file inside src, and an untracked file.
  await expect(
    tree(page).getByRole("treeitem", { name: /^src/ }),
  ).toContainText("•");
  await expect(
    tree(page).getByRole("treeitem", { name: /README/ }),
  ).toHaveClass(/git-U/);
  await openFile(page, "src", "main.cpp");
  await expect(
    tree(page).getByRole("treeitem", { name: /main.cpp/ }),
  ).toHaveClass(/git-M/);
  const sidebar = await page.locator(".project").boundingBox();
  const editor = await page.locator(".code-editor").boundingBox();
  expect(sidebar!.x).toBeLessThan(editor!.x);
  expect(sidebar!.width).toBeLessThan(editor!.width / 2);
  // The bottom panel sits under the code, not under the sidebar; the status bar under all.
  const panel = (await page.locator(".ide-panel").boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(sidebar!.x + sidebar!.width);
  expect(panel.y).toBeGreaterThan(editor!.y + editor!.height - 1);
  const status = (await page.locator(".ide-status").boundingBox())!;
  expect(status.y).toBeGreaterThan(panel.y + panel.height - 1);
  expect(status.x).toBeLessThanOrEqual(sidebar!.x);
  await expect(page.locator(".ide-status-branch")).toHaveText("main");
  // The file took the place of the empty editor the IDE opened with.
  await expect(page.getByRole("tab", { name: /Untitled/ })).toHaveCount(0);
  await expect(page.locator(".code-editor .cm-foldGutter")).toBeVisible();
  await expect(
    page
      .locator(
        ".code-editor .cm-content .ͼ1, .code-editor .cm-content span[class^='ͼ']",
      )
      .first(),
  ).toBeVisible();

  // Multiple cursors: select the word, add its next occurrence, type over both.
  const view = code(page, "main.cpp");
  await view.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Control+d");
  await page.keyboard.press("Control+d");
  await page.keyboard.type("sum");
  // The word at the cursor and its next occurrence (in the include) changed together.
  await expect(view).toContainText("int total = sum(1);");
  await expect(view).toContainText('#include "sum.h"');
  // Unsaved changes show on the tab and in the explorer.
  await expect(page.getByRole("tab", { name: "main.cpp •" })).toBeVisible();
  await expect(tree(page).getByLabel("Unsaved changes")).toBeVisible();
  // Bracket matching and folding.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await expect(page.locator(".code-editor .cm-matchingBracket")).toHaveCount(2);
  await page
    .locator(".code-editor .cm-foldGutter [title='Fold line']")
    .nth(0)
    .click();
  await expect(view).not.toContainText("return total;");
  await page.locator(".code-editor .cm-foldPlaceholder").click();
  await expect(view).toContainText("return total;");
  // Closing asks before discarding.
  await page.keyboard.press("Control+w");
  await expect(
    page.getByRole("dialog", { name: "Unsaved changes" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(view).toBeVisible();
  expect(errors).toEqual([]);
});

test("a file shows where it was left: tabs, explorer, closing and an explicit jump", async ({
  page,
}) => {
  await start(page);
  const long = Array.from({ length: 400 }, (_, i) => `// line ${i + 1}`).join(
    "\n",
  );
  await page.evaluate((text) => {
    const disk = (window as any).__ide.disk;
    for (const path of ["/proj/src/main.cpp", "/proj/src/util.cpp"])
      disk.set(path, { text, revision: "long" });
  }, long);
  await openProject(page);
  await openFile(page, "src", "main.cpp");

  const scroller = page.locator(".cm-scroller");
  const scrollTop = () => scroller.evaluate((e) => Math.round(e.scrollTop));
  await scroller.evaluate((e) => (e.scrollTop = 4000));
  await page.locator(".cm-line", { hasText: /^\/\/ line 200$/ }).click();
  const left = await scrollTop();
  expect(left).toBeGreaterThan(2000);
  const shown = () => page.locator(".cm-content .cm-activeLine").textContent();
  await expect.poll(shown).toBe("// line 200");

  // Tabs: the other file starts at its top, and the first comes back where it was.
  await tree(page)
    .getByRole("treeitem", { name: /^util.cpp/ })
    .click();
  await expect(code(page, "util.cpp")).toBeVisible();
  await expect.poll(scrollTop).toBe(0);
  await page.getByRole("tab", { name: "main.cpp" }).click();
  await expect(code(page, "main.cpp")).toBeVisible();
  await expect.poll(scrollTop).toBe(left);
  await expect.poll(shown).toBe("// line 200");

  // The explorer, on a file already open: neither the cursor nor the scroll move.
  await page.getByRole("tab", { name: "util.cpp" }).click();
  await expect(code(page, "util.cpp")).toBeVisible();
  await tree(page)
    .getByRole("treeitem", { name: /^main.cpp/ })
    .click();
  await expect(code(page, "main.cpp")).toBeVisible();
  await expect.poll(scrollTop).toBe(left);
  await expect.poll(shown).toBe("// line 200");

  // Closed and opened again in this window.
  await page.getByRole("tab", { name: "main.cpp" }).click({ button: "middle" });
  await expect(page.getByRole("tab", { name: "main.cpp" })).toHaveCount(0);
  await tree(page)
    .getByRole("treeitem", { name: /^main.cpp/ })
    .click();
  await expect(code(page, "main.cpp")).toBeVisible();
  await expect.poll(scrollTop).toBe(left);
  await expect.poll(shown).toBe("// line 200");

  // A jump to a location still wins over the remembered place.
  await page.getByRole("tab", { name: "util.cpp" }).click();
  await expect(code(page, "util.cpp")).toBeVisible();
  await page.evaluate(async () => {
    const editors = performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .find(
        (url) => new URL(url).pathname === "/src/plugins/ide/editor/editors.ts",
      );
    await (
      await import(editors!)
    ).reveal("/proj/src/main.cpp", { line: 5, column: 0 });
  });
  await expect(code(page, "main.cpp")).toBeVisible();
  await expect.poll(shown).toBe("// line 5");
  await expect.poll(scrollTop).toBeLessThan(left);
});

test("C++ code an #ifdef leaves out shows faintly, the directives as usual", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  await code(page, "main.cpp").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(
    "\n#ifdef NOPE\nint hidden = 1;\nint more = 2;\n#endif\nint shown = 3;",
  );
  const faint = page.locator(".code-editor .cm-line.cm-inactive-code");
  await expect(faint).toHaveCount(2);
  await expect(faint.nth(0)).toHaveText("int hidden = 1;");
  await expect(faint.nth(1)).toHaveText("int more = 2;");
  expect(
    await faint.first().evaluate((e) => Number(getComputedStyle(e).opacity)),
  ).toBeLessThan(0.7);
  const line = (text: string) =>
    page.locator(".code-editor .cm-line", { hasText: text });
  await expect(line("#ifdef NOPE")).not.toHaveClass(/cm-inactive-code/);
  await expect(line("int shown")).not.toHaveClass(/cm-inactive-code/);
  // The define gone, nothing is dimmed any more.
  await page.keyboard.press("Control+a");
  await page.keyboard.type("int main() {}\n");
  await expect(faint).toHaveCount(0);
});

test("an #include completes folders, then the headers in the chosen folder", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  const view = code(page, "main.cpp");
  const list = page.locator(".cm-tooltip-autocomplete");
  await view.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  // clangd offers the folders beside the headers (its labels start with a space).
  await page.keyboard.type("#include <bo");
  await expect(list.getByRole("option")).toHaveText([/bool\.h>/, /boost\//]);
  await page.keyboard.type("os");
  await expect(list.getByRole("option")).toHaveText([/boost\//]);
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  // As in VS Code, a chosen folder lists what is in it.
  await expect(view.locator(".cm-line").first()).toHaveText("#include <boost/");
  await expect(list.getByRole("option")).toHaveText([
    /asio\.hpp>/,
    /asio\//,
    /optional\.hpp>/,
  ]);
  await page.keyboard.type("op");
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await expect(view.locator(".cm-line").first()).toHaveText(
    "#include <boost/optional.hpp>",
  );
});

test("language features: completion, diagnostics, outline, navigation and back", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  const view = code(page, "main.cpp");

  // Outline from document symbols; clicking jumps.
  await expect(
    page.locator(".outline-symbol", { hasText: "Widget" }),
  ).toBeVisible();
  await page.locator(".outline-symbol", { hasText: "main" }).click();
  await expect(view).toBeFocused();

  // Completion from the server.
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nfooB");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText(
    "fooBarBaz",
  );
  // CodeMirror ignores Enter in the first 75 ms after the list opens (accidental accepts).
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await expect(view).toContainText("fooBarBaz");

  // A diagnostic is marked in the editor and listed in Problems; a quick fix repairs it.
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nint x = bogus;");
  await expect(page.locator(".code-editor .cm-lintRange-error")).toBeVisible();
  await expect(page.locator(".ide-status-problems")).toContainText("⊗ 1");
  await page.locator(".ide-status-problems").click();
  const problem = page.locator(".problem", {
    hasText: "undeclared identifier",
  });
  await expect(problem).toBeVisible();
  // The bottom panel sits under the code editor, never under the project sidebar.
  const problems = (await page.locator(".problems").boundingBox())!,
    sidebar = (await page.locator(".project").boundingBox())!,
    editor = (await page.locator(".code-editor").boundingBox())!;
  expect(problems.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
  expect(problems.y).toBeGreaterThan(editor.y + editor.height - 1);
  await problem.click();
  await expect(view).toBeFocused();
  await codeMenu(page, "Quick Fix…");
  await page
    .getByRole("menuitem", { name: "Replace 'bogus' with 'total'" })
    .click();
  await expect(view).toContainText("int x = total;");
  await expect(page.locator(".problem")).toHaveCount(0);

  // Go to definition opens the header and highlights the target; Alt+Left returns to the
  // call and Alt+Right goes forward again.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("F12");
  await expect(code(page, "foo.h")).toBeFocused();
  await expect(page.locator(".code-editor .cm-jump-flash")).toBeVisible();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(view).toBeFocused();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(code(page, "foo.h")).toBeFocused();

  // References are listed in the sidebar, including files that are not open.
  await page.getByRole("tab", { name: /main.cpp/ }).click();
  await view.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Shift+F12");
  await expect(page.locator(".results-title")).toContainText("References to");
  await expect(page.locator(".results-file")).toHaveCount(3);
  await page.locator(".results-match", { hasText: "twice" }).click();
  await expect(code(page, "util.cpp")).toBeFocused();
});

test("rename asks before changing closed files and format applies server edits", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  const view = code(page, "main.cpp");
  await view.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("F2");
  const name = page.getByRole("textbox", { name: "New name" });
  await expect(name).toHaveValue("foo");
  await name.fill("compute");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Rename to compute" });
  await expect(dialog).toContainText(
    "2 files that are not open (util.cpp, foo.h)",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(view).toContainText("foo(1)");
  expect((await fake(page)).saves).toEqual([]);

  await page.keyboard.press("F2");
  await name.fill("compute");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(view).toContainText("compute(1)");
  await expect(page.getByRole("tab", { name: "main.cpp •" })).toBeVisible();
  expect((await fake(page)).saves.sort()).toEqual([
    "/proj/inc/foo.h",
    "/proj/src/util.cpp",
  ]);
  expect(await diskText(page, "/proj/src/util.cpp")).toContain("compute(2)");

  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nint  spaced = 1;");
  await codeMenu(page, "Format Document");
  await expect(view).toContainText("int spaced = 1;");

  // Format on save is a project setting; it formats before the (here unavailable) write.
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Project Settings…" }).click();
  await page.getByRole("checkbox", { name: /Format on save/ }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await view.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nint  again = 2;");
  await page.keyboard.press("Control+s");
  await expect(view).toContainText("int again = 2;");
});

test("code shortcuts: line selection, cursors above and below, Ctrl+click and header/source", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  const view = code(page, "main.cpp");
  await view.click();
  // Ctrl+L selects the line, then grows by one line each time.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+l");
  await page.keyboard.press("Control+l");
  await page.keyboard.type("// ");
  await expect(view).toContainText("// int main() {");
  await expect(view).not.toContainText("#include");
  await page.keyboard.press("Control+z");
  // Ctrl+K Ctrl+C comments the selected lines, Ctrl+K Ctrl+U uncomments them.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+l");
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+c");
  await expect(view).toContainText('// #include "foo.h"');
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+u");
  await expect(view).not.toContainText("// #include");
  // Another key after Ctrl+K ends the chord without typing.
  await page.keyboard.press("Control+k");
  await page.keyboard.press("x");
  await expect(view).not.toContainText("x#include");
  await expect(view).toContainText('#include "foo.h"');
  // Ctrl+Alt+Down adds a cursor on the next line: typing writes on both.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+Alt+ArrowDown");
  await page.keyboard.press("Control+Alt+ArrowDown");
  await page.keyboard.type("@");
  await expect(view).toContainText('@#include "foo.h"');
  await expect(view).toContainText("@int main() {");
  await expect(page.locator(".code-editor .cm-cursor")).toHaveCount(3);
  await page.keyboard.press("Control+z");
  // Alt+click adds a cursor; Ctrl+click goes to the definition.
  await page.keyboard.press("Escape");
  const call = page.locator(".code-editor .cm-line", { hasText: "foo(1)" });
  await call
    .getByText("total")
    .first()
    .click({ modifiers: ["Alt"] });
  await expect(page.locator(".code-editor .cm-cursor")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await call.getByText("foo(1)").click({ modifiers: ["Control"] });
  await expect(code(page, "foo.h")).toBeFocused();
  // Alt+O switches between a source file and its header.
  await page.getByRole("tab", { name: "main.cpp" }).click();
  await code(page, "main.cpp").click();
  await page.keyboard.press("Alt+o");
  await expect(code(page, "foo.h")).toBeFocused();
});

test("find sits left of the minimap, an IDE terminal has its own Find and no key opens the WebView's", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await code(page, "main.cpp").click();
  await page.keyboard.press("Control+f");
  const widget = page.locator(".code-editor .cm-find");
  await expect(widget).toBeVisible();
  const minimap = page.locator(".code-editor .cm-minimap");
  await expect(minimap).toBeVisible();
  const box = (await widget.boundingBox())!;
  const map = (await minimap.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(map.x);
  await page.keyboard.press("Escape");

  // Outside the editors Ctrl+F, F3 and Ctrl+G reach no find bar of the WebView.
  const stopped = () =>
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const key = (e: KeyboardEvent) => {
            if (e.key === "Control") return;
            window.removeEventListener("keydown", key);
            setTimeout(() => resolve(e.defaultPrevented));
          };
          window.addEventListener("keydown", key);
        }),
    );
  await tree(page)
    .getByRole("treeitem", { name: /^main.cpp/ })
    .click();
  for (const key of ["Control+f", "F3", "Control+g"]) {
    const prevented = stopped();
    await page.keyboard.press(key);
    expect(await prevented).toBe(true);
  }

  // Ctrl+F in the IDE terminal shows its Find, without Replace; Escape closes it.
  await page.keyboard.press("Control+Backquote");
  const terminal = page.locator(".ide-panel .terminal-wrapper");
  await expect(terminal).toBeVisible();
  await page.keyboard.press("Control+f");
  const find = terminal.locator(".terminal-find");
  await expect(find).toBeVisible();
  const field = find.getByRole("textbox", { name: "Find" });
  await expect(field).toBeFocused();
  await expect(find.getByRole("textbox", { name: "Replace" })).toHaveCount(0);
  await field.fill("nothing here");
  await expect(find.locator(".cm-find-count")).toHaveText("No results");
  await field.press("Alt+r");
  await expect(
    find.getByRole("button", { name: "Use Regular Expression" }),
  ).toHaveAttribute("aria-pressed", "true");
  await field.fill("(");
  await expect(find.locator(".cm-find-input")).toHaveClass(/invalid/);
  await field.press("Escape");
  await expect(find).toHaveCount(0);
});

test("Alt+Left and Alt+Right go through the places the cursor was at, as in VS Code", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    const text =
      Array.from({ length: 80 }, (_, i) => `int v${i + 1};`).join("\n") + "\n";
    fake.head.set("/proj/src/main.cpp", text);
    fake.disk.set("/proj/src/main.cpp", { text: text + "//\n", revision: "n" });
  });
  await page.getByRole("treeitem", { name: /^src/ }).click();
  await page.getByRole("treeitem", { name: /main\.cpp/ }).dblclick();
  const view = code(page, "main.cpp");
  await expect(view).toBeVisible();
  const at = (line: number) =>
    expect(page.locator(".ide-status")).toContainText(`Ln ${line},`);
  const down = async (lines: number) => {
    for (let i = 0; i < lines; i++) await page.keyboard.press("ArrowDown");
  };
  await view.click();
  await page.keyboard.press("Control+Home");
  await at(1);
  // No jump is needed: a move far enough is a place, a near one is not.
  await page.keyboard.press("Control+End");
  await at(82);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await at(80);
  await page.keyboard.press("Alt+ArrowLeft");
  await at(1);
  await down(3);
  await page.keyboard.press("Alt+ArrowRight");
  await at(80);
  await page.keyboard.press("Alt+ArrowLeft");
  await at(4);
  // A comparison is a place too.
  await page.getByRole("tab", { name: "Source Control" }).click();
  await page
    .getByRole("list", { name: "Changes", exact: true })
    .getByRole("button", { name: /^main\.cpp/ })
    .click();
  const diff = page.locator(".diff-compare");
  await diff.locator(".cm-merge-b .cm-content").click();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(view).toBeFocused();
  await at(4);
  await page.keyboard.press("Alt+ArrowRight");
  await expect(diff).toBeVisible();
});

test("the code menu cuts, copies and pastes; a jump lands in the middle of the view; F5 does not reload", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page);
  await page.evaluate(() =>
    (window as any).__ide.disk.set("/proj/long.cpp", {
      text: Array.from({ length: 400 }, (_, i) => `// line ${i + 1}`).join(
        "\n",
      ),
      revision: "l1",
    }),
  );
  await openProject(page);
  await tree(page)
    .getByRole("treeitem", { name: /^long.cpp/ })
    .dblclick();
  const view = code(page, "long.cpp");
  await expect(view).toBeFocused();
  await page.evaluate(() => ((window as any).__alive = true));
  await page.keyboard.press("F5");
  await page.keyboard.press("Control+r");
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as any).__alive)).toBe(true);

  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  const menu = async (item: string) => {
    await view
      .locator(".cm-line")
      .first()
      .click({ button: "right", position: { x: 8, y: 4 } });
    await page.getByRole("menuitem", { name: new RegExp(`^${item}`) }).click();
  };
  await menu("Copy");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "// line 1",
  );
  await menu("Cut");
  await expect(view.locator(".cm-line").first()).toHaveText("");
  await menu("Paste");
  await expect(view.locator(".cm-line").first()).toHaveText("// line 1");

  // A search result far below lands near the middle, not at the edge.
  await page.getByRole("tab", { name: "Search" }).click();
  await page
    .getByRole("textbox", { name: "Search in project" })
    .fill("line 300");
  await page.keyboard.press("Enter");
  await page.locator(".results-match").first().click();
  const line = page.locator(".cm-line", { hasText: "// line 300" });
  await expect(line).toBeVisible();
  const box = (await line.boundingBox())!;
  const shown = (await page
    .locator(".code-editor .cm-scroller")
    .boundingBox())!;
  const middle = shown.y + shown.height / 2;
  expect(Math.abs(box.y - middle)).toBeLessThan(shown.height / 4);

  // As in VS Code, Undo and Redo bring a change off screen to the middle of the view…
  const centered = async (text: string) => {
    const at = page.locator(".cm-line", { hasText: text });
    await expect(at).toBeVisible();
    await expect
      .poll(async () => {
        const b = (await at.boundingBox())!;
        return Math.abs(b.y + b.height / 2 - middle) < shown.height / 6;
      })
      .toBe(true);
  };
  await page.keyboard.press("End");
  await page.keyboard.type(" edited");
  await page.keyboard.press("Control+Home");
  await expect(
    page.locator(".cm-line", { hasText: "// line 1" }).first(),
  ).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(view).not.toContainText("edited");
  await centered("// line 300");
  // …and leave one already on screen where it is.
  const still = (await line.boundingBox())!.y;
  await page.keyboard.press("Control+y");
  await expect(view).toContainText("// line 300 edited");
  await page.waitForTimeout(100);
  expect(Math.round((await line.boundingBox())!.y)).toBe(Math.round(still));
  // Back and Forward (Alt+Left/Right) do the same with the places jumped from and to.
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(
    page.locator(".cm-line", { hasText: "// line 1" }).first(),
  ).toBeVisible();
  await page.keyboard.press("Alt+ArrowRight");
  await centered("// line 300");
});

test("a click on the minimap scrolls the code", async ({ page }) => {
  await start(page);
  await page.evaluate(() =>
    (window as any).__ide.disk.set("/proj/long.cpp", {
      text: Array.from({ length: 2000 }, (_, i) => `// line ${i + 1}`).join(
        "\n",
      ),
      revision: "l1",
    }),
  );
  await openProject(page);
  await tree(page)
    .getByRole("treeitem", { name: /^long.cpp/ })
    .dblclick();
  const editor = page.locator(".code-editor .cm-editor");
  const minimap = editor.locator(".cm-minimap");
  await expect(minimap.locator("canvas")).toBeVisible();
  const before = await editor
    .locator(".cm-scroller")
    .evaluate((s) => s.scrollTop);
  const box = (await minimap.boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height - 20);
  await expect
    .poll(() => editor.locator(".cm-scroller").evaluate((s) => s.scrollTop))
    .toBeGreaterThan(before + 200);
});

test("the code's scrollbar lies right of the minimap and scrolls by drag, track and wheel", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    const lines = Array.from({ length: 2000 }, (_, i) =>
      i % 7 === 0
        ? `int value_${i} = compute(${i}); // ${"a long comment ".repeat(20)}`
        : `    // line ${i + 1}`,
    );
    fake.disk.set("/proj/long.cpp", {
      text: lines.join("\n"),
      revision: "l1",
    });
    // Git's staged text lacks twenty lines and differs in ten more.
    fake.head.set(
      "/proj/long.cpp",
      [
        ...lines.slice(0, 20),
        ...lines.slice(40, 60),
        ...lines.slice(60, 70).map((line) => `${line} old`),
        ...lines.slice(70),
      ].join("\n"),
    );
  });
  await openProject(page);
  await tree(page)
    .getByRole("treeitem", { name: /^long.cpp/ })
    .dblclick();
  const editor = page.locator(".code-editor .cm-editor");
  await expect(editor.locator(".cm-git-gutter .cm-git-added")).not.toHaveCount(
    0,
  );
  const scroller = editor.locator(".cm-scroller");
  const top = () => scroller.evaluate((s) => s.scrollTop);
  const thumb = editor.locator(".cm-code-scrollbar-thumb");
  await expect(thumb).toBeVisible();
  // The native vertical scrollbar takes no room beside the code; the horizontal one stays.
  const room = await scroller.evaluate((s) => {
    const element = s as HTMLElement;
    return {
      beside: element.offsetWidth - element.clientWidth,
      under: element.offsetHeight - element.clientHeight,
      wide: element.scrollWidth - element.clientWidth,
    };
  });
  expect(room.beside).toBe(0);
  expect(room.wide).toBeGreaterThan(0);
  expect(room.under).toBe(10);
  await page.screenshot({ path: "test-results/ide-scrollbar.png" });

  // A drag of the thumb scrolls, and the thumb follows the code.
  const box = (await thumb.boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height / 2 + 100, { steps: 4 });
  await page.mouse.up();
  await expect.poll(top).toBeGreaterThan(500);
  await expect
    .poll(async () => Math.round((await thumb.boundingBox())!.y))
    .toBe(Math.round(box.y + 100));

  // A press on the track brings the thumb there.
  const bar = (await editor.locator(".cm-code-scrollbar").boundingBox())!;
  const dragged = await top();
  await page.mouse.click(x, bar.y + bar.height - 5);
  await expect.poll(top).toBeGreaterThan(dragged + 500);

  // The wheel over the scrollbar scrolls too.
  const pressed = await top();
  await page.mouse.move(x, bar.y + 40);
  await page.mouse.wheel(0, -300);
  await expect.poll(top).toBeLessThan(pressed);
});

test("the C++ highlight theme colors C++ apart from the color theme and follows its lightness", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  const variable = () =>
    page.evaluate(() =>
      document.documentElement.style.getPropertyValue("--cpp-function"),
    );
  expect(await variable()).toBe("");
  await page.keyboard.press("Control+Shift+Comma");
  await page.getByRole("tab", { name: "IDE" }).click();
  await page
    .getByRole("combobox", { name: "C++ highlight theme" })
    .selectOption("vscode");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  expect(await variable()).toBe("#dcdcaa");
  // A light color theme takes the same theme's light colors.
  await page.keyboard.press("Control+Shift+Comma");
  await page.getByRole("tab", { name: "General" }).click();
  await page.getByRole("radio", { name: /^Mozaik Light/ }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  expect(await variable()).toBe("#795e26");
  await tree(page).getByRole("treeitem", { name: /^src/ }).click();
  await tree(page)
    .getByRole("treeitem", { name: /^main.cpp/ })
    .dblclick();
  const keyword = code(page, "main.cpp").locator("span", {
    hasText: /^int$/,
  });
  await expect(keyword.first()).toHaveCSS("color", "rgb(0, 0, 255)");
});
