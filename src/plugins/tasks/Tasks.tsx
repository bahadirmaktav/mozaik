import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import type { ViewProps } from "../contract";
import { matches } from "../../workspace/keybindings";
import { useCommands } from "../../workspace/commands";
import { Dialog } from "../../components/Dialog";
import { NamePrompt } from "../../components/NamePrompt";
import { Menu, type MenuItem } from "../../components/Menu";
import { ChevronIcon, CloseIcon, GripIcon } from "../../components/Icons";
import {
  ALL,
  INBOX,
  priorities,
  priorityLabel,
  statuses,
  statusLabel,
  type Status,
  type Task,
  type TaskList,
  type TasksDocument,
} from "../../services/tasks";
import {
  anchors,
  groups,
  listColor,
  listName,
  selectedList,
  step,
} from "./model";
import { Markdown } from "../../components/Markdown";
import {
  agentSessionFor,
  agentStateLabel,
  useAgentAttention,
  useAgentSession,
} from "./agentSessions";
import { browseFolder, pick } from "../contract/workspace";
import { baseName, plainPath } from "../../lib/paths";
import { windowBackend } from "../../services/windows";
import {
  taskAgentsBackend,
  type AgentModel,
  type AgentProvider,
  type AgentSession,
  type LocalBranches,
} from "../../services/taskAgents";
import {
  taskGitlabBackend,
  type GitLabProject,
} from "../../services/taskGitlab";
import {
  gitlabConnected,
  jiraConnected,
  useIntegrations,
} from "./integrations";
import { taskJiraBackend, type JiraTransition } from "../../services/taskJira";
/** A list's color for its label or dot. */
const tint = (color: string) => ({ "--list-color": color }) as CSSProperties;
import {
  commit,
  current,
  discardDraft,
  draftOf,
  navigate,
  refresh,
  setDraft,
  tasks,
  toggleSection,
  useTasks,
  type TasksView,
} from "./store";

type Prompt =
  | { kind: "new-list" }
  | { kind: "manage" }
  | { kind: "delete-task"; task: Task }
  | { kind: "clear-done"; tasks: Task[]; where: string }
  | null;
type DropTarget = { status: Status; index: number };
interface Drag {
  id: string;
  from: Status;
  pointer: number;
  x: number;
  y: number;
  /** Where the row was grabbed, so the card keeps that point under the pointer. */
  dx: number;
  dy: number;
  width: number;
  /** The card's height, kept free where it would drop. */
  height: number;
  started: boolean;
  target: DropTarget | null;
  /** Removes the window listeners that follow the pointer. */
  stop: () => void;
}

const jiraOwned = "From JIRA · read-only, updated on import";
/** Where a task comes from: imported from JIRA or created in Mozaik. */
const sourceLabel = (task: Task) =>
  task.jira ? `JIRA ${task.jira.key}` : "Local";

