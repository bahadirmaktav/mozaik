import { test, expect } from "@playwright/test";
import { add, newFile } from "./workspace-support";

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
