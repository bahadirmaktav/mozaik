/**
 * What a conversation shows, built from the lines Claude Code writes in its stream-json
 * protocol (live) or keeps in its conversation file (shown again). Pure: `apply` returns a new
 * state for each line and never throws on a line it does not know; the protocol is Claude's and
 * changes with its versions (docs/decisions/059-agent-module.md).
 */
type Json = Record<string, unknown>;

export type Item =
  | {
      kind: "user";
      key: string;
      text: string;
      /** Pictures sent with it, as data URLs. */
      pictures?: string[];
    }
  | {
      kind: "text" | "thinking";
      key: string;
      message: string;
      text: string;
      streaming: boolean;
    }
  | {
      kind: "tool";
      key: string;
      tool: string;
      name: string;
      input: Json;
      /** The input's JSON while it streams in. */
      partial: string;
      result: string | null;
      error: boolean;
    }
  | {
      kind: "permission";
      key: string;
      request: string;
      tool: string;
      title: string;
      input: Json;
      /** Claude suggested rules that would allow it for the rest of the session. */
      canAlways: boolean;
      state: "pending" | "allowed" | "denied" | "expired";
    }
  | { kind: "note"; key: string; text: string; tone: "info" | "error" }
  | { kind: "turn"; key: string; ok: boolean; ms: number | null };

/** A slash command the agent offers. */
export interface Command {
  name: string;
  description: string;
  /** What it takes after its name, as the agent writes it. */
  hint: string;
  aliases: string[];
}
/** A model as Claude's `initialize` lists it. */
export interface ClaudeModel {
  /** What `--model` takes: an alias (`opus`) or a full id. */
  id: string;
  /** With its version: `Opus 5.6`. */
  label: string;
  /** The model an alias stands for. */
  resolved: string;
  /** An older one, under Claude's "More models". */
  more: boolean;
  /** Its effort levels; none when it takes no effort. */
  efforts: string[];
}
/** Claude's commands that work only in its terminal interface, until its `init` names them. */
const TERMINAL_ONLY = ["doctor", "color", "focus", "reload-plugins"];

export interface Limit {
  /** `five_hour`, `seven_day`, … as Claude names its windows. */
  name: string;
  /** 0 to 1, when Claude reports it. */
  utilization: number | null;
  /** Seconds since the epoch. */
  resetsAt: number | null;
  status: string;
}
/** An MCP server as Claude's `mcp_status` names it. */
export interface McpServer {
  name: string;
  /** `connected`, `pending`, `failed`, `needs-auth`, `disabled`, … */
  status: string;
  /** `user`, `project`, `local`, `dynamic`, …; `plugin` when a plugin brings it. */
  scope: string;
  tools: number;
  error: string;
}
export interface ChatState {
  items: Item[];
  /** A turn runs. */
  busy: boolean;
  /** Tokens in the context window after the last answer, and the window's size. */
  context: { used: number; size: number | null } | null;
  model: string | null;
  limits: Limit[];
  /** What the session cost by API prices, as Claude reports it. */
  cost: number | null;
  commands: Command[];
  /** Claude's models, once it started, and the one it uses unpicked. */
  models?: ClaudeModel[];
  usualModel?: string;
  /** Claude's MCP servers, once asked for; `mcpChanged` counts its answers to a change. */
  mcp: McpServer[] | null;
  mcpChanged: number;
  /** Claude's commands that work only in its terminal, as its `init` names them. */
  terminal: string[];
  /** Items are keyed by their number. */
  next: number;
  /** The answer streaming in, and its content blocks' items by their index. */
  message: string;
  blocks: Record<number, string>;
  /** OpenCode: the user's message ids (their parts are not shown again) and the context
   * window of each model it named. */
  users?: string[];
  sizes?: Record<string, number>;
}

export const emptyChat = (): ChatState => ({
  items: [],
  busy: false,
  context: null,
  model: null,
  limits: [],
  cost: null,
  commands: [],
  mcp: null,
  mcpChanged: 0,
  terminal: [],
  next: 0,
  message: "",
  blocks: {},
});

