import { test, expect } from "@playwright/test";
import { closeSettings } from "./settings";
import { add, newFile } from "./workspace-support";

test("Open File and Open Folder list what the Text Editor opened last, files and folders apart", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const files = (await import(loaded("/src/services/native.ts"))).fileBackend;
    const fs = (await import(loaded("/src/services/filesystem.ts"))).fileSystem;
    const ide = (await import(loaded("/src/services/ide.ts"))).ideBackend;
    const recents = (await import(loaded("/src/services/textRecents.ts")))
      .textRecentsBackend;
    const store: Record<string, string[]> = {
      files: ["/notes/a.txt", "/notes/b.txt"],
      folders: ["/notes", "/work"],
    };
    ide.recents = async () => ["/ide/project"];
    recents.list = async () => structuredClone(store);
    recents.add = async (kind: "file" | "folder", path: string) => {
      const list = `${kind}s`;
      store[list] = [path, ...store[list].filter((p) => p !== path)];
    };
    files.open = async (path: string) => ({
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      text: `text of ${path}`,
      revision: "1",
      bom: false,
      ending: "lf",
    });
    fs.watch = async () => {};
    fs.list = async (directory: string) => ({
      directory,
      parent: "/",
      crumbs: [],
      separator: "/",
      unreadable: 0,
      fallbackFrom: null,
      entries: [],
    });
  });
  const open = async (item: RegExp) => {
    await page.getByRole("button", { name: "New File or Open File" }).click();
    await page
      .getByRole("menu", { name: "New File or Open File" })
      .getByRole("menuitem", { name: item })
      .click();
  };
  const files = page.getByRole("dialog", { name: "Open File" });
  const folders = page.getByRole("dialog", { name: "Open Folder" });
  await open(/Open File…/);
  await expect(files.getByRole("option")).toHaveText([
    /Browse…/,
    /a\.txt/,
    /b\.txt/,
  ]);
  await files.getByRole("option", { name: /b\.txt/ }).click();
  await expect(page.locator(".cm-content")).toHaveText("text of /notes/b.txt");
  // The file opened last leads the list next time.
  await open(/Open File…/);
  await expect(files.getByRole("option")).toHaveText([
    /Browse…/,
    /b\.txt/,
    /a\.txt/,
  ]);
  await page.keyboard.press("Escape");
  await expect(files).toHaveCount(0);
  // The IDE's folders are not among them.
  await open(/Open Folder…/);
  await expect(folders.getByRole("option")).toHaveText([
    /Browse…/,
    /notes/,
    /work/,
  ]);
  await folders.getByRole("option", { name: /work/ }).click();
  await expect(
    page.getByRole("complementary", { name: "Folder work" }),
  ).toBeVisible();
  await open(/Open Folder…/);
  await expect(folders.getByRole("option").nth(1)).toHaveText(/work/);
  // Browse… still types a path.
  await folders.getByRole("option", { name: /Browse…/ }).click();
  await folders.getByRole("combobox").fill("/notes/");
  await expect(
    folders.getByRole("option", { name: /Open notes/ }),
  ).toBeVisible();
});

