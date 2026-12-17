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
      schemaVersion: 3,
      revision: 0,
      tasks: [] as Task[],
      preferences: {
        selection: { kind: "all" } as Record<string, string>,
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
    // A JIRA issue the user added, as Rust's add leaves it, and the user's open issues.
    const jiraIssue = (key: string, title: string, labels: string[]) => ({
      ...task(
        key === "MOZ-7" ? "Issue" : crypto.randomUUID(),
        labels,
        "todo",
        0,
      ),
      title,
      jira: {
        origin: "https://jira.example.com",
        key,
        url: `https://jira.example.com/browse/${key}`,
        descriptionMarkdown: "## Why\n\nBecause **JIRA** says so",
        statusName: "To Do",
        priorityName: "Medium",
        updated: "1",
        missing: false,
      },
    });
    if (seed === "jira") {
      doc.tasks.push(jiraIssue("MOZ-7", "Imported issue", ["backend"]));
      const assigned = [
        ["MOZ-7", "Imported issue"],
        ["MOZ-9", "Fix the login"],
        ["OPS-2", "Rotate keys"],
      ];
      const jira = (await import(loaded("/src/services/taskJira.ts")))
        .taskJiraBackend;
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
        hasToken: true,
      });
      jira.refresh = () => send("refresh", [], () => {});
      jira.search = async (query: string) => {
        fake.jira.push(["search", query]);
        return assigned
          .filter(([, summary]) =>
            summary.toLowerCase().includes(query.trim().toLowerCase()),
          )
          .map(([key, summary]) => ({
            key,
            summary,
            statusName: "To Do",
            priorityName: "Medium",
            labels: [],
          }));
      };
      jira.add = (key: string, status: string) =>
        send("add", [key, status], () => {
          if (doc.tasks.some((t) => t.jira?.key === key))
            throw new Error(`${key} is already on the board`);
          const summary = assigned.find(([k]) => k === key)![1];
          doc.tasks.push({
            ...jiraIssue(key, summary, []),
            status,
            orderKey: next(status),
          });
        });
    }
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
        if (
          t.jira &&
          (patch.title ||
            patch.priority ||
            patch.labels ||
            patch.descriptionMarkdown !== undefined)
        )
          throw new Error(
            "A JIRA task's title, description, priority and labels are JIRA's",
          );
        // `null` forgets the user's prompt, as Rust does.
        if ((patch as any).agentPrompt === null) {
          delete (t as any).agentPrompt;
          delete (patch as any).agentPrompt;
        }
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
    b.select = (selection: Record<string, string>) =>
      save("select", () => (doc.preferences.selection = selection));
    b.rememberAgent = (labels: string[], defaults: unknown) =>
      save("rememberAgent", () => {
        doc.preferences.agentDefaults = {
          ...doc.preferences.agentDefaults,
          ...Object.fromEntries(labels.map((label) => [label, defaults])),
        };
      });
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
  await expect(page.getByRole("status")).toHaveText("Saved");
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
  await page.getByRole("tab", { name: "Agent" }).click();
  await expect(form).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await form.getByLabel("Workspace").selectOption("remote");
  // Task, Agent and Session are tabs; what a tab holds stays while another shows.
  const title = page.getByRole("textbox", { name: "Task title" });
  await expect(title).toHaveCount(0);
  await page.getByRole("tab", { name: "Agent" }).press("ArrowLeft");
  await expect(
    page.getByRole("tab", { name: "Task", exact: true }),
  ).toBeFocused();
  await expect(title).toBeVisible();
  await expect(form).toHaveCount(0);
  await page.getByRole("tab", { name: "Session" }).click();
  await expect(page.getByRole("tabpanel")).toContainText(
    "once its work starts",
  );
  await page.getByRole("tab", { name: "Agent" }).click();
  await expect(form.getByLabel("Workspace")).toHaveValue("remote");
  expect(await fake(page)).toEqual(before);
});