const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** An item before it has its key. */
export type Unkeyed<T = Item> = T extends unknown ? Omit<T, "key"> : never;

export function push(state: ChatState, item: Unkeyed): ChatState {
  const key = String(state.next);
  return {
    ...state,
    items: [...state.items, { ...item, key } as Item],
    next: state.next + 1,
  };
}
export function replace(
  state: ChatState,
  index: number,
  item: Item,
): ChatState {
  const items = state.items.slice();
  items[index] = item;
  return { ...state, items };
}

/** The user's own message, added when it is sent (Claude does not repeat it live). */
export function addUser(
  state: ChatState,
  text: string,
  pictures: string[] = [],
): ChatState {
  return { ...push(state, { kind: "user", text, pictures }), busy: true };
}
export function addNote(
  state: ChatState,
  text: string,
  tone: "info" | "error" = "info",
): ChatState {
  return push(state, { kind: "note", text, tone });
}
/** Open permission requests end with the turn or the process. */
export function expire(state: ChatState): ChatState {
  if (
    !state.items.some((i) => i.kind === "permission" && i.state === "pending")
  )
    return state;
  return {
    ...state,
    items: state.items.map((item) =>
      item.kind === "permission" && item.state === "pending"
        ? { ...item, state: "expired" }
        : item,
    ),
  };
}
/** The process ended; a turn it was in ends with it. */
export function ended(state: ChatState, error: string | null): ChatState {
  let next = expire({ ...state, busy: false });
  if (error) next = addNote(next, error, "error");
  return next;
}
export function answered(
  state: ChatState,
  request: string,
  allow: boolean,
): ChatState {
  const index = state.items.findIndex(
    (i) => i.kind === "permission" && i.request === request,
  );
  const item = state.items[index];
  if (item?.kind !== "permission") return state;
  return replace(state, index, {
    ...item,
    state: allow ? "allowed" : "denied",
  });
}

function usage(state: ChatState, value: unknown): ChatState {
  const u = obj(value);
  const used =
    (num(u.input_tokens) ?? 0) +
    (num(u.cache_creation_input_tokens) ?? 0) +
    (num(u.cache_read_input_tokens) ?? 0) +
    (num(u.output_tokens) ?? 0);
  if (!used) return state;
  return {
    ...state,
    context: { used, size: state.context?.size ?? null },
  };
}

