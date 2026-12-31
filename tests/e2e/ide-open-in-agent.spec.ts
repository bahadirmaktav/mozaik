import { test, expect } from "@playwright/test";
import { start, openProject } from "./ide-support";

test("the IDE opens its folder in the Agent, the Agent's last used agent picked first", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const agent = (await import(loaded("/src/services/agent.ts"))).agentBackend;
    const windows = (await import(loaded("/src/services/windows.ts")))
      .windowBackend;
    const w = window as any;
    w.__asked = [];
    agent.recents = async () => [
      { kind: "codex", folder: "/web", session: "s", title: "t", used: 1 },
    ];
    agent.requestSession = async (kind: string, folder: string) =>
      void w.__asked.push(["request", kind, folder]);
    windows.openModule = async (module: string) =>
      void w.__asked.push(["open", module]);
  });
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">IDE: Open in Agent");
  await page.keyboard.press("Enter");
  // Codex, the agent of the Agent's last session, is the one Enter takes.
  await expect(
    page.getByRole("dialog", { name: "Open in Agent" }).getByRole("option"),
  ).toHaveCount(3);
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => (window as any).__asked))
    .toEqual([
      ["request", "codex", "/proj"],
      ["open", "agent"],
    ]);
});

test("the IDE's Open Folder offers the folders opened before, then Browse…", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const ide = (await import(loaded("/src/services/ide.ts"))).ideBackend;
    ide.recents = async () => ["/proj", "/work/api"];
  });
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">IDE: Open Folder");
  await page.keyboard.press("Enter");
  const list = page.getByRole("dialog", { name: "Open Folder" });
  await expect(list.getByRole("option")).toHaveCount(3);
  await expect(list.getByRole("option").first()).toContainText("Browse…");
  await expect(list.getByRole("option", { name: /api/ })).toContainText(
    "/work/api",
  );
  await list.getByRole("option", { name: /^Browse…/ }).click();
  // Browse… is the palette's folder browser, as before.
  await expect(page.getByRole("dialog", { name: "Open Folder" })).toBeVisible();
});
