import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { native } from "../services/native";
import { isRemote } from "../lib/paths";

export type TerminalStatus = "starting" | "running" | "exited" | "failed";
/** A coding agent Rust knows by name; its shell runs it first (see `terminal.rs`). */
export type AgentName = "claude" | "codex" | "opencode";
/** The agent's conversation in it, which the IDE keeps (`agentSaved.ts`). */
export interface Conversation {
  /** The kept session's ID. */
  entry: string;
  /** The agent's own ID of the conversation, when it is known. */
  id: string | null;
  resume: boolean;
}
export interface TerminalSession {
  id: string;
  status: TerminalStatus;
  shell: string;
  /** The name the user gave its tab, shown instead of the folder's. */
  name: string | null;
  /** The folder the shell is in, as it reports with each prompt; it names the tab. */
  folder: string | null;
  error: string | null;
  exitCode: number | null;
  /** Working directory to start in; null is the home directory. */
  directory: string | null;
  /** A CMake target to run instead of a shell (Rust finds its program). */
  run: { root: string; target: string } | null;
  /** A detected shell to start instead of the default one. */
  request: string | null;
  /** The coding agent the shell starts with. */
  agent: AgentName | null;
  conversation?: Conversation | null;
  /**
   * No process: the owner writes text into it (a debugged program's output). It takes no
   * input.
   */
  output: boolean;
  /** Runs in Rust already, for the application: this window only shows it. */
  adopted?: boolean;
}
// What an output session received before its emulator existed, bounded.
const OUTPUT_BUFFER = 1024 * 1024;
interface Store {
  sessions: Map<string, TerminalSession>;
  listeners: Set<() => void>;
  // Emulator resources owned by the lazily loaded view runtime.
  disposers: Map<string, () => void>;
  outputs: Map<
    string,
    { text: string; write: ((text: string) => void) | null }
  >;
  version: number;
}
// Sessions outlive views: a tab move or hidden tab must not restart the shell.
const store: Store = import.meta.hot?.data.terminalStore ?? {
  sessions: new Map(),
  listeners: new Set(),
  disposers: new Map(),
  outputs: new Map(),
  version: 0,
};
store.outputs ??= new Map();
if (import.meta.hot) import.meta.hot.data.terminalStore = store;
const { sessions, listeners } = store;
function emit() {
  store.version++;
  listeners.forEach((fn) => fn());
}
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const hasSession = (id: string) => sessions.has(id);
export function getSession(id: string) {
  const session = sessions.get(id);
  if (!session) throw new Error("Terminal was closed");
  return session;
}
export function createSession(
  directory: string | null = null,
  run: TerminalSession["run"] = null,
  request: string | null = null,
  output: string | null = null,
  agent: AgentName | null = null,
  conversation: Conversation | null = null,
) {
  const id = crypto.randomUUID();
  sessions.set(id, {
    id,
    status: output === null ? "starting" : "running",
    shell: output ?? "Terminal",
    name: null,
    folder: null,
    error: null,
    exitCode: null,
    directory,
    run,
    request,
    agent,
    conversation,
    output: output !== null,
  });
  emit();
  return id;
}
/** Shows a terminal that runs in Rust already (a task agent's); closing it here only stops
 * showing it. */
export function adoptSession(id: string, shell: string) {
  if (sessions.has(id)) return;
  sessions.set(id, {
    id,
    status: "starting",
    shell,
    name: null,
    folder: null,
    error: null,
    exitCode: null,
    directory: null,
    run: null,
    request: null,
    agent: null,
    output: false,
    adopted: true,
  });
  emit();
}
/** Writes into an output session (see `output`); kept until its view shows it. */
export function writeOutput(id: string, text: string) {
  if (!sessions.get(id)?.output) return;
  const output = store.outputs.get(id) ?? { text: "", write: null };
  if (output.write) output.write(text);
  else output.text = (output.text + text).slice(-OUTPUT_BUFFER);
  store.outputs.set(id, output);
}
/** The emulator of an output session takes what was written so far and what follows. */
export function takeOutput(id: string, write: (text: string) => void) {
  const output = store.outputs.get(id) ?? { text: "", write: null };
  const pending = output.text;
  store.outputs.set(id, { text: "", write });
  return pending;
}
export function updateSession(id: string, change: Partial<TerminalSession>) {
  const session = sessions.get(id);
  if (!session) return;
  sessions.set(id, { ...session, ...change });
  emit();
}
export function onDispose(id: string, dispose: () => void) {
  store.disposers.set(id, dispose);
}
const folderName = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path;
/** The folder in a shell's OSC 9;9 (a path) or OSC 7 (a file address) report. */
export function reportedFolder(text: string): string | null {
  let path = text.trim().replace(/^"(.*)"$/, "$1");
  if (/^file:/i.test(path)) {
    try {
      path = decodeURIComponent(path.replace(/^file:(\/\/[^/]*)?/i, ""));
    } catch {
      return null;
    }
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
  }
  // Anything a terminal prints can look like a report: only a plain path names the tab.
  return /^([\\/]|[A-Za-z]:)/.test(path) &&
    path.length <= 4096 &&
    !/\p{Cc}/u.test(path)
    ? path
    : null;
}
export function setSessionFolder(id: string, text: string) {
  const folder = reportedFolder(text);
  if (folder && sessions.get(id) && getSession(id).folder !== folder)
    updateSession(id, { folder });
}
export function sessionTitle(id: string) {
  const session = getSession(id);
  // A coding agent, a program and an output are named by what runs, not by where.
  const shell =
    !session.agent && !session.run && !session.output && !session.adopted;
  const name =
    session.name ??
    (shell && session.folder ? folderName(session.folder) : session.shell);
  return session.status === "exited"
    ? `${name} (exited)`
    : session.status === "failed"
      ? `${name} (failed)`
      : name;
}
/** Names a terminal's tab; an empty name gives back the folder's. */
export function renameSession(id: string, name: string) {
  updateSession(id, { name: name.trim() || null });
}
// Closing a tab ends its shell; the native close is idempotent.
export function disposeSession(id: string) {
  if (!sessions.has(id)) return;
  const { output, adopted } = sessions.get(id)!;
  if (isTauri() && !output && !adopted) {
    const { directory, run } = sessions.get(id)!;
    const remote = isRemote(directory) || isRemote(run?.root);
    void native(remote ? "remote_close_terminal" : "close_terminal", {
      id,
    }).catch(() => {});
  }
  store.disposers.get(id)?.();
  store.outputs.delete(id);
  store.disposers.delete(id);
  sessions.delete(id);
  emit();
}
export function useTerminalSession(id: string) {
  useSyncExternalStore(subscribe, () => store.version);
  return sessions.get(id);
}
