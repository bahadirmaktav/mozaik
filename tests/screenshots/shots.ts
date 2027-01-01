import { expect, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";

/** Where the README takes its screenshots from. */
const FOLDER = "docs/assets/screenshots";

/** The GitHub Dark theme, through the palette as a user picks it. */
export async function githubDark(page: Page) {
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">Preferences: Color Theme");
  await page.keyboard.press("Enter");
  const list = page.getByRole("dialog", { name: "Select Color Theme" });
  await list.getByRole("combobox").fill("GitHub Dark");
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--editor")
          .trim(),
      ),
    )
    .toBe("#0d1117");
}

/** The top bar hidden (View: Toggle Top Bar), as the README's screenshots show the panels. */
export async function hideTopBar(page: Page) {
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">View: Toggle Top Bar");
  await page.keyboard.press("Enter");
  await expect(page.locator(".shell.without-top-bar")).toBeVisible();
}

/** The look of every screenshot: GitHub Dark, without the top bar. */
export async function prepare(page: Page) {
  await githubDark(page);
  await hideTopBar(page);
}

/** Saves the page as `<name>.webp` (Chromium encodes it), after the pointer leaves it. */
export async function shoot(page: Page, name: string) {
  await page.mouse.move(1599, 899);
  await page.waitForTimeout(300);
  const png = (await page.screenshot()).toString("base64");
  const webp = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    return canvas.toDataURL("image/webp", 0.9).split(",")[1];
  }, png);
  writeFileSync(`${FOLDER}/${name}.webp`, Buffer.from(webp, "base64"));
}
