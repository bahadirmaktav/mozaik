import { test, expect } from "@playwright/test";
import { closeSettings } from "./settings";
import { start, fake, openProject, tree, code, openFile } from "./ide-support";

test("the launcher offers the IDE as one module with Problems and Terminal views", async ({
  page,
}) => {
  await start(page);
  await page.keyboard.press("Control+Shift+Quote");
  const search = page.getByRole("combobox", { name: "Search tools" });
  await search.fill("code");
  await expect(page.getByRole("option")).toHaveCount(0);
  await search.fill("problems");
  await expect(page.getByRole("option")).toHaveCount(0);
  await search.fill("ide");
  await expect(page.getByRole("option")).toHaveText(["IDE"]);
  await page.keyboard.press("Enter");
  // Sidebar, an empty code editor, the bottom panel and the status bar.
  await expect(page.locator("[data-panel]")).toHaveCount(4);
  await expect(
    page.getByRole("button", { name: "Open Folder…" }),
  ).toBeFocused();
  await expect(page.locator(".code-editor")).toBeVisible();
  await expect(page.locator(".ide-status-problems")).toContainText("⊗ 0");
  // The docked parts have their own bars: no tab strip, no close or maximize.
  await expect(page.locator(".panel.docked")).toHaveCount(3);
  await expect(page.locator(".panel.docked .panel-header")).toHaveCount(0);
  await expect(page.locator(".project-header")).toHaveText(/Explorer/);
  const bottom = (await page.locator(".ide-status").boundingBox())!;
  const area = (await page.locator(".workspace-area").boundingBox())!;
  expect(bottom.height).toBeLessThan(30);
  expect(bottom.x).toBeLessThan(area.x + 2);
  expect(bottom.y + bottom.height).toBeGreaterThan(area.y + area.height - 2);
  // Minimized, the bottom panel keeps its bar and the sidebar its activity bar.
  await page.getByRole("button", { name: "Minimize panel" }).click();
  await expect(page.locator(".ide-panel")).toHaveCSS("height", "30px");
  await page.getByRole("button", { name: "Minimize sidebar" }).click();
  expect((await page.locator(".project").boundingBox())!.width).toBe(40);
  await expect(page.locator(".project-main")).toHaveCount(0);
  await page.getByRole("tab", { name: "Search" }).click();
  await expect(page.locator(".project-header")).toHaveText(/Search/);
  // The shown view's icon minimizes again; another view's restores.
  await page.getByRole("tab", { name: "Search" }).click();
  await expect(page.locator(".project-main")).toHaveCount(0);
  await page.getByRole("tab", { name: "Explorer" }).click();
  await page.getByRole("tab", { name: "Terminal" }).click();
  await expect(page.locator(".ide-panel .terminal-wrapper")).toBeVisible();
  // Outside the desktop app the shell cannot start; the panel offers a new one.
  await expect(
    page.getByRole("button", { name: "Restart Terminal" }),
  ).toBeVisible();
  // More terminals, as in VS Code: listed beside the shown one, each can be ended there.
  const terminals = page.getByRole("list", { name: "Terminals" });
  await expect(terminals.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "New Terminal", exact: true }).click();
  await expect(terminals.getByRole("listitem")).toHaveCount(2);
  await expect(terminals.locator("[aria-current=true]")).toContainText("2:");
  await terminals.getByRole("button", { name: /^1:/ }).click();
  await expect(terminals.locator("[aria-current=true]")).toContainText("1:");
  // Split shows a second shell beside the first, in the same group.
  await terminals.getByRole("button", { name: "Split terminal 1" }).click();
  await expect(page.locator(".ide-panel .terminal-wrapper")).toHaveCount(2);
  await expect(terminals.getByRole("listitem")).toHaveCount(3);
  await expect(terminals.locator("[aria-current=true]")).toContainText("2:");
  await terminals.getByRole("button", { name: "Kill terminal 2" }).click();
  await expect(page.locator(".ide-panel .terminal-wrapper")).toHaveCount(1);
  await terminals.getByRole("button", { name: "Kill terminal 1" }).click();
  await expect(terminals.getByRole("listitem")).toHaveCount(1);
  await expect(page.locator(".ide-panel .terminal-wrapper")).toHaveCount(1);
  await page.getByRole("tab", { name: "Problems" }).click();
  await expect(page.locator(".problems")).toBeVisible();
  // Closing any part closes the whole IDE; the last one takes its code editors along.
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Close IDE" }).click();
  await expect(page.locator(".panel.docked")).toHaveCount(0);
  await expect(page.locator(".code-editor")).toHaveCount(0);
  // Without an IDE the command control no longer names its project.
  await expect(
    page.getByRole("button", { name: "Open command palette" }),
  ).toHaveText("Command Palette");
  await expect(page).toHaveTitle("Mozaik");
});

