import { useEffect, useState } from "react";
import {
  taskGitlabBackend,
  type CloneProtocol,
} from "../../services/taskGitlab";
import { taskJiraBackend, type JiraSettings } from "../../services/taskJira";
import {
  gitlabConnected,
  jiraConnected,
  setGitlabSettings,
  setJiraSettings,
  useIntegrations,
} from "./integrations";
import { Select } from "./Select";

/**
 * Kept tokens are never sent back to the renderer. Their field shows these dots instead, so it
 * reads as filled; a click (or focus) empties it for a new token, and leaving it empty shows
 * the dots again: Connect then reconnects with the kept token.
 */
const MASK = "••••••••••••••••";

export function TaskIntegrationSettings() {
  const [gitlabOrigin, setGitlabOrigin] = useState("https://gitlab.com");
  const [gitlabToken, setGitlabToken] = useState("");
  const [protocol, setProtocol] = useState<CloneProtocol>("ssh");
  const [gitlabGroup, setGitlabGroup] = useState("");
  const [jiraOrigin, setJiraOrigin] = useState("");
  const [jiraToken, setJiraToken] = useState("");
  const [jiraInProgress, setJiraInProgress] = useState("");
  const [jiraDoneAction, setJiraDoneAction] =
    useState<JiraSettings["doneAction"]>("none");
  const [jiraWorklogTime, setJiraWorklogTime] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The token field the user is typing a new token in. */
  const [editing, setEditing] = useState<"gitlab" | "jira" | null>(null);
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
        setJiraInProgress(jira.inProgressStatus ?? "");
        setJiraDoneAction(jira.doneAction);
        setJiraWorklogTime(jira.worklogTime ?? "");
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
      setEditing(null);
    } catch (error) {
      setStatus(
        String(error)
          .replace(/^Error: /, "")
          .replace(/\btauri\b/gi, "Mozaik"),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="task-integration-settings">
      <fieldset>
        <legend>
          GitLab{" "}
          <ConnectionState
            connected={gitlabConnected(saved.gitlab)}
            origin={saved.gitlab?.origin}
          />
        </legend>
        <input
          aria-label="GitLab origin"
          value={gitlabOrigin}
          onChange={(event) => setGitlabOrigin(event.target.value)}
        />
        <TokenField
          label="GitLab personal access token"
          kept={gitlabKept}
          editing={editing === "gitlab"}
          value={gitlabToken}
          onEdit={(edit) => setEditing(edit ? "gitlab" : null)}
          onChange={setGitlabToken}
        />
        <Select
          aria-label="GitLab clone protocol"
          value={protocol}
          onChange={(event) => setProtocol(event.target.value as CloneProtocol)}
        >
          <option value="ssh">SSH</option>
          <option value="https">HTTPS</option>
        </Select>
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
      </fieldset>
      <fieldset>
        <legend>
          JIRA Server / Data Center{" "}
          <ConnectionState
            connected={jiraConnected(saved.jira)}
            origin={saved.jira?.origin}
          />
        </legend>
        <input
          aria-label="JIRA origin"
          placeholder="https://jira.example.com"
          value={jiraOrigin}
          onChange={(event) => setJiraOrigin(event.target.value)}
        />
        <TokenField
          label="JIRA personal access token"
          kept={jiraKept}
          editing={editing === "jira"}
          value={jiraToken}
          onEdit={(edit) => setEditing(edit ? "jira" : null)}
          onChange={setJiraToken}
        />
        <button
          type="button"
          disabled={busy || (!jiraToken && !jiraKept) || !jiraOrigin.trim()}
          onClick={() =>
            void run(
              () => taskJiraBackend.connect(jiraOrigin, jiraToken),
              "JIRA connected",
              setJiraSettings,
            )
          }
        >
          Connect JIRA
        </button>
        <label>
          <span>When agent work starts</span>
          <input
            aria-label="JIRA In Progress status"
            placeholder="Do not move in JIRA"
            value={jiraInProgress}
            onChange={(event) => setJiraInProgress(event.target.value)}
          />
        </label>
        <label>
          <span>When agent work is marked Done</span>
          <Select
            aria-label="JIRA Done action"
            value={jiraDoneAction}
            onChange={(event) =>
              setJiraDoneAction(
                event.target.value as JiraSettings["doneAction"],
              )
            }
          >
            <option value="none">Do not update JIRA</option>
            <option value="comment">Add the agent summary as a comment</option>
            <option value="worklog">
              Add a worklog with the agent summary
            </option>
          </Select>
        </label>
        {jiraDoneAction === "worklog" && (
          <input
            aria-label="JIRA worklog duration"
            placeholder="Duration, e.g. 1h 30m"
            value={jiraWorklogTime}
            onChange={(event) => setJiraWorklogTime(event.target.value)}
          />
        )}
        <button
          type="button"
          disabled={busy || !jiraKept}
          onClick={() =>
            void run(
              () =>
                taskJiraBackend.setWorkflow(
                  jiraInProgress.trim() || null,
                  jiraDoneAction,
                  jiraWorklogTime.trim() || null,
                ),
              "JIRA workflow settings saved",
              setJiraSettings,
            )
          }
        >
          Save JIRA Workflow
        </button>
      </fieldset>
      {status && <p role="status">{status}</p>}
    </div>
  );
}

/** Whether the saved connection holds: in the section's name, so it shows at a glance. */
function ConnectionState({
  connected,
  origin,
}: {
  connected: boolean;
  origin?: string | null | false;
}) {
  const on = connected && !!origin;
  return (
    <span
      className={`task-connection-state${on ? " connected" : ""}`}
      title={on ? `Connected to ${origin}` : undefined}
    >
      {on ? "✓ Connected" : "Not connected"}
    </span>
  );
}

/** A token field: dots while a token is kept and the user is not typing a new one. */
function TokenField({
  label,
  kept,
  editing,
  value,
  onEdit,
  onChange,
}: {
  label: string;
  kept: boolean;
  editing: boolean;
  value: string;
  onEdit: (editing: boolean) => void;
  onChange: (value: string) => void;
}) {
  const masked = kept && !editing && !value;
  return (
    <input
      aria-label={label}
      type="password"
      autoComplete="off"
      className={masked ? "task-token kept" : "task-token"}
      title={masked ? "Token saved. Click to enter a new one." : undefined}
      placeholder={
        kept ? "New token (empty: keep the saved one)" : "Personal access token"
      }
      value={masked ? MASK : value}
      onFocus={() => onEdit(true)}
      onBlur={() => !value && onEdit(false)}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** Rust keeps an origin without its trailing slash. */
function sameOrigin(saved: string | null, typed: string) {
  return !!saved && saved === typed.trim().replace(/\/+$/, "");
}
