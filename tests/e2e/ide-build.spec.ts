import { test, expect } from "@playwright/test";
import { closeSettings } from "./settings";
import { start, fake, openProject, tree, code } from "./ide-support";

test("CMake files are highlighted and complete commands, keywords and their targets", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(() =>
    (window as any).__ide.disk.set("/proj/CMakeLists.txt", {
      text: 'project(demo)\nadd_library(core STATIC src/util.cpp)\nmessage(STATUS "${CMAKE_BUILD_TYPE}")\n',
      revision: "c1",
    }),
  );
  await openProject(page);
  await tree(page)
    .getByRole("treeitem", { name: /^CMakeLists.txt/ })
    .dblclick();
  const view = code(page, "CMakeLists.txt");
  await expect(view).toBeVisible();
  // The variable reference is colored apart from the string around it.
  const variable = view.locator("span", {
    hasText: /^\$\{CMAKE_BUILD_TYPE\}$/,
  });
  await expect(variable).toHaveCount(1);
  await page.keyboard.press("Control+End");
  await page.keyboard.type("add_exe");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText(
    "add_executable",
  );
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await page.keyboard.type("(app main.cpp)\ntarget_link_libraries(app PRI");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText(
    "PRIVATE",
  );
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await page.keyboard.type(" co");
  await expect(
    page.locator(".cm-tooltip-autocomplete li").first(),
  ).toContainText("core");
  await page.keyboard.press("Escape");
  await expect(view).toContainText(
    "add_executable(app main.cpp)target_link_libraries(app PRIVATE co",
  );
});

