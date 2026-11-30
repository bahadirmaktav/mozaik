import { useEffect, useState } from "react";
import {
  taskGitlabBackend,
  type CloneProtocol,
} from "../../services/taskGitlab";
import { taskJiraBackend } from "../../services/taskJira";
import {
  gitlabConnected,
  jiraConnected,
  setGitlabSettings,
  setJiraSettings,
  useIntegrations,
} from "./integrations";

/** Kept tokens are never sent back to the renderer: a blank field reconnects with the kept one. */
const KEPT = "Kept for this server";

export function TaskIntegrationSettings() {
  const [gitlabOrigin, setGitlabOrigin] = useState("https://gitlab.com");
  const [gitlabToken, setGitlabToken] = useState("");
  const [protocol, setProtocol] = useState<CloneProtocol>("ssh");
  const [gitlabGroup, setGitlabGroup] = useState("");
  const [jiraOrigin, setJiraOrigin] = useState("");
  const [jiraBoard, setJiraBoard] = useState("");
  const [jiraToken, setJiraToken] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = useIntegrations();
  useEffect(() => {
    // Each form fills on its own: a damaged JIRA file leaves GitLab's filled.
    void taskGitlabBackend
      .settings()
      .then((gitlab) => {
        if (gitlab.origin) setGitlabOrigin(gitlab.origin);
        setProtocol(gitlab.cloneProtocol);
        setGitlabGroup(gitlab.group ?? "");
      })
      .catch(() => {});
    void taskJiraBackend
      .settings()
      .then((jira) => {
        if (jira.origin) setJiraOrigin(jira.origin);
        if (jira.boardId) setJiraBoard(String(jira.boardId));
      })
      .catch(() => {});
  }, []);
  // The kept token belongs to the saved server; another origin needs its own.
  const gitlabKept =
    !!saved.gitlab?.hasToken && sameOrigin(saved.gitlab.origin, gitlabOrigin);
  const jiraKept =
    !!saved.jira?.hasToken && sameOrigin(saved.jira.origin, jiraOrigin);
  async function run<T>(
    action: () => Promise<T>,
    success: string,
    done?: (result: T) => void,
  ) {
    setBusy(true);
    setStatus(null);
    try {
      done?.(await action());
      setStatus(success);
      setGitlabToken("");
      setJiraToken("");
    } catch (error) {
      setStatus(String(error).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="task-integration-settings">
      <fieldset>
        <legend>GitLab</legend>
        <input
          aria-label="GitLab origin"
          value={gitlabOrigin}
          onChange={(event) => setGitlabOrigin(event.target.value)}
        />
        <input
          aria-label="GitLab personal access token"
          type="password"
          placeholder={gitlabKept ? KEPT : "Personal access token"}
          value={gitlabToken}
          onChange={(event) => setGitlabToken(event.target.value)}
        />
        <select
          aria-label="GitLab clone protocol"
          value={protocol}
          onChange={(event) => setProtocol(event.target.value as CloneProtocol)}
        >
          <option value="ssh">SSH</option>
          <option value="https">HTTPS</option>
        </select>
        <button
          type="button"
          disabled={busy || (!gitlabToken && !gitlabKept)}
          onClick={() =>
            void run(
              () =>
                taskGitlabBackend.connect(gitlabOrigin, gitlabToken, protocol),
              "GitLab connected",
              setGitlabSettings,
            )
          }
        >
          Connect GitLab
        </button>
        <input
          className="task-gitlab-group"
          aria-label="GitLab group"
          placeholder="Group ID or path (team/subgroup)"
          value={gitlabGroup}
          onChange={(event) => setGitlabGroup(event.target.value)}
        />
        <button
          type="button"
          disabled={busy}
          title="Remote tasks pick a project of this group and its subgroups"
          onClick={() =>
            void run(
              () => taskGitlabBackend.setGroup(gitlabGroup),
              gitlabGroup.trim()
                ? "GitLab group saved"
                : "GitLab group cleared",
              (settings) => {
                setGitlabSettings(settings);
                setGitlabGroup(settings.group ?? "");
              },
            )
          }
        >
          Save Group
        </button>
        <ConnectionState
          connected={gitlabConnected(saved.gitlab)}
          origin={saved.gitlab?.origin}
        />
      </fieldset>
      <fieldset>
        <legend>JIRA Server / Data Center</legend>
        <input
          aria-label="JIRA origin"
          placeholder="https://jira.example.com"
          value={jiraOrigin}
          onChange={(event) => setJiraOrigin(event.target.value)}
        />
        <input
          aria-label="JIRA board ID"
          inputMode="numeric"
          placeholder="Board ID"
          value={jiraBoard}
          onChange={(event) => setJiraBoard(event.target.value)}
        />
        <input
          aria-label="JIRA personal access token"
          type="password"
          placeholder={jiraKept ? KEPT : "Personal access token"}
          value={jiraToken}
          onChange={(event) => setJiraToken(event.target.value)}
        />
        <button
          type="button"
          disabled={busy || (!jiraToken && !jiraKept) || !Number(jiraBoard)}
          onClick={() =>
            void run(
              () =>
                taskJiraBackend.connect(
                  jiraOrigin,
                  Number(jiraBoard),
                  jiraToken,
                ),
              "JIRA connected",
              setJiraSettings,
            )
          }
        >
          Connect JIRA
        </button>
        <ConnectionState
          connected={jiraConnected(saved.jira)}
          origin={
            saved.jira?.origin &&
            `${saved.jira.origin}, board ${saved.jira.boardId}`
          }
        />
      </fieldset>
      {status && <p role="status">{status}</p>}
    </div>
  );
}

function ConnectionState({
  connected,
  origin,
}: {
  connected: boolean;
  origin?: string | null | false;
}) {
  return (
    <p className="task-connection-state">
      {connected && origin ? `Connected: ${origin}` : "Not connected"}
    </p>
  );
}

/** Rust keeps an origin without its trailing slash. */
function sameOrigin(saved: string | null, typed: string) {
  return !!saved && saved === typed.trim().replace(/\/+$/, "");
}
