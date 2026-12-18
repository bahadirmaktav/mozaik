import { test, expect } from "@playwright/test";
import { start, diskText, openProject, code, openFile } from "./ide-support";

test("Analysis: clang-tidy on the current file, filtered Problems, a previewed fix, then stale", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("analysis run current");
  await page.keyboard.press("Enter");
  const problems = page.getByRole("list", { name: "Problems" });
  const row = problems.getByRole("button", { name: /can be declared 'const'/ });
  await expect(row).toContainText("misc-const-correctness");
  await expect(row).toContainText("clang-tidy (run)");
  expect(await page.evaluate(() => (window as any).__analyses)).toEqual([
    { file: "/proj/src/main.cpp" },
  ]);
  await expect(page.locator(".ide-status-analysis")).toHaveText(
    "clang-tidy: current",
  );
  // The filter, in the panel's bar, keeps its problems by word, source and severity.
  const filter = page
    .locator(".ide-panel-bar")
    .getByRole("searchbox", { name: "Filter problems" });
  await filter.fill("braces");
  await expect(page.getByText("No problems match the filter.")).toBeVisible();
  await filter.fill("const total");
  await expect(row).toBeVisible();
  await page
    .getByRole("combobox", { name: "Problem severity" })
    .selectOption("1");
  await expect(row).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Problem severity" })
    .selectOption("4");

  // A fix is previewed as a diff and changes the open editor, unsaved and undoable.
  await page.getByRole("button", { name: "Fix…" }).click();
  const preview = page.getByRole("dialog", { name: /Fix: misc-const/ });
  await expect(preview).toContainText("-   int total = foo(1);");
  await expect(preview).toContainText("+   const int total = foo(1);");
  await preview.getByRole("button", { name: "Apply" }).click();
  await expect(code(page, "main.cpp")).toContainText("const int total");
  expect(await diskText(page, "/proj/src/main.cpp")).not.toContain("const");
  // The text changed since the run: the finding is stale and offers no fix.
  await expect(row).toContainText("stale");
  await expect(page.getByRole("button", { name: "Fix…" })).toHaveCount(0);
  await expect(page.locator(".ide-status-analysis")).toHaveText(
    "clang-tidy: stale",
  );
  await page.locator(".ide-status-analysis").click();
  await expect(
    page.getByRole("log", { name: "Analysis output" }),
  ).toContainText("1 warning generated.");
});

