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
function start() {
  if (started) return;
  started = true;
  if (!isTauri()) return;
  void refreshAgentSessions();
  void listen<AgentSession>("task-agent-changed", ({ payload }) => {
    sessions.set(payload.taskId, payload);
    emit();
  });
  window.addEventListener("focus", () => void refreshAgentSessions());
}
export function useAgentSession(taskId: string) {
  start();
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return sessions.get(taskId) ?? null;
}
export const agentStateLabel = (state: AgentState) => labels[state];