test("a Text Editor panel opens files and a folder from its + menu, as in Sublime Text", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const files = (await import(loaded("/src/services/native.ts"))).fileBackend;
    const fs = (await import(loaded("/src/services/filesystem.ts"))).fileSystem;
    const disk = new Map([
      ["/notes/todo.txt", "buy milk"],
      ["/notes/docs/readme.md", "# Read me"],
      ["/elsewhere/picked.txt", "picked"],
    ]);
    const dirs = new Set(["/notes", "/notes/docs"]);
    const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
    const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
    files.chooseFolder = async () => "/notes";
    files.open = async (path: string | null) => {
      const p = path ?? "/elsewhere/picked.txt";
      return {
        path: p,
        name: name(p),
        text: disk.get(p)!,
        revision: "1",
        bom: false,
        ending: "lf",
      };
    };
    fs.watch = async () => {};
    fs.list = async (directory: string) => ({
      directory,
      parent: parent(directory),
      crumbs: [],
      separator: "/",
      unreadable: 0,
      fallbackFrom: null,
      entries: [...dirs, ...disk.keys()]
        .filter((p) => p !== directory && parent(p) === directory)
        .map((p) => ({
          path: p,
          name: name(p),
          kind: dirs.has(p) ? "directory" : "file",
          targetKind: null,
          hidden: false,
          size: 1,
          modified: 1,
          broken: false,
          unsupported: false,
        })),
    });
  });
  const tabs = page.getByRole("tab");
  const plus = page.getByRole("button", { name: "New File or Open File" });
  const adds = page.getByRole("menu", { name: "New File or Open File" });
  await plus.click();
  await expect(adds.getByRole("menuitem")).toHaveText([
    /New File/,
    /Open File…/,
    /Open Folder…/,
  ]);
  // Open File adds the file typed or browsed to in the palette as a tab of this panel.
  await adds.getByRole("menuitem", { name: /Open File…/ }).click();
  const files = page.getByRole("dialog", { name: "Open File" });
  await files.getByRole("combobox").fill("/elsewhere/pi");
  await expect(files.getByRole("option")).toHaveText([/picked\.txt/]);
  await page.keyboard.press("Enter");
  // It takes the place of the empty page.
  await expect(tabs).toHaveText([/picked\.txt/]);
  await expect(page.locator(".cm-content")).toHaveText("picked");

  await plus.click();
  await adds.getByRole("menuitem", { name: /Open Folder…/ }).click();
  // The folder is typed in the palette (Tab completes), not chosen in a system dialog.
  const browser = page.getByRole("dialog", { name: "Open Folder" });
  await browser.getByRole("combobox").fill("/notes/");
  await expect(
    browser.getByRole("option", { name: /Open notes/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const folder = page.getByRole("complementary", { name: "Folder notes" });
  const tree = folder.getByRole("tree", { name: "Folder files" });
  // Folders first, then files, by name.
  await expect(tree.getByRole("treeitem")).toHaveText(["▸docs", "todo.txt"]);
  await tree.getByRole("treeitem", { name: "docs" }).click();
  await expect(tree.getByRole("treeitem")).toHaveText([
    "▾docs",
    "readme.md",
    "todo.txt",
  ]);
  await tree.getByRole("treeitem", { name: "todo.txt" }).click();
  await expect(tabs).toHaveCount(2);
  await expect(page.locator(".cm-content")).toHaveText("buy milk");
  // A click opens a file into the editor; in the tree the keys move and Enter opens.
  await expect(
    page.getByRole("textbox", { name: "Editor todo.txt" }),
  ).toBeFocused();
  await tree.getByRole("treeitem", { name: "todo.txt" }).focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  // The folder's files share one tab; a file opened another way keeps its own.
  await expect(tabs).toHaveText([/picked\.txt/, /readme\.md/]);
  await expect(page.locator(".cm-content")).toHaveText("# Read me");
  // A file with unsaved changes keeps its tab.
  await tree.getByRole("treeitem", { name: "todo.txt" }).click();
  await expect(tabs).toHaveText([/picked\.txt/, /todo\.txt/]);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("!");
  await tree.getByRole("treeitem", { name: "readme.md" }).click();
  await expect(tabs).toHaveText([/picked\.txt/, /todo\.txt/, /readme\.md/]);
  // A file is never opened twice.
  await tree.getByRole("treeitem", { name: "todo.txt" }).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(tabs).toHaveCount(3);
  await expect(page.locator(".cm-content")).toHaveText("buy milk!");
  await page.keyboard.press("Control+z");
  await expect(page.locator(".cm-content")).toHaveText("buy milk");
  // With a folder, Open File starts in it: its folders, then its files.
  await plus.click();
  await adds.getByRole("menuitem", { name: /Open File…/ }).click();
  await expect(files.getByRole("combobox")).toHaveValue("/notes/");
  await expect(files.getByRole("option")).toHaveText([
    /\.\./,
    /docs/,
    /todo\.txt/,
  ]);
  await page.keyboard.press("Escape");
  await expect(files).toHaveCount(0);

  // The edge resizes the folder; Close Folder hides it and leaves the tabs.
  const width = (await folder.boundingBox())!.width;
  const edge = (await folder
    .getByRole("separator", { name: "Resize folder" })
    .boundingBox())!;
  await page.mouse.move(edge.x + 3, edge.y + 100);
  await page.mouse.down();
  await page.mouse.move(edge.x + 63, edge.y + 100, { steps: 4 });
  await page.mouse.up();
  expect(Math.round((await folder.boundingBox())!.width)).toBe(
    Math.round(width) + 60,
  );
  // Closing every tab leaves the panel and its folder: a page to write on, whose tab is
  // named after the folder and has no close button.
  await tabs.first().click({ button: "right" });
  await page
    .getByRole("menu", { name: "Tab actions" })
    .getByRole("menuitem", { name: "Close All" })
    .click();
  await expect(tabs).toHaveText(["notes"]);
  await expect(page.getByRole("button", { name: "Close notes" })).toHaveCount(
    0,
  );
  await expect(folder).toBeVisible();
  await page.locator(".cm-content").click();
  await page.keyboard.type("draft");
  await expect(tabs).toHaveText([/Untitled/]);
  await folder.getByRole("button", { name: "Close folder" }).click();
  await expect(folder).toHaveCount(0);
  await expect(tabs).toHaveCount(1);
});

test("a Text Editor file shows where it was left, also with wrapped lines and after closing", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const files = (await import(loaded("/src/services/native.ts"))).fileBackend;
    const fs = (await import(loaded("/src/services/filesystem.ts"))).fileSystem;
    // Lines long enough to wrap, whose heights a new view can only estimate.
    const text = Array.from(
      { length: 400 },
      (_, i) => `line ${i + 1} ` + "word ".repeat(80),
    ).join("\n");
    const paths = ["/notes/a.txt", "/notes/b.txt"];
    const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
    files.chooseFolder = async () => "/notes";
    files.open = async (path: string) => ({
      path,
      name: name(path),
      text,
      revision: "1",
      bom: false,
      ending: "lf",
    });
    fs.watch = async () => {};
    fs.list = async (directory: string) => ({
      directory,
      parent: "/",
      crumbs: [],
      separator: "/",
      unreadable: 0,
      fallbackFrom: null,
      entries: paths.map((path) => ({
        path,
        name: name(path),
        kind: "file",
        targetKind: null,
        hidden: false,
        size: 1,
        modified: 1,
        broken: false,
        unsupported: false,
      })),
    });
  });
  await page.getByRole("button", { name: "New File or Open File" }).click();
  await page
    .getByRole("menu", { name: "New File or Open File" })
    .getByRole("menuitem", { name: /Open Folder…/ })
    .click();
  const browser = page.getByRole("dialog", { name: "Open Folder" });
  await browser.getByRole("combobox").fill("/notes/");
  await expect(
    browser.getByRole("option", { name: /Open notes/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const tree = page.getByRole("tree", { name: "Folder files" });
  const open = async (file: string) => {
    await tree.getByRole("treeitem", { name: file }).click();
    await expect(
      page.getByRole("textbox", { name: `Editor ${file}` }),
    ).toBeVisible();
  };
  await open("a.txt");

  await page.keyboard.press("Control+g");
  await page.getByRole("spinbutton", { name: "Line number" }).fill("200");
  await page.keyboard.press("Enter");
  await expect(page.locator(".editor-status")).toContainText("Ln 200, Col 1");
  // Scrolled away from the cursor: both are kept.
  const scroller = page.locator(".cm-scroller");
  await scroller.evaluate((e) => (e.scrollTop += 150));
  const topLine = () =>
    scroller.evaluate((e) => {
      const top = e.getBoundingClientRect().top;
      return [...e.querySelectorAll(".cm-line")]
        .find((line) => line.getBoundingClientRect().bottom > top + 4)
        ?.textContent?.split(" ")
        .slice(0, 2)
        .join(" ");
    });
  // Once settled: the first frames still replace estimated heights by measured ones.
  let left: string | undefined;
  await expect
    .poll(
      async () => {
        const before = left;
        left = await topLine();
        return left !== undefined && left === before;
      },
      { intervals: [150] },
    )
    .toBe(true);
  expect(left).not.toBe("line 1");

  // The next file takes its tab; opened again, it is where it was left.
  await open("b.txt");
  await expect(page.getByRole("tab")).toHaveText([/b\.txt/]);
  await expect.poll(topLine).toBe("line 1");
  await open("a.txt");
  await expect(page.getByRole("tab")).toHaveText([/a\.txt/]);
  await expect.poll(topLine).toBe(left);
  await expect(page.locator(".editor-status")).toContainText("Ln 200, Col 1");

  // Closed and opened again in this window.
  await page.getByRole("tab", { name: "a.txt" }).click({ button: "middle" });
  await expect(page.getByRole("tab", { name: "a.txt" })).toHaveCount(0);
  await open("a.txt");
  await expect.poll(topLine).toBe(left);
  await expect(page.locator(".editor-status")).toContainText("Ln 200, Col 1");
});

test("editor groups divide one Text Editor panel and act as one", async ({
  page,
}) => {
  await page.goto("/");
  await newFile(page);
  await newFile(page);
  const tabs = page.getByRole("tab");
  // Dragging a text tab to an edge of its editor makes a group, as in Sublime Text.
  const source = (await tabs.last().boundingBox())!;
  const panel = (await page.locator("[data-panel]").boundingBox())!;
  await page.mouse.move(source.x + 20, source.y + 10);
  await page.mouse.down();
  await page.mouse.move(
    panel.x + panel.width - 10,
    panel.y + panel.height / 2,
    { steps: 5 },
  );
  await page.mouse.up();
  const group = page.locator(".split.group");
  await expect(group.locator("[data-panel]")).toHaveCount(2);
  // The groups are one panel divided by a line, not panels with a gap between them.
  const [left, right] = await group
    .locator("[data-panel]")
    .evaluateAll((nodes) =>
      nodes.map((n) => n.getBoundingClientRect().toJSON()),
    );
  expect(Math.round(right.x - (left.x + left.width))).toBe(1);
  // Another module goes beside the whole Text Editor, never between its groups.
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(3);
  await expect(group.locator("[data-panel]")).toHaveCount(2);
  await expect(group.locator(".terminal-surface")).toHaveCount(0);
  // Maximize shows the whole editor with its groups.
  await group
    .locator("[data-panel]")
    .first()
    .getByRole("button", { name: "Maximize panel" })
    .click();
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  await expect(group).toBeVisible();
  await group
    .locator("[data-panel]")
    .first()
    .getByRole("button", { name: "Maximize panel" })
    .click();
  await expect(page.locator("[data-panel]")).toHaveCount(3);
  // Close Panel closes the Text Editor with all its groups.
  await group.locator(".cm-content").first().click();
  await page.keyboard.press("Control+Shift+C");
  await expect(group).toHaveCount(0);
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(tabs).toHaveText([/Terminal/]);
});

test("the text editor shares the code editor's editing shortcuts", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  const content = page.locator(".cm-content");
  await content.click();
  await page.keyboard.type("one two\none two\nthree");
  await page.keyboard.press("Control+Home");
  // Ctrl+D selects the word, then its next match: typing replaces both.
  await page.keyboard.press("Control+d");
  await page.keyboard.press("Control+d");
  await page.keyboard.type("1");
  await expect(content).toHaveText("1 two1 twothree");
  // Ctrl+L selects whole lines; Ctrl+Alt+Down adds a cursor below.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+l");
  await page.keyboard.press("Control+l");
  await page.keyboard.type("x\n");
  await expect(content).toHaveText("xthree");
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+Alt+ArrowDown");
  await page.keyboard.type("-");
  await expect(content).toHaveText("-x-three");
  // Find / Replace opens over the text.
  await page.keyboard.press("Control+f");
  await expect(page.locator(".editor-wrapper .cm-find")).toBeVisible();
});

