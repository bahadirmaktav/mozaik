import { test, expect } from "@playwright/test";
import { fakeAgents, invoked, openAgent, shoot, start } from "./agent-support";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
});

test("the Agent sends a message, asks a permission and shows Claude's answer", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await shoot(page, "1-start");
  await start(page, "Claude Code");
  await expect(
    page.getByRole("heading", { name: "What should Claude do in api?" }),
  ).toBeVisible();

  // No "Default": the model and effort Claude's settings name are the ones shown.
  await expect(
    page.getByRole("button", { name: "Model and effort: Opus 5.6 · Medium" }),
  ).toBeVisible();
  // The model, and the effort on a slider under it, in one panel.
  await page.getByRole("button", { name: /^Model and effort/ }).click();
  await expect(
    page.getByRole("menuitemradio", { name: /^Default/ }),
  ).toHaveCount(0);
  await page.getByRole("menuitemradio", { name: /^Opus/ }).click();
  await page.getByRole("slider", { name: "Effort" }).fill("2");
  await shoot(page, "2-menu");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Model and effort: Opus 5.6 · High" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Permissions/ }).click();
  await page.keyboard.press("Escape");

  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Add a greeting");
  await box.press("Enter");
  await expect(page.locator(".agent-user")).toHaveText("Add a greeting");
  await expect(
    page.getByRole("group", { name: "Permission for Edit" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator(".agent-answer table")).toBeVisible();
  await expect(page.getByText("Done in 4.2 s")).toBeVisible();

  // The steps before the answer are one line, opened with a click.
  const steps = page.locator(".agent-steps > button");
  await expect(steps).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".agent-tool")).toHaveCount(0);
  await shoot(page, "2-steps");
  await steps.click();
  await expect(page.locator(".agent-tool")).toHaveCount(2);
  await expect(
    page.getByRole("group", { name: "Permission for Edit" }),
  ).toContainText("Allowed");
  await shoot(page, "2-steps-open");

  // Alt+O opens every step with its output, also from the message box, and closes them again;
  // the answer being read stays where it is.
  await page.setViewportSize({ width: 1100, height: 420 });
  const answer = page.locator(".agent-answer-wrap");
  await page.locator(".agent-messages").evaluate((view) => {
    const top = view.getBoundingClientRect().top;
    const shown = view.querySelector(".agent-answer-wrap")!;
    view.scrollTop += shown.getBoundingClientRect().top - top + 20;
  });
  await page.waitForTimeout(100);
  const before = (await answer.boundingBox())!.y;
  await box.focus();
  await page.keyboard.press("Alt+o");
  await expect(page.getByText("fn main() {}", { exact: true })).toHaveCount(1);
  await expect(page.locator(".agent-tool-body")).toHaveCount(2);
  expect(Math.abs((await answer.boundingBox())!.y - before)).toBeLessThan(2);
  await shoot(page, "2-details");
  await page.keyboard.press("Alt+o");
  await expect(steps).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".agent-tool")).toHaveCount(0);
  await expect(box).toHaveValue("");
  await page.setViewportSize({ width: 1100, height: 760 });

  expect((await invoked(page, "agent_start")).at(-1)).toMatchObject({
    kind: "claude",
    folder: "/work/api",
    model: "opus",
    effort: "high",
    mode: "default",
    resume: false,
  });
  expect((await invoked(page, "agent_permission"))[0]).toMatchObject({
    request: "r1",
    allow: true,
    always: false,
  });

  // The ring shows the turn's context; opened, it shows the context and the limits, read
  // again from Claude.
  const ring = page.getByRole("button", { name: "Context and usage limits" });
  await expect(ring).toContainText(/2[01]%/);
  await ring.click();
  const facts = page.getByRole("dialog", { name: "Context and usage limits" });
  await expect(facts).toContainText("27k / 200k");
  await expect(facts).toContainText("5-hour limit29%");
});

