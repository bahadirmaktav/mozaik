import { test, expect } from "@playwright/test";
import { fakeAgents, invoked, openAgent, shoot, start } from "./agent-support";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
});

test("the Agent shows the context before the first message and Claude's MCP servers", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");

  // A new session starts Claude at once (no turn): the plug counts its connected servers, one
  // that was still connecting too, and the ring shows the context, with nothing opened.
  await expect(
    page.getByRole("button", { name: "MCP servers: 1 connected" }),
  ).toContainText("1");
  expect(await invoked(page, "agent_start")).toHaveLength(1);
  const ring = page.getByRole("button", { name: "Context and usage limits" });
  await expect(ring).toContainText("13%");
  await ring.click();
  const facts = page.getByRole("dialog", { name: "Context and usage limits" });
  await expect(facts).toContainText("27k / 200k");
  await expect(ring).toContainText("13%");
  // …and the account's limits, as Claude's `/usage` reads them.
  await expect(facts).toContainText("5-hour limit");
  await expect(facts).toContainText("29%");
  await expect(facts).toContainText("Weekly limit");
  expect(await invoked(page, "agent_send")).toHaveLength(0);
  await page.keyboard.press("Escape");

  // `/mcp` opens the servers instead of going as a message.
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("/mcp");
  await box.press("Enter");
  const servers = page.getByRole("group", { name: "MCP servers" });
  await expect(servers).toContainText("serena");
  await expect(servers).toContainText("Connected · 2 tools · user");
  // Only the servers the user added: not a plugin's.
  await expect(servers).not.toContainText("plugin:tools");
  await expect(
    page.getByRole("button", { name: "MCP servers: 1 connected" }),
  ).toContainText("1");
  await expect(box).toHaveValue("");
  expect(await invoked(page, "agent_send")).toHaveLength(0);

  // A switch turns a server off; the list is read again after Claude's answer.
  await servers.getByRole("switch", { name: "serena" }).click();
  await expect(servers.getByRole("switch", { name: "serena" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await servers.getByRole("switch", { name: "blender" }).click();
  await expect(servers).toContainText("Connected · 2 tools");
  await servers.getByRole("button", { name: "Reconnect blender" }).click();
  expect(
    (await invoked(page, "agent_control")).map((a: any) => [
      a.control,
      a.server,
    ]),
  ).toEqual(
    expect.arrayContaining([
      ["mcpDisable", "serena"],
      ["mcpEnable", "blender"],
      ["mcpReconnect", "blender"],
    ]),
  );

  // The icon opens it too.
  await page.keyboard.press("Escape");
  await expect(servers).toHaveCount(0);
  await page.getByRole("button", { name: /^MCP servers/ }).click();
  await expect(servers).toContainText("blender");
});

test("a saved conversation opened in a started empty session is the one continued", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  await expect(
    page.getByRole("button", { name: "MCP servers: 1 connected" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Conversations in api" }).click();
  await page
    .getByRole("dialog", { name: "Conversations" })
    .getByRole("button", { name: /^Release notes/ })
    .click();
  await expect(page.getByText("Fixed.")).toBeVisible();
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Go on");
  await box.press("Enter");
  await expect
    .poll(async () => (await invoked(page, "agent_send")).length)
    .toBe(1);
  // The empty conversation's process ended; the message starts the saved one.
  const starts = await invoked(page, "agent_start");
  expect(starts).toHaveLength(2);
  expect(starts[1]).toMatchObject({
    resume: true,
    session: "aaaaaaaa-0000-4000-8000-000000000002",
  });
});

test("Claude's models show their versions, the older ones under More models", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  const pill = page.getByRole("button", { name: /^Model and effort/ });
  await expect(pill).toContainText("Opus 5.6");
  await pill.click();
  const models = page.getByRole("menuitemradio");
  await expect(models).toHaveText([/Opus 5\.6/, /Sonnet 5\.6/]);
  await page.getByRole("button", { name: "More models" }).click();
  await expect(models).toHaveCount(4);
  await shoot(page, "13-models");
  // One that takes no effort shows and sends none.
  await page.getByRole("menuitemradio", { name: "Haiku 4.5" }).click();
  await expect(pill).toHaveText("Haiku 4.5");
  await expect(page.getByRole("slider", { name: "Effort" })).toHaveCount(0);
  await page.getByRole("menuitemradio", { name: "Opus 5.5" }).click();
  await expect(pill).toContainText("Opus 5.5 ·");
  await page.keyboard.press("Escape");
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Hello");
  await box.press("Enter");
  await expect
    .poll(async () => (await invoked(page, "agent_start")).at(-1))
    .toMatchObject({ model: "claude-opus-5-5" });
});

// The default is Opus, or (as an account without Opus has it) Sonnet.
for (const usual of ["opus", "sonnet"])
  test(`an Opus Claude gives no entry shows once, with its version (default ${usual})`, async ({
    page,
  }) => {
    await fakeAgents(page);
    await page.evaluate((usual) => ((window as any).__noOpus = usual), usual);
    await openAgent(page);
    await start(page, "Claude Code");
    // The settings name `opus`; Claude's context answer says which one runs.
    const pill = page.getByRole("button", { name: /^Model and effort/ });
    await expect(pill).toContainText("Opus 5.6 ·");
    await pill.click();
    await expect(page.getByRole("menuitemradio")).toHaveText([
      /Opus 5\.6/,
      /Sonnet 5\.6/,
    ]);
  });
