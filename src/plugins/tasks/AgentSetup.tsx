import { Markdown } from "../../components/Markdown";
import { Select } from "./Select";
import { providerNames, useAgentAction } from "./SessionView";
import { plainPath } from "../../lib/paths";
import {
  taskSchedulesBackend,
  type AgentSchedule,
  type AgentSession,
} from "../../services/taskAgents";
import { scheduleTime } from "./parts";
import { cancelledScheduleStarts } from "./StartWorkForm";

/** Start work's form once the work started: the same fields with what they were, locked. */
export function AgentSetup({ session }: { session: AgentSession }) {
  const { start, workspace: place } = session;
  const picked = (value: string | null | undefined) =>
    start ? value || "Default" : "Not recorded";
  const locked = (name: string, value: string) => (
    <label>
      <span>{name}</span>
      <input disabled value={value} title={value} />
    </label>
  );
  const choice = (name: string, value: string) => (
    <label>
      <span>{name}</span>
      <Select disabled value={value}>
        <option value={value}>{value}</option>
      </Select>
    </label>
  );
  return (
    <div className="task-start-form" role="region" aria-label="Agent settings">
      {choice(
        "Workspace",
        {
          local: "Local Repository",
          remote: "Remote Repository",
          folder: "No Repository",
        }[place.mode],
      )}
      <div className="task-start-row">
        {choice("Agent", providerNames[session.provider])}
        {choice("Model", picked(start?.model))}
        {choice("Effort", picked(start?.effort))}
      </div>
      {start?.profile && choice("Claude profile", start.profile)}
      {place.mode === "local" ? (
        <>
          {locked("Repository", plainPath(place.workspace.repository))}
          <div className="task-start-row pair">
            {choice("Base branch", place.workspace.baseRef)}
            {locked("Branch", place.workspace.branch)}
          </div>
        </>
      ) : place.mode === "folder" ? (
        locked("Folder", plainPath(place.workspace.folder))
      ) : (
        <>
          {locked(
            "Project",
            `${place.workspace.gitlabOrigin} · ${place.workspace.projectId}`,
          )}
          {choice("Target branch", place.workspace.targetBranch)}
          {locked("Source branch", place.workspace.sourceBranch)}
        </>
      )}
      <div className="task-start-field">
        <span>Additional prompt</span>
        <div className="task-description-box">
          <Markdown
            source={start?.extraPrompt ?? ""}
            className="task-preview"
            label="Additional prompt"
            empty={start ? "Nothing added" : "Not recorded"}
          />
        </div>
      </div>
    </div>
  );
}

export const scheduleInputTime = (at: number) => {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
};

/** A Start work waiting for its time (or one whose start failed), in place of the form. */
export function ScheduledStart({ schedule }: { schedule: AgentSchedule }) {
  const { busy, act } = useAgentAction();
  const { start } = schedule;
  const request = start.request;
  return (
    <div className="task-schedule" role="region" aria-label="Scheduled start">
      <header>
        <strong>
          {schedule.error ? "Scheduled start failed" : "Scheduled"}
        </strong>
        <span className="muted">{scheduleTime(schedule.at)}</span>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            cancelledScheduleStarts.set(schedule.taskId, {
              at: schedule.at,
              start: schedule.start,
            });
            void act(() => taskSchedulesBackend.cancel(schedule.taskId)).then(
              (cancelled) => {
                if (!cancelled) cancelledScheduleStarts.delete(schedule.taskId);
              },
            );
          }}
        >
          {schedule.error ? "Dismiss" : "Cancel Schedule"}
        </button>
      </header>
      <dl>
        <dt>Agent</dt>
        <dd>
          {providerNames[request.provider]}
          {request.model ? ` · ${request.model}` : ""}
          {request.effort ? ` · ${request.effort}` : ""}
          {request.profile ? ` · ${request.profile}` : ""}
        </dd>
        {start.mode === "local" ? (
          <>
            <dt>Repository</dt>
            <dd>{plainPath(start.request.repository)}</dd>
            <dt>Branch</dt>
            <dd>
              {start.request.existingBranch
                ? start.request.branch
                : `${start.request.branch} from ${start.request.baseRef}`}
            </dd>
          </>
        ) : start.mode === "folder" ? (
          <>
            <dt>Workspace</dt>
            <dd>No Repository</dd>
          </>
        ) : (
          <>
            <dt>Branches</dt>
            <dd>
              {start.request.sourceBranch} → {start.request.targetBranch}
            </dd>
          </>
        )}
      </dl>
      {schedule.error && (
        <p className="tasks-error" role="alert">
          {schedule.error}
        </p>
      )}
      {!schedule.error && (
        <p className="muted">
          It starts at that time while Mozaik runs, or when Mozaik next starts.
          Cancel it to change the time or the settings.
        </p>
      )}
    </div>
  );
}
