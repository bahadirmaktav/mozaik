import { native } from "./native";

export type CloneProtocol = "ssh" | "https";
export interface GitLabSettings {
  origin: string | null;
  cloneProtocol: CloneProtocol;
  hasToken: boolean;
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
  projects: (search: string, page = 1) =>
    native<GitLabProject[]>("task_gitlab_projects", { search, page }),
  branches: (projectId: number, search = "") =>
    native<string[]>("task_gitlab_branches", { projectId, search }),
};