test("a second IDE opens right of the whole first one, and a third is refused", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  const first = await page.locator(".code-editor").first().boundingBox();
  const sidebar = await tree(page).boundingBox();
  const addIde = async () => {
    await page.keyboard.press("Control+Shift+Quote");
    await page.getByRole("combobox", { name: "Search tools" }).fill("ide");
    await page.keyboard.press("Enter");
  };
  // Focus in the first IDE's code area does not matter: the window splits as a whole.
  await page.locator(".code-editor").first().click();
  await addIde();
  const open = page.getByRole("button", { name: "Open Folder…" });
  await expect(open).toBeVisible();
  const second = await open.boundingBox();
  const firstNow = await page.locator(".code-editor").first().boundingBox();
  expect(second!.x).toBeGreaterThan(firstNow!.x + firstNow!.width);
  expect(firstNow!.width).toBeLessThan(first!.width);
  // The first sidebar keeps its width in its half.
  const sidebarNow = await tree(page).boundingBox();
  expect(Math.abs(sidebarNow!.width - sidebar!.width)).toBeLessThan(24);
  // Each IDE has its own status bar under it.
  await expect(page.locator(".ide-status")).toHaveCount(2);
  await addIde();
  await expect(page.getByText(/at most 2 IDEs/)).toBeVisible();
  await expect(page.locator(".ide-status")).toHaveCount(2);
  // Ctrl+Shift+C in the first IDE's code closes that IDE whole, its code editors too.
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await page.locator(".code-editor").first().click();
  await page.keyboard.press("Control+Shift+C");
  await page
    .getByRole("dialog", { name: "Close IDE" })
    .getByRole("button", { name: "Close IDE" })
    .click();
  await expect(page.locator(".ide-status")).toHaveCount(1);
  await expect(tree(page)).toHaveCount(0);
  await expect(page.locator(".code-editor")).toHaveCount(1);
  // What stays is the second IDE, now over the whole window.
  await expect(open).toBeVisible();
  // The last IDE, closed from its code, leaves nothing behind.
  await page.locator(".code-editor").click();
  await page.keyboard.press("Control+Shift+C");
  await page
    .getByRole("dialog", { name: "Close IDE" })
    .getByRole("button", { name: "Close IDE" })
    .click();
  await expect(page.locator("[data-panel]")).toHaveCount(0);
});

test("with two IDEs a file opens among the code editors of the IDE that holds it", async ({
  page,
}) => {
  await start(page, { recent: true });
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    fake.folders.add("/work");
    fake.folders.add("/work/other");
    fake.write("/work/other/other.cpp", "int other;\n");
  });
  const palette = page.getByRole("combobox", { name: "Type a command" });
  const options = page.getByRole("listbox").getByRole("option");
  const add = async (option: number) => {
    await page.keyboard.press("Control+Shift+p");
    await palette.fill(">Add to Workspace: IDE");
    await page.keyboard.press("Enter");
    await options.nth(option).click();
  };
  await add(2);
  await expect(tree(page).getByRole("treeitem", { name: /src/ })).toBeVisible();
  await add(3);
  const trees = page.getByRole("tree", { name: "Project files" });
  await expect(trees).toHaveCount(2);
  const second = trees.nth(1);
  const sidebarX = async () => (await second.boundingBox())!.x;
  // A file of the second IDE, focused last…
  await second.getByRole("treeitem", { name: /^other\.cpp/ }).click();
  await expect(code(page, "other.cpp")).toBeVisible();
  expect((await code(page, "other.cpp").boundingBox())!.x).toBeGreaterThan(
    await sidebarX(),
  );
  // …does not draw a file of the first IDE's Explorer into the second IDE.
  const first = trees.first();
  await first.getByRole("treeitem", { name: /^src/ }).click();
  await first.getByRole("treeitem", { name: /^main\.cpp/ }).click();
  await expect(code(page, "main.cpp")).toBeVisible();
  expect((await code(page, "main.cpp").boundingBox())!.x).toBeLessThan(
    await sidebarX(),
  );
  await expect(code(page, "other.cpp")).toBeVisible();
});

test("Add to Workspace: IDE offers Empty Project, then the folders opened last", async ({
  page,
}) => {
  await start(page, { recent: true });
  const palette = page.getByRole("combobox", { name: "Type a command" });
  const add = async () => {
    await page.keyboard.press("Control+Shift+p");
    await palette.fill(">Add to Workspace: IDE");
    await page.keyboard.press("Enter");
  };
  await add();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(4);
  // Browse… types a folder in the palette; Empty Project; then the recent folders.
  await expect(options.nth(0)).toContainText("Browse…");
  await expect(options.nth(1)).toContainText("Empty Project");
  await expect(options.nth(2)).toContainText("proj");
  await expect(options.nth(3)).toContainText("other");
  await expect(options.nth(3)).toContainText("/work/other");
  // A recent folder opens at once.
  await options.nth(2).click();
  await expect(tree(page).getByRole("treeitem", { name: /src/ })).toBeVisible();
  await expect(page.locator(".project-root")).toHaveText(/proj$/);

  // Empty Project stays empty, even as the window's first IDE.
  await start(page, { recent: true });
  await add();
  await expect(options.nth(1)).toContainText("Empty Project");
  await options.nth(1).click();
  await expect(
    page.getByRole("button", { name: "Open Folder…" }),
  ).toBeVisible();
  await expect(tree(page)).toHaveCount(0);
});

