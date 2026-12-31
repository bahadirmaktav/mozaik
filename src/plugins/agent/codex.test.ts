import { describe, expect, it } from "vitest";
import { applyCodex, replayCodex } from "./codex";
import { addUser, emptyChat, type ChatState } from "./transcript";

type Json = Record<string, unknown>;
const run = (lines: Json[], state: ChatState = emptyChat()) =>
  lines.reduce(applyCodex, state);
const last = (state: ChatState) => state.items[state.items.length - 1];

// Shapes as codex-cli 0.172.0's app-server sends them.
describe("the Agent's Codex transcript", () => {
  it("streams a message, asks for a command and ends the turn", () => {
    let state = run(
      [
        {
          method: "item/completed",
          params: {
            item: {
              type: "userMessage",
              id: "u",
              content: [{ type: "text", text: "hi" }],
            },
          },
        },
        {
          method: "item/started",
          params: {
            item: {
              type: "commandExecution",
              id: "c1",
              command: "echo hi",
              status: "inProgress",
            },
          },
        },
        {
          id: 0,
          method: "item/commandExecution/requestApproval",
          params: { itemId: "c1", command: "echo hi", reason: "Needs a shell" },
        },
      ],
      addUser(emptyChat(), "hi"),
    );
    expect(state.items.map((i) => i.kind)).toEqual([
      "user",
      "tool",
      "permission",
    ]);
    expect(last(state)).toMatchObject({
      request: "0",
      tool: "Shell",
      canAlways: true,
    });
    state = run(
      [
        {
          method: "item/completed",
          params: {
            item: {
              type: "commandExecution",
              id: "c1",
              command: "echo hi",
              status: "completed",
              exitCode: 0,
              aggregatedOutput: "hi\n",
            },
          },
        },
        {
          method: "item/agentMessage/delta",
          params: { itemId: "m1", delta: "| a |" },
        },
        {
          method: "item/agentMessage/delta",
          params: { itemId: "m1", delta: "\n|---|" },
        },
        {
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "m1",
              text: "| a |\n|---|\n| 1 |",
            },
          },
        },
        {
          method: "thread/tokenUsage/updated",
          params: {
            tokenUsage: {
              last: { inputTokens: 15779, outputTokens: 82 },
              modelContextWindow: 258400,
            },
          },
        },
        {
          method: "account/rateLimits/updated",
          params: {
            rateLimits: {
              primary: {
                usedPercent: 12,
                windowDurationMins: 300,
                resetsAt: 10,
              },
              secondary: {
                usedPercent: 3,
                windowDurationMins: 10080,
                resetsAt: 20,
              },
            },
          },
        },
        {
          method: "turn/completed",
          params: { turn: { status: "completed", durationMs: 3000 } },
        },
      ],
      state,
    );
    expect(state.items[1]).toMatchObject({
      kind: "tool",
      result: "hi\n",
      error: false,
    });
    expect(state.items[2]).toMatchObject({ state: "expired" });
    expect(state.items.filter((i) => i.kind === "text")).toHaveLength(1);
    expect(state.items[3]).toMatchObject({
      text: "| a |\n|---|\n| 1 |",
      streaming: false,
    });
    expect(state.context).toEqual({ used: 15861, size: 258400 });
    expect(state.limits.map((l) => [l.name, l.utilization])).toEqual([
      ["five_hour", 0.12],
      ["seven_day", 0.03],
    ]);
    expect(last(state)).toMatchObject({ kind: "turn", ok: true, ms: 3000 });
    expect(state.busy).toBe(false);
  });

  it("notes a failed or interrupted turn and an error", () => {
    const failed = run([
      {
        method: "error",
        params: { error: { message: "Model not supported" }, willRetry: false },
      },
      {
        method: "turn/completed",
        params: {
          turn: { status: "failed", error: { message: "Model not supported" } },
        },
      },
    ]);
    expect(failed.items.map((i) => i.kind)).toEqual(["note", "note", "turn"]);
    const stopped = run([
      { method: "turn/completed", params: { turn: { status: "interrupted" } } },
    ]);
    expect(last(stopped)).toMatchObject({ kind: "note", text: "Interrupted." });
  });

  it("shows a thread again with the user's messages", () => {
    const state = replayCodex([
      {
        method: "item/completed",
        params: {
          item: {
            type: "userMessage",
            id: "u",
            content: [{ type: "text", text: "Fix it" }],
          },
        },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "fileChange",
            id: "f",
            status: "completed",
            changes: [{ path: "a.rs", diff: "+x" }],
          },
        },
      },
      {
        method: "item/completed",
        params: { item: { type: "agentMessage", id: "m", text: "Done." } },
      },
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(["user", "tool", "text"]);
    expect(state.items[1]).toMatchObject({ name: "Edit", result: "+x" });
  });

  it("shows a review's findings as its answer", () => {
    const state = run([
      {
        method: "item/completed",
        params: { item: { type: "enteredReviewMode", id: "r" } },
      },
      {
        method: "item/completed",
        params: {
          item: { type: "exitedReviewMode", id: "r2", review: "No issues." },
        },
      },
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(["note", "text"]);
    expect(last(state)).toMatchObject({ text: "No issues." });
  });
});
