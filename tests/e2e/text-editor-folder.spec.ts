import { test, expect } from "@playwright/test";

test("the palette's Open Folder opens a Text Editor when the window has none, then uses it", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("section.empty")).toBeVisible();
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const fs = (await import(loaded("/src/services/filesystem.ts"))).fileSystem;
    const recents = (await import(loaded("/src/services/textRecents.ts")))
      .textRecentsBackend;
    recents.list = async () => ({ files: [], folders: ["/notes", "/work"] });
    recents.add = async () => {};
    fs.watch = async () => {};
    fs.list = async (directory: string) => ({
      directory,
      parent: "/",
      crumbs: [],
      separator: "/",
      unreadable: 0,
      fallbackFrom: null,
      entries: [],
    });
  });
  const folders = page.getByRole("dialog", { name: "Open Folder" });
  const openFolder = async () => {
    await page.keyboard.press("Control+Shift+P");
    await page.keyboard.type("Open Folder");
    await page.getByRole("option", { name: /^Open Folder…/ }).click();
  };
  // Calling it off opens nothing.
  await openFolder();
  await expect(folders).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(folders).toHaveCount(0);
  await expect(page.locator("[data-panel]")).toHaveCount(0);

  await openFolder();
  await folders.getByRole("option", { name: /notes/ }).click();
  await expect(
    page.getByRole("complementary", { name: "Folder notes" }),
  ).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText(["notes"]);

  await openFolder();
  await folders.getByRole("option", { name: /work/ }).click();
  await expect(
    page.getByRole("complementary", { name: "Folder work" }),
  ).toBeVisible();
  await expect(page.locator("[data-panel]")).toHaveCount(1);
});