test("Browse… types a project folder in the palette, Tab completing its names", async ({
  page,
}) => {
  await start(page, { recent: true });
  await page.evaluate(() => {
    const fake = (window as any).__ide;
    fake.folders.add("/work");
    fake.folders.add("/work/other");
    fake.folders.add("/work/notes");
  });
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">Add to Workspace: IDE");
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: /Browse…/ }).click();
  const browser = page.getByRole("dialog", { name: "Open Project" });
  const path = browser.getByRole("combobox");
  await path.fill("/wo");
  await expect(browser.getByRole("option", { name: /^work/ })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(path).toHaveValue("/work/");
  // Only folders are listed, filtered by what was typed.
  await expect(browser.getByRole("option", { name: /^notes/ })).toBeVisible();
  await page.keyboard.type("oth");
  await expect(browser.getByRole("option", { name: /^notes/ })).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(path).toHaveValue("/work/other/");
  // Enter on the first entry opens the folder typed.
  await expect(
    browser.getByRole("option", { name: /^Open other/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator(".project-root")).toHaveText(/other$/);
});

test("an IDE added with Ctrl+Shift+Enter opens its project in a new window", async ({
  page,
}) => {
  await start(page, { recent: true });
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { windowBackend } = await import(loaded("/src/services/windows.ts"));
    const opened: (string | null)[] = [];
    (window as any).__windows = opened;
    windowBackend.open = async (ide: string | null = null) => {
      opened.push(ide);
    };
  });
  const palette = page.getByRole("combobox", { name: "Type a command" });
  const options = page.getByRole("listbox").getByRole("option");
  await page.keyboard.press("Control+Shift+p");
  await palette.fill(">Add to Workspace: IDE");
  await page.keyboard.press("Enter");
  await options.nth(2).click();
  await expect(page.locator(".project-root")).toHaveText(/proj$/);
  const sidebars = page.locator(".project");
  await expect(sidebars).toHaveCount(1);
  // Ctrl+Shift+Enter: the chosen folder opens in a window of its own, not here.
  await page.keyboard.press("Control+Shift+p");
  await palette.fill(">Add to Workspace: IDE");
  await page.keyboard.press("Control+Shift+Enter");
  await expect(options.nth(0)).toContainText("Browse…");
  await expect(options.nth(2)).toContainText("/work/other");
  await options.nth(2).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__windows))
    .toEqual(["/work/other"]);
  await expect(sidebars).toHaveCount(1);
});

test("the first IDE reopens the last folder; Source Control lists changes", async ({
  page,
}) => {
  await start(page, { recent: true });
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("ide");
  await page.keyboard.press("Enter");
  await expect(tree(page).getByRole("treeitem", { name: /src/ })).toBeVisible();
  await expect(page.locator(".project-root")).toHaveText(/proj$/);
  // What Git ignores is dimmed.
  await expect(
    tree(page).getByRole("treeitem", { name: /^build/ }),
  ).toHaveClass(/git-ignored/);
  await expect(
    tree(page).getByRole("treeitem", { name: /^src/ }),
  ).not.toHaveClass(/git-ignored/);
  // Changed files color their folders too.
  await expect(tree(page).getByRole("treeitem", { name: /^src/ })).toHaveClass(
    /git-M/,
  );
  // The activity bar counts the changes.
  const scm = page.getByRole("tab", { name: "Source Control" });
  await expect(scm.locator(".activity-badge")).toHaveText("2");
  await scm.click();
  const changes = page.getByRole("list", { name: "Changes", exact: true });
  await expect(changes.locator(".project-row")).toHaveCount(2);
  // A change opens as a tab among the code editors.
  await changes.getByRole("button", { name: /^main\.cpp/ }).click();
  await expect(
    page.getByRole("textbox", { name: "Staged version" }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "main.cpp (changes)" }),
  ).toBeVisible();
  // An untracked file has nothing to compare with: it opens, replacing the empty editor.
  await changes.getByRole("button", { name: /^README/ }).click();
  // Markdown opens as its preview.
  await expect(page.getByRole("tab", { name: "README.md" })).toBeVisible();
  await expect(page.locator(".md-preview")).toBeVisible();
  await expect(page.getByRole("tab", { name: /Untitled/ })).toHaveCount(0);
  // Code and comparison tabs share one panel.
  const codePanel = page.locator("[data-panel]", {
    has: page.getByRole("tab", { name: "README.md" }),
  });
  await expect(
    codePanel.getByRole("tab", { name: "main.cpp (changes)" }),
  ).toBeVisible();

  // A row's buttons show while it is hovered, so the folder sits against the status letter.
  const rowAction = async (name: string) => {
    await page
      .locator(".scm-row", {
        has: page.getByRole("button", { name, includeHidden: true }),
      })
      .hover();
    await page.getByRole("button", { name }).click();
  };
  // Stage moves a change to Staged Changes; unstage moves it back.
  await rowAction("Stage main.cpp");
  const staged = page.getByRole("list", { name: "Staged Changes" });
  await expect(staged.locator(".project-row")).toHaveText([/main\.cpp/]);
  await expect(changes.locator(".project-row")).toHaveText([/README/]);
  await rowAction("Unstage main.cpp");
  await expect(staged).toHaveCount(0);
  await page.getByRole("button", { name: "Stage All Changes" }).click();
  await expect(staged.locator(".project-row")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Unstage All Staged Changes" })
    .click();
  // Discard asks first; an untracked file goes to the Trash.
  await rowAction("Discard main.cpp");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(changes.locator(".project-row")).toHaveCount(2);
  await rowAction("Discard main.cpp");
  await expect(
    page.getByRole("dialog", { name: "Discard changes" }),
  ).toContainText("not staged are lost");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(changes.locator(".project-row")).toHaveText([/README/]);
  await expect(scm.locator(".activity-badge")).toHaveText("1");
});

