import { Channel } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { native } from "./native";

/** The coding agents the Agent runs (`agent.rs`). */
/** A Claude profile's account, as `claude auth status` reports it. */
export interface ClaudeAccount {
  profile: string;
  loggedIn: boolean;
  email: string | null;
  plan: string | null;
  method: string | null;
}

/** What the view may ask Claude's running process beyond a turn. */
export type AgentControl =
  | "context"
  | "usage"
  | "mcpStatus"
  | "mcpEnable"
  | "mcpDisable"
  | "mcpReconnect";

export interface AgentDefaults {
  model: string | null;
  effort: string | null;
}
export type Kind = "claude" | "codex" | "opencode";
/** The permission modes the Agent offers, as Claude names them (`agent.rs`). */
export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto";
export interface ClaudeProfile {
  name: string;
  isDefault: boolean;
}
export interface AgentInfo {
  /** The `claude`, `codex` and `opencode` that would run, or null when one is not installed. */
  claude: string | null;
  codex: string | null;
  opencode: string | null;
  profiles: ClaudeProfile[];
}
/** A picture pasted into a message: its type and its bytes in base64. */
export interface Picture {
  mediaType: string;
  data: string;
}
/** A model Codex lists, with the efforts it takes. */
export interface CodexModel {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
}
export interface Conversation {
  id: string;
  title: string;
  /** The user named it. */
  named: boolean;
  /** Milliseconds since the epoch. */
  modified: number;
}
/** A session the Agent opened before, kept in app data so its list offers it again. */
/** The session used last: the list itself keeps the order its sessions were added in. */
export const lastUsed = (recents: Recent[]) =>
  recents.reduce<Recent | undefined>(
    (last, recent) => (last && last.used >= recent.used ? last : recent),
    undefined,
  );
export interface Recent {
  kind: Kind;
  folder: string;
  session: string;
  title: string;
  /** Milliseconds since the epoch. */
  used: number;
  /** It was open in the list when last seen. */
  open: boolean;
  /** Claude's profile it is in; none: the default one. */
  profile?: string | null;
}
/** A line the agent wrote (Claude's stream-json, Codex's JSON-RPC), or the end of its process. */
export type AgentEvent =
  | { kind: "line"; value: Record<string, unknown> }
  | { kind: "exit"; code: number | null; error: string };
export interface StartOptions {
  id: string;
  kind: Kind;
  folder: string;
  /** The conversation's id; null starts a new one. */
  session: string | null;
  resume: boolean;
  mode: PermissionMode;
  model: string | null;
  effort: string | null;
  profile: string | null;
}
type Where = { kind: Kind; folder: string; profile: string | null };

export const agentBackend = {
  info: () => native<AgentInfo>("agent_info"),
  codexModels: () => native<CodexModel[]>("agent_codex_models"),
  /** The model and effort an agent uses unpicked, from its own settings. */
  defaults: (kind: Kind, profile: string | null) =>
    native<AgentDefaults>("agent_defaults", { kind, profile }),
  /** OpenCode's models as `provider/model` (no effort levels). */
  openCodeModels: () => native<CodexModel[]>("agent_opencode_models"),
  /** Starts the agent for the chat; resolves the conversation's id. */
  start(options: StartOptions, onEvent: (event: AgentEvent) => void) {
    const events = new Channel<AgentEvent>();
    events.onmessage = onEvent;
    return native<string>("agent_start", { ...options, events });
  },
  /** Codex takes the model and effort with each message. */
  send: (
    id: string,
    text: string,
    pictures: Picture[],
    model: string | null,
    effort: string | null,
  ) => native<void>("agent_send", { id, text, pictures, model, effort }),
  permission: (id: string, request: string, allow: boolean, always: boolean) =>
    native<void>("agent_permission", { id, request, allow, always }),
  interrupt: (id: string) => native<void>("agent_interrupt", { id }),
  /** Codex's `compact` or `review`, or an OpenCode command with what was typed after it. */
  command: (id: string, name: string, args = "", model: string | null = null) =>
    native<void>("agent_command", { id, name, arguments: args, model }),
  /** Asks Claude's running process (its answer comes as one of its lines). */
  control: (id: string, control: AgentControl, server: string | null = null) =>
    native<void>("agent_control", { id, control, server }),
  /** Each Claude profile's account (`claude auth status`). */
  claudeAccounts: () => native<ClaudeAccount[]>("agent_claude_accounts"),
  /** Logs a Claude profile in (in the browser) or out; its account after. */
  claudeAuth: (profile: string, login: boolean) =>
    native<ClaudeAccount>("agent_claude_auth", { profile, login }),
  setMode: (id: string, mode: PermissionMode) =>
    native<void>("agent_set_mode", { id, mode }),
  stop: (id: string) => native<void>("agent_stop", { id }),
  conversations: (where: Where) =>
    native<Conversation[]>("agent_conversations", where),
  transcript: (where: Where, session: string) =>
    native<Record<string, unknown>[]>("agent_transcript", {
      ...where,
      session,
    }),
  rename: (where: Where, session: string, title: string) =>
    native<void>("agent_rename_conversation", { ...where, session, title }),
  recents: () => native<Recent[]>("agent_recents"),
  /** Keeps a session in the list: `touch` when it is used, else only renamed. */
  remember: (
    recent: Omit<Recent, "used" | "open">,
    touch: boolean,
    open: boolean | null = null,
  ) => native<void>("agent_remember", { ...recent, touch, open }),
  forget: (session: string) => native<void>("agent_forget", { session }),
  /** The folders the Agent opened sessions in, newest first. */
  folders: () => native<string[]>("agent_folders"),
  /** The branch each folder is on (a detached commit's short id), or null. */
  branches: (folders: string[]) =>
    native<(string | null)[]>("agent_branches", { folders }),
  rememberFolder: (folder: string) =>
    native<void>("agent_remember_folder", { folder }),
  /** The Agent is one panel in the application: false when another window shows it. */
  claimPanel: () => native<boolean>("agent_claim_panel"),
  /** Asks the Agent for a new session in a folder (the IDE's Open in Agent); the caller then
   * opens or raises the Agent's panel, which takes it. */
  requestSession: (kind: Kind, folder: string) =>
    native<void>("agent_request_session", { kind, folder }),
  takeRequest: () => native<[Kind, string] | null>("agent_take_request"),
  /** A session was asked for while the Agent shows. */
  onRequest: (listener: () => void) =>
    listen("agent-session-request", listener),
  releasePanel: () => native<void>("agent_release_panel"),
  /** Claude's to the Trash, Codex's to its archive. */
  remove: (where: Where, session: string) =>
    native<void>("agent_delete_conversation", { ...where, session }),
};
