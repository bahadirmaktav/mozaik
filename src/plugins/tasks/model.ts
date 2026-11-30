import {
  statuses,
  type Selection,
  type Status,
  type Task,
  type TasksDocument,
} from "../../services/tasks";

export type Collapsed = Record<Status, boolean>;
/** Every newly opened panel starts with Done collapsed. */
export const defaultCollapsed = (): Collapsed => ({
  todo: false,
  in_progress: false,
  done: true,
});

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
/** Every label some task has, sorted by name. */
export function allLabels(document: TasksDocument) {
  return [...new Set(document.tasks.flatMap((t) => t.labels))].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}
/** The stored selection, or All when no task has its label any more. */
export function selection(document: TasksDocument): Selection {
  const selected = document.preferences.selection;
  return selected.kind === "label" &&
    !document.tasks.some((t) => t.labels.includes(selected.name))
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
/** Tasks of the selection grouped by status, each group in the shared status order. */
export function groups(document: TasksDocument, selected: Selection) {
  const visible = document.tasks.filter((t) => shows(selected, t));
  return Object.fromEntries(
    statuses.map((s) => [
      s,
      visible.filter((t) => t.status === s).sort(byOrder),
    ]),
  ) as Record<Status, Task[]>;
}
export { anchors, step } from "../shared/order";
