import { test, expect } from "@playwright/test";
import {
  start,
  fake,
  onDisk,
  diskText,
  openProject,
  tree,
  code,
  openFile,
} from "./ide-support";

test("files open to the side, and quick open finds files", async ({ page }) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await tree(page)
    .getByRole("treeitem", { name: /^util.cpp/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open to the Side" }).click();
  await expect(code(page, "util.cpp")).toBeVisible();
  await expect(code(page, "main.cpp")).toBeVisible();
  const left = await code(page, "main.cpp").boundingBox(),
    right = await code(page, "util.cpp").boundingBox();
  expect(left!.x).toBeLessThan(right!.x);

  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Go to File…" }).click();
  await page
    .getByRole("combobox", { name: /^Search files by name/ })
    .fill("fooh");
  await expect(
    page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("option")
      .first(),
  ).toContainText("inc/foo.h");
  await page.keyboard.press("Enter");
  await expect(code(page, "foo.h")).toBeVisible();
  await expect(
    tree(page).getByRole("treeitem", { name: /^foo.h/ }),
  ).toHaveAttribute("aria-selected", "true");
});

test("project search finds matches and replace keeps open files unsaved", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await page.getByRole("tab", { name: "Search" }).click();
  await page.getByRole("textbox", { name: "Search in project" }).fill("foo(");
  await page.keyboard.press("Enter");
  await expect(page.locator(".results-title").first()).toContainText(
    "3 results in 3 files",
  );
  await page.locator(".results-match", { hasText: "twice" }).click();
  await expect(code(page, "util.cpp")).toBeFocused();

  await page.getByRole("button", { name: "Toggle Replace" }).click();
  await page.getByRole("textbox", { name: "Replace with" }).fill("bar(");
  await page.getByRole("button", { name: "Replace All" }).click();
  await expect(
    page.getByRole("dialog", { name: "Replace in project" }),
  ).toContainText("1 closed file is saved directly; 2 open files");
  await page.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(code(page, "util.cpp")).toContainText("return bar(2)");
  // Only the closed header was written; open files wait for an explicit save.
  expect((await fake(page)).saves).toEqual(["/proj/inc/foo.h"]);
  expect(await diskText(page, "/proj/inc/foo.h")).toContain(
    "int bar(int value);",
  );
  expect(await diskText(page, "/proj/src/util.cpp")).toContain("foo(2)");
  await expect(page.getByRole("tab", { name: "util.cpp •" })).toBeVisible();
});