test("IDE features turned off in Settings leave the sidebar, status bar, panel and palette", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  const views = page.getByRole("tablist", { name: "Project views" });
  await expect(
    views.getByRole("tab", { name: "Source Control" }),
  ).toBeVisible();
  await expect(page.locator(".ide-status-branch")).toHaveText("main");
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "IDE" }).click();
  await settings
    .getByRole("checkbox", { name: "Source Control (Git)" })
    .uncheck();
  await settings.getByRole("checkbox", { name: "CMake" }).uncheck();
  // Testing needs CMake; Run and Debug CMake or Cargo.
  await expect(
    settings.getByRole("checkbox", { name: "Testing (CTest)" }),
  ).toBeDisabled();
  await expect(
    settings.getByRole("checkbox", { name: "Run and Debug" }),
  ).toBeEnabled();
  await settings
    .getByRole("checkbox", { name: "Cargo", exact: true })
    .uncheck();
  await expect(
    settings.getByRole("checkbox", { name: "Run and Debug" }),
  ).toBeDisabled();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(settings).toBeHidden();

  for (const name of ["Source Control", "Run and Debug", "Testing"])
    await expect(views.getByRole("tab", { name })).toHaveCount(0);
  await expect(views.getByRole("tab", { name: "Explorer" })).toBeVisible();
  await expect(page.locator(".ide-status-branch")).toHaveCount(0);
  await expect(page.locator(".ide-status-cmake")).toHaveCount(0);
  await expect(
    page.locator(".ide-panel").getByRole("tab", { name: "Debug Console" }),
  ).toHaveCount(0);
  await expect(page.locator(".cm-breakpoint-gutter")).toBeHidden();
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">debug: start");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await expect(
    palette.getByRole("option", { name: /Debug: Start/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Turned on again, they come back.
  await page.keyboard.press("Control+Shift+Comma");
  await settings.getByRole("tab", { name: "IDE" }).click();
  await settings
    .getByRole("checkbox", { name: "Source Control (Git)" })
    .check();
  await settings.getByRole("checkbox", { name: "CMake" }).check();
  await settings.getByRole("checkbox", { name: "Cargo", exact: true }).check();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(
    views.getByRole("tab", { name: "Source Control" }),
  ).toBeVisible();
  await expect(views.getByRole("tab", { name: "Run and Debug" })).toBeVisible();
  await expect(page.locator(".ide-status-branch")).toHaveText("main");
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">debug: start");
  await expect(
    palette.getByRole("option", { name: /Debug: Start/ }).first(),
  ).toBeVisible();
});

test("the IDE keeps its code editor; Ctrl+Shift+C closes the whole IDE after asking", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  // Closing the last code tab leaves an empty code area, without a tab.
  await page.getByRole("button", { name: "Close main.cpp" }).click();
  const empty = page.locator(".code-empty");
  const code = page.locator(".panel", { has: empty });
  await expect(empty).toContainText("double-click the tab bar");
  await expect(code.getByRole("tab")).toHaveCount(0);
  // A double click on its tab bar adds a new file there, as in the Text Editor.
  await code.locator(".panel-header").dblclick({ position: { x: 120, y: 10 } });
  const untitled = page.getByRole("tab", { name: "Untitled" });
  await expect(untitled).toBeVisible();
  await expect(empty).toHaveCount(0);
  await page.getByRole("button", { name: "Close Untitled" }).click();
  await expect(empty).toBeVisible();
  await expect(untitled).toHaveCount(0);
  await empty.click();
  await page.keyboard.press("Control+Shift+C");
  await expect(page.getByRole("dialog", { name: "Close IDE" })).toContainText(
    "and its code editors",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(tree(page)).toBeVisible();
  await empty.click();
  await page.keyboard.press("Control+Shift+C");
  await page.getByRole("button", { name: "Close IDE" }).click();
  await expect(tree(page)).toHaveCount(0);
  await expect(empty).toHaveCount(0);
  await expect(page.locator(".panel")).toHaveCount(0);
});