test("CMake: kit, configure, build problems, targets, run and settings", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  const status = page.locator(".ide-status-cmake");
  await expect(status.getByRole("button")).toHaveText([
    "No kit",
    "Debug",
    "Configure",
    "Build",
    "[all]",
    "▶",
    "⛭",
    "[no target]",
  ]);
  // Nothing has run: configure is the user's decision.
  expect((await fake(page)).cmake.steps).toEqual([]);
  // Configure asks for a kit first, in the palette's pick list.
  await status.getByRole("button", { name: "Configure" }).click();
  const pick = page.getByRole("dialog", { name: "Select a kit" });
  await expect(pick.getByRole("option")).toHaveCount(4);
  await pick.getByRole("combobox").fill("gcc");
  await page.keyboard.press("Enter");
  await expect(status.getByRole("button").first()).toHaveText(
    "GCC 15.2.0 x86_64-linux-gnu",
  );
  await expect(page.getByRole("log", { name: "CMake output" })).toContainText(
    "Configuring done",
  );
  // CMake's own warning is a problem at its CMakeLists.txt line.
  await expect(page.locator(".ide-status-problems")).toContainText("⚠ 1");
  await status.getByRole("button", { name: "Build", exact: true }).click();
  await expect(page.locator(".ide-status-problems")).toContainText("⊗ 1");
  const panel = page.locator(".ide-panel");
  await panel.getByRole("tab", { name: "Problems" }).click();
  await expect(page.getByRole("list", { name: "Problems" })).toContainText(
    "boom",
  );
  // A compiler line in Output opens its file.
  await panel.getByRole("tab", { name: "Output" }).click();
  await page.locator(".output-line.link", { hasText: "boom" }).click();
  await expect(code(page, "main.cpp")).toBeVisible();
  // Targets come from the last configure; the build target is chosen apart from run.
  await status.getByRole("button", { name: "[all]" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Select a build target" })
      .getByRole("option"),
  ).toHaveText([
    /^all/,
    /^install/,
    /^app\s*Executable/,
    /^core\s*Static library/,
  ]);
  await page.keyboard.press("Escape");
  // Run builds its target first, then starts it in the panel's Run view.
  await status.getByRole("button", { name: "Run", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Select a run target" })
    .getByRole("option", { name: /app/ })
    .click();
  await expect(panel.getByRole("tab", { name: "Run: app" })).toBeVisible();
  expect((await fake(page)).cmake.steps).toEqual([
    "configure:all",
    "build:all",
    "build:app",
  ]);
  await expect(status.getByRole("button", { name: "[app]" })).toBeVisible();
  // Every CMake action is a palette command too.
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">cmake variant");
  await page.keyboard.press("Enter");
  await page
    .getByRole("dialog", { name: "Select a variant" })
    .getByRole("option", { name: "Release" })
    .click();
  await expect(status.getByRole("button", { name: "Release" })).toBeVisible();
  // Application-wide CMake settings live in Workspace Settings → IDE.
  await page.keyboard.press("Control+Shift+Comma");
  const settings = page.getByRole("dialog", { name: "Workspace settings" });
  await settings.getByRole("tab", { name: "IDE" }).click();
  await expect(settings.getByRole("list", { name: "Kits" })).toContainText(
    "Clang 21.1.4",
  );
  const before = settings.getByRole("checkbox", {
    name: "Build the target before Run",
  });
  await before.uncheck();
  await expect(before).not.toBeChecked();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await closeSettings(page);
  expect((await fake(page)).cmakeSettings.settings.buildBeforeRun).toBe(false);
});

test("Cargo: profile, build problems, targets, run, Clippy and debug of a Rust project", async ({
  page,
}) => {
  await start(page);
  // The folder is a Cargo project, not a CMake one; Cargo is scripted as Rust runs it.
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const cmake = (await import(loaded("/src/services/cmake.ts"))).cmakeBackend;
    const rust = await import(loaded("/src/services/rust.ts"));
    const fake = (window as any).__ide;
    fake.write("/proj/Cargo.toml", '[package]\nname = "demo"\n');
    fake.write("/proj/src/main.rs", "fn main() {\n    let x = 1;\n}\n");
    const steps: string[] = [];
    fake.cargo = { steps };
    cmake.project = async () => ({
      cmake: false,
      source: "/proj",
      presets: false,
      configurePresets: [],
      buildPresets: [],
      buildDir: null,
      generator: null,
      targets: null,
      compileCommands: false,
      error: null,
    });
    rust.rustBackend.settings = async () => ({
      settings: { ...rust.defaultRustSettings },
      cargo: "/home/u/.cargo/bin/cargo",
      configured: false,
    });
    rust.cargoBackend.project = async () => ({ cargo: true });
    const target = (kind: string, name: string) => ({
      id: `cargo:${kind}:demo:${name}`,
      name,
      kind,
      package: "demo",
      srcPath: `/proj/src/${name}.rs`,
    });
    rust.cargoBackend.targets = async () => [
      target("lib", "demo"),
      target("bin", "demo"),
      target("example", "hello"),
    ];
    rust.cargoBackend.run = async (
      _root: string,
      step: string,
      chosen: string | null,
      onOutput: (text: string) => void,
    ) => {
      steps.push(`${step}:${chosen}`);
      onOutput(
        "   Compiling demo v0.1.0 (/proj)\nwarning: unused variable: `x`\n --> src/main.rs:2:9\n  |\n",
      );
      return { finished: { code: 0, cancelled: false } };
    };
  });
  await openProject(page);
  const status = page.locator(".ide-status-cargo");
  await expect(status.getByRole("button")).toHaveText([
    "dev",
    "Build",
    "[default]",
    "▶",
    "⛭",
    "[no target]",
  ]);
  await expect(page.locator(".ide-status-cmake")).toHaveCount(0);
  // Nothing ran until the user asked.
  expect((await fake(page)).cargo.steps).toEqual([]);
  await status.getByRole("button", { name: "Build", exact: true }).click();
  await expect(page.getByRole("log", { name: "Cargo output" })).toContainText(
    "Compiling demo",
  );
  // rustc's warning is a problem at its place in the file.
  await expect(page.locator(".ide-status-problems")).toContainText("⚠ 1");
  const panel = page.locator(".ide-panel");
  await panel.getByRole("tab", { name: "Problems" }).click();
  await expect(page.getByRole("list", { name: "Problems" })).toContainText(
    "unused variable",
  );
  // The profile and the targets are chosen in the palette's pick lists.
  await status.getByRole("button", { name: "dev" }).click();
  await page
    .getByRole("dialog", { name: "Select a Cargo profile" })
    .getByRole("option", { name: /release/ })
    .click();
  await expect(status.getByRole("button", { name: "release" })).toBeVisible();
  await status.getByRole("button", { name: "[default]" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Select a build target" })
      .getByRole("option"),
  ).toHaveText([
    /^\[default\]/,
    /^demo\s*Library/,
    /^demo\s*Binary/,
    /^hello\s*Example/,
  ]);
  await page.keyboard.press("Escape");
  // Run offers binaries and examples, builds the one chosen and starts it.
  await status.getByRole("button", { name: "Run", exact: true }).click();
  const runs = page.getByRole("dialog", { name: "Select a run target" });
  await expect(runs.getByRole("option")).toHaveText([
    /^demo\s*Binary/,
    /^hello\s*Example/,
  ]);
  await runs.getByRole("option", { name: /hello/ }).click();
  await expect(panel.getByRole("tab", { name: "Run: hello" })).toBeVisible();
  await expect(status.getByRole("button", { name: "[hello]" })).toBeVisible();
  // Every Cargo action is a palette command too.
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByRole("combobox", { name: "Type a command" })
    .fill(">cargo clippy");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await fake(page)).cargo.steps)
    .toEqual(["build:null", "build:cargo:example:demo:hello", "clippy:null"]);
  // Debug builds the run target and starts the debugger for Cargo's program.
  await status.getByRole("button", { name: "Start Debugging" }).click();
  await expect
    .poll(async () => (await fake(page)).debug.started)
    .toEqual(["cargo:example:demo:hello"]);
  expect((await fake(page)).cargo.steps.at(-1)).toBe(
    "build:cargo:example:demo:hello",
  );
});
