import { test, expect } from "@playwright/test";
import {
  start,
  fake,
  openProject,
  code,
  configureWithGcc,
} from "./ide-support";

test("Testing: tests listed when shown, by suite, run alone or together, a failure's output, debug and go to code", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await page.getByRole("tab", { name: "Testing" }).click();
  const view = page.locator(".testing-view");
  // Showing the view lists the tests; without a configure there is nothing to list.
  await expect(view.getByRole("alert")).toContainText("Configure the project");
  await configureWithGcc(page);
  // Shown again, it lists them; suites are not split by test program.
  await page.getByRole("tab", { name: "Explorer" }).click();
  await page.getByRole("tab", { name: "Testing" }).click();
  const tests = view.getByRole("list", { name: "Tests" });
  await expect(tests.locator(".todo-group")).toHaveText([
    /Math\s*3/,
    /Fixture\s*1/,
  ]);
  await expect(tests.locator(".testing-test")).toHaveText([
    /Adds/,
    /Fails/,
    /Skipped/,
    /Works/,
    /lint/,
  ]);
  expect((await fake(page)).tests).toEqual([]);
  // A suite runs its tests, after building their program.
  const suite = tests.locator(".testing-row", { hasText: "Math" }).first();
  await suite.hover();
  await suite.getByRole("button", { name: "Run Math", exact: true }).click();
  await expect(view).toContainText("5 tests · 1 passed · 1 failed · 1 skipped");
  expect((await fake(page)).tests).toEqual([
    ["Math.Adds", "Math.Fails", "Math.Skipped"],
  ]);
  expect((await fake(page)).cmake.steps).toEqual([
    "configure:all",
    "build:app",
  ]);
  await expect(tests.getByRole("img", { name: "Failed" })).toHaveCount(2);
  await expect(tests.getByRole("img", { name: "Skipped" })).toHaveCount(1);
  await expect(page.getByRole("log", { name: "Tests output" })).toContainText(
    "Expected equality of 2 and 3",
  );
  // A failed test shows its output under the list.
  await tests.locator(".testing-test", { hasText: "Fails" }).click();
  await expect(view.getByLabel("Test output")).toHaveText(
    "math_test.cpp:9: Failure\nExpected equality of 2 and 3",
  );
  // Ctrl and Shift mark several tests; Run on a marked row or the bar runs them all.
  await tests.locator(".testing-test", { hasText: "Adds" }).click();
  await tests
    .locator(".testing-test", { hasText: "Skipped" })
    .click({ modifiers: ["Shift"] });
  await tests
    .locator(".testing-test", { hasText: "Works" })
    .click({ modifiers: ["Control"] });
  await tests
    .locator(".testing-test", { hasText: "Fails" })
    .click({ modifiers: ["Control"] });
  await expect(tests.locator(".testing-row.selected")).toHaveText([
    /Adds/,
    /Skipped/,
    /Works/,
  ]);
  const works = tests.locator(".testing-row", { hasText: "Works" });
  await works.hover();
  await works.getByRole("button", { name: "Run 3 Selected Tests" }).click();
  await expect
    .poll(async () => (await fake(page)).tests.at(-1))
    .toEqual(["Math.Adds", "Math.Skipped", "Fixture.Works"]);
  await expect(
    view.getByRole("button", { name: "Run Selected Tests" }),
  ).toHaveText("3");
  // Suites are marked as tests are, and a marked suite stands for all its tests.
  await tests.locator(".testing-test", { hasText: "lint" }).click();
  await tests
    .locator(".todo-group", { hasText: "Math" })
    .click({ modifiers: ["Control"] });
  await expect(
    tests.locator(".todo-group", { hasText: "Math" }),
  ).toHaveAttribute("aria-expanded", "true");
  // A marked suite shows its tests marked too.
  await expect(tests.locator(".testing-row.selected")).toHaveText([
    /Math/,
    /Adds/,
    /Fails/,
    /Skipped/,
    /lint/,
  ]);
  await expect(
    view.getByRole("button", { name: "Run Selected Tests" }),
  ).toHaveText("4");
  await suite.hover();
  await suite.getByRole("button", { name: "Run 4 Selected Tests" }).click();
  await expect
    .poll(async () => (await fake(page)).tests.at(-1))
    .toEqual(["Math.Adds", "Math.Fails", "Math.Skipped", "lint"]);
  // Ctrl on a test of a marked suite unmarks that test: the suite gives way to the others.
  await tests
    .locator(".testing-test", { hasText: "Fails" })
    .click({ modifiers: ["Control"] });
  await expect(tests.locator(".testing-row.selected")).toHaveText([
    /Adds/,
    /Skipped/,
    /lint/,
  ]);
  await expect(
    view.getByRole("button", { name: "Run Selected Tests" }),
  ).toHaveText("3");
  // Collapse All folds every suite, and the same button opens them again.
  await view.getByRole("button", { name: "Collapse All" }).click();
  await expect(tests.locator(".testing-test")).toHaveText([/lint/]);
  await view.getByRole("button", { name: "Expand All" }).click();
  await expect(tests.locator(".testing-test")).toHaveCount(5);
  // Run All runs every test without a filter.
  await view.getByRole("button", { name: "Run All Tests" }).click();
  // Three tests, and the Fixture suite whose tests all passed.
  await expect(tests.getByRole("img", { name: "Passed" })).toHaveCount(4);
  expect((await fake(page)).tests.at(-1)).toBeNull();
  // Debug runs the program alone with the arguments that select the test.
  const row = tests.locator(".testing-row", { hasText: "Works" });
  await row.hover();
  await row.getByRole("button", { name: "Debug Fixture.Works" }).click();
  await expect
    .poll(async () => (await fake(page)).debug.launches)
    .toEqual([
      {
        target: "app",
        args: [
          "--gtest_filter=Fixture.Works",
          "--gtest_also_run_disabled_tests",
        ],
      },
    ]);
  const lint = tests.locator(".testing-row", { hasText: "lint" });
  await lint.hover();
  await expect(lint.getByRole("button", { name: "Debug lint" })).toBeDisabled();
  // Double-click opens the test's TEST line.
  await page.evaluate(() =>
    (window as any).__ide.disk.set("/proj/src/math_test.cpp", {
      text: "#include <gtest/gtest.h>\n\nTEST(Math, Adds) {\n  EXPECT_EQ(1 + 1, 2);\n}\n",
      revision: "t1",
    }),
  );
  await tests.locator(".testing-test", { hasText: "Adds" }).dblclick();
  await expect(code(page, "math_test.cpp")).toBeVisible();
  // Clear All Results forgets the results; the tests stay listed.
  await view.getByRole("button", { name: "Clear All Results" }).click();
  await expect(tests.getByRole("img", { name: "Passed" })).toHaveCount(0);
  await expect(
    tests.getByRole("img", { name: "Not run" }).first(),
  ).toBeVisible();
  await expect(
    view.getByRole("button", { name: "Clear All Results" }),
  ).toBeDisabled();
});

