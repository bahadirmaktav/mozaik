/**
 * What an OpenCode conversation shows, built from its server's events (live) or its messages
 * read back (each as one `mozaik.message` line Rust makes). It builds the same state as
 * Claude's lines (`transcript.ts`), so the view draws both alike. Pure, and it ignores what it
 * does not know; checked against OpenCode 1.19.6 (docs/decisions/059-agent-module.md).
 */
import {
  addNote,
  emptyChat,
  expire,
  findIndex,
  push,
  replace,
  type ChatState,
  type Command,
  type Item,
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

/** OpenCode's tools by the names the view knows Claude's by. */
const TOOLS: Record<string, string> = {
  bash: "Shell",
  read: "Read",
  edit: "Edit",
  write: "Write",
  patch: "Edit",
  glob: "Glob",
  grep: "Grep",
  list: "List",
  webfetch: "Web fetch",
  websearch: "Web search",
  task: "Task",
  todowrite: "Todo",
};
const toolName = (name: string) =>
  TOOLS[name] ?? (name ? name[0].toUpperCase() + name.slice(1) : "Tool");

/** A tool's input with OpenCode's `filePath` named as the view shows Claude's. */
function toolInput(input: Json): Json {
  const path = str(input.filePath) || str(input.path);
  return path ? { ...input, file_path: path } : input;
}

function tool(state: ChatState, part: Json): ChatState {
  const run = obj(part.state);
  const status = str(run.status);
  const done = status === "completed" || status === "error";
  const id = str(part.callID) || str(part.id);
  const call: Unkeyed = {
    kind: "tool",
    tool: id,
    name: toolName(str(part.tool)),
    input: toolInput(obj(run.input)),
    partial: "",
    result: done ? str(run.output) || str(run.error) : null,
    error: status === "error",
  };
  const index = findIndex(state, (i) => i.kind === "tool" && i.tool === id);
  const known = state.items[index];
  return known?.kind === "tool"
    ? replace(state, index, { ...call, key: known.key } as Item)
    : push(state, call);
}

/** A text or reasoning part as it streams in or ends. */
function written(state: ChatState, part: Json, kind: "text" | "thinking") {
  const id = str(part.id);
  const text = str(part.text);
  const streaming = num(obj(part.time).end) === null;
  const index = findIndex(state, (i) => i.kind === kind && i.message === id);
  const known = state.items[index];
  if (known?.kind === kind)
    return replace(state, index, {
      ...known,
      text: text || known.text,
      streaming,
    });
  if (!text && !streaming) return state;
  return push(state, { kind, message: id, text, streaming });
}

function part(state: ChatState, value: Json): ChatState {
  if (state.users?.includes(str(value.messageID))) return state;
  // Parts OpenCode adds itself (a command's expanded prompt) are not the answer.
  if (value.synthetic === true) return state;
  switch (value.type) {
    case "text":
      return written(state, value, "text");
    case "reasoning":
      return written(state, value, "thinking");
    case "tool":
      return tool(state, value);
    case "compaction":
      return addNote(state, "The conversation was compacted.");
    default:
      return state;
  }
}

function delta(state: ChatState, value: Json): ChatState {
  if (value.field !== "text" || state.users?.includes(str(value.messageID)))
    return state;
  const id = str(value.partID);
  const index = findIndex(
    state,
    (i) => (i.kind === "text" || i.kind === "thinking") && i.message === id,
  );
  const known = state.items[index];
  if (known?.kind === "text" || known?.kind === "thinking")
    return replace(state, index, {
      ...known,
      text: known.text + str(value.delta),
    });
  return push(state, {
    kind: "text",
    message: id,
    text: str(value.delta),
    streaming: true,
  });
}

/** A message's details: who wrote it, the model, the context it used, its error. */
function message(state: ChatState, info: Json): ChatState {
  const id = str(info.id);
  if (info.role === "user")
    return state.users?.includes(id)
      ? state
      : { ...state, users: [...(state.users ?? []), id] };
  if (info.role !== "assistant") return state;
  const model =
    info.providerID && info.modelID
      ? `${str(info.providerID)}/${str(info.modelID)}`
      : state.model;
  const tokens = obj(info.tokens);
  const cache = obj(tokens.cache);
  const used =
    (num(tokens.input) ?? 0) +
    (num(tokens.output) ?? 0) +
    (num(tokens.reasoning) ?? 0) +
    (num(cache.read) ?? 0) +
    (num(cache.write) ?? 0);
  const size =
    (model ? state.sizes?.[model] : undefined) ?? state.context?.size ?? null;
  let next: ChatState = {
    ...state,
    model,
    context: used ? { used, size } : state.context,
    cost: num(info.cost) ?? state.cost,
  };
  const error = obj(info.error);
  if (error.name && error.name !== "MessageAbortedError")
    next = addNote(
      next,
      str(obj(error.data).message) || str(error.name),
      "error",
    );
  return next;
}

function asked(state: ChatState, value: Json): ChatState {
  const permission = str(value.permission);
  const metadata = obj(value.metadata);
  const patterns = list(value.patterns).map(str).filter(Boolean);
  const command = str(metadata.command);
  const path = str(metadata.filepath) || str(metadata.filePath);
  return push(state, {
    kind: "permission",
    request: str(value.id),
    tool: toolName(permission),
    title: command || path || patterns.join(", ") || permission,
    input: command
      ? { command }
      : path
        ? { file_path: path }
        : { description: patterns.join("\n") || permission },
    canAlways: list(value.always).length > 0,
    state: "pending",
  });
}

function replied(state: ChatState, value: Json): ChatState {
  const index = findIndex(
    state,
    (i) =>
      i.kind === "permission" &&
      i.request === str(value.requestID) &&
      i.state === "pending",
  );
  const known = state.items[index];
  return known?.kind === "permission"
    ? replace(state, index, {
        ...known,
        state: value.reply === "reject" ? "denied" : "allowed",
      })
    : state;
}

/** The turn ended: open requests expire, and a line marks its end. */
function idle(state: ChatState): ChatState {
  if (!state.busy) return state;
  return push(expire({ ...state, busy: false }), {
    kind: "turn",
    ok: true,
    ms: null,
  });
}

/** The state after one event of OpenCode's server (or one line Rust made). */
export function applyOpenCode(state: ChatState, value: Json): ChatState {
  const p = obj(value.properties);
  switch (value.type) {
    case "mozaik.ready": {
      const commands: Command[] = list(p.commands)
        .map(obj)
        .map((c) => ({
          name: str(c.name),
          description: str(c.description),
          hint: "",
          aliases: [],
        }))
        .filter((c) => c.name);
      const sizes: Record<string, number> = {};
      for (const [model, size] of Object.entries(obj(p.sizes)))
        if (num(size)) sizes[model] = num(size)!;
      const model = str(p.model) || state.model;
      return {
        ...state,
        commands,
        sizes,
        model,
        context:
          state.context ??
          (model && sizes[model] ? { used: 0, size: sizes[model] } : null),
      };
    }
    case "mozaik.question":
      return addNote(
        state,
        "OpenCode asked a question the Agent cannot answer; it was declined.",
      );
    case "message.updated":
      return message(state, obj(p.info));
    case "message.part.updated":
      return part(state, obj(p.part));
    case "message.part.delta":
      return delta(state, p);
    case "permission.asked":
      return asked(state, p);
    case "permission.replied":
      return replied(state, p);
    case "session.status":
      return str(obj(p.status).type) === "busy"
        ? { ...state, busy: true }
        : state;
    case "session.idle":
      return idle(state);
    case "session.error": {
      const error = obj(p.error);
      if (error.name === "MessageAbortedError")
        return addNote(expire({ ...state, busy: false }), "Interrupted.");
      return addNote(
        state,
        str(obj(error.data).message) || str(error.name) || "OpenCode failed.",
        "error",
      );
    }
    case "session.compacted":
      return addNote(state, "The conversation was compacted.");
    default:
      return state;
  }
}

/** An OpenCode conversation shown again from its messages. */
export function replayOpenCode(lines: Json[]): ChatState {
  let state = emptyChat();
  for (const line of lines) {
    const p = obj(line.properties);
    const info = obj(p.info);
    const parts = list(p.parts).map(obj);
    if (info.role === "user") {
      const text = parts
        .filter((x) => x.type === "text" && x.synthetic !== true)
        .map((x) => str(x.text))
        .join("\n")
        .trim();
      const pictures = parts
        .filter(
          (x) => x.type === "file" && str(x.url).startsWith("data:image/"),
        )
        .map((x) => str(x.url));
      if (text || pictures.length)
        state = push(state, { kind: "user", text, pictures });
      continue;
    }
    for (const x of parts) state = part(state, { ...x, time: { end: 1 } });
    state = message(state, info);
  }
  return { ...expire(state), busy: false };
}
