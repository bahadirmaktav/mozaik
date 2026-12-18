import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Markdown } from "../../components/Markdown";
import {
  CheckIcon,
  CloseIcon,
  CodeIcon,
  ContinueIcon,
  ShrinkIcon,
  FolderIcon,
  LinkIcon,
  ExpandIcon,
  RefreshIcon,
  RestartIcon,
  ReviewIcon,
  StopIcon,
  TerminalIcon,
} from "../../components/Icons";
import type { Task } from "../../services/tasks";
import {
  taskAgentsBackend,
  type AgentProvider,
  type AgentSession,
} from "../../services/taskAgents";
import { windowBackend } from "../../services/windows";
import { confirmAction, report } from "../contract/workspace";
import {
  agentStateLabel,
  isActive,
  mergedRequest,
  mergeRequestOf,
  presenceOf,
  useAgentSession,
  type Presence,
} from "./agentSessions";
import { showTerminal } from "./agentTerminals";
import { tasks } from "./store";

const TerminalView = lazy(() => import("../../terminal-core/Terminal"));

export const failureText = (failure: unknown) =>
  String(failure)
    .replace(/^Error: /, "")
    .replace(/\btauri\b/gi, "Mozaik");

export const providerNames: Record<AgentProvider, string> = {
  codex: "Codex",
  claude: "Claude",
  opencode: "OpenCode",
};

/** GitLab's merge request states as the card and the details name them. */
const mergeRequestStates: Record<string, string> = {
  opened: "Open",
  merged: "Merged",
  closed: "Closed",
  locked: "Locked",
};
export const mergeRequestLabel = (state: string | null) =>
  state ? (mergeRequestStates[state] ?? state) : "Unknown";

/** Runs one agent action at a time; a failure is the window's notice. */
export function useAgentAction() {
  const [busy, setBusy] = useState(false);
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      return true;
    } catch (failure) {
      report(failureText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, act };
}

const presenceText: Record<Presence, string> = {
  working: "The agent is working",
  waiting: "The agent waits for you",
  open: "Session open",
  idle: "Session kept, its terminal is closed",
  failed: "The session needs a look",
};
/** A session's dot: it blinks while the agent works, is green while its terminal is open and
 * gray when only the conversation is kept. */
function PresenceDot({ session }: { session: AgentSession | null }) {
  const presence = presenceOf(session);
  return (
    presence && (
      <span
        className={`task-dot presence-${presence}`}
        aria-hidden="true"
        title={`${providerNames[session!.provider]}: ${presenceText[presence]}`}
      />
    )
  );
}
export const agentDotId = (taskId: string) => `task-agent-${taskId}`;
/** The dot on a card, with its words for the card's button (`aria-describedby`). */
export function AgentDot({ taskId }: { taskId: string }) {
  const session = useAgentSession(taskId);
  const presence = presenceOf(session);
  return (
    presence && (
      <>
        <PresenceDot session={session} />
        <span id={agentDotId(taskId)} className="visually-hidden">
          {presenceText[presence]} · {agentStateLabel(session!.state)}
        </span>
      </>
    )
  );
}

/** A turn that changed nothing says so in its system message (local and remote). */
const noChanges = (session: AgentSession) =>
  session.state === "review" &&
  session.messages.some((message) =>
    /without (repository|uncommitted) changes/.test(message.text),
  );

/** What Continue asks of a stopped, failed or interrupted agent. */
const continueInstruction = "Continue where you stopped and finish the task.";

/** Asks before a session goes and its task is in To Do again (Cancel, or the card moved
 * there): nothing the agent wrote is lost (`task_agent_cancel`). */
