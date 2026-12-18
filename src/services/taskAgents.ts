import { native } from "./native";

export type AgentProvider = "claude" | "codex" | "opencode";
export type WorkMode = "local" | "remote" | "folder";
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
  /** The task is Done and the session ended; nothing continues it. */
  | "closed";

export interface LocalWorkspace {
  repository: string;
  worktree: string;
  baseRef: string;
  branch: string;
  baseSha?: string | null;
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
  /** GitLab's last known state: `opened`, `merged`, `closed` or `locked`. */
  mergeRequestState: string | null;
  baseSha?: string | null;
}

export type AgentWorkspace =
  | { mode: "local"; workspace: LocalWorkspace }
  | { mode: "remote"; workspace: RemoteWorkspace }
  /** Work without a repository, in a folder of the task's own. */
  | { mode: "folder"; workspace: { folder: string } };

export interface AgentMessage {
  id: string;
  /** `step`: one action the agent took (a command, an edit). */
  role: "user" | "agent" | "system" | "step";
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
  resultSummary: string | null;
  publishError: string | null;
  cleanupRequired?: boolean;
  /** What the agent is doing right now, while it runs. */
  activity?: string | null;
  /** Done asked the agent for its JIRA report; the session closes when that turn ends. */
  closing?: boolean;
  /** Start work's choices; missing in sessions started before they were kept. */
  start?: {
    model: string | null;
    effort: string | null;
    profile?: string | null;
    extraPrompt: string | null;
  };
  /** The agent's open terminal (decision 048). */
  terminal?: string | null;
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
  extraPrompt: string;
  model: string | null;
  effort: string | null;
  /** Claude's profile folder; null is the one Claude uses by itself. */
  profile: string | null;
}
export interface StartRemoteRequest {
  taskId: string;
  provider: AgentProvider;
  projectId: number;
  targetBranch: string;
  sourceBranch: string;
  prompt: string;
  extraPrompt: string;
  model: string | null;
  effort: string | null;
  /** Claude's profile folder; null is the one Claude uses by itself. */
  profile: string | null;
}
export type StartFolderRequest = Pick<
  StartLocalRequest,
  | "taskId"
  | "provider"
  | "prompt"
  | "extraPrompt"
  | "model"
  | "effort"
  | "profile"
>;
/** An account of Claude Code: a folder in the home folder (`.claude`, `.claude2`). */
export interface ClaudeProfile {
  name: string;
  isDefault: boolean;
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
  /** Local branches checked out in one of the repository's worktrees. */
  checkedOut: string[];
}
export interface AgentCompletionResult {
  completed: boolean;
  cleanupRequired: boolean;
  workspaceRemoved: boolean;
  /** The agent writes the JIRA report; the session closes after it. */
  reporting: boolean;
  warning: string | null;
}

export const taskAgentsBackend = {
  models: (provider: AgentProvider) =>
    native<AgentModel[]>("task_agent_models", { provider }),
  claudeProfiles: () => native<ClaudeProfile[]>("task_agent_claude_profiles"),
  localBranches: (repository: string) =>
    native<LocalBranches>("task_local_branches", { repository }),
  /** The repositories to offer for a local task: the tasks' own, then the IDE's recent
   * folders, without Mozaik's task folders. */
  recentRepositories: () => native<string[]>("task_recent_repositories"),
  /** Before a task is deleted: ends its agent and removes its clean folder and session. A
   * folder with changes refuses it; with `force` (a Done task) only the folder stays, and a
   * note says where. */
  discard: (taskId: string, force = false) =>
    native<string | null>("task_agent_discard", { taskId, force }),
  /** Cancel: stops the agent and removes its session and folder, so the task can go back to
   * To Do. Resolves with a note of what was kept and where (a commit or a folder), if any. */
  cancel: (taskId: string) =>
    native<string | null>("task_agent_cancel", { taskId }),
  sessions: () => native<AgentSession[]>("task_agent_sessions"),
  session: (taskId: string) =>
    native<AgentSession | null>("task_agent_session", { taskId }),
  startLocal: (request: StartLocalRequest) =>
    native<AgentSession>("task_agent_start_local", { request }),
  startRemote: (request: StartRemoteRequest) =>
    native<AgentSession>("task_agent_start_remote", { request }),
  startFolder: (request: StartFolderRequest) =>
    native<AgentSession>("task_agent_start_folder", { request }),
  /** Agents run and this is the last window, so closing it would end them. */
  active: () => native<boolean>("task_agents_active"),
  openMergeRequest: (taskId: string) =>
    native<void>("task_agent_open_merge_request", { taskId }),
  stopAll: () => native<void>("task_agents_stop_all"),
  followUp: (taskId: string, text: string) =>
    native<AgentSession>("task_agent_follow_up", { taskId, text }),
  /** Opens the agent's interface again on the session's conversation. */
  openTerminal: (taskId: string) =>
    native<void>("task_agent_open_terminal", { taskId }),
  /** Ends the turn by hand: commits what is done and moves the task to In Review. */
  toReview: (taskId: string) =>
    native<void>("task_agent_to_review", { taskId }),
  stop: (taskId: string) => native<AgentSession>("task_agent_stop", { taskId }),
  /** Finish (or a move to Done): never held back by the merge request's state. */
  complete: (taskId: string) =>
    native<AgentCompletionResult>("task_agent_complete", { taskId }),
  /** Reads the merge request's state from GitLab again. */
  refreshMergeRequest: (taskId: string) =>
    native<AgentSession>("task_agent_refresh_merge_request", { taskId }),
  retryPublish: (taskId: string) =>
    native<AgentSession>("task_agent_retry_publish", { taskId }),
  resolveApproval: (taskId: string, approvalId: string, allow: boolean) =>
    native<AgentSession>("task_agent_resolve_approval", {
      taskId,
      approvalId,
      allow,
    }),
};

/** A Start work kept to run at a time (decision 041). */
export type ScheduledStart =
  | { mode: "local"; request: StartLocalRequest }
  | { mode: "remote"; request: StartRemoteRequest }
  | { mode: "folder"; request: StartFolderRequest };
export interface AgentSchedule {
  taskId: string;
  /** Milliseconds since the Unix epoch. */
  at: number;
  start: ScheduledStart;
  /** Why the start at that time failed; it is not tried again. */
  error: string | null;
}

export const taskSchedulesBackend = {
  list: () => native<AgentSchedule[]>("task_schedules"),
  scheduleLocal: (request: StartLocalRequest, at: number) =>
    native<AgentSchedule>("task_schedule_local", { request, at }),
  scheduleRemote: (request: StartRemoteRequest, at: number) =>
    native<AgentSchedule>("task_schedule_remote", { request, at }),
  scheduleFolder: (request: StartFolderRequest, at: number) =>
    native<AgentSchedule>("task_schedule_folder", { request, at }),
  /** Cancels a task's scheduled start, or clears one that failed. */
  cancel: (taskId: string) => native<void>("task_schedule_cancel", { taskId }),
};