test("the Agent lists sessions of Claude and Codex and switches between them", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  await page
    .getByRole("textbox", { name: "Message to Claude" })
    .fill("Add a greeting");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByText("Done in 4.2 s")).toBeVisible();

  // A Codex session in the same folder, from the folder's row in the list.
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  await sessions.getByText("api", { exact: true }).hover();
  await sessions.getByRole("button", { name: "New session in api" }).click();
  await page.getByRole("menuitem", { name: "Codex" }).click();
  await expect(
    page.getByRole("heading", { name: "What should Codex do in api?" }),
  ).toBeVisible();
  // Codex's models come from its own list; its default is named.
  await expect(
    page.getByRole("button", { name: "Model and effort: GPT-6 Luna · Medium" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Model and effort/ }).click();
  // Its effort levels are the model's own (Low, Medium, High), its default level picked.
  const slider = page.getByRole("slider", { name: "Effort" });
  await expect(slider).toHaveAttribute("max", "2");
  await expect(slider).toHaveValue("1");
  await expect(
    page.getByRole("menuitemradio", { name: "GPT-6 Luna" }),
  ).toBeChecked();
  await page.keyboard.press("Escape");
  await page
    .getByRole("textbox", { name: "Message to Codex" })
    .fill("Run the tests");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("group", { name: "Permission for Shell" }),
  ).toBeVisible();
  await expect(
    sessions.getByRole("button", {
      name: "Run the tests, Codex, needs permission",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Allow for this session" }).click();
  await expect(page.getByText("All tests pass.")).toBeVisible();
  // The allowed request is one of the steps before the answer.
  await page.locator(".agent-steps > button").click();
  await expect(page.getByText("Codex wants to use Shell")).toBeVisible();
  await shoot(page, "3-sessions");

  const starts = await invoked(page, "agent_start");
  expect(starts[1]).toMatchObject({ kind: "codex", model: "gpt-6-luna" });
  expect((await invoked(page, "agent_send"))[1]).toMatchObject({
    text: "Run the tests",
    model: "gpt-6-luna",
  });
  expect((await invoked(page, "agent_permission"))[1]).toMatchObject({
    request: "0",
    allow: true,
    always: true,
  });

  // Back to Claude's session: its conversation is still there.
  await sessions.getByRole("button", { name: /^Add a greeting/ }).click();
  await expect(page.locator(".agent-answer table")).toBeVisible();
  await expect(sessions.getByRole("listitem")).toHaveCount(2);
  await sessions.getByText("Run the tests").hover();
  await sessions.getByRole("button", { name: "Close: Run the tests" }).click();
  expect(await invoked(page, "agent_stop")).toHaveLength(1);
  // A closed session stays in the list, to continue later.
  await expect(
    sessions.getByRole("button", { name: "Remove from list: Run the tests" }),
  ).toBeAttached();
});

test("the Agent's conversations open, take a name and move to the Trash", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  await page.getByRole("button", { name: "Conversations in api" }).click();
  const list = page.getByRole("dialog", { name: "Conversations" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await page
    .getByRole("textbox", { name: "Search conversations" })
    .fill("release");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("textbox", { name: "Search conversations" }).fill("");

  await list.getByRole("button", { name: "Rename Release notes" }).click();
  const name = list.getByRole("textbox", { name: "Conversation name" });
  await name.fill("Release 0.32");
  await name.press("Enter");
  await expect(list.getByText("Release 0.32")).toBeVisible();

  // Deleting asks in its row first.
  await list.getByRole("button", { name: "Delete Fix the login bug" }).click();
  await list.getByRole("button", { name: "Cancel" }).click();
  await list.getByRole("button", { name: "Delete Fix the login bug" }).click();
  await list.getByRole("button", { name: "Move to Trash" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  const calls = await page.evaluate(() =>
    (window as any).__invoked
      .filter((c: any) => c.command.endsWith("_conversation"))
      .map((c: any) => [c.command, c.kind, c.session, c.title ?? null]),
  );
  expect(calls).toEqual([
    [
      "agent_rename_conversation",
      "claude",
      "aaaaaaaa-0000-4000-8000-000000000002",
      "Release 0.32",
    ],
    [
      "agent_delete_conversation",
      "claude",
      "aaaaaaaa-0000-4000-8000-000000000001",
      null,
    ],
  ]);

  // Opening one shows it again, in the empty session it was asked from.
  await list.getByRole("button", { name: /^Release 0\.32/ }).click();
  await expect(page.getByText("Fixed.")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Sessions" }).getByRole("listitem"),
  ).toHaveCount(1);

  // All of them go at once, after a confirmation.
  await page.getByRole("button", { name: "Conversations in api" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await list.getByRole("button", { name: "Remove all conversations" }).click();
  await list.getByRole("button", { name: "Cancel" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await list.getByRole("button", { name: "Remove all conversations" }).click();
  await list.getByRole("button", { name: "Remove all" }).click();
  // The open one goes too, and its session with it.
  await expect
    .poll(async () => (await invoked(page, "agent_delete_conversation")).length)
    .toBe(3);
  await expect(
    page
      .getByRole("navigation", { name: "Sessions" })
      .getByText("Release 0.32"),
  ).toHaveCount(0);
});

test("the Agent runs an OpenCode session: a permission, its answer and its commands", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "OpenCode");
  const box = page.getByRole("textbox", { name: "Message to OpenCode" });
  await box.fill("Run the tests");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("group", { name: "Permission for Shell" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByText("Tests pass.")).toBeVisible();
  // OpenCode's model is named, and it takes no effort level.
  await page
    .getByRole("button", { name: "Model: opencode/big-pickle" })
    .click();
  await expect(page.getByRole("slider", { name: "Effort" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Its commands come from OpenCode and run through its API with what follows them.
  await box.fill("/rev");
  await expect(page.getByRole("option", { name: /^\/review/ })).toBeVisible();
  await box.fill("/review the parser");
  await page.keyboard.press("Enter");
  await expect(page.getByText("The review found nothing.")).toBeVisible();
  expect((await invoked(page, "agent_start"))[0]).toMatchObject({
    kind: "opencode",
    model: null,
  });
  expect((await invoked(page, "agent_permission"))[0]).toMatchObject({
    request: "per_1",
    allow: true,
    always: false,
  });
  expect((await invoked(page, "agent_command"))[0]).toMatchObject({
    name: "review",
    arguments: "the parser",
    model: "opencode/big-pickle",
  });
});

test("the Agent's list keeps its order as sessions open, close and go", async ({
  page,
}) => {
  await fakeAgents(
    page,
    [
      ["web", "Web one"],
      ["web", "Web two"],
      ["api", "Api one"],
      ["api", "Api two"],
    ].map(([folder, title], index) => ({
      kind: "claude" as const,
      folder: `/work/${folder}`,
      session: `aaaaaaaa-0000-4000-8000-00000000000${index}`,
      title,
      used: Date.now() - (index + 1) * 3600000,
    })),
  );
  await openAgent(page);
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  const order = async () =>
    (await sessions.innerText()).match(/(Web|Api) (one|two)/g);
  const all = ["Web one", "Web two", "Api one", "Api two"];
  await expect.poll(order).toEqual(all);

  // Opened from the lower folder, then closed.
  await sessions.getByRole("button", { name: /^Api two/ }).click();
  await expect(page.getByText("Fixed.")).toBeVisible();
  expect(await order()).toEqual(all);
  await sessions.getByText("Api two").hover();
  await sessions.getByRole("button", { name: /^Close.*Api two/ }).click();
  await expect(page.getByText("Fixed.")).toHaveCount(0);
  expect(await order()).toEqual(all);

  // The first folder stays first without its newest session.
  await sessions.getByText("Web one").hover();
  await sessions
    .getByRole("button", { name: "Remove from list: Web one" })
    .click();
  await expect.poll(order).toEqual(all.slice(1));

  // A new session is the last of its folder, and stays there once it is written to.
  await sessions.getByText("web", { exact: true }).hover();
  await sessions.getByRole("button", { name: "New session in web" }).click();
  await page.getByRole("menuitem", { name: "Claude Code" }).click();
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Something new");
  await box.press("Enter");
  await expect(page.locator(".agent-user")).toHaveText("Something new");
  const rows = sessions.getByRole("list").first().getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Web two");
  await expect(rows.nth(1)).toContainText("Something new");
});

test("the Agent opens on its list of sessions and continues one", async ({
  page,
}) => {
  await fakeAgents(page, [
    {
      kind: "codex",
      folder: "/work/web",
      session: "01a2cd42-f690-7ad0-aacb-8c3f4c6cddc8",
      title: "Migrate the API",
      used: Date.now() - 2 * 3600000,
    },
    {
      kind: "claude",
      folder: "/work/api",
      session: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "Fix the login bug",
      used: Date.now() - 26 * 3600000,
    },
  ]);
  await openAgent(page);
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  await expect(sessions.getByText("web", { exact: true })).toBeVisible();
  await expect(sessions.getByText("2h")).toBeVisible();
  await shoot(page, "6-list");

  await sessions.getByRole("button", { name: /^Migrate the API/ }).click();
  await expect(page.getByText("Migrated.")).toBeVisible();
  await expect(
    sessions.getByRole("button", { name: "Migrate the API, Codex" }),
  ).toHaveAttribute("aria-current", "true");
  expect((await invoked(page, "agent_remember"))[0]).toMatchObject({
    kind: "codex",
    folder: "/work/web",
    session: "01a2cd42-f690-7ad0-aacb-8c3f4c6cddc8",
    touch: true,
  });

  // Removing one from the list keeps its conversation.
  await sessions.getByText("Fix the login bug").hover();
  await sessions
    .getByRole("button", { name: "Remove from list: Fix the login bug" })
    .click();
  await expect(sessions.getByText("Fix the login bug")).toHaveCount(0);
  expect((await invoked(page, "agent_forget"))[0]).toMatchObject({
    session: "aaaaaaaa-0000-4000-8000-000000000001",
  });
});

test("the Agent shows its open sessions again, names one and opens its folder in an IDE", async ({
  page,
}) => {
  await fakeAgents(page, [
    {
      kind: "codex",
      folder: "/work/web",
      session: "01a2cd42-f690-7ad0-aacb-8c3f4c6cddc8",
      title: "Migrate the API",
      used: Date.now() - 2 * 3600000,
      open: true,
    },
  ]);
  await openAgent(page);
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  // Back as it was left: shown and read, but nothing runs until a message is sent.
  await expect(page.getByText("Migrated.")).toBeVisible();
  await expect(
    sessions.getByRole("button", { name: "Migrate the API, Codex" }),
  ).toHaveAttribute("aria-current", "true");
  expect(await invoked(page, "agent_start")).toHaveLength(0);
  await shoot(page, "7-restored");

  await sessions.getByText("Migrate the API").hover();
  await sessions
    .getByRole("button", { name: "Rename Migrate the API" })
    .click();
  const name = sessions.getByRole("textbox", { name: "Session name" });
  await name.fill("API v2");
  await name.press("Enter");
  await expect(sessions.getByText("API v2")).toBeVisible();
  expect((await invoked(page, "agent_rename_conversation"))[0]).toMatchObject({
    kind: "codex",
    session: "01a2cd42-f690-7ad0-aacb-8c3f4c6cddc8",
    title: "API v2",
  });

  await sessions.getByText("web", { exact: true }).hover();
  await sessions.getByRole("button", { name: "Open web in IDE" }).click();
  expect((await invoked(page, "new_workspace"))[0]).toMatchObject({
    ide: "/work/web",
  });

  // A new session's folder comes from the palette: Browse…, then the recent folders.
  await sessions
    .getByRole("button", { name: "New session", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Claude Code" }).click();
  await expect(page.getByText("/work/tools")).toBeVisible();
  await page.getByText("/work/tools").click();
  await expect(
    page.getByRole("heading", { name: "What should Claude do in tools?" }),
  ).toBeVisible();
});

test("the Agent shows each folder's branch, read again on focus", async ({
  page,
}) => {
  await fakeAgents(page);
  await page.evaluate(() => {
    (window as any).__branches = { "/work/api": "main" };
  });
  await openAgent(page);
  await start(page, "Claude Code");
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  await expect(
    sessions.getByRole("button", { name: "api, 1 sessions, on main" }),
  ).toBeVisible();
  await page.evaluate(() => {
    (window as any).__branches = { "/work/api": "feat/agent-branches" };
    window.dispatchEvent(new Event("focus"));
  });
  await expect(sessions.getByText("feat/agent-branches")).toBeVisible();
  await shoot(page, "14-branch");
});

test("the Agent folds a folder's sessions away", async ({ page }) => {
  await fakeAgents(page, [
    {
      kind: "claude",
      folder: "/work/api",
      session: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "Fix the login bug",
      used: Date.now() - 3600000,
    },
  ]);
  await openAgent(page);
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  const folder = sessions.getByRole("button", { name: "api, 1 sessions" });
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect(sessions.getByText("Fix the login bug")).toBeVisible();
  await folder.click();
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await expect(sessions.getByText("Fix the login bug")).toHaveCount(0);
  await folder.click();
  await expect(sessions.getByText("Fix the login bug")).toBeVisible();
});

test("the Agent takes a pasted picture and its list's width is dragged", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  // A screenshot on the clipboard, pasted with Ctrl+V.
  await box.evaluate((element) => {
    const bytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      ),
      (c) => c.charCodeAt(0),
    );
    const data = new DataTransfer();
    data.items.add(new File([bytes], "shot.png", { type: "image/png" }));
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const pictures = page.getByRole("list", { name: "Pictures" });
  await expect(pictures.getByRole("img")).toHaveCount(1);
  await box.fill("What is on this screen?");
  await shoot(page, "8-picture");
  await box.press("Enter");
  await expect(pictures).toHaveCount(0);
  await expect(page.locator(".agent-user img")).toHaveCount(1);
  const sent = (await invoked(page, "agent_send"))[0];
  expect(sent.text).toBe("What is on this screen?");
  expect(sent.pictures).toHaveLength(1);
  expect(sent.pictures[0].mediaType).toBe("image/png");
  expect(sent.pictures[0].data.startsWith("iVBORw0KGgo")).toBe(true);

  const list = page.getByRole("navigation", { name: "Sessions" });
  const before = (await list.boundingBox())!.width;
  const edge = page.getByRole("separator", { name: "Resize sessions" });
  const handle = (await edge.boundingBox())!;
  await page.mouse.move(handle.x + 3, handle.y + 100);
  await page.mouse.down();
  await page.mouse.move(handle.x + 103, handle.y + 100, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.round((await list.boundingBox())!.width))
    .toBe(Math.round(before + 100));
});

test("the Agent highlights an answer's code and copies it", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Add a greeting");
  await box.press("Enter");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const code = page.locator(".agent-code");
  await expect(code.locator(".agent-code-head")).toContainText("rust");
  await expect(code.locator(".tok-keyword").first()).toHaveText("fn");
  await shoot(page, "9-code");
  await code.getByRole("button", { name: "Copy code" }).click();
  await expect(code.getByRole("button", { name: "Copied" })).toBeVisible();
  // The system clipboard may write line ends its own way.
  expect(
    (await page.evaluate(() => navigator.clipboard.readText())).replace(
      /\r\n/g,
      "\n",
    ),
  ).toBe('fn main() {\n    println!("hi");\n}');
});

test("the Agent is one panel: adding it again shows the one there is", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("agent");
  await page.keyboard.press("Enter");
  await expect(page.locator(".agent")).toHaveCount(1);
  expect(await invoked(page, "agent_claim_panel")).toHaveLength(2);
});

test("the Agent offers slash commands as one types them", async ({ page }) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("/");
  // A `/` before the first message starts Claude, whose start names its commands: all of
  // them, described, without its terminal-only ones.
  const list = page.getByRole("listbox", { name: "Commands" });
  await expect(list.getByRole("option")).toHaveCount(59);
  await expect(list.getByRole("option", { name: /\/compact/ })).toContainText(
    "Free up context",
  );
  await expect(list.getByRole("option", { name: /\/doctor/ })).toHaveCount(0);
  expect(await invoked(page, "agent_send")).toHaveLength(0);
  expect((await invoked(page, "agent_start"))[0]).toMatchObject({
    resume: false,
  });
  await box.fill("/con");
  await expect(list.getByRole("option").first()).toContainText("/context");
  await shoot(page, "10-commands");
  await box.press("Enter");
  await expect(box).toHaveValue("/context ");
  await expect(list).toHaveCount(0);
  await box.press("Enter");
  expect((await invoked(page, "agent_send"))[0]).toMatchObject({
    text: "/context",
  });

  // Codex's /review is its protocol's request; its findings are the answer.
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  await sessions.getByText("api", { exact: true }).hover();
  await sessions.getByRole("button", { name: "New session in api" }).click();
  await page.getByRole("menuitem", { name: "Codex" }).click();
  const codex = page.getByRole("textbox", { name: "Message to Codex" });
  await codex.fill("/rev");
  await codex.press("Enter");
  await expect(codex).toHaveValue("/review ");
  await codex.press("Enter");
  await expect(page.getByText("No issues in the changes.")).toBeVisible();
  expect((await invoked(page, "agent_command"))[0]).toMatchObject({
    name: "review",
  });
});

test("the Agent opens the session the IDE asked for and names Claude's profiles", async ({
  page,
}) => {
  await fakeAgents(page);
  await page.evaluate(() => {
    const w = window as any;
    w.__request = ["claude", "/work/web"];
    w.__profiles = [
      { name: ".claude", isDefault: true },
      { name: ".claude-work", isDefault: false },
    ];
  });
  await openAgent(page);
  await expect(
    page.getByRole("heading", { name: "What should Claude do in web?" }),
  ).toBeVisible();
  // The profile in use is named, the default one too: no "Default" entry. Each shows its
  // account, as `claude auth status` reads it.
  await page.getByRole("button", { name: "Claude profile: .claude" }).click();
  const profiles = page.getByRole("menuitemradio");
  await expect(profiles).toHaveCount(2);
  const main = profiles.filter({ hasNotText: ".claude-work" });
  await expect(main).toBeChecked();
  await expect(main).toContainText("Pro");
  await expect(main).toContainText("ada@example.com");
  const work = profiles.filter({ hasText: ".claude-work" });
  await expect(work).toContainText("Not logged in");
  await shoot(page, "12-profiles");
  // Each row logs in (Claude opens the browser) or out, the logout after a second press.
  await page.getByRole("menuitem", { name: "Log in to .claude-work" }).click();
  await expect(work).toContainText("lin@example.com");
  await expect(work).toContainText("Max");
  await page.getByRole("menuitem", { name: "Log out of .claude-work" }).click();
  expect(await invoked(page, "agent_claude_auth")).toHaveLength(1);
  await page
    .getByRole("menuitem", { name: "Confirm logging out of .claude-work" })
    .click();
  await expect(work).toContainText("Not logged in");
  expect(
    (await invoked(page, "agent_claude_auth")).map((a: any) => a.login),
  ).toEqual([true, false]);
  // Another profile starts the empty session again with its account.
  await work.click();
  await expect(
    page.getByRole("button", { name: "Claude profile: .claude-work" }),
  ).toBeVisible();
  await expect
    .poll(async () => (await invoked(page, "agent_start")).at(-1))
    .toMatchObject({ profile: ".claude-work", resume: false });
});
