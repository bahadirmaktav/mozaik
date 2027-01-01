import { test, expect } from "@playwright/test";
import { fakeAgents, openAgent } from "./agent-support";

test("Alt+Up and Alt+Down go between the user's messages", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 500 });
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await fakeAgents(page, [
    {
      kind: "claude",
      folder: "/work/api",
      session: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "Long talk",
      used: Date.now() - 60000,
    },
  ]);
  await page.evaluate(() => {
    (window as unknown as { __transcript: unknown }).__transcript = [
      1, 2, 3,
    ].flatMap((n) => [
      { type: "user", message: { content: `Question ${n}` } },
      {
        type: "assistant",
        message: {
          id: `m${n}`,
          content: [{ type: "text", text: "A line.\n\n".repeat(40) }],
        },
      },
    ]);
  });
  await openAgent(page);
  await page
    .getByRole("navigation", { name: "Sessions" })
    .getByRole("button", { name: /^Long talk/ })
    .click();
  const view = page.locator(".agent-messages");
  const question = (n: number) =>
    page.locator(".agent-user", { hasText: `Question ${n}` });
  /** The message is at the top of the view. */
  const at = (n: number) =>
    expect
      .poll(async () =>
        Math.round(
          (await question(n).boundingBox())!.y - (await view.boundingBox())!.y,
        ),
      )
      .toBe(12);
  const end = () =>
    expect
      .poll(() =>
        view.evaluate((v) =>
          Math.round(v.scrollHeight - v.scrollTop - v.clientHeight),
        ),
      )
      .toBeLessThan(2);
  await end();

  // From the message box, and with the keys' text left as it is.
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Draft");
  await page.keyboard.press("Alt+ArrowUp");
  await at(3);
  await page.keyboard.press("Alt+ArrowUp");
  await at(2);
  await page.keyboard.press("Alt+ArrowDown");
  await at(3);
  await page.keyboard.press("Alt+ArrowDown");
  await end();
  await expect(box).toHaveValue("Draft");
  await expect(box).toBeFocused();
});
