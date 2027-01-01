import { describe, expect, it } from "vitest";
import { currentStep, groupSteps, mcpServer, stepsSummary } from "./steps";
import type { Item } from "./transcript";

let next = 0;
const tool = (
  name: string,
  input: Record<string, unknown> = {},
  more: { result?: string | null; error?: boolean } = {},
): Extract<Item, { kind: "tool" }> => ({
  kind: "tool",
  key: `k${next++}`,
  tool: "t",
  name,
  input,
  partial: "",
  result: "ok",
  error: false,
  ...more,
});
const text = (
  value: string,
  kind: "text" | "thinking" = "text",
  streaming = false,
): Item => ({
  kind,
  key: `k${next++}`,
  message: "m",
  text: value,
  streaming,
});
const permission = (
  state: "pending" | "allowed" | "denied",
): Extract<Item, { kind: "permission" }> => ({
  kind: "permission",
  key: `k${next++}`,
  request: "r",
  tool: "Edit",
  title: "",
  input: {},
  canAlways: false,
  state,
});
const shape = (items: Item[], busy = false) =>
  groupSteps(items, busy).map((block) =>
    block.kind === "steps"
      ? `${block.items.length} steps${block.live ? " live" : ""}`
      : block.item.kind,
  );

describe("the Agent's steps", () => {
  it("groups the steps between answers and leaves a single one as it is", () => {
    expect(
      shape([
        text("Looking."),
        tool("Read"),
        text("Hm", "thinking"),
        permission("allowed"),
        tool("Edit"),
        text("Fixed."),
        text("", "thinking"),
        tool("Bash"),
        text("Done."),
      ]),
    ).toEqual(["text", "4 steps", "text", "tool", "text"]);
  });

  it("never hides a permission that waits or was denied", () => {
    const steps = [tool("Read"), tool("Edit", {}, { result: null })];
    expect(shape([...steps, permission("pending")], true)).toEqual([
      "2 steps live",
      "permission",
    ]);
    expect(shape([...steps, permission("denied")], true)).toEqual([
      "2 steps",
      "permission",
    ]);
  });

  it("is live only for the last steps of a working agent", () => {
    const steps = [tool("Read"), tool("Read")];
    expect(shape([...steps, text("So"), ...steps], true)).toEqual([
      "2 steps",
      "text",
      "2 steps live",
    ]);
    expect(shape(steps)).toEqual(["2 steps"]);
  });

  it("counts what the steps did, with the MCP servers called", () => {
    expect(
      stepsSummary([
        tool("Read", { file_path: "/a/x.ts" }),
        tool("Read", { file_path: "/a/x.ts" }),
        tool("Read", { file_path: "/a/y.ts" }),
        tool("Grep"),
        tool("Bash", { command: "npm test" }, { error: true }),
        tool("Edit", { file_path: "/a/store.ts" }),
        tool("mcp__serena__find_symbol"),
        tool("mcp__serena__rename"),
        tool("TodoWrite"),
      ]),
    ).toEqual({
      text: "Edited store.ts, read 2 files, searched once, ran 1 command, called serena 2 times, used 1 other tool",
      failed: 1,
    });
    expect(
      stepsSummary([
        tool("Edit", { changes: [{ path: "/a/x.rs" }, { path: "/a/y.rs" }] }),
        tool("Shell"),
      ]).text,
    ).toBe("Edited x.rs, y.rs, ran 1 command");
  });

  it("does not say a failed or unfinished edit was made", () => {
    const edit = { file_path: "/a/x.ts" };
    expect(
      stepsSummary([
        tool("Edit", edit, { error: true }),
        tool("Edit", edit, { result: null }),
      ]),
    ).toEqual({ text: "2 steps", failed: 1 });
  });

  it("names MCP servers as the user knows them", () => {
    expect(mcpServer("mcp__plugin_context-mode_context-mode__ctx_search")).toBe(
      "context-mode",
    );
    expect(mcpServer("mcp__claude_ai_Google_Drive__search")).toBe(
      "Google Drive",
    );
    expect(mcpServer("github.list_issues")).toBe("github");
    expect(mcpServer("Web search")).toBeNull();
  });

  it("names the step the agent is at", () => {
    expect(
      currentStep([
        tool("Read"),
        tool("Bash", { command: "npm test", description: "Run the tests" }),
        permission("allowed"),
      ]),
    ).toEqual({ name: "Bash", detail: "Run the tests" });
  });
});
