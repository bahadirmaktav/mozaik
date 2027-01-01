import { test, expect } from "@playwright/test";
import {
  code,
  configureWithGcc,
  gutterClick,
  openFile,
  start,
  tree,
} from "../e2e/ide-support";
import { addCart, cartBuildAndDebug, cartServer } from "./cart";
import { prepare, shoot } from "./shots";
import { fakeAgentScene } from "./agent";
import { fakeTaskScene } from "./tasks";
import { fakeNotesAndDiagrams } from "./workspace";
import {
  installFakeBackend as installTasks,
  installIntegrationFakes,
  openTasks,
} from "../e2e/tasks-support";

test("the IDE", async ({ page }) => {
  await start(page, { server: true });
  await addCart(page);
  await cartServer(page);
  await prepare(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("ide");
  await page.keyboard.press("Enter");
  await tree(page).getByRole("treeitem", { name: /^src/ }).click();
  await tree(page)
    .getByRole("treeitem", { name: /^cart\.cpp/ })
    .click();
  await expect(code(page, "cart.cpp")).toBeVisible();
  await expect(page.getByText("Cart::apply_coupon")).toBeVisible();
  await expect(page.getByText(/is too short/)).toBeVisible();
  await shoot(page, "mozaik-ide");
});

test("the Agent", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await fakeAgentScene(page);
  await prepare(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("agent");
  await page.keyboard.press("Enter");
  await expect(page.locator(".agent-answer table")).toBeVisible();
  await shoot(page, "mozaik-agent");
});

test("Tasks", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installTasks(page);
  await installIntegrationFakes(page);
  await prepare(page);
  await fakeTaskScene(page);
  await openTasks(page);
  await page.getByText("Fix rounding in Cart::total").click();
  const details = page.getByRole("complementary", { name: "Task details" });
  await details.getByRole("tab", { name: "Session" }).click();
  await expect(
    details
      .getByRole("group", { name: "Agent terminal" })
      .locator(".xterm-rows"),
  ).toContainText("100% tests passed");
  // Narrower details, so every column of the board shows beside them.
  const edge = await details
    .getByRole("separator", { name: "Resize task details" })
    .boundingBox();
  await page.mouse.move(edge!.x + 2, 450);
  await page.mouse.down();
  await page.mouse.move(1010, 450, { steps: 8 });
  await page.mouse.up();
  await shoot(page, "mozaik-tasks");
});

test("Source Control", async ({ page }) => {
  await start(page, { server: true });
  await addCart(page);
  await cartServer(page);
  await prepare(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("ide");
  await page.keyboard.press("Enter");
  await expect(tree(page)).toBeVisible();
  await page.getByRole("tab", { name: "Source Control" }).click();
  await page
    .getByRole("list", { name: "Changes", exact: true })
    .getByRole("button", { name: /^cart\.cpp/ })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Current version" }),
  ).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Commits" }).locator(".git-graph-row"),
  ).toHaveCount(7);
  await page.getByRole("button", { name: "Changes Only" }).click();
  // Nothing to show below the comparison: the bottom panel minimized.
  await page
    .getByRole("button", { name: "Minimize panel", exact: true })
    .last()
    .click();
  await shoot(page, "mozaik-source-control");
});

test("Debugging", async ({ page }) => {
  await start(page, { server: true });
  await addCart(page);
  await cartServer(page);
  await cartBuildAndDebug(page);
  await prepare(page);
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("ide");
  await page.keyboard.press("Enter");
  await expect(tree(page)).toBeVisible();
  await configureWithGcc(page);
  await openFile(page, "src", "cart.cpp");
  await page.getByRole("tab", { name: "Run and Debug" }).click();
  const view = page.locator(".debug-view");
  for (const expression of ["cents * 90 / 100", "count()"]) {
    await view.getByRole("button", { name: "Add Expression" }).click();
    await page
      .getByRole("textbox", { name: "Expression to watch" })
      .fill(expression);
    await page.keyboard.press("Enter");
  }
  await code(page, "cart.cpp").click();
  await page.keyboard.press("Control+End");
  await gutterClick(page, 34);
  await view.getByRole("button", { name: "▶ Start Debugging" }).click();
  await page
    .getByRole("dialog", { name: "Select a run target" })
    .getByRole("option", { name: /cart_demo/ })
    .click();
  await expect(page.getByRole("toolbar", { name: "Debug" })).toBeVisible();
  await expect(view.locator(".debug-frame").first()).toContainText("total");
  await view.getByRole("treeitem", { name: /^this:/ }).click();
  await expect(
    view.getByRole("treeitem", { name: /^discount_percent_:/ }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Debug Console" }).click();
  await shoot(page, "mozaik-debugging");
});

test("the rest of the workspace", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await fakeNotesAndDiagrams(page);
  await prepare(page);
  const add = async (tool: string, key = "Enter") => {
    await page.keyboard.press("Control+Shift+Quote");
    await page.getByRole("combobox", { name: "Search tools" }).fill(tool);
    await page.keyboard.press(key);
  };
  await add("mermaid");
  await expect(
    page.getByLabel("Diagram preview").locator(".diagram-svg"),
  ).toContainText("apply_coupon");
  await add("notes");
  const notes = page.getByRole("tree", { name: "Notes and groups" });
  await notes.getByRole("treeitem", { name: "cart" }).click();
  await notes.getByRole("treeitem", { name: /Coupons/ }).click();
  await shoot(page, "mozaik-workspace");
});
