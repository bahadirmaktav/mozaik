import { useSyncExternalStore } from "react";
import type { SavedSession } from "../../services/agentSessions";
import {
  createSession,
  disposeSession,
  getSession,
  hasSession,
  subscribe as subscribeSessions,
  type AgentName,
  type Conversation,
} from "../../terminal-core/sessions";
import {
  dropSessions,
  forgetSaved,
  hasSaved,
  keepSessions,
  releaseSaved,
  subscribeSaved,
  takeSaved,
  waitingSessions,
} from "./agentSaved";

/**
 * The coding agents beside the code editors: a project's one docked panel, over terminal
 * sessions that run `claude`, `codex` or `opencode` in its folder, in the user's shell (`terminal.rs`).
 * The sessions live here, not in the layout: minimized, the panel leaves the layout and they go
 * on, and it returns to the same ones. They end with their own close button, or the IDE's close;
 * those the IDE's or the window's close ended return with the project (`agentSaved.ts`).
 */
export const AGENTS: { id: AgentName; name: string }[] = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "opencode", name: "OpenCode" },
];
export const agentName = (agent: AgentName) =>
  AGENTS.find((a) => a.id === agent)?.name ?? agent;

export interface AgentSession {
  id: string;
  /** Its ID on the project's list, the same after a return. */
  entry: string;
  conversation: string | null;
  agent: AgentName;
  /** Its number among the agent's sessions; a closed one's number is not used again. */
  number: number;
  /** The name the user gave its tab; kept when the session restarts. */
  name: string | null;
}
export interface AgentPanel {
  id: string;
  project: string;
  directory: string;
  sessions: AgentSession[];
  /** The agent shown, whose sessions are the panel's tabs. */
  agent: AgentName;
  /** The session last shown of each agent. */
  selected: Partial<Record<AgentName, string>>;
  numbers: Partial<Record<AgentName, number>>;
  /** The code's share of the split around the panel when it was minimized. */
  codeShare: number | null;
  /** The sessions the project was left with are being looked for. */
  restoring: boolean;
}
const panels = new Map<string, AgentPanel>();
const listeners = new Set<() => void>();
let version = 0;
function emit() {
  version++;
  listeners.forEach((fn) => fn());
}
function change(id: string, next: Partial<AgentPanel>) {
  const panel = panels.get(id);
  if (!panel) return;
  const changed = { ...panel, ...next };
  panels.set(id, changed);
  if (next.sessions || next.selected) keep(changed);
  emit();
}
/** OpenCode has no known way to tell its conversation, so its sessions do not return. */
const returns = (agent: AgentName): agent is SavedSession["agent"] =>
  agent !== "opencode";
/** Writes the panel's sessions to the project's list when something of them changed. */
const kept = new Map<string, string>();
function keep(panel: AgentPanel) {
  const sessions = panel.sessions.flatMap((s) =>
    returns(s.agent)
      ? {
          id: s.entry,
          agent: s.agent,
          conversation: s.conversation,
          name: s.name,
          number: s.number,
          selected: panel.selected[s.agent] === s.id,
        }
      : [],
  );
  const text = JSON.stringify(sessions);
  if (text === (kept.get(panel.id) ?? "[]")) return;
  kept.set(panel.id, text);
  if (sessions.length) keepSessions(panel.directory, sessions);
}
/** A new session's place on the list and its conversation; Claude takes the ID it is given. */
function fresh(agent: AgentName): Conversation | null {
  if (!returns(agent)) return null;
  return {
    entry: crypto.randomUUID(),
    id: agent === "claude" ? crypto.randomUUID() : null,
    resume: false,
  };
}
export function subscribe(listener: () => void) {
  const stop = subscribeSessions(listener);
  const stopSaved = subscribeSaved(listener);
  listeners.add(listener);
  return () => {
    stop();
    stopSaved();
    listeners.delete(listener);
  };
}
export const agentPanel = (id: string) => panels.get(id) ?? null;
export const agentPanelOf = (project: string) =>
  [...panels.values()].find((p) => p.project === project) ?? null;
export const agentProject = (id: string) => panels.get(id)?.project ?? null;
export const agentTitle = () => "Coding Agents";
/** Its tab's text; the icon lit beside the tabs says whose session it is. */
export const sessionLabel = (session: AgentSession) =>
  session.name ?? `Session ${session.number}`;
