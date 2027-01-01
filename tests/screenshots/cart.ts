import type { Page } from "@playwright/test";

/** The made-up project every screenshot shows: `cart`, a small C++ shopping cart library. */
export const ROOT = "/work/cart";

export const CART_H = `#pragma once

#include <string>
#include <vector>

namespace cart {

struct Item {
  std::string name;
  int price_cents = 0;
  int quantity = 1;
};

class Cart {
public:
  void add(Item item);
  bool remove(const std::string& name);
  void apply_coupon(int percent);

  int total() const;
  int count() const;

private:
  std::vector<Item> items_;
  int discount_percent_ = 0;
};

}  // namespace cart
`;

export const CART_CPP = `#include "cart/cart.h"

#include <algorithm>
#include <numeric>

namespace cart {

void Cart::add(Item item) {
  for (auto& existing : items_) {
    if (existing.name == item.name) {
      existing.quantity += item.quantity;
      return;
    }
  }
  items_.push_back(std::move(item));
}

bool Cart::remove(const std::string& name) {
  auto it = std::find_if(items_.begin(), items_.end(),
                         [&](const Item& i) { return i.name == name; });
  if (it == items_.end()) return false;
  items_.erase(it);
  return true;
}

void Cart::apply_coupon(int percent) {
  discount_percent_ = std::clamp(percent, 0, 100);
}

int Cart::total() const {
  long long cents = 0;
  for (const auto& item : items_) cents += 1LL * item.price_cents * item.quantity;
  // Round half up, once, after the coupon of the whole cart.
  return static_cast<int>((cents * (100 - discount_percent_) + 50) / 100);
}

int Cart::count() const {
  int n = 0;
  for (const auto& item : items_) n += item.quantity;
  return n;
}

}  // namespace cart
`;

const MAIN_CPP = `#include <iostream>

#include "cart/cart.h"

int main() {
  cart::Cart cart;
  cart.add({"coffee", 450, 2});
  cart.add({"bagel", 275});
  cart.apply_coupon(10);
  std::cout << cart.count() << " items, " << cart.total() << " cents\\n";
}
`;

const TEST_CPP = `#include <gtest/gtest.h>

#include "cart/cart.h"

TEST(Cart, AddsTheSameItemOnce) {
  cart::Cart cart;
  cart.add({"coffee", 450});
  cart.add({"coffee", 450});
  EXPECT_EQ(cart.count(), 2);
}

TEST(Cart, RoundsOnce) {
  cart::Cart cart;
  for (int i = 0; i < 3; ++i) cart.add({"item " + std::to_string(i), 333});
  cart.apply_coupon(10);
  EXPECT_EQ(cart.total(), 899);
}
`;

const CMAKE = `cmake_minimum_required(VERSION 3.24)
project(cart LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
add_library(cart src/cart.cpp src/pricing.cpp)
target_include_directories(cart PUBLIC include)

add_executable(cart_demo src/main.cpp)
target_link_libraries(cart_demo PRIVATE cart)

enable_testing()
add_subdirectory(tests)
`;

const PRICING_CPP = `#include "cart/cart.h"

namespace cart {

int with_tax(int cents, int percent) { return cents + cents * percent / 100; }

}  // namespace cart
`;

const README = `# cart

A small C++ shopping cart library: items, quantities and coupons.

\`\`\`sh
cmake --preset debug && cmake --build --preset debug
ctest --preset debug
\`\`\`
`;

