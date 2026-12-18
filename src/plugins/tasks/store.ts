import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  tasksBackend,
  type AgentDefaults,
  type Selection,
  type Status,
  type TaskPatch,
  type TasksDocument,
} from "../../services/tasks";
import { defaultCollapsed, isCollapsed, type Collapsed } from "./model";
import { agentSessionFor } from "./agentSessions";
import { taskAgentsBackend } from "../../services/taskAgents";
import { taskJiraBackend } from "../../services/taskJira";
import { report } from "../contract/workspace";

export type Screen = { kind: "list" } | { kind: "task"; id: string };
export interface TasksView {
  screen: Screen;
  collapsed: Collapsed;
}
export type DraftField = "title" | "descriptionMarkdown" | "agentPrompt";
/** Text typed in the details that is not yet saved. It is shown instead of the saved
 * value until a save of exactly this text succeeds. */
export interface Draft {
  value: string;
  saving: Promise<boolean> | null;
  error: string | null;
  timer: number | undefined;
}
interface Store {
  document: TasksDocument | null;
  loading: boolean;
  /** The file could not be read; nothing can be changed until it is fixed. */
  loadError: string | null;
  views: Map<string, TasksView>;
  /** A JIRA refresh is running, and when the last one succeeded (this session). */
  jiraRefreshing: boolean;
  jiraRefreshedAt: Date | null;
  drafts: Map<string, Draft>;
  listeners: Set<() => void>;
  version: number;
  started: boolean;
}
// The document is shared by the whole window; views only hold navigation and collapse state.
const store: Store = import.meta.hot?.data.tasksStore ?? {
  document: null,
  loading: false,
  loadError: null,
  views: new Map(),
  jiraRefreshing: false,
  jiraRefreshedAt: null,
  drafts: new Map(),
  listeners: new Set(),
  version: 0,
  started: false,
};
if (import.meta.hot) import.meta.hot.data.tasksStore = store;
const { views, drafts, listeners } = store;
export const TASKS_ID = "tasks";
const DESCRIPTION_DELAY = 600;
/** One turn of the refresh icon (`.tasks-refresh-button.refreshing` in tasks.css). */
const REFRESH_TURN = 800;
const message = (error: unknown) =>
  String(error)
    .replace(/^Error: /, "")
    .replace(/\btauri\b/gi, "Mozaik");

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
/** Applies a saved document unless a newer one is already shown. */
function apply(document: TasksDocument) {
  if (store.document && document.revision < store.document.revision) return;
  store.document = document;
  store.loadError = null;
  const live = new Set(document.tasks.map((t) => t.id));
  for (const [key, draft] of drafts)
    if (!live.has(key.split(":")[0])) {
      clearTimeout(draft.timer);
      drafts.delete(key);
    }
  for (const view of views.values())
    if (view.screen.kind === "task" && !live.has(view.screen.id))
      view.screen = { kind: "list" };
  emit();
}
export async function refresh() {
  store.loading = true;
  emit();
  try {
    apply(await tasksBackend.snapshot());
  } catch (error) {
    const reason = message(error);
    // With tasks shown the reason is a notice, once; without them the panel says it.
    if (store.document && reason !== store.loadError) report(reason);
    store.loadError = reason;
  } finally {
    store.loading = false;
    emit();
  }
}
function start() {
  if (store.started) return;
  store.started = true;
  if (!isTauri()) return;
  // Other windows announce saved changes; another process is picked up on focus.
  void listen<TasksDocument>("tasks-changed", (event) => apply(event.payload));
  window.addEventListener("focus", () => void refresh());
}
/** Runs a mutation; resolves with the error message, or null once it was saved. */
export async function attempt(request: () => Promise<TasksDocument>) {
  try {
    apply(await request());
    return null;
  } catch (error) {
    return message(error);
  }
}
/** Like `attempt`, but reports a failure as the workspace's notice (bottom right). */
async function run(request: () => Promise<TasksDocument>) {
  const error = await attempt(request);
  if (error !== null) report(error);
  return error === null;
}
/** Ends the agent work of Done tasks; what stayed (or went wrong) holds nothing back. */
async function dropWork(ids: string[]) {
  const notes: string[] = [];
  for (const id of ids) {
    if (!agentSessionFor(id)) continue;
    try {
      const kept = await taskAgentsBackend.discard(id, true);
      if (kept) notes.push(kept);
    } catch (failure) {
      notes.push(message(failure));
    }
  }
  return notes;
}
export const tasks = {
  select: (selection: Selection) => run(() => tasksBackend.select(selection)),
  /** Reads the JIRA issues on the board again: on Refresh and when the panel opens. */
  async jiraRefresh() {
    if (store.jiraRefreshing) return false;
    store.jiraRefreshing = true;
    emit();
    // The icon turns at least once, so a quick answer does not flicker; presses meanwhile do
    // nothing.
    const [done] = await Promise.all([
      run(() => taskJiraBackend.refresh()),
      new Promise((resolve) => setTimeout(resolve, REFRESH_TURN)),
    ]);
    store.jiraRefreshing = false;
    if (done) store.jiraRefreshedAt = new Date();
    emit();
    return done;
  },
  /** Resolves with the reason, or null once added; the add form shows the reason. */
  jiraAdd: (key: string, status: Status) =>
    attempt(() => taskJiraBackend.add(key, status)),
  /** Keeps Start work's settings for the task's labels; a failure only loses the defaults. */
  rememberAgent: (labels: string[], defaults: AgentDefaults) =>
    attempt(() => tasksBackend.rememberAgent(labels, defaults)),
  savePrompt: (name: string, text: string, replace: boolean) =>
    attempt(() => tasksBackend.savePrompt(name, text, replace)),
  deletePrompt: (name: string) =>
    attempt(() => tasksBackend.deletePrompt(name)),
  createTask: (labels: string[], status: Status, title: string) =>
    attempt(() => tasksBackend.createTask(labels, status, title)),
  update: (id: string, patch: TaskPatch) =>
    run(() => tasksBackend.updateTask(id, patch)),
  move: (
    id: string,
    status: Status,
    before: string | null,
    after: string | null,
  ) => run(() => tasksBackend.moveTask(id, status, before, after)),
  // A task with agent work loses it first (its clean folder, its session); a folder with
  // changes keeps the task, with the reason as the error. A Done task always goes.
  async remove(id: string) {
    const done =
      store.document?.tasks.find((task) => task.id === id)?.status === "done";
    const notes = done ? await dropWork([id]) : [];
    const removed = await run(async () => {
      if (!done && agentSessionFor(id)) await taskAgentsBackend.discard(id);
      return tasksBackend.deleteTask(id);
    });
    if (removed && notes.length) report(notes.join("\n"));
    return removed;
  },
  /** Clear Done: the tasks go whatever their agent work looks like; a folder that could not
   * be removed safely stays on the disk, and a notice says where. */
  async clearDone(ids: string[]) {
    const notes = await dropWork(ids);
    const cleared = await run(() => tasksBackend.clearDone(ids));
    if (cleared && notes.length) report(notes.join("\n"));
    return cleared;
  },
  /** Cancel: the agent stops, its session goes and the task is in To Do again (`move` puts
   * it there). A notice says what was kept, and where. Throws why it could not. */
  async cancelWork(
    id: string,
    move: () => Promise<unknown> = () => tasks.update(id, { status: "todo" }),
  ) {
    const kept = await taskAgentsBackend.cancel(id);
    await move();
    if (kept) report(kept);
  },
};