/** A tool result's text: its string, or the text of its blocks. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  return list(content)
    .map((block) => {
      const b = obj(block);
      if (b.type === "text") return str(b.text);
      if (b.type === "image") return "[image]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export function findIndex(state: ChatState, test: (item: Item) => boolean) {
  for (let i = state.items.length - 1; i >= 0; i--)
    if (test(state.items[i])) return i;
  return -1;
}

function assistant(state: ChatState, line: Json): ChatState {
  const message = obj(line.message);
  const id = str(message.id);
  let next = state;
  if (line.isApiErrorMessage === true) {
    const text = list(message.content)
      .map((b) => str(obj(b).text))
      .join("\n");
    return addNote(next, text || "Claude's request failed.", "error");
  }
  for (const value of list(message.content)) {
    const block = obj(value);
    if (block.type === "text" || block.type === "thinking") {
      const kind = block.type;
      const text = str(kind === "text" ? block.text : block.thinking);
      const index = findIndex(
        next,
        (i) => i.kind === kind && i.message === id && i.streaming,
      );
      const item = next.items[index];
      if (item && item.kind === kind)
        next = replace(next, index, {
          ...item,
          // Claude may keep its thinking to itself (an empty text with a signature).
          text: text || item.text,
          streaming: false,
        });
      else if (text.trim())
        next = push(next, { kind, message: id, text, streaming: false });
    } else if (block.type === "tool_use") {
      const tool = str(block.id);
      const index = findIndex(
        next,
        (i) => i.kind === "tool" && i.tool === tool,
      );
      const item = next.items[index];
      if (item?.kind === "tool")
        next = replace(next, index, { ...item, input: obj(block.input) });
      else
        next = push(next, {
          kind: "tool",
          tool,
          name: str(block.name) || "Tool",
          input: obj(block.input),
          partial: "",
          result: null,
          error: false,
        });
    }
  }
  // The version an alias ran as, for a conversation read back.
  const ran = str(message.model);
  if (ran.startsWith("claude-") && !line.parent_tool_use_id)
    next = { ...next, model: ran };
  return usage(next, message.usage);
}

function user(state: ChatState, line: Json): ChatState {
  const content = obj(line.message).content;
  // What Claude Code tells the model itself (a resized picture's scale, a skill's text) is not
  // the user's: marked `isSynthetic` live and `isMeta` in the conversation file (2.1.358).
  const own = line.isSynthetic !== true && line.isMeta !== true;
  if (typeof content === "string") {
    const text = content.trim();
    return own && text && !text.startsWith("<")
      ? push(state, { kind: "user", text })
      : state;
  }
  let next = state;
  const typed: string[] = [];
  const pictures: string[] = [];
  for (const value of list(content)) {
    const block = obj(value);
    if (block.type === "image") {
      const source = obj(block.source);
      if (source.type === "base64" && str(source.data))
        pictures.push(
          `data:${str(source.media_type)};base64,${str(source.data)}`,
        );
    } else if (block.type === "tool_result") {
      const tool = str(block.tool_use_id);
      const index = findIndex(
        next,
        (i) => i.kind === "tool" && i.tool === tool,
      );
      const item = next.items[index];
      if (item?.kind === "tool")
        next = replace(next, index, {
          ...item,
          result: resultText(block.content),
          error: block.is_error === true,
        });
    } else if (block.type === "text") {
      const text = str(block.text).trim();
      if (text.startsWith("[Request interrupted"))
        next = addNote(next, "Interrupted.");
      else if (text && !text.startsWith("<")) typed.push(text);
    }
  }
  return own && (typed.length || pictures.length)
    ? push(next, { kind: "user", text: typed.join("\n"), pictures })
    : next;
}

function stream(state: ChatState, line: Json): ChatState {
  const event = obj(line.event);
  if (event.type === "message_start") {
    const message = obj(event.message);
    return usage(
      { ...state, message: str(message.id), blocks: {} },
      message.usage,
    );
  }
  const at = num(event.index);
  if (at === null) return state;
  if (event.type === "content_block_start") {
    const block = obj(event.content_block);
    let item: Unkeyed | null = null;
    if (block.type === "text" || block.type === "thinking")
      item = {
        kind: block.type,
        message: state.message,
        text: str(block.type === "text" ? block.text : block.thinking),
        streaming: true,
      };
    else if (block.type === "tool_use")
      item = {
        kind: "tool",
        tool: str(block.id),
        name: str(block.name) || "Tool",
        input: {},
        partial: "",
        result: null,
        error: false,
      };
    if (!item) return state;
    const key = String(state.next);
    return { ...push(state, item), blocks: { ...state.blocks, [at]: key } };
  }
  if (event.type !== "content_block_delta") return state;
  const key = state.blocks[at];
  const index = key === undefined ? -1 : findIndex(state, (i) => i.key === key);
  const item = state.items[index];
  const delta = obj(event.delta);
  if (item?.kind === "tool" && delta.type === "input_json_delta")
    return replace(state, index, {
      ...item,
      partial: item.partial + str(delta.partial_json),
    });
  if (item?.kind === "text" && delta.type === "text_delta")
    return replace(state, index, {
      ...item,
      text: item.text + str(delta.text),
    });
  if (item?.kind === "thinking" && delta.type === "thinking_delta")
    return replace(state, index, {
      ...item,
      text: item.text + str(delta.thinking),
    });
  return state;
}

/** Claude's answers to the view's own requests: its context usage, its MCP servers, a change. */
function answer(state: ChatState, response: Json): ChatState {
  const body = obj(response.response);
  const failed = response.subtype === "error";
  switch (response.request_id) {
    case "mozaik-context": {
      const used = num(body.totalTokens);
      const size = num(body.maxTokens);
      return failed || used === null
        ? state
        : {
            ...state,
            // The model it runs, an alias already resolved.
            model: str(body.model) || state.model,
            context: { used, size: size ?? state.context?.size ?? null },
          };
    }
    case "mozaik-usage": {
      // `get_usage`: each window's use in percent and its reset as a time.
      const found: Limit[] = Object.entries(obj(body.rate_limits))
        .map(([name, value]) => ({ name, w: obj(value) }))
        .filter(({ w }) => num(w.utilization) !== null)
        .map(({ name, w }) => {
          const reset = Date.parse(str(w.resets_at));
          return {
            name,
            utilization: (num(w.utilization) ?? 0) / 100,
            resetsAt: Number.isNaN(reset) ? null : Math.round(reset / 1000),
            status: str(w.locked_reason) ? "rejected" : "allowed",
          };
        });
      return failed || !found.length ? state : { ...state, limits: found };
    }
    case "mozaik-mcp-status":
      return failed
        ? addNote(
            state,
            str(response.error) || "The MCP servers could not be read",
            "error",
          )
        : {
            ...state,
            mcp: list(body.mcpServers)
              .map(obj)
              .map((server) => ({
                name: str(server.name),
                status: str(server.status) || "unknown",
                scope:
                  server.source === "plugin" ? "plugin" : str(server.scope),
                tools: list(server.tools).length,
                error: str(server.error),
              }))
              .filter((server) => server.name),
          };
    case "mozaik-mcp-change":
      return {
        ...(failed
          ? addNote(
              state,
              str(response.error) || "The MCP server did not change",
              "error",
            )
          : state),
        mcpChanged: state.mcpChanged + 1,
      };
    default:
      return state;
  }
}