test("the activity bar's gear opens IDE settings and file icon themes preview from the palette", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await page.getByRole("button", { name: "IDE Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await expect(settings.getByRole("tab", { name: "IDE" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    settings.getByRole("combobox", { name: "File icon theme" }),
  ).toHaveValue("seti");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // Seti draws no folder icons; the theme under the cursor shows at once.
  const folder = tree(page).getByRole("treeitem", { name: /^src/ });
  await expect(folder.locator("svg.entry-icon")).toHaveCount(0);
  const openPicker = async () => {
    await page.keyboard.press("Control+Shift+p");
    await page
      .getByRole("combobox", { name: "Type a command" })
      .fill(">file icon theme");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("dialog", { name: "Select File Icon Theme" }),
    ).toBeVisible();
  };
  await openPicker();
  await page.keyboard.press("ArrowDown");
  await expect(folder.locator("svg.entry-icon")).toHaveCount(1);
  // Escape puts the saved theme back.
  await page.keyboard.press("Escape");
  await expect(folder.locator("svg.entry-icon")).toHaveCount(0);
  await openPicker();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(folder.locator("svg.entry-icon")).toHaveCount(1);
  await page.screenshot({ path: "test-results/ide-icons.png" });
});

test("IDE zoom scales the whole IDE, as in VS Code", async ({ page }) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  const measure = () =>
    page.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const font = (selector: string) =>
        parseFloat(
          getComputedStyle(document.querySelector(selector)!).fontSize,
        );
      return {
        code: font(".code-editor .cm-editor"),
        row: font('.project [role="treeitem"]'),
        tab: font('.panel[data-plugin="code"] .tabs [role="tab"]'),
        status: font(".ide-status"),
        statusHeight: box(".ide-status").height,
        activity: box(".project-activity").width,
        bar: box(".ide-panel .ide-bar").height,
      };
    });
  const before = await measure();
  const zoom = async (command: string) => {
    await page.keyboard.press("Control+Shift+p");
    await page.getByRole("combobox", { name: "Type a command" }).fill(command);
    await page.keyboard.press("Enter");
  };
  for (let i = 0; i < 4; i++) {
    await zoom(">IDE: Zoom In");
    await expect
      .poll(async () => (await measure()).code)
      .toBe(before.code + i + 1);
  }
  const after = await measure();
  // 17px of 13px: everything grows by the same factor, docked bars with it.
  const factor = after.code / before.code;
  for (const key of ["row", "tab", "status", "activity", "bar"] as const)
    expect(after[key] / before[key]).toBeCloseTo(factor, 1);
  expect(after.statusHeight).toBeGreaterThan(before.statusHeight + 4);
  await page.screenshot({ path: "test-results/ide-zoom.png" });
  await zoom(">IDE: Reset Zoom");
  await expect.poll(async () => (await measure()).code).toBe(before.code);
  expect((await measure()).activity).toBe(before.activity);
});

test("a drawing opened from the Explorer follows the IDE's size among its code editors", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { drawingsBackend } = await import(
      loaded("/src/services/drawings.ts")
    );
    const disk = (window as any).__ide.disk;
    const text = JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "test",
      elements: [],
      appState: {},
      files: {},
    });
    disk.set("/proj/plan.excalidraw", { text, revision: "p1" });
    const file = (path: string) => ({
      path,
      name: path.split("/").pop(),
      text: disk.get(path).text,
      revision: disk.get(path).revision,
      bom: false,
      ending: "lf",
    });
    drawingsBackend.open = async (path: string) => ({
      kind: "opened",
      file: file(path),
    });
    drawingsBackend.read = async (path: string) => file(path);
    drawingsBackend.check = async () => null;
    drawingsBackend.setOpen = async () => {};
    drawingsBackend.takePending = async () => [];
  });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Control+Shift+p");
    await page
      .getByRole("combobox", { name: "Type a command" })
      .fill(">IDE: Zoom In");
    await page.keyboard.press("Enter");
  }
  const size = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  await expect
    .poll(() => size('.panel[data-plugin="code"] .tabs [role="tab"]'))
    .toBeGreaterThan(14);
  const codeTab = await size('.panel[data-plugin="code"] .tabs [role="tab"]');
  await tree(page)
    .getByRole("treeitem", { name: /^plan.excalidraw/ })
    .dblclick();
  const drawing = page.locator('.panel[data-plugin="excalidraw"]');
  await expect(drawing).toHaveAttribute("data-ide", "true");
  // Its tab and status bar have the size of the code tabs' beside it, not the default.
  expect(
    await size('.panel[data-plugin="excalidraw"] .tabs [role="tab"]'),
  ).toBe(codeTab);
  expect(
    await size('.panel[data-plugin="excalidraw"] .editor-status'),
  ).toBeGreaterThan(11);
});

test("a window with another module refuses the IDE", async ({ page }) => {
  await start(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("file man");
  await page.keyboard.press("Enter");
  await expect(
    page.locator('.panel[data-plugin="file-manager"]'),
  ).toBeVisible();
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("ide");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("alert").filter({ hasText: "takes a window of its own" }),
  ).toBeVisible();
  await expect(page.locator('.panel[data-plugin="ide"]')).toHaveCount(0);
});

