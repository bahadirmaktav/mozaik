import { useEffect, useState } from "react";
import {
  taskGitlabBackend,
  type CloneProtocol,
} from "../../services/taskGitlab";
import { taskJiraBackend } from "../../services/taskJira";
import { setGitlabSettings, setJiraSettings } from "./integrations";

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
  useEffect(() => {
    void Promise.all([
      taskGitlabBackend.settings(),
      taskJiraBackend.settings(),
    ]).then(([gitlab, jira]) => {
      if (gitlab.origin) setGitlabOrigin(gitlab.origin);
      setProtocol(gitlab.cloneProtocol);
      setGitlabGroup(gitlab.group ?? "");
      if (jira.origin) setJiraOrigin(jira.origin);
      if (jira.boardId) setJiraBoard(String(jira.boardId));
    });
  }, []);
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
          placeholder="Personal access token"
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
          disabled={busy || !gitlabToken}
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
          placeholder="Personal access token"
          value={jiraToken}
          onChange={(event) => setJiraToken(event.target.value)}
        />
        <button
          type="button"
          disabled={busy || !jiraToken || !Number(jiraBoard)}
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
      </fieldset>
      {status && <p role="status">{status}</p>}
    </div>
  );
}