test("a long prompt scrolls in its own box and never widens the details", async ({
  page,
}) => {
  await start(page, true);
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  const modes = form.getByRole("group", { name: "Prompt" });
  await modes.getByRole("button", { name: "Edit" }).click();
  const lines = Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n\n");
  await form
    .getByLabel("Prompt (Markdown)")
    .fill(`\`\`\`\n${"wide text ".repeat(80)}\n\`\`\`\n\n${lines}`);
  await modes.getByRole("button", { name: "Preview" }).click();
  const preview = form.locator(".task-preview");
  const size = (locator: typeof preview) =>
    locator.evaluate((e) => ({
      wide: e.scrollWidth - e.clientWidth,
      tall: e.scrollHeight - e.clientHeight,
      height: e.clientHeight,
    }));
  const box = await size(preview);
  expect(box.height).toBeLessThanOrEqual(420);
  expect(box.tall).toBeGreaterThan(0);
  expect(box.wide).toBe(0);
  // The code's long line scrolls in the code block alone.
  expect((await size(preview.locator("pre"))).wide).toBeGreaterThan(0);
  expect((await size(page.getByRole("tabpanel"))).wide).toBe(0);
  const body = (await page.getByRole("tabpanel").boundingBox())!;
  const actions = (await form.locator(".task-start-actions").boundingBox())!;
  expect(actions.x + actions.width).toBeLessThanOrEqual(body.x + body.width);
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
  await page.getByRole("tab", { name: "Agent" }).click();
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
      local: ["develop", "feature/x", "main"],
      remote: [],
      checkedOut: ["develop"],
    });
  });
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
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
  await expect(form.getByLabel("Base branch")).toHaveValue("develop");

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
  await expect(form.getByLabel("Base branch")).toHaveValue("main");

  // The branch is typed (a new one) or picked from the local branches (an existing one).
  const branch = form.getByRole("combobox", { name: "Branch", exact: true });
  const hint = form.getByRole("note");
  await expect(hint).toHaveText("New branch from main.");
  await branch.click();
  const branches = form.getByRole("listbox").getByRole("option");
  await expect(branches).toHaveText(["develop", "feature/x", "main"]);
  await branches.nth(1).click();
  await expect(branch).toHaveValue("feature/x");
  await expect(hint).toContainText("Existing branch");
  await expect(form.getByLabel("Base branch")).toBeDisabled();
  // A task never works on a branch checked out in a worktree, nor on the one it starts from.
  const startButton = form.getByRole("button", { name: "Start", exact: true });
  const refused = form.getByRole("alert");
  await branch.fill("develop");
  await expect(refused).toHaveText(
    "develop is checked out in another worktree; give the task a new branch.",
  );
  await expect(hint).toHaveCount(0);
  await expect(startButton).toBeDisabled();
  await branch.fill("main");
  await expect(refused).toHaveText(
    "The branch must differ from the base branch; give the task a new branch.",
  );
  await expect(startButton).toBeDisabled();
  await branch.fill("mozaik/alpha-2");
  await expect(hint).toHaveText("New branch from main.");
  await expect(form.getByLabel("Base branch")).toBeEnabled();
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
    jira.settings = async () => ({ origin: null, hasToken: false });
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

test("a task keeps its Start work choices and a move to In Progress starts the agent with them", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await openTasks(page);
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  await form.getByLabel("Workspace").selectOption("remote");
  await expect(form.getByLabel("Target branch")).toHaveValue("develop");
  // The choices the user made are kept with the task (not with a label).
  await expect
    .poll(
      async () =>
        (await fake(page)).tasks.find((t: any) => t.id === "Alpha").agentStart,
    )
    .toMatchObject({
      mode: "remote",
      provider: "codex",
      projectId: 1,
      targetBranch: "develop",
    });
  await page.getByRole("button", { name: "Close task details" }).click();
  await expect(page.locator(".task-detail")).toHaveCount(0);
  // Dragged from To Do to In Progress, the card starts its agent with those choices.
  const card = page.locator(".task-row", { hasText: "Alpha" });
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, {
    steps: 3,
  });
  await expect(page.locator(".task-ghost")).toContainText("Alpha");
  const delta = (await page
    .locator(".tasks-section .task-row", { hasText: "Delta" })
    .boundingBox())!;
  await page.mouse.move(delta.x + 40, delta.y + delta.height - 3, {
    steps: 6,
  });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => (window as any).__integrations.started))
    .toMatchObject({
      taskId: "Alpha",
      provider: "codex",
      projectId: 1,
      targetBranch: "develop",
      sourceBranch: expect.stringContaining("alpha"),
    });
  // The start moves the card (Rust does, as the agent runs); the drop alone did not.
  expect(
    (await fake(page)).tasks.find((t: any) => t.id === "Alpha").status,
  ).toBe("todo");
  // Opened again, the form has those choices.
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  await page.getByRole("tab", { name: "Agent" }).click();
  await expect(form.getByLabel("Workspace")).toHaveValue("remote");
});