test("with an IDE open other modules take a new window and new files are code tabs", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">Add to Workspace: Text Editor");
  await page.keyboard.press("Enter");
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "in a new window with Ctrl+Shift+Enter" }),
  ).toBeVisible();
  await expect(page.locator('.panel[data-plugin="text-editor"]')).toHaveCount(
    0,
  );
  // Ctrl+N is a new code file, in the code area, wherever the focus is.
  await page.keyboard.press("Control+n");
  await expect(
    page.getByRole("textbox", { name: /^Code Untitled/ }),
  ).toBeVisible();
  await expect(page.locator('.panel[data-plugin="text-editor"]')).toHaveCount(
    0,
  );
});

test("the Explorer opens every file as a tab: an image to look at, other binaries as a note", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { drawingsBackend } = await import(
      loaded("/src/services/drawings.ts")
    );
    // A red 2×1 SVG, as the bytes Rust would answer with.
    drawingsBackend.readImage = async () =>
      new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>',
      ).buffer;
    const fs = (await import(loaded("/src/services/filesystem.ts"))).fileSystem;
    (window as any).__opened = [];
    fs.open = async (path: string) => (window as any).__opened.push(path);
    const disk = (window as any).__ide.disk;
    disk.set("/proj/logo.svg", { text: "", revision: "r" });
    disk.set("/proj/manual.pdf", { text: "", revision: "r" });
  });
  await openProject(page);
  await openFile(page, "src", "main.cpp");

  await tree(page)
    .getByRole("treeitem", { name: /^logo.svg/ })
    .click();
  await expect(page.getByRole("tab", { name: "logo.svg" })).toBeVisible();
  const image = page.locator(".file-tab-image");
  await expect(image).toBeVisible();
  await expect(page.locator(".file-tab .code-status")).toContainText(
    "200 × 100",
  );
  // It joined the code panel, beside the code tab.
  await expect(page.getByRole("tab", { name: "main.cpp" })).toBeVisible();
  // It zooms like a diagram.
  const before = (await image.boundingBox())!;
  await image.hover();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -200);
  await page.keyboard.up("Control");
  await expect
    .poll(async () => (await image.boundingBox())!.width)
    .toBeGreaterThan(before.width);

  await tree(page)
    .getByRole("treeitem", { name: /^manual.pdf/ })
    .click();
  await expect(page.getByRole("tab", { name: "manual.pdf" })).toBeVisible();
  await page
    .getByRole("button", { name: "Open in Default Application" })
    .click();
  expect(await page.evaluate(() => (window as any).__opened)).toEqual([
    "/proj/manual.pdf",
  ]);
  // One tab per file.
  await tree(page)
    .getByRole("treeitem", { name: /^logo.svg/ })
    .click();
  await expect(page.getByRole("tab", { name: "logo.svg" })).toHaveCount(1);
});

test("splitting a code file shows it twice as editor groups, as in VS Code", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  const views = page.getByRole("textbox", { name: "Code main.cpp" });
  await page.getByRole("tab", { name: "main.cpp" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split Right" }).click();
  await expect(views).toHaveCount(2);
  const left = (await views.nth(0).boundingBox())!,
    right = (await views.nth(1).boundingBox())!;
  expect(left.x).toBeLessThan(right.x);
  // The groups are one code area over the bottom panel, divided by a line.
  await expect(page.locator(".split.group")).toHaveCount(1);
  const bottom = (await page.locator(".ide-panel").boundingBox())!;
  expect(bottom.y).toBeGreaterThan(left.y);
  expect(bottom.x + bottom.width).toBeGreaterThan(right.x);

  // Typing in one shows in the other, and both tabs read unsaved.
  await views.nth(1).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// both\n");
  await expect(views.nth(0)).toContainText("// both");
  await expect(page.getByRole("tab", { name: "main.cpp •" })).toHaveCount(2);

  // A third group, down; Ctrl+1 goes back to the first.
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">View: Split Editor Down");
  await page.keyboard.press("Enter");
  await expect(views).toHaveCount(3);
  await page.screenshot({ path: "test-results/ide-groups.png" });
  await page.keyboard.press("Control+1");
  await expect(views.nth(0)).toBeFocused();

  // Closing the file's own tab keeps it open in the other views and asks nothing.
  await page
    .getByRole("tab", { name: "main.cpp •" })
    .first()
    .click({ button: "middle" });
  await expect(views).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Discard" })).toHaveCount(0);
  await expect(views.nth(0)).toContainText("// both");
  await page
    .getByRole("tab", { name: "main.cpp •" })
    .first()
    .click({ button: "middle" });
  await expect(views).toHaveCount(1);

  // The last view asks; then the code area is empty again.
  await page
    .getByRole("tab", { name: "main.cpp •" })
    .click({ button: "middle" });
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(views).toHaveCount(0);
  await expect(page.locator(".code-empty")).toHaveCount(1);
});

