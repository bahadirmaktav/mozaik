import { test, expect } from "@playwright/test";
import { fakeAgents, invoked, openAgent, start } from "./agent-support";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
});

const session = "bbbbbbbb-0000-4000-8000-000000000001";
const profiles = [
  { name: ".claude", isDefault: true },
  { name: ".claude-work", isDefault: false },
];

test("an open session comes back in the Claude profile it ran in", async ({
  page,
}) => {
  await fakeAgents(page, [
    {
      kind: "claude",
      folder: "/work/web",
      session,
      title: "Work account",
      used: Date.now() - 60000,
      open: true,
      profile: ".claude-work",
    },
  ]);
  await page.evaluate((p) => ((window as any).__profiles = p), profiles);
  await openAgent(page);
  await expect(
    page.getByRole("button", { name: "Claude profile: .claude-work" }),
  ).toBeVisible();
  await expect
    .poll(async () => (await invoked(page, "agent_transcript"))[0])
    .toMatchObject({ session, profile: ".claude-work" });
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Go on");
  await box.press("Enter");
  await expect
    .poll(async () => (await invoked(page, "agent_remember")).at(-1))
    .toMatchObject({ session, profile: ".claude-work", open: true });
  expect((await invoked(page, "agent_start")).at(-1)).toMatchObject({
    resume: true,
    session,
    profile: ".claude-work",
  });
});

test("every profile's conversations are listed, and one opens in its own", async ({
  page,
}) => {
  await fakeAgents(page);
  await page.evaluate((p) => ((window as any).__profiles = p), profiles);
  await openAgent(page);
  await start(page, "Claude Code");
  await page.getByRole("button", { name: "Conversations in api" }).click();
  const list = page.getByRole("dialog", { name: "Conversations" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await list.getByRole("button", { name: /^Work account/ }).click();
  await expect(
    page.getByRole("button", { name: "Claude profile: .claude-work" }),
  ).toBeVisible();
  expect((await invoked(page, "agent_transcript")).at(-1)).toMatchObject({
    session,
    profile: ".claude-work",
  });
});

test("closing a session nothing was written to keeps nothing", async ({
  page,
}) => {
  await fakeAgents(page);
  await openAgent(page);
  await start(page, "Claude Code");
  await expect(
    page.getByRole("button", { name: "MCP servers: 1 connected" }),
  ).toBeVisible();
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  await sessions.getByText("New session").last().hover();
  await sessions.getByRole("button", { name: /^Close/ }).click();
  await expect(sessions.getByText("No sessions")).toBeVisible();
  expect(await invoked(page, "agent_remember")).toHaveLength(0);
});
