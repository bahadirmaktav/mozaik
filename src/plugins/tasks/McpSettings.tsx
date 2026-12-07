import { useEffect, useState } from "react";
import {
  taskMcpBackend,
  type McpClient,
  type McpClientState,
  type McpClientStatus,
} from "../../services/taskMcp";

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

export function TaskMcpSettings() {
  const [clients, setClients] = useState<McpClientStatus[] | null>(null);
  const [busy, setBusy] = useState<McpClient | "all" | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function refresh() {
    setMessage(null);
    try {
      setClients(await taskMcpBackend.clients());
    } catch (error) {
      setMessage(cleanError(error));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function change(client: McpClient, action: "install" | "remove") {
    setBusy(client);
    setMessage(null);
    try {
      const next = await taskMcpBackend[action](client);
      setClients(next);
      setMessage(
        action === "install"
          ? `${names[client]} can use Mozaik Tasks in new sessions.`
          : `Mozaik Tasks was removed from ${names[client]}.`,
      );
    } catch (error) {
      setMessage(cleanError(error));
      await refresh();
    } finally {
      setBusy(null);
    }
  }

  async function addAvailable() {
    const pending =
      clients?.filter((client) =>
        ["not_configured", "stale"].includes(client.state),
      ) ?? [];
    setBusy("all");
    setMessage(null);
    let latest = clients ?? [];
    const failures: string[] = [];
    for (const client of pending) {
      try {
        latest = await taskMcpBackend.install(client.client);
      } catch (error) {
        failures.push(`${names[client.client]}: ${cleanError(error)}`);
      }
    }
    setClients(latest);
    setBusy(null);
    setMessage(
      failures.length
        ? failures.join(" ")
        : pending.length
          ? "Mozaik Tasks was added to the available agents. Start a new agent session to use it."
          : "No agent needs to be added or repaired.",
    );
  }

  const canAddAll = clients?.some((client) =>
    ["not_configured", "stale"].includes(client.state),
  );
  return (
    <div className="task-mcp-settings">
      <div className="task-mcp-actions">
        <button type="button" disabled={!!busy} onClick={() => void refresh()}>
          Refresh
        </button>
        <button
          type="button"
          disabled={!!busy || !canAddAll}
          onClick={() => void addAvailable()}
        >
          Add to Available Agents
        </button>
      </div>
      <div className="task-mcp-clients">
        {clients === null && !message && <p>Checking installed agents…</p>}
        {clients?.map((client) => {
          const ready = client.state === "configured";
          const addable = ["not_configured", "stale"].includes(client.state);
          return (
            <div className="task-mcp-client" key={client.client}>
              <div>
                <strong>{names[client.client]}</strong>
                <span className={`task-mcp-state ${client.state}`}>
                  {labels[client.state]}
                </span>
                <p title={client.executable ?? undefined}>{client.detail}</p>
              </div>
              {ready ? (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => void change(client.client, "remove")}
                >
                  Remove
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!!busy || !addable}
                  onClick={() => void change(client.client, "install")}
                >
                  {client.state === "stale" ? "Repair" : "Add"}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="task-mcp-note">
        The registration starts this Mozaik executable with <code>--mcp</code>.
        Mozaik must be running when an agent calls a Tasks tool. Existing agent
        sessions may need to be restarted.
      </p>
      {message && <p role="status">{message}</p>}
    </div>
  );
}

function cleanError(error: unknown) {
  return String(error)
    .replace(/^Error: /, "")
    .replace(/\btauri\b/gi, "Mozaik");
}
