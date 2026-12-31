import { describe, expect, it } from "vitest";
import { applyOpenCode, replayOpenCode } from "./opencode";
import { addUser, emptyChat, type ChatState } from "./transcript";

type Json = Record<string, unknown>;
const run = (lines: Json[], state: ChatState = emptyChat()) =>
  lines.reduce(applyOpenCode, state);
const event = (type: string, properties: Json) => ({ type, properties });
const S = "ses_d32202443ffePTQXYGrti1lycq";

// Shapes as OpenCode 1.19.6's `/event` stream sends them.
describe("the Agent's OpenCode transcript", () => {
  it("streams an answer, asks before a command and ends the turn", () => {
    let state = run(
      [
        event("mozaik.ready", {
          commands: [{ name: "review", description: "Review changes" }],
          model: "opencode/big-pickle",
          sizes: { "opencode/big-pickle": 200000 },
        }),
        event("message.updated", {
          sessionID: S,
          info: { id: "msg_u", role: "user", sessionID: S },
        }),
        event("message.part.updated", {
          part: {
            id: "prt_u",
            messageID: "msg_u",
            sessionID: S,
            type: "text",
            text: "Create hello.txt",
          },
        }),
        event("session.status", { sessionID: S, status: { type: "busy" } }),
        event("message.part.updated", {
          part: {
            id: "prt_r",
            messageID: "msg_a",
            sessionID: S,
            type: "reasoning",
            text: "",
            time: { start: 1 },
          },
        }),
        event("message.part.delta", {
          sessionID: S,
          messageID: "msg_a",
          partID: "prt_r",
          field: "text",
          delta: "**Thinking**",
        }),
        event("message.part.updated", {
          part: {
            id: "prt_t",
            messageID: "msg_a",
            sessionID: S,
            type: "tool",
            tool: "bash",
            callID: "call-1",
            state: {
              status: "running",
              input: { command: "echo hi > hello.txt" },
            },
          },
        }),
        event("permission.asked", {
          id: "per_1",
          sessionID: S,
          permission: "bash",
          patterns: ["echo hi > hello.txt"],
          metadata: { command: "echo hi > hello.txt" },
          always: ["echo *"],
        }),
      ],
      addUser(emptyChat(), "Create hello.txt"),
    );
    expect(state.commands.map((c) => c.name)).toEqual(["review"]);
    expect(state.model).toBe("opencode/big-pickle");
    expect(state.items.map((i) => i.kind)).toEqual([
      "user",
      "thinking",
      "tool",
      "permission",
    ]);
    const asked = state.items[3];
    expect(asked).toMatchObject({
      kind: "permission",
      request: "per_1",
      tool: "Shell",
      title: "echo hi > hello.txt",
      canAlways: true,
      state: "pending",
    });
    state = run(
      [
        event("permission.replied", {
          sessionID: S,
          requestID: "per_1",
          reply: "once",
        }),
        event("message.part.updated", {
          part: {
            id: "prt_t",
            messageID: "msg_a",
            sessionID: S,
            type: "tool",
            tool: "bash",
            callID: "call-1",
            state: {
              status: "completed",
              input: { command: "echo hi > hello.txt" },
              output: "(no output)",
            },
          },
        }),
        event("message.part.updated", {
          part: {
            id: "prt_x",
            messageID: "msg_a",
            sessionID: S,
            type: "text",
            text: "| a | b |",
            time: { start: 2, end: 3 },
          },
        }),
        event("message.updated", {
          sessionID: S,
          info: {
            id: "msg_a",
            role: "assistant",
            providerID: "opencode",
            modelID: "big-pickle",
            tokens: {
              input: 19810,
              output: 120,
              reasoning: 0,
              cache: { read: 100, write: 0 },
            },
          },
        }),
        event("session.idle", { sessionID: S }),
      ],
      state,
    );
    expect(state.items[2]).toMatchObject({
      kind: "tool",
      name: "Shell",
      result: "(no output)",
      error: false,
    });
    expect(state.items[3]).toMatchObject({ state: "allowed" });
    expect(state.items[4]).toMatchObject({
      kind: "text",
      text: "| a | b |",
      streaming: false,
    });
    expect(state.items[5]).toMatchObject({ kind: "turn", ok: true });
    expect(state.context).toEqual({ used: 20030, size: 200000 });
    expect(state.busy).toBe(false);
  });

  it("notes an interrupt and a declined question", () => {
    const state = run(
      [
        event("session.error", {
          sessionID: S,
          error: { name: "MessageAbortedError", data: {} },
        }),
        { type: "mozaik.question", properties: {} },
      ],
      addUser(emptyChat(), "go"),
    );
    expect(state.busy).toBe(false);
    expect(state.items.slice(1).map((i) => i.kind)).toEqual(["note", "note"]);
  });

  it("shows a session again from its messages", () => {
    const state = replayOpenCode([
      {
        type: "mozaik.message",
        properties: {
          info: { id: "msg_u", role: "user" },
          parts: [
            { id: "p1", type: "text", text: "What is this?" },
            {
              id: "p2",
              type: "file",
              mime: "image/png",
              url: "data:image/png;base64,AA==",
            },
          ],
        },
      },
      {
        type: "mozaik.message",
        properties: {
          info: {
            id: "msg_a",
            role: "assistant",
            providerID: "opencode",
            modelID: "big-pickle",
          },
          parts: [
            { id: "s", type: "step-start" },
            { id: "t", type: "text", text: "A red square." },
          ],
        },
      },
    ]);
    expect(state.items).toMatchObject([
      {
        kind: "user",
        text: "What is this?",
        pictures: ["data:image/png;base64,AA=="],
      },
      { kind: "text", text: "A red square.", streaming: false },
    ]);
    expect(state.model).toBe("opencode/big-pickle");
  });
});
