import { test, expect } from "@playwright/test";
import { closeSettings } from "./settings";
import { newFile } from "./workspace-support";

test("a terminal panel's + adds a terminal with a chosen shell, and terminal tabs can be renamed", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.evaluate(async () => {
    const path = "/src/terminal-core/ShellSetting.tsx";
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((u) => new URL(u).pathname === path) ?? path;
    const module = await import(url);
    module.shellBackend.load = async () => ({
      shells: [
        { id: "pwsh", name: "PowerShell" },
        { id: "bash", name: "Git Bash" },
      ],
      selected: "bash",
      system: "pwsh",
    });
  });
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab")).toHaveCount(1);
  // The + lists the detected shells, the default one marked; the choice joins this panel.
  await page.getByRole("button", { name: "New Terminal" }).click();
  const menu = page.getByRole("menu", { name: "New Terminal" });
  await expect(menu.getByRole("menuitem")).toHaveText([
    "PowerShell",
    "Git Bash (default)",
  ]);
  await menu.getByRole("menuitem", { name: "PowerShell" }).click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  // Rename, from the tab's menu, names the tab in place.
  await page.getByRole("tab").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: "Tab name" });
  await expect(field).toBeFocused();
  await field.fill("Build");
  await field.press("Enter");
  await expect(page.getByRole("tab", { name: "Build (failed)" })).toBeVisible();
  // Escape keeps the name; an emptied name gives back the shell's.
  await page.getByRole("tab").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await field.fill("Other");
  await field.press("Escape");
  await expect(page.getByRole("tab", { name: "Build (failed)" })).toBeVisible();
  await expect(field).toHaveCount(0);
  // Other tools' tabs have no Rename.
  await newFile(page);
  await page.getByRole("tab", { name: /Untitled/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("terminal view keeps its emulator across tab moves and closes cleanly", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await newFile(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  const terminal = page.locator(".terminal-surface");
  await expect(terminal.locator(".xterm")).toBeVisible();
  // Browser runs have no native PTY: the failure is explicit, not a silent empty view.
  await expect(page.locator(".terminal-error")).toContainText(
    "requires the Mozaik desktop app",
  );
  await expect(
    page.getByRole("tab", { name: "Terminal (failed)" }),
  ).toBeVisible();
  await terminal.evaluate((node) => ((node as any).__marker = "kept"));
  await page.locator(".terminal-host").click();
  await page.keyboard.press("Control+Shift+Quote");
  await expect(
    page.getByRole("dialog", { name: "Add to workspace" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const source = await page
    .getByRole("tab", { name: "Terminal (failed)" })
    .boundingBox();
  const target = await page.locator("[data-panel]").first().boundingBox();
  await page.mouse.move(source!.x + 20, source!.y + 10);
  await page.mouse.down();
  await page.mouse.move(
    target!.x + target!.width / 2,
    target!.y + target!.height / 2,
    { steps: 5 },
  );
  await page.mouse.up();
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(2);
  expect(
    await page
      .locator(".terminal-surface")
      .evaluate((n) => (n as any).__marker),
  ).toBe("kept");
  await page.getByRole("tab").first().click();
  await expect(page.locator(".terminal-surface")).toHaveCount(0);
  await page.getByRole("tab", { name: "Terminal (failed)" }).click();
  expect(
    await page
      .locator(".terminal-surface")
      .evaluate((n) => (n as any).__marker),
  ).toBe("kept");
  await page.getByRole("button", { name: "Close tab", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".terminal-surface")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Ctrl+Shift+C in a terminal copies a selection and otherwise closes the panel", async ({
  page,
}) => {
  await page.goto("/");
  await newFile(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  const surface = page.locator(".terminal-surface");
  await expect(surface.locator(".xterm")).toBeVisible();
  await page.locator(".terminal-host").click();
  // Browser runs start no shell, so the selection xterm.js reports is set by hand.
  await surface.evaluate((node) => node.setAttribute("data-selection", ""));
  await page.keyboard.press("Control+Shift+C");
  await expect(page.locator("[data-panel]")).toHaveCount(2);
  await surface.evaluate((node) => node.removeAttribute("data-selection"));
  await page.keyboard.press("Control+Shift+C");
  await expect(page.locator("[data-panel]")).toHaveCount(1);
  await expect(page.locator(".terminal-surface")).toHaveCount(0);
});

test("a right click on a terminal's selection copies it", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.evaluate(() => navigator.clipboard.writeText("before"));
  await newFile(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("term");
  await page.keyboard.press("Enter");
  // Browser runs start no shell: the selection is of a blank line.
  const host = page.locator(".terminal-host");
  const word = { x: 20, y: 12 };
  await expect(async () => {
    await host.dblclick({ position: word });
    await expect(page.locator("[data-selection]")).toHaveCount(1, {
      timeout: 300,
    });
  }).toPass();
  await host.click({ button: "right", position: word });
  await page.getByRole("menuitem", { name: "Copy" }).click();
  await expect(page.getByText("Copied", { exact: true })).toBeVisible();
  await expect(host.locator("textarea")).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .not.toBe("before");
});

test("terminals and file managers start in the folder chosen in settings", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "Terminal" }).click();
  const terminal = settings.getByRole("textbox", {
    name: "Terminal start folder",
  });
  // Empty is the home folder.
  await expect(terminal).toHaveAttribute("placeholder", "Home folder");
  await terminal.fill("projects");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByRole("alert")).toContainText(
    "must be a full path",
  );
  await terminal.fill("  /home/me/projects ");
  // The PowerShell prompt is a .ps1 file; empty keeps the shell's own prompt.
  const prompt = settings.getByRole("textbox", {
    name: "PowerShell prompt file",
  });
  await expect(prompt).toHaveAttribute("placeholder", "Shell's own prompt");
  await prompt.fill("/home/me/prompt.txt");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByRole("alert")).toContainText("a .ps1 file");
  await prompt.fill(" /home/me/prompt.ps1 ");
  // Scrollback costs memory in every terminal: VS Code's 1000 lines unless raised.
  const scrollback = settings.getByRole("combobox", { name: "Scrollback" });
  await expect(scrollback).toHaveValue("1000");
  await scrollback.selectOption("5000");
  await settings.getByRole("tab", { name: "File Manager" }).click();
  await settings
    .getByRole("textbox", { name: "File Manager start folder" })
    .fill("/home/me");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  await expect(settings).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const loaded =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find(
          (url) => new URL(url).pathname === "/src/services/preferences.ts",
        ) ?? "/src/services/preferences.ts";
    const { preferencesBackend } = await import(loaded);
    const terminals =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find(
          (url) => new URL(url).pathname === "/src/terminal-core/scrollback.ts",
        ) ?? "/src/terminal-core/scrollback.ts";
    const { currentScrollback } = await import(terminals);
    return {
      ...(await preferencesBackend.get()),
      applied: currentScrollback(),
    };
  });
  expect(saved.terminalFolder).toBe("/home/me/projects");
  expect(saved.fileManagerFolder).toBe("/home/me");
  expect(saved.powershellPrompt).toBe("/home/me/prompt.ps1");
  expect(saved.terminalScrollback).toBe(5000);
  // The open terminals follow at once (new ones start with it).
  expect(saved.applied).toBe(5000);
});
