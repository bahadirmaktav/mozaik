import { test, expect } from "@playwright/test";
import {
  installFakeBackend,
  start,
  section,
  titles,
  fake,
  installIntegrationFakes,
} from "./tasks-support";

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
