import { expect, type Page } from "@playwright/test";

export async function add(page: Page, mode: "tab" | "split" = "tab") {
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("text");
  await page.keyboard.press(mode === "tab" ? "Control+Enter" : "Enter");
  await expect(page.locator(".cm-editor").last()).toBeVisible();
}
/** New File (Ctrl+N, or Ctrl+Shift+N beside): an Untitled tab, unlike an added Text Editor. */
export async function newFile(page: Page, mode: "tab" | "split" = "tab") {
  await expect(page.locator(".titlebar")).toBeVisible();
  const tabs = await page.getByRole("tab").count();
  await page.keyboard.press(mode === "tab" ? "Control+n" : "Control+Shift+n");
  await expect(page.getByRole("tab")).toHaveCount(tabs + 1);
}
