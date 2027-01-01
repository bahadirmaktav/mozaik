import type { Kind } from "../../services/agent";
import type { Session } from "./store";

/** A line that shows the agent has kept the conversation, so a new start continues it (not
 * one of its start: hooks, the commands' answer). */
export function kept(kind: Kind, value: Record<string, unknown>) {
  if (kind === "codex")
    return (
      typeof value.method === "string" && /^(turn|item)\//.test(value.method)
    );
  if (kind === "opencode") return value.type === "message.updated";
  return value.type === "assistant" || value.type === "result";
}

/** What makes a running process unfit for the next message: its start's choices. */
export const startKey = (s: Session) =>
  JSON.stringify(
    s.kind !== "claude"
      ? [s.kind, s.folder, s.choices.mode]
      : [
          s.kind,
          s.folder,
          s.choices.model,
          s.choices.effort,
          s.choices.profile,
        ],
  );
