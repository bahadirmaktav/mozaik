/**
 * What a Codex conversation shows, built from its app-server's JSON-RPC messages (live) or a
 * thread's items read back (`thread/read`, each as `item/completed`). It builds the same state
 * as Claude's lines (`transcript.ts`), so the view draws both alike. Pure, and it ignores what
 * it does not know (docs/decisions/059-agent-module.md).
 */
import {
  addNote,
  emptyChat,
  expire,
  findIndex,
  push,
  replace,
  type ChatState,
  type Item,
  type Limit,
  type Unkeyed,
} from "./transcript";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A tool call of a thread item: its name, what it works on and, once done, its result. */
function tool(item: Json): Unkeyed | null {
  const base = { kind: "tool" as const, tool: str(item.id), partial: "" };
  const status = str(item.status);
  const failed = status === "failed" || status === "declined";
  switch (item.type) {
    case "commandExecution": {
      const exit = num(item.exitCode);
      const done = status !== "inProgress" && status !== "";
      return {
        ...base,
        name: "Shell",
        input: { command: str(item.command) },
        result: done
          ? str(item.aggregatedOutput) || (failed ? status : "")
          : null,
        error: failed || (exit !== null && exit !== 0),
      };
    }
    case "fileChange": {
      const changes = list(item.changes).map(obj);
      const done = status !== "inProgress" && status !== "";
      return {
        ...base,
        name: "Edit",
        input: {
          file_path: changes.map((c) => str(c.path)).join(", "),
          changes,
        },
        result: done
          ? changes.map((c) => str(c.diff)).join("\n") || status
          : null,
        error: failed,
      };
    }
    case "mcpToolCall":
      return {
        ...base,
        name: `${str(item.server)}.${str(item.tool)}`,
        input: obj(item.arguments),
        result:
          status === "inProgress"
            ? null
            : JSON.stringify(item.result ?? item.error ?? "", null, 2),
        error: Boolean(item.error),
      };
    case "webSearch":
      return {
        ...base,
        name: "Web search",
        input: { query: str(item.query) },
        result: "",
        error: false,
      };
    default:
      return null;
  }
}

/** A thread item as it starts or completes. */
function item(state: ChatState, value: Json, done: boolean): ChatState {
  const id = str(value.id);
  if (value.type === "agentMessage" || value.type === "reasoning") {
    const kind = value.type === "agentMessage" ? "text" : "thinking";
    const text =
      kind === "text"
        ? str(value.text)
        : list(value.summary).map(str).join("\n\n");
    const index = findIndex(state, (i) => i.kind === kind && i.message === id);
    const known = state.items[index];
    if (known?.kind === kind)
      return replace(state, index, {
        ...known,
        text: text || known.text,
        streaming: !done,
      });
    if (!text && done) return state;
    return push(state, { kind, message: id, text, streaming: !done });
  }
  if (value.type === "contextCompaction" && done)
    return addNote(state, "The conversation was compacted.");
  if (value.type === "enteredReviewMode" && done)
    return addNote(state, "Reviewing the uncommitted changes.");
  // The review's findings are its answer.
  if (value.type === "exitedReviewMode" && done) {
    const review = str(value.review);
    return review
      ? push(state, {
          kind: "text",
          message: id,
          text: review,
          streaming: false,
        })
      : state;
  }
  const call = tool(value);
  if (!call || call.kind !== "tool") return state;
  const index = findIndex(state, (i) => i.kind === "tool" && i.tool === id);
  const known = state.items[index];
  return known?.kind === "tool"
    ? replace(state, index, { ...call, key: known.key } as Item)
    : push(state, call);
}

function delta(state: ChatState, params: Json, kind: "text" | "thinking") {
  const id = str(params.itemId);
  const text = str(params.delta);
  const index = findIndex(state, (i) => i.kind === kind && i.message === id);
  const known = state.items[index];
  if (known?.kind === kind)
    return replace(state, index, { ...known, text: known.text + text });
  return push(state, { kind, message: id, text, streaming: true });
}

