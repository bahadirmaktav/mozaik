import { native } from "./native";
import type { Status, TasksDocument } from "./tasks";

export interface JiraSettings {
  origin: string | null;
  hasToken: boolean;
  inProgressStatus: string | null;
  doneAction: "none" | "comment" | "worklog";
  worklogTime: string | null;
}

/** A JIRA status; `category` is JIRA's `new`, `indeterminate` or `done`. */
export interface JiraStatus {
  name: string;
  category: string;
}

/** One of the user's open assigned issues, as the add form lists it. */
export interface JiraSearchResult {
  key: string;
  summary: string;
  statusName: string;
  priorityName: string;
  labels: string[];
}

export const taskJiraBackend = {
  settings: () => native<JiraSettings>("task_jira_settings"),
  connect: (origin: string, token: string) =>
    native<JiraSettings>("task_jira_connect", { origin, token }),
  setWorkflow: (
    inProgressStatus: string | null,
    doneAction: JiraSettings["doneAction"],
    worklogTime: string | null,
  ) =>
    native<JiraSettings>("task_jira_set_workflow", {
      inProgressStatus,
      doneAction,
      worklogTime,
    }),
  /** JIRA's statuses, in-progress ones first, for the workflow setting. */
  statuses: () => native<JiraStatus[]>("task_jira_statuses"),
  /** The user's open assigned issues matching the text (all of them for an empty one). */
  search: (query: string) =>
    native<JiraSearchResult[]>("task_jira_search", { query }),
  /** Adds an issue to the board at the end of a column. */
  add: (key: string, status: Status) =>
    native<TasksDocument>("task_jira_add", { key, status }),
  /** Reads the issues on the board again. */
  refresh: () => native<TasksDocument>("task_jira_refresh"),
};
