import {
  agentSessionsBackend as backend,
  type SavedSession,
} from "../../services/agentSessions";
import type { AgentName } from "../../terminal-core/sessions";
import { report } from "../contract/workspace";

/**
 * The agent sessions a project was left with (`docs/decisions/057-agent-sessions-return.md`),
 * read after the project opened and opened with the agents' panel. Nothing here may hold or fail
 * the IDE: every failure leaves it without the old sessions, and new ones start as always.
 */
interface Saved {
  root: string;
  sessions: SavedSession[];
  loading: Promise<void> | null;
}
/** Rust gives the agents' files two seconds; this is for an answer that never comes. */
const PATIENCE = 5000;
const projects = new Map<string, Saved>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
export function subscribeSaved(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// In order, so a list is never read before what was written last.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const done = queue.then(work);
  queue = done.catch(() => {});
  return done;
}
function within<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("no answer in time")),
      PATIENCE,
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Reads the project's sessions; a later folder of the same IDE takes the place of this one. */
export function loadSaved(project: string, root: string) {
  const saved: Saved = { root, sessions: [], loading: null };
  projects.set(project, saved);
  saved.loading = inOrder(() => backend.list(root))
    .then(({ sessions, damaged }) => {
      saved.sessions = sessions;
      if (damaged)
        report(
          "The list of this project's agent sessions was damaged. It was set aside and a new one started.",
        );
    })
    // Without the list the icons show no sessions.
    .catch(() => {})
    .finally(() => {
      saved.loading = null;
      emit();
    });
}
export function forgetSaved(project: string) {
  projects.delete(project);
}
/** How many of the agent's sessions wait to be opened in this folder. */
export function waitingSessions(
  project: string,
  root: string | null,
  agent: AgentName,
) {
  const saved = projects.get(project);
  if (!saved || (root !== null && saved.root !== root)) return 0;
  return saved.sessions.filter((s) => s.agent === agent && s.started).length;
}
/** Whether opening the panel has anything to ask for. */
export function hasSaved(project: string, root: string) {
  const saved = projects.get(project);
  return (
    !!saved &&
    saved.root === root &&
    (!!saved.loading || saved.sessions.length > 0)
  );
}

const names: Record<SavedSession["agent"], string> = {
  claude: "Claude Code",
  codex: "Codex",
};
const named = (sessions: SavedSession[]) =>
  sessions.map((s) => s.name ?? `${names[s.agent]} ${s.number}`).join(", ");
const counted = (sessions: SavedSession[]) =>
  sessions.length === 1
    ? "1 agent session"
    : `${sessions.length} agent sessions`;
/** One notice for all of them; null when every session opened. */
export function notice(lost: SavedSession[], unknown: SavedSession[]) {
  const parts = [];
  if (lost.length)
    parts.push(
      `${counted(lost)} could not be found and left the list: ${named(lost)}.`,
    );
  if (unknown.length)
    parts.push(
      `${counted(unknown)} cannot be opened now and stay${unknown.length === 1 ? "s" : ""} on the list: ${named(unknown)}.`,
    );
  return parts.join(" ") || null;
}

/** The project's sessions that can open, now this window's. Says which cannot; never fails. */
export async function takeSaved(
  project: string,
  root: string,
): Promise<SavedSession[]> {
  const saved = projects.get(project);
  if (!saved || saved.root !== root) return [];
  try {
    if (saved.loading) await within(saved.loading);
    const asked = saved.sessions;
    if (!asked.length) return [];
    const answer = inOrder(() =>
      backend.take(
        root,
        asked.map((s) => s.id),
      ),
    );
    let late = false;
    void answer.then(
      (found) => {
        // Nobody waits for them any more: they go back on the list.
        if (late)
          releaseSaved(
            found.filter(([, f]) => f === "open").map(([session]) => session),
          );
      },
      () => {},
    );
    const found = await within(answer).catch((error: unknown) => {
      late = true;
      throw error;
    });
    const of = (state: string) =>
      found.filter(([, f]) => f === state).map(([session]) => session);
    saved.sessions = of("unknown");
    const text = notice(
      of("lost"),
      of("unknown").filter((s) => s.started),
    );
    if (text) report(text);
    return of("open");
  } catch {
    const text = notice(
      [],
      saved.sessions.filter((s) => s.started),
    );
    if (text) report(text);
    return [];
  } finally {
    emit();
  }
}

// A list that cannot be written costs only the return of these sessions, not the sessions.
export function keepSessions(
  root: string,
  sessions: Omit<SavedSession, "started">[],
) {
  void inOrder(() => backend.put(root, sessions)).catch(() => {});
}
export function dropSessions(root: string, ids: string[]) {
  if (ids.length) void inOrder(() => backend.remove(root, ids)).catch(() => {});
}
/** They end in this window but stay on the list. */
export function releaseSaved(sessions: { id: string }[]) {
  if (sessions.length)
    void inOrder(() => backend.release(sessions.map((s) => s.id))).catch(
      () => {},
    );
}