export const sessionName = (session: AgentSession) =>
  session.name ?? `${agentName(session.agent)} ${session.number}`;
/** The project's panel, created without a session the first time. */
export function ensureAgentPanel(project: string, directory: string) {
  const known = agentPanelOf(project);
  if (known) {
    // Without sessions it follows the IDE to another folder.
    if (!known.sessions.length && known.directory !== directory)
      change(known.id, { directory });
    return known.id;
  }
  const id = crypto.randomUUID();
  panels.set(id, {
    id,
    project,
    directory,
    sessions: [],
    agent: "claude",
    selected: {},
    numbers: {},
    codeShare: null,
    restoring: false,
  });
  emit();
  return id;
}
/** The session shown: the shown agent's last one. */
export function shownSession(panel: AgentPanel) {
  return (
    panel.sessions.find((s) => s.id === panel.selected[panel.agent]) ?? null
  );
}
export const sessionsOf = (panel: AgentPanel, agent: AgentName) =>
  panel.sessions.filter((s) => s.agent === agent);
/** The agent's icon: its open sessions and those waiting to return; `waiting` when only these. */
export function agentCount(project: string | null, agent: AgentName) {
  if (!project) return { count: 0, waiting: false };
  const panel = agentPanelOf(project);
  const open = panel ? sessionsOf(panel, agent).length : 0;
  const root = panel?.sessions.length ? panel.directory : null;
  const left = waitingSessions(project, root, agent);
  return { count: open + left, waiting: !open && left > 0 };
}
/** Starts one more session of the agent and shows it. */
export function addAgentSession(panelId: string, agent: AgentName) {
  const panel = panels.get(panelId);
  if (!panel) return;
  const number = (panel.numbers[agent] ?? 0) + 1;
  const conversation = fresh(agent);
  const id = createSession(
    panel.directory,
    null,
    null,
    null,
    agent,
    conversation,
  );
  const session: AgentSession = {
    id,
    entry: conversation?.entry ?? id,
    conversation: conversation?.id ?? null,
    agent,
    number,
    name: null,
  };
  change(panelId, {
    agent,
    sessions: [...panel.sessions, session],
    selected: { ...panel.selected, [agent]: session.id },
    numbers: { ...panel.numbers, [agent]: number },
  });
}
/** Shows the agent's last session; an agent without one starts its first. */
export function showAgent(id: string, agent: AgentName) {
  const panel = panels.get(id);
  if (!panel) return;
  // While the old sessions are looked for, the agent shown then starts one if it has none.
  if (panel.restoring || sessionsOf(panel, agent).length) change(id, { agent });
  else addAgentSession(id, agent);
}
/**
 * The panel was opened on an agent: first come the sessions the project was left with, all
 * agents', then the agent shows its last one, or starts one when it has none or with `another`.
 */
export async function openAgentSessions(
  id: string,
  agent: AgentName,
  another = false,
) {
  const panel = panels.get(id);
  if (!panel) return;
  const show = another ? addAgentSession : showAgent;
  if (panel.restoring || !hasSaved(panel.project, panel.directory))
    return show(id, agent);
  change(id, { agent, restoring: true });
  const saved = await takeSaved(panel.project, panel.directory);
  const now = panels.get(id);
  // The IDE closed meanwhile.
  if (!now) return releaseSaved(saved);
  const numbers = { ...now.numbers };
  const selected = { ...now.selected };
  const used = new Set(now.sessions.map((s) => `${s.agent} ${s.number}`));
  const returned = saved.map((s): AgentSession => {
    const number = used.has(`${s.agent} ${s.number}`)
      ? (numbers[s.agent] ?? 0) + 1
      : s.number;
    used.add(`${s.agent} ${number}`);
    numbers[s.agent] = Math.max(numbers[s.agent] ?? 0, number);
    const session = createSession(now.directory, null, null, null, s.agent, {
      entry: s.id,
      id: s.conversation,
      resume: true,
    });
    if (s.selected || !selected[s.agent]) selected[s.agent] = session;
    return {
      id: session,
      entry: s.id,
      conversation: s.conversation,
      agent: s.agent,
      number,
      name: s.name,
    };
  });
  change(id, {
    restoring: false,
    sessions: [...now.sessions, ...returned],
    selected,
    numbers,
  });
  // The one pressed last, while they were looked for.
  show(id, now.agent);
  const shown = shownSession(panels.get(id)!)?.id ?? null;
  void startInTurn(
    returned.map((s) => s.id).filter((s) => s !== shown),
    shown,
  );
}
/** Between two agents starting without a view, so many do not load at once. */
const TURN = 1000;
async function startInTurn(sessions: string[], shown: string | null) {
  if (!sessions.length) return;
  const { startHidden } = await import("../../terminal-core/runtime");
  for (const session of sessions) {
    await new Promise((done) => setTimeout(done, TURN));
    await startHidden(session, shown);
  }
}
export function selectAgentSession(id: string, session: string) {
  const panel = panels.get(id);
  const agent = panel?.sessions.find((s) => s.id === session)?.agent;
  if (panel && agent)
    change(id, { agent, selected: { ...panel.selected, [agent]: session } });
}
export function renameAgentSession(id: string, session: string, name: string) {
  const panel = panels.get(id);
  if (!panel) return;
  change(id, {
    sessions: panel.sessions.map((s) =>
      s.id === session ? { ...s, name: name.trim() || null } : s,
    ),
  });
}
/**
 * Ends one session; its tab's neighbor shows, or the other agent when it was this agent's last.
 * Returns how many sessions the panel has left.
 */
