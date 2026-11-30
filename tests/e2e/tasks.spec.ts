import { test, expect, type Page } from "@playwright/test";

// Browser runs have no native backend. This replaces the typed tasks adapter with an
// in-memory document that follows the Rust rules, so it covers the panel, not JSON storage.
async function installFakeBackend(page: Page, seed: boolean | "jira" = false) {
  await page.evaluate(async (seed) => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const module = await import(loaded("/src/services/tasks.ts"));
    type Task = Record<string, any>;
    const doc = {
      schemaVersion: 1,
      revision: 0,
      lists: [{ id: "inbox", name: "Inbox", system: true }],
      tasks: [] as Task[],
      preferences: { selectedListId: "all" },
    };
    const fake = { doc, fail: null as string | null, calls: [] as string[] };
    (window as any).__tasks = fake;
    const task = (
      id: string,
      listId: string,
      status: string,
      orderKey: number,
    ) => ({
      id,
      listId,
      title: id,
      descriptionMarkdown: "",
      status,
      priority: "medium",
      orderKey,
      createdAt: "",
      updatedAt: "",
    });
    if (seed) {
      doc.lists.push({ id: "work", name: "Work", system: false });
      doc.tasks.push(
        task("Alpha", "inbox", "todo", 0),
        task("Beta", "work", "todo", 1),
        task("Gamma", "inbox", "todo", 2),
        task("Delta", "work", "in_progress", 0),
      );
    }
    if (seed === "jira")
      doc.tasks.push({
        ...task("Issue", "inbox", "todo", 3),
        title: "Imported issue",
        descriptionMarkdown: "## Why\n\nBecause **JIRA** says so",
        jira: {
          origin: "https://jira.example.com",
          key: "MOZ-7",
          url: "https://jira.example.com/browse/MOZ-7",
        },
      });
    const ordered = (status: string) =>
      doc.tasks
        .filter((t) => t.status === status)
        .sort((a, b) => a.orderKey - b.orderKey);
    const next = (status: string) =>
      Math.max(-1, ...ordered(status).map((t) => t.orderKey)) + 1;
    const find = (id: string) => {
      const found = doc.tasks.find((t) => t.id === id);
      if (!found) throw new Error("That task no longer exists");
      return found;
    };
    const checkName = (name: string, except?: string) => {
      const key = name.trim().toLowerCase();
      if (!key) throw new Error("A list needs a name");
      if (key === "inbox" || key === "all lists")
        throw new Error(`“${name.trim()}” is reserved`);
      if (
        doc.lists.some((l) => l.id !== except && l.name.toLowerCase() === key)
      )
        throw new Error(`A list named “${name.trim()}” already exists`);
      return name.trim();
    };
    const save = async (name: string, change: () => void) => {
      fake.calls.push(name);
      if (fake.fail) throw new Error(fake.fail);
      change();
      doc.revision++;
      return structuredClone(doc);
    };
    const b = module.tasksBackend;
    b.snapshot = async () => structuredClone(doc);
    b.createList = (name: string) =>
      save("createList", () =>
        doc.lists.push({
          id: crypto.randomUUID(),
          name: checkName(name),
          system: false,
        }),
      );
    b.renameList = (id: string, name: string) =>
      save("renameList", () => {
        doc.lists.find((l) => l.id === id)!.name = checkName(name, id);
      });
    b.deleteList = (id: string) =>
      save("deleteList", () => {
        doc.tasks
          .filter((t) => t.listId === id)
          .forEach((t) => (t.listId = "inbox"));
        doc.lists = doc.lists.filter((l) => l.id !== id);
        if (doc.preferences.selectedListId === id)
          doc.preferences.selectedListId = "inbox";
      });
    b.createTask = (listId: string, status: string, title: string) =>
      save("createTask", () => {
        if (!title.trim()) throw new Error("A task needs a title");
        doc.tasks.push({
          ...task(crypto.randomUUID(), listId, status, next(status)),
          title: title.trim(),
        });
      });
    b.updateTask = (id: string, patch: Task) =>
      save("updateTask", () => {
        const t = find(id);
        if (
          t.jira &&
          (patch.title !== undefined ||
            patch.descriptionMarkdown !== undefined ||
            patch.priority !== undefined)
        )
          throw new Error(
            "A JIRA task's title, description and priority come from JIRA",
          );
        if (patch.title !== undefined && !patch.title.trim())
          throw new Error("A task needs a title");
        if (patch.status && patch.status !== t.status)
          t.orderKey = next(patch.status);
        Object.assign(
          t,
          patch,
          patch.title ? { title: patch.title.trim() } : {},
        );
      });
    b.moveTask = (
      id: string,
      status: string,
      before: string | null,
      after: string | null,
    ) =>
      save("moveTask", () => {
        const t = find(id);
        const order = ordered(status).filter((o) => o.id !== id);
        const index = before
          ? order.findIndex((o) => o.id === before)
          : after
            ? order.findIndex((o) => o.id === after) + 1
            : order.length;
        order.splice(index, 0, t);
        const previous = t.status;
        t.status = status;
        order.forEach((o, i) => (o.orderKey = i));
        ordered(previous).forEach((o, i) => (o.orderKey = i));
      });
    b.deleteTask = (id: string) =>
      save("deleteTask", () => {
        find(id);
        doc.tasks = doc.tasks.filter((t) => t.id !== id);
      });
    b.clearDone = (ids: string[]) =>
      save("clearDone", () => {
        doc.tasks = doc.tasks.filter(
          (t) => t.status !== "done" || !ids.includes(t.id),
        );
      });
    b.selectList = (id: string) =>
      save("selectList", () => (doc.preferences.selectedListId = id));
  }, seed);
}
async function openTasks(page: Page) {
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("tasks");
  await page.keyboard.press("Enter");
}
async function start(page: Page, seed: boolean | "jira" = false) {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, seed);
  await openTasks(page);
  await expect(page.locator(".tasks")).toBeVisible();
}
const section = (page: Page, name: string) =>
  page.locator(".tasks-section", {
    has: page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) }),
  });
