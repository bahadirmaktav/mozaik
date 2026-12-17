import { test, expect, type Page } from "@playwright/test";
import { closeSettings } from "./settings";
async function add(page: Page, mode: "tab" | "split" = "tab") {
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("text");
  await page.keyboard.press(mode === "tab" ? "Control+Enter" : "Enter");
  await expect(page.locator(".cm-editor").last()).toBeVisible();
}
/** New File (Ctrl+N, or Ctrl+Shift+N beside): an Untitled tab, unlike an added Text Editor. */
async function newFile(page: Page, mode: "tab" | "split" = "tab") {
  await expect(page.locator(".titlebar")).toBeVisible();
  const tabs = await page.getByRole("tab").count();
  await page.keyboard.press(mode === "tab" ? "Control+n" : "Control+Shift+n");
  await expect(page.getByRole("tab")).toHaveCount(tabs + 1);
}
test("launcher searches tools and adds the selection as split or tab", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.keyboard.press("Control+Shift+Quote");
  const launcher = page.getByRole("dialog", { name: "Add to workspace" });
  await expect(launcher.getByRole("button")).toHaveCount(0);
  await page.keyboard.type("zzz");
  await expect(launcher.getByRole("option")).toHaveCount(0);
  await expect(launcher).toContainText("No tools found");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(launcher).toHaveCount(0);
  await add(page);
  // A Text Editor of its own is a page to write on, without a tab, as in Sublime Text.
  await expect(page.getByRole("tab")).toHaveCount(0);
  // Its header still has a close button, which closes the panel.
  await page.getByRole("button", { name: "Close panel", exact: true }).click();
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  await add(page);
  await add(page, "split");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  // Added among tabs it is an Untitled tab, here in place of the page.
  await add(page);
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  await expect(page.getByRole("tab")).toHaveText([/Untitled/]);
  // Typing on a page gives it its Untitled tab, which stays.
  await page.locator(".cm-content").first().click();
  await page.keyboard.type("x");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(page.getByRole("tab")).toHaveCount(2);
  // Ctrl+Shift+C closes the focused panel with all its tabs.
  await page.keyboard.press("Control+Shift+C");
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(1);
  // Window controls are gone; only the drag strip is left above the panels.
  await expect(page.getByRole("button", { name: /window/i })).toHaveCount(0);
});
test("the command palette opens with its keys, filters commands and runs them on the focused tool", async ({
  page,
}) => {
  await page.goto("/");
  // The centered command control and the shortcut open the same palette with `>` commands.
  const commandCenter = page.getByRole("button", {
    name: "Open command palette",
  });
  await expect(commandCenter).toHaveText("Command Palette");
  await expect(page).toHaveTitle("Mozaik");
  await commandCenter.click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(
    palette.getByRole("combobox", { name: "Type a command" }),
  ).toHaveValue(">");
  await page.keyboard.type("zzz");
  await expect(palette).toContainText("No matching commands");
  // The IDE's commands are listed only while an IDE is in the workspace.
  await page.keyboard.press("Control+a");
  await page.keyboard.type(">debug");
  await expect(palette).toContainText("No matching commands");
  await page.keyboard.press("Control+a");
  await page.keyboard.type(">show problems");
  await expect(palette).toContainText("No matching commands");
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);

  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("new file");
  await expect(palette.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab")).toHaveCount(1);

  await page.locator(".cm-content").fill("typed");
  await page.keyboard.press("Control+Shift+p");
  await palette.getByRole("option", { name: /Close Tab/ }).click();
  // The command acted on the editor that had focus: its unsaved text asks first.
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  // The panel stays, a page to write on.
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.locator("[data-panel]")).toHaveCount(1);

  // A command per module adds it, as the launcher does; settings are a command too.
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("add text editor");
  await expect(palette.getByRole("option")).toHaveText([
    "Add to Workspace: Text Editor",
  ]);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("settings");
  await palette.getByRole("option", { name: /Workspace Settings/ }).click();
  await expect(
    page.getByRole("dialog", { name: "Workspace settings" }),
  ).toBeVisible();
});
test("the palette lists recent commands first, then the rest alphabetically, and scrolls with the arrows", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".empty")).toContainText(
    /^A little space to think\.Press Ctrl\+Shift\+P for commands\.$/,
  );
  await page.keyboard.press("Control+Shift+p");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const options = palette.getByRole("option");
  const labels = await options.locator("span:first-child").allTextContents();
  expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  // Up from the first entry wraps to the last, which scrolls into view.
  await page.keyboard.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await expect(options.last()).toBeInViewport();
  await expect(options.first()).not.toBeInViewport();
  await page.keyboard.press("ArrowDown");
  await expect(options.first()).toBeInViewport();
  await page.keyboard.type("new file");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab")).toHaveCount(1);

  await page.keyboard.press("Control+Shift+p");
  await expect(options.first()).toContainText("New File");
  await expect(options.first()).toContainText("recently used");
  await expect(options.nth(1)).toContainText("other commands");
  await expect(options.nth(1)).toHaveClass("palette-group");
});
test("any tab closes from its own close button, shown on hover", async ({
  page,
}) => {
  await page.goto("/");
  await newFile(page);
  await newFile(page);
  const first = page.locator(".tab").first();
  const button = first.locator(".tab-close");
  await expect(button).toHaveCSS("opacity", "0");
  await first.hover();
  await expect(button).not.toHaveCSS("opacity", "0");
  // Closing an inactive tab leaves the selected one where it is.
  await button.click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content")).toBeVisible();
  // The window's own context menu never opens; nothing here defines one.
  const prevented = await page.evaluate(() => {
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    document.querySelector(".cm-content")!.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
});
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
  await expect(tabs).toHaveCount(3);
  await expect(page.locator(".cm-content")).toHaveText("# Read me");
  await tree.getByRole("treeitem", { name: "todo.txt" }).click();
  await expect(tabs).toHaveCount(3);
  // A file is never opened twice.
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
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

  await open("b.txt");
  await expect.poll(topLine).toBe("line 1");
  await page.getByRole("tab", { name: "a.txt" }).click();
  await expect.poll(topLine).toBe(left);
  await expect(page.locator(".editor-status")).toContainText("Ln 200, Col 1");

  // Closed and opened again in this window.
  await page.getByRole("tab", { name: "a.txt" }).click({ button: "middle" });
  await expect(page.getByRole("tab", { name: "a.txt" })).toHaveCount(0);
  await open("a.txt");
  await expect.poll(topLine).toBe(left);
  await expect(page.locator(".editor-status")).toContainText("Ln 200, Col 1");
});
test("tabs close with the middle button and from their menu, split off and add text tabs", async ({
  page,
}) => {
  await page.goto("/");
  await newFile(page);
  await newFile(page);
  await newFile(page);
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(3);
  await page.locator(".tab").first().click({ button: "middle" });
  await expect(tabs).toHaveCount(2);
  // A Text Editor panel adds tabs from its + menu and a double click on its free tab strip.
  const plus = page.getByRole("button", { name: "New File or Open File" });
  const adds = page.getByRole("menu", { name: "New File or Open File" });
  await plus.click();
  await adds.getByRole("menuitem", { name: /New File/ }).click();
  await expect(tabs).toHaveCount(3);
  await page.locator(".tabs").dblclick({ position: { x: 600, y: 10 } });
  await expect(tabs).toHaveCount(4);
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
  const menu = page.getByRole("menu", { name: "Tab actions" });
  await tabs.first().click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Close Others" }).click();
  await expect(tabs).toHaveCount(1);
  await plus.click();
  await adds.getByRole("menuitem", { name: /New File/ }).click();
  // Split Right divides the Text Editor into editor groups: the tab moves to the new one.
  await tabs.last().click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Split Right" }).click();
  const groups = page.locator(".split.group");
  await expect(groups).toHaveCount(1);
  await expect(groups.locator("[data-panel]")).toHaveCount(2);
  await expect(tabs).toHaveCount(2);
  // Alone in its group, an editor splits off an empty page below.
  await tabs.last().click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Split Down" }).click();
  await expect(groups.locator("[data-panel]")).toHaveCount(3);
  await expect(page.locator(".split.group.y")).toHaveCount(1);
  await expect(tabs).toHaveCount(2);
  // Closing a group's last tab removes that group and its line.
  await tabs.last().click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Close All" }).click();
  await expect(groups.locator("[data-panel]")).toHaveCount(2);
  await expect(tabs).toHaveCount(1);
});
test("a middle click that closes a tab pastes nothing into the editor", async ({
  page,
}) => {
  await page.goto("/");
  await newFile(page);
  await newFile(page);
  // Selected text is Linux's primary selection, which a middle button release pastes.
  await page.getByRole("textbox").last().click();
  await page.keyboard.type("hello");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("End");
  await page.evaluate(() =>
    document.addEventListener("mouseup", (e) => {
      (window as { released?: boolean }).released = e.defaultPrevented;
    }),
  );
  await page.locator(".tab").first().click({ button: "middle" });
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".cm-content")).toHaveText("hello");
  // Windows has no primary selection: there the release's default is checked instead.
  expect(
    await page.evaluate(() => (window as { released?: boolean }).released),
  ).toBe(true);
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
test("a terminal panel's + adds a terminal with a chosen shell, and terminal tabs can be renamed", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.evaluate(async () => {
    const path = "/src/terminal-core/ShellSetting.tsx";
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((u) => new URL(u).pathname === path) ?? path;
    const module = await import(url);
    module.shellBackend.load = async () => ({
      shells: [
        { id: "pwsh", name: "PowerShell" },
        { id: "bash", name: "Git Bash" },
      ],
      selected: "bash",
      system: "pwsh",
    });
  });
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab")).toHaveCount(1);
  // The + lists the detected shells, the default one marked; the choice joins this panel.
  await page.getByRole("button", { name: "New Terminal" }).click();
  const menu = page.getByRole("menu", { name: "New Terminal" });
  await expect(menu.getByRole("menuitem")).toHaveText([
    "PowerShell",
    "Git Bash (default)",
  ]);
  await menu.getByRole("menuitem", { name: "PowerShell" }).click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  // Rename, from the tab's menu, names the tab in place.
  await page.getByRole("tab").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: "Tab name" });
  await expect(field).toBeFocused();
  await field.fill("Build");
  await field.press("Enter");
  await expect(page.getByRole("tab", { name: "Build (failed)" })).toBeVisible();
  // Escape keeps the name; an emptied name gives back the shell's.
  await page.getByRole("tab").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await field.fill("Other");
  await field.press("Escape");
  await expect(page.getByRole("tab", { name: "Build (failed)" })).toBeVisible();
  await expect(field).toHaveCount(0);
  // Other tools' tabs have no Rename.
  await newFile(page);
  await page.getByRole("tab", { name: /Untitled/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
  await page.keyboard.press("Escape");
});
test("terminal view keeps its emulator across tab moves and closes cleanly", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await newFile(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  const terminal = page.locator(".terminal-surface");
  await expect(terminal.locator(".xterm")).toBeVisible();
  // Browser runs have no native PTY: the failure is explicit, not a silent empty view.
  await expect(page.locator(".terminal-error")).toContainText(
    "requires the Mozaik desktop app",
  );
  await expect(
    page.getByRole("tab", { name: "Terminal (failed)" }),
  ).toBeVisible();
  await terminal.evaluate((node) => ((node as any).__marker = "kept"));
  await page.locator(".terminal-host").click();
  await page.keyboard.press("Control+Shift+Quote");
  await expect(
    page.getByRole("dialog", { name: "Add to workspace" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const source = await page
    .getByRole("tab", { name: "Terminal (failed)" })
    .boundingBox();
  const target = await page.locator("[data-panel]").first().boundingBox();
  await page.mouse.move(source!.x + 20, source!.y + 10);
  await page.mouse.down();
  await page.mouse.move(
    target!.x + target!.width / 2,
    target!.y + target!.height / 2,
    { steps: 5 },
  );
  await page.mouse.up();
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(2);
  expect(
    await page
      .locator(".terminal-surface")
      .evaluate((n) => (n as any).__marker),
  ).toBe("kept");
  await page.getByRole("tab").first().click();
  await expect(page.locator(".terminal-surface")).toHaveCount(0);
  await page.getByRole("tab", { name: "Terminal (failed)" }).click();
  expect(
    await page
      .locator(".terminal-surface")
      .evaluate((n) => (n as any).__marker),
  ).toBe("kept");
  await page.getByRole("button", { name: "Close tab", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".terminal-surface")).toHaveCount(0);
  expect(errors).toEqual([]);
});
test("Ctrl+Shift+C in a terminal copies a selection and otherwise closes the panel", async ({
  page,
}) => {
  await page.goto("/");
  await newFile(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  const surface = page.locator(".terminal-surface");
  await expect(surface.locator(".xterm")).toBeVisible();
  await page.locator(".terminal-host").click();
  // Browser runs start no shell, so the selection xterm.js reports is set by hand.
  await surface.evaluate((node) => node.setAttribute("data-selection", ""));
  await page.keyboard.press("Control+Shift+C");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  await surface.evaluate((node) => node.removeAttribute("data-selection"));
  await page.keyboard.press("Control+Shift+C");
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.locator(".terminal-surface")).toHaveCount(0);
});
test("empty startup, editor, hidden history, and dirty close decisions", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.locator(".status-logo")).toBeVisible();
  // The mark opens About with the app's version; Escape closes it.
  await page.getByRole("button", { name: "About Mozaik" }).click();
  const about = page.getByRole("dialog", { name: "About Mozaik" });
  await expect(about).toContainText(/Version \d+\.\d+\.\d+/);
  await page.keyboard.press("Escape");
  await expect(about).toHaveCount(0);
  await expect(page.locator(".toolbar")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open launcher" })).toHaveCount(
    0,
  );
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  await add(page);
  await page.locator(".cm-content").fill("first document");
  await add(page);
  await page.locator(".cm-content").fill("second document");
  await page.getByRole("tab").first().click();
  await expect(page.locator(".cm-content")).toHaveText("first document");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+z");
  await expect(page.locator(".cm-content")).toHaveText("");
  await page.keyboard.press("Control+y");
  await expect(page.locator(".cm-content")).toHaveText("first document");
  await page.getByRole("button", { name: "Close tab", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.getByRole("button", { name: "Close tab", exact: true }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect(errors).toEqual([]);
});
test("split, spatial focus, maximize, minimum rejection and modifier release", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await add(page, "split");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  const first = await page
    .locator("[data-panel]")
    .first()
    .getAttribute("data-panel");
  await page.keyboard.down("ControlRight");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".panel.focused")).toHaveAttribute(
    "data-panel",
    first!,
  );
  await page.keyboard.up("ControlRight");
  await expect(page.locator(".layout")).not.toHaveClass(/control/);
  await page.keyboard.type("focused typing");
  await expect(
    page.locator("[data-panel]").first().locator(".cm-content"),
  ).toHaveText("focused typing");
  await page
    .locator("[data-panel]")
    .first()
    .getByRole("button", { name: "Maximize panel" })
    .click();
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.getByRole("tab")).toBeVisible();
  await page.getByRole("button", { name: "Maximize panel" }).click();
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  await page.screenshot({ path: "test-results/workspace.png" });
  await page.setViewportSize({ width: 560, height: 360 });
  await add(page, "split");
  await expect(page.getByRole("alert")).toContainText("Not enough space");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
});
test("a notice lies over the corner without moving the panels and goes by itself", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await add(page);
  await add(page, "split");
  await page.setViewportSize({ width: 560, height: 360 });
  const area = page.locator(".workspace-area");
  const before = await area.boundingBox();
  await add(page, "split");
  const notice = page
    .getByRole("alert")
    .filter({ hasText: "Not enough space" });
  await expect(notice).toBeVisible();
  expect(await area.boundingBox()).toEqual(before);
  // It waits while the pointer is on it, then leaves on its own.
  await notice.hover();
  await page.clock.runFor(15_000);
  await expect(notice).toBeVisible();
  await page.mouse.move(280, 200);
  await page.clock.runFor(15_500);
  await expect(page.locator(".toast")).toHaveCount(0);
});
test("tab center merge, reorder, edge detach, invalid drop and close reflow", async ({
  page,
}) => {
  await page.goto("/");
  await newFile(page);
  await newFile(page, "split");
  const source = await page.getByRole("tab").first().boundingBox();
  const target = await page.locator("[data-panel]").last().boundingBox();
  await page.mouse.move(source!.x + 20, source!.y + 10);
  await page.mouse.down();
  await page.mouse.move(
    target!.x + target!.width / 2,
    target!.y + target!.height / 2,
    { steps: 5 },
  );
  await page.mouse.up();
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(2);
  const tab = await page.getByRole("tab").first().boundingBox();
  const panel = await page.locator("[data-panel]").boundingBox();
  await page.mouse.move(tab!.x + 20, tab!.y + 10);
  await page.mouse.down();
  await page.mouse.move(
    panel!.x + panel!.width - 10,
    panel!.y + panel!.height / 2,
    { steps: 5 },
  );
  await page.mouse.up();
  // An editor tab at an edge of an editor makes an editor group.
  await expect(page.locator(".split.group [data-panel]")).toHaveCount(2);
  // Closing a group's last tab removes the group; the last one stays a page to write on.
  await page
    .getByRole("button", { name: "Close tab", exact: true })
    .first()
    .click();
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.locator(".split.group")).toHaveCount(0);
  await page.getByRole("button", { name: "Close tab", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  // The layout reflows around panels that close: here the first of two.
  await newFile(page, "split");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+Shift+C");
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+Shift+C");
  await expect(page.locator("[data-panel]")).toHaveCount(0);
});
test("panel drag starts with Ctrl+Shift held, continues after release and swaps at center", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await add(page, "split");
  const ids = await page
    .locator("[data-panel]")
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-panel")));
  // Its header moves the panel: there is no grip.
  const source = await page
    .locator("[data-panel]")
    .first()
    .getByRole("tablist")
    .boundingBox();
  const target = await page.locator("[data-panel]").last().boundingBox();
  // The workspace key alone no longer moves panels.
  await page.keyboard.down("ControlRight");
  await expect(page.locator(".layout")).not.toHaveClass(/control/);
  await page.keyboard.down("Shift");
  await expect(page.locator(".layout")).toHaveClass(/control/);
  await page.mouse.move(source!.x + 8, source!.y + 8);
  await page.mouse.down();
  await page.mouse.move(
    target!.x + target!.width / 2,
    target!.y + target!.height / 2,
    { steps: 5 },
  );
  await page.keyboard.up("Shift");
  await page.keyboard.up("ControlRight");
  await expect(page.locator(".layout")).not.toHaveClass(/control/);
  await expect(page.locator(".drop-preview")).toBeVisible();
  await page.mouse.up();
  expect(
    await page
      .locator("[data-panel]")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-panel"))),
  ).toEqual(ids.reverse());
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
test("only Right Ctrl+arrows belong to the workspace key; Ctrl+Shift keys add, close and open settings", async ({
  page,
}) => {
  await page.goto("/");
  // The status line has the mark (About Mozaik) and one command control, no window buttons;
  // workspace keys stay in the palette.
  await expect(page.locator(".titlebar")).toBeVisible();
  await expect(page.locator(".titlebar button")).toHaveCount(2);
  await expect(
    page.locator(".titlebar").getByRole("button", { name: "About Mozaik" }),
  ).toHaveCount(1);
  await expect(
    page
      .locator(".titlebar")
      .getByRole("button", { name: "Open command palette" }),
  ).toHaveCount(1);
  await add(page);
  await add(page, "split");
  const editor = page.locator("[data-panel]").last().locator(".cm-content");
  await editor.click();
  await page.keyboard.type("one two");
  // Left and Right Ctrl+K stay with the editor; no launcher opens.
  await page.keyboard.press("Control+k");
  await page.keyboard.press("ControlRight+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Left Ctrl+arrow keeps moving the caret by word.
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.type("_");
  await expect(editor).toHaveText("one _two");
  // An unassigned Right Ctrl combination reaches the editor (select all).
  await page.keyboard.press("ControlRight+a");
  await page.keyboard.type("x");
  await expect(editor).toHaveText("x");
  // Left Ctrl+Z still undoes in the editor.
  await page.keyboard.press("Control+z");
  await expect(editor).toHaveText("one _two");
  // Right Ctrl+arrow moves focus instead of moving the caret.
  await page.keyboard.press("ControlRight+ArrowLeft");
  await expect(page.locator(".panel.focused")).toHaveAttribute(
    "data-panel",
    (await page.locator("[data-panel]").first().getAttribute("data-panel"))!,
  );
  await expect(editor).toHaveText("one _two");
  await editor.click();
  // Cancelling the launcher returns focus to the editor.
  await page.keyboard.press("Control+Shift+Quote");
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
  await page.keyboard.type("!");
  await expect(editor).toContainText("!");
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
test("settings are module tabs with searchable sections, saved or reset explicitly", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  // General first, then each module with its own settings and shortcuts.
  const tabs = settings.getByRole("tablist", { name: "Settings sections" });
  await expect(tabs.getByRole("tab")).toHaveText([
    "General",
    "Text Editor",
    "IDE",
    "Terminal",
    "File Manager",
    "Tasks",
    "Notes",
    "Calculator",
  ]);
  await expect(
    settings.getByRole("slider", { name: "Window opacity" }),
  ).toBeVisible();
  const save = settings.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  // Sections fold away.
  const section = settings.getByRole("button", { name: /Window$/ });
  await section.click();
  await expect(
    settings.getByRole("slider", { name: "Window opacity" }),
  ).toHaveCount(0);
  await section.click();
  const newTab = settings.getByRole("button", {
    name: "New file (Workspace): Ctrl+N",
  });
  await newTab.click();
  await expect(newTab).toHaveText("Press keys…");
  // Keys that another shortcut has are refused with a note.
  await page.keyboard.press("Control+s");
  await expect(settings.getByRole("alert")).toContainText("Save (Workspace)");
  await newTab.click();
  await page.keyboard.press("Control+Shift+y");
  await expect(
    settings.getByRole("button", {
      name: "New file (Workspace): Ctrl+Shift+Y",
    }),
  ).toBeVisible();
  // Nothing applies before Save.
  await expect(settings.getByText("Unsaved changes")).toBeVisible();
  await save.click();
  await closeSettings(page);
  await expect(settings).toHaveCount(0);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+Shift+y");
  await expect(page.getByRole("tab")).toHaveCount(1);
  // The old keys are free again: the editor gets them.
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("tab")).toHaveCount(1);

  // Search finds settings in every tab.
  await page.keyboard.press("Control+Shift+Comma");
  await settings
    .getByRole("searchbox", { name: "Search settings" })
    .fill("line");
  await expect(
    settings.getByRole("region", {
      name: "Text Editor › Shortcuts (text and code editors, notes)",
    }),
  ).toBeVisible();
  await settings
    .getByRole("button", { name: "Remove Go to line shortcut" })
    .click();
  await expect(
    settings.getByRole("button", { name: "Go to line (Editors): none" }),
  ).toBeVisible();
  // A chord is recorded as two presses.
  await settings
    .getByRole("searchbox", { name: "Search settings" })
    .fill("comment");
  const comment = settings.getByRole("button", {
    name: "Add line comment (Editors): Ctrl+K Ctrl+C",
  });
  await comment.click();
  await expect(comment).toHaveText("Press two keys…");
  await page.keyboard.press("Control+j");
  await expect(comment).toHaveText("Ctrl+J …");
  await page.keyboard.press("Control+c");
  await expect(
    settings.getByRole("button", {
      name: "Add line comment (Editors): Ctrl+J Ctrl+C",
    }),
  ).toBeVisible();
  await settings.getByRole("searchbox", { name: "Search settings" }).fill("");
  await settings
    .getByRole("button", { name: "Remove Command palette shortcut" })
    .click();
  // Cancel with changes asks; Discard keeps the saved ones.
  await settings.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(settings).toHaveCount(0);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+Shift+p");
  await expect(
    page.getByRole("dialog", { name: "Command palette" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // Reset to Default resets the tab shown.
  await page.keyboard.press("Control+Shift+Comma");
  await settings
    .getByRole("button", { name: "Remove Command palette shortcut" })
    .click();
  await settings.getByRole("button", { name: "Reset to Default" }).click();
  await expect(
    settings.getByRole("button", {
      name: "New file (Workspace): Ctrl+N",
    }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", {
      name: "Command palette (Workspace): Ctrl+Shift+P",
    }),
  ).toBeVisible();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+Shift+p");
  await expect(
    page.getByRole("option", { name: /New File.*Ctrl\+N/ }),
  ).toBeVisible();
});
test("window opacity applies to the whole window and the clock shows the time", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".status-clock")).toHaveAttribute(
    "datetime",
    /^\d{4}-/,
  );
  await page.keyboard.press("Control+Shift+Comma");
  const slider = page.getByRole("slider", { name: "Window opacity" });
  await expect(slider).toHaveValue("100");
  await slider.fill("60");
  await expect(page.locator(".shell")).toHaveCSS("opacity", "0.6");
});
test("the top bar can be hidden in settings and toggled from the palette", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("checkbox", { name: "Show the top bar" }).uncheck();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(page.locator(".titlebar")).toHaveCount(0);
  // The panels reach the top, keeping the margin of the other edges.
  const top = (await page.locator("[data-panel]").first().boundingBox())!.y;
  expect(top).toBeLessThanOrEqual(10);
  // The palette still opens by its shortcut and brings the bar back.
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("toggle top bar");
  await page.keyboard.press("Enter");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.keyboard.press("Control+Shift+Comma");
  await expect(
    settings.getByRole("checkbox", { name: "Show the top bar" }),
  ).toBeChecked();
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
test("Ctrl+Shift+Enter adds a tool in a new window, or here while the window is empty", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { windowBackend } = await import(loaded("/src/services/windows.ts"));
    const opened: unknown[] = [];
    (window as any).__windows = opened;
    windowBackend.openModule = async (id: string, size?: unknown) => {
      opened.push([id, size ?? null]);
    };
  });
  const windows = () => page.evaluate(() => (window as any).__windows);
  const add = async (name: string) => {
    await page.keyboard.press("Control+Shift+Quote");
    await expect(page.getByRole("dialog")).toContainText("new window");
    await page.keyboard.type(name);
    await page.keyboard.press("Control+Shift+Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  await add("text");
  await expect(page.locator(".panel:not(.floating)")).toHaveCount(1);
  expect(await windows()).toEqual([]);
  await add("terminal");
  // The palette's Add commands take the same keys; a tool's own size is the window's.
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("add calculator");
  await page.keyboard.press("Control+Shift+Enter");
  await expect.poll(windows).toEqual([
    ["terminal", null],
    ["calculator", { width: 640, height: 620 }],
  ]);
  await expect(page.locator(".panel")).toHaveCount(1);
});
test("floating panels move, resize, take tabs and dock", async ({ page }) => {
  await page.goto("/");
  await newFile(page);
  // Float Panel lifts the focused panel over the layout.
  await page.keyboard.press("Control+Shift+Quote");
  await page.keyboard.type("text");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("float panel");
  await page.keyboard.press("Enter");
  const floating = page.locator(".panel.floating");
  await expect(floating).toHaveCount(1);
  await expect(floating).toHaveClass(/focused/);
  await expect(page.locator(".panel:not(.floating)")).toHaveCount(1);
  // It moves by its header and resizes at its edges.
  const before = (await floating.boundingBox())!;
  // The free part of its header (an empty Text Editor has no tab).
  const header = async () => {
    const tabs = (await floating.getByRole("tablist").boundingBox())!;
    return { x: tabs.x + 20, y: tabs.y + tabs.height / 2 };
  };
  const g = await header();
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(g.x - 100, g.y + 40, { steps: 4 });
  await page.mouse.up();
  const moved = (await floating.boundingBox())!;
  expect(Math.round(moved.x - before.x)).toBe(-100);
  expect(Math.round(moved.y - before.y)).toBe(40);
  const corner = floating.locator(".float-resize.se");
  const c = (await corner.boundingBox())!;
  await page.mouse.move(c.x + 5, c.y + 5);
  await page.mouse.down();
  await page.mouse.move(c.x + 65, c.y + 35, { steps: 4 });
  await page.mouse.up();
  const resized = (await floating.boundingBox())!;
  expect(Math.round(resized.width - moved.width)).toBe(60);
  expect(Math.round(resized.height - moved.height)).toBe(30);
  expect(Math.round(resized.x)).toBe(Math.round(moved.x));
  // Moved partly past the window's bottom right, it is cut at the edges: the wheel scrolls
  // neither the page nor the workspace.
  const r = await header();
  const viewport = page.viewportSize()!;
  await page.mouse.move(r.x, r.y);
  await page.mouse.down();
  await page.mouse.move(viewport.width - 60, viewport.height - 40, {
    steps: 4,
  });
  await page.mouse.up();
  expect((await floating.boundingBox())!.y).toBeGreaterThan(
    viewport.height / 2,
  );
  await page.mouse.move(viewport.width / 3, viewport.height / 3);
  await page.mouse.wheel(300, 300);
  // The wheel scrolls asynchronously: give it time to (not) happen.
  await page.waitForTimeout(300);
  expect(
    await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll(".shell *")]
        .filter(
          (e) => (e.scrollTop || e.scrollLeft) && !e.closest(".panel-content"),
        )
        .map((e) => e.className || e.tagName),
    ),
  ).toEqual([]);
  // Ctrl+Enter in the palette adds a tab in it.
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("add text editor");
  await expect(palette).toContainText("Ctrl Shift Enter");
  await page.keyboard.press("Control+Enter");
  // In place of the floating editor's empty page.
  await expect(floating.getByRole("tab")).toHaveCount(1);
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("add text editor");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("float panel");
  await page.keyboard.press("Enter");
  await expect(floating).toHaveCount(2);
  const second = page.locator(
    `[data-panel="${await page.locator(".panel.floating.focused").getAttribute("data-panel")}"]`,
  );
  // A tab dragged onto a floating panel joins it.
  const tab = page.locator(".panel:not(.floating)").getByRole("tab").first();
  const target = second.locator(".panel-content");
  await tab.hover();
  await page.mouse.down();
  const t = (await target.boundingBox())!;
  await page.mouse.move(t.x + 20, t.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect(second.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".panel:not(.floating)")).toHaveCount(0);
  // Dock puts it back into the layout; Float Panel floats the focused one again.
  await second.getByRole("button", { name: "Dock panel" }).click();
  await expect(floating).toHaveCount(1);
  await expect(page.locator(".panel:not(.floating)")).toHaveCount(1);
  // The docked panel has focus.
  await expect(page.locator(".panel:not(.floating)")).toHaveClass(/focused/);
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("float panel");
  await page.keyboard.press("Enter");
  await expect(floating).toHaveCount(2);
  await expect(page.locator(".panel:not(.floating)")).toHaveCount(0);
  await expect(page.locator(".empty")).toHaveCount(0);
});
test("terminals and file managers start in the folder chosen in settings", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "Terminal" }).click();
  const terminal = settings.getByRole("textbox", {
    name: "Terminal start folder",
  });
  // Empty is the home folder.
  await expect(terminal).toHaveAttribute("placeholder", "Home folder");
  await terminal.fill("projects");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByRole("alert")).toContainText(
    "must be a full path",
  );
  await terminal.fill("  /home/me/projects ");
  // The PowerShell prompt is a .ps1 file; empty keeps the shell's own prompt.
  const prompt = settings.getByRole("textbox", {
    name: "PowerShell prompt file",
  });
  await expect(prompt).toHaveAttribute("placeholder", "Shell's own prompt");
  await prompt.fill("/home/me/prompt.txt");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByRole("alert")).toContainText("a .ps1 file");
  await prompt.fill(" /home/me/prompt.ps1 ");
  // Scrollback costs memory in every terminal: VS Code's 1000 lines unless raised.
  const scrollback = settings.getByRole("combobox", { name: "Scrollback" });
  await expect(scrollback).toHaveValue("1000");
  await scrollback.selectOption("5000");
  await settings.getByRole("tab", { name: "File Manager" }).click();
  await settings
    .getByRole("textbox", { name: "File Manager start folder" })
    .fill("/home/me");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(settings).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find(
          (url) => new URL(url).pathname === "/src/services/preferences.ts",
        ) ?? "/src/services/preferences.ts";
    const { preferencesBackend } = await import(loaded);
    const terminals =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find(
          (url) => new URL(url).pathname === "/src/terminal-core/scrollback.ts",
        ) ?? "/src/terminal-core/scrollback.ts";
    const { currentScrollback } = await import(terminals);
    return {
      ...(await preferencesBackend.get()),
      applied: currentScrollback(),
    };
  });
  expect(saved.terminalFolder).toBe("/home/me/projects");
  expect(saved.fileManagerFolder).toBe("/home/me");
  expect(saved.powershellPrompt).toBe("/home/me/prompt.ps1");
  expect(saved.terminalScrollback).toBe(5000);
  // The open terminals follow at once (new ones start with it).
  expect(saved.applied).toBe(5000);
});
test("layout templates save the modules and their places, and open after asking", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const run = async (command: string) => {
    await page.keyboard.press("Control+Shift+p");
    await page.keyboard.type(command);
    await palette.getByRole("option", { name: new RegExp(command) }).click();
  };
  // Nothing to open yet.
  await run("Open Layout Template");
  await expect(page.getByRole("alert")).toContainText("no layout templates");
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  // A Text Editor with two groups (one with typed text) beside a terminal.
  await newFile(page);
  await page.locator(".cm-content").click();
  await page.keyboard.type("draft");
  await newFile(page);
  const menu = page.getByRole("menu", { name: "Tab actions" });
  await page.getByRole("tab").last().click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Split Right" }).click();
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(3);

  await run("Save Layout as Template");
  // The name is typed in the palette's place; Enter saves.
  const name = page.getByRole("dialog", { name: "Save Layout as Template" });
  await name.getByRole("textbox", { name: "Template name" }).fill("Writing");
  await expect(name).toContainText("Save this layout as “Writing”");
  await page.keyboard.press("Enter");
  await expect(name).toHaveCount(0);

  // Opening it asks before closing the panels, and unsaved text is asked about too.
  await run("Open Layout Template");
  const picker = page.getByRole("dialog", { name: "Open Layout Template" });
  await picker.getByRole("option", { name: "Writing" }).click();
  const confirm = page.getByRole("dialog", {
    name: /Close every panel of this window and open “Writing”/,
  });
  await confirm.getByRole("option", { name: /Close and Open/ }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  // The same places, every module fresh: editors are pages to write on.
  await expect(page.locator(".split.group [data-panel]")).toHaveCount(2);
  await expect(page.locator("[data-panel]")).toHaveCount(3);
  await expect(page.getByRole("tab")).toHaveText([/Terminal/]);
  await expect(page.locator(".cm-content").first()).toHaveText("");
  // The layout names the OS window; the command control names only an IDE project.
  await expect(
    page.getByRole("button", { name: "Open command palette" }),
  ).toHaveText("Command Palette");
  await expect(page).toHaveTitle("Writing — Mozaik");

  // Saving again under the same name asks to replace it; templates can be deleted.
  await run("Save Layout as Template");
  await expect(name.getByRole("listitem")).toContainText(["", "Writing"]);
  await name.getByRole("textbox", { name: "Template name" }).fill("writing");
  await expect(name).toContainText("Replace the template “writing”");
  await page.keyboard.press("Enter");
  const replace = page.getByRole("dialog", {
    name: /Replace the template “writing”/,
  });
  await expect(replace.getByRole("option").first()).toContainText("Replace");
  await page.keyboard.press("Enter");
  await expect(replace).toHaveCount(0);
  await run("Delete Layout Template");
  await page
    .getByRole("dialog", { name: "Delete Layout Template" })
    .getByRole("option", { name: /writing/i })
    .click();
  await page
    .getByRole("dialog", { name: /Delete the template/ })
    .getByRole("option", { name: /Delete/ })
    .click();
  const notice = page
    .getByRole("alert")
    .filter({ hasText: "no layout templates" });
  await expect(notice).toHaveCount(0);
  await run("Open Layout Template");
  await expect(notice).toBeVisible();
  await expect(page.locator("[data-panel]")).toHaveCount(3);
});
test("fonts are chosen per module, or the General font for all modules", async ({
  page,
}) => {
  await page.goto("/");
  await add(page);
  const scroller = page.locator(".cm-scroller");
  const font = () => scroller.evaluate((el) => getComputedStyle(el).fontFamily);
  expect(await font()).toMatch(/^Consolas/);
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "Text Editor" }).click();
  const own = settings.getByRole("combobox", {
    name: "Text Editor font",
    exact: true,
  });
  // The list offers every installed font, also after one was picked.
  await own.click();
  const options = settings.locator(`[id^="fonts-"]`).getByRole("option");
  const count = await options.count();
  expect(count).toBeGreaterThan(1);
  // The default font comes first and stays offered once another one was picked.
  await expect(options.first()).toHaveText(/^Default/);
  await expect(own).toHaveAttribute("placeholder", /^Default/);
  const first = (await options.nth(1).textContent())!;
  await options.nth(1).click();
  await expect(own).toHaveValue(first);
  await expect(options).toHaveCount(0);
  await own.click();
  await expect(options).toHaveCount(count);
  await options.first().click();
  await expect(own).toHaveValue("");
  await own.click();
  await own.press("Escape");
  await expect(options).toHaveCount(0);
  await expect(settings).toBeVisible();
  await own.fill('Mono"; color: red');
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByRole("alert")).toContainText("one font name");
  await own.fill("serif");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(settings).toHaveCount(0);
  expect(await font()).toMatch(/^serif, Consolas/);
  // The General font is the interface font; with "all" it replaces the module's own.
  await page.keyboard.press("Control+Shift+Comma");
  const all = settings.getByRole("checkbox", {
    name: "Use the General font for all modules",
  });
  await expect(all).toBeDisabled();
  await settings
    .getByRole("combobox", { name: "General font" })
    .fill("cursive");
  await all.check();
  await settings.getByRole("tab", { name: "Text Editor" }).click();
  await expect(own).toBeDisabled();
  await expect(own).toHaveAttribute("title", /Use for all modules is on/);
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(settings).toHaveCount(0);
  expect(await font()).toMatch(/^cursive/);
  expect(
    await page.evaluate(() => getComputedStyle(document.body).fontFamily),
  ).toMatch(/^cursive/);
});

