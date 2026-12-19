import { test, expect } from "@playwright/test";
import {
  installFakeBackend,
  openTasks,
  section,
  titles,
  fake,
  installIntegrationFakes,
} from "./tasks-support";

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
  await details.getByRole("tab", { name: "Task", exact: true }).press("Escape");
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
  // The terminal reaches the details' bottom edge, and a long error leaves its size alone.
  const terminal = work.getByRole("group", { name: "Agent terminal" });
  const before = (await terminal.boundingBox())!;
  const panel = (await details.boundingBox())!;
  expect(
    Math.abs(before.y + before.height - panel.y - panel.height),
  ).toBeLessThan(2);
  const setDelta = (change: object) =>
    page.evaluate(async (change) => {
      const path = "/src/plugins/tasks/agentSessions.ts";
      const loaded =
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path;
      Object.assign((window as any).__sessions[0], change);
      await (await import(loaded)).refreshAgentSessions();
    }, change);
  const error = "git push failed: the remote hung up\n".repeat(30);
  await setDelta({
    state: "publish_failed",
    messages: [{ role: "system", text: error }],
  });
  const note = work.locator(".task-agent-note");
  await expect(note.locator("summary")).toBeVisible();
  expect(await terminal.boundingBox()).toEqual(before);
  await note.locator("summary").click();
  await expect(note.locator("p")).toBeVisible();
  expect(await terminal.boundingBox()).toEqual(before);
  await page.screenshot({ path: "test-results/task-session-error.png" });
  await setDelta({ state: "running", messages: [] });
  await expect(note).toHaveCount(0);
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
  await details.getByRole("tab", { name: "Task", exact: true }).press("Escape");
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
