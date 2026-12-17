import { lazy, Suspense, useEffect, useState } from "react";
import { Markdown } from "../../components/Markdown";
import { Menu, type MenuItem } from "../../components/Menu";
import { MaximizeIcon, MoreIcon } from "../../components/Icons";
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
export function PresenceDot({ session }: { session: AgentSession | null }) {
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

/** Where the session stands, and what comes next. */
function standing(session: AgentSession): [string, string] {
  const mr = mergeRequestOf(session);
  if (session.closing)
    return [
      "Writing the JIRA comment",
      "The session closes once the comment is sent.",
    ];
  switch (session.state) {
    case "needs_input":
      return ["Waiting for you", "The agent asks something in its terminal."];
    case "needs_approval":
      return ["Waiting for approval", "Allow or deny it below."];
    case "review":
      if (mergedRequest(session))
        return [`!${mr!.iid} is merged`, "Only Finish is left."];
      return [
        noChanges(session) ? "No changes in this turn" : "Ready for review",
        mr
          ? `Write in the terminal to ask for more, or merge !${mr.iid} and finish.`
          : "Write in the terminal to ask for more, or merge the branch and finish.",
      ];
    case "publish_failed":
      return [
        "Publish failed",
        "The work is in the task's clone, but not on GitLab.",
      ];
    case "failed":
      return ["Turn failed", "Continue, or write in the terminal."];
    case "cancelled":
      return ["Stopped", "Continue, or take the work to review as it is."];
    case "interrupted":
      return [
        "Interrupted",
        "The agent ended before its turn did. Continue, or take the work to review as it is.",
      ];
    case "closed":
      return [
        "Finished",
        session.cleanupRequired
          ? "The task's folder has changes and was kept."
          : "Move the task to To Do to start its work again.",
      ];
    default:
      return [
        "Working",
        "Goes to In Review when this turn ends. Write in the terminal at any time.",
      ];
  }
}

/** The session's line above its terminal: where it stands, what comes next, the one or two
 * actions of that state, and the rest in a menu. */
function SessionBar({
  session,
  busy,
  act,
  expanded,
  expand,
}: {
  session: AgentSession;
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<boolean>;
  expanded: boolean;
  expand: (expanded: boolean) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const id = session.taskId;
  const { state } = session;
  const active = isActive(session);
  const ended = state === "closed" || !!session.closing;
  const mr = mergeRequestOf(session);
  const local =
    session.workspace.mode === "local" ? session.workspace.workspace : null;
  const stopped = ["failed", "cancelled", "interrupted"].includes(state);
  const [title, next] = standing(session);
  const toReview = () => void act(() => taskAgentsBackend.toReview(id));
  const finish = () => void act(() => finishWork(session));

  const items: MenuItem[] = [];
  if (!ended) {
    if (active && session.terminal)
      items.push({ label: "End Turn and Review", action: toReview });
    if (stopped || state === "publish_failed")
      items.push({ label: "Finish…", action: finish });
    if (local)
      items.push(
        {
          label: "Open Repository in IDE",
          action: () => void act(() => windowBackend.open(local.repository)),
        },
        {
          label: "Open Worktree in IDE",
          action: () => void act(() => windowBackend.open(local.worktree)),
        },
      );
  }
  if (mr && !session.closing)
    items.push({
      label: "Read Merge Request Again",
      action: () => void act(() => taskAgentsBackend.refreshMergeRequest(id)),
    });
  if (!ended && !active) {
    if (items.length > 0) items.push("separator");
    items.push({
      label: "Discard Session…",
      action: () => {
        if (window.confirm(discardQuestion(session)))
          void act(async () => {
            await taskAgentsBackend.discard(id);
            await tasks.update(id, { status: "todo" });
          });
      },
    });
  }

  return (
    <header className="task-session-bar">
      <PresenceDot session={session} />
      <div className="task-session-text" role="status">
        <strong>{title}</strong>
        <span>{next}</span>
      </div>
      <span className="task-agent-actions">
        {mr?.url && (
          <button
            disabled={busy}
            className={`task-mr-open mr-${mr.state ?? "unknown"}`}
            aria-label={`Open merge request !${mr.iid}, ${mergeRequestLabel(mr.state)}`}
            title={`${mr.url}\n${mergeRequestLabel(mr.state)} on GitLab, as last read`}
            onClick={() =>
              void act(() => taskAgentsBackend.openMergeRequest(id))
            }
          >
            !{mr.iid} · {mergeRequestLabel(mr.state)}
          </button>
        )}
        {!ended && !session.terminal && (
          <button
            disabled={busy}
            title="Open the agent on this conversation again"
            onClick={() => void act(() => taskAgentsBackend.openTerminal(id))}
          >
            Open Terminal
          </button>
        )}
        {stopped && (
          <button
            disabled={busy}
            title="Commit what is done and move the task to In Review"
            onClick={toReview}
          >
            To Review
          </button>
        )}
        {active && (
          <button
            disabled={busy}
            title={
              session.closing
                ? "Close the session without the JIRA comment"
                : "End the agent and its terminal; Escape in the terminal only stops its turn"
            }
            onClick={() => void act(() => taskAgentsBackend.stop(id))}
          >
            Stop
          </button>
        )}
        {stopped && !mergedRequest(session) && (
          <button
            className="primary"
            disabled={busy}
            title="Tell the agent to go on with the task"
            onClick={() =>
              void act(() =>
                taskAgentsBackend.followUp(id, continueInstruction),
              )
            }
          >
            Continue
          </button>
        )}
        {state === "publish_failed" && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => void act(() => taskAgentsBackend.retryPublish(id))}
          >
            Retry Publish
          </button>
        )}
        {state === "review" && !session.closing && (
          <button
            className="primary"
            disabled={busy}
            title="Mark the task Done: pull its branch, write the JIRA comment if Tasks settings ask for one, then close the session"
            onClick={finish}
          >
            Finish
          </button>
        )}
        {items.length > 0 && (
          <button
            className="task-icon-button"
            disabled={busy}
            aria-label="More session actions"
            title="More"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setMenu({ x: box.left, y: box.bottom + 2 });
            }}
          >
            <MoreIcon />
          </button>
        )}
        {session.terminal && (
          <button
            className="task-icon-button"
            aria-label={expanded ? "Restore" : "Expand"}
            aria-pressed={expanded}
            title={
              expanded
                ? "Show the board again"
                : "Show the terminal over the whole board"
            }
            onClick={() => expand(!expanded)}
          >
            <MaximizeIcon />
          </button>
        )}
      </span>
      {menu && (
        <Menu
          label="Session actions"
          items={items}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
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
      <SessionBar
        session={session}
        busy={busy}
        act={act}
        expanded={expanded}
        expand={expand}
      />
      {session.publishError && session.state === "publish_failed" && (
        <p className="tasks-error">{session.publishError}</p>
      )}
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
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
    </section>
  );
}