test("a tab dropped at a code panel's edge makes an editor group; the last tab of a group closes it", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await tree(page)
    .getByRole("treeitem", { name: /^util.cpp/ })
    .click();
  await expect(code(page, "util.cpp")).toBeVisible();
  const drag = async (name: string, x: number, y: number) => {
    const tab = (await page.getByRole("tab", { name }).boundingBox())!;
    await page.mouse.move(tab.x + 10, tab.y + 10);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.up();
  };
  const area = (await code(page, "util.cpp").boundingBox())!;
  await drag("util.cpp", area.x + area.width - 10, area.y + area.height / 2);
  await expect(code(page, "main.cpp")).toBeVisible();
  await expect(code(page, "util.cpp")).toBeVisible();
  await expect(page.locator(".split.group")).toHaveCount(1);
  // Moved back with the command, the emptied group goes.
  await code(page, "util.cpp").click();
  await page.keyboard.press("Control+Alt+ArrowLeft");
  await expect(page.locator(".split.group")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "util.cpp" })).toBeVisible();
  // Nothing splits a docked tool.
  const count = await page.locator(".panel").count();
  const side = (await page.locator(".project").boundingBox())!;
  await drag("util.cpp", side.x + 4, side.y + side.height / 2);
  await expect(page.locator(".panel")).toHaveCount(count);
});

test("Claude Code, Codex and OpenCode open one panel of sessions that minimizes out of the layout", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  const agent = page.locator('.panel[data-plugin="ide-agent"]');
  const claude = page.getByRole("button", { name: "Open Claude Code" });
  const codex = page.getByRole("button", { name: "Open Codex" });
  const sessions = agent.getByRole("tab");
  await expect(agent).toHaveCount(0);
  await expect(claude.locator(".agent-count")).toHaveCount(0);

  // The first press opens the panel beside the code, above the bottom panel.
  await claude.click();
  await expect(agent).toHaveCount(1);
  await expect(sessions).toHaveText(["Session 1"]);
  const area = (await code(page, "main.cpp").boundingBox())!;
  const box = (await agent.boundingBox())!;
  expect(box.x).toBeGreaterThan(area.x);
  const bottom = (await page.locator(".ide-panel").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bottom.y);
  // The session runs the agent in the project's folder.
  const running = () =>
    page.evaluate(async () => {
      const loaded = (path: string) =>
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path;
      const { agentPanelOf } = await import(
        loaded("/src/plugins/ide/agents.ts")
      );
      const { hasSession, getSession } = await import(
        loaded("/src/terminal-core/sessions.ts")
      );
      const { allProjects } = await import(
        loaded("/src/plugins/ide/project/projects.ts")
      );
      const panel = agentPanelOf(allProjects()[0].id);
      return (panel?.sessions ?? []).map((s: { id: string }) =>
        hasSession(s.id)
          ? {
              id: s.id,
              agent: getSession(s.id).agent,
              directory: getSession(s.id).directory,
            }
          : null,
      );
    });
  const first = (await running())[0];
  expect(first).toMatchObject({ agent: "claude", directory: "/proj" });

  // The icons moved onto the panel, with the count at their lower right.
  await expect(claude).toHaveCount(0);
  await expect(codex).toHaveCount(0);
  const newClaude = agent.getByRole("button", {
    name: "New Claude Code Session",
  });
  await expect(newClaude.locator(".agent-count")).toHaveText("1");

  // Another press on the agent shown adds a session as a tab.
  await newClaude.click();
  await expect(sessions).toHaveText(["Session 1", "Session 2"]);
  await expect(sessions.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(newClaude.locator(".agent-count")).toHaveText("2");
  await page.screenshot({ path: "test-results/ide-agents.png" });

  // The other icon shows that agent, starting its first session, and then its tabs.
  await agent.getByRole("button", { name: "Show Codex" }).click();
  await expect(sessions).toHaveText(["Session 1"]);
  await agent.getByRole("button", { name: "Show Claude Code" }).click();
  await expect(sessions).toHaveText(["Session 1", "Session 2"]);
  await expect(sessions.nth(1)).toHaveAttribute("aria-selected", "true");
  await sessions.nth(0).click();
  await expect(sessions.nth(0)).toHaveAttribute("aria-selected", "true");

  // Minimized, nothing of the panel is left, the width of the code returns, the icons return
  // with their counts, and the sessions go on.
  const shared = (await agent.boundingBox())!.width;
  await agent.getByRole("button", { name: "Minimize agents" }).click();
  await expect(agent).toHaveCount(0);
  await expect(claude.locator(".agent-count")).toHaveText("2");
  await expect(codex.locator(".agent-count")).toHaveText("1");
  expect((await code(page, "main.cpp").boundingBox())!.width).toBeGreaterThan(
    area.width,
  );
  const before = await running();
  expect(before).toHaveLength(3);
  expect(before.every(Boolean)).toBe(true);

  // The same panel returns, as wide as it was, on the same sessions.
  await claude.click();
  await expect(agent).toHaveCount(1);
  await expect(sessions).toHaveText(["Session 1", "Session 2"]);
  await expect(sessions.nth(0)).toHaveAttribute("aria-selected", "true");
  expect(await running()).toEqual(before);
  expect(
    Math.abs((await agent.boundingBox())!.width - shared),
  ).toBeLessThanOrEqual(2);

  // A session's tab takes a name from its menu, as a terminal's tab, and keeps it when minimized.
  await sessions.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const naming = agent.getByRole("textbox", { name: "Session name" });
  await expect(naming).toBeFocused();
  await naming.fill("Refactor");
  await page.keyboard.press("Enter");
  await expect(sessions).toHaveText(["Session 1", "Refactor"]);
  await agent.getByRole("button", { name: "Minimize agents" }).click();
  await claude.click();
  await expect(sessions).toHaveText(["Session 1", "Refactor"]);
  await sessions.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await naming.fill("Dropped");
  await page.keyboard.press("Escape");
  await expect(sessions).toHaveText(["Session 1", "Refactor"]);

  // The palette: a toggle minimizes the agent shown, and New adds a session.
  const command = async (name: string) => {
    await page.keyboard.press("Control+Shift+p");
    await page
      .getByRole("combobox", { name: "Type a command" })
      .fill(`>${name}`);
    await page.keyboard.press("Enter");
  };
  await command("IDE: Toggle Claude Code");
  await expect(agent).toHaveCount(0);
  await command("IDE: New Codex Session");
  await expect(sessions).toHaveText(["Session 1", "Session 2"]);

  // Close Panel only minimizes it; nothing ends.
  await agent.getByRole("tab", { name: "Session 2" }).click();
  await page.keyboard.press("Control+Shift+c");
  await expect(agent).toHaveCount(0);
  expect(await running()).toHaveLength(4);

  // A session's own close ends it; the agent's last hands the panel to the other agent, and the
  // last one of all minimizes it.
  await codex.click();
  await agent.getByRole("button", { name: "Close Codex 2" }).click();
  await agent.getByRole("button", { name: "Close Codex 1" }).click();
  await expect(sessions).toHaveText(["Session 1", "Refactor"]);
  await agent.getByRole("button", { name: "Close Refactor" }).click();
  await agent.getByRole("button", { name: "Close Claude Code 1" }).click();
  await expect(agent).toHaveCount(0);
  await expect(claude.locator(".agent-count")).toHaveCount(0);
  expect(await running()).toEqual([]);

  // OpenCode runs the same way, in the project's folder.
  await page.getByRole("button", { name: "Open OpenCode" }).click();
  await expect(sessions).toHaveText(["Session 1"]);
  await expect
    .poll(async () => (await running())[0])
    .toMatchObject({ agent: "opencode", directory: "/proj" });
  await agent.getByRole("button", { name: "Close OpenCode 1" }).click();
  await expect(agent).toHaveCount(0);

  // Closing the IDE ends the sessions of a minimized panel too.
  await claude.click();
  await page.getByRole("button", { name: "Minimize agents" }).click();
  const left = (await running())[0].id as string;
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Close IDE" }).click();
  await expect(page.locator(".project")).toHaveCount(0);
  const stays = await page.evaluate(async (id) => {
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find(
          (u) => new URL(u).pathname === "/src/terminal-core/sessions.ts",
        ) ?? "/src/terminal-core/sessions.ts";
    return (await import(url)).hasSession(id);
  }, left);
  expect(stays).toBe(false);
});

