import { useEffect, useSyncExternalStore } from "react";
import {
  taskGitlabBackend,
  type GitLabSettings,
} from "../../services/taskGitlab";
import { taskJiraBackend, type JiraSettings } from "../../services/taskJira";

/**
 * The GitLab and JIRA connections as Settings → Tasks saved them. They are read from Rust's
 * local settings only (no request to either server), when a Tasks view mounts and after a connect.
 */
export interface Integrations {
  gitlab: GitLabSettings | null;
  jira: JiraSettings | null;
}

let state: Integrations = { gitlab: null, jira: null };
const listeners = new Set<() => void>();

function set(next: Integrations) {
  state = next;
  listeners.forEach((listener) => listener());
}

export function refreshIntegrations() {
  return Promise.allSettled([
    taskGitlabBackend.settings(),
    taskJiraBackend.settings(),
  ]).then(([gitlab, jira]) =>
    set({
      gitlab: gitlab.status === "fulfilled" ? gitlab.value : null,
      jira: jira.status === "fulfilled" ? jira.value : null,
    }),
  );
}

export function setGitlabSettings(gitlab: GitLabSettings) {
  set({ ...state, gitlab });
}

export function setJiraSettings(jira: JiraSettings) {
  set({ ...state, jira });
}

export const gitlabConnected = (gitlab: GitLabSettings | null) =>
  !!gitlab?.origin && gitlab.hasToken;

export const jiraConnected = (jira: JiraSettings | null) =>
  !!jira?.origin && jira.hasToken && !!jira.boardId;

export function useIntegrations(): Integrations {
  useEffect(() => {
    void refreshIntegrations();
  }, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}
