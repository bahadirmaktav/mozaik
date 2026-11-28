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
  | "interrupted";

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
  resultSummary: string | null;
  publishError: string | null;
  createdAt: string;
  updatedAt: string;
}

export const taskAgentsBackend = {
  session: (taskId: string) =>
    native<AgentSession | null>("task_agent_session", { taskId }),
};