export function askDiscard(session: AgentSession) {
  if (session.state === "closed")
    return confirmAction(
      "Move back to To Do",
      "The record of this task's agent session is removed; its branch and merge request stay.",
      "Move to To Do",
    );
  const kept =
    session.workspace.mode === "local"
      ? `Unfinished changes are committed to ${session.workspace.workspace.branch}, then the worktree is removed.`
      : session.workspace.mode === "folder"
        ? "The files in the task's folder are kept aside."
        : `The task's clone is removed, or kept aside if it has work that was not pushed.${
            session.workspace.workspace.mergeRequestUrl
              ? " The merge request stays on GitLab."
              : ""
          }`;
  return confirmAction(
    "Cancel the agent's work",
    `The agent stops, its session closes and the task goes back to To Do. ${kept}`,
    "Move to To Do",
  );
}

/** Finish, or a move to Done, of a task with agent work (decision 047): never held back by
 * the merge request. Rust pulls the task branch, reads the merge request, moves the task to
 * Done, and either has the agent write the JIRA report (the session closes when it is sent)
 * or closes the session at once. Work whose turn never ended was not committed: asked first. */
export async function finishWork(session: AgentSession) {
  if (
    session.state !== "review" &&
    !(await confirmAction(
      "Finish without a published turn",
      "The agent's last turn was not committed or published. A folder with changes is kept for you to clean up.",
      "Mark Done",
    ))
  )
    return;
  const result = await taskAgentsBackend.complete(session.taskId);
  if (result.warning) report(result.warning);
}

const activeStates = ["starting", "running", "needs_input", "needs_approval"];

/** A session's action as an icon; its name and what it does show on hover. */
function IconAction({
  label,
  title = label,
  icon,
  primary,
  danger,
  pressed,
  disabled,
  onClick,
}: {
  label: string;
  title?: string;
  icon: ReactNode;
  primary?: boolean;
  danger?: boolean;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`task-icon-action${primary ? " primary" : ""}${danger ? " danger" : ""}`}
      aria-label={label}
      aria-pressed={pressed}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
    </button>
  );
}