const key = (task: string, field: DraftField) => `${task}:${field}`;
export const draftOf = (task: string, field: DraftField) =>
  drafts.get(key(task, field));
export function setDraft(task: string, field: DraftField, value: string) {
  const id = key(task, field);
  const draft = drafts.get(id) ?? {
    value,
    saving: null,
    error: null,
    timer: undefined,
  };
  draft.value = value;
  clearTimeout(draft.timer);
  // Descriptions and agent prompts save shortly after typing pauses; titles save on Enter
  // or blur.
  if (field !== "title")
    draft.timer = window.setTimeout(
      () => void commit(task, field),
      DESCRIPTION_DELAY,
    );
  drafts.set(id, draft);
  emit();
}
export function discardDraft(task: string, field: DraftField) {
  const draft = drafts.get(key(task, field));
  if (!draft) return;
  clearTimeout(draft.timer);
  drafts.delete(key(task, field));
  emit();
}
/** Saves a draft. Saves of one field run in order; typing during a save stays a draft. */
export function commit(task: string, field: DraftField): Promise<boolean> {
  const id = key(task, field),
    draft = drafts.get(id);
  if (!draft) return Promise.resolve(true);
  clearTimeout(draft.timer);
  if (draft.saving) return draft.saving.then(() => commit(task, field));
  const value = draft.value;
  if (field === "title" && !value.trim()) {
    draft.error = "A task needs a title";
    emit();
    return Promise.resolve(false);
  }
  draft.error = null;
  draft.saving = (async () => {
    const error = await attempt(() =>
      tasksBackend.updateTask(task, { [field]: value }),
    );
    draft.saving = null;
    if (drafts.get(id) === draft) {
      if (error) {
        draft.error = error;
        report(error);
      } else if (draft.value === value) drafts.delete(id);
    }
    emit();
    return error === null;
  })();
  emit();
  return draft.saving;
}
export async function saveAll() {
  const results = await Promise.all(
    [...drafts.keys()].map((id) => {
      const [task, field] = id.split(":") as [string, DraftField];
      return commit(task, field);
    }),
  );
  return results.every(Boolean) && drafts.size === 0;
}
export const hasDrafts = () => drafts.size > 0;
export const current = () => store.document;

export function createInstance() {
  start();
  // A reopened panel starts in list view with the default sections.
  if (!views.has(TASKS_ID))
    views.set(TASKS_ID, {
      screen: { kind: "list" },
      collapsed: defaultCollapsed(),
    });
  void refresh();
  emit();
  return TASKS_ID;
}
export function disposeInstance(id: string) {
  views.delete(id);
  // Closing was confirmed: remaining drafts were explicitly discarded.
  for (const draft of drafts.values()) clearTimeout(draft.timer);
  drafts.clear();
  if (isTauri()) void tasksBackend.releasePanel().catch(() => {});
  emit();
}
export function claimPanel() {
  return isTauri() ? tasksBackend.claimPanel() : Promise.resolve(true);
}
function view(id: string) {
  return views.get(id);
}
export function navigate(id: string, screen: Screen) {
  const current = view(id);
  if (!current) return;
  current.screen = screen;
  emit();
}
/** Folds or opens a section; Done is folded by default. */
export function toggleSection(id: string, section: string, status: Status) {
  const current = view(id);
  if (!current) return;
  current.collapsed = {
    ...current.collapsed,
    [section]: !isCollapsed(current.collapsed, section, status),
  };
  emit();
}
/** Whether a JIRA refresh runs, and when the last one succeeded. */
export function useJiraRefresh() {
  useSyncExternalStore(subscribe, () => store.version);
  return {
    refreshing: store.jiraRefreshing,
    refreshedAt: store.jiraRefreshedAt,
  };
}
export function useTasks(id: string) {
  useSyncExternalStore(subscribe, () => store.version);
  return {
    document: store.document,
    loading: store.loading,
    loadError: store.loadError,
    view: views.get(id) ?? null,
  };
}
