import {
  statuses,
  type Mode,
  type Selection,
  type Status,
  type Task,
  type TasksDocument,
} from "../../services/tasks";

/** Folded sections by key: a status, or `jira:<column>`. A key not set is open, except a
 * Done one. */
export type Collapsed = Record<string, boolean>;
/** Every newly opened panel starts with Done collapsed. */
export const defaultCollapsed = (): Collapsed => ({
  todo: false,
  in_progress: false,
  done: true,
});
export const isCollapsed = (
  collapsed: Collapsed,
  key: string,
  status: Status,
) => collapsed[key] ?? status === "done";
/** Local tasks; the JIRA board's issues are the others. */
export const localTasks = (document: TasksDocument) =>
  document.tasks.filter((t) => !t.jira);
/** The tasks of one board: local ones, or the JIRA board's issues. */
export const boardTasks = (document: TasksDocument, board: Mode) =>
  document.tasks.filter((t) => !!t.jira === (board === "jira"));
const shownBoard = (document: TasksDocument): Mode =>
  document.preferences.mode === "jira" ? "jira" : "local";

// Theme colors (`workspace/themes.ts`), so labels read on light and dark themes.
const LABEL_COLORS = [
  "var(--syntax-function)",
  "var(--syntax-type)",
  "var(--syntax-keyword)",
  "var(--syntax-string)",
  "var(--syntax-number)",
  "var(--syntax-meta)",
];
/** A label's color: a stable pick by its name (nothing stored). */
export function labelColor(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return LABEL_COLORS[Math.abs(hash) % LABEL_COLORS.length];
}
/** An issue key's project (`MOZ` of `MOZ-7`). */
export const projectKey = (key: string) => key.slice(0, key.lastIndexOf("-"));
/**
 * The JIRA board's projects' colors, given in name order so the first six never share one
 * (a name's hash could). A project keeps its color while the board's projects stay the same.
 */
export function projectColors(document: TasksDocument) {
  const keys = [
    ...new Set(
      boardTasks(document, "jira").flatMap((t) =>
        t.jira ? [projectKey(t.jira.key)] : [],
      ),
    ),
  ].sort();
  return new Map(
    keys.map((key, index) => [key, LABEL_COLORS[index % LABEL_COLORS.length]]),
  );
}
/** Every label some task of the board (the one shown by default) has, sorted by name. */
export function allLabels(
  document: TasksDocument,
  board: Mode = shownBoard(document),
) {
  return [
    ...new Set(boardTasks(document, board).flatMap((t) => t.labels)),
  ].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
/** The shown board's stored selection (each board keeps its own), or All when no task of
 * that board has its label any more. */
export function selection(document: TasksDocument): Selection {
  const board = shownBoard(document);
  const selected =
    (board === "jira"
      ? document.preferences.jiraSelection
      : document.preferences.selection) ?? ({ kind: "all" } as Selection);
  return selected.kind === "label" &&
    !boardTasks(document, board).some((t) => t.labels.includes(selected.name))
    ? { kind: "all" }
    : selected;
}
export const sameSelection = (a: Selection, b: Selection) =>
  a.kind === b.kind &&
  (a.kind !== "label" || (b.kind === "label" && a.name === b.name));
export const selectionName = (selected: Selection) =>
  selected.kind === "all"
    ? "All Tasks"
    : selected.kind === "unlabeled"
      ? "No Label"
      : selected.name;
const shows = (selected: Selection, task: Task) =>
  selected.kind === "all" ||
  (selected.kind === "unlabeled"
    ? task.labels.length === 0
    : task.labels.includes(selected.name));
const byOrder = (a: Task, b: Task) =>
  a.orderKey - b.orderKey || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** Local tasks of the selection grouped by status, each group in the shared status order. */
export function groups(document: TasksDocument, selected: Selection) {
  const visible = localTasks(document).filter((t) => shows(selected, t));
  return Object.fromEntries(
    statuses.map((s) => [
      s,
      visible.filter((t) => t.status === s).sort(byOrder),
    ]),
  ) as Record<Status, Task[]>;
}
export { anchors, step } from "../shared/order";

/** A JIRA board column with its issues of the selection in JIRA's order. `index` is the board's; the last
 * column, `null`, holds issues whose status no column has (and those off the board). */
export interface BoardColumn {
  index: number | null;
  name: string;
  category: Status;
  tasks: Task[];
}
export function jiraColumns(
  document: TasksDocument,
  selected: Selection = { kind: "all" },
): BoardColumn[] {
  const issues = boardTasks(document, "jira")
    .filter((t) => shows(selected, t))
    .sort(byOrder);
  const columns = document.jiraBoard?.columns ?? [];
  const placed = new Set<string>();
  const board: BoardColumn[] = columns.map((column, index) => {
    const tasks = issues.filter(
      (t) => t.jira!.onBoard && column.statusIds.includes(t.jira!.statusId),
    );
    tasks.forEach((t) => placed.add(t.id));
    return { index, name: column.name, category: column.category, tasks };
  });
  const other = issues.filter((t) => !placed.has(t.id));
  if (other.length > 0)
    board.push({ index: null, name: "Other", category: "todo", tasks: other });
  return board;
}
export type PriorityLevel = "highest" | "high" | "medium" | "low" | "lowest";

/**
 * A JIRA priority's level by its name: JIRA's default scheme (Highest … Lowest) and the older
 * one (Blocker, Critical, Major, Minor, Trivial). Other names are medium; their name stays shown.
 */
export function priorityLevel(name: string): PriorityLevel {
  const key = name.trim().toLowerCase();
  if (["highest", "blocker"].includes(key)) return "highest";
  if (["high", "critical"].includes(key)) return "high";
  if (["low", "minor"].includes(key)) return "low";
  if (["lowest", "trivial"].includes(key)) return "lowest";
  return "medium";
}

const pad = (value: number, length = 2) =>
  String(Math.trunc(Math.abs(value))).padStart(length, "0");

/** A `datetime-local` value (`YYYY-MM-DDTHH:MM`) for a moment, in local time. */
export function localDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * A `datetime-local` value as JIRA's worklog `started` (`YYYY-MM-DDTHH:MM:SS.000±HHMM`) with
 * the local offset of that moment; null when it is not a valid local time.
 */
export function jiraStarted(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const date = new Date(local);
  if (Number.isNaN(date.getTime())) return null;
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  return `${local}:00.000${sign}${pad(offset / 60)}${pad(offset % 60)}`;
}

/** The share of an issue's time already logged, as JIRA's bar shows it: logged against
 * logged plus remaining (or the estimate when nothing remains to compare); 0–1, or null. */
export function loggedShare(tracking: {
  timeSpentSeconds: number | null;
  remainingEstimateSeconds: number | null;
  originalEstimateSeconds: number | null;
}): number | null {
  const spent = tracking.timeSpentSeconds ?? 0;
  const whole =
    tracking.remainingEstimateSeconds !== null
      ? spent + tracking.remainingEstimateSeconds
      : (tracking.originalEstimateSeconds ?? 0);
  if (whole <= 0) return spent > 0 ? 1 : null;
  return Math.min(1, spent / whole);
}