test("SonarQube: connect from the view, issues in Problems and the editor, tracked while editing, compared on refresh", async ({
  page,
}) => {
  await start(page, { server: false });
  await openProject(page);
  // The analyzed text is the file on disk, so the base of main.cpp is what is there now.
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const sonar = (await import(loaded("/src/services/sonar.ts"))).sonarBackend;
    const disk = (window as any).__ide.disk;
    sonar.revisionText = async (path: string) => disk.get(path)?.text ?? null;
  });
  await page.getByRole("tab", { name: "SonarQube" }).click();
  // The form starts from the project's sonar-project.properties; the token is typed.
  const url = page.getByRole("textbox", { name: "Server URL" });
  await expect(url).toHaveValue("https://sonar.example.com");
  await expect(page.getByRole("textbox", { name: "Project key" })).toHaveValue(
    "demo",
  );
  await page.getByLabel("Token").fill("squ_secret");
  await page.getByRole("button", { name: "Connect" }).click();

  const issues = page.getByRole("list", { name: "SonarQube issues" });
  await expect(page.locator(".sonar-target")).toContainText(
    "Merge request !42 · main",
  );
  await expect(page.locator(".sonar-gate")).toHaveText(
    "Quality Gate: Failed · 1 condition failed",
  );
  await expect(
    issues.getByRole("button", { name: /Make 'total' const/ }),
  ).toContainText("4:3");
  expect(await page.evaluate(() => (window as any).__sonar.connects)).toEqual([
    {
      url: "https://sonar.example.com",
      projectKey: "demo",
      token: "squ_secret",
    },
  ]);
  // The local branch went with the request.
  expect(await page.evaluate(() => (window as any).__sonar.fetches)).toEqual([
    { branch: "main", mainOnly: false },
  ]);

  // In Problems with the other providers, and drawn in the editor.
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type("analysis show problems");
  await page.keyboard.press("Enter");
  const problems = page.getByRole("list", { name: "Problems" });
  await expect(
    problems.getByRole("button", { name: /Make 'total' const/ }),
  ).toContainText("SonarQube");
  // A click on an issue opens its file at its place.
  await issues.getByRole("button", { name: /Make 'total' const/ }).click();
  const editor = code(page, "main.cpp");
  await expect(editor).toBeVisible();
  await expect(page.locator(".cm-editor .cm-lintRange")).toHaveCount(2);

  // A line added at the top moves the issues below it.
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// note");
  await page.keyboard.press("Enter");
  // The view stays open beside the editor.
  await expect(
    issues.getByRole("button", { name: /Make 'total' const/ }),
  ).toContainText("5:3");
  // Editing an issue's own line puts it under Changed; the other issue stays tracked.
  await editor.click();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.type(" // changed");
  await expect(
    page.getByRole("button", { name: /^Changed, awaiting CI/ }),
  ).toContainText("1");
  await expect(
    issues.getByRole("button", { name: /Return the call directly/ }),
  ).toContainText("6:3");
  await expect(page.locator(".cm-editor .cm-lintRange")).toHaveCount(1);
  await expect(page.locator(".sonar-view .sonar-stale")).toContainText(
    "Make 'total' const",
  );

  // CI analyzed again: one issue fixed, one new, said so and marked.
  await page.getByRole("button", { name: "Refresh SonarQube Results" }).click();
  await expect(page.locator(".sonar-summary")).toHaveText(
    "Since the last refresh: 1 fixed, 1 new",
  );
  await expect(
    issues.getByRole("button", { name: /Include what you use/ }),
  ).toContainText("new");
});

test("the minimap marks the lines with errors, not those with warnings", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  const view = code(page, "main.cpp");
  await view.click();
  const canvas = page.locator(".code-editor .cm-minimap canvas");
  // The rows of the canvas with the errors' solid mark at its right edge.
  const marked = () =>
    canvas.evaluate((c) => {
      const element = c as HTMLCanvasElement;
      const { data } = element
        .getContext("2d")!
        .getImageData(element.width - 1, 0, 1, element.height);
      let rows = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] === 255) rows++;
      return rows / devicePixelRatio;
    });
  await expect.poll(marked).toBe(0);
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nint x = bogus;");
  await expect(page.locator(".ide-status-problems")).toContainText("⊗ 1");
  await expect.poll(marked).toBe(3);
  await page.screenshot({ path: "test-results/ide-minimap-error.png" });
  await page.keyboard.press("Shift+Home");
  await page.keyboard.type("// many warnings");
  await expect(page.locator(".ide-status-problems")).toContainText("⚠ 500");
  await expect.poll(marked).toBe(0);
});

test("a long Problems list renders the rows in view and scrolls through all of them", async ({
  page,
}) => {
  await start(page, { server: true });
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await expect(page.locator(".code-status")).toHaveText("clangd");
  await code(page, "main.cpp").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n// many warnings");
  await expect(page.locator(".ide-status-problems")).toContainText("⚠ 500");
  await page.locator(".ide-status-problems").click();
  const list = page.getByRole("list", { name: "Problems" });
  const rows = list.locator(".problem");
  await expect(rows.first()).toContainText("warning number 0");
  expect(await rows.count()).toBeLessThan(100);
  await page.screenshot({ path: "test-results/ide-problems-long.png" });
  await page
    .locator(".problems")
    .evaluate((scroller) => (scroller.scrollTop = scroller.scrollHeight));
  await expect(list.getByText("warning number 499")).toBeVisible();
  // The filter looks through every problem; scrolled far down, the shorter list still shows.
  await page
    .getByRole("searchbox", { name: "Filter problems" })
    .fill("number 7");
  await expect(list.getByText("warning number 497")).toBeVisible();
  await expect(page.locator(".problems-filter")).toContainText("95 of 500");
});
