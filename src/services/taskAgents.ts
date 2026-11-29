import { native } from "./native";

export type AgentProvider = "claude" | "codex" | "opencode";
export type WorkMode = "local" | "remote";
export type AgentState =
  | "idle"
  | "starting"
  | "running"
  | "needs_input"
  | "needs_approval"
  | "review"
  | "publish_failed"
  | "failed"
  | "cancelled"
  | "interrupted"
  /** The user continues the session in a terminal; closing it commits. */
  | "in_terminal";

export interface LocalWorkspace {
  repository: string;
  worktree: string;
  baseRef: string;
  branch: string;
}

export interface RemoteWorkspace {
  gitlabOrigin: string;
  projectId: number;
  cloneProtocol: string;
  cachePath: string;
  targetBranch: string;
  sourceBranch: string;
  pushedSha: string | null;
  mergeRequestIid: number | null;
  mergeRequestUrl: string | null;
  mergeRequestState: string | null;
}

export type AgentWorkspace =
  | { mode: "local"; workspace: LocalWorkspace }
  | { mode: "remote"; workspace: RemoteWorkspace };

export interface AgentMessage {
  id: string;
  role: "user" | "agent" | "system";
  text: string;
  createdAt: string;
}

export interface AgentApproval {
  id: string;
  description: string;
  decision: "pending" | "allowed" | "denied";
  createdAt: string;
  resolvedAt: string | null;
  providerRequestId?: unknown;
  providerMethod?: string;
}

export interface AgentSession {
  schemaVersion: number;
  taskId: string;
  provider: AgentProvider;
  workMode: WorkMode;
  providerSessionId: string | null;
  state: AgentState;
  workspace: AgentWorkspace;
  messages: AgentMessage[];
  approvals: AgentApproval[];
  questions?: Array<{
    id: string;
    prompt: string;
    questionId: string | null;
    providerRequestId: unknown | null;
    answer: string | null;
    createdAt: string;
    answeredAt: string | null;
  }>;
  resultSummary: string | null;
  publishError: string | null;
  cleanupRequired?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StartLocalRequest {
  taskId: string;
  provider: AgentProvider;
  repository: string;
  baseRef: string;
  branch: string;
  existingBranch: boolean;
  prompt: string;
  model: string | null;
  effort: string | null;
}
export interface StartRemoteRequest {
  taskId: string;
  provider: AgentProvider;
  projectId: number;
  targetBranch: string;
  sourceBranch: string;
  prompt: string;
  model: string | null;
  effort: string | null;
}
/** A model the provider offers, with the effort levels it takes. */
export interface AgentModel {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
}
export interface LocalBranches {
  current: string | null;
  local: string[];
  remote: string[];
}
export interface AgentCompletionResult {
  completed: boolean;
  cleanupRequired: boolean;
  workspaceRemoved: boolean;
  warning: string | null;
}

export const taskAgentsBackend = {
  models: (provider: AgentProvider) =>
    native<AgentModel[]>("task_agent_models", { provider }),
  localBranches: (repository: string) =>
    native<LocalBranches>("task_local_branches", { repository }),
  sessions: () => native<AgentSession[]>("task_agent_sessions"),
  session: (taskId: string) =>
    native<AgentSession | null>("task_agent_session", { taskId }),
  startLocal: (request: StartLocalRequest) =>
    native<AgentSession>("task_agent_start_local", { request }),
  startRemote: (request: StartRemoteRequest) =>
    native<AgentSession>("task_agent_start_remote", { request }),
  /** Agents run and this is the last window, so closing it would end them. */
  active: () => native<boolean>("task_agents_active"),
  openMergeRequest: (taskId: string) =>
    native<void>("task_agent_open_merge_request", { taskId }),
  stopAll: () => native<void>("task_agents_stop_all"),
  /** Ends the background process; a terminal with this task then resumes the session. */
  continueInTerminal: (taskId: string) =>
    native<AgentSession>("task_agent_continue_in_terminal", { taskId }),
  /** Commits (and pushes, remote) what changed in the terminal; back to Review. */
  commitChanges: (taskId: string) =>
    native<AgentSession>("task_agent_commit_changes", { taskId }),
  stop: (taskId: string) => native<AgentSession>("task_agent_stop", { taskId }),
  complete: (taskId: string, forceUnmerged = false) =>
    native<AgentCompletionResult>("task_agent_complete", {
      taskId,
      forceUnmerged,
    }),
  retryPublish: (taskId: string) =>
    native<AgentSession>("task_agent_retry_publish", { taskId }),
  resolveApproval: (taskId: string, approvalId: string, allow: boolean) =>
    native<AgentSession>("task_agent_resolve_approval", {
      taskId,
      approvalId,
      allow,
    }),
  answerInput: (taskId: string, questionId: string, answer: string) =>
    native<AgentSession>("task_agent_answer_input", {
      taskId,
      questionId,
      answer,
    }),
};