const titles = (page: Page, name: string) =>
  section(page, name).locator(".task-title");
const fake = (page: Page) => page.evaluate(() => (window as any).__tasks.doc);

test("Tasks is a single panel with an empty state, quick add and default sections", async ({
  page,
}) => {
  await start(page);
  // Without tasks the three sections are already there.
  await expect(page.locator(".tasks-section")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "+ Add Task" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add task to Todo" }).click();
  const input = page.getByRole("textbox", { name: "New task in Todo" });
  await input.press("Enter");
  expect((await fake(page)).tasks).toHaveLength(0);
  await input.fill("Write plan");
  await input.press("Enter");
  await expect(titles(page, "Todo")).toHaveText(["Write plan"]);
  // The quick add stays open for the next task, appended at the end.
  await page.getByRole("textbox", { name: "New task in Todo" }).fill("Review");
  await page.keyboard.press("Enter");
  await expect(titles(page, "Todo")).toHaveText(["Write plan", "Review"]);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("textbox", { name: "New task in Todo" }),
  ).toHaveCount(0);
  await expect(
    section(page, "Todo").locator(".task-priority").first(),
  ).toHaveText("Medium");
  await expect(
    page.getByRole("button", { name: /^Todo \d+$/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("button", { name: /^In Progress \d+$/ }),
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

test("lists are created, selected, renamed and deleted into the Inbox", async ({
  page,
}) => {
  await start(page);
  const picker = page.locator(".tasks-picker");
  await expect(picker).toHaveAccessibleName("List: All Lists");
  await picker.click();
  await page.getByRole("menuitem", { name: "+ New List" }).click();
  await page.getByRole("textbox", { name: "List name" }).fill("Work");
  await page.keyboard.press("Enter");
  await expect(picker).toHaveAccessibleName("List: Work");
  expect((await fake(page)).preferences.selectedListId).not.toBe("all");

  await picker.click();
  await page.getByRole("menuitem", { name: "+ New List" }).click();
  await page.getByRole("textbox", { name: "List name" }).fill(" work ");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("already exists");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "New list" })).toHaveCount(0);

  await page.getByRole("button", { name: "Add task to Todo" }).click();
  await page.getByRole("textbox", { name: "New task in Todo" }).fill("Ship");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(titles(page, "Todo")).toHaveText(["Ship"]);

  await picker.click();
  await page.getByRole("menuitemcheckbox", { name: "All Lists" }).click();
  await expect(section(page, "Todo").locator(".task-list-name")).toHaveText([
    "Work",
  ]);
  await page.getByRole("button", { name: "Add task to Todo" }).click();
  await expect(
    page.getByRole("combobox", { name: "List for new task" }),
  ).toHaveValue("inbox");
  await page
    .getByRole("textbox", { name: "New task in Todo" })
    .fill("Loose end");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(section(page, "Todo").locator(".task-list-name")).toHaveText([
    "Work",
    "Inbox",
  ]);

  await picker.click();
  await page.getByRole("menuitem", { name: "Manage Lists…" }).click();
  await expect(page.getByRole("button", { name: "Delete Inbox" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Rename Work" }).click();
  await page
    .getByRole("textbox", { name: "New name for Work" })
    .fill("Projects");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Delete Projects" }).click();
  await expect(page.getByRole("dialog", { name: "Delete list" })).toContainText(
    "Its 1 task moves to Inbox",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  expect((await fake(page)).lists).toHaveLength(2);
  await page.getByRole("button", { name: "Delete Projects" }).click();
  await page.getByRole("button", { name: "Delete list" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  const doc = await fake(page);
  expect(doc.lists.map((l: any) => l.name)).toEqual(["Inbox"]);
  expect(doc.tasks.map((t: any) => t.listId)).toEqual(["inbox", "inbox"]);
  await expect(section(page, "Todo").locator(".task-list-name")).toHaveText([
    "Inbox",
    "Inbox",
  ]);
});

test("task details edit fields, render Markdown safely and confirm deletion", async ({
  page,
}) => {
  await start(page, true);
  await section(page, "Todo")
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
  await expect(page.getByRole("status")).toHaveText("Saved");
  await page.getByRole("combobox", { name: "Priority" }).selectOption("high");
  await page.getByRole("combobox", { name: "Status" }).selectOption("done");
  await page.getByRole("combobox", { name: "List" }).selectOption("work");
  let task = (await fake(page)).tasks.find((t: any) => t.title === "Alpha 2");
  expect(task).toMatchObject({
    priority: "high",
    status: "done",
    listId: "work",
  });

  const editor = page.getByRole("textbox", { name: "Description (Markdown)" });
  await editor.fill(
    "Some **bold** <script>window.__hacked = 1</script> [x](javascript:alert(1))",
  );
  await page.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByLabel("Description preview");
  await expect(preview.locator("strong")).toHaveText("bold");
  await expect(preview).toContainText("<script>window.__hacked = 1</script>");
  await expect(preview.locator("a, script")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__hacked)).toBeUndefined();
  await expect(page.getByRole("status")).toHaveText("Saved");
  task = (await fake(page)).tasks.find((t: any) => t.title === "Alpha 2");
  expect(task.descriptionMarkdown).toContain("**bold**");
  // Preview stays until Edit is chosen explicitly.
  await page.getByRole("button", { name: "Close task details" }).click();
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
  await page.getByRole("button", { name: "Close task details" }).click();
  // Closing returns the focus to the card on the next frame; wait so it is not taken back.
  await expect(
    section(page, "Done").getByRole("button", { name: /^Alpha 2/ }),
  ).toBeFocused();
  const row = section(page, "Todo").getByRole("button", { name: /^Beta/ });
  await row.focus();
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(titles(page, "Todo")).toHaveText(["Gamma"]);
});

test("dragging reorders within a status and changes status without changing the list", async ({
  page,
}) => {
  await start(page, true);
  await expect(titles(page, "Todo")).toHaveText(["Alpha", "Beta", "Gamma"]);
  const handle = (name: string) =>
    page.locator(".task-row", { hasText: name }).locator(".task-handle");
  const row = (name: string) =>
    page.locator(".tasks-section .task-row", { hasText: name });
  /** Grabs a task, then moves to a place measured once its row left the list. */
  async function drag(
    name: string,
    target: () => Promise<{ x: number; y: number }>,
    release = true,
  ) {
    const box = (await handle(name).boundingBox())!;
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
  await expect(titles(page, "Todo")).toHaveText(["Gamma", "Alpha", "Beta"]);
  await expect(page.locator(".task-detail")).toHaveCount(0);

  await drag(
    "Beta",
    near("Delta", (h) => h - 3),
  );
  await expect(titles(page, "In Progress")).toHaveText(["Delta", "Beta"]);
  const beta = (await fake(page)).tasks.find((t: any) => t.id === "Beta");
  expect(beta).toMatchObject({ status: "in_progress", listId: "work" });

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
  expect(await calls()).toBe(before);
  await expect(titles(page, "Todo")).toHaveText(["Gamma", "Alpha"]);

  // Keyboard alternative: Ctrl+Arrow moves the focused task inside its section.
  await section(page, "Todo")
    .getByRole("button", { name: /^Gamma/ })
    .focus();
  await page.keyboard.press("Control+ArrowDown");
  await expect(titles(page, "Todo")).toHaveText(["Alpha", "Gamma"]);
  await expect(
    section(page, "Todo").getByRole("button", { name: /^Gamma/ }),
  ).toBeFocused();

  // In a single list, a drop is placed among that list's tasks without moving others.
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
    (await fake(page)).tasks.find((t: any) => t.id === "Delta").listId,
  ).toBe("work");
});

test("reopening resets the view, keeps the list, and unsaved edits block a silent close", async ({
  page,
}) => {
  await start(page, true);
  await page.locator(".tasks-picker").click();
  await page.getByRole("menuitemcheckbox", { name: "Work" }).click();
  await page.getByRole("button", { name: /^Done \d+$/ }).click();
  await section(page, "Todo").getByRole("button", { name: /^Beta/ }).click();
  await expect(page.locator(".task-detail")).toBeVisible();
  await page.keyboard.press("Control+w");
  await expect(page.locator(".tasks")).toHaveCount(0);
  await openTasks(page);
  await expect(page.locator(".tasks-picker")).toHaveAccessibleName(
    "List: Work",
  );
  await expect(page.locator(".task-detail")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Done \d+$/ }),
  ).toHaveAttribute("aria-expanded", "false");

  await section(page, "Todo").getByRole("button", { name: /^Beta/ }).click();
  await page.evaluate(
    () => ((window as any).__tasks.fail = "Tasks were not saved: disk full"),
  );
  await page.getByRole("button", { name: "Edit" }).click();
  await page
    .getByRole("textbox", { name: "Description (Markdown)" })
    .fill("notes");
  await expect(page.getByRole("status")).toHaveText("Not saved");
  await expect(page.getByRole("alert")).toContainText("disk full");
  await page.getByRole("button", { name: "Close task details" }).click();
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
  await expect(page.getByRole("status")).toHaveText("Saved");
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
  const input = page.getByRole("textbox", { name: "New task in Todo" });
  await expect(input).toBeFocused();
  await input.fill("From the palette");
  await input.press("Enter");
  await expect(titles(page, "Todo")).toHaveText(["From the palette"]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("tasks: new list");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "New list" })).toBeVisible();
  await page.keyboard.press("Escape");
  // Clear Done asks only when the shown lists have Done tasks.
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("tasks: clear done");
  await expect(palette.getByRole("option")).toHaveText([
    "Tasks: Clear Done Tasks…",
  ]);
});

test("Start work can switch modes without task side effects", async ({
  page,
}) => {
  await start(page, true);
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const before = await fake(page);
  // Start work stands in the task's panel; no dialog covers the board.
  const form = page.getByRole("region", { name: "Start work" });
  await expect(form).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await form.getByLabel("Workspace").selectOption("remote");
  // Task and Agent fold as Workspace Settings sections do.
  const agentGroup = page.getByRole("button", { name: "Agent", exact: true });
  await expect(agentGroup).toHaveAttribute("aria-expanded", "true");
  await agentGroup.click();
  await expect(form).toHaveCount(0);
  await page.getByRole("button", { name: "Task", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Task title" })).toHaveCount(
    0,
  );
  await agentGroup.click();
  await expect(form).toBeVisible();
  expect(await fake(page)).toEqual(before);
});

test("a local task's repository is typed or browsed to in the palette", async ({
  page,
}) => {
  await start(page, true);
  await page.evaluate(async () => {
    const load = (path: string) =>
      import(
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path
      );
    const fs = (await load("/src/services/filesystem.ts")).fileSystem;
    const agents = (await load("/src/services/taskAgents.ts"))
      .taskAgentsBackend;
    const folders = ["/work", "/work/api", "/work/web"];
    const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
    fs.list = async (directory: string | null) => {
      const here = directory ?? "/";
      return {
        directory: here,
        parent: here === "/" ? null : parent(here),
        crumbs: [],
        separator: "/",
        unreadable: 0,
        fallbackFrom: null,
        entries: folders
          .filter((p) => p !== here && parent(p) === here)
          .map((p) => ({
            path: p,
            name: p.slice(p.lastIndexOf("/") + 1),
            kind: "directory",
            targetKind: null,
            hidden: false,
            size: 0,
            modified: 0,
            broken: false,
            unsupported: false,
          })),
      };
    };
    agents.localBranches = async (repository: string) => ({
      current: repository === "/work/api" ? "develop" : null,
      local: ["develop", "main"],
      remote: [],
    });
  });
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  const field = form.getByRole("textbox", { name: /^Repository/ });
  await expect(form.getByRole("button", { name: /Browse/ })).toHaveCount(0);
  // With nothing opened before, the field goes straight to the palette's folder browser
  // (no system dialog), as Add to Workspace: IDE's Browse… does.
  await field.click();
  const browser = page.getByRole("dialog", { name: "Choose Repository" });
  const path = browser.getByRole("combobox");
  await path.fill("/work/");
  await expect(browser.getByRole("option", { name: /^web/ })).toBeVisible();
  await page.keyboard.type("ap");
  await page.keyboard.press("Tab");
  await expect(path).toHaveValue("/work/api/");
  await page.keyboard.press("Enter");
  await expect(browser).toHaveCount(0);
  await expect(field).toHaveValue("/work/api");
  await expect(form.getByLabel("Base ref")).toHaveValue("develop");

  // The recent repositories follow Browse…, and one is picked at once.
  // Rust's list: the tasks' repositories, then the IDE's recent folders, no task folders.
  await page.evaluate(async () => {
    const path = "/src/services/taskAgents.ts";
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { taskAgentsBackend } = await import(loaded);
    taskAgentsBackend.recentRepositories = async () => [
      "/work/web",
      "/work/api",
    ];
  });
  await field.click();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(3);
  await expect(options.nth(0)).toContainText("Browse…");
  await expect(options.nth(1)).toContainText("/work/web");
  await expect(options.nth(2)).toContainText("/work/api");
  await options.nth(1).click();
  await expect(field).toHaveValue("/work/web");
  await expect(form.getByLabel("Base ref")).toHaveValue("main");
});

/** Fake GitLab, JIRA and agent adapters: GitLab connected with a group, JIRA not connected. */
async function installIntegrationFakes(page: Page) {
  await page.evaluate(async () => {
    const load = (path: string) =>
      import(
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path
      );
    const gitlab = (await load("/src/services/taskGitlab.ts"))
      .taskGitlabBackend;
    const jira = (await load("/src/services/taskJira.ts")).taskJiraBackend;
    const agents = (await load("/src/services/taskAgents.ts"))
      .taskAgentsBackend;
    const seen = { started: null as unknown, projects: 0 };
    (window as any).__integrations = seen;
    gitlab.settings = async () => ({
      origin: "https://gitlab.example",
      cloneProtocol: "ssh",
      hasToken: true,
      group: "team",
    });
    gitlab.projects = async () => {
      seen.projects++;
      return [
        {
          id: 1,
          name: "api",
          pathWithNamespace: "team/api",
          defaultBranch: "develop",
          webUrl: "",
        },
        {
          id: 2,
          name: "web",
          pathWithNamespace: "team/web",
          defaultBranch: "main",
          webUrl: "",
        },
      ];
    };
    gitlab.branches = async (id: number) =>
      id === 1 ? ["develop", "main", "release"] : ["main"];
    jira.settings = async () => ({
      origin: null,
      boardId: null,
      hasToken: false,
    });
    agents.models = async (provider: string) =>
      provider === "codex"
        ? [
            {
              id: "gpt-a",
              label: "GPT A",
              efforts: ["low", "high"],
              defaultEffort: "low",
              isDefault: true,
            },
            {
              id: "gpt-b",
              label: "GPT B",
              efforts: ["medium"],
              defaultEffort: "medium",
              isDefault: false,
            },
          ]
        : [];
    agents.startRemote = async (request: unknown) => {
      seen.started = request;
      return {};
    };
  });
}

test("the toolbar shows the connections and Start work picks model, effort and a group project", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await openTasks(page);
  const connections = page.locator(".tasks-connections");
  await expect(connections.locator(".task-connection.connected")).toHaveText(
    "GitLab connected",
  );
  await expect(
    connections.locator(".task-connection:not(.connected)"),
  ).toHaveText("JIRA not connected");
  // The import needs JIRA's connection.
  await expect(
    connections.getByRole("button", { name: "Import Tasks from JIRA" }),
  ).toBeDisabled();

  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  const model = form.getByLabel("Model");
  const effort = form.getByLabel("Effort");
  // Without a picked model the default model's effort levels are offered.
  await expect(model.locator("option")).toHaveText([
    "Default (GPT A)",
    "GPT A",
    "GPT B",
  ]);
  await expect(effort.locator("option")).toHaveText([
    "Default (low)",
    "low",
    "high",
  ]);
  await effort.selectOption("high");
  // Another model's levels replace them; a level it lacks goes back to Default.
  await model.selectOption("gpt-b");
  await expect(effort.locator("option")).toHaveText(["Default", "medium"]);
  await expect(effort).toHaveValue("");
  await effort.selectOption("medium");

  // Remote work picks a project of the group from Settings; no connection form here.
  await form.getByLabel("Workspace").selectOption("remote");
  await expect(form.getByLabel("Personal access token")).toHaveCount(0);
  const project = form.getByLabel("Project");
  await expect(project.locator("option")).toHaveText(["team/api", "team/web"]);
  const target = form.getByLabel("Target branch");
  await expect(target.locator("option")).toHaveText([
    "develop",
    "main",
    "release",
  ]);
  await expect(target).toHaveValue("develop");
  await project.selectOption("2");
  await expect(target.locator("option")).toHaveText(["main"]);
  await form.getByRole("button", { name: "Start", exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as any).__integrations.started),
  ).toMatchObject({
    provider: "codex",
    model: "gpt-b",
    effort: "medium",
    projectId: 2,
    targetBranch: "main",
  });
});

test("a card opens its details in a side panel beside the board", async ({
  page,
}) => {
  await start(page, true);
  const column = async () => (await section(page, "Todo").boundingBox())!.x;
  const left = await column();
  await section(page, "Todo")
    .getByRole("button", { name: /^Alpha/ })
    .click();
  const details = page.getByRole("complementary", { name: "Task details" });
  await expect(details).toBeVisible();
  // Only the panel moves: focusing its title never scrolls the board aside.
  expect(await page.locator(".tasks").evaluate((e) => e.scrollLeft)).toBe(0);
  expect(await column()).toBe(left);
  // The board stays: the open card is marked and another card replaces it.
  await expect(
    section(page, "Todo").getByRole("button", { name: /^Alpha/ }),
  ).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue(
    "Alpha",
  );
  await page.getByRole("textbox", { name: "Task title" }).fill("Alpha 2");
  await section(page, "Todo")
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
    section(page, "Todo").getByRole("button", { name: /^Gamma/ }),
  ).toBeFocused();
});

test("Clear Done deletes the shown Done tasks after a confirmation", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, "jira");
  await page.evaluate(() => {
    for (const task of (window as any).__tasks.doc.tasks)
      if (["Alpha", "Beta", "Issue"].includes(task.id)) task.status = "done";
  });
  await openTasks(page);
  const clear = section(page, "Done").getByRole("button", { name: "Clear" });
  await clear.click();
  const dialog = page.getByRole("dialog", { name: "Clear Done tasks" });
  await expect(dialog).toContainText(
    "3 Done tasks in all lists will be deleted permanently.",
  );
  await expect(dialog).toContainText(
    "1 of them are from JIRA: only Mozaik's copy goes, JIRA is not changed.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect((await fake(page)).tasks).toHaveLength(5);
  await clear.click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect
    .poll(async () => (await fake(page)).tasks.map((t: any) => t.id))
    .toEqual(["Gamma", "Delta"]);
  await expect(page.getByRole("button", { name: /^Done 0$/ })).toBeVisible();
  await expect(clear).toHaveCount(0);
});

