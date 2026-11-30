import { native } from "./native";
import type { TasksDocument } from "./tasks";

export interface JiraSettings {
  origin: string | null;
  boardId: number | null;
  hasToken: boolean;
}

/** A change of an issue's details sent to JIRA; only the fields given are sent. */
export interface JiraEdit {
  summary?: string;
  /** Wiki markup, as JIRA keeps it. */
  description?: string;
  priorityId?: string;
  labels?: string[];
}

export const taskJiraBackend = {
  settings: () => native<JiraSettings>("task_jira_settings"),
  connect: (origin: string, boardId: number, token: string) =>
    native<JiraSettings>("task_jira_connect", { origin, boardId, token }),
  /** Reads the board, its priorities and the issues assigned to the user. */
  refresh: () => native<TasksDocument>("task_jira_refresh"),
  /** Moves an issue to a board column through JIRA's transition. */
  move: (taskId: string, column: number, columnName: string) =>
    native<TasksDocument>("task_jira_move", { taskId, column, columnName }),
  edit: (taskId: string, edit: JiraEdit) =>
    native<TasksDocument>("task_jira_edit", { taskId, edit }),
  /** The Markdown preview of wiki markup; nothing leaves Mozaik. */
  preview: (wiki: string) => native<string>("task_jira_preview", { wiki }),
};
