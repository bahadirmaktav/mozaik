import { test, expect } from "@playwright/test";
import { closeSettings } from "./settings";
import { add } from "./workspace-support";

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
    "Diagrams",
    "Calculator",
    "Agent",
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
  await themes.getByRole("radio", { name: /^Nord/ }).hover();
  await expect.poll(canvas).toBe("#242933");
  await settings.getByRole("tab", { name: "General" }).hover();
  await expect.poll(canvas).toBe(original);
  // The arrow keys choose, and the window shows the choice at once.
  await themes.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    themes.getByRole("radio", { checked: true }),
  ).toHaveAccessibleName(/^Catppuccin Mocha/);
  await expect.poll(canvas).toBe("#11111b");
  // Leaving without saving puts the saved theme back.
  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Unsaved settings" })
    .getByRole("button", { name: "Discard" })
    .click();
  await expect.poll(canvas).toBe(original);
});