/** The state and the buttons that act on the session's work. */
function AgentActions({
  session,
  task,
  busy,
  act,
  expanded,
  expand,
  terminal,
  note,
}: {
  session: AgentSession;
  task: Task;
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<boolean>;
  expanded: boolean;
  expand: (expanded: boolean) => void;
  terminal: boolean;
  /** The newest step or note, beside an open terminal. */
  note?: string;
}) {
  const done = task.status === "done";
  const merged = mergedRequest(session);
  const working = !session.closing && activeStates.includes(session.state);
  const stopped =
    !done && ["failed", "cancelled", "interrupted"].includes(session.state);
  const resumable = stopped && !merged;
  const mr = mergeRequestOf(session);
  const ended = done || session.state === "closed" || !!session.closing;
  const local =
    session.workspace.mode === "local" ? session.workspace.workspace : null;
  const folder =
    session.workspace.mode === "folder"
      ? session.workspace.workspace.folder
      : null;
  // Finish is the same as a move to Done: from In Review, whatever the merge request says.
  const finishable =
    task.status === "in_review" &&
    !session.closing &&
    !activeStates.includes(session.state) &&
    session.state !== "closed";
  return (
    <header className={terminal ? "with-terminal" : undefined}>
      <strong>{session.provider}</strong>
      <span
        className={`task-agent-state state-${session.closing ? "running" : session.state}`}
      >
        {session.closing
          ? "Writing JIRA Comment"
          : agentStateLabel(session.state)}
        {noChanges(session) ? " · No changes" : ""}
      </span>
      {session.cleanupRequired && (
        <span className="task-agent-state state-needs_approval">
          Cleanup Required
        </span>
      )}
      {mr && (
        <span
          className={`task-mr-state mr-${mr.state ?? "unknown"}`}
          title={`Merge request !${mr.iid}: ${mergeRequestLabel(mr.state)} on GitLab, as last read`}
        >
          MR !{mr.iid} · {mergeRequestLabel(mr.state)}
        </span>
      )}
      {/* One line, opened over the terminal: it never takes the terminal's room. */}
      {terminal && note && (
        <div className="task-agent-note" role="status">
          <details>
            <summary title="Show the whole message">{note}</summary>
            <p>{note}</p>
          </details>
        </div>
      )}
      <span className="task-agent-actions">
        {mr && (
          <>
            <IconAction
              label="Read the merge request's state again"
              title="Read the merge request's state from GitLab again"
              icon={<RefreshIcon />}
              disabled={busy}
              onClick={() =>
                void act(() =>
                  taskAgentsBackend.refreshMergeRequest(session.taskId),
                )
              }
            />
            {mr.url && (
              <IconAction
                label="Open merge request"
                title={`Open merge request: ${mr.url}`}
                icon={<LinkIcon />}
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    taskAgentsBackend.openMergeRequest(session.taskId),
                  )
                }
              />
            )}
          </>
        )}
        {session.state === "review" && !done && local && (
          <>
            {/* The task branch is merged in the project's own checkout. */}
            <IconAction
              label="Open in IDE"
              title={`Open in IDE: merge ${local.branch} from this folder`}
              icon={<CodeIcon />}
              disabled={busy}
              onClick={() =>
                void act(() => windowBackend.open(local.repository))
              }
            />
            <IconAction
              label="Open Worktree"
              title={`Open Worktree: ${local.worktree}`}
              icon={<FolderIcon />}
              disabled={busy}
              onClick={() => void act(() => windowBackend.open(local.worktree))}
            />
          </>
        )}
        {folder && session.state === "review" && !done && (
          <IconAction
            label="Open Folder in IDE"
            title={`Open Folder in IDE: ${folder}`}
            icon={<FolderIcon />}
            disabled={busy}
            onClick={() => void act(() => windowBackend.open(folder))}
          />
        )}
        {session.state === "publish_failed" && !done && (
          <IconAction
            label="Retry publish"
            icon={<RestartIcon />}
            disabled={busy}
            onClick={() =>
              void act(() => taskAgentsBackend.retryPublish(session.taskId))
            }
          />
        )}
        {resumable && (
          <IconAction
            label="Continue"
            title="Continue: tell the agent to go on with the task"
            icon={<ContinueIcon />}
            disabled={busy}
            onClick={() =>
              void act(() =>
                taskAgentsBackend.followUp(session.taskId, continueInstruction),
              )
            }
          />
        )}
        {!ended && !session.terminal && (
          <IconAction
            label="Open Terminal"
            title="Open Terminal: the agent on this conversation again"
            icon={<TerminalIcon />}
            disabled={busy}
            onClick={() =>
              void act(() => taskAgentsBackend.openTerminal(session.taskId))
            }
          />
        )}
        {!ended && (stopped || (session.terminal && working)) && (
          <IconAction
            label="To Review"
            title="To Review: end the turn here, commit what is done and move the task to In Review"
            icon={<ReviewIcon />}
            disabled={busy}
            onClick={() =>
              void act(() => taskAgentsBackend.toReview(session.taskId))
            }
          />
        )}
        {working && (
          <IconAction
            label="Stop agent"
            title="Stop agent: end it and its terminal but keep the session; Escape in the terminal only stops its turn"
            icon={<StopIcon />}
            disabled={busy}
            onClick={() =>
              void act(() => taskAgentsBackend.stop(session.taskId))
            }
          />
        )}
        {!ended && (stopped || working) && (
          <IconAction
            label="Cancel"
            title="Cancel: stop the work, close the session and move the task back to To Do"
            icon={<CloseIcon />}
            danger
            disabled={busy}
            onClick={() =>
              void act(async () => {
                if (await askDiscard(session))
                  await tasks.cancelWork(session.taskId);
              })
            }
          />
        )}
        {finishable && (
          <IconAction
            label="Finish"
            title="Finish: mark the task Done, pull its branch, write the JIRA report if Tasks settings ask for one, then close the session"
            icon={<CheckIcon />}
            primary
            disabled={busy}
            onClick={() => void act(() => finishWork(session))}
          />
        )}
        {session.terminal && (
          <IconAction
            label={expanded ? "Restore" : "Expand"}
            title={
              expanded
                ? "Restore the details beside the board"
                : "Expand: show the terminal over the whole board"
            }
            icon={expanded ? <ShrinkIcon /> : <ExpandIcon />}
            pressed={expanded}
            onClick={() => expand(!expanded)}
          />
        )}
      </span>
    </header>
  );
}

