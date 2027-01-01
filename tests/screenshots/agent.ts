import type { Page } from "@playwright/test";
import { CART_CPP } from "./cart";

const hour = 3600_000;

/** The Agent's sessions in two made-up folders, the first a finished Claude Code turn. */
export async function fakeAgentScene(page: Page) {
  await page.evaluate(
    async ({ cart, hour }) => {
      const w = window as any;
      w.isTauri = true;
      const now = Date.now();
      const recents = [
        {
          kind: "claude",
          folder: "/work/cart",
          session: "4f0c2a1e-9b7d-4c3e-8a51-2d6f0e7b9c11",
          title: "Fix rounding in Cart::total",
          used: now,
          open: true,
        },
        {
          kind: "codex",
          folder: "/work/cart",
          session: "01a2cd42-f690-7ad0-aacb-8c3f4c6cddc8",
          title: "Expire coupons after a date",
          used: now - hour,
          open: true,
        },
        {
          kind: "opencode",
          folder: "/work/cart",
          session: "ses_d32202443ffePTQXYGrti1lycq",
          title: "README usage examples",
          used: now - 26 * hour,
          open: false,
        },
        {
          kind: "claude",
          folder: "/work/storefront",
          session: "7b3e9d20-1c4a-4f6b-9e82-5a0d3c7f1e44",
          title: "Checkout page layout",
          used: now - 3 * hour,
          open: true,
        },
        {
          kind: "codex",
          folder: "/work/storefront",
          session: "2c9f4b71-8d3e-4a06-b5f1-7e2a9c0d6b38",
          title: "Lint the stylesheets",
          used: now - 50 * hour,
          open: false,
        },
      ];
      const tool = (id: string, name: string, input: object) => ({
        type: "assistant",
        message: {
          id: `m-${id}`,
          content: [{ type: "tool_use", id, name, input }],
        },
      });
      const result = (id: string, content: string) => ({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: id, content }],
        },
      });
      const transcript = [
        {
          type: "user",
          message: {
            content:
              "A 10% coupon on three items of 3.35 comes to 9.04, but the price list says 9.05. Find out why and fix it, with a test.",
          },
        },
        tool("t1", "Read", { file_path: "/work/cart/src/cart.cpp" }),
        result("t1", cart),
        {
          type: "assistant",
          message: {
            id: "m-a",
            content: [
              {
                type: "text",
                text: "`Cart::total()` divides with integers: `1005 * 90 / 100` is `904.5`, which is cut to `904`, while the price list rounds half up. I'll round half up, once, after the discount, and widen the sum so large carts cannot overflow.",
              },
            ],
          },
        },
        tool("t2", "Edit", {
          file_path: "/work/cart/src/cart.cpp",
          old_string:
            "  int cents = 0;\n  for (const auto& item : items_) cents += item.price_cents * item.quantity;\n  return cents * (100 - discount_percent_) / 100;",
          new_string:
            "  long long cents = 0;\n  for (const auto& item : items_) cents += 1LL * item.price_cents * item.quantity;\n  // Round once, half up, after the discount of the whole cart.\n  return static_cast<int>((cents * (100 - discount_percent_) + 50) / 100);",
        }),
        result("t2", "The file /work/cart/src/cart.cpp has been updated."),
        tool("t3", "Bash", {
          command: "cmake --build --preset debug && ctest --preset debug",
        }),
        result(
          "t3",
          "100% tests passed, 0 tests failed out of 7\n\nTotal Test time (real) =   0.04 sec",
        ),
        {
          type: "assistant",
          message: {
            id: "m-b",
            model: "claude-opus-5-6",
            content: [
              {
                type: "text",
                text: [
                  "Fixed. The total now rounds **once, half up**, after the discount:",
                  "",
                  "| Cart | Before | After |",
                  "| --- | ---: | ---: |",
                  "| 3 × 3.35, 10% off | 9.04 | **9.05** |",
                  "| 2 × 4.50 + 2.75, 10% off | 10.57 | **10.58** |",
                  "| 1 × 9.99, no coupon | 9.99 | 9.99 |",
                  "",
                  "The new test in `tests/cart_test.cpp`:",
                  "",
                  "```cpp",
                  "TEST(Cart, RoundsHalfUpAfterTheCoupon) {",
                  "  cart::Cart cart;",
                  '  for (int i = 0; i < 3; ++i) cart.add({"item " + std::to_string(i), 335});',
                  "  cart.apply_coupon(10);",
                  "  EXPECT_EQ(cart.total(), 905);",
                  "}",
                  "```",
                  "",
                  "All 7 tests pass. Nothing is committed yet.",
                ].join("\n"),
              },
            ],
            usage: {
              input_tokens: 6,
              cache_read_input_tokens: 38200,
              output_tokens: 640,
            },
          },
        },
      ];
      const preferences: { value: unknown } = { value: null };
      w.__TAURI_INTERNALS__ = {
        invoke: async (command: string, args: any) => {
          switch (command) {
            case "get_preferences":
              return preferences.value;
            case "set_preferences":
              return (preferences.value = args.preferences);
            case "agent_info":
              return {
                claude: "claude",
                codex: "codex",
                opencode: "opencode",
                profiles: [],
              };
            case "agent_defaults":
              return args.kind === "claude"
                ? { model: "opus", effort: "medium" }
                : { model: null, effort: null };
            case "agent_codex_models":
              return [
                {
                  id: "gpt-6-luna",
                  label: "GPT-6 Luna",
                  efforts: ["low", "medium", "high"],
                  defaultEffort: "medium",
                  isDefault: true,
                },
              ];
            case "agent_opencode_models":
              return [];
            case "agent_claim_panel":
              return true;
            case "agent_recents":
              return recents;
            case "agent_branches":
              return args.folders.map((folder: string) =>
                folder === "/work/cart" ? "fix/coupon-rounding" : "main",
              );
            case "agent_folders":
              return ["/work/cart", "/work/storefront"];
            case "agent_transcript":
              return args.session === recents[0].session ? transcript : [];
            case "agent_take_request":
              return null;
            case "agent_conversations":
              return [];
            case "plugin:event|listen":
              return 1;
          }
          return null;
        },
        transformCallback: () => 0,
      };
    },
    { cart: CART_CPP, hour },
  );
}