/** Adds the project to the IDE's fake backend (tests/e2e/ide-support.ts). */
export function addCart(page: Page) {
  return page.evaluate(
    async ({ root, files }) => {
      const loaded = (path: string) =>
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path;
      const ide = (await import(loaded("/src/services/ide.ts"))).ideBackend;
      const fake = (window as any).__ide;
      const settings = {
        formatOnSave: false,
        tabSize: 2,
        insertSpaces: true,
        exclude: [],
      };
      ide.open = async () => ({ root, name: "cart", settings });
      // The first IDE of a window opens the folder opened last: this one.
      ide.recent = async () => root;
      ide.recents = async () => [root];
      const git = new Map([
        [`${root}/src/cart.cpp`, "M"],
        [`${root}/tests/cart_test.cpp`, "M"],
        [`${root}/src/pricing.cpp`, "U"],
      ]);
      ide.gitStatus = async () => ({
        root,
        branch: "fix/coupon-rounding",
        changes: [...git].map(([path, status]) => ({
          path,
          status,
          staged: null,
          unstaged: status,
        })),
        ignored: [`${root}/build`],
      });
      const day = 86400;
      const at = 1798700000;
      ide.gitLog = async () => [
        {
          hash: "c5",
          parents: ["c4", "b2"],
          author: "Ada",
          date: at,
          refs: ["HEAD -> fix/coupon-rounding"],
          subject: "Merge coupons into the rounding fix",
        },
        {
          hash: "b2",
          parents: ["b1"],
          author: "Lin",
          date: at - day,
          refs: ["origin/coupons"],
          subject: "Clamp a coupon to 0..100 percent",
        },
        {
          hash: "c4",
          parents: ["c3"],
          author: "Ada",
          date: at - 2 * day,
          refs: [],
          subject: "Sum the cart in cents, round once",
        },
        {
          hash: "b1",
          parents: ["c3"],
          author: "Lin",
          date: at - 3 * day,
          refs: [],
          subject: "Add Cart::apply_coupon",
        },
        {
          hash: "c3",
          parents: ["c2"],
          author: "Ada",
          date: at - 4 * day,
          refs: ["main", "tag: v0.3.0"],
          subject: "Remove an item by name",
        },
        {
          hash: "c2",
          parents: ["c1"],
          author: "Sam",
          date: at - 6 * day,
          refs: [],
          subject: "Add GoogleTest tests through CTest",
        },
        {
          hash: "c1",
          parents: [],
          author: "Ada",
          date: at - 9 * day,
          refs: [],
          subject: "First version of the cart",
        },
      ];
      for (const folder of [
        "",
        "/include",
        "/include/cart",
        "/src",
        "/tests",
        "/build",
      ])
        fake.folders.add(root + folder);
      for (const [path, text] of Object.entries(files))
        fake.write(root + path, text);
      // The last commit: before the rounding fix and the coupon's clamp.
      fake.head.set(
        `${root}/src/cart.cpp`,
        (files as any)["/src/cart.cpp"]
          .replace("std::clamp(percent, 0, 100)", "percent")
          .replace(
            "  long long cents = 0;\n  for (const auto& item : items_) cents += 1LL * item.price_cents * item.quantity;\n  // Round half up, once, after the coupon of the whole cart.\n  return static_cast<int>((cents * (100 - discount_percent_) + 50) / 100);",
            "  int cents = 0;\n  for (const auto& item : items_) cents += item.price_cents * item.quantity;\n  return cents * (100 - discount_percent_) / 100;",
          ),
      );
    },
    {
      root: ROOT,
      files: {
        "/CMakeLists.txt": CMAKE,
        "/README.md": README,
        "/.clang-tidy":
          "Checks: 'bugprone-*,readability-*,misc-include-cleaner'\n",
        "/.gitignore": "build/\n",
        "/include/cart/cart.h": CART_H,
        "/src/cart.cpp": CART_CPP,
        "/src/pricing.cpp": PRICING_CPP,
        "/src/main.cpp": MAIN_CPP,
        "/tests/cart_test.cpp": TEST_CPP,
      },
    },
  );
}

