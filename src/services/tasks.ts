import { native } from "./native";

/** The board's columns, in order (decision 040). */
export type Status = "todo" | "in_progress" | "in_review" | "done";
export type Priority = "low" | "medium" | "high";
export const statuses: Status[] = ["todo", "in_progress", "in_review", "done"];
export const priorities: Priority[] = ["low", "medium", "high"];
export const statusLabel: Record<Status, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  in_review: "In Review",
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
/** A JIRA issue the user added, as Mozaik last read it; JIRA owns all of it and Mozaik only
 * shows it. */
export interface JiraIssue {
  origin: string;
  key: string;
  url: string;
  /** JIRA's description as Markdown, read only. */
  descriptionMarkdown: string;
  statusName: string;
  priorityName: string;
  updated: string;
  /** The last refresh did not find the issue. */
  missing: boolean;
}
export interface Task {
  id: string;
  /** Names in the order given, each once; a JIRA issue's are JIRA's. */
  labels: string[];
  title: string;
  /** A local task's description; empty for a JIRA task, whose description is JIRA's. */
  descriptionMarkdown: string;
  status: Status;
  priority: Priority;
  orderKey: number;
  createdAt: string;
  updatedAt: string;
  /** Set on a JIRA issue the user added; its title, labels and priority are JIRA's. */
  jira?: JiraIssue;
  /** The prompt Start work gives the agent, once the user changed it. */
  agentPrompt?: string;
  /** The saved prompts given to the agent with this task, by name. */
  agentPrompts?: string[];
  /** The Start work choices made in the details, the branch as named there: a move from To
   * Do to In Progress starts the agent with them. */
  agentStart?: AgentDefaults;
}
export interface TasksDocument {
  schemaVersion: number;
  revision: number;
  tasks: Task[];
  preferences: {
    selection: Selection;
    /** Start work's settings last used for a task with a label, by label. */
    agentDefaults?: Record<string, AgentDefaults>;
    /** Texts saved to add to a task's prompt, by name. */
    prompts?: SavedPrompt[];
  };
}
export interface SavedPrompt {
  name: string;
  text: string;
}
/** Where and how a label's tasks start; `branch` holds `{task}` for the task's own part. */
export interface AgentDefaults {
  mode: "local" | "remote" | "folder";
  provider: "codex" | "claude" | "opencode";
  model?: string;
  effort?: string;
  /** Claude's profile folder, such as `.claude2`; none is Claude's own choice. */
  profile?: string;
  repository?: string;
  baseRef?: string;
  branch?: string;
  projectId?: number;
  targetBranch?: string;
}
export type TaskPatch = Partial<
  Pick<Task, "title" | "descriptionMarkdown" | "status" | "priority" | "labels">
> & {
  /** `null` goes back to the prompt made from the task. */
  agentPrompt?: string | null;
  agentPrompts?: string[];
  /** `null` forgets the task's Start work choices. */
  agentStart?: AgentDefaults | null;
};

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
  select: (selection: Selection) =>
    native<TasksDocument>("tasks_select", { selection }),
  /** Keeps Start work's settings for each of the labels. */
  rememberAgent: (labels: string[], defaults: AgentDefaults) =>
    native<TasksDocument>("tasks_remember_agent", { labels, defaults }),
  /** A prompt of the same name is only written over with `replace`. */
  savePrompt: (name: string, text: string, replace: boolean) =>
    native<TasksDocument>("tasks_save_prompt", { name, text, replace }),
  deletePrompt: (name: string) =>
    native<TasksDocument>("tasks_delete_prompt", { name }),
  /** False when another window already shows the Tasks panel; that window is focused. */
  claimPanel: () => native<boolean>("tasks_claim_panel"),
  releasePanel: () => native<void>("tasks_release_panel"),
};
