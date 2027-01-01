import { test, expect } from "@playwright/test";
import { start, openProject, tree, code } from "./ide-support";

test("Markdown files preview beside or instead of their source, from the bar or the shortcut", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(() =>
    (window as any).__ide.disk.set("/proj/notes.md", {
      text: "# Title\n\nSome *text*.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n[link](https://example.com)\n",
      revision: "m1",
    }),
  );
  await openProject(page);
  await tree(page)
    .getByRole("treeitem", { name: /^notes.md/ })
    .dblclick();
  const source = code(page, "notes.md");
  const preview = page.getByLabel("Markdown preview", { exact: true }).last();
  const modes = page.getByRole("group", { name: "Markdown preview" });
  // A Markdown file opens as its preview alone.
  await expect(modes.getByRole("button", { name: "Preview" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(source).toBeHidden();
  await modes.getByRole("button", { name: "Split" }).click();
  await expect(page.locator(".md-preview h1")).toHaveText("Title");
  await expect(page.locator(".md-preview td").first()).toHaveText("1");
  // Links stay text: the preview never navigates or loads anything.
  await expect(page.locator(".md-preview a")).toHaveCount(0);
  await expect(page.locator(".md-preview .md-link")).toHaveText("link");
  await expect(source).toBeVisible();
  await page.screenshot({ path: "test-results/ide-markdown.png" });
  // It follows the unsaved text.
  await source.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("## Added\n");
  await expect(page.locator(".md-preview h2")).toHaveText("Added");
  // Ctrl+F in the preview finds in its text, again as the source changes.
  await page.locator(".md-preview h1").click();
  await page.keyboard.press("Control+f");
  const find = page.locator(".md-find");
  const field = find.getByRole("textbox", { name: "Find" });
  await expect(field).toBeFocused();
  await field.fill("added");
  await expect(find.locator(".cm-find-count")).toHaveText("1 of 1");
  await source.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nAdded again\n");
  await expect(find.locator(".cm-find-count")).toHaveText("1 of 2");
  await field.click();
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);
  // The shortcut steps on: preview alone, then the source again.
  await page.keyboard.press("Control+Shift+v");
  await expect(modes.getByRole("button", { name: "Preview" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(source).toBeHidden();
  await modes.getByRole("button", { name: "Source" }).click();
  await expect(page.locator(".md-preview")).toHaveCount(0);
  await expect(source).toBeVisible();
  expect(await preview.count()).toBe(1);
  // Other files have no preview.
  await tree(page).getByRole("treeitem", { name: /^src/ }).click();
  await tree(page)
    .getByRole("treeitem", { name: /^main.cpp/ })
    .dblclick();
  await expect(
    page.getByRole("group", { name: "Markdown preview" }),
  ).toHaveCount(0);
});

test("PlantUML blocks of a preview are pictures, and typing in one starts Java once", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(async () => {
    const path = "/src/services/plantuml.ts";
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((u) => new URL(u).pathname === path) ?? path;
    const { plantumlBackend } = await import(url);
    (window as any).__drawn = [];
    plantumlBackend.render = async (text: string) => {
      (window as any).__drawn.push(text);
      if (text.includes("bad")) throw new Error("Syntax Error?");
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40" onload="window.__ran=1"><script>window.__ran=1</script><rect width="80" height="40"/></svg>';
    };
    (window as any).__ide.disk.set("/proj/notes.md", {
      text: "```plantuml\nA -> B\n```\n\n```puml\n@startuml\nbad\n@enduml\n```\n",
      revision: "m1",
    });
  });
  await openProject(page);
  await tree(page)
    .getByRole("treeitem", { name: /^notes.md/ })
    .dblclick();
  const preview = page.locator(".md-preview");
  const picture = preview.getByRole("img", { name: "PlantUML diagram" });
  await expect(picture).toHaveAttribute("src", /^blob:/);
  await expect(preview.locator(".md-diagram-error")).toHaveText(
    "PlantUML: Syntax Error?",
  );
  await expect(preview.locator("svg:not(.icon), script")).toHaveCount(0);
  const drawn = () => page.evaluate(() => (window as any).__drawn);
  // A block without @startuml gets it; one that has it goes as it is.
  expect(await drawn()).toEqual([
    "@startuml\nA -> B\n@enduml\n",
    "@startuml\nbad\n@enduml",
  ]);
  await page
    .getByRole("group", { name: "Markdown preview" })
    .getByRole("button", { name: "Split" })
    .click();
  await expect(picture).toBeVisible();
  await page.evaluate(() => ((window as any).__drawn = []));
  await code(page, "notes.md").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  // Slower than the preview follows the text, faster than the pause before Java.
  await page.keyboard.type("CDE", { delay: 250 });
  await expect.poll(drawn).toEqual(["@startuml\nA -> BCDE\n@enduml\n"]);
  await expect(picture).toBeVisible();
  expect(await page.evaluate(() => (window as any).__ran)).toBeUndefined();

  // A click shows it over the window: Ctrl+wheel zooms, a drag moves it.
  await picture.click();
  const large = page.getByRole("dialog", { name: "PlantUML diagram" });
  const content = large.locator(".pan-zoom-content");
  await expect(large.getByRole("img")).toBeVisible();
  expect(Math.round((await content.boundingBox())!.width)).toBe(80);
  const box = (await large.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -300);
  await expect(large.locator(".pan-zoom-level")).not.toHaveText("100%");
  const zoomed = (await content.boundingBox())!;
  expect(zoomed.width).toBeGreaterThan(80);
  await page.keyboard.up("Control");
  await page.mouse.down();
  await page.mouse.move(middle.x + 50, middle.y + 30, { steps: 5 });
  await page.mouse.up();
  const moved = async () => {
    const now = (await content.boundingBox())!;
    return [Math.round(now.x - zoomed.x), Math.round(now.y - zoomed.y)];
  };
  await expect.poll(moved).toEqual([50, 30]);
  await page.screenshot({ path: "test-results/markdown-enlarged.png" });
  // The text's Find does not open behind it.
  await page.keyboard.press("Control+f");
  await expect(page.locator(".md-find")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(large).toHaveCount(0);
  const enlarge = preview.getByRole("button", {
    name: "Enlarge PlantUML diagram",
  });
  await expect(enlarge).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(large).toBeVisible();
  await large.getByRole("button", { name: "Close" }).click();
  await expect(large).toHaveCount(0);
});

test("a Markdown preview shows a README's local pictures and opens the files it links to", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { drawingsBackend } = await import(
      loaded("/src/services/drawings.ts")
    );
    (window as any).__pictures = [];
    drawingsBackend.readImage = async (path: string) => {
      (window as any).__pictures.push(path);
      return new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>',
      ).buffer;
    };
    const disk = (window as any).__ide.disk;
    disk.set("/proj/guide.md", {
      text: [
        '<p align="center">',
        '  <img src="./logo.svg" alt="Logo" width="100" onerror="window.__hacked = 1">',
        "  <br><sub>The <b>logo</b></sub>",
        "</p>",
        "",
        "See [the rules](src/../AGENTS.md), [the end](#the-end) or [the web](https://example.com).",
        "",
        "[![Linked](logo.svg)](AGENTS.md)",
        "",
        "![Remote](https://example.com/x.png) <script>window.__hacked = 1</script>",
        "",
        ...Array.from({ length: 80 }, (_, i) => `Line ${i}\n`),
        "## The end",
        "",
      ].join("\n"),
      revision: "g1",
    });
    disk.set("/proj/AGENTS.md", { text: "# Rules\n", revision: "a1" });
  });
  await openProject(page);
  await tree(page)
    .getByRole("treeitem", { name: /^guide.md/ })
    .dblclick();
  const modes = page.getByRole("group", { name: "Markdown preview" });
  await modes.getByRole("button", { name: "Preview" }).click();
  const preview = page.locator(".md-preview");

  // The README layout: a centered local picture, read as bytes, with its caption.
  const picture = preview.getByRole("img", { name: "Logo" });
  await expect(picture).toBeVisible();
  await expect(picture).toHaveAttribute("src", /^blob:/);
  expect(await picture.evaluate((img) => img.style.width)).toBe("100px");
  expect(
    await preview
      .locator("p")
      .first()
      .evaluate((p) => p.style.textAlign),
  ).toBe("center");
  await expect(preview.locator("sub strong")).toHaveText("logo");
  // Only the local file is read (twice under React's development checks).
  expect(
    new Set(await page.evaluate(() => (window as any).__pictures)),
  ).toEqual(new Set(["/proj/logo.svg"]));
  // Web pictures are not loaded, scripts never run, and nothing is an `<a>`.
  await expect(preview.locator(".md-image")).toHaveText("[Remote]");
  await expect(preview.locator("a, script")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__hacked)).toBeUndefined();

  // A click shows it over the window, from where it is saved as the file it is, or copied.
  await page.evaluate(async () => {
    const path = "/src/services/drawings.ts";
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { drawingsBackend } = await import(url);
    drawingsBackend.export = async (
      data: Blob,
      name: string,
      extension: string,
    ) => {
      (window as any).__saved = [await data.text(), name, extension];
      return `/saved/${name}`;
    };
  });
  await picture.click();
  const large = page.getByRole("dialog", { name: "Logo" });
  await expect(large).toBeVisible();
  await large.getByRole("button", { name: "Save As…" }).click();
  await expect(large.getByRole("status")).toHaveText("Saved");
  const saved = await page.evaluate(() => (window as any).__saved);
  expect(saved[0]).toContain('<rect width="200"');
  expect(saved.slice(1)).toEqual(["logo.svg", "svg"]);
  await large.getByRole("button", { name: "Copy" }).click();
  await expect(large.getByRole("status")).toHaveText("Copied");
  expect(
    await page.evaluate(
      async () => (await navigator.clipboard.read())[0].types,
    ),
  ).toContain("image/png");
  await page.keyboard.press("Escape");
  await expect(large).toHaveCount(0);

  // A picture in a link follows the link.
  await preview.getByRole("img", { name: "Linked" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "AGENTS.md" })).toBeVisible();
  await page.getByRole("tab", { name: "guide.md" }).click();

  // A heading link scrolls the preview; a file link opens the file as code.
  const end = preview.getByRole("heading", { name: "The end" });
  await expect(end).not.toBeInViewport();
  await preview.getByRole("link", { name: "the end" }).click();
  await expect(end).toBeInViewport();
  await page.evaluate(async () => {
    const path = "/src/services/web.ts";
    const url =
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((u) => new URL(u).pathname === path) ?? path;
    const module = await import(url);
    (window as any).__opened = [];
    module.webBackend.open = async (address: string) => {
      (window as any).__opened.push(address);
    };
  });
  await preview.getByRole("link", { name: "the web" }).click();
  // A web link opens in the system's browser, once per click.
  expect(await page.evaluate(() => (window as any).__opened)).toHaveLength(1);
  await preview.getByRole("link", { name: "the rules" }).click();
  // Opened as Markdown: its preview.
  await expect(
    page.locator(".md-preview").getByRole("heading", { name: "Rules" }),
  ).toBeVisible();
});
