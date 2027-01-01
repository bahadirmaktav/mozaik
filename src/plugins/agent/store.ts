import { isTauri } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import {
  agentBackend,
  lastUsed,
  type AgentControl,
  type AgentEvent,
  type AgentInfo,
  type AgentDefaults,
  type CodexModel,
  type Kind,
  type PermissionMode,
  type Picture,
  type Recent,
} from "../../services/agent";
import { applyCodex, replayCodex } from "./codex";
import { applyOpenCode, replayOpenCode } from "./opencode";
import { kept, startKey } from "./sessionRules";
import {
  addNote,
  addUser,
  answered,
  apply,
  emptyChat,
  ended,
  replay,
  type ChatState,
  type Command,
} from "./transcript";

/**
 * The window's Agent panels and their sessions. A panel holds any number of sessions (its left
 * list); each session is one agent (Claude Code or Codex) in one folder, on one conversation,
 * with its own process. The conversations live in the agents' own stores; nothing is saved
 * here, and a new window starts with none (docs/decisions/059-agent-module.md).
 */
export interface Choices {
  /** Empty: the agent's default (for Codex, the model its list marks as default). */
  model: string;
  effort: string;
  mode: PermissionMode;
  /** Claude's profile; empty: the default one. */
  profile: string;
}
export interface Session {
  key: string;
  kind: Kind;
  folder: string;
  /** The conversation's title: the one it was opened with, else its first message. */
  title: string | null;
  /** The conversation's id, once the agent has one. */
  session: string | null;
  /** The agent has kept the conversation, so a new process continues it. */
  saved: boolean;
  /** The choices the running process started with, or null when none runs. */
  running: string | null;
  starting: boolean;
  choices: Choices;
  state: ChatState;
  /** A conversation being read back. */
  loading: boolean;
  /** Shown again from the list: its conversation is read when it is first shown. */
  unloaded: boolean;
}
export interface Panel {
  sessions: string[];
  active: string | null;
}
interface Store {
  panels: Map<string, Panel>;
  sessions: Map<string, Session>;
  listeners: Set<() => void>;
  /** Each start's number: lines of a process started before are dropped. */
  generations: Map<string, number>;
  info: Promise<AgentInfo> | null;
  codexModels: Promise<CodexModel[]> | null;
  openCodeModels: Promise<CodexModel[]> | null;
  /** The sessions opened before (app data), null until read. */
  recents: Recent[] | null;
  /** The slash commands Claude last reported, offered before a session's own arrive. */
  commands: Command[];
  /** The models Claude last reported, by profile, for sessions that have not started. */
  models?: Map<string, Pick<ChatState, "models" | "usualModel">>;
  /** The list's width in this window. */
  listWidth: number;
  /** The last choices made for each agent, for its next session. */
  last: Record<Kind, Choices>;
}
/** Each agent's short name, as the box and messages call it. */
export const AGENT_NAMES: Record<Kind, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
};
/** The list's width: dragged within these, back to the first with a double click. */
export const LIST_WIDTH = { initial: 236, min: 160, max: 480 };
const defaults = (): Choices => ({
  model: "",
  effort: "",
  mode: "default",
  profile: "",
});
const store: Store = import.meta.hot?.data.agentStore3 ?? {
  panels: new Map(),
  sessions: new Map(),
  listeners: new Set(),
  generations: new Map(),
  info: null,
  codexModels: null,
  openCodeModels: null,
  recents: null,
  listWidth: LIST_WIDTH.initial,
  commands: [],
  last: { claude: defaults(), codex: defaults(), opencode: defaults() },
};
if (import.meta.hot) import.meta.hot.data.agentStore3 = store;
const { panels, sessions, listeners, generations } = store;

