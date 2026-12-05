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

const labels: Record<AgentState, string> = {
  idle: "Idle",
  starting: "Starting",
  running: "Running",
  needs_input: "Needs Input",
  needs_approval: "Needs Approval",
  review: "Review",
  publish_failed: "Publish Failed",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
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
  void refreshAgentSessions();
  void listen<AgentSession>("task-agent-changed", ({ payload }) => {
    sessions.set(payload.taskId, payload);
    emit();
    if (
      (payload.state === "needs_input" || payload.state === "needs_approval") &&
      !document.hasFocus()
    )
      notify(payload.state);
  });
  // A deleted task's session is gone in every window.
  void listen<string>("task-agent-removed", ({ payload }) => {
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
export const agentStateLabel = (state: AgentState) => labels[state];
