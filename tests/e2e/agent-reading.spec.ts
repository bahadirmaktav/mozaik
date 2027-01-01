import { test, expect } from "@playwright/test";
import { fakeAgents, openAgent, shoot } from "./agent-support";

test("pictures of an answer and of a message open over the window", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await fakeAgents(page, [
    {
      kind: "claude",
      folder: "/work/api",
      session: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "A chart",
      used: Date.now() - 60000,
    },
  ]);
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "teal";
    context.fillRect(0, 0, 320, 200);
    const data = canvas.toDataURL("image/png").split(",")[1];
    const path = "/src/services/drawings.ts";
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { drawingsBackend } = await import(url);
    const w = window as unknown as Record<string, unknown>;
    drawingsBackend.readImage = async () =>
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer;
    w.__saved = [];
    drawingsBackend.export = async (_: Blob, name: string) => {
      (w.__saved as string[]).push(name);
      return name;
    };
    w.__transcript = [
      {
        type: "user",
        message: {
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data },
            },
            { type: "text", text: "Draw it" },
          ],
        },
      },
      {
        type: "assistant",
        message: {
          id: "m",
          content: [{ type: "text", text: "Here:\n\n![Chart](out/chart.png)" }],
        },
      },
    ];
  });
  await openAgent(page);
  await page
    .getByRole("navigation", { name: "Sessions" })
    .getByRole("button", { name: /^A chart/ })
    .click();
  for (const label of ["Chart", "Picture 1"]) {
    await page.getByRole("img", { name: label }).click();
    const large = page.getByRole("dialog", { name: label });
    await large.getByRole("button", { name: "Save As…" }).click();
    await expect(large.getByRole("status")).toHaveText("Saved");
    await shoot(page, label);
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);
  }
  await shoot(page, "pictures");
  expect(
    await page.evaluate(
      () => (window as unknown as { __saved: string[] }).__saved,
    ),
  ).toEqual(["chart.png", "Picture 1.png"]);
});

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
