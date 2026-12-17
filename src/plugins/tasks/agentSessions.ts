import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  taskAgentsBackend,
  taskSchedulesBackend,
  type AgentSchedule,
  type AgentSession,
  type AgentState,
} from "../../services/taskAgents";
import type { Status } from "../../services/tasks";
import { forgetTerminal } from "./agentTerminals";

const labels: Record<AgentState, string> = {
  idle: "Idle",
  starting: "Starting",
  running: "Working",
  needs_input: "Needs Input",
  needs_approval: "Needs Approval",
  review: "Ready for Review",
  publish_failed: "Publish Failed",
  failed: "Failed",
  cancelled: "Stopped",
  interrupted: "Interrupted",
  closed: "Closed",
};

let sessions = new Map<string, AgentSession>();
/** The scheduled starts, one per task, as Rust keeps them. */
let schedules = new Map<string, AgentSchedule>();
let started = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const apply = (items: AgentSession[]) => {
  sessions = new Map(items.map((item) => [item.taskId, item]));
  emit();
};
const applySchedules = (items: AgentSchedule[]) => {
  schedules = new Map(items.map((item) => [item.taskId, item]));
  emit();
};
/** The first read of the sessions, which the board waits for before it reads merge requests. */
let loaded: Promise<void> | null = null;
export async function refreshAgentSessions() {
  if (!isTauri()) return;
  apply(await taskAgentsBackend.sessions());
  // A damaged schedules file stays unchanged in Rust; the sessions still show.
  applySchedules(await taskSchedulesBackend.list().catch(() => []));
}
export function initializeTaskAgentEvents() {
  if (started) return;
  started = true;
  if (!isTauri()) return;
  loaded = refreshAgentSessions().catch(() => {});
  void listen<AgentSession>("task-agent-changed", ({ payload }) => {
    sessions.set(payload.taskId, payload);
    if (payload.state === "closed") forgetTerminal(payload.taskId);
    emit();
    if (
      (payload.state === "needs_input" || payload.state === "needs_approval") &&
      !document.hasFocus()
    )
      notify(payload.state);
  });
  // A deleted task's session is gone in every window.
  void listen<string>("task-agent-removed", ({ payload }) => {
    forgetTerminal(payload);
    if (sessions.delete(payload)) emit();
  });
  // A schedule that started, failed, was set or cancelled in any window.
  void listen<AgentSchedule[]>("task-schedules-changed", ({ payload }) =>
    applySchedules(payload),
  );
  window.addEventListener("focus", () => void refreshAgentSessions());
}
/** An OS notification while the window is not focused; the card badge and the Tasks
 * notification centre show the same request in the window. */
function notify(state: AgentState) {
  if (!("Notification" in window) || Notification.permission === "denied")
    return;
  const show = () =>
    new Notification("Mozaik agent needs you", {
      body:
        state === "needs_approval"
          ? "A task agent is waiting for approval."
          : "A task agent is waiting for input.",
    });
  if (Notification.permission === "granted") show();
  else
    void Notification.requestPermission().then((permission) => {
      if (permission === "granted") show();
    });
}
/** A task's session; the view renders again only when that session changes, not with every
 * step of another task's agent. */
export function useAgentSession(taskId: string) {
  initializeTaskAgentEvents();
  return useSyncExternalStore(subscribe, () => sessions.get(taskId) ?? null);
}
/** A task's scheduled start, while it waits or after it failed. */
export function useAgentSchedule(taskId: string) {
  initializeTaskAgentEvents();
  return useSyncExternalStore(subscribe, () => schedules.get(taskId) ?? null);
}
export interface AgentAttention {
  taskId: string;
  state: AgentState;
}
let attention: { key: string; items: AgentAttention[] } = {
  key: "",
  items: [],
};
/** The same list until a session starts or stops waiting for the user. */
function attentionSnapshot() {
  const items = [...sessions.values()]
    .filter(
      (session) =>
        session.state === "needs_input" || session.state === "needs_approval",
    )
    .map(({ taskId, state }) => ({ taskId, state }));
  const key = items.map((item) => `${item.taskId}:${item.state}`).join();
  if (key !== attention.key) attention = { key, items };
  return attention.items;
}
/** The agents waiting for the user; the board renders again only when that list changes. */
export function useAgentAttention() {
  initializeTaskAgentEvents();
  return useSyncExternalStore(subscribe, attentionSnapshot);
}
export const agentSessionFor = (taskId: string) => sessions.get(taskId) ?? null;
export const agentScheduleFor = (taskId: string) =>
  schedules.get(taskId) ?? null;