test("JIRA tasks keep JIRA's title, description and priority, the rest stays editable", async ({
  page,
}) => {
  await start(page, "jira");
  const todo = section(page, "Todo");
  await expect(
    todo.getByRole("button", { name: /^Alpha, Local,/ }),
  ).toBeVisible();
  const issue = todo.getByRole("button", {
    name: /^Imported issue, JIRA MOZ-7,/,
  });
  await expect(issue.locator(".task-jira")).toHaveText("JIRAMOZ-7");
  await expect(todo.locator(".task-local").first()).toHaveText("Local");
  await issue.click();
  const details = page.getByRole("complementary", { name: "Task details" });
  await expect(details.locator(".task-detail-key")).toHaveText("JIRA · MOZ-7");
  const title = page.getByRole("textbox", { name: "Task title" });
  await expect(title).toHaveAttribute("readonly", "");
  await expect(title).toHaveValue("Imported issue");
  // The description is JIRA's Markdown, shown and never edited.
  await expect(details.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(
    details.getByRole("textbox", { name: "Description (Markdown)" }),
  ).toHaveCount(0);
  await expect(details.locator(".task-preview strong")).toHaveText("JIRA");
  // The priority is JIRA's; the list is Mozaik's for every task.
  await expect(page.getByRole("combobox", { name: "Priority" })).toBeDisabled();
  await page.getByRole("combobox", { name: "List" }).selectOption("work");
  await expect
    .poll(async () =>
      (await fake(page)).tasks.find((t: any) => t.id === "Issue"),
    )
    .toMatchObject({
      listId: "work",
      title: "Imported issue",
    });
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  // Pressing the open card again closes its panel.
  await issue.click();
  await expect(details).toBeVisible();
  await issue.click();
  await expect(details).toHaveCount(0);
  expect(
    (await page.evaluate(() => (window as any).__tasks.calls)).filter(
      (c: string) => c === "updateTask",
    ),
  ).toHaveLength(1);
});

test("moving a JIRA task by hand asks before JIRA follows", async ({
  page,
}) => {
  await start(page, "jira");
  await page.evaluate(async () => {
    const jira = (
      await import(
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find(
            (url) => new URL(url).pathname === "/src/services/taskJira.ts",
          ) ?? "/src/services/taskJira.ts"
      )
    ).taskJiraBackend;
    const sent: unknown[] = [];
    (window as any).__jira = sent;
    jira.transitions = async () => [
      { id: "11", name: "Stop Progress", toStatus: "To Do", category: "new" },
      {
        id: "21",
        name: "Start Progress",
        toStatus: "In Progress",
        category: "indeterminate",
      },
      { id: "31", name: "Resolve", toStatus: "Resolved", category: "done" },
    ];
    jira.transition = async (...args: unknown[]) => {
      sent.push(args);
    };
  });
  const answers: (string | boolean)[] = [];
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    const answer = answers.shift();
    if (answer === false) void dialog.dismiss();
    else void dialog.accept(typeof answer === "string" ? answer : undefined);
  });
  const sent = () => page.evaluate(() => (window as any).__jira);
  const status = (id: string) =>
    fake(page).then((doc) => doc.tasks.find((t: any) => t.id === id).status);

  // Dragging the card to In Progress, then accepting, sends the In Progress transition.
  answers.push(true);
  const handle = page
    .locator(".task-row", { hasText: "Imported issue" })
    .locator(".task-handle");
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, {
    steps: 3,
  });
  const delta = (await page
    .locator(".tasks-section .task-row", { hasText: "Delta" })
    .boundingBox())!;
  await page.mouse.move(delta.x + 40, delta.y + delta.height - 3, { steps: 6 });
  await page.mouse.up();
  await expect.poll(sent).toEqual([["MOZ-7", "21"]]);
  expect(asked).toEqual(["Move MOZ-7 to In Progress in JIRA?"]);
  expect(await status("Issue")).toBe("in_progress");

  // Dismissing sends nothing; the Mozaik column stays as moved.
  answers.push(false);
  await page
    .getByRole("button", { name: /^Imported issue, JIRA MOZ-7,/ })
    .click();
  await page.getByRole("combobox", { name: "Status" }).selectOption("todo");
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toBe("Move MOZ-7 to To Do in JIRA?");
  expect(await status("Issue")).toBe("todo");
  expect(await sent()).toHaveLength(1);

  // Done asks for the transition, a comment and a worklog.
  answers.push(true, "Fixed by hand", "45");
  await page.getByRole("combobox", { name: "Status" }).selectOption("done");
  await expect.poll(sent).toEqual([
    ["MOZ-7", "21"],
    ["MOZ-7", "31", "Fixed by hand", 45],
  ]);

  // A local task's move asks nothing.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Alpha, Local,/ }).click();
  await page
    .getByRole("combobox", { name: "Status" })
    .selectOption("in_progress");
  await expect.poll(() => status("Alpha")).toBe("in_progress");
  expect(asked).toHaveLength(5);
  expect(await sent()).toHaveLength(2);
});
