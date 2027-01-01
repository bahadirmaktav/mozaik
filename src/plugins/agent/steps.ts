/**
 * The steps between two answers as one line: the agent's tool calls, its thinking and the
 * permissions the user gave, counted by what they did. Pure.
 */
import { baseName } from "../../lib/paths";
import { toolSummary, type Item } from "./transcript";

type Step = Extract<
  Item,
  { kind: "tool" | "text" | "thinking" | "permission" }
>;
type Tool = Extract<Item, { kind: "tool" }>;

export type Block =
  | { kind: "item"; item: Item }
  /** `live`: the agent is still at these steps. */
  | { kind: "steps"; key: string; items: Step[]; live: boolean };

const isStep = (item: Item): item is Step =>
  item.kind === "tool" ||
  item.kind === "thinking" ||
  (item.kind === "permission" && item.state === "allowed");

/**
 * The conversation with each run of two or more steps as one block. A pending, denied or
 * expired permission stays on its own, where the user sees it.
 */
export function groupSteps(items: Item[], busy: boolean): Block[] {
  const blocks: Block[] = [];
  let run: Step[] = [];
  const close = (live: boolean) => {
    if (run.length === 1) blocks.push({ kind: "item", item: run[0] });
    else if (run.length)
      blocks.push({
        kind: "steps",
        key: `steps-${run[0].key}`,
        items: run,
        live,
      });
    run = [];
  };
  // The steps are going on while only requests that wait for an answer follow them.
  let end = items.length;
  while (end > 0) {
    const item = items[end - 1];
    if (item.kind !== "permission" || item.state !== "pending") break;
    end--;
  }
  items.forEach((item, index) => {
    // The agent may keep its thinking to itself: nothing to show once it ends.
    if (item.kind === "thinking" && !item.text && !item.streaming) return;
    if (isStep(item)) {
      run.push(item);
      return;
    }
    close(busy && index >= end);
    blocks.push({ kind: "item", item });
  });
  close(busy);
  return blocks;
}

const KINDS: Record<string, string> = {
  Read: "read",
  NotebookRead: "read",
  Grep: "search",
  Glob: "search",
  LS: "search",
  List: "search",
  Bash: "run",
  PowerShell: "run",
  Shell: "run",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Write: "edit",
  WebSearch: "web",
  "Web search": "web",
  WebFetch: "page",
  "Web fetch": "page",
  Task: "agent",
  Agent: "agent",
};

/** The MCP server a tool belongs to: Claude's `mcp__server__tool`, Codex's `server.tool`. */
export function mcpServer(name: string): string | null {
  const server =
    /^mcp__(.+?)__/.exec(name)?.[1] ?? /^([^.\s]+)\.[^.\s]+$/.exec(name)?.[1];
  return (
    server
      ?.replace(/^plugin_[^_]+_/, "")
      .replace(/^claude_ai_/, "")
      .replace(/_/g, " ") ?? null
  );
}

/** The files a call works on: Codex's edit names several. */
function files({ input }: Tool): string[] {
  if (Array.isArray(input.changes))
    return input.changes.flatMap((change: unknown) => {
      const path = (change as { path?: unknown } | null)?.path;
      return typeof path === "string" ? [path] : [];
    });
  const path = input.file_path ?? input.notebook_path;
  return typeof path === "string" && path ? [path] : [];
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const times = (n: number) => (n === 1 ? "once" : `${n} times`);

/** What the steps did, in a few words, and how many calls failed. */
export function stepsSummary(items: Step[]): { text: string; failed: number } {
  const tools = items.filter((item): item is Tool => item.kind === "tool");
  const counts = new Map<string, number>();
  const servers = new Map<string, number>();
  const edited = new Set<string>();
  const read = new Set<string>();
  const add = (map: Map<string, number>, key: string) =>
    map.set(key, (map.get(key) ?? 0) + 1);
  for (const tool of tools) {
    const server = mcpServer(tool.name);
    const kind = KINDS[tool.name] ?? "other";
    if (server) add(servers, server);
    else if (kind === "edit") {
      // Only an edit that was made is said to be one.
      if (tool.result !== null && !tool.error)
        for (const file of files(tool)) edited.add(file);
    } else if (kind === "read") for (const file of files(tool)) read.add(file);
    else add(counts, kind);
  }
  const said = (kind: string, words: (n: number) => string) => {
    const n = counts.get(kind);
    return n ? [words(n)] : [];
  };
  const names = [...new Set([...edited].map(baseName))];
  const parts = [
    ...(edited.size
      ? [
          `edited ${edited.size > 3 ? count(edited.size, "file") : names.join(", ")}`,
        ]
      : []),
    ...(read.size ? [`read ${count(read.size, "file")}`] : []),
    ...said("search", (n) => `searched ${times(n)}`),
    ...said("run", (n) => `ran ${count(n, "command")}`),
    ...said("web", (n) => `searched the web ${times(n)}`),
    ...said("page", (n) => `fetched ${count(n, "page")}`),
    ...said("agent", (n) => `ran ${count(n, "agent")}`),
    ...[...servers].map(([server, n]) => `called ${server} ${times(n)}`),
    ...said("other", (n) => `used ${count(n, "other tool")}`),
  ];
  const text =
    parts.join(", ") ||
    (tools.length ? count(tools.length, "step") : "thought");
  return {
    text: text[0].toUpperCase() + text.slice(1),
    failed: tools.filter((tool) => tool.error).length,
  };
}

/** The step the agent is at: its tool and what that works on. */
export function currentStep(items: Step[]): { name: string; detail: string } {
  const step = items.filter((item) => item.kind !== "permission").pop();
  return step?.kind === "tool"
    ? { name: step.name, detail: toolSummary(step.input) }
    : { name: "Thinking…", detail: "" };
}