export default function TasksPanel({ instanceId, focused }: ViewProps) {
  const {
    document: doc,
    loading,
    loadError,
    error,
    view,
  } = useTasks(instanceId);
  const root = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState<Prompt>(null);
  const opener = useRef<Element | null>(null);
  // New Task from the palette: the list screen opens its quick add once it is shown.
  const pendingAdd = useRef(false);
  const [addRequest, setAddRequest] = useState(0);
  // Pressing the open card again closes its panel (TaskDetail slides it out).
  const [closeRequest, setCloseRequest] = useState(0);
  const commands = useCommands("Tasks", instanceId, focused);

  function focusDefault() {
    const target =
      root.current?.querySelector<HTMLElement>("[data-autofocus]") ??
      root.current;
    target?.focus();
  }
  useEffect(() => {
    if (focused && !root.current?.contains(document.activeElement))
      focusDefault();
  }, [focused]);
  function ask(next: Prompt) {
    opener.current = document.activeElement;
    setPrompt(next);
  }
  function closePrompt() {
    setPrompt(null);
    // Return focus after the dialog has closed and the screen has settled.
    setTimeout(() => {
      const previous = opener.current as HTMLElement | null;
      if (previous?.isConnected && root.current?.contains(previous))
        previous.focus();
      else focusDefault();
    });
  }

  commands.current = doc
    ? [
        {
          label: "New Task",
          action: () => {
            pendingAdd.current = true;
            navigate(instanceId, { kind: "list" });
            setAddRequest((n) => n + 1);
          },
        },
        { label: "New List…", action: () => ask({ kind: "new-list" }) },
        { label: "Manage Lists…", action: () => ask({ kind: "manage" }) },
        { label: "Clear Done Tasks…", action: () => askClearDone(doc, ask) },
      ]
    : [];
  const focusRow = (id: string) =>
    requestAnimationFrame(() =>
      root.current
        ?.querySelector<HTMLElement>(
          `[data-task="${CSS.escape(id)}"] .task-open`,
        )
        ?.focus(),
    );
  if (!view) return null;
  if (!doc)
    return (
      <div className="tasks" ref={root} tabIndex={-1}>
        <div className="tasks-state">
          {loadError ? (
            <>
              <p role="alert">{loadError}</p>
              <button onClick={() => void refresh()}>Try again</button>
            </>
          ) : (
            <p className="muted">{loading ? "Loading tasks…" : ""}</p>
          )}
        </div>
      </div>
    );
  const task =
    view.screen.kind === "task"
      ? doc.tasks.find(
          (t) => view.screen.kind === "task" && t.id === view.screen.id,
        )
      : undefined;
  return (
    <div className="tasks" ref={root} tabIndex={-1}>
      {loadError && (
        <div className="tasks-notice" role="alert">
          <span>{loadError}</span>
          <button onClick={() => void refresh()}>Retry</button>
        </div>
      )}
      {error && (
        <div className="tasks-notice" role="alert">
          <span>{error}</span>
          <button aria-label="Dismiss message" onClick={tasks.dismissError}>
            ×
          </button>
        </div>
      )}
      <ListScreen
        doc={doc}
        view={view}
        instanceId={instanceId}
        root={root}
        openId={task?.id ?? null}
        open={(id) => {
          // Another card replaces the shown one once its edits are saved.
          if (task?.id === id) setCloseRequest((n) => n + 1);
          else if (task)
            void saveDrafts(task.id).then(
              (saved) => saved && navigate(instanceId, { kind: "task", id }),
            );
          else navigate(instanceId, { kind: "task", id });
        }}
        ask={ask}
        pendingAdd={pendingAdd}
        addRequest={addRequest}
      />
      {task && (
        // The card's details slide in from the right over the board, as in JIRA.
        <TaskDetail
          key={task.id}
          doc={doc}
          task={task}
          closeRequest={closeRequest}
          back={() => {
            navigate(instanceId, { kind: "list" });
            focusRow(task.id);
          }}
          remove={() => ask({ kind: "delete-task", task })}
        />
      )}
      {prompt?.kind === "new-list" && (
        <NewListDialog
          onClose={closePrompt}
          onCreated={() => {
            // Show the new list right away; the panel focus returns to the picker.
            opener.current = null;
          }}
        />
      )}
      {prompt?.kind === "manage" && (
        <ManageLists doc={doc} onClose={closePrompt} />
      )}
      {prompt?.kind === "clear-done" && (
        <ClearDoneDialog
          tasks={prompt.tasks}
          where={prompt.where}
          onClose={closePrompt}
        />
      )}
      {prompt?.kind === "delete-task" && (
        <Dialog title="Delete task" onCancel={closePrompt}>
          <p>
            “{prompt.task.title}” will be deleted permanently. This cannot be
            undone.
          </p>
          {agentSessionFor(prompt.task.id) && (
            <p>
              Its agent work goes too: the agent stops and its worktree or clone
              is removed (the branch stays). A folder with uncommitted or
              unpushed changes keeps the task.
            </p>
          )}
          <div className="dialog-actions">
            <button data-autofocus onClick={closePrompt}>
              Cancel
            </button>
            <button
              className="danger"
              onClick={() => {
                const id = prompt.task.id;
                closePrompt();
                void tasks.remove(id);
              }}
            >
              Delete
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** Clear Done asks first, for the Done tasks of the shown list (or of all lists). */
function askClearDone(doc: TasksDocument, ask: (prompt: Prompt) => void) {
  const list = selectedList(doc);
  const done = groups(doc, list).done;
  if (done.length === 0) return;
  ask({
    kind: "clear-done",
    tasks: done,
    where: list === ALL ? "all lists" : `“${listName(doc, list)}”`,
  });
}

function ClearDoneDialog({
  tasks: done,
  where,
  onClose,
}: {
  tasks: Task[];
  where: string;
  onClose: () => void;
}) {
  const fromJira = done.filter((t) => t.jira).length;
  const withAgents = done.filter((t) => agentSessionFor(t.id)).length;
  const count = done.length === 1 ? "1 Done task" : `${done.length} Done tasks`;
  return (
    <Dialog title="Clear Done tasks" onCancel={onClose}>
      <p>
        {count} in {where} will be deleted permanently. This cannot be undone.
      </p>
      {fromJira > 0 && (
        <p>
          {fromJira === done.length ? "They are" : `${fromJira} of them are`}{" "}
          from JIRA: only Mozaik's copy goes, JIRA is not changed.
        </p>
      )}
      {withAgents > 0 && (
        <p>
          Their agent work goes too: the worktree or clone is removed (the
          branch stays). A folder with uncommitted or unpushed changes keeps its
          task.
        </p>
      )}
      <div className="dialog-actions">
        <button data-autofocus onClick={onClose}>
          Cancel
        </button>
        <button
          className="danger"
          onClick={() => {
            const ids = done.map((t) => t.id);
            onClose();
            void tasks.clearDone(ids);
          }}
        >
          Delete
        </button>
      </div>
    </Dialog>
  );
}

function ListScreen({
  doc,
  view,
  instanceId,
  root,
  openId,
  open,
  ask,
  pendingAdd,
  addRequest,
}: {
  doc: TasksDocument;
  view: TasksView;
  instanceId: string;
  root: RefObject<HTMLDivElement | null>;
  openId: string | null;
  open: (id: string) => void;
  ask: (prompt: Prompt) => void;
  pendingAdd: RefObject<boolean>;
  addRequest: number;
}) {
  const attention = useAgentAttention();
  const list = selectedList(doc);
  const grouped = useMemo(() => groups(doc, list), [doc, list]);
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const [adding, setAdding] = useState<Status | null>(null);
  const drag = useRef<Drag | null>(null);
  const [dragView, setDragView] = useState<{
    id: string;
    target: DropTarget | null;
    x: number;
    y: number;
  } | null>(null);

  const focusRow = (id: string) =>
    root.current
      ?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"] .task-open`)
      ?.focus();
  // Adding moves with the selection: a new list starts without an open quick add.
  useEffect(() => setAdding(null), [list]);
  useEffect(() => {
    if (!pendingAdd.current) return;
    pendingAdd.current = false;
    setAdding("todo");
  }, [addRequest]);

  function cancelDrag() {
    drag.current?.stop();
    drag.current = null;
    setDragView(null);
  }
  // The window follows the pointer: the grabbed row leaves the list while it is moved.
  const follow = useRef({ move: handleMove, up: handleUp });
  follow.current = { move: handleMove, up: handleUp };
  useEffect(() => () => drag.current?.stop(), []);
  useEffect(() => {
    if (!dragView) return;
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [!!dragView]);
  function targetAt(x: number, y: number, id: string): DropTarget | null {
    const section = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-status]");
    if (!section || !root.current?.contains(section)) return null;
    const status = section.dataset.status as Status;
    // A collapsed section accepts drops at its end.
    if (view.collapsed[status]) return { status, index: Infinity };
    const rows = [
      ...section.querySelectorAll<HTMLElement>("[data-task]"),
    ].filter((row) => row.dataset.task !== id);
    const index = rows.findIndex((row) => {
      const box = row.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    return { status, index: index < 0 ? rows.length : index };
  }
  function handleDown(event: PointerEvent<HTMLElement>, task: Task) {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current?.stop();
    const row = event.currentTarget.closest("li")!.getBoundingClientRect();
    const move = (e: globalThis.PointerEvent) => follow.current.move(e);
    const up = (e: globalThis.PointerEvent) => follow.current.up(e);
    const cancel = () => cancelDrag();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    drag.current = {
      id: task.id,
      from: task.status,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dx: event.clientX - row.left,
      dy: event.clientY - row.top,
      width: row.width,
      height: row.height,
      started: false,
      target: null,
      stop() {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("blur", cancel);
      },
    };
  }
  function handleMove(event: globalThis.PointerEvent) {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId) return;
    if (!d.started && Math.hypot(event.clientX - d.x, event.clientY - d.y) <= 4)
      return;
    d.started = true;
    d.target = targetAt(event.clientX, event.clientY, d.id);
    setDragView({
      id: d.id,
      target: d.target,
      x: event.clientX,
      y: event.clientY,
    });
  }
  function handleUp(event: globalThis.PointerEvent) {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId) return;
    cancelDrag();
    if (!d.started || !d.target) return;
    const group = grouped[d.target.status],
      rest = group.filter((t) => t.id !== d.id);
    const index = Math.min(d.target.index, rest.length);
    if (
      d.target.status === d.from &&
      group.findIndex((t) => t.id === d.id) === index
    )
      return;
    // Dropping agent work on Done goes through the same checks and cleanup as its menu.
    const session =
      d.target.status === "done" && d.from !== "done" && agentSessionFor(d.id);
    const task = session && doc.tasks.find((t) => t.id === d.id);
    if (session && task) {
      void completeAgentTask(task, session);
      return;
    }
    const { before, after } = anchors(rest, index);
    const status = d.target.status;
    const moved = doc.tasks.find((t) => t.id === d.id);
    void tasks.move(d.id, status, before, after).then((ok) => {
      if (ok && moved?.jira && status !== d.from)
        void offerJiraTransition(moved, status);
    });
  }
  function rowKey(event: KeyboardEvent<HTMLButtonElement>, task: Task) {
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    const up = matches(event, "items.up");
    if (matches(event, "items.delete")) {
      event.preventDefault();
      ask({ kind: "delete-task", task });
    } else if (up || matches(event, "items.down")) {
      event.preventDefault();
      const target = step(grouped[task.status], task.id, up ? -1 : 1);
      if (target)
        void tasks
          .move(task.id, task.status, target.before, target.after)
          .then(() => requestAnimationFrame(() => focusRow(task.id)));
    } else if (
      plain &&
      !event.shiftKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      event.preventDefault();
      const rows = [
        ...(root.current?.querySelectorAll<HTMLElement>(".task-open") ?? []),
      ];
      const index = rows.indexOf(event.currentTarget);
      rows[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
    }
  }

  const pickerItems: MenuItem[] = [
    {
      label: "All Lists",
      checked: list === ALL,
      action: () => void tasks.selectList(ALL),
    },
    ...doc.lists.map((l) => ({
      label: l.name,
      checked: list === l.id,
      action: () => void tasks.selectList(l.id),
    })),
    "separator",
    { label: "+ New List", action: () => ask({ kind: "new-list" }) },
    { label: "Manage Lists…", action: () => ask({ kind: "manage" }) },
  ];
  const label = list === ALL ? "All Lists" : listName(doc, list);
  const rest = (status: Status) =>
    grouped[status].filter((t) => t.id !== dragView?.id);
  const dropBefore =
    dragView?.target && rest(dragView.target.status)[dragView.target.index]?.id;
  const dragged = dragView
    ? statuses.flatMap((s) => grouped[s]).find((t) => t.id === dragView.id)
    : undefined;
  /** The room the card would take where it drops. */
  const slot = (
    <li
      className="task-slot"
      aria-hidden="true"
      style={drag.current ? { height: drag.current.height } : undefined}
    />
  );
  /** What a card shows; the grabbed card shows the same while it is carried. */
  const card = (task: Task) => (
    <>
      {list === ALL && (
        <span
          className="task-list-name"
          style={tint(listColor(doc, task.listId))}
        >
          {listName(doc, task.listId)}
        </span>
      )}
      <span className="task-title">{task.title}</span>
      {task.jira ? (
        <span className="task-source task-jira" title="Imported from JIRA">
          <span className="task-source-name">JIRA</span>
          {task.jira.key}
        </span>
      ) : (
        <span className="task-source task-local" title="Created in Mozaik">
          Local
        </span>
      )}
      <AgentBadge taskId={task.id} />
      <span className={`task-priority priority-${task.priority}`}>
        {priorityLabel[task.priority]}
      </span>
    </>
  );
  const quickAdd = (status: Status) => (
    <QuickAdd
      status={status}
      list={list}
      lists={doc.lists}
      onClose={() => setAdding(null)}
    />
  );
  return (
    <div className={`tasks-list${dragView ? " dragging" : ""}`}>
      <div className="tasks-toolbar">
        <button
          className="tasks-picker"
          data-autofocus
          aria-haspopup="menu"
          aria-expanded={!!picker}
          aria-label={`List: ${label}`}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setPicker({ x: box.left, y: box.bottom + 2 });
          }}
        >
          <span>{label}</span>
          <ChevronIcon />
        </button>
        {attention.length > 0 && (
          <span
            className="task-attention"
            role="status"
            title={attention
              .map(
                (session) =>
                  `${session.taskId.slice(0, 8)}: ${agentStateLabel(session.state)}`,
              )
              .join("\n")}
          >
            {attention.length} agent{attention.length === 1 ? "" : "s"} need
            attention
          </span>
        )}
        <Connections />
      </div>
      {picker && (
        <Menu
          label="Lists"
          items={pickerItems}
          x={picker.x}
          y={picker.y}
          onClose={() => setPicker(null)}
        />
      )}
      <div className="tasks-sections">
        {statuses.map((status) => {
          const collapsed = view.collapsed[status];
          const heading = `tasks-${status}`;
          const dropEnd =
            dragView?.target?.status === status &&
            dragView.target.index >= rest(status).length;
          return (
            <section
              key={status}
              className={`tasks-section${dropEnd ? " drop-end" : ""}`}
              data-status={status}
              aria-labelledby={heading}
            >
              <header className="tasks-section-header">
                <button
                  id={heading}
                  className="tasks-toggle"
                  aria-expanded={!collapsed}
                  onClick={() => toggleSection(instanceId, status)}
                >
                  <ChevronIcon />
                  <span>{statusLabel[status]}</span>
                  <span className="tasks-count">{grouped[status].length}</span>
                </button>
                <button
                  className="tasks-add-icon"
                  aria-label={`Add task to ${statusLabel[status]}`}
                  title="Add task"
                  onClick={() => {
                    if (collapsed) toggleSection(instanceId, status);
                    setAdding(status);
                  }}
                >
                  +
                </button>
                {status === "done" && grouped.done.length > 0 && (
                  <button
                    className="tasks-clear"
                    title="Delete the Done tasks shown here"
                    onClick={() => askClearDone(doc, ask)}
                  >
                    Clear
                  </button>
                )}
              </header>
              {!collapsed && (
                <>
                  <ul className="tasks-rows">
                    {grouped[status].map((task) => (
                      <Fragment key={task.id}>
                        {dropBefore === task.id && slot}
                        <li
                          data-task={task.id}
                          className={`task-row${
                            dragView?.id === task.id ? " dragged" : ""
                          }${openId === task.id ? " selected" : ""}`}
                        >
                          <span
                            className="task-handle"
                            aria-hidden="true"
                            title="Drag to reorder or change status"
                            onPointerDown={(e) => handleDown(e, task)}
                          >
                            <GripIcon />
                          </span>
                          <button
                            className="task-open"
                            title={task.title}
                            // The title first, although the list label leads visually.
                            aria-label={`${task.title}, ${sourceLabel(task)}, ${priorityLabel[task.priority]}${
                              list === ALL
                                ? `, ${listName(doc, task.listId)}`
                                : ""
                            }`}
                            aria-current={openId === task.id || undefined}
                            onClick={() => open(task.id)}
                            onKeyDown={(e) => rowKey(e, task)}
                          >
                            {card(task)}
                          </button>
                        </li>
                      </Fragment>
                    ))}
                    {dropEnd && slot}
                  </ul>
                  {adding === status && quickAdd(status)}
                </>
              )}
            </section>
          );
        })}
      </div>
      {dragged && dragView && drag.current && (
        // The grabbed card follows the pointer, as on a Kanban board.
        <div
          className="task-row task-ghost"
          aria-hidden="true"
          style={
            {
              left: dragView.x - drag.current.dx,
              top: dragView.y - drag.current.dy,
              width: drag.current.width,
              // It tilts around the point where it was grabbed.
              "--grab-x": `${drag.current.dx}px`,
              "--grab-y": `${drag.current.dy}px`,
            } as CSSProperties
          }
        >
          <span className="task-handle">
            <GripIcon />
          </span>
          <span className="task-open">{card(dragged)}</span>
        </div>
      )}
    </div>
  );
}

/** Done for a task with an agent session: Rust checks the session stopped, removes a clean
 * worktree or pushed clone (keeps dirty or unpushed data as Cleanup Required) and moves the
 * task; an unmerged merge request needs the user's explicit choice. A JIRA issue may follow. */
async function completeAgentTask(task: Task, agentSession: AgentSession) {
  try {
    let result = await taskAgentsBackend.complete(task.id);
    if (!result.completed && result.warning) {
      if (!window.confirm(`${result.warning} Mark the task Done anyway?`))
        return;
      result = await taskAgentsBackend.complete(task.id, true);
    }
    if (result.warning) window.alert(result.warning);
    if (result.completed && task.jira)
      await offerJiraDone(
        task.jira.key,
        agentSession.resultSummary ?? "Completed in Mozaik.",
      );
  } catch (failure) {
    window.alert(String(failure).replace(/^Error: /, ""));
  }
}

const columnNames: Record<Status, string> = {
  todo: "Todo",
  in_progress: "In Progress",
  done: "Done",
};

/** Offers the issue's Done transition, then an optional comment and worklog. */
async function offerJiraDone(key: string, suggestedComment: string) {
  const transitions = await taskJiraBackend.transitions(key);
  const done = transitions.find(
    (transition) =>
      transition.category === "done" ||
      /done|complete|resolve/i.test(transition.name),
  );
  if (!done) {
    window.alert(`JIRA has no transition from this status to Done for ${key}.`);
    return;
  }
  if (!window.confirm(`Move ${key} to ${done.toStatus} in JIRA?`)) return;
  const comment = window.prompt(
    "Optional JIRA comment (leave empty for none)",
    suggestedComment,
  );
  if (comment === null) return;
  const worklog = window.prompt("Optional worklog minutes", "");
  if (worklog === null) return;
  const minutes = Number(worklog.trim());
  await taskJiraBackend.transition(
    key,
    done.id,
    comment,
    worklog.trim() && Number.isFinite(minutes) && minutes > 0
      ? Math.round(minutes)
      : null,
  );
}

/** After the user moved a JIRA task to another column by hand, asks whether JIRA follows.
 * Nothing is sent without a yes; the Mozaik move stays whatever JIRA answers. */
async function offerJiraTransition(task: Task, status: Status) {
  if (!task.jira) return;
  const key = task.jira.key;
  try {
    if (status === "done") {
      await offerJiraDone(key, "");
      return;
    }
    const transitions = await taskJiraBackend.transitions(key);
    const [category, name] =
      status === "in_progress"
        ? ["indeterminate", /in progress|start progress/i]
        : ["new", /to do|todo|open|reopen|backlog|stop progress/i];
    const match =
      transitions.find((transition) => transition.category === category) ??
      transitions.find((transition) => name.test(transition.name));
    if (!match) {
      window.alert(
        `JIRA has no transition from this status to ${columnNames[status]} for ${key}.`,
      );
      return;
    }
    if (window.confirm(`Move ${key} to ${match.toStatus} in JIRA?`))
      await taskJiraBackend.transition(key, match.id);
  } catch (failure) {
    window.alert(String(failure).replace(/^Error: /, ""));
  }
}

/** Saves a task's title and description drafts; an empty title keeps the previous one. */
async function saveDrafts(id: string) {
  const title = draftOf(id, "title");
  if (title && !title.value.trim()) discardDraft(id, "title");
  const saved = await Promise.all([
    commit(id, "title"),
    commit(id, "descriptionMarkdown"),
  ]);
  return saved.every(Boolean);
}

function QuickAdd({
  status,
  list,
  lists,
  onClose,
}: {
  status: Status;
  list: string;
  lists: TaskList[];
  onClose: () => void;
}) {
  const [title, setTitle] = useState(""),
    [owner, setOwner] = useState(INBOX),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // All Lists is not a list: a new task there needs an owner, Inbox by default.
  const target = list === ALL ? owner : list;
  async function submit() {
    if (!title.trim() || busy) return;
    setBusy(true);
    const failure = await tasks.createTask(target, status, title);
    setBusy(false);
    setError(failure);
    if (!failure) setTitle("");
  }
  return (
    <form
      ref={form}
      className="tasks-quick-add"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onBlur={(event) => {
        if (!title.trim() && !form.current?.contains(event.relatedTarget))
          onClose();
      }}
      onKeyDown={(event) => {
        // Keys that confirm or cancel an IME composition are not commands.
        if (event.nativeEvent.isComposing) {
          if (event.key === "Enter") event.preventDefault();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <input
        autoFocus
        aria-label={`New task in ${statusLabel[status]}`}
        placeholder="Task title"
        value={title}
        maxLength={500}
        onChange={(event) => setTitle(event.target.value)}
      />
      {list === ALL && (
        <select
          aria-label="List for new task"
          value={owner}
          onChange={(event) => setOwner(event.target.value)}
        >
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      )}
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function TaskDetail({
  doc,
  task,
  closeRequest,
  back,
  remove,
}: {
  doc: TasksDocument;
  task: Task;
  closeRequest: number;
  back: () => void;
  remove: () => void;
}) {
  const agentSession = useAgentSession(task.id);
  const fromJira = !!task.jira;
  const title = draftOf(task.id, "title"),
    description = draftOf(task.id, "descriptionMarkdown");
  const [mode, setMode] = useState<"edit" | "preview">(
    task.descriptionMarkdown ? "preview" : "edit",
  );
  const titleField = useRef<HTMLInputElement>(null);
  // Task and Agent fold as Workspace Settings' sections do; both start open.
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleGroup = (group: string) =>
    setClosedGroups((closed) => {
      const next = new Set(closed);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  // No scroll: the panel starts outside the right edge, and scrolling it into view would
  // shift the board while the panel slides in.
  useEffect(() => titleField.current?.focus({ preventScroll: true }), []);
  const [closing, setClosing] = useState(false);
  async function leave() {
    if (closing || !(await saveDrafts(task.id))) return;
    // The panel slides out before it is gone, unless motion is reduced.
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) back();
    else setClosing(true);
  }
  // The board asks for a close when the open card is pressed again.
  const closeSeen = useRef(closeRequest);
  useEffect(() => {
    if (closeRequest === closeSeen.current) return;
    closeSeen.current = closeRequest;
    void leave();
  });
  async function changeStatus(status: Status) {
    if (status !== "done" || !agentSession) {
      const previous = task.status;
      if (await tasks.update(task.id, { status })) {
        if (task.jira && status !== previous)
          await offerJiraTransition(task, status);
      }
      return;
    }
    await completeAgentTask(task, agentSession);
  }
  const saving = !!(title?.saving || description?.saving);
  const state = saving
    ? "Saving…"
    : description?.error
      ? "Not saved"
      : title || description
        ? "Unsaved changes"
        : "Saved";
  const select = (
    label: string,
    value: string,
    options: [string, string][],
    change: (value: string) => void,
    owned = false,
  ) => (
    <label title={owned ? jiraOwned : undefined}>
      <span>{label}</span>
      <select
        value={value}
        disabled={owned}
        onChange={(event) => change(event.target.value)}
      >
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <aside
      className={`task-detail${closing ? " closing" : ""}`}
      onAnimationEnd={(event) => {
        if (closing && event.target === event.currentTarget) back();
      }}
      aria-label="Task details"
      onKeyDown={(event) => {
        // Escape closes the panel unless a field used it (the title's undo).
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.target instanceof HTMLTextAreaElement
        )
          return;
        event.preventDefault();
        void leave();
      }}
    >
      <div className="tasks-toolbar">
        <span className="task-detail-key">
          {task.jira
            ? `JIRA · ${task.jira.key}`
            : `Local · ${listName(doc, task.listId)}`}
        </span>
        <span className="task-save-state" role="status">
          {state}
        </span>
        {description?.error && (
          <button onClick={() => void commit(task.id, "descriptionMarkdown")}>
            Retry
          </button>
        )}
        <button className="danger" onClick={remove}>
          Delete
        </button>
        <button
          className="task-close"
          aria-label="Close task details"
          title="Close (Escape)"
          onClick={() => void leave()}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="task-body">
        {/* Two groups as Workspace Settings' sections: the task, then its agent. */}
        <section
          className={`task-group${closedGroups.has("task") ? "" : " open"}`}
          aria-labelledby={`task-group-task-${task.id}`}
        >
          <h3 className="task-group-title">
            <button
              type="button"
              id={`task-group-task-${task.id}`}
              aria-expanded={!closedGroups.has("task")}
              onClick={() => toggleGroup("task")}
            >
              <span aria-hidden>{closedGroups.has("task") ? "▸" : "▾"}</span>{" "}
              Task
            </button>
          </h3>
          {!closedGroups.has("task") && (
            <>
              {/* Named as List and Status are; the fields keep their own accessible names. */}
              <span className="task-field-name" aria-hidden="true">
                Title
              </span>
              {fromJira ? (
                // JIRA owns the title and description; an import refreshes them.
                <input
                  ref={titleField}
                  className="task-title-input"
                  aria-label="Task title"
                  title={jiraOwned}
                  readOnly
                  value={task.title}
                />
              ) : (
                <input
                  ref={titleField}
                  className="task-title-input"
                  aria-label="Task title"
                  aria-invalid={!!title?.error}
                  maxLength={500}
                  value={title?.value ?? task.title}
                  onChange={(event) =>
                    setDraft(task.id, "title", event.target.value)
                  }
                  onBlur={() => void commit(task.id, "title")}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void commit(task.id, "title");
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      discardDraft(task.id, "title");
                    }
                  }}
                />
              )}
              {title?.error && (
                <p className="tasks-error" role="alert">
                  {title.error}
                </p>
              )}
              <div className="task-fields">
                {select(
                  "List",
                  task.listId,
                  doc.lists.map((l) => [l.id, l.name]),
                  (listId) => void tasks.update(task.id, { listId }),
                )}
                {select(
                  "Status",
                  task.status,
                  statuses.map((s) => [s, statusLabel[s]]),
                  (status) => void changeStatus(status as Status),
                )}
                {select(
                  "Priority",
                  task.priority,
                  priorities.map((p) => [p, priorityLabel[p]]),
                  (priority) =>
                    void tasks.update(task.id, {
                      priority: priority as Task["priority"],
                    }),
                  // JIRA owns a JIRA task's priority; an import refreshes it.
                  fromJira,
                )}
              </div>
              {fromJira ? (
                <div className="task-description">
                  <span className="task-field-name" aria-hidden="true">
                    Description
                  </span>
                  <p className="task-owned muted">{jiraOwned}</p>
                  <Markdown
                    source={task.descriptionMarkdown}
                    className="task-preview"
                    label="Description preview"
                    empty="No description"
                  />
                </div>
              ) : (
                <div className="task-description">
                  <span className="task-field-name" aria-hidden="true">
                    Description
                  </span>
                  {/* Edit and Preview sit in the text's own box, at its bottom right. */}
                  <div className="task-description-box">
                    <div
                      className="task-modes"
                      role="group"
                      aria-label="Description"
                    >
                      <button
                        aria-pressed={mode === "edit"}
                        onClick={() => setMode("edit")}
                      >
                        Edit
                      </button>
                      <button
                        aria-pressed={mode === "preview"}
                        onClick={() => setMode("preview")}
                      >
                        Preview
                      </button>
                    </div>
                    {mode === "edit" ? (
                      <textarea
                        className="task-markdown"
                        aria-label="Description (Markdown)"
                        placeholder="Add a description in Markdown"
                        spellCheck={false}
                        value={description?.value ?? task.descriptionMarkdown}
                        onChange={(event) =>
                          setDraft(
                            task.id,
                            "descriptionMarkdown",
                            event.target.value,
                          )
                        }
                        onBlur={() =>
                          void commit(task.id, "descriptionMarkdown")
                        }
                      />
                    ) : (
                      <Markdown
                        source={description?.value ?? task.descriptionMarkdown}
                        className="task-preview"
                        label="Description preview"
                        empty="No description"
                      />
                    )}
                  </div>
                  {description?.error && (
                    <p className="tasks-error" role="alert">
                      {description.error}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
        {/* Start work, then the agent's work. */}
        <section
          className="task-group"
          aria-labelledby={`task-group-agent-${task.id}`}
        >
          <h3 className="task-group-title">
            <button
              type="button"
              id={`task-group-agent-${task.id}`}
              aria-expanded={!closedGroups.has("agent")}
              onClick={() => toggleGroup("agent")}
            >
              <span aria-hidden>{closedGroups.has("agent") ? "▸" : "▾"}</span>{" "}
              Agent
            </button>
          </h3>
          {!closedGroups.has("agent") && (
            <>
              {agentSession ? (
                <AgentWork
                  session={agentSession}
                  done={task.status === "done"}
                />
              ) : (
                <StartWorkForm key={task.id} task={task} />
              )}
            </>
          )}
        </section>
      </div>
    </aside>
  );
}

type AgentSessionData = import("../../services/taskAgents").AgentSession;

const activeStates = ["starting", "running", "needs_input", "needs_approval"];

/** A turn that changed nothing says so in its system message (local and remote). */
const noChanges = (session: AgentSessionData) =>
  session.state === "review" &&
  session.messages.some((message) =>
    /without (repository|uncommitted) changes/.test(message.text),
  );

/** Runs one agent action at a time and keeps its error for the view. */
function useAgentAction() {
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

/** What Continue asks of a stopped or interrupted agent. */
const continueInstruction = "Continue where you stopped and finish the task.";

/** The state and the buttons that act on the session's work. */
function AgentActions({
  session,
  done,
  busy,
  act,
}: {
  session: AgentSessionData;
  done: boolean;
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const resumable =
    !done && (session.state === "cancelled" || session.state === "interrupted");
  const mr =
    session.workspace.mode === "remote"
      ? session.workspace.workspace.mergeRequestUrl
      : null;
  const local =
    session.workspace.mode === "local" ? session.workspace.workspace : null;
  return (
    <header>
      <strong>{session.provider}</strong>
      <span className={`task-agent-state state-${session.state}`}>
        {agentStateLabel(session.state)}
        {noChanges(session) ? " · No changes" : ""}
      </span>
      {session.cleanupRequired && (
        <span className="task-agent-state state-needs_approval">
          Cleanup Required
        </span>
      )}
      <span className="task-agent-actions">
        {mr && (
          <button
            disabled={busy}
            title={mr}
            onClick={() =>
              void act(() => taskAgentsBackend.openMergeRequest(session.taskId))
            }
          >
            Open merge request
          </button>
        )}
        {session.state === "review" && local && (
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
        {session.state === "publish_failed" && (
          <button
            disabled={busy}
            onClick={() =>
              void act(() => taskAgentsBackend.retryPublish(session.taskId))
            }
          >
            Retry publish
          </button>
        )}
        {resumable && (
          <button
            disabled={busy}
            title="Start the agent again on the same conversation"
            onClick={() =>
              void act(() =>
                taskAgentsBackend.followUp(session.taskId, continueInstruction),
              )
            }
          >
            Continue
          </button>
        )}
        {activeStates.includes(session.state) && (
          <button
            disabled={busy}
            onClick={() =>
              void act(() => taskAgentsBackend.stop(session.taskId))
            }
          >
            Stop agent
          </button>
        )}
      </span>
    </header>
  );
}

/** The task's agent in its details: its latest output (not the whole conversation), what it
 * waits for (an approval, answered here) and, in Review or once stopped, the next
 * instruction, which continues the same session. */
function AgentWork({
  session,
  done,
}: {
  session: AgentSessionData;
  done: boolean;
}) {
  const working = session.state === "running" || session.state === "starting";
  const [text, setText] = useState("");
  const { busy, error, act } = useAgentAction();
  // The agent's last message stays; under it only the newest step or note after it.
  const newest = [...session.messages].reverse();
  const agentAt = newest.findIndex((message) => message.role === "agent");
  const lastAgent = agentAt < 0 ? undefined : newest[agentAt];
  const after = (agentAt < 0 ? newest : newest.slice(0, agentAt)).find(
    (message) => message.role === "step" || message.role === "system",
  );
  const canSend =
    session.state === "review" ||
    (!done &&
      (session.state === "cancelled" || session.state === "interrupted"));
  async function send() {
    if (!canSend || busy || !text.trim()) return;
    if (await act(() => taskAgentsBackend.followUp(session.taskId, text)))
      setText("");
  }
  return (
    <section className="task-agent-work" aria-label="Agent work">
      <AgentActions session={session} done={done} busy={busy} act={act} />
      <div className="task-agent-output" role="status" aria-live="polite">
        {lastAgent && (
          <div className="task-agent-message role-agent">
            <Markdown
              source={lastAgent.text}
              className="task-preview"
              label="Agent message"
              empty=""
            />
          </div>
        )}
        {working ? (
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
              <button
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    taskAgentsBackend.resolveApproval(
                      session.taskId,
                      approval.id,
                      false,
                    ),
                  )
                }
              >
                Deny
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    taskAgentsBackend.resolveApproval(
                      session.taskId,
                      approval.id,
                      true,
                    ),
                  )
                }
              >
                Allow once
              </button>
            </div>
          ))}
      </div>
      {session.publishError && (
        <p className="tasks-error">{session.publishError}</p>
      )}
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
      <form
        className="task-agent-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <div className="task-agent-input">
          <textarea
            aria-label="Message to the agent"
            disabled={!canSend}
            placeholder={
              canSend
                ? "Reply to the agent or ask for another change"
                : activeStates.includes(session.state)
                  ? "The agent is working; you can write when its turn ends"
                  : "This session has ended"
            }
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <button className="primary" disabled={!canSend || busy || !text.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}

/** The toolbar's right side: the connections Settings → Tasks saved, and the JIRA import. */
function Connections() {
  const { gitlab, jira } = useIntegrations();
  const gitlabOn = gitlabConnected(gitlab);
  const jiraOn = jiraConnected(jira);
  const [importing, setImporting] = useState(false);
  return (
    <div className="tasks-connections">
      <span
        className={`task-connection${gitlabOn ? " connected" : ""}`}
        title={
          gitlabOn
            ? `${gitlab!.origin}${gitlab!.group ? ` · group ${gitlab!.group}` : " · no group set"}`
            : "Not connected · Settings → Tasks"
        }
      >
        <span className="task-connection-dot" aria-hidden="true" />
        GitLab
        <span className="visually-hidden">
          {gitlabOn ? " connected" : " not connected"}
        </span>
      </span>
      <span
        className={`task-connection${jiraOn ? " connected" : ""}`}
        title={
          jiraOn
            ? `${jira!.origin} · board ${jira!.boardId}`
            : "Not connected · Settings → Tasks"
        }
      >
        <span className="task-connection-dot" aria-hidden="true" />
        JIRA
        <span className="visually-hidden">
          {jiraOn ? " connected" : " not connected"}
        </span>
      </span>
      <button
        type="button"
        disabled={!jiraOn || importing}
        title={
          jiraOn
            ? "Import issues assigned to me from the configured JIRA board"
            : "Connect JIRA in Settings → Tasks first"
        }
        onClick={() => {
          setImporting(true);
          void taskJiraBackend
            .importAssigned()
            .catch((error) =>
              window.alert(String(error).replace(/^Error: /, "")),
            )
            .finally(() => setImporting(false));
        }}
      >
        {importing ? "Importing…" : "Import Tasks from JIRA"}
      </button>
    </div>
  );
}

/** Models per provider, asked once per session: listing Codex's starts its app-server. */
const agentModels = new Map<AgentProvider, Promise<AgentModel[]>>();
function loadModels(provider: AgentProvider) {
  let models = agentModels.get(provider);
  if (!models) {
    models = taskAgentsBackend.models(provider);
    agentModels.set(provider, models);
    models.catch(() => agentModels.delete(provider));
  }
  return models;
}

const failureText = (failure: unknown) =>
  String(failure).replace(/^Error: /, "");

/** Start work in the task's panel; the started session replaces it. */
function StartWorkForm({ task }: { task: Task }) {
  const [started, setStarted] = useState(false);
  const { gitlab } = useIntegrations();
  const [mode, setMode] = useState<"local" | "remote">("local");
  const [provider, setProvider] = useState<AgentProvider>("codex");
  const [models, setModels] = useState<AgentModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [repository, setRepository] = useState("");
  const [branches, setBranches] = useState<LocalBranches | null>(null);
  const [baseRef, setBaseRef] = useState("");
  const defaultBranch = `mozaik/${
    task.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || task.id.slice(0, 8)
  }`;
  const [branch, setBranch] = useState(defaultBranch);
  const [existingBranch, setExistingBranch] = useState(false);
  const [projects, setProjects] = useState<GitLabProject[] | null>(null);
  const [projectId, setProjectId] = useState(0);
  const [remoteBranches, setRemoteBranches] = useState<string[] | null>(null);
  const [targetBranch, setTargetBranch] = useState("");
  const [sourceBranch, setSourceBranch] = useState(defaultBranch);
  /** The agent is given the task itself: its title and description, as saved. How it works
   * (on its own, without asking) is Rust's instruction to every agent. */
  const prompt = task.descriptionMarkdown.trim()
    ? `Task: ${task.title}\n\n${task.descriptionMarkdown.trim()}`
    : `Task: ${task.title}`;
  const [jiraTransitions, setJiraTransitions] = useState<JiraTransition[]>([]);
  const [jiraTransition, setJiraTransition] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gitlabReady = gitlabConnected(gitlab) && !!gitlab?.group;

  useEffect(() => {
    let live = true;
    setModels(null);
    setModelsError(null);
    setModel("");
    setEffort("");
    loadModels(provider).then(
      (found) => live && setModels(found),
      (failure) => {
        if (!live) return;
        setModels([]);
        setModelsError(failureText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [provider]);
  /** Without a picked model the effort levels are the provider's default model's. */
  const effortModel =
    models?.find((item) => item.id === model) ??
    (model
      ? undefined
      : (models?.find((item) => item.isDefault) ?? models?.[0]));
  const efforts = provider === "opencode" ? [] : (effortModel?.efforts ?? []);
  useEffect(() => {
    if (effort && !efforts.includes(effort)) setEffort("");
  }, [effort, efforts]);

  useEffect(() => {
    setBranches(null);
    if (!repository) return;
    let live = true;
    void taskAgentsBackend.localBranches(repository).then(
      (found) => {
        if (!live) return;
        setBranches(found);
        const all = [...found.local, ...found.remote];
        setBaseRef(
          found.current ??
            ["main", "master", "origin/main", "origin/master"].find((name) =>
              all.includes(name),
            ) ??
            all[0] ??
            "",
        );
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [repository]);

  useEffect(() => {
    if (mode !== "remote" || !gitlabReady || projects) return;
    let live = true;
    void taskGitlabBackend.projects().then(
      (found) => {
        if (!live) return;
        setProjects(found);
        if (found[0]) setProjectId(found[0].id);
      },
      (failure) => {
        if (!live) return;
        setProjects([]);
        setError(failureText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [mode, gitlabReady, projects]);
  useEffect(() => {
    setRemoteBranches(null);
    setTargetBranch("");
    if (!projectId) return;
    let live = true;
    const project = projects?.find((item) => item.id === projectId);
    void taskGitlabBackend.branches(projectId).then(
      (found) => {
        if (!live) return;
        setRemoteBranches(found);
        setTargetBranch(
          project?.defaultBranch && found.includes(project.defaultBranch)
            ? project.defaultBranch
            : (found[0] ?? ""),
        );
      },
      (failure) => {
        if (!live) return;
        setRemoteBranches([]);
        setError(failureText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, projects]);

  useEffect(() => {
    if (!task.jira) return;
    void taskJiraBackend
      .transitions(task.jira.key)
      .then((items) => {
        setJiraTransitions(items);
        const preferred = items.find(
          (item) =>
            item.category === "indeterminate" ||
            /in progress|start progress/i.test(item.name),
        );
        setJiraTransition(preferred?.id ?? "");
      })
      .catch((failure) => setError(failureText(failure)));
  }, [task.jira]);
  async function start() {
    setBusy(true);
    setError(null);
    const picked = { model: model || null, effort: effort || null };
    try {
      if (mode === "local")
        await taskAgentsBackend.startLocal({
          taskId: task.id,
          provider,
          repository,
          baseRef,
          branch,
          existingBranch,
          prompt,
          ...picked,
        });
      else
        await taskAgentsBackend.startRemote({
          taskId: task.id,
          provider,
          projectId,
          targetBranch,
          sourceBranch,
          prompt,
          ...picked,
        });
      if (task.jira && jiraTransition) {
        await taskJiraBackend.transition(task.jira.key, jiraTransition);
      }
      setStarted(true);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  /**
   * The repository is picked in the palette, as an IDE project is: Browse… types or browses
   * to a folder; then the tasks' repositories (used last first) and the IDE's recent folders,
   * never a task's own worktree or clone (Rust leaves those out).
   */
  async function chooseRepository() {
    const BROWSE = "<browse>"; // never a folder: those are absolute paths
    const recents = (
      await taskAgentsBackend.recentRepositories().catch(() => [] as string[])
    ).map(plainPath);
    const choice = recents.length
      ? await pick(
          "Choose Repository",
          [
            {
              id: BROWSE,
              label: "Browse…",
              detail: "type or browse to a folder",
            },
            ...recents.map((path) => ({
              id: path,
              label: baseName(path),
              detail: path,
            })),
          ],
          repository ? { selected: repository } : undefined,
        )
      : BROWSE;
    const path =
      choice === BROWSE ? await browseFolder("Choose Repository") : choice;
    if (!path) return;
    setError(null);
    setRepository(path);
  }
  const defaultModel = models?.find((item) => item.isDefault);
  const defaultEffort = model ? undefined : effortModel?.defaultEffort;
  // Started: the form waits for the session that replaces it, and cannot start twice.
  if (started) {
    return (
      <p className="muted" role="status">
        Starting the agent…
      </p>
    );
  }
  return (
    <div className="task-start-form" role="region" aria-label="Start work">
      <label>
        <span>Workspace</span>
        <select
          value={mode}
          onChange={(event) => setMode(event.target.value as typeof mode)}
        >
          <option value="local">Local Repository</option>
          <option value="remote">Remote Repository</option>
        </select>
      </label>
      <div className="task-start-row">
        <label>
          <span>Agent</span>
          <select
            value={provider}
            onChange={(event) =>
              setProvider(event.target.value as AgentProvider)
            }
          >
            <option value="codex">Codex</option>
            <option value="claude">Claude</option>
            <option value="opencode">OpenCode</option>
          </select>
        </label>
        <label>
          <span>Model</span>
          <select
            value={model}
            disabled={!models}
            title={modelsError ?? undefined}
            onChange={(event) => setModel(event.target.value)}
          >
            <option value="">
              {models
                ? `Default${defaultModel ? ` (${defaultModel.label})` : ""}`
                : "Loading…"}
            </option>
            {models?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Effort</span>
          <select
            value={effort}
            disabled={efforts.length === 0}
            title={
              provider === "opencode"
                ? "OpenCode takes its effort from its own configuration"
                : undefined
            }
            onChange={(event) => setEffort(event.target.value)}
          >
            <option value="">
              {`Default${defaultEffort ? ` (${defaultEffort})` : ""}`}
            </option>
            {efforts.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </label>
      </div>
      {modelsError && <p className="muted">{modelsError}</p>}
      {mode === "local" && (
        <>
          <label>
            <span>Repository</span>
            <input
              readOnly
              className="task-path-picker"
              value={repository}
              placeholder="Choose a Git repository"
              onClick={() => void chooseRepository()}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                void chooseRepository();
              }}
            />
          </label>
          <label>
            <span>Base ref</span>
            <select
              value={baseRef}
              disabled={!branches || existingBranch}
              onChange={(event) => setBaseRef(event.target.value)}
            >
              {!branches && (
                <option value="">
                  {repository
                    ? "Loading branches…"
                    : "Choose a repository first"}
                </option>
              )}
              {branches && branches.local.length > 0 && (
                <optgroup label="Local branches">
                  {branches.local.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
              {branches && branches.remote.length > 0 && (
                <optgroup label="Remote branches">
                  {branches.remote.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <label>
            <span>Branch</span>
            {existingBranch ? (
              <select
                value={branch}
                disabled={!branches}
                onChange={(event) => setBranch(event.target.value)}
              >
                {branches?.local.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
              />
            )}
          </label>
          <label className="task-start-check">
            <input
              type="checkbox"
              checked={existingBranch}
              disabled={!branches}
              onChange={(event) => {
                setExistingBranch(event.target.checked);
                setBranch(
                  event.target.checked
                    ? (branches?.local[0] ?? "")
                    : defaultBranch,
                );
              }}
            />{" "}
            Use an existing branch
          </label>
        </>
      )}
      {mode === "remote" && !gitlabReady && (
        <p className="muted" role="status">
          {gitlabConnected(gitlab)
            ? "Set a GitLab group in Settings → Tasks to pick one of its projects."
            : "Connect GitLab and set its group in Settings → Tasks."}
        </p>
      )}
      {mode === "remote" && gitlabReady && (
        <>
          <label>
            <span>Project</span>
            <select
              value={projectId}
              disabled={!projects?.length}
              onChange={(event) => setProjectId(Number(event.target.value))}
            >
              {!projects?.length && (
                <option value={0}>
                  {projects
                    ? `No projects in ${gitlab?.group}`
                    : "Loading projects…"}
                </option>
              )}
              {projects?.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.pathWithNamespace}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Target branch</span>
            <select
              value={targetBranch}
              disabled={!remoteBranches?.length}
              onChange={(event) => setTargetBranch(event.target.value)}
            >
              {!remoteBranches?.length && (
                <option value="">
                  {!projectId
                    ? "Choose a project first"
                    : remoteBranches
                      ? "No branches"
                      : "Loading branches…"}
                </option>
              )}
              {remoteBranches?.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Source branch</span>
            <input
              value={sourceBranch}
              onChange={(event) => setSourceBranch(event.target.value)}
            />
          </label>
        </>
      )}
      {task.jira && jiraTransitions.length > 0 && (
        <label>
          <span>JIRA transition on Start</span>
          <select
            value={jiraTransition}
            onChange={(event) => setJiraTransition(event.target.value)}
          >
            <option value="">Do not transition</option>
            {jiraTransitions.map((transition) => (
              <option key={transition.id} value={transition.id}>
                {transition.name} → {transition.toStatus}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
      <div className="task-start-actions">
        <button
          disabled={
            busy ||
            !prompt.trim() ||
            (mode === "local"
              ? !repository || !branch || (!existingBranch && !baseRef)
              : !projectId || !targetBranch || !sourceBranch)
          }
          onClick={() => void start()}
        >
          {busy ? "Starting…" : "Start"}
        </button>
      </div>
    </div>
  );
}

function AgentBadge({ taskId }: { taskId: string }) {
  const session = useAgentSession(taskId);
  if (!session) return null;
  return (
    <span
      className={`task-agent-state state-${session.state}`}
      title={`${session.provider}: ${agentStateLabel(session.state)}`}
    >
      {agentStateLabel(session.state)}
    </span>
  );
}

function NewListDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  async function submit(name: string) {
    const failure = await tasks.createList(name);
    if (failure) return failure;
    const key = name.trim().toLowerCase();
    const created = current()?.lists.find((l) => l.name.toLowerCase() === key);
    onCreated();
    onClose();
    if (created) void tasks.selectList(created.id);
  }
  return (
    <NamePrompt
      title="New list"
      placeholder="List name"
      maxLength={80}
      action={(name) => `Create the list “${name}”`}
      onSubmit={submit}
      onCancel={onClose}
    />
  );
}

function ManageLists({
  doc,
  onClose,
}: {
  doc: TasksDocument;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<TaskList | null>(null);
  if (confirming) {
    const count = doc.tasks.filter((t) => t.listId === confirming.id).length;
    return (
      <Dialog title="Delete list" onCancel={() => setConfirming(null)}>
        <p>
          Delete the list “{confirming.name}”?{" "}
          {count
            ? `Its ${count} ${count === 1 ? "task moves" : "tasks move"} to Inbox.`
            : "It has no tasks."}{" "}
          The list itself cannot be restored.
        </p>
        <div className="dialog-actions">
          <button data-autofocus onClick={() => setConfirming(null)}>
            Cancel
          </button>
          <button
            className="danger"
            onClick={() => {
              setConfirming(null);
              void tasks.deleteList(confirming.id);
            }}
          >
            Delete list
          </button>
        </div>
      </Dialog>
    );
  }
  async function rename() {
    if (!editing) return;
    const failure = await tasks.renameList(editing.id, editing.name);
    setError(failure);
    if (!failure) setEditing(null);
  }
  return (
    <Dialog title="Manage lists" onCancel={onClose}>
      <ul className="tasks-manage">
        <li>
          <span
            className="tasks-list-dot"
            aria-hidden="true"
            style={tint("var(--muted)")}
          />
          <span className="tasks-manage-name">Inbox</span>
          <span className="muted">Always kept</span>
        </li>
        {doc.lists
          .filter((l) => !l.system)
          .map((l) =>
            editing?.id === l.id ? (
              <li key={l.id}>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void rename();
                  }}
                >
                  <input
                    autoFocus
                    className="tasks-name-input"
                    aria-label={`New name for ${l.name}`}
                    maxLength={80}
                    value={editing.name}
                    onChange={(event) =>
                      setEditing({ id: l.id, name: event.target.value })
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        // Cancel the rename only, not the whole dialog.
                        event.preventDefault();
                        event.stopPropagation();
                        setEditing(null);
                        setError(null);
                      }
                    }}
                  />
                  <button type="submit" disabled={!editing.name.trim()}>
                    Save
                  </button>
                </form>
              </li>
            ) : (
              <li key={l.id}>
                <span
                  className="tasks-list-dot"
                  aria-hidden="true"
                  style={tint(listColor(doc, l.id))}
                />
                <span className="tasks-manage-name" title={l.name}>
                  {l.name}
                </span>
                <button
                  aria-label={`Rename ${l.name}`}
                  onClick={() => {
                    setError(null);
                    setEditing({ id: l.id, name: l.name });
                  }}
                >
                  Rename
                </button>
                <button
                  className="danger"
                  aria-label={`Delete ${l.name}`}
                  onClick={() => setConfirming(l)}
                >
                  Delete
                </button>
              </li>
            ),
          )}
      </ul>
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button onClick={onClose}>Done</button>
      </div>
    </Dialog>
  );
}
