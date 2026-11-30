import { native } from "./native";

export type Status = "todo" | "in_progress" | "done";
export type Priority = "low" | "medium" | "high";
export const statuses: Status[] = ["todo", "in_progress", "done"];
export const priorities: Priority[] = ["low", "medium", "high"];
export const statusLabel: Record<Status, string> = {
  todo: "Todo",
  in_progress: "In Progress",
  done: "Done",
};
export const priorityLabel: Record<Priority, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};
/** The tasks a panel shows: all, those without a label, or those with one label. */
export type Selection =
  { kind: "all" } | { kind: "unlabeled" } | { kind: "label"; name: string };
/** Local tasks, or the JIRA board's issues: two boards that never mix. */
export type Mode = "local" | "jira";
/** A JIRA issue as Mozaik last read it; JIRA owns all of it. */
export interface JiraIssue {
  origin: string;
  key: string;
  url: string;
  statusId: string;
  statusName: string;
  priorityId: string;
  priorityName: string;
  /** The description as JIRA keeps it; the task's Markdown is its preview. */
  descriptionWiki: string;
  /** JIRA's `updated` when read: an edit is refused when JIRA's changed since. */
  updated: string;
  /** False once a refresh no longer returned it; kept only for its agent work. */
  onBoard: boolean;
  /** JIRA's time tracking, read only; empty strings when JIRA has none. */
  timeTracking?: TimeTracking;
}
/** As JIRA writes the times ("1d 3h") and in seconds. */
export interface TimeTracking {
  originalEstimate: string;
  remainingEstimate: string;
  timeSpent: string;
  originalEstimateSeconds: number | null;
  remainingEstimateSeconds: number | null;
  timeSpentSeconds: number | null;
}
export interface JiraColumn {
  name: string;
  statusIds: string[];
  /** The status category of its first status. */
  category: Status;
}
export interface JiraBoard {
  origin: string;
  boardId: number;
  columns: JiraColumn[];
  priorities: { id: string; name: string }[];
  refreshedAt: string;
}
export interface Task {
  id: string;
  /** Names in the order given, each once; a JIRA issue's are JIRA's. */
  labels: string[];
  title: string;
  descriptionMarkdown: string;
  status: Status;
  priority: Priority;
  orderKey: number;
  createdAt: string;
  updatedAt: string;
  /** Set on the JIRA board's issues; `status` is then the status category. */
  jira?: JiraIssue;
}
export interface TasksDocument {
  schemaVersion: number;
  revision: number;
  tasks: Task[];
  /** `selection` is the local board's, `jiraSelection` the JIRA board's. */
  preferences: { selection: Selection; jiraSelection?: Selection; mode: Mode };
  jiraBoard?: JiraBoard;
}
export type TaskPatch = Partial<
  Pick<Task, "title" | "descriptionMarkdown" | "status" | "priority" | "labels">
>;

/** Rust owns the tasks file; every mutation resolves with the saved document. Mutable so
 * browser tests can substitute it. */
export const tasksBackend = {
  snapshot: () => native<TasksDocument>("tasks_snapshot"),
  createTask: (labels: string[], status: Status, title: string) =>
    native<TasksDocument>("tasks_create_task", { labels, status, title }),
  updateTask: (id: string, patch: TaskPatch) =>
    native<TasksDocument>("tasks_update_task", { id, patch }),
  moveTask: (
    id: string,
    status: Status,
    before: string | null,
    after: string | null,
  ) => native<TasksDocument>("tasks_move_task", { id, status, before, after }),
  deleteTask: (id: string) =>
    native<TasksDocument>("tasks_delete_task", { id }),
  /** Deletes those of `ids` still Done; the rest stay. */
  clearDone: (ids: string[]) =>
    native<TasksDocument>("tasks_clear_done", { ids }),
  /** Selects the labels of the board shown. */
  select: (selection: Selection) =>
    native<TasksDocument>("tasks_select", { selection }),
  setMode: (mode: Mode) => native<TasksDocument>("tasks_set_mode", { mode }),
  /** False when another window already shows the Tasks panel; that window is focused. */
  claimPanel: () => native<boolean>("tasks_claim_panel"),
  releasePanel: () => native<void>("tasks_release_panel"),
};