test("each module's font size scales that module and leaves the others alone", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  const add = async (name: string) => {
    await page.keyboard.press("Control+Shift+Quote");
    await page.getByRole("combobox", { name: "Search tools" }).fill(name);
    await page.keyboard.press("Enter");
  };
  await add("text editor");
  const editor = page.locator(
    '.panel-content[data-plugin="text-editor"] .cm-editor',
  );
  await expect(editor).toBeVisible();
  await add("tasks");
  const tasks = page.locator(".tasks");
  await expect(tasks).toBeVisible();
  const size = (locator: typeof editor) =>
    locator.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(await size(editor)).toBe(13);
  const before = await size(tasks);

  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "Text Editor" }).click();
  await settings
    .getByRole("combobox", { name: "Text Editor font size" })
    .selectOption("20");
  await settings.getByRole("button", { name: "Save" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => size(editor)).toBe(20);
  // Its tab bar grew with it; the other module stayed.
  const header = page.locator(
    '.panel[data-plugin="text-editor"] .panel-header',
  );
  expect((await header.boundingBox())!.height).toBeGreaterThan(34);
  expect(await size(tasks)).toBe(before);
  await expect(
    page.locator('.panel[data-plugin="tasks"] .panel-header'),
  ).toHaveCSS("height", "34px");
});