test("Ctrl+Shift+C in a split code file closes the whole IDE", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  const views = page.getByRole("textbox", { name: "Code main.cpp" });
  await page.getByRole("tab", { name: "main.cpp" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split Right" }).click();
  await expect(views).toHaveCount(2);
  await views.nth(1).click();
  await page.keyboard.press("Control+Shift+C");
  await page
    .getByRole("dialog", { name: "Close IDE" })
    .getByRole("button", { name: "Close IDE" })
    .click();
  await expect(page.locator("[data-panel]")).toHaveCount(0);
});

test("the Explorer menu reveals a folder in a floating File Manager and opens a terminal there", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await tree(page).getByRole("treeitem", { name: /^src/ }).click();
  const main = tree(page).getByRole("treeitem", { name: /^main.cpp/ });
  // A file reveals its folder.
  await main.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reveal in File Manager" }).click();
  const manager = page.locator('.panel.floating[data-plugin="file-manager"]');
  await expect(manager).toHaveCount(1);
  await expect(
    manager
      .getByRole("listbox", { name: "Folder contents" })
      .getByText("main.cpp"),
  ).toBeVisible();
  // A folder opens a new IDE terminal in itself.
  await tree(page)
    .getByRole("treeitem", { name: /^src/ })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Open in Integrated Terminal" })
    .click();
  const directories = () =>
    page.evaluate(async () => {
      const loaded = (path: string) =>
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path;
      const { panelsOf, terminalsOf } = await import(
        loaded("/src/plugins/ide/panels.ts")
      );
      const { getSession } = await import(
        loaded("/src/terminal-core/sessions.ts")
      );
      const { allProjects } = await import(
        loaded("/src/plugins/ide/project/projects.ts")
      );
      return panelsOf(allProjects()[0].id).flatMap(
        (p: { view: string; groups: string[][] }) =>
          terminalsOf(p).map((t: string) => [p.view, getSession(t).directory]),
      );
    });
  await expect.poll(directories).toEqual([["terminal", "/proj/src"]]);
});
