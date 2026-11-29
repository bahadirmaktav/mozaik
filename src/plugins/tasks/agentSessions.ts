import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  taskAgentsBackend,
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
let version = 0;
let started = false;
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  listeners.forEach((listener) => listener());
};
const apply = (items: AgentSession[]) => {
  sessions = new Map(items.map((item) => [item.taskId, item]));
  emit();
};
export async function refreshAgentSessions() {
  if (!isTauri()) return;
  apply(await taskAgentsBackend.sessions());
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
export function useAgentSession(taskId: string) {
  initializeTaskAgentEvents();
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return sessions.get(taskId) ?? null;
}
export function useAgentSessions() {
  initializeTaskAgentEvents();
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return [...sessions.values()];
}
export const agentSessionFor = (taskId: string) => sessions.get(taskId) ?? null;
export const agentStateLabel = (state: AgentState) => labels[state];