/** Codex's windows by their length: five hours, a week, or as many days or minutes. */
function windowName(minutes: number | null) {
  if (minutes === 300) return "five_hour";
  if (minutes === 10080) return "seven_day";
  if (minutes && minutes % 1440 === 0) return `${minutes / 1440}_day`;
  return minutes ? `${minutes}_min` : "limit";
}
function limits(state: ChatState, params: Json): ChatState {
  const snapshot = obj(params.rateLimits);
  const found: Limit[] = [snapshot.primary, snapshot.secondary]
    .map(obj)
    .filter((w) => num(w.usedPercent) !== null)
    .map((w) => ({
      name: windowName(num(w.windowDurationMins)),
      utilization: (num(w.usedPercent) ?? 0) / 100,
      resetsAt: num(w.resetsAt),
      status: snapshot.rateLimitReachedType ? "limited" : "allowed",
    }));
  return found.length ? { ...state, limits: found } : state;
}

function approval(state: ChatState, value: Json): ChatState {
  const params = obj(value.params);
  const command = value.method === "item/commandExecution/requestApproval";
  const title = command
    ? str(params.command)
    : str(params.reason) || "Apply file changes";
  return push(state, {
    kind: "permission",
    request: typeof value.id === "string" ? value.id : JSON.stringify(value.id),
    tool: command ? "Shell" : "Edit",
    title: command ? str(params.reason) : title,
    input: command ? { command: title } : { description: title },
    canAlways: true,
    state: "pending",
  });
}

/** The state after one message of Codex's app-server. */
export function applyCodex(state: ChatState, value: Json): ChatState {
  const params = obj(value.params);
  switch (value.method) {
    case "item/started":
      return item(state, obj(params.item), false);
    case "item/completed":
      // The user's own message is shown as it is sent.
      if (obj(params.item).type === "userMessage") return state;
      return item(state, obj(params.item), true);
    case "item/agentMessage/delta":
      return delta(state, params, "text");
    case "item/reasoning/summaryTextDelta":
      return delta(state, params, "thinking");
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return approval(state, value);
    case "serverRequest/resolved": {
      const id = obj(params).requestId;
      const request = typeof id === "string" ? id : JSON.stringify(id);
      const index = findIndex(
        state,
        (i) =>
          i.kind === "permission" &&
          i.request === request &&
          i.state === "pending",
      );
      const known = state.items[index];
      return known?.kind === "permission"
        ? replace(state, index, { ...known, state: "expired" })
        : state;
    }
    case "thread/started":
      return { ...state, model: str(obj(params.thread).model) || state.model };
    case "thread/tokenUsage/updated": {
      const usage = obj(params.tokenUsage);
      const last = obj(usage.last);
      const used = (num(last.inputTokens) ?? 0) + (num(last.outputTokens) ?? 0);
      return used
        ? {
            ...state,
            context: { used, size: num(usage.modelContextWindow) },
          }
        : state;
    }
    case "account/rateLimits/updated":
      return limits(state, params);
    case "turn/completed": {
      const turn = obj(params.turn);
      let next = expire({ ...state, busy: false });
      const status = str(turn.status);
      if (status === "interrupted") return addNote(next, "Interrupted.");
      if (status === "failed")
        next = addNote(
          next,
          str(obj(turn.error).message) || "Codex's turn failed.",
          "error",
        );
      return push(next, {
        kind: "turn",
        ok: status === "completed",
        ms: num(turn.durationMs),
      });
    }
    case "error":
      return params.willRetry === true
        ? state
        : addNote(
            state,
            str(obj(params.error).message) || "Codex reported an error.",
            "error",
          );
    case "thread/compacted":
      return addNote(state, "The conversation was compacted.");
    default:
      return state;
  }
}

/** A Codex thread shown again from its items. */
export function replayCodex(lines: Json[]): ChatState {
  let state = emptyChat();
  for (const line of lines) {
    const value = obj(obj(line.params).item);
    if (value.type === "userMessage") {
      const content = list(value.content).map(obj);
      const text = content
        .map((c) => str(c.text))
        .join("\n")
        .trim();
      const pictures = content
        .filter(
          (c) => c.type === "image" && str(c.url).startsWith("data:image/"),
        )
        .map((c) => str(c.url));
      if (text || pictures.length)
        state = push(state, { kind: "user", text, pictures });
    } else state = applyCodex(state, line);
  }
  return { ...expire(state), busy: false };
}
