import { native } from "./native";

export type McpClient = "codex" | "claude" | "opencode";
export type McpClientState =
  | "not_installed"
  | "not_configured"
  | "configured"
  | "stale"
  | "conflict"
  | "error";

export interface McpClientStatus {
  client: McpClient;
  state: McpClientState;
  executable: string | null;
  detail: string;
}

export const taskMcpBackend = {
  clients: () => native<McpClientStatus[]>("task_mcp_clients"),
  install: (client: McpClient) =>
    native<McpClientStatus[]>("task_mcp_install", { client }),
  remove: (client: McpClient) =>
    native<McpClientStatus[]>("task_mcp_remove", { client }),
};