test("Start work offers Claude's other profiles and starts with the picked one", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await page.evaluate(async () => {
    const path = "/src/services/taskAgents.ts";
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { taskAgentsBackend } = await import(loaded);
    taskAgentsBackend.claudeProfiles = async () => [
      { name: ".claude", isDefault: true },
      { name: ".claude2", isDefault: false },
    ];
  });
  await openTasks(page);
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  // Only Claude has profiles.
  const profile = form.getByLabel("Claude profile");
  await expect(form.getByLabel("Model")).toBeEnabled();
  await expect(profile).toHaveCount(0);
  await form.getByRole("combobox", { name: /^Agent/ }).selectOption("claude");
  await expect(profile.locator("option")).toHaveText([
    "Default (.claude)",
    ".claude2",
  ]);
  await profile.selectOption(".claude2");
  // Kept with the task, as the other choices.
  await expect
    .poll(
      async () =>
        (await fake(page)).tasks.find((t: any) => t.id === "Alpha").agentStart,
    )
    .toMatchObject({ provider: "claude", profile: ".claude2" });
  await form.getByLabel("Workspace").selectOption("remote");
  await expect(form.getByLabel("Target branch")).toHaveValue("develop");
  await form.getByRole("button", { name: "Start", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__integrations.started))
    .toMatchObject({ provider: "claude", profile: ".claude2" });
});