function limits(state: ChatState, line: Json): ChatState {
  const info = obj(line.rate_limit_info);
  const windows = obj(info.unifiedWindows);
  const found: Limit[] = Object.entries(windows).map(([name, value]) => {
    const w = obj(value);
    return {
      name,
      utilization: num(w.utilization),
      resetsAt: num(w.resetsAt),
      status: str(w.status),
    };
  });
  if (!found.length && info.rateLimitType)
    found.push({
      name: str(info.rateLimitType),
      utilization: num(info.utilization),
      resetsAt: num(info.resetsAt),
      status: str(info.status),
    });
  if (!found.length) return state;
  const names = new Set(found.map((l) => l.name));
  return {
    ...state,
    limits: [...state.limits.filter((l) => !names.has(l.name)), ...found],
  };
}

function result(state: ChatState, line: Json): ChatState {
  let next = expire({ ...state, busy: false });
  const models = obj(line.modelUsage);
  const own = obj(models[next.model ?? ""] ?? Object.values(models)[0]);
  const size = num(own.contextWindow);
  if (size && next.context)
    next = { ...next, context: { ...next.context, size } };
  else if (size) next = { ...next, context: { used: 0, size } };
  const cost = num(line.total_cost_usd);
  if (cost !== null) next = { ...next, cost };
  const ok = line.subtype === "success" && line.is_error !== true;
  // An interrupted turn says so already.
  if (line.subtype === "error_during_execution") return next;
  if (!ok) {
    const text =
      str(line.result) || `Claude's turn failed (${str(line.subtype)}).`;
    next = addNote(next, text, "error");
  }
  return push(next, { kind: "turn", ok, ms: num(line.duration_ms) });
}

/** A command the box offers: not Claude's terminal-only, internal (`__`) or own-control ones. */
/** Claude's commands the Agent does in its own controls: sent as messages they would change
 * Claude behind them (the model and effort buttons, the list's rename). */
const OWN_CONTROLS = ["model", "effort", "rename"];
const offered = (name: string, terminal: string[]) =>
  Boolean(name) &&
  !name.startsWith("__") &&
  !terminal.includes(name) &&
  !OWN_CONTROLS.includes(name);

