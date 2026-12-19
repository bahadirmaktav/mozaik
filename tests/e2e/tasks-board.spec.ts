import { test, expect } from "@playwright/test";
import {
  installFakeBackend,
  openTasks,
  start,
  section,
  titles,
  fake,
} from "./tasks-support";

test("Tasks is a single panel with an empty state, quick add and default sections", async ({
  page,
}) => {
  await start(page);
  // Without tasks the four columns are already there.
  await expect(page.locator(".tasks-section")).toHaveCount(4);
  await expect(page.getByRole("button", { name: "+ Add Task" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add task to To Do" }).click();
  const input = page.getByRole("textbox", { name: "New task in To Do" });
  await input.press("Enter");
  expect((await fake(page)).tasks).toHaveLength(0);
  await input.fill("Write plan");
  await input.press("Enter");
  await expect(titles(page, "To Do")).toHaveText(["Write plan"]);
  // The quick add stays open for the next task, appended at the end.
  await page.getByRole("textbox", { name: "New task in To Do" }).fill("Review");
  await page.keyboard.press("Enter");
  await expect(titles(page, "To Do")).toHaveText(["Write plan", "Review"]);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("textbox", { name: "New task in To Do" }),
  ).toHaveCount(0);
  await expect(
    section(page, "To Do").locator(".task-priority").first(),
  ).toHaveAttribute("aria-label", "Priority: Medium");
  await expect(
    page.getByRole("button", { name: /^To Do \d+$/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("button", { name: /^In Progress \d+$/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("button", { name: /^In Review \d+$/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("button", { name: /^Done \d+$/ }),
  ).toHaveAttribute("aria-expanded", "false");

  // Opening Tasks again focuses the existing panel instead of adding one.
  await openTasks(page);
  await expect(page.locator(".tasks")).toHaveCount(1);
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await page.keyboard.press("Control+n");
  await expect(page.locator("[data-panel] [role=tab]")).toHaveCount(2);
  await openTasks(page);
  await expect(page.locator(".tasks")).toHaveCount(1);
  await expect(page.locator(".tasks")).toBeVisible();
});

test("labels filter the board and are added and removed in the details", async ({
  page,
}) => {
  await start(page, true);
  const picker = page.locator(".tasks-picker");
  await expect(picker).toHaveAccessibleName("Label: All Tasks");
  await picker.click();
  await expect(page.getByRole("menuitemcheckbox")).toHaveText([
    /All Tasks$/,
    "No Label",
    "Work",
  ]);
  await page.getByRole("menuitemcheckbox", { name: "Work" }).click();
  await expect(picker).toHaveAccessibleName("Label: Work");
  expect((await fake(page)).preferences.selection).toEqual({
    kind: "label",
    name: "Work",
  });
  await expect(titles(page, "To Do")).toHaveText(["Beta"]);
  // A task added while a label is shown gets it.
  await page.getByRole("button", { name: "Add task to To Do" }).click();
  await page.getByRole("textbox", { name: "New task in To Do" }).fill("Ship");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(titles(page, "To Do")).toHaveText(["Beta", "Ship"]);
  expect(
    (await fake(page)).tasks.find((t: any) => t.title === "Ship").labels,
  ).toEqual(["Work"]);

  await picker.click();
  await page.getByRole("menuitemcheckbox", { name: "No Label" }).click();
  await expect(titles(page, "To Do")).toHaveText(["Alpha", "Gamma"]);
  await picker.click();
  await page.getByRole("menuitemcheckbox", { name: "All Tasks" }).click();
  await expect(section(page, "To Do").locator(".task-label-name")).toHaveText([
    "Work",
    "Work",
  ]);

  await section(page, "To Do")
    .getByRole("button", { name: /^Alpha/ })
    .click();
  const add = page.getByRole("combobox", { name: "Add label" });
  await add.fill(" Home ");
  await add.press("Enter");
  await add.fill("Home");
  await add.press("Enter");
  await expect
    .poll(
      async () =>
        (await fake(page)).tasks.find((t: any) => t.id === "Alpha").labels,
    )
    .toEqual(["Home"]);
  await expect(
    section(page, "To Do").getByRole("button", {
      name: /^Alpha, Local, Medium, Home$/,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Remove label Home" }).click();
  await expect
    .poll(
      async () =>
        (await fake(page)).tasks.find((t: any) => t.id === "Alpha").labels,
    )
    .toEqual([]);
});

test("task details edit fields, render Markdown safely and confirm deletion", async ({
  page,
}) => {
  await start(page, true);
  await section(page, "To Do")
    .getByRole("button", { name: /^Alpha/ })
    .click();
  const title = page.getByRole("textbox", { name: "Task title" });
  await expect(title).toBeFocused();
  await title.fill("Alpha renamed");
  await title.press("Escape");
  await expect(title).toHaveValue("Alpha");
  await title.press("Delete");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await title.fill("   ");
  await title.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("A task needs a title");
  await title.fill("Alpha 2");
  await title.press("Enter");
  await expect(page.locator(".task-save-state")).toBeEmpty();
  await page.getByRole("combobox", { name: "Priority" }).selectOption("high");
  // The select shows the chosen level's icon, as the card does.
  await expect(
    page.locator(".task-priority-select .task-priority.priority-high"),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "Status" }).selectOption("done");
  await page.getByRole("combobox", { name: "Add label" }).fill("Work");
  await page.keyboard.press("Enter");
  await expect(page.locator(".task-label-chips .task-label-name")).toHaveText(
    "Work×",
  );
  let task = (await fake(page)).tasks.find((t: any) => t.title === "Alpha 2");
  expect(task).toMatchObject({
    priority: "high",
    status: "done",
    labels: ["Work"],
  });

  const editor = page.getByRole("textbox", { name: "Description (Markdown)" });
  await editor.fill(
    "Some **bold** <script>window.__hacked = 1</script> [x](javascript:alert(1))",
  );
  await page
    .getByRole("group", { name: "Description" })
    .getByRole("button", { name: "Preview" })
    .click();
  const preview = page.getByLabel("Description preview");
  await expect(preview.locator("strong")).toHaveText("bold");
  await expect(preview).toContainText("<script>window.__hacked = 1</script>");
  await expect(preview.locator("a, script")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__hacked)).toBeUndefined();
  await expect(page.locator(".task-save-state")).toBeEmpty();
  task = (await fake(page)).tasks.find((t: any) => t.title === "Alpha 2");
  expect(task.descriptionMarkdown).toContain("**bold**");
  // Preview stays until Edit is chosen explicitly.
  await page.getByRole("tab", { name: "Task", exact: true }).press("Escape");
  await expect(section(page, "Done")).toBeVisible();
  await page.getByRole("button", { name: /^Done \d+$/ }).click();
  await section(page, "Done")
    .getByRole("button", { name: /^Alpha 2/ })
    .click();
  await expect(page.getByLabel("Description preview")).toBeVisible();

  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("dialog", { name: "Delete task" })).toContainText(
    "deleted permanently",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  expect((await fake(page)).tasks).toHaveLength(4);
  await page.getByRole("tab", { name: "Task", exact: true }).press("Escape");
  // Closing returns the focus to the card on the next frame; wait so it is not taken back.
  await expect(
    section(page, "Done").getByRole("button", { name: /^Alpha 2/ }),
  ).toBeFocused();
  const row = section(page, "To Do").getByRole("button", { name: /^Beta/ });
  await row.focus();
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(titles(page, "To Do")).toHaveText(["Gamma"]);
});

test("dragging reorders within a status and changes status without changing the labels", async ({
  page,
}) => {
  await start(page, true);
  await expect(titles(page, "To Do")).toHaveText(["Alpha", "Beta", "Gamma"]);
  const row = (name: string) =>
    page.locator(".tasks-section .task-row", { hasText: name });
  /** Grabs a task, then moves to a place measured once its row left the list. */
  async function drag(
    name: string,
    target: () => Promise<{ x: number; y: number }>,
    release = true,
  ) {
    const box = (await row(name).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, {
      steps: 3,
    });
    // The grabbed card follows the pointer, out of the list.
    await expect(page.locator(".task-ghost")).toContainText(name);
    await expect(row(name)).toBeHidden();
    const { x, y } = await target();
    await page.mouse.move(x, y, { steps: 6 });
    if (release) await page.mouse.up();
  }
  const near = (name: string, dy: (height: number) => number) => async () => {
    const box = (await row(name).boundingBox())!;
    return { x: box.x + 40, y: box.y + dy(box.height) };
  };
  await drag(
    "Gamma",
    near("Alpha", () => 4),
  );
  await expect(page.locator(".task-ghost")).toHaveCount(0);
  await expect(titles(page, "To Do")).toHaveText(["Gamma", "Alpha", "Beta"]);
  await expect(page.locator(".task-detail")).toHaveCount(0);

  await drag(
    "Beta",
    near("Delta", (h) => h - 3),
  );
  await expect(titles(page, "In Progress")).toHaveText(["Delta", "Beta"]);
  const beta = (await fake(page)).tasks.find((t: any) => t.id === "Beta");
  expect(beta).toMatchObject({ status: "in_progress", labels: ["Work"] });

  // Escape cancels a drag without a change; so does dropping outside the sections.
  const calls = async () =>
    (await page.evaluate(() => (window as any).__tasks.calls)).length;
  const before = await calls();
  await drag(
    "Alpha",
    near("Delta", () => 2),
    false,
  );
  await expect(page.locator(".task-slot")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".task-ghost")).toHaveCount(0);
  await page.mouse.up();
  await drag("Alpha", async () => ({ x: 5, y: 5 }));
  // Put back where it was, the release is no click: the details stay closed.
  const home = (await row("Alpha").boundingBox())!;
  await drag("Alpha", async () => ({
    x: home.x + home.width / 2,
    y: home.y + home.height / 2,
  }));
  await expect(row("Alpha")).toBeVisible();
  await expect(page.locator(".task-detail")).toHaveCount(0);
  expect(await calls()).toBe(before);
  await expect(titles(page, "To Do")).toHaveText(["Gamma", "Alpha"]);

  // Keyboard alternative: Ctrl+Arrow moves the focused task inside its section.
  await section(page, "To Do")
    .getByRole("button", { name: /^Gamma/ })
    .focus();
  await page.keyboard.press("Control+ArrowDown");
  await expect(titles(page, "To Do")).toHaveText(["Alpha", "Gamma"]);
  await expect(
    section(page, "To Do").getByRole("button", { name: /^Gamma/ }),
  ).toBeFocused();

  // With one label shown, a drop is placed among its tasks without moving others.
  await page.locator(".tasks-picker").click();
  await page.getByRole("menuitemcheckbox", { name: "Work" }).click();
  await expect(titles(page, "In Progress")).toHaveText(["Delta", "Beta"]);
  await drag(
    "Beta",
    near("Delta", () => 3),
  );
  await expect(titles(page, "In Progress")).toHaveText(["Beta", "Delta"]);
  // Dropping on a collapsed section appends to it. Its header moves up once the slot
  // leaves In Progress, so the pointer follows it there.
  const done = async () => {
    const box = (await page
      .getByRole("button", { name: /^Done \d+$/ })
      .boundingBox())!;
    return { x: box.x + 20, y: box.y + box.height / 2 };
  };
  await drag("Delta", done, false);
  const settled = await done();
  await page.mouse.move(settled.x, settled.y, { steps: 2 });
  await expect(page.locator(".tasks-section.drop-end")).toHaveCount(1);
  await page.mouse.up();
  await expect(page.getByRole("button", { name: /^Done \d+$/ })).toHaveText(
    /Done1/,
  );
  expect(
    (await fake(page)).tasks.find((t: any) => t.id === "Delta").labels,
  ).toEqual(["Work"]);
});

test("reopening resets the view, keeps the label, and unsaved edits block a silent close", async ({
  page,
}) => {
  await start(page, true);
  await page.locator(".tasks-picker").click();
  await page.getByRole("menuitemcheckbox", { name: "Work" }).click();
  await page.getByRole("button", { name: /^Done \d+$/ }).click();
  await section(page, "To Do").getByRole("button", { name: /^Beta/ }).click();
  await expect(page.locator(".task-detail")).toBeVisible();
  await page.keyboard.press("Control+w");
  await expect(page.locator(".tasks")).toHaveCount(0);
  await openTasks(page);
  await expect(page.locator(".tasks-picker")).toHaveAccessibleName(
    "Label: Work",
  );
  await expect(page.locator(".task-detail")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Done \d+$/ }),
  ).toHaveAttribute("aria-expanded", "false");

  await section(page, "To Do").getByRole("button", { name: /^Beta/ }).click();
  await page.evaluate(
    () => ((window as any).__tasks.fail = "Tasks were not saved: disk full"),
  );
  await page
    .getByRole("group", { name: "Description" })
    .getByRole("button", { name: "Edit" })
    .click();
  await page
    .getByRole("textbox", { name: "Description (Markdown)" })
    .fill("notes");
  await expect(page.getByRole("status")).toHaveText("Not saved");
  await expect(page.getByRole("alert")).toContainText("disk full");
  await page.getByRole("tab", { name: "Task", exact: true }).press("Escape");
  await expect(page.locator(".task-detail")).toBeVisible();
  await page.keyboard.press("Control+w");
  await expect(
    page.getByRole("dialog", { name: "Unsaved changes" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByRole("textbox", { name: "Description (Markdown)" }),
  ).toHaveValue("notes");
  await page.evaluate(() => ((window as any).__tasks.fail = null));
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator(".task-save-state")).toBeEmpty();
  expect(
    (await fake(page)).tasks.find((t: any) => t.id === "Beta")
      .descriptionMarkdown,
  ).toBe("notes");
  await page.keyboard.press("Control+w");
  await expect(page.locator(".tasks")).toHaveCount(0);
});

test("the command palette offers Tasks commands while Tasks is in the workspace", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page);
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("tasks");
  // Without the panel only the command that adds it is listed.
  await expect(palette.getByRole("option")).toHaveText([
    "Add to Workspace: Tasks",
  ]);
  await page.keyboard.press("Enter");
  await expect(page.locator(".tasks")).toBeVisible();
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("tasks: new task");
  await page.keyboard.press("Enter");
  const input = page.getByRole("textbox", { name: "New task in To Do" });
  await expect(input).toBeFocused();
  await input.fill("From the palette");
  await input.press("Enter");
  await expect(titles(page, "To Do")).toHaveText(["From the palette"]);
  await page.keyboard.press("Escape");
  // Clear Done asks only when the shown tasks include Done ones.
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("tasks: clear done");
  await expect(palette.getByRole("option")).toHaveText([
    "Tasks: Clear Done Tasks…",
  ]);
});

test("a card opens its details in a side panel beside the board", async ({
  page,
}) => {
  await start(page, true);
  const column = async () => (await section(page, "To Do").boundingBox())!.x;
  const left = await column();
  await section(page, "To Do")
    .getByRole("button", { name: /^Alpha/ })
    .click();
  const details = page.getByRole("complementary", { name: "Task details" });
  await expect(details).toBeVisible();
  // Only the panel moves: focusing its title never scrolls the board aside.
  expect(await page.locator(".tasks").evaluate((e) => e.scrollLeft)).toBe(0);
  expect(await column()).toBe(left);
  // The board stays: the open card is marked and another card replaces it.
  await expect(
    section(page, "To Do").getByRole("button", { name: /^Alpha/ }),
  ).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue(
    "Alpha",
  );
  await page.getByRole("textbox", { name: "Task title" }).fill("Alpha 2");
  await section(page, "To Do")
    .getByRole("button", { name: /^Gamma/ })
    .click();
  await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue(
    "Gamma",
  );
  expect(
    (await fake(page)).tasks.find((t: any) => t.id === "Alpha").title,
  ).toBe("Alpha 2");
  // Escape closes the panel and returns to the card.
  await page.getByRole("combobox", { name: "Priority" }).focus();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(
    section(page, "To Do").getByRole("button", { name: /^Gamma/ }),
  ).toBeFocused();
  // A press on the board beside the cards closes it too.
  await section(page, "To Do")
    .getByRole("button", { name: /^Gamma/ })
    .click();
  await expect(details).toBeVisible();
  const box = (await section(page, "To Do").boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height - 10);
  await expect(details).toHaveCount(0);
  // Over a narrow panel no board is left to press: there the details have a close button.
  await section(page, "To Do")
    .getByRole("button", { name: /^Gamma/ })
    .click();
  const close = page.getByRole("button", { name: "Close task details" });
  await expect(details).toBeVisible();
  await expect(close).toHaveCount(0);
  await page.setViewportSize({ width: 560, height: 700 });
  await close.click();
  await expect(details).toHaveCount(0);
});

test("Clear Done deletes the shown Done tasks after a confirmation", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, "jira");
  await page.evaluate(() => {
    for (const task of (window as any).__tasks.doc.tasks)
      if (["Alpha", "Beta"].includes(task.id)) task.status = "done";
  });
  await openTasks(page);
  const clear = section(page, "Done").getByRole("button", { name: "Clear" });
  await clear.click();
  const dialog = page.getByRole("dialog", { name: "Clear Done tasks" });
  // The JIRA task is not Done, so it stays.
  await expect(dialog).toContainText(
    "2 Done tasks will be deleted permanently.",
  );
  await expect(dialog).not.toContainText("JIRA");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect((await fake(page)).tasks).toHaveLength(5);
  await clear.click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect
    .poll(async () => (await fake(page)).tasks.map((t: any) => t.id))
    .toEqual(["Gamma", "Delta", "Issue"]);
  await expect(page.getByRole("button", { name: /^Done 0$/ })).toBeVisible();
  await expect(clear).toHaveCount(0);
});
