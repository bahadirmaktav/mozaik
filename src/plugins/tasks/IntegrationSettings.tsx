import { useEffect, useState } from "react";
import {
  taskGitlabBackend,
  type CloneProtocol,
} from "../../services/taskGitlab";
import {
  taskJiraBackend,
  type JiraSettings,
  type JiraStatus,
} from "../../services/taskJira";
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
  const jiraOn = jiraConnected(saved.jira);
  const jiraServer = jiraOn ? saved.jira?.origin : null;
  // JIRA's statuses are read when this section shows a connected JIRA (or a new connection).
  const [statuses, setStatuses] = useState<JiraStatus[] | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  useEffect(() => {
    setStatuses(null);
    setStatusError(null);
    if (!jiraServer) return;
    let current = true;
    taskJiraBackend
      .statuses()
      .then((list) => current && setStatuses(list))
      .catch((error) => current && setStatusError(cleanError(error)));
    return () => {
      current = false;
    };
  }, [jiraServer]);
  // A saved name is matched as JIRA matches it (case ignored); one JIRA no longer lists
  // (or before the list is read) stays offered as it was saved.
  const startStatus =
    statuses?.find(
      (status) => status.name.toLowerCase() === jiraInProgress.toLowerCase(),
    )?.name ?? jiraInProgress;
  const savedStatusMissing =
    !!jiraInProgress &&
    !statuses?.some((status) => status.name === startStatus);
  const statusGroups = groupStatuses(statuses ?? []);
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
      setStatus(cleanError(error));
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
      <fieldset className="task-jira-settings">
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
        <div
          className="task-jira-workflow"
          role="group"
          aria-labelledby="task-jira-workflow-title"
        >
          <h4 id="task-jira-workflow-title">Agent workflow</h4>
          <p className="task-jira-hint">
            {jiraOn
              ? "Applies to JIRA tasks. JIRA is changed only when an agent starts work or you mark its task Done."
              : "Connect JIRA to choose what agent work changes there."}
          </p>
          <label htmlFor="task-jira-start">When agent work starts</label>
          <div>
            <Select
              id="task-jira-start"
              disabled={!jiraOn}
              value={startStatus}
              onChange={(event) => setJiraInProgress(event.target.value)}
            >
              <option value="">Leave the issue's status</option>
              {savedStatusMissing && (
                <option value={jiraInProgress}>Move to {jiraInProgress}</option>
              )}
              {statusGroups.map(([group, list]) => (
                <optgroup key={group} label={group}>
                  {list.map((status) => (
                    <option key={status.name} value={status.name}>
                      Move to {status.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
            <p className="task-jira-hint">
              {statusError
                ? `JIRA's statuses could not be read: ${statusError}`
                : jiraOn && statuses === null
                  ? "Reading JIRA's statuses…"
                  : "Moved through the transition the issue's workflow offers to that status."}
            </p>
          </div>
          <label htmlFor="task-jira-done">When the task is marked Done</label>
          <div>
            <Select
              id="task-jira-done"
              disabled={!jiraOn}
              value={jiraDoneAction}
              onChange={(event) =>
                setJiraDoneAction(
                  event.target.value as JiraSettings["doneAction"],
                )
              }
            >
              <option value="none">Do not update JIRA</option>
              <option value="comment">
                Add the agent's summary as a comment
              </option>
              <option value="worklog">Log work with the agent's summary</option>
            </Select>
          </div>
          {jiraDoneAction === "worklog" && (
            <>
              <label htmlFor="task-jira-worklog">Time to log</label>
              <div>
                <input
                  id="task-jira-worklog"
                  disabled={!jiraOn}
                  placeholder="1h 30m"
                  value={jiraWorklogTime}
                  onChange={(event) => setJiraWorklogTime(event.target.value)}
                />
                <p className="task-jira-hint">
                  JIRA's duration format: weeks, days, hours and minutes, such
                  as 2h or 1d 4h.
                </p>
              </div>
            </>
          )}
          <button
            type="button"
            disabled={busy || !jiraOn}
            onClick={() =>
              void run(
                () =>
                  taskJiraBackend.setWorkflow(
                    jiraInProgress.trim() || null,
                    jiraDoneAction,
                    jiraWorklogTime.trim() || null,
                  ),
                "JIRA workflow saved",
                setJiraSettings,
              )
            }
          >
            Save Workflow
          </button>
        </div>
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

const STATUS_GROUPS: [category: string, label: string][] = [
  ["indeterminate", "In progress"],
  ["new", "To do"],
  ["done", "Done"],
];

/** The statuses under their JIRA category, in Rust's order; unknown categories last. */
function groupStatuses(statuses: JiraStatus[]): [string, JiraStatus[]][] {
  const known = new Set(STATUS_GROUPS.map(([category]) => category));
  const groups: [string, JiraStatus[]][] = STATUS_GROUPS.map(
    ([category, label]) => [
      label,
      statuses.filter((status) => status.category === category),
    ],
  );
  groups.push([
    "Other",
    statuses.filter((status) => !known.has(status.category)),
  ]);
  return groups.filter(([, list]) => list.length > 0);
}

function cleanError(error: unknown) {
  return String(error)
    .replace(/^Error: /, "")
    .replace(/\btauri\b/gi, "Mozaik");
}

/** Rust keeps an origin without its trailing slash. */
function sameOrigin(saved: string | null, typed: string) {
  return !!saved && saved === typed.trim().replace(/\/+$/, "");
}