/** clangd's outline and clang-tidy's live warnings for `src/cart.cpp`, over the fake server. */
export function cartServer(page: Page) {
  return page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const ide = (await import(loaded("/src/services/ide.ts"))).ideBackend;
    let emit: (event: unknown) => void = () => {};
    const send = (message: unknown) =>
      setTimeout(
        () =>
          emit({
            kind: "message",
            data: JSON.stringify({ jsonrpc: "2.0", ...(message as object) }),
          }),
        20,
      );
    const range = (line: number, from: number, to: number) => ({
      start: { line, character: from },
      end: { line, character: to },
    });
    const method = (name: string, line: number, end: number) => ({
      name,
      detail: "",
      kind: 6,
      range: {
        start: { line, character: 0 },
        end: { line: end, character: 1 },
      },
      selectionRange: range(line, 0, name.length),
      children: [],
    });
    const symbols = [
      {
        name: "cart",
        kind: 3,
        range: {
          start: { line: 5, character: 0 },
          end: { line: 42, character: 0 },
        },
        selectionRange: range(5, 10, 14),
        children: [
          method("Cart::add", 7, 15),
          method("Cart::remove", 17, 23),
          method("Cart::apply_coupon", 25, 27),
          method("Cart::total", 29, 34),
          method("Cart::count", 36, 40),
        ],
      },
    ];
    const start = ide.lspStart;
    ide.lspStart = async (
      id: string,
      server: string,
      root: string,
      onEvent: any,
    ) => {
      emit = onEvent;
      return start(id, server, root, onEvent);
    };
    const original = ide.lspSend;
    ide.lspSend = async (id: string, raw: string) => {
      const message = JSON.parse(raw);
      const uri: string = message.params?.textDocument?.uri ?? "";
      if (
        message.method === "textDocument/documentSymbol" &&
        uri.endsWith("/cart.cpp")
      )
        return void send({ id: message.id, result: symbols });
      await original(id, raw);
      if (
        message.method === "textDocument/didOpen" &&
        uri.endsWith("/cart.cpp")
      )
        setTimeout(
          () =>
            send({
              method: "textDocument/publishDiagnostics",
              params: {
                uri,
                diagnostics: [
                  {
                    range: range(14, 22, 26),
                    severity: 2,
                    message:
                      'no header providing "std::move" is directly included',
                    source: "clang-tidy",
                    code: "misc-include-cleaner",
                  },
                  {
                    range: range(37, 6, 7),
                    severity: 2,
                    message:
                      "variable name 'n' is too short, expected at least 3 characters",
                    source: "clang-tidy",
                    code: "readability-identifier-length",
                  },
                ],
              },
            }),
          100,
        );
    };
  });
}

