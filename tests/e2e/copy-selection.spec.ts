import { test, expect, type Page } from "@playwright/test";
import { fakeAgents, openAgent } from "./agent-support";

test.beforeEach(async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await fakeAgents(page, [
    {
      kind: "claude",
      folder: "/work/api",
      session: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "Fix the login bug",
      used: Date.now() - 60000,
    },
  ]);
  await openAgent(page);
  await page.getByRole("button", { name: /^Fix the login bug/ }).click();
  await expect(page.getByText("Fixed.")).toBeVisible();
});

/** On the answer's word: its paragraph is as wide as the chat. */
const word = { x: 10, y: 10 };
const clipboard = (page: Page) =>
  page.evaluate(() => navigator.clipboard.readText());
const tip = (page: Page) => page.getByRole("status").getByText("Copied");

test("Ctrl+C on selected answer text copies it and says so", async ({
  page,
}) => {
  await page.getByText("Fixed.").dblclick({ position: word });
  await page.keyboard.press("Control+c");
  await expect(tip(page)).toBeVisible();
  expect(await clipboard(page)).toContain("Fixed");
  await expect(tip(page)).toHaveCount(0);
});

test("a right click on selected text offers Copy", async ({ page }) => {
  const answer = page.getByText("Fixed.");
  const copy = page.getByRole("menuitem", { name: "Copy" });
  // Without a selection there is no menu.
  await answer.click({ button: "right" });
  await expect(copy).toHaveCount(0);

  await page.evaluate(() => navigator.clipboard.writeText("before"));
  await answer.dblclick({ position: word });
  await answer.click({ button: "right", position: word });
  await expect(copy).toBeVisible();
  await copy.click();
  await expect(tip(page)).toBeVisible();
  expect(await clipboard(page)).toContain("Fixed");
  await expect(copy).toHaveCount(0);

  // A text field copies its own selection, keeps it and the focus, and shows no tip.
  await expect(tip(page)).toHaveCount(0);
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.fill("Draft");
  await box.press("Control+a");
  await box.click({ button: "right", position: { x: 20, y: 10 } });
  await copy.click();
  await expect.poll(() => clipboard(page)).toBe("Draft");
  await expect(box).toBeFocused();
  await expect(tip(page)).toHaveCount(0);
});
