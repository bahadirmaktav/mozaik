import { lazy, Suspense, useEffect, useState } from "react";
import { Markdown } from "../../components/Markdown";
import { RefreshIcon } from "../../components/Icons";
import type { Task } from "../../services/tasks";
import {
  taskAgentsBackend,
  type AgentProvider,
  type AgentSession,
} from "../../services/taskAgents";
import { windowBackend } from "../../services/windows";
import { report } from "../contract/workspace";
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

/** Runs one agent action at a time and keeps its error for the view. */
export function useAgentAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(failureText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, act };
}

const presenceText: Record<Presence, string> = {
  working: "The agent is working",
  waiting: "The agent waits for you",
  open: "Session open",
  idle: "Session kept, its terminal is closed",
  failed: "The session needs a look",
};
/** A session's dot: it pulses while the agent works, is filled while its terminal is open and
 * a ring when only the conversation is kept. */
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

/** What discarding a session confirms: it and its folder go (Rust keeps a folder with
 * changes), and the work can start again from To Do. */
export function discardQuestion(session: AgentSession) {
  if (session.state === "closed")
    return "Move this finished task back to To Do? The record of its agent session is removed; its branch and merge request stay.";
  const kept =
    session.workspace.mode === "local"
      ? `The worktree is removed; branch ${session.workspace.workspace.branch} and its commits stay.`
      : session.workspace.workspace.mergeRequestUrl
        ? "The task's clone is removed; the merge request stays on GitLab."
        : "The task's clone is removed.";
  return `Discard this agent session and move the task back to To Do? ${kept} A folder with uncommitted or unpushed changes is kept, and the session stays.`;
}

/** Finish, or a move to Done, of a task with agent work (decision 047): never held back by
 * the merge request. Rust pulls the task branch, reads the merge request, moves the task to
 * Done, and either has the agent write the JIRA report (the session closes when it is sent)
 * or closes the session at once. Work whose turn never ended was not committed: asked first. */
export async function finishWork(session: AgentSession) {
  if (
    session.state !== "review" &&
    !window.confirm(
      "The agent's last turn was not committed or published. Mark the task Done anyway? A folder with changes is kept for you to clean up.",
    )
  )
    return;
  const result = await taskAgentsBackend.complete(session.taskId);
  if (result.warning) report(result.warning);
}

const activeStates = ["starting", "running", "needs_input", "needs_approval"];

/** The state and the buttons that act on the session's work. */
function AgentActions({
  session,
  task,
  busy,
  act,
  expanded,
  expand,
}: {
  session: AgentSession;
  task: Task;
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<boolean>;
  expanded: boolean;
  expand: (expanded: boolean) => void;
}) {
  const done = task.status === "done";
  const merged = mergedRequest(session);
  const stopped =
    !done && ["failed", "cancelled", "interrupted"].includes(session.state);
  const resumable = stopped && !merged;
  const mr = mergeRequestOf(session);
  const ended = done || session.state === "closed" || !!session.closing;
  const local =
    session.workspace.mode === "local" ? session.workspace.workspace : null;
  // Finish is the same as a move to Done: from In Review, whatever the merge request says.
  const finishable =
    task.status === "in_review" &&
    !session.closing &&
    !activeStates.includes(session.state) &&
    session.state !== "closed";
  return (
    <header>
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
      <span className="task-agent-actions">
        {mr && (
          <>
            <button
              type="button"
              className="task-mr-refresh"
              disabled={busy}
              aria-label="Read the merge request's state again"
              title="Read the merge request's state from GitLab again"
              onClick={() =>
                void act(() =>
                  taskAgentsBackend.refreshMergeRequest(session.taskId),
                )
              }
            >
              <RefreshIcon />
            </button>
            {mr.url && (
              <button
                disabled={busy}
                title={mr.url}
                onClick={() =>
                  void act(() =>
                    taskAgentsBackend.openMergeRequest(session.taskId),
                  )
                }
              >
                Open merge request
              </button>
            )}
          </>
        )}
        {session.state === "review" && !done && local && (
          <>
            {/* The task branch is merged in the project's own checkout. */}
            <button
              disabled={busy}
              title={`Merge ${local.branch} from this folder`}
              onClick={() =>
                void act(() => windowBackend.open(local.repository))
              }
            >
              Open in IDE
            </button>
            <button
              disabled={busy}
              title={local.worktree}
              onClick={() => void act(() => windowBackend.open(local.worktree))}
            >
              Open Worktree
            </button>
          </>
        )}
        {session.state === "publish_failed" && !done && (
          <button
            disabled={busy}
            onClick={() =>
              void act(() => taskAgentsBackend.retryPublish(session.taskId))
            }
          >
            Retry publish
          </button>
        )}
        {stopped && (
          <button
            disabled={busy}
            title="End this session and start the work again"
            onClick={() => {
              if (window.confirm(discardQuestion(session)))
                void act(async () => {
                  await taskAgentsBackend.discard(session.taskId);
                  await tasks.update(session.taskId, { status: "todo" });
                });
            }}
          >
            Cancel
          </button>
        )}
        {resumable && (
          <button
            disabled={busy}
            title="Tell the agent to go on with the task"
            onClick={() =>
              void act(() =>
                taskAgentsBackend.followUp(session.taskId, continueInstruction),
              )
            }
          >
            Continue
          </button>
        )}
        {!ended && !session.terminal && (
          <button
            disabled={busy}
            title="Open the agent on this conversation again"
            onClick={() =>
              void act(() => taskAgentsBackend.openTerminal(session.taskId))
            }
          >
            Open Terminal
          </button>
        )}
        {!ended &&
          (stopped ||
            (session.terminal && activeStates.includes(session.state))) && (
            <button
              disabled={busy}
              title="End the turn here: commit what is done and move the task to In Review"
              onClick={() =>
                void act(() => taskAgentsBackend.toReview(session.taskId))
              }
            >
              To Review
            </button>
          )}
        {activeStates.includes(session.state) && (
          <button
            disabled={busy}
            title="End the agent and its terminal; Escape in the terminal only stops its turn"
            onClick={() =>
              void act(() => taskAgentsBackend.stop(session.taskId))
            }
          >
            Stop agent
          </button>
        )}
        {finishable && (
          <button
            className="primary"
            disabled={busy}
            title="Mark the task Done: pull its branch, write the JIRA report if Tasks settings ask for one, then close the session"
            onClick={() => void act(() => finishWork(session))}
          >
            Finish
          </button>
        )}
        {session.terminal && (
          <button
            aria-pressed={expanded}
            title="Show the terminal over the whole board"
            onClick={() => expand(!expanded)}
          >
            {expanded ? "Restore" : "Expand"}
          </button>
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
  const { busy, error, act } = useAgentAction();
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
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