export function closeAgentSession(id: string, session: string) {
  const panel = panels.get(id);
  const closed = panel?.sessions.find((s) => s.id === session);
  if (!panel || !closed) return panel?.sessions.length ?? 0;
  const sessions = panel.sessions.filter((s) => s.id !== session);
  const own = sessionsOf(panel, closed.agent);
  const place = own.findIndex((s) => s.id === session);
  const next = own[place + 1] ?? own[place - 1];
  const selected = { ...panel.selected };
  if (selected[closed.agent] === session) {
    if (next) selected[closed.agent] = next.id;
    else delete selected[closed.agent];
  }
  // Another agent with sessions is shown, otherwise the first other one.
  const others = AGENTS.filter((a) => a.id !== closed.agent);
  const other = (
    others.find((a) => sessions.some((s) => s.agent === a.id)) ?? others[0]
  ).id;
  change(id, {
    sessions,
    selected,
    agent: !next && panel.agent === closed.agent ? other : panel.agent,
  });
  dropSessions(panel.directory, [closed.entry]);
  disposeSession(session);
  return sessions.length;
}
/** Ends the session and starts the agent again in the same tab. */
export function restartAgentSession(id: string, session: string) {
  const panel = panels.get(id);
  const known = panel?.sessions.find((s) => s.id === session);
  if (!panel || !known) return;
  // A new conversation, so a new place on the list.
  const conversation = fresh(known.agent);
  const started = createSession(
    panel.directory,
    null,
    null,
    null,
    known.agent,
    conversation,
  );
  change(id, {
    sessions: panel.sessions.map((s) =>
      s.id === session
        ? {
            ...s,
            id: started,
            entry: conversation?.entry ?? started,
            conversation: conversation?.id ?? null,
          }
        : s,
    ),
    selected: { ...panel.selected, [known.agent]: started },
  });
  dropSessions(panel.directory, [known.entry]);
  disposeSession(session);
}
export function rememberCodeShare(id: string, codeShare: number) {
  change(id, { codeShare });
}
export function disposeAgentPanel(id: string) {
  const panel = panels.get(id);
  if (!panel) return;
  panels.delete(id);
  kept.delete(id);
  releaseSaved(panel.sessions.map((s) => ({ id: s.entry })));
  panel.sessions.forEach((s) => disposeSession(s.id));
  emit();
}
/** The project's IDE closed: its minimized panel is not in the layout to be closed with it. */
export function disposeAgentsOf(project: string) {
  const panel = agentPanelOf(project);
  if (panel) disposeAgentPanel(panel.id);
  forgetSaved(project);
}
const hasEnded = (session: string | null) =>
  !!session &&
  hasSession(session) &&
  ["exited", "failed"].includes(getSession(session).status);
export function useAgentPanel(id: string) {
  useSyncExternalStore(subscribe, () => version);
  const panel = panels.get(id) ?? null;
  const shown = panel && shownSession(panel);
  const ended = useSyncExternalStore(subscribe, () =>
    hasEnded(shown?.id ?? null),
  );
  return { panel, shown, ended };
}
