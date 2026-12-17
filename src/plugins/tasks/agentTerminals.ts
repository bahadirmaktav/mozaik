import { adoptSession, disposeSession } from "../../terminal-core/sessions";

/** The terminal this window shows for each task. It stays after the agent left it, with what
 * it printed last, until another takes its place. */
const shown = new Map<string, string>();

/** The terminal to show for a task: the agent's open one, else the last one shown here. */
export function showTerminal(taskId: string, open: string | null) {
  const last = shown.get(taskId) ?? null;
  if (!open || open === last) return last;
  if (last) disposeSession(last);
  adoptSession(open, "Agent");
  shown.set(taskId, open);
  return open;
}
/** The task's session is over: so is the view of its terminal. */
export function forgetTerminal(taskId: string) {
  const last = shown.get(taskId);
  if (!last) return;
  shown.delete(taskId);
  disposeSession(last);
}
