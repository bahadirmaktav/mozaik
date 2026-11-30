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
    const doc: Record<string, any> = {
      schemaVersion: 2,
      revision: 0,
      tasks: [] as Task[],
      preferences: {
        selection: { kind: "all" } as Record<string, string>,
        mode: "local",
      },
    };
    const fake = {
      doc,
      fail: null as string | null,
      calls: [] as string[],
      jira: [] as unknown[][],
    };
    (window as any).__tasks = fake;
    const task = (
      id: string,
      labels: string[],
      status: string,
      orderKey: number,
    ) => ({
      id,
      labels,
      title: id,
      descriptionMarkdown: "",
      status,
      priority: "medium",
      orderKey,
      createdAt: "",
      updatedAt: "",
    });
    if (seed) {
      doc.tasks.push(
        task("Alpha", [], "todo", 0),
        task("Beta", ["Work"], "todo", 1),
        task("Gamma", [], "todo", 2),
        task("Delta", ["Work"], "in_progress", 0),
      );
    }
    // The JIRA board as Rust's refresh leaves it: its columns, priorities and issues.
    const columns = [
      { name: "To Do", statusIds: ["1"], category: "todo" },
      { name: "In Progress", statusIds: ["3"], category: "in_progress" },
      { name: "In Review", statusIds: ["10001"], category: "in_progress" },
      { name: "Done", statusIds: ["6"], category: "done" },
    ];
    const priorities = [
      { id: "1", name: "Highest" },
      { id: "3", name: "Medium" },
    ];
    // Rust converts wiki markup to Markdown; here only *bold*.
    const toMarkdown = (wiki: string) =>
      wiki.replace(/^h2\. /gm, "## ").replace(/\*(\w+)\*/g, "**$1**");
    if (seed === "jira") {
      const wiki = "h2. Why\n\nBecause *JIRA* says so";
      doc.tasks.push({
        ...task("Issue", ["backend"], "todo", 0),
        title: "Imported issue",
        descriptionMarkdown: toMarkdown(wiki),
        jira: {
          origin: "https://jira.example.com",
          key: "MOZ-7",
          url: "https://jira.example.com/browse/MOZ-7",
          statusId: "1",
          statusName: "To Do",
          priorityId: "3",
          priorityName: "Medium",
          descriptionWiki: wiki,
          updated: "1",
          onBoard: true,
          timeTracking: {
            originalEstimate: "1d",
            remainingEstimate: "6h",
            timeSpent: "2h",
            originalEstimateSeconds: 28800,
            remainingEstimateSeconds: 21600,
            timeSpentSeconds: 7200,
          },
        },
      });
      doc.jiraBoard = {
        origin: "https://jira.example.com",
        boardId: 4,
        columns,
        priorities,
        refreshedAt: "",
      };
      const jira = (await import(loaded("/src/services/taskJira.ts")))
        .taskJiraBackend;
      const issue = (id: string) => {
        const found = doc.tasks.find((t) => t.id === id);
        if (!found?.jira) throw new Error("That task is not a JIRA issue");
        return found;
      };
      const send = async (
        name: string,
        args: unknown[],
        change: () => void,
      ) => {
        fake.jira.push([name, ...args]);
        if (fake.fail) throw new Error(fake.fail);
        change();
        doc.revision++;
        return structuredClone(doc);
      };
      jira.settings = async () => ({
        origin: "https://jira.example.com",
        boardId: 4,
        hasToken: true,
      });
      jira.refresh = () => send("refresh", [], () => {});
      jira.move = (id: string, column: number, name: string) =>
        send("move", [id, column, name], () => {
          const t = issue(id);
          const target = columns[column];
          t.jira.statusId = target.statusIds[0];
          t.jira.statusName = target.name;
          t.status = target.category;
        });
      jira.edit = (id: string, edit: Record<string, any>) =>
        send("edit", [id, edit], () => {
          const t = issue(id);
          if (edit.labels?.some((l: string) => /\s/.test(l.trim())))
            throw new Error("JIRA labels cannot contain spaces");
          if (edit.summary !== undefined) t.title = edit.summary.trim();
          if (edit.description !== undefined) {
            t.jira.descriptionWiki = edit.description;
            t.descriptionMarkdown = toMarkdown(edit.description);
          }
          if (edit.priorityId !== undefined) {
            t.jira.priorityId = edit.priorityId;
            t.jira.priorityName = priorities.find(
              (p) => p.id === edit.priorityId,
            )!.name;
          }
          if (edit.labels !== undefined) t.labels = edit.labels;
        });
      // Rust checks the duration; here only whole hours, which JIRA takes off the remaining.
      jira.logWork = (id: string, work: Record<string, string>) =>
        send("logWork", [id, work], () => {
          const hours = /^(\d+)h$/.exec(work.timeSpent.trim());
          if (!hours) throw new Error("Enter the time spent as JIRA writes it");
          const t = issue(id).jira.timeTracking;
          t.timeSpentSeconds += Number(hours[1]) * 3600;
          t.remainingEstimateSeconds = Math.max(
            0,
            t.remainingEstimateSeconds - Number(hours[1]) * 3600,
          );
          t.timeSpent = `${t.timeSpentSeconds / 3600}h`;
          t.remainingEstimate = `${t.remainingEstimateSeconds / 3600}h`;
        });
      jira.preview = async (wiki: string) => toMarkdown(wiki);
    }
    const ordered = (status: string) =>
      doc.tasks
        .filter((t) => !t.jira && t.status === status)
        .sort((a, b) => a.orderKey - b.orderKey);
    const next = (status: string) =>
      Math.max(-1, ...ordered(status).map((t) => t.orderKey)) + 1;
    const find = (id: string) => {
      const found = doc.tasks.find((t) => t.id === id);
      if (!found) throw new Error("That task no longer exists");
      return found;
    };
    const checkLabels = (labels: string[]) => {
      const names = labels.map((l) => l.trim());
      if (names.some((l) => !l)) throw new Error("A label needs a name");
      return [...new Set(names)];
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
    b.createTask = (labels: string[], status: string, title: string) =>
      save("createTask", () => {
        if (!title.trim()) throw new Error("A task needs a title");
        doc.tasks.push({
          ...task(
            crypto.randomUUID(),
            checkLabels(labels),
            status,
            next(status),
          ),
          title: title.trim(),
        });
      });
    b.updateTask = (id: string, patch: Task) =>
      save("updateTask", () => {
        const t = find(id);
        if (t.jira) throw new Error("A JIRA issue is changed in JIRA");
        if (patch.labels) patch.labels = checkLabels(patch.labels);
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
        if (t.jira) throw new Error("A JIRA issue is changed in JIRA");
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
          (t) => t.jira || t.status !== "done" || !ids.includes(t.id),
        );
      });
    b.select = (selection: Record<string, string>) =>
      save("select", () => {
        if (doc.preferences.mode === "jira")
          doc.preferences.jiraSelection = selection;
        else doc.preferences.selection = selection;
      });
    b.setMode = (mode: string) =>
      save("setMode", () => (doc.preferences.mode = mode));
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
  ).toHaveAttribute("aria-label", "Priority: Medium");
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
  await expect(titles(page, "Todo")).toHaveText(["Beta"]);
  // A task added while a label is shown gets it.
  await page.getByRole("button", { name: "Add task to Todo" }).click();
  await page.getByRole("textbox", { name: "New task in Todo" }).fill("Ship");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(titles(page, "Todo")).toHaveText(["Beta", "Ship"]);
  expect(
    (await fake(page)).tasks.find((t: any) => t.title === "Ship").labels,
  ).toEqual(["Work"]);

  await picker.click();
  await page.getByRole("menuitemcheckbox", { name: "No Label" }).click();
  await expect(titles(page, "Todo")).toHaveText(["Alpha", "Gamma"]);
  await picker.click();
  await page.getByRole("menuitemcheckbox", { name: "All Tasks" }).click();
  await expect(section(page, "Todo").locator(".task-label-name")).toHaveText([
    "Work",
    "Work",
  ]);

  await section(page, "Todo")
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
    section(page, "Todo").getByRole("button", {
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

test("dragging reorders within a status and changes status without changing the labels", async ({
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
  await section(page, "Todo").getByRole("button", { name: /^Beta/ }).click();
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
  // Clear Done asks only when the shown tasks include Done ones.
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

test("Start work refuses a new branch outside the branch name rule", async ({
  page,
}) => {
  await start(page, true);
  await page.evaluate(async () => {
    const path = "/src/services/preferences.ts";
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { preferencesBackend, defaultPreferences } = await import(loaded);
    await preferencesBackend.set({
      ...defaultPreferences,
      taskBranchRule: "^feature/[A-Z]+-\\d+-[a-z0-9-]+$",
    });
  });
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  const refusal = form.getByRole("alert");
  await expect(form.getByLabel("Branch", { exact: true })).toHaveValue(
    "mozaik/alpha",
  );
  await expect(refusal).toContainText(
    "does not follow the branch name rule of Settings → Tasks",
  );
  await expect(form.getByRole("button", { name: "Start" })).toBeDisabled();
  await form.getByLabel("Branch", { exact: true }).fill("feature/ABC-12-alpha");
  await expect(refusal).toHaveCount(0);
  // A remote task's source branch follows the same rule.
  await form.getByLabel("Workspace").selectOption("remote");
  await expect(refusal).toContainText("branch name rule");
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

  // The branch is typed (a new one) or picked from the local branches (an existing one).
  const branch = form.getByRole("combobox", { name: "Branch" });
  const hint = form.getByRole("note");
  await expect(hint).toHaveText("New branch from main.");
  await branch.click();
  const branches = form.getByRole("listbox").getByRole("option");
  await expect(branches).toHaveText(["develop", "main"]);
  await branches.nth(0).click();
  await expect(branch).toHaveValue("develop");
  await expect(hint).toContainText("Existing branch");
  await expect(form.getByLabel("Base ref")).toBeDisabled();
  await branch.fill("mozaik/alpha-2");
  await expect(hint).toHaveText("New branch from main.");
  await expect(form.getByLabel("Base ref")).toBeEnabled();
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
  // The JIRA board needs JIRA's connection; nothing is read without it.
  const board = page.getByRole("group", { name: "Board" });
  await board.getByRole("button", { name: "JIRA" }).click();
  await expect(page.locator(".tasks-state")).toContainText(
    "Connect JIRA in Settings → Tasks",
  );
  await expect(
    connections.getByRole("button", { name: "Refresh" }),
  ).toBeDisabled();
  await board.getByRole("button", { name: "Local" }).click();
  await expect(page.locator(".tasks-picker")).toBeVisible();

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
  const project = form.getByRole("textbox", { name: /^Project/ });
  await expect(project).toHaveValue("team/api");
  const target = form.getByLabel("Target branch");
  await expect(target.locator("option")).toHaveText([
    "develop",
    "main",
    "release",
  ]);
  await expect(target).toHaveValue("develop");
  // The group's projects are searched in the palette.
  await project.click();
  const chooser = page.getByRole("dialog", { name: "Choose Project" });
  await chooser.getByRole("combobox").fill("web");
  const found = page.getByRole("listbox").getByRole("option");
  await expect(found).toHaveCount(1);
  await expect(found).toContainText("team/web");
  await page.keyboard.press("Enter");
  await expect(chooser).toHaveCount(0);
  await expect(project).toHaveValue("team/web");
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
      if (["Alpha", "Beta"].includes(task.id)) task.status = "done";
  });
  await openTasks(page);
  const clear = section(page, "Done").getByRole("button", { name: "Clear" });
  await clear.click();
  const dialog = page.getByRole("dialog", { name: "Clear Done tasks" });
  // The JIRA board's issues are not on the local board.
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

test("the JIRA board mirrors JIRA's columns and saves every change in JIRA", async ({
  page,
}) => {
  await start(page, "jira");
  const sent = () =>
    page.evaluate(() =>
      (window as any).__tasks.jira.filter((c: unknown[]) => c[0] !== "refresh"),
    );
  // The local board never shows the JIRA board's issues.
  await expect(titles(page, "Todo")).toHaveText(["Alpha", "Beta", "Gamma"]);
  const board = page.getByRole("group", { name: "Board" });
  await board.getByRole("button", { name: "JIRA" }).click();
  await expect(board.getByRole("button", { name: "JIRA" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect((await fake(page)).preferences.mode).toBe("jira");
  // Showing the board reads it from JIRA.
  await expect
    .poll(() => page.evaluate(() => (window as any).__tasks.jira))
    .toEqual([["refresh"]]);
  await expect(page.locator(".tasks-section")).toHaveCount(4);
  await expect(page.locator(".tasks-picker")).toHaveAccessibleName(
    "Label: All Tasks",
  );
  await expect(page.getByRole("button", { name: /^Add task to/ })).toHaveCount(
    0,
  );
  const card = section(page, "To Do").getByRole("button", {
    name: "Imported issue, JIRA MOZ-7, Medium, backend",
  });
  await expect(card.locator(".task-jira")).toHaveText("MOZ-7");
  await card.click();
  const details = page.getByRole("complementary", { name: "Task details" });
  await expect(details.locator(".task-detail-key")).toHaveText("JIRA · MOZ-7");
  await expect(details.getByRole("button", { name: "Delete" })).toHaveCount(0);

  // The title, priority and labels are saved in JIRA.
  const title = details.getByRole("textbox", { name: "Task title" });
  await title.fill("Renamed in Mozaik");
  await title.press("Enter");
  const priority = details.getByRole("combobox", { name: "Priority" });
  await expect(priority.locator("option")).toHaveText(["Highest", "Medium"]);
  await priority.selectOption("1");
  const add = details.getByRole("combobox", { name: "Add label" });
  await add.fill("two words");
  await add.press("Enter");
  await expect(page.locator(".tasks-notice")).toContainText(
    "JIRA labels cannot contain spaces",
  );
  await add.fill("ui");
  await add.press("Enter");
  await expect.poll(sent).toEqual([
    ["edit", "Issue", { summary: "Renamed in Mozaik" }],
    ["edit", "Issue", { priorityId: "1" }],
    ["edit", "Issue", { labels: ["backend", "two words"] }],
    ["edit", "Issue", { labels: ["backend", "ui"] }],
  ]);
  await expect(
    section(page, "To Do").getByRole("button", {
      name: "Renamed in Mozaik, JIRA MOZ-7, Highest, backend, ui",
    }),
  ).toBeVisible();

  // The description is JIRA's wiki markup, saved when the field is left (not while typing).
  await expect(details.locator(".task-preview strong")).toHaveText("JIRA");
  await details.getByRole("button", { name: "Edit" }).click();
  const text = details.getByRole("textbox", {
    name: "Description (JIRA wiki markup)",
  });
  await expect(text).toHaveValue("h2. Why\n\nBecause *JIRA* says so");
  await text.fill("Now *mine*");
  await page.waitForTimeout(800);
  expect(await sent()).toHaveLength(4);
  await details.getByRole("button", { name: "Preview" }).click();
  await expect(details.locator(".task-preview strong")).toHaveText("mine");
  await expect.poll(sent).toHaveLength(5);
  expect((await sent())[4]).toEqual([
    "edit",
    "Issue",
    { description: "Now *mine*" },
  ]);

  // The status is the board's column, changed through JIRA.
  const status = details.getByRole("combobox", { name: "Status" });
  await expect(status.locator("option")).toHaveText([
    "To Do",
    "In Progress",
    "In Review",
    "Done",
  ]);
  await status.selectOption({ label: "In Review" });
  await expect.poll(sent).toHaveLength(6);
  expect((await sent())[5]).toEqual(["move", "Issue", 2, "In Review"]);
  await expect(titles(page, "In Review")).toHaveText(["Renamed in Mozaik"]);
  expect(
    (await page.evaluate(() => (window as any).__tasks.calls)).filter(
      (c: string) => c === "updateTask" || c === "moveTask",
    ),
  ).toHaveLength(0);
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);

  // The JIRA board filters by its issues' labels and keeps its own selection.
  const picker = page.locator(".tasks-picker");
  await picker.click();
  await expect(page.getByRole("menuitemcheckbox")).toHaveText([
    /All Tasks$/,
    "No Label",
    "backend",
    "ui",
  ]);
  await page.getByRole("menuitemcheckbox", { name: "No Label" }).click();
  await expect(picker).toHaveAccessibleName("Label: No Label");
  await expect(titles(page, "In Review")).toHaveCount(0);
  await picker.click();
  await page.getByRole("menuitemcheckbox", { name: "ui" }).click();
  await expect(titles(page, "In Review")).toHaveText(["Renamed in Mozaik"]);
  const prefs = (await fake(page)).preferences;
  expect(prefs.jiraSelection).toEqual({ kind: "label", name: "ui" });
  expect(prefs.selection).toEqual({ kind: "all" });
  await board.getByRole("button", { name: "Local" }).click();
  await expect(picker).toHaveAccessibleName("Label: All Tasks");
  await board.getByRole("button", { name: "JIRA" }).click();
  await expect(picker).toHaveAccessibleName("Label: ui");
});

test("dragging a JIRA issue to another column moves it in JIRA", async ({
  page,
}) => {
  await start(page, "jira");
  await page
    .getByRole("group", { name: "Board" })
    .getByRole("button", { name: "JIRA" })
    .click();
  await expect(titles(page, "To Do")).toHaveText(["Imported issue"]);
  const handle = page
    .locator(".task-row", { hasText: "Imported issue" })
    .locator(".task-handle");
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, {
    steps: 3,
  });
  const target = (await section(page, "In Progress").boundingBox())!;
  await page.mouse.move(target.x + 40, target.y + 40, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__tasks.jira.filter((c: unknown[]) => c[0] === "move"),
      ),
    )
    .toEqual([["move", "Issue", 1, "In Progress"]]);
  await expect(titles(page, "In Progress")).toHaveText(["Imported issue"]);
  // Back to the local board: the next panel shows it.
  await page
    .getByRole("group", { name: "Board" })
    .getByRole("button", { name: "Local" })
    .click();
  await expect(titles(page, "Todo")).toHaveText(["Alpha", "Beta", "Gamma"]);
});

test("a JIRA issue shows its time tracking and logs work from its details", async ({
  page,
}) => {
  await start(page, "jira");
  await page
    .getByRole("group", { name: "Board" })
    .getByRole("button", { name: "JIRA" })
    .click();
  await page.locator(".task-row", { hasText: "Imported issue" }).click();
  const details = page.getByRole("complementary", { name: "Task details" });
  const time = details.getByRole("group", { name: "Time tracking" });
  await expect(time.locator(".task-time-facts")).toHaveText(
    "Logged 2hRemaining 6hEstimate 1d",
  );
  await expect(
    time.getByRole("meter", { name: "Time logged" }),
  ).toHaveAttribute("aria-valuenow", "25");
  const logged = () =>
    page.evaluate(() =>
      (window as any).__tasks.jira.filter((c: unknown[]) => c[0] === "logWork"),
    );

  // Escape closes the form, not the details; nothing is sent.
  await time.getByRole("button", { name: "Log work" }).click();
  const spent = time.getByRole("textbox", { name: "Time spent" });
  await expect(spent).toBeFocused();
  // Started is today, now, unless the user changes it.
  await expect(time.getByLabel("Started")).toHaveValue(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/,
  );
  await spent.press("Escape");
  await expect(time.getByRole("form", { name: "Log work" })).toHaveCount(0);
  await expect(details).toBeVisible();

  // JIRA's refusal stays in the form; a valid entry is sent once and the times update.
  await time.getByRole("button", { name: "Log work" }).click();
  await spent.fill("soon");
  await time.getByRole("button", { name: "Log work" }).click();
  await expect(time.getByRole("alert")).toContainText("Enter the time spent");
  await spent.fill("2h");
  await time.getByRole("textbox", { name: "Comment" }).fill("Reviewed");
  await time.getByRole("button", { name: "Log work" }).click();
  await expect(time.getByRole("form", { name: "Log work" })).toHaveCount(0);
  await expect(time.locator(".task-time-facts")).toHaveText(
    "Logged 4hRemaining 4hEstimate 1d",
  );
  const calls = await logged();
  expect(calls).toHaveLength(2);
  const [, id, work] = calls[1];
  expect(id).toBe("Issue");
  expect(work.timeSpent).toBe("2h");
  expect(work.comment).toBe("Reviewed");
  expect(work.started).toMatch(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000[+-]\d{4}$/,
  );
  // Logging work moves no card.
  await expect(titles(page, "To Do")).toHaveText(["Imported issue"]);
});

test("Settings keep the saved connections and reconnect with the kept token", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await page.keyboard.press("Control+Shift+Comma");
  await page.getByRole("tab", { name: "Tasks" }).click();
  const origin = page.getByRole("textbox", { name: "GitLab origin" });
  await expect(origin).toHaveValue("https://gitlab.example");
  await expect(page.getByRole("textbox", { name: "GitLab group" })).toHaveValue(
    "team",
  );
  const token = page.getByLabel("GitLab personal access token");
  await expect(token).toHaveValue("");
  await expect(token).toHaveAttribute("placeholder", "Kept for this server");
  const gitlab = page.locator("fieldset", { hasText: "GitLab" });
  await expect(gitlab.locator(".task-connection-state")).toHaveText(
    "Connected: https://gitlab.example",
  );
  const connect = page.getByRole("button", { name: "Connect GitLab" });
  await expect(connect).toBeEnabled();
  // Another server has no kept token.
  await origin.fill("https://other.example");
  await expect(token).toHaveAttribute("placeholder", "Personal access token");
  await expect(connect).toBeDisabled();
  // JIRA was never connected.
  const jira = page.locator("fieldset", { hasText: "JIRA" });
  await expect(jira.locator(".task-connection-state")).toHaveText(
    "Not connected",
  );
  await expect(
    page.getByRole("button", { name: "Connect JIRA" }),
  ).toBeDisabled();
});
