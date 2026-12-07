import { useEffect, useState } from "react";
import {
  mcpBackend,
  type McpClient,
  type McpClientState,
  type McpClientStatus,
} from "../services/mcp";

const names: Record<McpClient, string> = {
  codex: "Codex",
  claude: "Claude",
  opencode: "OpenCode",
};

const labels: Record<McpClientState, string> = {
  not_installed: "Not installed",
  not_configured: "Not added",
  configured: "Ready",
  stale: "Repair needed",
  conflict: "Name conflict",
  error: "Could not check",
};

type Action = "install" | "remove";

/** The client a change is running for; the agents' own commands take a few seconds. */
interface Working {
  client: McpClient;
  action: Action;
  repair: boolean;
}

const addable = (state: McpClientState) =>
  state === "not_configured" || state === "stale";

export function McpSettings() {
  const [clients, setClients] = useState<McpClientStatus[] | null>(null);
  const [working, setWorking] = useState<Working | null>(null);
  /** Add to Available Agents runs: it goes through the agents one by one. */
  const [addingAll, setAddingAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const busy = !!working || addingAll || checking;

  async function refresh(quiet = false) {
    if (!quiet) setMessage(null);
    setChecking(true);
    try {
      setClients(await mcpBackend.clients());
    } catch (error) {
      setMessage(cleanError(error));
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function change(client: McpClientStatus, action: Action) {
    setWorking({
      client: client.client,
      action,
      repair: client.state === "stale",
    });
    setMessage(null);
    try {
      setClients(await mcpBackend[action](client.client));
      setMessage(
        action === "install"
          ? `${names[client.client]} can use Mozaik in new sessions.`
          : `Mozaik was removed from ${names[client.client]}.`,
      );
    } catch (error) {
      setMessage(cleanError(error));
      await refresh(true);
    } finally {
      setWorking(null);
    }
  }

  async function addAvailable() {
    const pending = clients?.filter((client) => addable(client.state)) ?? [];
    setAddingAll(true);
    setMessage(null);
    const failures: string[] = [];
    for (const client of pending) {
      setWorking({
        client: client.client,
        action: "install",
        repair: client.state === "stale",
      });
      try {
        // Each row shows Ready as soon as its agent is done.
        setClients(await mcpBackend.install(client.client));
      } catch (error) {
        failures.push(`${names[client.client]}: ${cleanError(error)}`);
      }
    }
    setWorking(null);
    setAddingAll(false);
    if (failures.length) await refresh(true);
    setMessage(
      failures.length
        ? failures.join(" ")
        : pending.length
          ? "Mozaik was added to the available agents. Start a new agent session to use it."
          : "No agent needs to be added or repaired.",
    );
  }

  const canAddAll = clients?.some((client) => addable(client.state));
  return (
    <div className="mcp-settings" aria-busy={busy}>
      <div className="mcp-actions">
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          {checking ? <Progress text="Checking…" /> : "Refresh"}
        </button>
        <button
          type="button"
          disabled={busy || !canAddAll}
          onClick={() => void addAvailable()}
        >
          {addingAll ? (
            <Progress text="Adding to agents…" />
          ) : (
            "Add to Available Agents"
          )}
        </button>
      </div>
      <div className="mcp-clients">
        {clients === null && !message && <p>Checking installed agents…</p>}
        {clients?.map((client) => {
          const ready = client.state === "configured";
          const now = working?.client === client.client ? working : null;
          const doing = now && progressText(now);
          return (
            <div
              className={`mcp-client${now ? " working" : ""}`}
              key={client.client}
              aria-busy={!!now}
            >
              <div>
                <strong>{names[client.client]}</strong>
                {doing ? (
                  <span className="mcp-state working">
                    <Progress text={doing} />
                  </span>
                ) : (
                  <span className={`mcp-state ${client.state}`}>
                    {labels[client.state]}
                  </span>
                )}
                <p title={client.executable ?? undefined}>
                  {doing
                    ? `${names[client.client]} is updating its MCP configuration.`
                    : client.detail}
                </p>
              </div>
              {ready && !now ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void change(client, "remove")}
                >
                  Remove
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy || !addable(client.state)}
                  onClick={() => void change(client, "install")}
                >
                  {doing ?? (client.state === "stale" ? "Repair" : "Add")}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="mcp-note">
        The registration starts this Mozaik executable with <code>--mcp</code>.
        Mozaik must be running when an agent calls one of its tools. Existing
        agent sessions may need to be restarted.
      </p>
      {message && <p role="status">{message}</p>}
    </div>
  );
}

function progressText({ action, repair }: Working) {
  if (action === "remove") return "Removing…";
  return repair ? "Repairing…" : "Adding…";
}

/** A turning ring before the text (still under reduced motion). */
function Progress({ text }: { text: string }) {
  return (
    <span className="mcp-progress">
      <span className="mcp-spinner" aria-hidden="true" />
      {text}
    </span>
  );
}

function cleanError(error: unknown) {
  return String(error)
    .replace(/^Error: /, "")
    .replace(/\btauri\b/gi, "Mozaik");
}
