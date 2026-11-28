import { native } from "./native";

export type CloneProtocol = "ssh" | "https";
export interface GitLabSettings {
  origin: string | null;
  cloneProtocol: CloneProtocol;
  hasToken: boolean;
  /** The group whose projects remote tasks pick from. */
  group: string | null;
}
export interface GitLabProject {
  id: number;
  name: string;
  pathWithNamespace: string;
  defaultBranch: string | null;
  webUrl: string;
}
export const taskGitlabBackend = {
  settings: () => native<GitLabSettings>("task_gitlab_settings"),
  connect: (origin: string, token: string, cloneProtocol: CloneProtocol) =>
    native<GitLabSettings>("task_gitlab_connect", {
      origin,
      tokenValue: token,
      cloneProtocol,
    }),
  setGroup: (group: string) =>
    native<GitLabSettings>("task_gitlab_set_group", { group }),
  /** The projects of the group set in Tasks settings. */
  projects: () => native<GitLabProject[]>("task_gitlab_projects"),
  branches: (projectId: number, search = "") =>
    native<string[]>("task_gitlab_branches", { projectId, search }),
};