test("Start work with a time schedules the start instead of starting it", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await page.evaluate(async () => {
    const path = "/src/services/taskAgents.ts";
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { taskSchedulesBackend } = await import(loaded);
    const seen = (window as any).__integrations;
    taskSchedulesBackend.scheduleRemote = async (
      request: unknown,
      at: number,
    ) => {
      seen.scheduled = { request, at };
      return {};
    };
  });
  await openTasks(page);
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  await form.getByLabel("Workspace").selectOption("remote");
  await expect(form.getByRole("textbox", { name: /^Project/ })).toHaveValue(
    "team/api",
  );
  await expect(form.getByLabel("Target branch")).toHaveValue("develop");
  // Mozaik's own picker: a day of a later month, then the hour and minute.
  const when = form.getByRole("button", { name: /^Run at/ });
  await expect(when).toHaveText("Now");
  await when.click();
  const picker = page.getByRole("dialog", { name: "Run at" });
  await expect(
    picker.getByRole("button", { name: "Previous month" }),
  ).toBeDisabled();
  await picker.getByRole("button", { name: "Next month" }).click();
  await picker.getByRole("gridcell").filter({ hasText: /^2$/ }).first().click();
  await picker.getByLabel("Hour").selectOption("3");
  await picker.getByLabel("Minute").selectOption("4");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(when).toBeFocused();
  // Escape closed the picker only, not the task's details.
  await expect(form).toBeVisible();
  const chosen = await page.evaluate(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + 1, 2, 3, 4).getTime();
  });
  await form.getByRole("button", { name: "Schedule", exact: true }).click();
  const seen = await page.evaluate(() => (window as any).__integrations);
  expect(seen.started).toBeNull();
  expect(seen.scheduled.request).toMatchObject({
    provider: "codex",
    projectId: 1,
    targetBranch: "develop",
  });
  // The chosen local time, sent as milliseconds since the epoch.
  expect(seen.scheduled.at).toBe(chosen);
  // Cleared, the button starts at once again.
  await form.getByRole("button", { name: "Clear Run at" }).click();
  await expect(when).toHaveText("Now");
  await expect(
    form.getByRole("button", { name: "Start", exact: true }),
  ).toBeVisible();
});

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
  // Without JIRA's connection a new task is only a local one, and nothing is refreshed.
  await page.getByRole("button", { name: "Add task to To Do" }).click();
  await expect(page.getByRole("group", { name: "New task from" })).toHaveCount(
    0,
  );
  await expect(
    connections.getByRole("button", { name: "Refresh JIRA tasks" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  const form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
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

test("a label keeps Start work's settings for its next tasks", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await openTasks(page);
  // Beta has the label Work: started once, remotely, with a model and a branch folder.
  await page
    .locator(".task-row", { hasText: "Beta" })
    .getByRole("button")
    .click();
  let form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  await expect(form.getByRole("note")).toHaveCount(0);
  await form.getByLabel("Model").selectOption("gpt-b");
  await form.getByLabel("Workspace").selectOption("remote");
  await expect(form.getByLabel("Target branch")).toHaveValue("develop");
  await form.getByLabel("Target branch").selectOption("release");
  // A merge request needs a source branch other than its target.
  await form.getByLabel("Source branch").fill("release");
  await expect(form.getByRole("alert")).toHaveText(
    "The source branch must differ from the target branch; give the task a new branch.",
  );
  await expect(
    form.getByRole("button", { name: "Start", exact: true }),
  ).toBeDisabled();
  await form.getByLabel("Source branch").fill("feature/beta");
  await form.getByRole("button", { name: "Start", exact: true }).click();
  await expect(form).toHaveCount(0);
  expect((await fake(page)).preferences.agentDefaults.Work).toMatchObject({
    mode: "remote",
    provider: "codex",
    model: "gpt-b",
    projectId: 1,
    targetBranch: "release",
    branch: "feature/{task}",
  });
  // Delta has the label too: its form starts with those settings and its own branch.
  await page
    .locator(".task-row", { hasText: "Delta" })
    .getByRole("button")
    .click();
  form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  await expect(form.getByLabel("Workspace")).toHaveValue("remote");
  await expect(form.getByLabel("Model")).toHaveValue("gpt-b");
  await expect(form.getByLabel("Target branch")).toHaveValue("release");
  await expect(form.getByLabel("Source branch")).toHaveValue("feature/delta");
  // Alpha has no label: the usual defaults.
  await page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .click();
  form = page.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  await expect(form.getByLabel("Workspace")).toHaveValue("local");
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

test("a JIRA issue is added by searching the user's issues and is read only but its prompt", async ({
  page,
}) => {
  await start(page, "jira");
  // Opening the panel reads the JIRA tasks on the board again.
  await expect
    .poll(async () => page.evaluate(() => (window as any).__tasks.jira))
    .toContainEqual(["refresh"]);
  // Refresh is an icon with the time of the last refresh beside it.
  const refreshTime = page.locator(".tasks-refresh-time");
  // Date and time, in the user's locale.
  await expect(refreshTime).toHaveText(/^\d{2}\/\d{2}\/2\d{3}-\d{2}:\d{2}$/);
  // The icon turns at least once; pressing again meanwhile does nothing.
  const refreshButton = page.getByRole("button", {
    name: "Refresh JIRA tasks",
  });
  await expect(refreshButton).not.toHaveAttribute("aria-disabled");
  await refreshButton.click();
  await expect(refreshButton).toHaveAttribute("aria-disabled", "true");
  // A press while it turns (forced: Playwright waits out aria-disabled).
  await refreshButton.click({ force: true });
  await expect(refreshButton).not.toHaveAttribute("aria-disabled");
  const refreshes = async () =>
    (await page.evaluate(() => (window as any).__tasks.jira)).filter(
      (call: unknown[]) => call[0] === "refresh",
    );
  expect(await refreshes()).toHaveLength(2);
  const issue = section(page, "To Do").getByRole("button", {
    name: "Imported issue, JIRA MOZ-7, Medium, backend",
  });
  await expect(issue).toBeVisible();
  await expect(page.locator(".tasks-section")).toHaveCount(4);

  // A JIRA issue is added from the column's quick add: the user's open issues are listed,
  // the one already on the board cannot be added again, and typing searches.
  await page.getByRole("button", { name: "Add task to In Review" }).click();
  await section(page, "In Review")
    .getByRole("group", { name: "New task from" })
    .getByRole("button", { name: "JIRA" })
    .click();
  const search = page.getByRole("combobox", {
    name: "Add a JIRA issue to In Review",
  });
  const results = page.getByRole("listbox").getByRole("option");
  await expect(results).toHaveCount(3);
  await expect(results.first()).toHaveAttribute("aria-disabled", "true");
  await search.fill("login");
  await expect(results).toHaveCount(1);
  await expect(results).toContainText("MOZ-9");
  await search.press("Enter");
  await expect(titles(page, "In Review")).toHaveText(["Fix the login"]);
  expect(
    await page.evaluate(() => (window as any).__tasks.jira),
  ).toContainEqual(["add", "MOZ-9", "in_review"]);
  await search.press("Escape");

  // The details show JIRA's fields as text; Status and the agent's prompt are Mozaik's.
  await issue.click();
  const details = page.getByRole("complementary", { name: "Task details" });
  await expect(details.locator(".task-detail-key")).toHaveText("JIRA · MOZ-7");
  await expect(details.locator(".task-jira-status")).toHaveText("To Do");
  await expect(details.getByLabel("Task title")).toHaveText("Imported issue");
  await expect(
    details.getByRole("textbox", { name: "Task title" }),
  ).toHaveCount(0);
  // JIRA's priority looks as a local task's, with the card's icon, but cannot be changed.
  const priority = details.getByRole("combobox", { name: "Priority" });
  await expect(priority).toBeDisabled();
  await expect(priority.locator("option:checked")).toHaveText("Medium");
  await expect(
    details.locator(".task-priority-select .task-priority.priority-medium"),
  ).toBeVisible();
  // Every field has one height, and the description reaches the panel's bottom.
  const boxOf = async (selector: string) =>
    (await details.locator(selector).boundingBox())!;
  const heights = await Promise.all(
    [
      ".task-title-text",
      ".task-priority-select select",
      ".task-label-chips",
    ].map(async (selector) => (await boxOf(selector)).height),
  );
  for (const height of heights)
    expect(Math.abs(height - heights[0])).toBeLessThan(1);
  const panelBox = (await details.boundingBox())!;
  const text = await boxOf(".task-description .task-preview");
  expect(panelBox.y + panelBox.height - (text.y + text.height)).toBeLessThan(
    16,
  );
  await page.screenshot({ path: "test-results/task-detail-jira.png" });
  await expect(details.getByRole("textbox", { name: "Add label" })).toHaveCount(
    0,
  );
  await expect(details.getByLabel("JIRA description")).toContainText(
    "Because JIRA says so",
  );
  await expect(
    details.getByRole("textbox", { name: "Description (Markdown)" }),
  ).toHaveCount(0);
  // Start work's prompt starts empty: what the user writes is added after the issue's text
  // and saved with the task.
  const startForm = details.getByRole("region", { name: "Start work" });
  await page.getByRole("tab", { name: "Agent" }).click();
  const prompt = startForm.getByRole("textbox", { name: "Prompt (Markdown)" });
  await expect(prompt).toHaveValue("");
  await prompt.fill("Only touch the **backend**");
  await expect
    .poll(async () =>
      (await fake(page)).tasks.find((t: any) => t.id === "Issue"),
    )
    .toMatchObject({ agentPrompt: "Only touch the **backend**" });
  await startForm
    .getByRole("group", { name: "Prompt" })
    .getByRole("button", { name: "Preview" })
    .click();
  await expect(
    startForm.getByLabel("Prompt preview").locator("strong"),
  ).toHaveText("backend");

  await details.getByRole("tab", { name: "Task" }).click();
  // Moving a JIRA card is the board's alone: nothing is sent to JIRA.
  const sent = (await page.evaluate(() => (window as any).__tasks.jira)).length;
  await details
    .getByRole("combobox", { name: "Status" })
    .selectOption("in_progress");
  await expect(titles(page, "In Progress")).toHaveText([
    "Delta",
    "Imported issue",
  ]);
  expect((await page.evaluate(() => (window as any).__tasks.jira)).length).toBe(
    sent,
  );
  // JIRA's labels filter the board as local ones do.
  await page.keyboard.press("Escape");
  await page.locator(".tasks-picker").click();
  await page.getByRole("menuitemcheckbox", { name: "backend" }).click();
  await expect(titles(page, "In Progress")).toHaveText(["Imported issue"]);
  await expect(titles(page, "To Do")).toHaveText([]);
});

test("removing a JIRA task takes only its card off the board", async ({
  page,
}) => {
  await start(page, "jira");
  await section(page, "To Do")
    .getByRole("button", { name: /^Imported issue/ })
    .click();
  await page
    .getByRole("complementary", { name: "Task details" })
    .getByRole("button", { name: "Remove" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Delete task" });
  await expect(dialog).toContainText(
    "MOZ-7 goes from the board; the issue stays in JIRA.",
  );
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect
    .poll(async () => (await fake(page)).tasks.map((t: any) => t.id))
    .toEqual(["Alpha", "Beta", "Gamma", "Delta"]);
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
  // The kept token reads as filled (dots, never its value); a click empties it for a new one.
  const token = page.getByLabel("GitLab personal access token");
  await expect(token).toHaveClass(/kept/);
  await expect(token).not.toHaveValue("");
  const gitlab = page.locator("fieldset", { hasText: "GitLab" });
  await expect(gitlab.locator(".task-connection-state")).toHaveText(
    "✓ Connected",
  );
  await token.click();
  await expect(token).toHaveValue("");
  await expect(token).toHaveAttribute(
    "placeholder",
    "New token (empty: keep the saved one)",
  );
  await origin.click();
  await expect(token).toHaveClass(/kept/);
  const connect = page.getByRole("button", { name: "Connect GitLab" });
  await expect(connect).toBeEnabled();
  // Another server has no kept token.
  await origin.fill("https://other.example");
  await expect(token).toHaveValue("");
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

test("a started task shows its settings read only, its session, and resizes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await page.evaluate(async () => {
    const path = "/src/services/taskAgents.ts";
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { taskAgentsBackend, taskSchedulesBackend } = await import(loaded);
    // Sessions are read only in the app: enough of Tauri for that and its events.
    (window as any).isTauri = true;
    (window as any).__invoked = [];
    const callbacks: ((event: unknown) => void)[] = [];
    (window as any).__TAURI_INTERNALS__ = {
      // A terminal prints once a view attaches; what is typed is kept.
      invoke: async (command: string, args: any) => {
        (window as any).__invoked.push({ command, ...args, events: undefined });
        if (command === "task_agent_attach")
          callbacks[args.events.id]({
            index: 0,
            message: { kind: "data", data: "agent is ready" },
          });
        return 1;
      },
      transformCallback: (callback: (event: unknown) => void) =>
        callbacks.push(callback) - 1,
    };
    taskSchedulesBackend.list = async () => [];
    taskAgentsBackend.sessions = async () => [
      {
        taskId: "Alpha",
        provider: "claude",
        workMode: "local",
        state: "review",
        workspace: {
          mode: "local",
          workspace: {
            repository: "/work/api",
            worktree: "/data/alpha",
            baseRef: "main",
            branch: "mozaik/alpha",
          },
        },
        messages: [],
        approvals: [],
        terminal: "11111111-1111-4111-8111-111111111111",
        start: {
          model: "opus",
          effort: null,
          extraPrompt: "Keep it **small**",
        },
      },
    ];
  });
  // The events were set up as the page loaded, before the lines above: read the sessions.
  await page.evaluate(async () => {
    const path = "/src/plugins/tasks/agentSessions.ts";
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    await (await import(loaded)).refreshAgentSessions();
  });
  await openTasks(page);
  const card = page
    .locator(".task-row", { hasText: "Alpha" })
    .getByRole("button")
    .first();
  await card.click();
  const details = page.getByRole("complementary", { name: "Task details" });
  // Start work's form stays as it was, locked.
  await details.getByRole("tab", { name: "Agent" }).click();
  const setup = details.getByRole("region", { name: "Agent settings" });
  await expect(setup.getByRole("combobox", { name: /^Agent/ })).toHaveValue(
    "Claude",
  );
  await expect(setup.getByLabel("Model")).toHaveValue("opus");
  await expect(setup.getByLabel("Branch", { exact: true })).toHaveValue(
    "mozaik/alpha",
  );
  await expect(
    setup.getByLabel("Additional prompt").locator("strong"),
  ).toHaveText("small");
  await expect(
    setup.locator("input:enabled, select:enabled, textarea, button"),
  ).toHaveCount(0);
  await details.getByRole("tab", { name: "Session" }).click();
  // The agent's own terminal: it attaches, shows what was printed and takes keys.
  const terminal = details.getByRole("group", { name: "Agent terminal" });
  await expect(terminal.locator(".xterm-rows")).toContainText("agent is ready");
  await page.keyboard.type("go on");
  await page.keyboard.press("Escape");
  const typed = () =>
    page.evaluate(() =>
      (window as any).__invoked
        .filter((call: any) => call.command === "write_terminal")
        .map((call: any) => call.data)
        .join(""),
    );
  await expect.poll(typed).toBe("go on\x1b");
  await expect(details).toBeVisible();
  // Another tab and back shows the same terminal, not a new one.
  await details.getByRole("tab", { name: "Agent" }).click();
  await expect(terminal).toHaveCount(0);
  await details.getByRole("tab", { name: "Session" }).click();
  await expect(terminal.locator(".xterm-rows")).toContainText("agent is ready");
  expect(
    await page.evaluate(
      () =>
        (window as any).__invoked.filter(
          (call: any) => call.command === "task_agent_attach",
        ).length,
    ),
  ).toBe(1);
  // Expanded, it lies over the whole board.
  const board = (await page.locator(".tasks").boundingBox())!.width;
  await details.getByRole("button", { name: "Expand" }).click();
  await expect
    .poll(async () => (await details.boundingBox())!.width)
    .toBeGreaterThan(board - 4);
  await page.screenshot({ path: "test-results/agent-terminal-expanded.png" });
  await details.getByRole("button", { name: "Restore" }).click();
  await page.screenshot({ path: "test-results/agent-terminal.png" });

  const handle = details.getByRole("separator", {
    name: "Resize task details",
  });
  const width = async () => (await details.boundingBox())!.width;
  await expect
    .poll(async () => (await details.boundingBox())!.x + (await width()))
    .toBeLessThanOrEqual(1400);
  const before = await width();
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + 2, grip.y + 200);
  await page.mouse.down();
  await page.mouse.move(grip.x - 120, grip.y + 200);
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThan(before + 100);
  const wider = await width();
  // The width stays for the next card opened.
  await details.getByRole("button", { name: "Close task details" }).click();
  await card.click();
  await expect.poll(width).toBeCloseTo(wider, -1);
  await handle.dblclick();
  await expect.poll(width).toBeCloseTo(before, -1);
});

test("a card's dot and the details say where its agent session stands, and a stopped one is moved by hand", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1500, height: 820 });
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, "jira");
  await installIntegrationFakes(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { taskAgentsBackend, taskSchedulesBackend } = await import(
      loaded("/src/services/taskAgents.ts")
    );
    const w = window as any;
    w.isTauri = true;
    const callbacks: ((event: unknown) => void)[] = [];
    w.__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: any) => {
        if (command === "task_agent_attach")
          callbacks[args.events.id]({
            index: 0,
            message: { kind: "data", data: "agent is ready" },
          });
        return 1;
      },
      transformCallback: (callback: (event: unknown) => void) =>
        callbacks.push(callback) - 1,
    };
    const doc = w.__tasks.doc;
    const add = (title: string, status: string, orderKey: number) =>
      doc.tasks.push({ ...doc.tasks[0], id: title, title, status, orderKey });
    add("Needs me", "in_progress", 1);
    add("Reviewed", "in_review", 0);
    add("Closed terminal", "in_review", 1);
    add("Finished", "done", 0);
    const mr = (state: string | null) => ({
      mode: "remote",
      workspace: {
        gitlabOrigin: "https://git.example",
        projectId: 1,
        targetBranch: "main",
        sourceBranch: "mozaik/x",
        mergeRequestIid: state ? 12 : null,
        mergeRequestUrl: state ? "https://git.example/mr/12" : null,
        mergeRequestState: state,
      },
    });
    const session = (taskId: string, state: string, more = {}) => ({
      taskId,
      provider: "claude",
      state,
      workspace: mr(null),
      messages: [],
      approvals: [],
      terminal: null,
      ...more,
    });
    const terminal = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
    w.__sessions = [
      session("Delta", "running", { terminal: terminal(1) }),
      session("Needs me", "needs_input", { terminal: terminal(2) }),
      session("Issue", "cancelled"),
      session("Reviewed", "review", {
        terminal: terminal(3),
        workspace: mr("opened"),
      }),
      session("Closed terminal", "review", { workspace: mr("merged") }),
      session("Finished", "closed", { workspace: mr("merged") }),
    ];
    w.__done = [];
    const note = (name: string) => async (id: string) => {
      w.__done.push([name, id]);
      return {};
    };
    taskSchedulesBackend.list = async () => [];
    taskAgentsBackend.sessions = async () => structuredClone(w.__sessions);
    taskAgentsBackend.refreshMergeRequest = async () => {};
    for (const name of ["toReview", "complete", "retryPublish"])
      (taskAgentsBackend as any)[name] = note(name);
    // Ended work leaves the sessions; what could not be removed is named.
    for (const name of ["cancel", "discard"])
      (taskAgentsBackend as any)[name] = async (id: string) => {
        w.__done.push([name, id]);
        w.__sessions = w.__sessions.filter((s: any) => s.taskId !== id);
        return id === "Finished" ? "It was kept in /data/finished." : null;
      };
    taskAgentsBackend.stop = async () => {
      throw new Error("The agent did not stop");
    };
  });
  await page.evaluate(async () => {
    const path = "/src/plugins/tasks/agentSessions.ts";
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    await (await import(loaded)).refreshAgentSessions();
  });
  await openTasks(page);
  const row = (title: string) => page.locator(".task-row", { hasText: title });
  for (const [title, presence] of [
    ["Delta", "working"],
    ["Needs me", "waiting"],
    ["Reviewed", "open"],
    ["Closed terminal", "idle"],
    ["Imported issue", "idle"],
  ])
    await expect(
      row(title).locator(`.task-dot.presence-${presence}`),
    ).toBeVisible();
  await expect(row("Alpha").locator(".task-dot")).toHaveCount(0);
  await expect(row("Finished").locator(".task-dot")).toHaveCount(0);
  await expect(row("Delta").locator(".task-open")).toHaveAccessibleDescription(
    /The agent is working/,
  );
  // The dot is centered above the priority icon, on the title's line.
  const middle = async (selector: string) => {
    const box = (await row("Delta").locator(selector).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const dot = await middle(".task-dot");
  expect(Math.abs(dot.x - (await middle(".task-priority")).x)).toBeLessThan(1);
  expect(Math.abs(dot.y - (await middle(".task-title")).y)).toBeLessThan(1.5);
  await page.screenshot({ path: "test-results/task-board-sessions.png" });

  // The details open on Task; Session holds the agent's state and actions.
  const details = page.getByRole("complementary", { name: "Task details" });
  const work = details.getByRole("region", { name: "Agent work" });
  const tab = (name: string) =>
    details.getByRole("tab", { name, exact: true }).click();
  await row("Reviewed").locator(".task-open").click();
  await expect(
    details.getByRole("textbox", { name: "Task title" }),
  ).toHaveValue("Reviewed");
  await tab("Session");
  await expect(work).toContainText("Ready for Review");
  await expect(work.getByRole("button", { name: "Finish" })).toBeVisible();
  await expect(
    work.getByRole("button", { name: "Open merge request" }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/task-session-review.png" });

  // A working agent keeps its card; a stopped one's is the user's.
  const status = details.getByRole("combobox", { name: "Status" });
  const done = () => page.evaluate(() => (window as any).__done);
  await row("Delta").locator(".task-open").click();
  await expect(status.locator("option:disabled")).toHaveCount(3);
  await tab("Session");
  await expect(work).toContainText("Working");
  // A failed action is the window's notice, not a line in the details.
  const toasts = page.locator(".toast:not(.leaving)");
  await work.getByRole("button", { name: "Stop agent" }).click();
  await expect(toasts).toContainText("The agent did not stop");
  await expect(work.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(page.locator(".toast")).toHaveCount(0);
  // Cancel asks in the corner, then ends the running work and takes the card to To Do.
  await work.getByRole("button", { name: "Cancel" }).click();
  await expect(toasts).toContainText("the task goes back to To Do");
  await expect(
    toasts.getByRole("button", { name: "Keep as is" }),
  ).toBeFocused();
  await page.screenshot({ path: "test-results/task-cancel-question.png" });
  await page.keyboard.press("Escape");
  await expect(toasts).toHaveCount(0);
  await expect(details).toBeVisible();
  expect(await done()).toEqual([]);
  await work.getByRole("button", { name: "Cancel" }).click();
  await toasts.getByRole("button", { name: "Move to To Do" }).click();
  await expect.poll(done).toEqual([["cancel", "Delta"]]);
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(titles(page, "To Do")).toContainText(["Delta"]);
  await page.evaluate(() => ((window as any).__done = []));
  await row("Imported issue").locator(".task-open").click();
  await page.screenshot({ path: "test-results/task-detail.png" });
  await tab("Session");
  await expect(work).toContainText("Stopped");
  await expect(work.getByRole("button", { name: "Continue" })).toBeVisible();
  await page.screenshot({ path: "test-results/task-session-stopped.png" });
  await tab("Task");
  await status.selectOption("in_review");
  await expect.poll(done).toEqual([["toReview", "Issue"]]);
  // Finishing work that was not committed asks first.
  await status.selectOption("done");
  await toasts.getByRole("button", { name: "Keep as is" }).click();
  expect(await done()).toHaveLength(1);
  await status.selectOption("done");
  await toasts.getByRole("button", { name: "Mark Done" }).click();
  await expect.poll(done).toContainEqual(["complete", "Issue"]);

  // Back to To Do ends the session, for a finished task too.
  await details.getByRole("button", { name: "Close task details" }).click();
  await page.getByRole("button", { name: "Show 1 task" }).click();
  await row("Finished").locator(".task-open").click();
  await expect(status.locator("option:disabled")).toHaveCount(2);
  await status.selectOption("todo");
  await toasts.getByRole("button", { name: "Move to To Do" }).click();
  await expect.poll(done).toContainEqual(["cancel", "Finished"]);
  await expect(
    titles(page, "To Do").filter({ hasText: "Finished" }),
  ).toHaveCount(1);
  await expect(toasts).toContainText("It was kept in /data/finished.");
});

test("Clear Done deletes tasks whose agent folder could not be removed", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { taskAgentsBackend, taskSchedulesBackend } = await import(
      loaded("/src/services/taskAgents.ts")
    );
    const w = window as any;
    w.isTauri = true;
    w.__TAURI_INTERNALS__ = {
      invoke: async () => 1,
      transformCallback: () => 0,
    };
    w.__forced = [];
    const template = w.__tasks.doc.tasks[0] ?? {
      descriptionMarkdown: "",
      priority: "medium",
      labels: [],
    };
    w.__tasks.doc.tasks = ["Kept", "Broken"].map((id, orderKey) => ({
      ...template,
      id,
      title: id,
      status: "done",
      orderKey,
    }));
    taskSchedulesBackend.list = async () => [];
    taskAgentsBackend.sessions = async () =>
      ["Kept", "Broken"].map((taskId) => ({
        taskId,
        provider: "claude",
        state: "closed",
        workspace: { mode: "local", workspace: { branch: "x" } },
        messages: [],
        approvals: [],
        terminal: null,
      })) as any;
    taskAgentsBackend.discard = async (id: string, force?: boolean) => {
      w.__forced.push([id, force]);
      if (id === "Broken") throw new Error("not a git repository");
      return "It was kept in /data/kept.";
    };
    await (
      await import(loaded("/src/plugins/tasks/agentSessions.ts"))
    ).refreshAgentSessions();
  });
  await openTasks(page);
  await section(page, "Done").getByRole("button", { name: "Clear" }).click();
  await page
    .getByRole("dialog", { name: "Clear Done tasks" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect.poll(async () => (await fake(page)).tasks).toHaveLength(0);
  expect(await page.evaluate(() => (window as any).__forced)).toEqual([
    ["Kept", true],
    ["Broken", true],
  ]);
  const toast = page.locator(".toast");
  await expect(toast).toContainText("It was kept in /data/kept.");
  await expect(toast).toContainText("not a git repository");
});
