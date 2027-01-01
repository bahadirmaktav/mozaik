import type { Page } from "@playwright/test";

/**
 * The Tasks board of the made-up projects (on tests/e2e/tasks-support.ts's fake): tasks handed
 * to Claude Code, Codex and OpenCode, one waiting for review. Run after the theme is set: the
 * fake Tauri below answers every command with 1.
 */
export function fakeTaskScene(page: Page) {
  return page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const w = window as any;
    const doc = w.__tasks.doc;
    const task = (
      id: string,
      title: string,
      labels: string[],
      status: string,
      orderKey: number,
      priority = "medium",
      description = "",
    ) => ({
      id,
      title,
      labels,
      status,
      priority,
      orderKey,
      descriptionMarkdown: description,
      createdAt: "",
      updatedAt: "",
    });
    doc.tasks = [
      task("expire", "Coupons that expire", ["cart"], "todo", 0, "high"),
      task("json", "Export the cart as JSON", ["cart"], "todo", 1, "low"),
      task(
        "keys",
        "Keyboard shortcuts for checkout",
        ["storefront"],
        "todo",
        2,
      ),
      task(
        "rounding",
        "Fix rounding in Cart::total",
        ["cart"],
        "in_progress",
        0,
        "high",
        "A 10% coupon on three items of 3.35 comes to **9.04**; the price list says **9.05**.\n\n- Round half up, once, after the coupon\n- Cover it in `tests/cart_test.cpp`",
      ),
      task(
        "speed",
        "Speed up Cart::add for large carts",
        ["cart"],
        "in_progress",
        1,
      ),
      task("layout", "Checkout page layout", ["storefront"], "in_progress", 2),
      task("remove", "Remove an item by name", ["cart"], "in_review", 0),
      task(
        "tests",
        "Add GoogleTest tests through CTest",
        ["cart"],
        "done",
        0,
        "low",
      ),
    ];
    const local = (repository: string, branch: string) => ({
      mode: "local",
      workspace: {
        repository,
        worktree: `${repository}.worktrees/${branch.split("/")[1]}`,
        baseRef: "main",
        branch,
      },
    });
    const terminal = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
    const session = (
      taskId: string,
      provider: string,
      state: string,
      workspace: unknown,
      n: number,
      model: string,
    ) => ({
      taskId,
      provider,
      workMode: "local",
      state,
      workspace,
      messages: [],
      approvals: [],
      terminal: terminal(n),
      start: { model, effort: null, extraPrompt: null },
    });
    const sessions = [
      session(
        "rounding",
        "claude",
        "running",
        local("/work/cart", "mozaik/fix-rounding"),
        1,
        "opus",
      ),
      session(
        "speed",
        "codex",
        "running",
        local("/work/cart", "mozaik/faster-add"),
        2,
        "gpt-6-luna",
      ),
      session(
        "layout",
        "opencode",
        "needs_input",
        local("/work/storefront", "mozaik/checkout-layout"),
        3,
        "opencode/big-pickle",
      ),
      session(
        "remove",
        "claude",
        "review",
        local("/work/cart", "mozaik/remove-by-name"),
        4,
        "sonnet",
      ),
    ];
    // What Claude Code's terminal shows for the selected task.
    const shown = [
      "\x1b[1m> \x1b[0mA 10% coupon on 3 × 3.35 gives 9.04, not 9.05. Fix it.",
      "",
      "\x1b[32m●\x1b[0m \x1b[1mRead\x1b[0m(src/cart.cpp)",
      "  ⎿  Read 41 lines",
      "",
      "\x1b[32m●\x1b[0m Cart::total() divides with integers: 904.5 is cut to 904.",
      "  Rounding half up, once, after the coupon fixes it.",
      "",
      "\x1b[32m●\x1b[0m \x1b[1mUpdate\x1b[0m(src/cart.cpp)",
      "  ⎿  Updated src/cart.cpp with 3 additions and 2 removals",
      "",
      "\x1b[32m●\x1b[0m \x1b[1mUpdate\x1b[0m(tests/cart_test.cpp)",
      "  ⎿  Added RoundsHalfUpAfterTheCoupon",
      "",
      "\x1b[32m●\x1b[0m \x1b[1mBash\x1b[0m(ctest --preset debug)",
      "  ⎿  100% tests passed, 0 tests failed out of 7",
      "",
      "\x1b[33m✻\x1b[0m Committing to mozaik/fix-rounding… \x1b[2m(esc to interrupt)\x1b[0m",
    ].join("\r\n");
    w.isTauri = true;
    const callbacks: ((event: unknown) => void)[] = [];
    w.__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: any) => {
        if (command === "task_agent_attach")
          callbacks[args.events.id]({
            index: 0,
            message: { kind: "data", data: shown },
          });
        return 1;
      },
      transformCallback: (callback: (event: unknown) => void) =>
        callbacks.push(callback) - 1,
    };
    const { taskAgentsBackend, taskSchedulesBackend } = await import(
      loaded("/src/services/taskAgents.ts")
    );
    taskSchedulesBackend.list = async () => [];
    taskAgentsBackend.sessions = async () => structuredClone(sessions);
    await (
      await import(loaded("/src/plugins/tasks/agentSessions.ts"))
    ).refreshAgentSessions();
  });
}
