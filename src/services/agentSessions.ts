import { native } from "./native";

/** A coding agent session a project was left with (`ide/agent_sessions.rs`). */
export interface SavedSession {
  id: string;
  agent: "claude" | "codex";
  /** The agent's own ID of the conversation; none when Codex's could not be told. */
  conversation: string | null;
  name: string | null;
  number: number;
  selected: boolean;
  /** Its conversation was written; only such a session is worth coming back to. */
  started: boolean;
}
/** What became of a session asked for: only an `open` one is this window's now. */
export type Found = "open" | "lost" | "empty" | "unknown" | "elsewhere";

/** Typed adapter for `agent_sessions.rs`; browser tests replace it. */
export const agentSessionsBackend = {
  /** Those no window shows. `damaged`: the list could not be read and was set aside. */
  list: (root: string) =>
    native<{ sessions: SavedSession[]; damaged: boolean }>(
      "agent_sessions_list",
      { root },
    ),
  put: (root: string, sessions: Omit<SavedSession, "started">[]) =>
    native<void>("agent_sessions_put", { root, sessions }),
  remove: (root: string, ids: string[]) =>
    native<void>("agent_sessions_remove", { root, ids }),
  release: (ids: string[]) => native<void>("agent_sessions_release", { ids }),
  take: (root: string, ids: string[]) =>
    native<[SavedSession, Found][]>("agent_sessions_take", { root, ids }),
};
