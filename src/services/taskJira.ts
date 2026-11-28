import { native } from "./native";
import type { TasksDocument } from "./tasks";

export interface JiraSettings {
  origin: string | null;
  boardId: number | null;
  hasToken: boolean;
}

export interface JiraTransition {
  id: string;
  name: string;
  toStatus: string;
  category: string | null;
}

export const taskJiraBackend = {
  settings: () => native<JiraSettings>("task_jira_settings"),
  connect: (origin: string, boardId: number, token: string) =>
    native<JiraSettings>("task_jira_connect", { origin, boardId, token }),
  importAssigned: () => native<TasksDocument>("task_jira_import_assigned"),
  transitions: (issueKeyValue: string) =>
    native<JiraTransition[]>("task_jira_transitions", { issueKeyValue }),
  transition: (
    issueKeyValue: string,
    transitionId: string,
    comment: string | null = null,
    worklogMinutes: number | null = null,
  ) =>
    native<void>("task_jira_transition", {
      issueKeyValue,
      transitionId,
      comment,
      worklogMinutes,
    }),
};