test("Coverage: a chosen LCOV report by folder, a file's lines read only, then its code", async ({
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
    const backend = (await import(loaded("/src/services/coverage.ts")))
      .coverageBackend;
    const text = [
      "SF:src/main.cpp",
      "FN:3,main",
      "FNDA:1,main",
      "DA:3,1",
      "DA:4,1",
      "DA:5,0",
      "BRDA:4,0,0,1",
      "BRDA:4,0,1,0",
      "end_of_record",
      "SF:/proj/src/util.cpp",
      "FN:3,_Z5twicev",
      "DA:3,0",
      "end_of_record",
      "SF:/usr/include/vector",
      "DA:10,4",
      "end_of_record",
    ].join("\n");
    const fake = { chosen: null as string | null, forgot: 0 };
    (window as any).__coverage = fake;
    const file = () => ({
      path: "/proj/build/coverage.info",
      text,
      modified: 10,
    });
    backend.report = async () => (fake.chosen ? file() : null);
    backend.choose = async () => {
      fake.chosen = "/proj/build/coverage.info";
      return file();
    };
    backend.forget = async () => {
      fake.chosen = null;
      fake.forgot++;
    };
    // util.cpp changed after the report.
    backend.modified = async (paths: string[]) =>
      paths.map((p) => (p.endsWith("util.cpp") ? 20 : 5));
  });
  await page.getByRole("tab", { name: "Coverage" }).click();
  const view = page.locator(".coverage-view");
  await expect(view.locator(".project-hint")).toContainText(
    "Open a coverage report",
  );
  await view.getByRole("button", { name: "Open Coverage Report…" }).click();
  await expect(view.locator(".todo-bar")).toContainText(
    "Lines 60% · Functions 50% · Branches 50%",
  );
  await expect(view.locator(".coverage-source")).toContainText(
    "build/coverage.info",
  );
  const files = view.getByRole("list", { name: "Covered files" });
  await expect(files.locator(".todo-group")).toHaveText([
    /\/usr\/include\s*100%/,
    /src\s*50%/,
  ]);
  await expect(files.locator(".coverage-file")).toHaveText([
    /vector.*100%/,
    /main\.cpp.*66\.7%/,
    /util\.cpp.*0%/,
  ]);
  await expect(
    files
      .locator(".coverage-file", { hasText: "util.cpp" })
      .getByRole("img", { name: "Changed since the report" }),
  ).toBeVisible();
  // A file opens read only among the code editors, its lines coloured by coverage.
  await files.locator(".coverage-file", { hasText: "main.cpp" }).click();
  await expect(
    page.getByRole("tab", { name: "main.cpp (coverage)" }),
  ).toBeVisible();
  const lines = page.getByRole("textbox", { name: "Coverage of main.cpp" });
  await expect(lines).toBeVisible();
  const tab = page.locator(".coverage-file-view");
  await expect(tab.locator(".cm-coverage-covered")).toHaveCount(1);
  await expect(tab.locator(".cm-coverage-partial")).toHaveCount(1);
  await expect(tab.locator(".cm-coverage-uncovered")).toHaveCount(1);
  await expect(tab.locator(".cm-coverage-hits")).toHaveText(["1×", "1×", "0×"]);
  await expect(tab.locator(".code-status")).toHaveText(
    "Lines 66.7% (2/3) · Functions 1/1 · Branches 1/2",
  );
  await lines.click();
  await page.keyboard.type("x");
  await expect(lines).not.toContainText("x");
  // The next uncovered (or partly covered) line, then its code in the editor.
  await page.keyboard.press("Control+Home");
  await tab.getByRole("button", { name: "Next Uncovered Line" }).click();
  await tab.getByRole("button", { name: "Next Uncovered Line" }).click();
  await tab.getByRole("button", { name: "Open in Editor" }).click();
  await expect(code(page, "main.cpp")).toBeFocused();
  await expect(page.locator(".code-editor .cm-line").nth(4)).toHaveText(
    "  return total;",
  );
  // Closing the report forgets it; the file stays.
  await view.getByRole("button", { name: "Close Coverage Report" }).click();
  await expect(view.locator(".project-hint")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__coverage.forgot)).toBe(1);
});