test("go to line and configurable held modifier", async ({ page }) => {
  await page.goto("/");
  await add(page);
  await page.locator(".cm-content").fill("one\ntwo\nthree");
  await page.keyboard.press("Control+g");
  await page.getByRole("spinbutton", { name: "Line number" }).fill("3");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page.keyboard.type("!");
  await expect(page.locator(".cm-content")).toContainText("!three");
  await page.keyboard.press("Control+Shift+Comma");
  const select = page.getByRole("combobox", { name: "Workspace key" });
  await expect(select).toHaveValue("ControlRight");
  await expect(select.getByRole("option", { name: /Right Alt/ })).toHaveCount(
    0,
  );
  await select.selectOption({ label: "Left Alt" });
  await expect(page.getByRole("note")).toContainText("Left Alt+arrows");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await add(page, "split");
  const panels = page.locator("[data-panel]");
  // Left Alt+arrows now move focus; Right Ctrl+arrows move the caret by word.
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator(".panel.focused")).toHaveAttribute(
    "data-panel",
    (await panels.first().getAttribute("data-panel"))!,
  );
  await page.keyboard.press("ControlRight+ArrowRight");
  await expect(page.locator(".panel.focused")).toHaveAttribute(
    "data-panel",
    (await panels.first().getAttribute("data-panel"))!,
  );
});

