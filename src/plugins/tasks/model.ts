import {
  statuses,
  type SavedPrompt,
  type Selection,
  type Status,
  type Task,
  type TasksDocument,
} from "../../services/tasks";

/** Folded sections by status. A status not set is open, except Done. */
export type Collapsed = Record<string, boolean>;
/** Every newly opened panel starts with Done collapsed. */
export const defaultCollapsed = (): Collapsed => ({
  todo: false,
  in_progress: false,
  in_review: false,
  done: true,
});
export const isCollapsed = (
  collapsed: Collapsed,
  key: string,
  status: Status,
) => collapsed[key] ?? status === "done";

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
 * The JIRA projects' colors, given in name order so the first six never share one (a name's
 * hash could). A project keeps its color while the board's projects stay the same.
 */
export function projectColors(document: TasksDocument) {
  const keys = [
    ...new Set(
      document.tasks.flatMap((t) => (t.jira ? [projectKey(t.jira.key)] : [])),
    ),
  ].sort();
  return new Map(
    keys.map((key, index) => [key, LABEL_COLORS[index % LABEL_COLORS.length]]),
  );
}
/** Every label some task has (a JIRA task's are JIRA's), sorted by name. */
export function allLabels(document: TasksDocument) {
  return [...new Set(document.tasks.flatMap((t) => t.labels))].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}
/** The stored selection, or All when no task has its label any more. */
export function selection(document: TasksDocument): Selection {
  const selected =
    document.preferences.selection ?? ({ kind: "all" } as Selection);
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

/** The prompt made from the task: a local task's title and description; a JIRA task's key,
 * summary and JIRA's description (decision 040). */
export function taskPrompt(task: Task) {
  const heading = task.jira
    ? `Task: ${task.jira.key} ${task.title}`
    : `Task: ${task.title}`;
  const described = (
    task.jira ? task.jira.descriptionMarkdown : task.descriptionMarkdown
  ).trim();
  return described ? `${heading}\n\n${described}` : heading;
}

/** What the user adds to the task for its agent (`agentPrompt`). Earlier versions kept the
 * whole prompt there: the part made from the task is left out. */
export function extraPrompt(task: Task) {
  const stored = task.agentPrompt ?? "";
  const made = taskPrompt(task);
  return stored.startsWith(made)
    ? stored.slice(made.length).replace(/^\s+/, "")
    : stored;
}

/** What the task's agent is given after the task itself: the saved prompts picked for it, as
 * they read now, then the user's text. */
export function addedPrompt(
  task: Task,
  saved: SavedPrompt[] = [],
  own = extraPrompt(task),
) {
  const picked = saved.filter((p) => task.agentPrompts?.includes(p.name));
  return [...picked.map((p) => p.text), own.trim()]
    .filter(Boolean)
    .join("\n\n");
}

/** What Start work gives the agent: the prompt made from the task, then what is added. */
export function agentPrompt(task: Task, extra = extraPrompt(task)) {
  const made = taskPrompt(task);
  return extra.trim() ? `${made}\n\n${extra.trim()}` : made;
}

/** ASCII text for a Git branch. Turkish's dotless i does not decompose with NFD, so map the
 * Turkish alphabet first and then strip the accents from the remaining Latin letters. */
export const branchText = (value: string) =>
  value
    .toLocaleLowerCase("tr")
    .replace(
      /[çğıöşü]/g,
      (letter) => ({ ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" })[letter]!,
    )
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The task's part of a branch name. A JIRA branch starts with its issue key so JIRA and Git
 * link it from the first push; the title remains readable after transliteration. */
export const branchSlug = (task: Task) => {
  const title = branchText(task.title);
  const prefix = task.jira ? `${task.jira.key}-` : "";
  return (
    `${prefix}${title}`.slice(0, 64).replace(/-$/, "") || task.id.slice(0, 8)
  );
};

/** The Start work settings a label kept for the task: those of its first label that has some. */
export function labelAgentDefaults(document: TasksDocument, task: Task) {
  const kept = document.preferences.agentDefaults ?? {};
  const label = task.labels.find((name) =>
    Object.prototype.hasOwnProperty.call(kept, name),
  );
  return label === undefined ? null : { label, defaults: kept[label] };
}

/**
 * A branch kept for the next tasks of a label: an existing branch as it is; a new one with
 * `{task}` for this task's part (the folder before it when the name has no such part), so the
 * next task gets its own branch.
 */
export function branchTemplate(
  branch: string,
  slug: string,
  existing: boolean,
) {
  if (existing) return branch;
  const at = branch.lastIndexOf(slug);
  if (at >= 0)
    return `${branch.slice(0, at)}{task}${branch.slice(at + slug.length)}`;
  return `${branch.slice(0, branch.lastIndexOf("/") + 1)}{task}`;
}
export const fillBranch = (template: string, slug: string) =>
  template.split("{task}").join(slug);
