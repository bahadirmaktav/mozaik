import { describe, expect, it } from "vitest";
import {
  addUser,
  answered,
  apply,
  emptyChat,
  ended,
  replay,
  toolSummary,
  type ChatState,
} from "./transcript";

type Json = Record<string, unknown>;
const run = (lines: Json[], state: ChatState = emptyChat()) =>
  lines.reduce(apply, state);
const last = (state: ChatState) => state.items[state.items.length - 1];
const event = (e: Json) => ({ type: "stream_event", event: e });

describe("the Agent's transcript", () => {
  it("streams an answer and keeps one item when the whole message arrives", () => {
    const state = run(
      [
        event({ type: "message_start", message: { id: "m1" } }),
        event({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }),
        event({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "| a |" },
        }),
        event({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "\n|---|" },
        }),
      ],
      addUser(emptyChat(), "table please"),
    );
    expect(last(state)).toMatchObject({
      kind: "text",
      text: "| a |\n|---|",
      streaming: true,
    });
    const done = apply(state, {
      type: "assistant",
      message: {
        id: "m1",
        content: [{ type: "text", text: "| a |\n|---|\n| 1 |" }],
        usage: {
          input_tokens: 2,
          cache_read_input_tokens: 1000,
          output_tokens: 8,
        },
      },
    });
    expect(done.items.filter((i) => i.kind === "text")).toHaveLength(1);
    expect(last(done)).toMatchObject({
      text: "| a |\n|---|\n| 1 |",
      streaming: false,
    });
    expect(done.context).toEqual({ used: 1010, size: null });
    expect(done.busy).toBe(true);
  });

  it("asks for a tool's permission and shows its result", () => {
    let state = run([
      {
        type: "assistant",
        message: {
          id: "m2",
          content: [
            {
              type: "tool_use",
              id: "t1",
              name: "Write",
              input: { file_path: "C:\\w\\hello.txt", content: "hi" },
            },
          ],
        },
      },
      {
        type: "control_request",
        request_id: "r1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Write",
          description: "hello.txt",
          input: { file_path: "C:\\w\\hello.txt" },
          permission_suggestions: [{ type: "setMode", mode: "acceptEdits" }],
        },
      },
    ]);
    expect(last(state)).toMatchObject({
      kind: "permission",
      title: "hello.txt",
      canAlways: true,
      state: "pending",
    });
    state = answered(state, "r1", true);
    state = apply(state, {
      type: "user",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "File created" },
        ],
      },
    });
    expect(state.items[0]).toMatchObject({
      kind: "tool",
      result: "File created",
    });
    expect(state.items[1]).toMatchObject({ state: "allowed" });
  });

  it("ends a turn with the context window's size and the usage limits", () => {
    const state = run(
      [
        {
          type: "system",
          subtype: "init",
          model: "claude-x",
          slash_commands: ["compact", "doctor"],
          terminal_slash_commands: ["doctor"],
        },
        {
          type: "rate_limit_event",
          rate_limit_info: {
            status: "allowed",
            unifiedWindows: {
              five_hour: {
                utilization: 0.06,
                resetsAt: 100,
                status: "allowed",
              },
              seven_day: { utilization: 0.1, resetsAt: 200, status: "allowed" },
            },
          },
        },
        {
          type: "result",
          subtype: "success",
          duration_ms: 7000,
          total_cost_usd: 0.01,
          modelUsage: { "claude-x": { contextWindow: 1000000 } },
        },
      ],
      addUser(emptyChat(), "hi"),
    );
    expect(state.busy).toBe(false);
    expect(state.context?.size).toBe(1000000);
    expect(state.limits.map((l) => [l.name, l.utilization])).toEqual([
      ["five_hour", 0.06],
      ["seven_day", 0.1],
    ]);
    expect(state.commands.map((c) => c.name)).toEqual(["compact"]);
    expect(last(state)).toMatchObject({
      kind: "turn",
      ok: true,
      ms: 7000,
    });
  });

  it("notes an interruption and expires the open requests", () => {
    let state = run([
      {
        type: "control_request",
        request_id: "r2",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: {} },
      },
      {
        type: "user",
        message: {
          content: [{ type: "text", text: "[Request interrupted by user]" }],
        },
      },
      { type: "result", subtype: "error_during_execution" },
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(["permission", "note"]);
    expect(state.items[0]).toMatchObject({ state: "expired" });
    state = ended(addUser(state, "again"), "Claude exited");
    expect(last(state)).toMatchObject({ kind: "note", tone: "error" });
  });

  it("shows a saved conversation again without its commands and subagents", () => {
    const state = replay([
      {
        type: "user",
        message: { content: "<command-name>/login</command-name>" },
      },
      { type: "user", message: { content: "Fix the build" } },
      {
        type: "assistant",
        parent_tool_use_id: "t9",
        message: { id: "s", content: [{ type: "text", text: "sub" }] },
      },
      {
        type: "assistant",
        message: { id: "m", content: [{ type: "text", text: "Done." }] },
      },
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(["user", "text"]);
  });

  it("leaves out what Claude Code tells the model itself", () => {
    const note =
      "[Image: original 2400x2240, displayed at 1988x1855. Multiply coordinates by 1.21 to map to original image.]";
    const message = { content: [{ type: "text", text: note }] };
    const state = run([
      { type: "user", parent_tool_use_id: null, isSynthetic: true, message },
      { type: "user", isMeta: true, message: { content: note } },
    ]);
    expect(state.items).toEqual([]);
  });

  it("shows the pictures a saved message was sent with", () => {
    const state = replay([
      {
        type: "user",
        message: {
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "AAAA" },
            },
            { type: "text", text: "What is this?" },
          ],
        },
      },
    ]);
    expect(state.items[0]).toMatchObject({
      kind: "user",
      text: "What is this?",
      pictures: ["data:image/png;base64,AAAA"],
    });
  });

  it("takes the commands Claude's start describes, without its terminal-only ones or those the Agent's own controls do", () => {
    const state = run([
      {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "mozaik-initialize",
          response: {
            commands: [
              {
                name: "compact",
                description: "Free up context",
                argumentHint: "<instructions>",
              },
              { name: "doctor", description: "Check the install" },
              { name: "model", description: "Set the model" },
              { name: "effort", description: "Set the effort" },
              { name: "rename", description: "Rename the conversation" },
              { name: "__remote-workflow", description: "" },
              {
                name: "context-mode:ctx-stats",
                description: "Stats",
                aliases: ["ctx-stats"],
              },
            ],
          },
        },
      },
      {
        type: "system",
        subtype: "init",
        slash_commands: ["compact", "context-mode:ctx-stats", "color"],
        terminal_slash_commands: ["color"],
      },
    ]);
    expect(state.commands).toEqual([
      {
        name: "compact",
        description: "Free up context",
        hint: "<instructions>",
        aliases: [],
      },
      {
        name: "context-mode:ctx-stats",
        description: "Stats",
        hint: "",
        aliases: ["ctx-stats"],
      },
    ]);
  });

  it("names a tool call by what it works on", () => {
    expect(toolSummary({ command: "npm test\nmore" })).toBe("npm test");
    expect(
      toolSummary({ command: "npm test", description: "Run the tests" }),
    ).toBe("Run the tests");
    expect(toolSummary({ file_path: "/a/b.ts" })).toBe("/a/b.ts");
  });

  it("names the default model itself when no other entry stands for it", () => {
    // An account whose list has no Opus entry of its own.
    const state = apply(emptyChat(), {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "mozaik-initialize",
        response: {
          models: [
            {
              value: "default",
              resolvedModel: "claude-opus-5-6",
              displayName: "Default (recommended)",
              description: "Opus 5.6 · For complex work and everyday tasks",
            },
            {
              value: "sonnet",
              resolvedModel: "claude-sonnet-5-6",
              displayName: "Sonnet 5.6",
            },
          ],
        },
      },
    });
    expect(state.models?.map((m) => [m.id, m.label])).toEqual([
      ["claude-opus-5-6", "Opus 5.6"],
      ["sonnet", "Sonnet 5.6"],
    ]);
  });

  it("reads Claude's models with their versions, the older ones apart", () => {
    const model = { supportedEffortLevels: ["low", "high"] };
    const state = apply(emptyChat(), {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "mozaik-initialize",
        response: {
          models: [
            { value: "default", resolvedModel: "claude-opus-5-6" },
            {
              ...model,
              value: "opus",
              resolvedModel: "claude-opus-5-6",
              displayName: "Opus 5.6",
            },
            {
              value: "claude-haiku-4-5-20251001",
              displayName: "Haiku 4.5",
              overflow: true,
            },
          ],
        },
      },
    });
    expect(state.usualModel).toBe("claude-opus-5-6");
    expect(state.models).toEqual([
      {
        id: "opus",
        label: "Opus 5.6",
        resolved: "claude-opus-5-6",
        more: false,
        efforts: ["low", "high"],
      },
      {
        id: "claude-haiku-4-5-20251001",
        label: "Haiku 4.5",
        resolved: "claude-haiku-4-5-20251001",
        more: true,
        efforts: [],
      },
    ]);
  });
});