test("large document fallback survives switching tabs without losing content", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.evaluate(async () => {
    const path = "/src/documents/documents.ts";
    const docs = await import(path);
    docs.updateDocument(docs.allDocuments()[0].id, {
      text: "const value = 1;\n".repeat(70000),
    });
  });
  await expect(
    page.getByText("Large document · syntax highlighting paused"),
  ).toBeVisible();
  await add(page);
  await page.getByRole("tab").first().click();
  await expect(
    page.getByText("Large document · syntax highlighting paused"),
  ).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("const value = 1;");
});

test("hidden document reload is reflected when the view remounts", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.locator(".cm-content").fill("old version");
  await add(page);
  await page.evaluate(async () => {
    const path = "/src/documents/documents.ts";
    const docs = await import(path);
    docs.updateDocument(docs.allDocuments()[0].id, {
      text: "new disk version",
      saved: "new disk version",
    });
  });
  await page.getByRole("tab").first().click();
  await expect(page.locator(".cm-content")).toHaveText("new disk version");
  await expect(page.getByRole("tab").first()).not.toContainText("•");
});

test("the text editor has its own status bar and wraps long lines under their indentation", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  const editor = page.locator(".cm-content");
  const status = page.getByRole("group", { name: "Text editor status" });
  await expect(status).toHaveText(/Ln 1, Col 1.*LF.*UTF-8/);
  await expect(status).not.toContainText("Modified");
  // Its texts and the syntax button share one middle line.
  const middles = await status.evaluate((bar) =>
    [...bar.children].map((item) => {
      const range = document.createRange();
      range.selectNodeContents(item);
      const box = range.getBoundingClientRect();
      return (box.top + box.bottom) / 2;
    }),
  );
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(1);
  // The workspace's status line shows only the mark and the clock.
  await expect(page.locator(".titlebar")).not.toContainText("UTF-8");
  await editor.click();
  const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
  await page.keyboard.type(`top\n    ${words}`);
  await expect(status).toContainText("Modified");
  await expect(status).toContainText("Ln 2,");
  // Wrapped by default: one numbered line spans several rows, starting under its text.
  const line = page.locator(".cm-line").nth(1);
  const box = (await line.boundingBox())!;
  expect(box.height).toBeGreaterThan(40);
  await expect(
    page.locator(".cm-gutterElement", { hasText: /^3$/ }),
  ).toHaveCount(0);
  expect(
    await line.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rows = [...range.getClientRects()];
      return Math.round(
        rows[rows.length - 1].left - el.getBoundingClientRect().left,
      );
    }),
  ).toBeGreaterThan(20);
  // The setting turns it off for every text editor.
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "Text Editor" }).click();
  await settings.getByRole("checkbox", { name: "Word wrap" }).uncheck();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(settings).toHaveCount(0);
  expect((await line.boundingBox())!.height).toBeLessThan(30);
});

