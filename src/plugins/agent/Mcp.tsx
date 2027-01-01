import { useEffect, useRef } from "react";
import { Disclosure } from "./Pills";
import { control, type Session } from "./store";
import type { McpServer } from "./transcript";
import "./mcp.css";

/** How often, and how many times, the list is asked for again while a server still connects. */
const RECHECK_MS = 1500;
const RECHECKS = 20;

/** The servers the user added (`claude mcp add`, `.mcp.json`); a plugin's, a claude.ai
 * connector's and the IDE's are not listed. */
const ADDED = new Set(["user", "project", "local"]);

const STATUS: Record<string, string> = {
  connected: "Connected",
  pending: "Connecting",
  failed: "Failed",
  "needs-auth": "Needs login",
  disabled: "Off",
};

const PlugIcon = () => (
  <svg className="agent-glyph" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M6 1.5v3M10 1.5v3M4 4.5h8v3a4 4 0 0 1-8 0zM8 11.5v3" />
  </svg>
);
const ReconnectIcon = () => (
  <svg className="agent-glyph" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2v3h-3" />
  </svg>
);

function Row({ id, server }: { id: string; server: McpServer }) {
  const on = server.status !== "disabled";
  const tone =
    server.status === "connected"
      ? "ok"
      : server.status === "pending"
        ? "busy"
        : on
          ? "bad"
          : "";
  return (
    <div className="agent-mcp-row" title={server.error || undefined}>
      <span className={`agent-mcp-dot ${tone}`} aria-hidden="true" />
      <span className="agent-mcp-name">{server.name}</span>
      <span className="agent-mcp-status">
        {STATUS[server.status] ?? server.status}
        {server.status === "connected" && server.tools
          ? ` · ${server.tools} tools`
          : ""}
        {server.scope ? ` · ${server.scope}` : ""}
      </span>
      {on && server.status !== "pending" && (
        <button
          className="agent-icon-button"
          aria-label={`Reconnect ${server.name}`}
          title="Reconnect"
          onClick={() => control(id, "mcpReconnect", server.name)}
        >
          <ReconnectIcon />
        </button>
      )}
      <button
        role="switch"
        aria-checked={on}
        aria-label={server.name}
        title={on ? "Turn off" : "Turn on"}
        className="agent-switch"
        onClick={() =>
          control(id, on ? "mcpDisable" : "mcpEnable", server.name)
        }
      >
        <span />
      </button>
    </div>
  );
}

/** Claude's MCP servers, as its `/mcp` lists them: each turned on or off, or connected again. */
export function McpServers({
  id,
  chat,
  open,
  onOpenChange,
}: {
  id: string;
  chat: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { mcpChanged } = chat.state;
  const mcp = chat.state.mcp?.filter((s) => ADDED.has(s.scope)) ?? null;
  const connected = mcp?.filter((s) => s.status === "connected").length ?? 0;
  const running = chat.running !== null;
  // Opened, started or changed: the list is asked for again.
  useEffect(() => {
    if (open) control(id, "mcpStatus");
  }, [open, id, running, mcpChanged]);
  // While a server connects, its state is asked for again a few times, for the plug's count
  // with the panel closed too.
  const rechecks = useRef(0);
  const connecting = Boolean(mcp?.some((s) => s.status === "pending"));
  useEffect(() => {
    if (!running || !connecting) {
      rechecks.current = 0;
      return;
    }
    if (rechecks.current >= RECHECKS) return;
    const timer = window.setTimeout(() => {
      rechecks.current += 1;
      control(id, "mcpStatus");
    }, RECHECK_MS);
    return () => window.clearTimeout(timer);
  }, [running, connecting, chat.state.mcp, id]);
  return (
    <Disclosure
      label={
        mcp?.length ? `MCP servers: ${connected} connected` : "MCP servers"
      }
      button={
        <>
          <PlugIcon />
          {Boolean(mcp?.length) && (
            <span className="agent-mcp-count">{connected}</span>
          )}
        </>
      }
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="agent-mcp" role="group" aria-label="MCP servers">
        {mcp === null ? (
          <div className="agent-fact-note">Reading servers…</div>
        ) : mcp.length ? (
          mcp.map((server) => <Row key={server.name} id={id} server={server} />)
        ) : (
          <div className="agent-fact-note">No MCP servers</div>
        )}
      </div>
    </Disclosure>
  );
}