/** The task's merge request, when its work is remote and GitLab opened one. */
export function mergeRequestOf(session: AgentSession | null) {
  if (session?.workspace.mode !== "remote") return null;
  const { mergeRequestIid, mergeRequestUrl, mergeRequestState } =
    session.workspace.workspace;
  return mergeRequestIid
    ? { iid: mergeRequestIid, url: mergeRequestUrl, state: mergeRequestState }
    : null;
}
/** GitLab merged the task's merge request: only Finish is left. */
export const mergedRequest = (session: AgentSession | null) =>
  mergeRequestOf(session)?.state === "merged";
/** Reads the merge requests of these tasks' sessions from GitLab again, once each, after the
 * sessions were read (the board does it for its In Review tasks as it opens; nothing polls).
 * The changed sessions come back through `task-agent-changed`. */
export async function refreshMergeRequests(taskIds: string[]) {
  initializeTaskAgentEvents();
  await loaded;
  for (const taskId of taskIds) {
    const session = sessions.get(taskId) ?? null;
    if (!mergeRequestOf(session) || session!.state === "closed") continue;
    await taskAgentsBackend.refreshMergeRequest(taskId).catch(() => {});
  }
}
export const agentStateLabel = (state: AgentState) => labels[state];

/** The agent works or waits in the middle of its turn. */
export const isActive = (session: AgentSession) =>
  !!session.closing ||
  ["starting", "running", "needs_input", "needs_approval"].includes(
    session.state,
  );

/** What the session's dot shows, on the card and in the details. */
export type Presence =
  /** A turn runs (or the JIRA report). */
  | "working"
  /** The agent needs the user now. */
  | "waiting"
  /** The turn ended and the agent's terminal is open. */
  | "open"
  /** The turn ended or was stopped, and no terminal is open. */
  | "idle"
  | "failed";
export function presenceOf(session: AgentSession | null): Presence | null {
  if (!session) return null;
  if (session.closing) return "working";
  switch (session.state) {
    case "closed":
      return null;
    case "starting":
    case "running":
      return "working";
    case "needs_input":
    case "needs_approval":
      return "waiting";
    case "failed":
    case "publish_failed":
      return "failed";
    default:
      return session.terminal ? "open" : "idle";
  }
}

/** What moving a task with agent work by hand does (decision 049). */
export type AgentMove =
  /** Only the card moves. */
  | { kind: "plain" }
  /** The turn is ended: its changes are committed and published. */
  | { kind: "review" }
  | { kind: "publish" }
  | { kind: "finish" }
  /** The session goes, and the work can start again. */
  | { kind: "discard" }
  | { kind: "refused"; why: string };
export function agentMove(
  session: AgentSession,
  from: Status,
  to: Status,
): AgentMove {
  if (from === to) return { kind: "plain" };
  if (session.closing)
    return {
      kind: "refused",
      why: "The agent is writing the JIRA comment; the task can move after it.",
    };
  if (session.state === "closed")
    return to === "todo"
      ? { kind: "discard" }
      : {
          kind: "refused",
          why: "A finished task goes back to To Do only; its work starts again there.",
        };
  if (isActive(session))
    return {
      kind: "refused",
      why: "The agent is working and moves the card itself. Stop it first.",
    };
  if (to === "done") return { kind: "finish" };
  if (to === "todo") return { kind: "discard" };
  if (to === "in_progress" || session.state === "review")
    return { kind: "plain" };
  return { kind: session.state === "publish_failed" ? "publish" : "review" };
}