let scheduled = false;
/** Changes with every redraw: a view of many sessions subscribes to it. */
let version = 0;
/** Lines stream in fast: the views redraw once per frame. */
function emit() {
  if (scheduled) return;
  scheduled = true;
  const run = () => {
    scheduled = false;
    version++;
    listeners.forEach((fn) => fn());
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else queueMicrotask(run);
}
export function useVersion() {
  return useSyncExternalStore(subscribe, () => version);
}
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const emptyPanel = (): Panel => ({ sessions: [], active: null });
export function panel(id: string) {
  let p = panels.get(id);
  if (!p) {
    p = emptyPanel();
    panels.set(id, p);
  }
  return p;
}
export const session = (key: string | null) =>
  key === null ? undefined : sessions.get(key);
export function usePanel(id: string) {
  return useSyncExternalStore(subscribe, () => panel(id));
}
export function useSession(key: string | null) {
  return useSyncExternalStore(subscribe, () => session(key));
}
function setPanel(id: string, change: (p: Panel) => Panel) {
  panels.set(id, change(panel(id)));
  emit();
}
function update(key: string, change: (s: Session) => Partial<Session>) {
  const s = sessions.get(key);
  if (!s) return;
  sessions.set(key, { ...s, ...change(s) });
  emit();
}
const updateState = (key: string, change: (s: ChatState) => ChatState) =>
  update(key, (s) => ({ state: change(s.state) }));

export function info() {
  store.info ??= agentBackend.info().catch((error: unknown) => {
    store.info = null;
    throw error;
  });
  return store.info;
}
export function codexModels() {
  store.codexModels ??= agentBackend.codexModels().catch((error: unknown) => {
    store.codexModels = null;
    throw error;
  });
  return store.codexModels;
}
const defaultsRead = new Map<string, Promise<AgentDefaults>>();
/** An agent's own default model and effort (for Claude, its profile's), read once. */
export function agentDefaults(kind: Kind, profile: string) {
  const key = `${kind}:${profile}`;
  let found = defaultsRead.get(key);
  if (!found) {
    found = agentBackend
      .defaults(kind, profile || null)
      .then((read) => ({
        model: read?.model ?? null,
        effort: read?.effort ?? null,
      }))
      .catch(() => ({ model: null, effort: null }));
    defaultsRead.set(key, found);
  }
  return found;
}
export function openCodeModels() {
  store.openCodeModels ??= agentBackend
    .openCodeModels()
    .catch((error: unknown) => {
      store.openCodeModels = null;
      throw error;
    });
  return store.openCodeModels;
}

/** The state after one line of a session's agent, or its conversation read back. */
const applyLine = (
  kind: Kind,
  state: ChatState,
  value: Record<string, unknown>,
) =>
  kind === "codex"
    ? applyCodex(state, value)
    : kind === "opencode"
      ? applyOpenCode(state, value)
      : apply(state, value);
const replayLines = (kind: Kind, lines: Record<string, unknown>[]) =>
  kind === "codex"
    ? replayCodex(lines)
    : kind === "opencode"
      ? replayOpenCode(lines)
      : replay(lines);

export function useListWidth() {
  return useSyncExternalStore(subscribe, () => store.listWidth);
}
export function setListWidth(width: number) {
  store.listWidth = Math.round(
    Math.min(LIST_WIDTH.max, Math.max(LIST_WIDTH.min, width)),
  );
  emit();
}
/** Reads the sessions opened before (again after a change). */
export function loadRecents() {
  return agentBackend.recents().then(
    (found) => {
      store.recents = found;
      emit();
    },
    () => {},
  );
}
export function useRecents() {
  return useSyncExternalStore(subscribe, () => store.recents);
}
/** Keeps a session in the list; `touch` moves it to the top, `open` says whether it stays open. */
function remember(s: Session, touch: boolean, open: boolean | null = null) {
  if (!s.session) return;
  void agentBackend
    .remember(
      {
        kind: s.kind,
        folder: s.folder,
        session: s.session,
        title: s.title ?? "Untitled conversation",
        profile: s.kind === "claude" ? s.choices.profile || null : null,
      },
      touch,
      open,
    )
    .then(loadRecents, () => {});
}
const restored = new Set<string>();
/** The sessions open when the Agent was last left, back in the first panel that shows the
 * list (none starts: each waits for a message, and its conversation is read when shown). */
export function restore(panelId: string) {
  if (restored.has(panelId) || store.recents === null) return;
  restored.add(panelId);
  const shown = new Set([...sessions.values()].map((s) => s.session));
  const back = store.recents.filter((r) => r.open && !shown.has(r.session));
  const latest = lastUsed(back);
  if (!latest) return;
  const keys = back.map((recent) => {
    const key = crypto.randomUUID();
    const session = blank(key, recent.kind, recent.folder);
    sessions.set(key, {
      ...session,
      choices: { ...session.choices, profile: recent.profile ?? "" },
      title: recent.title,
      session: recent.session,
      saved: true,
      unloaded: true,
    });
    return key;
  });
  setPanel(panelId, (p) => ({
    sessions: [...p.sessions, ...keys],
    active: p.active ?? keys[back.indexOf(latest)],
  }));
}
/** Takes a session out of the list; its conversation stays the agent's. */
export function forget(id: string) {
  void agentBackend.forget(id).then(loadRecents, () => {});
}
/** Continues a session of the list. */
export const openRecent = (panelId: string, recent: Recent) =>
  openConversation(
    panelId,
    recent.kind,
    recent.folder,
    recent.session,
    recent.title,
    recent.profile,
  );

/** The Agent's one panel in the application (as Tasks has one). */
export const AGENT_ID = "agent";
export function claimPanel() {
  return isTauri() ? agentBackend.claimPanel() : Promise.resolve(true);
}
export function createPanel() {
  if (!panels.has(AGENT_ID)) panels.set(AGENT_ID, emptyPanel());
  emit();
  return AGENT_ID;
}
/** Opens the session another module asked for (the IDE's Open in Agent), if any. */
export async function takeRequest(panelId: string) {
  if (!isTauri()) return;
  const asked = await agentBackend.takeRequest().catch(() => null);
  if (asked && panels.has(panelId)) addSession(panelId, asked[0], asked[1]);
}
/** Closing the panel ends its sessions' processes; those open come back when it opens again. */
export function disposePanel(id: string) {
  for (const key of panels.get(id)?.sessions ?? []) dropSession(key);
  restored.delete(id);
  if (isTauri()) void agentBackend.releasePanel().catch(() => {});
  if (panels.delete(id)) emit();
}
const folderName = (folder: string) =>
  folder
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || folder;
export function title(id: string) {
  const active = session(panels.get(id)?.active ?? null);
  return active ? folderName(active.folder) : "Agent";
}
export const busy = (key: string) => Boolean(sessions.get(key)?.state.busy);

const blank = (key: string, kind: Kind, folder: string): Session => ({
  key,
  kind,
  folder,
  title: null,
  session: null,
  saved: false,
  running: null,
  starting: false,
  choices: { ...store.last[kind] },
  state: emptyChat(),
  loading: false,
  unloaded: false,
});
/** A new session of an agent in a folder, shown at once; the folder joins the Agent's list. */
export function addSession(panelId: string, kind: Kind, folder: string) {
  const key = crypto.randomUUID();
  sessions.set(key, blank(key, kind, folder));
  void agentBackend.rememberFolder(folder).catch(() => {});
  setPanel(panelId, (p) => ({ sessions: [...p.sessions, key], active: key }));
  return key;
}
export function selectSession(panelId: string, key: string) {
  setPanel(panelId, (p) => ({ ...p, active: key }));
}
function stopProcess(key: string) {
  generations.set(key, (generations.get(key) ?? 0) + 1);
  void agentBackend.stop(key).catch(() => {});
}
function dropSession(key: string) {
  if (sessions.get(key)?.running !== null) stopProcess(key);
  generations.delete(key);
  sessions.delete(key);
}
/** Ends a session's process and takes it out of the list; the conversation stays the agent's. */
export function closeSession(panelId: string, key: string) {
  const s = sessions.get(key);
  // One nothing was written to has no conversation to come back to.
  if (s?.title) remember(s, false, false);
  dropSession(key);
  setPanel(panelId, (p) => {
    const index = p.sessions.indexOf(key);
    const rest = p.sessions.filter((k) => k !== key);
    const active =
      p.active === key
        ? (rest[Math.min(index, rest.length - 1)] ?? null)
        : p.active;
    return { sessions: rest, active };
  });
}
/** Nothing was said in it yet. */
export const fresh = (s: Session) =>
  !s.saved && !s.state.items.length && !s.loading;

/** A new conversation of the session's agent in its folder: the empty session there, or a new one. */
export function newConversation(panelId: string, key: string) {
  const s = sessions.get(key);
  if (!s) return;
  if (fresh(s)) return selectSession(panelId, key);
  addSession(panelId, s.kind, s.folder);
}

/** Shows a saved conversation: where it is open already, in an empty session of the same
 * agent and folder, or in a new session. The next message continues it. */
export async function openConversation(
  panelId: string,
  kind: Kind,
  folder: string,
  id: string,
  name: string,
  profile: string | null = null,
) {
  const p = panel(panelId);
  const open = p.sessions.find((k) => sessions.get(k)?.session === id);
  if (open) return selectSession(panelId, open);
  const active = session(p.active);
  const key =
    active && fresh(active) && active.kind === kind && active.folder === folder
      ? active.key
      : addSession(panelId, kind, folder);
  selectSession(panelId, key);
  // An empty session's agent may run already, on a conversation of its own.
  const before = sessions.get(key);
  if (before && (before.running !== null || before.starting)) stopProcess(key);
  update(key, ({ choices }) => ({
    running: null,
    choices: { ...choices, profile: profile ?? "" },
    session: id,
    title: name,
    saved: true,
    unloaded: true,
    state: emptyChat(),
  }));
  remember(sessions.get(key)!, true, true);
  await load(key);
}
/** Reads a session's conversation back from its agent. */
export async function load(key: string) {
  const s = sessions.get(key);
  if (!s?.session || !s.unloaded || s.loading) return;
  const id = s.session;
  update(key, () => ({ loading: true, unloaded: false }));
  try {
    const lines = await agentBackend.transcript(
      { kind: s.kind, folder: s.folder, profile: s.choices.profile || null },
      id,
    );
    if (sessions.get(key)?.session !== id) return;
    update(key, () => ({
      state: replayLines(s.kind, lines),
      loading: false,
    }));
  } catch (error) {
    update(key, (now) => ({
      loading: false,
      state: addNote(now.state, String(error), "error"),
    }));
  }
}
/** A conversation renamed or removed in the list: the sessions showing it follow. */
export function renamed(id: string, name: string) {
  for (const s of sessions.values())
    if (s.session === id) {
      update(s.key, () => ({ title: name }));
      remember({ ...s, title: name }, false);
    }
  const recent = store.recents?.find((r) => r.session === id);
  if (recent && ![...sessions.values()].some((s) => s.session === id))
    void agentBackend
      .remember({ ...recent, title: name }, false)
      .then(loadRecents, () => {});
}
export function removed(panelId: string, id: string) {
  for (const s of [...sessions.values()])
    if (s.session === id) closeSession(panelId, s.key);
  forget(id);
}

export function choose(key: string, change: Partial<Choices>) {
  const s = sessions.get(key);
  if (!s) return;
  const choices = { ...s.choices, ...change };
  store.last[s.kind] = choices;
  // Another profile is another account, with its own limits and servers.
  const moved = choices.profile !== s.choices.profile;
  update(key, ({ state }) => ({
    choices,
    state: moved
      ? { ...state, limits: [], mcp: null, models: undefined }
      : state,
  }));
  // Claude changes its permission mode in the running process; the rest wait for the next
  // message (Codex takes its model and effort with each message, its mode with a new start).
  if (change.mode && s.kind === "claude" && s.running !== null)
    void agentBackend
      .setMode(key, change.mode)
      .catch((error: unknown) =>
        updateState(key, (state) => addNote(state, String(error), "error")),
      );
}

function onEvent(key: string, generation: number, event: AgentEvent) {
  if (generations.get(key) !== generation) return;
  if (event.kind === "line") {
    const value = event.value;
    update(key, (s) => ({
      state: applyLine(s.kind, s.state, value),
      saved: s.saved || kept(s.kind, value),
    }));
    if (
      value.type === "control_response" ||
      (value.type === "system" && value.subtype === "init")
    ) {
      const s = sessions.get(key);
      if (s?.state.commands.length) store.commands = s.state.commands;
      if (s?.state.models)
        (store.models ??= new Map()).set(s.choices.profile, s.state);
    }
    if (value.type === "system" && value.subtype === "init") {
      const s = sessions.get(key);
      // `/clear` goes on in a new conversation: the session follows it.
      const id = value.session_id;
      if (s && typeof id === "string" && id !== s.session) {
        update(key, () => ({ session: id }));
        remember({ ...s, session: id }, true, true);
      }
    }
    return;
  }
  const failed = event.code !== 0 || sessions.get(key)?.state.busy;
  const error = failed
    ? event.error.split("\n").slice(-6).join("\n") ||
      `The agent exited${event.code === null ? "" : ` with code ${event.code}`}.`
    : null;
  update(key, (s) => ({ running: null, state: ended(s.state, error) }));
}

/** Codex's model for a message: the one picked, else the one its list marks as default. */
async function codexModel(s: Session) {
  if (s.choices.model) return s.choices.model;
  const models = await codexModels().catch(() => []);
  return (models.find((m) => m.isDefault) ?? models[0])?.id ?? null;
}

const CLOSED = "The session was closed.";
/** The start each session waits for: a message sent meanwhile joins it, never starts another. */
const starts = new Map<string, Promise<void>>();
async function ensureProcess(key: string) {
  for (let going = starts.get(key); going; going = starts.get(key))
    await going.catch(() => {});
  const start = startProcess(key);
  starts.set(key, start);
  try {
    await start;
  } finally {
    if (starts.get(key) === start) starts.delete(key);
  }
}
/** Not a model Claude lists without effort levels (Haiku 4.5). */
const takesEffort = (s: Session) =>
  claudeModels(s).models.find((m) => m.id === s.choices.model)?.efforts
    .length !== 0;
async function startProcess(key: string) {
  const s = sessions.get(key);
  if (!s) throw new Error(CLOSED);
  const wanted = startKey(s);
  if (s.running === wanted) return;
  if (s.running !== null) stopProcess(key);
  const generation = (generations.get(key) ?? 0) + 1;
  generations.set(key, generation);
  update(key, () => ({ starting: true }));
  try {
    const model =
      s.kind === "codex" ? await codexModel(s) : s.choices.model || null;
    const id = await agentBackend.start(
      {
        id: key,
        kind: s.kind,
        folder: s.folder,
        session: s.session,
        resume: s.saved && s.session !== null,
        mode: s.choices.mode,
        model,
        effort:
          s.kind === "claude" && takesEffort(s)
            ? s.choices.effort || null
            : null,
        profile: s.kind === "claude" ? s.choices.profile || null : null,
      },
      (event) => onEvent(key, generation, event),
    );
    if (generations.get(key) !== generation) {
      // Closed, or given another conversation, while it started.
      await agentBackend.stop(key).catch(() => {});
      throw new Error(CLOSED);
    }
    update(key, () => ({ session: id, running: wanted, starting: false }));
  } catch (error) {
    update(key, () => ({ starting: false }));
    throw error;
  }
}

/** Sends the user's message and pictures; one sent while the agent works joins its turn. */
export async function send(
  key: string,
  text: string,
  pictures: Picture[] = [],
) {
  const message = text.trim();
  const s = sessions.get(key);
  if ((!message && !pictures.length) || !s) return;
  update(key, (now) => ({
    state: addUser(
      now.state,
      message,
      pictures.map((p) => `data:${p.mediaType};base64,${p.data}`),
    ),
    title: now.title ?? (message.split("\n")[0].slice(0, 80) || "Picture"),
  }));
  try {
    await ensureProcess(key);
    const now = sessions.get(key)!;
    remember(now, true, true);
    const codex = now.kind === "codex";
    await agentBackend.send(
      key,
      message,
      pictures,
      codex ? await codexModel(now) : now.choices.model || null,
      codex ? now.choices.effort || null : null,
    );
  } catch (error) {
    updateState(key, (state) => ended(state, String(error)));
  }
}
/** The slash commands a session offers: Claude's own once it reported them, else the last
 * reported, else the usual ones; Codex's that its protocol has. */
const command = (name: string, description: string): Command => ({
  name,
  description,
  hint: "",
  aliases: [],
});
const CODEX_COMMANDS = [
  command("compact", "Free up context by summarizing the conversation"),
  command("review", "Review the uncommitted changes"),
];
const COMPACT = CODEX_COMMANDS[0];
export function commands(s: Session): Command[] {
  if (s.kind === "codex") return CODEX_COMMANDS;
  if (s.kind === "opencode")
    return [COMPACT, ...s.state.commands.filter((c) => c.name !== "compact")];
  if (s.state.commands.length) return s.state.commands;
  return store.commands;
}
/** Claude's models for a session: those its start reported, else its profile's last ones. */
export function claudeModels(s: Session) {
  const from = s.state.models ? s.state : store.models?.get(s.choices.profile);
  return { models: from?.models ?? [], usual: from?.usualModel ?? "" };
}
/** Starts an agent before its session's first message: Claude's start answers with its commands,
 * context, limits and MCP servers (no turn runs). */
export function prepare(key: string) {
  void ensureProcess(key).catch((error: unknown) => {
    if (error instanceof Error && error.message === CLOSED) return;
    updateState(key, (state) => addNote(state, String(error), "error"));
  });
}
/** A Claude profile logged in or out: its idle processes still hold the old account, so they
 * end (the next message starts them again), and an empty session's starts again now. */
export function accountChanged(profile: string, main: string) {
  for (const s of [...sessions.values()]) {
    if (s.kind !== "claude" || (s.choices.profile || main) !== profile)
      continue;
    if (s.running === null || s.state.busy) continue;
    stopProcess(s.key);
    update(s.key, (now) => ({
      running: null,
      state: { ...now.state, limits: [], mcp: null },
    }));
    if (fresh(s)) prepare(s.key);
  }
}
/** Asks Claude for its context usage or its MCP servers, or changes a server, starting it
 * first when it does not run (no turn runs); while it starts, the start's own answers come. */
export function control(
  key: string,
  what: AgentControl,
  server: string | null = null,
) {
  const s = sessions.get(key);
  if (!s || s.kind !== "claude" || s.starting) return;
  const ask = () => agentBackend.control(key, what, server);
  void (s.running === null ? ensureProcess(key).then(ask) : ask()).catch(
    (error: unknown) =>
      updateState(key, (state) => addNote(state, String(error), "error")),
  );
}
/** Runs a Codex command (`/compact`, `/review`) or an OpenCode one (with what was typed after
 * it) as the turn it starts. */
export async function runCommand(key: string, name: string, args = "") {
  const s = sessions.get(key);
  if (!s) return;
  const typed = `/${name}${args ? ` ${args}` : ""}`;
  update(key, (now) => ({
    state: addUser(now.state, typed),
    title: now.title ?? typed,
  }));
  try {
    await ensureProcess(key);
    const now = sessions.get(key)!;
    remember(now, true, true);
    const model =
      now.kind === "opencode" ? now.choices.model || now.state.model : null;
    await agentBackend.command(key, name, args, model);
  } catch (error) {
    updateState(key, (state) => ended(state, String(error)));
  }
}
export function interrupt(key: string) {
  if (sessions.get(key)?.running === null) return;
  void agentBackend.interrupt(key).catch(() => {});
}
export function answer(
  key: string,
  request: string,
  allow: boolean,
  always = false,
) {
  updateState(key, (state) => answered(state, request, allow));
  void agentBackend
    .permission(key, request, allow, always)
    .catch((error: unknown) =>
      updateState(key, (state) => addNote(state, String(error), "error")),
    );
}

/** What a session is doing, for its row in the list. */
export function status(s: Session) {
  if (
    s.state.items.some((i) => i.kind === "permission" && i.state === "pending")
  )
    return "waiting";
  if (s.state.busy || (s.starting && !fresh(s))) return "working";
  return "idle";
}
/** A session of this window runs the conversation: it is neither renamed nor removed. */
export const runs = (id: string) =>
  [...sessions.values()].some((s) => s.session === id && s.running !== null);

/** Names a session from the list: in the list, and in its agent's own store unless it runs. */
export async function renameSession(
  where: Pick<Recent, "kind" | "folder" | "session" | "profile">,
  name: string,
) {
  const title = name.trim();
  if (!title) return;
  if (!runs(where.session)) {
    const open = [...sessions.values()].find(
      (s) => s.session === where.session,
    );
    await agentBackend.rename(
      {
        kind: where.kind,
        folder: where.folder,
        profile: open ? open.choices.profile || null : (where.profile ?? null),
      },
      where.session,
      title,
    );
  }
  renamed(where.session, title);
}