test("sidebar sections fold and resize and keep that; TODOs, Ctrl+D and Ctrl+` work", async ({
  page,
}) => {
  await start(page, { server: false });
  await page.evaluate(() =>
    (window as any).__ide.disk.set("/proj/src/util.cpp", {
      text: '#include "foo.h"\n\n// TODO: cache it\nint twice() { return foo(2); } // FIXME overflow\n',
      revision: "todo",
    }),
  );
  await openProject(page);

  // A folded section stays folded after visiting another view.
  const outline = () => page.getByRole("button", { name: "Outline" });
  await outline().click();
  await expect(outline()).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("tab", { name: "Search" }).click();
  await page.getByRole("tab", { name: "Explorer" }).click();
  await expect(outline()).toHaveAttribute("aria-expanded", "false");
  // The edge between two open sections drags to resize them.
  await outline().click();
  const files = page.getByRole("region", { name: "proj" });
  const before = (await files.boundingBox())!.height;
  const edge = (await page
    .getByRole("region", { name: "Outline" })
    .getByRole("separator")
    .boundingBox())!;
  await page.mouse.move(edge.x + 40, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + 40, edge.y - 60, { steps: 4 });
  await page.mouse.up();
  const after = (await files.boundingBox())!.height;
  expect(after).toBeLessThan(before - 40);
  await page.getByRole("tab", { name: "Search" }).click();
  await page.getByRole("tab", { name: "Explorer" }).click();
  expect((await files.boundingBox())!.height).toBeCloseTo(after, 0);

  // TODOs lists tagged comments by file or by tag; a row opens its line.
  await page.getByRole("tab", { name: "TODOs" }).click();
  const todos = page.getByRole("list", { name: "TODOs" });
  await expect(todos.locator(".todo-item")).toHaveText([
    /^TODO\s*cache it\s*3$/,
    /^FIXME\s*overflow\s*4$/,
  ]);
  await todos.locator(".todo-item", { hasText: "cache it" }).click();
  await expect(code(page, "util.cpp")).toBeFocused();
  await expect(page.locator(".code-editor .cm-todo-tag")).toHaveText([
    "TODO",
    "FIXME",
  ]);
  await page.getByRole("button", { name: "Group by Tag" }).click();
  await expect(todos.locator(".todo-group-name")).toHaveText(["TODO", "FIXME"]);

  // Ctrl+D adds the next match of the word to the selection.
  await page.locator(".cm-line", { hasText: "twice" }).click();
  await page.keyboard.press("Home");
  for (let i = 0; i < 22; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+d");
  await page.keyboard.press("Control+d");
  await page.keyboard.type("bar");
  await expect(code(page, "util.cpp")).toContainText('#include "bar.h"');
  await expect(code(page, "util.cpp")).toContainText("return bar(2);");

  // Ctrl+` shows and focuses the IDE terminal; again, it hides it and returns to the code.
  await page.keyboard.press("Control+Backquote");
  await expect(
    page.getByRole("tab", { name: "Terminal", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".ide-panel .terminal-wrapper")).toBeVisible();
  await page.keyboard.press("Control+Backquote");
  await expect(page.locator(".ide-panel")).toHaveCSS("height", "30px");
  await expect(code(page, "util.cpp")).toBeFocused();

  // VS Code's view keys show a sidebar view and focus it; the shown one again minimizes.
  const viewTab = (name: string) =>
    page.getByRole("tab", { name, exact: true });
  for (const [keys, name] of [
    ["Control+Shift+KeyF", "Search"],
    ["Control+Shift+KeyG", "Source Control"],
    ["Control+Shift+KeyD", "Run and Debug"],
    ["Control+Shift+KeyE", "Explorer"],
  ]) {
    await page.keyboard.press(keys);
    await expect(viewTab(name)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".project-header")).toContainText(name);
  }
  await page.keyboard.press("Control+Shift+KeyE");
  await expect(page.locator(".project-main")).toHaveCount(0);
  await expect(code(page, "util.cpp")).toBeFocused();
  await page.keyboard.press("Control+Shift+KeyE");
  await expect(viewTab("Explorer")).toHaveAttribute("aria-selected", "true");
});

test("explorer creates, renames and trashes files after confirmation", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  // Creating a file in a folder goes through the folder's context menu.
  await tree(page)
    .getByRole("treeitem", { name: /^src/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "New File…" }).click();
  // The name is typed in a row of the tree, as in VS Code, not in the palette.
  const created = tree(page).getByRole("textbox", { name: "New file name" });
  await created.fill("extra.cpp");
  await created.press("Enter");
  await expect(code(page, "extra.cpp")).toBeVisible();
  expect(await onDisk(page, "/proj/src/extra.cpp")).toBe(true);

  await tree(page)
    .getByRole("treeitem", { name: /^extra.cpp/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  // The name is edited in its row, preselected without its extension.
  const name = tree(page).getByRole("textbox", { name: "Rename extra.cpp" });
  await expect(name).toHaveValue("extra.cpp");
  await page.keyboard.type("renamed");
  await expect(name).toHaveValue("renamed.cpp");
  await name.press("Enter");
  await expect(
    tree(page).getByRole("treeitem", { name: /^renamed.cpp/ }),
  ).toBeVisible();
  // The open tab follows the file.
  await expect(page.getByRole("tab", { name: /renamed.cpp/ })).toBeVisible();

  await tree(page)
    .getByRole("treeitem", { name: /^renamed.cpp/ })
    .click();
  await tree(page)
    .getByRole("treeitem", { name: /^renamed.cpp/ })
    .press("Delete");
  await expect(
    page.getByRole("dialog", { name: "Move to Trash" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(await onDisk(page, "/proj/src/renamed.cpp")).toBe(true);
  await tree(page)
    .getByRole("treeitem", { name: /^renamed.cpp/ })
    .press("Delete");
  await page.getByRole("button", { name: "Move to Trash" }).click();
  await expect(
    tree(page).getByRole("treeitem", { name: /^renamed.cpp/ }),
  ).toHaveCount(0);
  // Its tab, without unsaved changes, closes with it, as in VS Code.
  await expect(page.getByRole("tab", { name: /renamed.cpp/ })).toHaveCount(0);
  // Ctrl+Z restores it from the Trash, Ctrl+Y trashes it again.
  await tree(page).focus();
  await page.keyboard.press("Control+z");
  await expect(
    tree(page).getByRole("treeitem", { name: /^renamed.cpp/ }),
  ).toBeVisible();
  expect(await onDisk(page, "/proj/src/renamed.cpp")).toBe(true);
  await page.keyboard.press("Control+y");
  await expect(
    tree(page).getByRole("treeitem", { name: /^renamed.cpp/ }),
  ).toHaveCount(0);
  // A click on the empty space below the rows clears the selection.
  await tree(page).getByRole("treeitem", { name: /^inc/ }).click();
  await expect(
    tree(page).locator('[role=treeitem][aria-selected="true"]'),
  ).toHaveCount(1);
  const box = await tree(page).boundingBox();
  await page.mouse.click(box!.x + 40, box!.y + box!.height - 6);
  await expect(
    tree(page).locator('[role=treeitem][aria-selected="true"]'),
  ).toHaveCount(0);

  // Dragging a file onto a folder moves it; its open tab follows.
  await tree(page)
    .getByRole("treeitem", { name: /^util.cpp/ })
    .click();
  await expect(code(page, "util.cpp")).toBeVisible();
  await tree(page).getByRole("treeitem", { name: /^inc/ }).click();
  const source = await tree(page)
    .getByRole("treeitem", { name: /^util.cpp/ })
    .boundingBox();
  const target = await tree(page)
    .getByRole("treeitem", { name: /^inc/ })
    .boundingBox();
  await page.mouse.move(source!.x + 30, source!.y + 10);
  await page.mouse.down();
  await page.mouse.move(target!.x + 30, target!.y + 12, { steps: 6 });
  await expect(tree(page).getByRole("treeitem", { name: /^inc/ })).toHaveClass(
    /drop-target/,
  );
  // The dragged file follows the pointer.
  await expect(page.locator(".project-drag-name")).toHaveText("util.cpp");
  await page.mouse.up();
  await expect.poll(() => onDisk(page, "/proj/inc/util.cpp")).toBe(true);
  expect(await onDisk(page, "/proj/src/util.cpp")).toBe(false);
  await code(page, "util.cpp").click();
  expect(
    await page.evaluate(async () => {
      const loaded = (path: string) =>
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path;
      const docs = await import(loaded("/src/documents/documents.ts"));
      return docs.allDocuments().map((d: { path: string }) => d.path);
    }),
  ).toContain("/proj/inc/util.cpp");
});

test("explorer marks rows with Ctrl and Shift, copies and pastes, and has title buttons", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await tree(page).getByRole("treeitem", { name: /^src/ }).click();
  const main = tree(page).getByRole("treeitem", { name: /^main.cpp/ });
  const util = tree(page).getByRole("treeitem", { name: /^util.cpp/ });
  await main.click();
  // Ctrl+click marks a second file without opening it.
  await util.click({ modifiers: ["Control"] });
  await expect(main).toHaveAttribute("aria-selected", "true");
  await expect(util).toHaveAttribute("aria-selected", "true");
  await expect(code(page, "util.cpp")).toHaveCount(0);
  await page.keyboard.press("Control+c");
  await tree(page).getByRole("treeitem", { name: /^inc/ }).click();
  await page.keyboard.press("Control+v");
  await expect.poll(() => onDisk(page, "/proj/inc/main.cpp")).toBe(true);
  expect(await onDisk(page, "/proj/inc/util.cpp")).toBe(true);
  expect(await onDisk(page, "/proj/src/main.cpp")).toBe(true);
  // Shift+click marks the range between two rows.
  await tree(page)
    .getByRole("treeitem", { name: /^foo.h/ })
    .click();
  await tree(page)
    .getByRole("treeitem", { name: /^util.cpp/ })
    .first()
    .click({ modifiers: ["Shift"] });
  await expect(
    tree(page).locator('[role=treeitem][aria-selected="true"]'),
  ).toHaveCount(3);

  // The title's buttons show on hover: Collapse Folders folds every folder.
  const files = page.getByRole("region", { name: "proj" });
  await files.hover();
  await page.screenshot({ path: "test-results/ide-explorer.png" });
  await page
    .getByRole("button", { name: "Collapse Folders in Explorer" })
    .click();
  await expect(
    tree(page).getByRole("treeitem", { name: /^main.cpp/ }),
  ).toHaveCount(0);
  // The root stays loaded and watched: a file written meanwhile (by a coding agent in a
  // terminal) shows on Refresh, as on the watcher's report.
  await page.evaluate(() =>
    (window as any).__ide.write("/proj/agent.md", "# Notes\n"),
  );
  await page.getByRole("button", { name: "Refresh Explorer" }).click();
  await expect(
    tree(page).getByRole("treeitem", { name: /^agent.md/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "New Folder…" }).click();
  await expect(
    tree(page).getByRole("textbox", { name: "New folder name" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  // Ctrl+Z undoes the paste: the copies leave, the originals stay.
  await tree(page).focus();
  await page.keyboard.press("Control+z");
  await expect.poll(() => onDisk(page, "/proj/inc/main.cpp")).toBe(false);
  expect(await onDisk(page, "/proj/inc/util.cpp")).toBe(false);
  expect(await onDisk(page, "/proj/src/main.cpp")).toBe(true);
});

test("a click in the Explorer keeps the focus there: F2, Escape on a cut and the path items", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page);
  await openProject(page);
  await tree(page).getByRole("treeitem", { name: /^src/ }).click();
  const main = tree(page).getByRole("treeitem", { name: /^main.cpp/ });
  await main.click();
  await expect(code(page, "main.cpp")).toBeVisible();
  await expect(main).toBeFocused();
  // The clipboard keys act on the row; Escape calls off a cut.
  await page.keyboard.press("Control+x");
  await expect(main).toHaveClass(/cut/);
  await page.keyboard.press("Escape");
  await expect(main).not.toHaveClass(/cut/);
  // F2 renames the clicked file.
  await main.click();
  await page.keyboard.press("F2");
  await expect(
    tree(page).getByRole("textbox", { name: "Rename main.cpp" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  // The menu copies its full and its project-relative path.
  await main.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Path", exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "/proj/src/main.cpp",
  );
  await main.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Relative Path" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "src/main.cpp",
  );
  // A double click goes on to the editor.
  await main.dblclick();
  await expect(code(page, "main.cpp")).toBeFocused();
});

test("Search looks like VS Code: folding files, Replace behind a twisty, ignored files on request", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  const asked: unknown[] = [];
  await page.exposeFunction("__searchAsked", (q: unknown) => asked.push(q));
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { ideBackend } = await import(loaded("/src/services/ide.ts"));
    const real = ideBackend.search;
    ideBackend.search = (root: string, query: any) => {
      (window as any).__searchAsked(query);
      return real(root, query);
    };
  });
  await page.getByRole("tab", { name: "Search" }).click();
  await expect(page.getByRole("textbox", { name: "Replace with" })).toHaveCount(
    0,
  );
  const input = page.getByRole("textbox", { name: "Search in project" });
  await input.fill("int");
  await page
    .getByRole("button", { name: "Search Files Ignored by Git" })
    .click();
  await input.press("Enter");
  await expect.poll(() => (asked.at(-1) as any)?.ignored).toBe(true);
  const file = page.locator(".results-file").first();
  await expect(file.locator(".results-count")).not.toHaveText("");
  const matches = page.locator(".results-match");
  const count = await matches.count();
  expect(count).toBeGreaterThan(0);
  await file.click();
  await expect.poll(() => matches.count()).toBeLessThan(count);
  await page.screenshot({ path: "test-results/ide-search.png" });
  await page.getByRole("button", { name: "Clear results" }).click();
  await expect(page.locator(".results-file")).toHaveCount(0);
  await page.getByRole("button", { name: "Toggle Replace" }).click();
  await expect(
    page.getByRole("textbox", { name: "Replace with" }),
  ).toBeVisible();
});