test("Save keeps the settings open for more changes, and Close then leaves", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "Terminal" }).click();
  const folder = settings.getByRole("textbox", {
    name: "Terminal start folder",
  });
  await folder.fill(" /home/me ");
  const save = settings.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(settings).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(folder).toHaveValue("/home/me");
  await expect(settings.getByText("Unsaved changes")).toHaveCount(0);
  // Saved values stay after leaving, without asking.
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(settings).toHaveCount(0);
  await page.keyboard.press("Control+Shift+Comma");
  await settings.getByRole("tab", { name: "Terminal" }).click();
  await expect(folder).toHaveValue("/home/me");
  // Unsaved changes still ask, and Save there closes.
  await folder.fill("/home/other");
  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Unsaved settings" })
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(settings).toHaveCount(0);
});

test("a color theme shows under the pointer and with the arrow keys before Save", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  const canvas = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--canvas")
        .trim(),
    );
  const original = await canvas();
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  const themes = settings.getByRole("radiogroup", { name: "Theme" });
  await expect(themes.getByRole("radio")).toHaveCount(5);
  await expect(
    themes.getByRole("radio", { checked: true }),
  ).toHaveAccessibleName(/^Mozaik Dark/);
  // Under the pointer a theme shows; leaving puts the chosen one back.
  await themes.getByRole("radio", { name: /^Paper/ }).hover();
  await expect.poll(canvas).toBe("#e4ddcd");
  await settings.getByRole("tab", { name: "General" }).hover();
  await expect.poll(canvas).toBe(original);
  // The arrow keys choose, and the window shows the choice at once.
  await themes.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    themes.getByRole("radio", { checked: true }),
  ).toHaveAccessibleName(/^Mozaik Dim/);
  await expect.poll(canvas).toBe("#202329");
  // Leaving without saving puts the saved theme back.
  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Unsaved settings" })
    .getByRole("button", { name: "Discard" })
    .click();
  await expect.poll(canvas).toBe(original);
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

test("panels glide to their new places, unless motion is reduced", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  // Records which panels animate.
  await page.addInitScript(() => {
    const moved: string[] = [];
    (window as any).__moved = moved;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (
      this: HTMLElement,
      ...args: Parameters<Element["animate"]>
    ) {
      if (this.dataset.panel) moved.push(this.dataset.panel);
      return animate.apply(this, args);
    };
  });
  await page.reload();
  // The first panel of the empty window grows in.
  await add(page);
  await expect
    .poll(() => page.evaluate(() => (window as any).__moved.length))
    .toBe(1);
  await add(page, "split");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  // The first panel moves to its half, the new one grows in.
  await expect
    .poll(() => page.evaluate(() => new Set((window as any).__moved).size))
    .toBe(2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => ((window as any).__moved.length = 0));
  await add(page, "split");
  await expect(page.locator("[data-panel]")).toHaveCount(3);
  expect(await page.evaluate(() => (window as any).__moved.length)).toBe(0);
});