/** The task's agent in its details: its own interface in a terminal (decision 048), written
 * to as in any terminal. While Mozaik runs the agent without one (the JIRA report), and once
 * it is closed, the agent's last message shows instead. */
export function AgentWork({
  session,
  task,
  shown,
  expanded,
  expand,
}: {
  session: AgentSession;
  task: Task;
  shown: boolean;
  expanded: boolean;
  expand: (expanded: boolean) => void;
}) {
  const working = session.state === "running" || session.state === "starting";
  const { busy, act } = useAgentAction();
  const [terminal, setTerminal] = useState<string | null>(null);
  useEffect(
    () =>
      setTerminal(
        session.closing || session.state === "closed"
          ? null
          : showTerminal(session.taskId, session.terminal ?? null),
      ),
    [session.taskId, session.terminal, session.closing, session.state],
  );
  // The merge request's state is read again as the details open (a merge on GitLab shows).
  useEffect(() => {
    if (task.status !== "done" && mergeRequestOf(session) && !isActive(session))
      void taskAgentsBackend
        .refreshMergeRequest(session.taskId)
        .catch(() => {});
  }, [session.taskId]);
  // The agent's last message stays; under it only the newest step or note after it.
  const newest = [...session.messages].reverse();
  const agentAt = newest.findIndex((message) => message.role === "agent");
  const lastAgent = agentAt < 0 ? undefined : newest[agentAt];
  const after = (agentAt < 0 ? newest : newest.slice(0, agentAt)).find(
    (message) => message.role === "step" || message.role === "system",
  );
  return (
    <section className="task-agent-work" aria-label="Agent work">
      <AgentActions
        session={session}
        task={task}
        busy={busy}
        act={act}
        expanded={expanded}
        expand={expand}
        terminal={!!terminal}
        note={after?.text}
      />
      {terminal && shown && (
        <div
          className="task-agent-terminal"
          role="group"
          aria-label="Agent terminal"
        >
          <Suspense fallback={null}>
            <TerminalView key={terminal} instanceId={terminal} focused />
          </Suspense>
        </div>
      )}
      <div className="task-agent-output" role="status" aria-live="polite">
        {!terminal && lastAgent && (
          <div className="task-agent-message role-agent">
            <Markdown
              source={lastAgent.text}
              className="task-preview"
              label="Agent message"
              empty=""
            />
          </div>
        )}
        {working && !terminal ? (
          <p className="task-agent-message role-working">
            {session.activity
              ? `${session.activity}…`
              : after?.role === "step"
                ? `${after.text}…`
                : "The agent is working…"}
          </p>
        ) : (
          !terminal &&
          after && (
            <p className={`task-agent-message role-${after.role}`}>
              {after.text}
            </p>
          )
        )}
        {session.approvals
          .filter((approval) => approval.decision === "pending")
          .map((approval) => (
            <div className="task-agent-approval" key={approval.id}>
              <span>{approval.description}</span>
              {([false, true] as const).map((allow) => (
                <button
                  key={String(allow)}
                  disabled={busy}
                  onClick={() =>
                    void act(() =>
                      taskAgentsBackend.resolveApproval(
                        session.taskId,
                        approval.id,
                        allow,
                      ),
                    )
                  }
                >
                  {allow ? "Allow once" : "Deny"}
                </button>
              ))}
            </div>
          ))}
      </div>
      {session.publishError && session.state === "publish_failed" && (
        <p className="tasks-error">{session.publishError}</p>
      )}
    </section>
  );
}