test("the Text Editor's status bar sets the syntax, as Sublime Text's menu does", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  const syntax = page
    .locator(".editor-status")
    .getByRole("button", { name: /Select Syntax/ });
  await expect(syntax).toHaveText("Plain Text");
  await page.locator(".cm-content").click();
  await page.keyboard.type('{"a": 1}');
  // The property name is a token of its own only with a grammar.
  const highlighted = page.locator(".cm-line span", { hasText: /^"a"$/ });
  await expect(highlighted).toHaveCount(0);
  await syntax.click();
  const pick = page.getByRole("dialog", { name: "Select Syntax" });
  await pick.getByRole("combobox").fill("json");
  await page.keyboard.press("Enter");
  await expect(syntax).toHaveText("JSON");
  await expect(highlighted.first()).toBeVisible();
  // The palette has it too; Auto Detect goes back to the file name's type.
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">Select Syntax");
  await page.keyboard.press("Enter");
  await pick.getByRole("combobox").fill("auto");
  await page.keyboard.press("Enter");
  await expect(syntax).toHaveText("Plain Text");
  await expect(highlighted).toHaveCount(0);
});

test("Ctrl+click on a web address opens it in the browser; a plain click only places the cursor", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.evaluate(async () => {
    const path = "/src/services/web.ts";
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((u) => new URL(u).pathname === path) ?? path;
    const module = await import(url);
    (window as any).__opened = [];
    module.webBackend.open = async (address: string) => {
      (window as any).__opened.push(address);
    };
  });
  await newFile(page);
  await page.locator(".cm-content").click();
  await page.keyboard.type("See https://example.com/a?b=1, then go on");
  const link = page.locator(".cm-web-link");
  await expect(link).toHaveText("https://example.com/a?b=1");
  const opened = () => page.evaluate(() => (window as any).__opened);
  await link.click();
  expect(await opened()).toEqual([]);
  await link.click({ modifiers: ["Control"] });
  expect(await opened()).toEqual(["https://example.com/a?b=1"]);
});

