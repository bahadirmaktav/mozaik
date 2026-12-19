import { test, expect } from "@playwright/test";
import {
  installFakeBackend,
  openTasks,
  start,
  fake,
  installIntegrationFakes,
} from "./tasks-support";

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
  const actions = (await form
    .getByRole("button", { name: /^Saved prompts/ })
    .boundingBox())!;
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
  await expect(
    page.getByRole("button", { name: "Start", exact: true }),
  ).toBeDisabled();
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
  const startButton = page.getByRole("button", { name: "Start", exact: true });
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
  await page.getByRole("tab", { name: "Task", exact: true }).press("Escape");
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
  await page.getByRole("button", { name: "Start", exact: true }).click();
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
  const when = page.getByRole("button", { name: /^Start time/ });
  await expect(when).toHaveAccessibleName("Start time: now");
  await when.click();
  const picker = page.getByRole("dialog", { name: "Start time" });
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
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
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
  await when.click();
  await picker.getByRole("button", { name: "Clear" }).click();
  await expect(when).toHaveAccessibleName("Start time: now");
  await expect(
    page.getByRole("button", { name: "Start", exact: true }),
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
  await page.getByRole("button", { name: "Start", exact: true }).click();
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
    page.getByRole("button", { name: "Start", exact: true }),
  ).toBeDisabled();
  await form.getByLabel("Source branch").fill("feature/beta");
  await page.getByRole("button", { name: "Start", exact: true }).click();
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

test("a task without a repository starts in its own folder, with a saved prompt added", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, true);
  await installIntegrationFakes(page);
  await openTasks(page);
  const open = async (title: string) => {
    await page
      .locator(".task-row", { hasText: title })
      .getByRole("button")
      .click();
    await page.getByRole("tab", { name: "Agent" }).click();
  };
  const form = page.getByRole("region", { name: "Start work" });
  await open("Alpha");
  await form.getByLabel("Workspace").selectOption("folder");
  // Nothing of a repository is asked.
  for (const label of ["Repository", "Base branch", "Project", "Source branch"])
    await expect(form.getByLabel(label, { exact: true })).toHaveCount(0);

  // The text written for this task is saved under a name.
  const picker = form.getByRole("button", { name: /^Saved prompts/ });
  await expect(picker).toBeDisabled();
  const save = async (name: string, text: string) => {
    await form.getByLabel("Prompt (Markdown)").fill(text);
    await form.getByLabel("Name of the saved prompt").fill(name);
    await form.getByRole("button", { name: "Save prompt" }).click();
    await expect(form.getByLabel("Name of the saved prompt")).toHaveValue("");
    await expect(picker).toHaveAccessibleName("Saved prompts: None selected");
  };
  await save("Turkish", "Answer in Turkish.");
  await save("Tests", "Run the tests.");
  await page.getByRole("tab", { name: "Task", exact: true }).press("Escape");

  // Another task picks them beside its own text, which stays as written.
  await open("Beta");
  await form.getByLabel("Workspace").selectOption("folder");
  await form.getByLabel("Prompt (Markdown)").fill("Be brief.");
  await picker.click();
  await form.getByRole("checkbox", { name: "Turkish" }).check();
  await form.getByRole("checkbox", { name: "Tests" }).check();
  await expect(form.getByLabel("Prompt (Markdown)")).toHaveValue("Be brief.");
  await expect(picker).toHaveAccessibleName("Saved prompts: Tests, Turkish");
  // Escape closes the list only, not the details.
  await page.keyboard.press("Escape");
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  await picker.click();
  // Deleting a saved prompt asks first.
  await form.getByRole("button", { name: "Delete saved prompt Tests" }).click();
  await page
    .getByRole("group", { name: "Delete saved prompt" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(picker).toHaveAccessibleName("Saved prompts: Turkish");

  // Start is there on the Task tab too, and gives the agent what was just typed.
  await page.getByRole("tab", { name: "Task", exact: true }).click();
  await page.getByLabel("Task title").fill("Beta renamed");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__integrations.started))
    .toMatchObject({
      taskId: "Beta",
      prompt: expect.stringMatching(/^Task: Beta renamed\n/),
      extraPrompt: "Answer in Turkish.\n\nBe brief.",
    });
  const started = await page.evaluate(
    () => (window as any).__integrations.started,
  );
  expect(started).not.toHaveProperty("repository");
});