/** The state after one line Claude wrote. */
export function apply(state: ChatState, value: Json): ChatState {
  // A subagent's messages belong to its tool call, not to the conversation.
  if (value.parent_tool_use_id) return state;
  switch (value.type) {
    case "system":
      if (value.subtype === "init") {
        // Commands that work only in Claude's terminal interface are left out; those its
        // `initialize` answer described keep their descriptions.
        const terminal = list(value.terminal_slash_commands).map(str);
        const known = new Map(state.commands.map((c) => [c.name, c]));
        return {
          ...state,
          model: str(value.model) || state.model,
          terminal,
          commands: list(value.slash_commands)
            .map(str)
            .filter((name) => offered(name, terminal))
            .map(
              (name) =>
                known.get(name) ?? {
                  name,
                  description: "",
                  hint: "",
                  aliases: [],
                },
            ),
        };
      }
      if (value.subtype === "compact_boundary")
        return addNote(state, "The conversation was compacted.");
      return state;
    case "stream_event":
      return stream(state, value);
    case "assistant":
      return assistant(state, value);
    case "user":
      return user(state, value);
    case "control_request": {
      const request = obj(value.request);
      if (request.subtype !== "can_use_tool") return state;
      const tool = str(request.tool_name) || "Tool";
      return push(state, {
        kind: "permission",
        request: str(value.request_id),
        tool,
        title: str(request.description) || str(request.display_name) || tool,
        input: obj(request.input),
        canAlways: list(request.permission_suggestions).length > 0,
        state: "pending",
      });
    }
    case "control_cancel_request": {
      const id = str(value.request_id);
      const index = findIndex(
        state,
        (i) => i.kind === "permission" && i.request === id,
      );
      const item = state.items[index];
      return item?.kind === "permission"
        ? replace(state, index, { ...item, state: "expired" })
        : state;
    }
    case "control_response": {
      const response = obj(value.response);
      if (response.request_id !== "mozaik-initialize")
        return answer(state, response);
      // The answer to the `initialize` Rust starts Claude with: its commands, described.
      const start = obj(response.response);
      const found = list(start.commands).map(obj);
      const models = list(start.models)
        .map(obj)
        .filter((m) => str(m.value));
      if (models.length)
        state = {
          ...state,
          usualModel: str(
            models.find((m) => m.value === "default")?.resolvedModel,
          ),
          // The default is named by its own entry, or (an account may have none) as itself.
          models: models
            .map((m) =>
              m.value === "default" &&
              m.resolvedModel &&
              !models.some(
                (o) => o !== m && o.resolvedModel === m.resolvedModel,
              )
                ? {
                    ...m,
                    value: m.resolvedModel,
                    displayName: str(m.description).split(" · ")[0],
                  }
                : m,
            )
            .filter((m) => m.value !== "default")
            .map((m) => ({
              id: str(m.value),
              label: str(m.displayName) || str(m.value),
              resolved: str(m.resolvedModel) || str(m.value),
              more: m.overflow === true,
              efforts: list(m.supportedEffortLevels).map(str).filter(Boolean),
            })),
        };
      if (!found.length) return state;
      const terminal = state.terminal.length ? state.terminal : TERMINAL_ONLY;
      return {
        ...state,
        commands: found
          .filter((c) => offered(str(c.name), terminal))
          .map((c) => ({
            name: str(c.name),
            description: str(c.description),
            hint: str(c.argumentHint),
            aliases: list(c.aliases).map(str).filter(Boolean),
          })),
      };
    }
    case "rate_limit_event":
      return limits(state, value);
    case "result":
      return result(state, value);
    default:
      return state;
  }
}

/** A conversation shown again from Claude's file. */
export function replay(lines: Json[]): ChatState {
  let state = emptyChat();
  for (const line of lines) state = apply(state, line);
  return { ...expire(state), busy: false };
}

/** A tool call in a few words: the file it works on, a command's description or itself, a pattern. */
export function toolSummary(input: Json): string {
  const pick = (...keys: string[]) =>
    keys.map((k) => input[k]).find((v) => typeof v === "string" && v) as
      string | undefined;
  const value =
    pick("file_path", "notebook_path", "path") ??
    (pick("command") && pick("description", "command")) ??
    pick("pattern", "query", "url") ??
    pick("description", "prompt") ??
    "";
  const line = value.split("\n")[0];
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}