/** CMake with the cart's targets, and GDB paused in `Cart::total` (scripted DAP). */
export function cartBuildAndDebug(page: Page) {
  return page.evaluate(async (root) => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const cmake = (await import(loaded("/src/services/cmake.ts"))).cmakeBackend;
    const dbg = (await import(loaded("/src/services/debug.ts"))).debugBackend;
    const build = `${root}/build/gcc-15-Debug`;
    let configured = false;
    const info = () => ({
      cmake: true,
      source: root,
      presets: false,
      configurePresets: [],
      buildPresets: [],
      buildDir: build,
      generator: "Ninja",
      targets: configured
        ? [
            {
              name: "cart_demo",
              kind: "EXECUTABLE",
              artifact: `${build}/cart_demo`,
            },
            {
              name: "cart_tests",
              kind: "EXECUTABLE",
              artifact: `${build}/tests/cart_tests`,
            },
            { name: "cart", kind: "STATIC_LIBRARY", artifact: null },
          ]
        : null,
      compileCommands: configured,
      error: null,
    });
    cmake.project = async () => info();
    cmake.run = async (
      _root: string,
      step: string,
      target: string | null,
      onOutput: (text: string) => void,
    ) => {
      if (step === "configure") {
        configured = true;
        onOutput(
          `[configure] cmake -S ${root} -B ${build} -G Ninja\n-- The CXX compiler identification is GNU 15.2.0\n-- Configuring done\n-- Generating done\n`,
        );
      } else
        onOutput(
          `[1/3] Building CXX object src/cart.cpp.o\n[2/3] Linking CXX static library libcart.a\n[3/3] Linking CXX executable ${target ?? "cart_demo"}\n`,
        );
      return { finished: { code: 0, cancelled: false }, info: info() };
    };
    let emit: ((event: unknown) => void) | null = null;
    let launchSeq = 0;
    let line = 34;
    const send = (body: unknown) =>
      setTimeout(() => emit?.({ kind: "message", data: JSON.stringify(body) }));
    const respond = (request: any, body: unknown = undefined, success = true) =>
      send({
        type: "response",
        request_seq: request.seq,
        command: request.command,
        success,
        ...(success ? { body } : { message: body }),
      });
    const event = (name: string, body: unknown = {}) =>
      send({ type: "event", event: name, body });
    dbg.start = async (
      _id: string,
      _root: string,
      _target: string,
      onEvent: any,
    ) => {
      emit = onEvent;
      return { adapter: "gdb", label: "GDB", program: "/usr/bin/gdb" };
    };
    dbg.launch = async (_id: string, seq: number) => {
      launchSeq = seq;
      return { program: `${build}/cart_demo`, args: [], cwd: build };
    };
    dbg.stop = async () => {
      emit = null;
    };
    const value = (
      name: string,
      v: string,
      type: string,
      ref = 0,
      more = {},
    ) => ({
      name,
      evaluateName: name,
      value: v,
      type,
      variablesReference: ref,
      ...more,
    });
    const variables: Record<number, unknown[]> = {
      10: [
        value("cents", "1005", "long long"),
        value("this", "0x7ffc3a1e9b40", "const cart::Cart * const", 11),
      ],
      11: [
        value(
          "items_",
          "std::vector of length 3, capacity 4",
          "std::vector<cart::Item>",
          12,
          { indexedVariables: 3 },
        ),
        value("discount_percent_", "10", "int"),
      ],
      12: [0, 1, 2].map((i) =>
        value(
          `[${i}]`,
          `{name = "item ${i}", price_cents = 335, quantity = 1}`,
          "cart::Item",
        ),
      ),
    };
    const watches: Record<string, [string, string]> = {
      "cents * 90 / 100": ["904", "long long"],
      "count()": ["3", "int"],
    };
    dbg.send = async (_id: string, text: string) => {
      const request = JSON.parse(text);
      const args = request.arguments ?? {};
      switch (request.command) {
        case "initialize":
          respond(request, {
            supportsConfigurationDoneRequest: true,
            supportsConditionalBreakpoints: true,
            supportsEvaluateForHovers: true,
            supportsSetVariable: true,
          });
          event("initialized");
          break;
        case "setBreakpoints":
          if (args.breakpoints?.length) line = args.breakpoints[0].line;
          respond(request, {
            breakpoints: (args.breakpoints ?? []).map((b: any, i: number) => ({
              id: i + 1,
              verified: true,
              line: b.line,
            })),
          });
          break;
        case "configurationDone":
          respond(request);
          send({
            type: "response",
            request_seq: launchSeq,
            command: "launch",
            success: true,
          });
          event("thread", { reason: "started", threadId: 1 });
          event("output", {
            category: "console",
            output: "Breakpoint 1, cart::Cart::total () at src/cart.cpp:34\n",
          });
          event("stopped", {
            reason: "breakpoint",
            threadId: 1,
            allThreadsStopped: true,
          });
          break;
        case "threads":
          respond(request, { threads: [{ id: 1, name: "cart_demo" }] });
          break;
        case "stackTrace":
          respond(request, {
            stackFrames: [
              {
                id: 7,
                name: "cart::Cart::total() const",
                line,
                column: 1,
                source: { name: "cart.cpp", path: `${root}/src/cart.cpp` },
              },
              {
                id: 8,
                name: "main()",
                line: 10,
                column: 1,
                source: { name: "main.cpp", path: `${root}/src/main.cpp` },
              },
            ],
          });
          break;
        case "scopes":
          respond(request, {
            scopes: [
              {
                name: "Locals",
                variablesReference: 10,
                expensive: false,
                namedVariables: 2,
              },
            ],
          });
          break;
        case "variables":
          respond(request, {
            variables: variables[args.variablesReference] ?? [],
          });
          break;
        case "evaluate": {
          const known = watches[args.expression];
          if (known)
            respond(request, {
              result: known[0],
              type: known[1],
              variablesReference: 0,
            });
          else
            respond(
              request,
              `No symbol "${args.expression}" in current context.`,
              false,
            );
          break;
        }
        default:
          respond(request);
      }
    };
  }, ROOT);
}