test("the Text Editor's folder creates, renames, moves and trashes files", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const native = (await import(loaded("/src/services/native.ts")))
      .fileBackend;
    const fs = (await import(loaded("/src/services/filesystem.ts"))).fileSystem;
    const disk = new Set(["/notes/todo.txt"]);
    const dirs = new Set(["/notes", "/notes/docs"]);
    const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
    const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
    const entry = (p: string) => ({
      path: p,
      name: name(p),
      kind: dirs.has(p) ? "directory" : "file",
      targetKind: null,
      hidden: false,
      size: 1,
      modified: 1,
      broken: false,
      unsupported: false,
    });
    native.open = async (p: string) => ({
      path: p,
      name: name(p),
      text: "",
      revision: "1",
      bom: false,
      ending: "lf",
    });
    fs.watch = async () => {};
    fs.list = async (directory: string) => ({
      directory,
      parent: parent(directory),
      crumbs: [],
      separator: "/",
      unreadable: 0,
      fallbackFrom: null,
      entries: [...dirs, ...disk]
        .filter((p) => p !== directory && parent(p) === directory)
        .map(entry),
    });
    fs.create = async (folder: string, n: string, directory: boolean) => {
      const p = `${folder}/${n}`;
      if (disk.has(p) || dirs.has(p)) throw new Error(`${n} already exists`);
      (directory ? dirs : disk).add(p);
      return entry(p);
    };
    const place = (from: string, to: string) => {
      disk.delete(from);
      disk.add(to);
    };
    fs.rename = async (p: string, n: string) => {
      place(p, `${parent(p)}/${n}`);
      return entry(`${parent(p)}/${n}`);
    };
    fs.plan = async ([p]: string[], to: string) => ({
      conflicts: disk.has(`${to}/${name(p)}`) ? [{ source: p }] : [],
    });
    fs.transfer = async (request: any) => {
      const [p] = request.sources;
      const to = `${request.destination}/${name(p)}`;
      place(p, to);
      return { completed: [to], sources: [p], failed: [] };
    };
    fs.trash = async ([p]: string[]) => {
      disk.delete(p);
      return [];
    };
  });
  await page.getByRole("button", { name: "New File or Open File" }).click();
  await page
    .getByRole("menu", { name: "New File or Open File" })
    .getByRole("menuitem", { name: /Open Folder…/ })
    .click();
  const browser = page.getByRole("dialog", { name: "Open Folder" });
  await browser.getByRole("combobox").fill("/notes/");
  await expect(
    browser.getByRole("option", { name: /Open notes/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const tree = page.getByRole("tree", { name: "Folder files" });
  const rows = tree.getByRole("treeitem");
  const menu = page.getByRole("menu", { name: "File actions" });
  const item = (name: string) => tree.getByRole("treeitem", { name });

  // A taken name keeps the field open with its error; a new file opens as a tab.
  await item("todo.txt").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "New File…" }).click();
  const field = page.getByRole("textbox", { name: "New file name" });
  await field.fill("todo.txt");
  await field.press("Enter");
  await expect(tree.getByRole("alert")).toContainText("already exists");
  await field.fill("plan.txt");
  await field.press("Enter");
  await expect(rows).toHaveText(["▸docs", "plan.txt", "todo.txt"]);
  await expect(page.getByRole("tab", { name: /plan\.txt/ })).toBeVisible();

  // Dragging a file onto a folder moves it, and its open tab follows.
  const from = (await item("plan.txt").boundingBox())!;
  const to = (await item("docs").boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 40, to.y + 10, { steps: 5 });
  await page.mouse.up();
  await expect(rows).toHaveText(["▸docs", "todo.txt"]);
  await expect(page.locator(".editor-path")).toContainText(
    "/notes/docs/plan.txt",
  );
  await item("docs").click();
  await expect(rows).toHaveText(["▾docs", "plan.txt", "todo.txt"]);

  await item("todo.txt").click({ button: "right" });
  await menu.getByRole("menuitem", { name: /Rename/ }).click();
  const rename = page.getByRole("textbox", { name: "Rename todo.txt" });
  await rename.fill("done.txt");
  await rename.press("Enter");
  await expect(item("done.txt")).toBeFocused();

  // Nothing goes to the Trash without the question.
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("dialog", { name: "Move to Trash" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(item("done.txt")).toBeVisible();
  await item("done.txt").click({ button: "right" });
  await menu.getByRole("menuitem", { name: /Move to Trash/ }).click();
  await dialog.getByRole("button", { name: "Move to Trash" }).click();
  await expect(rows).toHaveText(["▾docs", "plan.txt"]);
});
