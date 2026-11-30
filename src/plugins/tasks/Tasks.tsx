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
import { Menu, type MenuItem } from "../../components/Menu";
import { ChevronIcon, CloseIcon, GripIcon } from "../../components/Icons";
import {
  priorities,
  priorityLabel,
  statuses,
  statusLabel,
  type Mode,
  type Status,
  type Selection,
  type Task,
  type TasksDocument,
} from "../../services/tasks";
import {
  allLabels,
  anchors,
  groups,
  isCollapsed,
  jiraColumns,
  jiraStarted,
  labelColor,
  localDateTime,
  loggedShare,
  priorityLevel,
  projectColors,
  projectKey,
  type PriorityLevel,
  sameSelection,
  selection,
  selectionName,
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
import { preferencesBackend } from "../../services/preferences";
import {
  taskAgentsBackend,
  type AgentModel,
  type AgentProvider,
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
import { taskJiraBackend } from "../../services/taskJira";
/** A label's color for its chip. */
const tint = (color: string) => ({ "--label-color": color }) as CSSProperties;
import {
  commit,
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
  | { kind: "delete-task"; task: Task }
  | { kind: "clear-done"; tasks: Task[]; scope: string }
  | null;
/** A section key: a status on the local board, `jira:<column>` on the JIRA board. */
type DropTarget = { section: string; index: number };
interface Drag {
  id: string;
  from: string;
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

/** Where a task comes from: the JIRA board or Mozaik. */
const sourceLabel = (task: Task) =>
  task.jira ? `JIRA ${task.jira.key}` : "Local";
const priorityText = (task: Task) =>
  task.jira
    ? task.jira.priorityName || "No priority"
    : priorityLabel[task.priority];
/** Chevrons up for the high levels, down for the low ones, two lines for medium (as JIRA draws them). */
const priorityPaths: Record<PriorityLevel, string> = {
  highest: "M2 6.5L6 3l4 3.5M2 10L6 6.5l4 3.5",
  high: "M2 8L6 4.5 10 8",
  medium: "M2.5 4.5h7M2.5 7.5h7",
  low: "M2 4L6 7.5 10 4",
  lowest: "M2 2L6 5.5l4-3.5M2 5.5L6 9l4-3.5",
};

/** A card's priority: an icon in its color, named for screen readers and on hover. */
function PriorityIcon({ level, name }: { level: PriorityLevel; name: string }) {
  return (
    <span
      className={`task-priority priority-${level}`}
      role="img"
      aria-label={`Priority: ${name}`}
      title={`Priority: ${name}`}
    >
      <svg
        viewBox="0 0 12 12"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={priorityPaths[level]} />
      </svg>
    </span>
  );
}

/** A board's section: a status of the local board or a column of the JIRA board. */
interface Section {
  key: string;
  name: string;
  /** The status, or the JIRA column's status category. */
  status: Status;
  tasks: Task[];
  /** The JIRA column's index; null for local sections and JIRA's Other column. */
  column: number | null;
  local: boolean;
}
function sectionsOf(
  doc: TasksDocument,
  grouped: Record<Status, Task[]>,
  selected: Selection,
) {
  if (doc.preferences.mode !== "jira")
    return statuses.map((status): Section => ({
      key: status,
      name: statusLabel[status],
      status,
      tasks: grouped[status],
      column: null,
      local: true,
    }));
  return jiraColumns(doc, selected).map((column): Section => ({
    key: `jira:${column.index ?? "other"}`,
    name: column.name,
    status: column.category,
    tasks: column.tasks,
    column: column.index,
    local: false,
  }));
}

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
  const screen = view?.screen;
  const task =
    doc && screen?.kind === "task"
      ? doc.tasks.find((t) => t.id === screen.id)
      : undefined;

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

  const local = doc?.preferences.mode !== "jira";
  commands.current = !doc
    ? []
    : local
      ? [
          {
            label: "New Task",
            action: () => {
              pendingAdd.current = true;
              navigate(instanceId, { kind: "list" });
              setAddRequest((n) => n + 1);
            },
          },
          { label: "Clear Done Tasks…", action: () => askClearDone(doc, ask) },
          { label: "Show JIRA Board", action: () => void showMode("jira") },
        ]
      : [
          {
            label: "Refresh JIRA Board",
            action: () => void tasks.jiraRefresh(),
          },
          { label: "Show Local Tasks", action: () => void showMode("local") },
        ];
  /** Switching boards closes the shown card once its edits are saved. */
  async function showMode(mode: Mode) {
    if (task && !(await saveDrafts(task.id))) return;
    navigate(instanceId, { kind: "list" });
    void tasks.setMode(mode);
  }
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
        showMode={(mode) => void showMode(mode)}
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
      {prompt?.kind === "clear-done" && (
        <ClearDoneDialog
          tasks={prompt.tasks}
          scope={prompt.scope}
          onClose={closePrompt}
        />
      )}
      {prompt?.kind === "delete-task" && (
        <Dialog title="Delete task" onCancel={closePrompt}>
          {prompt.task.jira ? (
            <p>
              Mozaik's copy of {prompt.task.jira.key} goes; the issue stays in
              JIRA.
            </p>
          ) : (
            <p>
              “{prompt.task.title}” will be deleted permanently. This cannot be
              undone.
            </p>
          )}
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

/** Clear Done asks first, for the Done tasks the panel shows (all, unlabeled or one label). */
function askClearDone(doc: TasksDocument, ask: (prompt: Prompt) => void) {
  const selected = selection(doc);
  const done = groups(doc, selected).done;
  if (done.length === 0) return;
  ask({
    kind: "clear-done",
    tasks: done,
    scope:
      selected.kind === "all"
        ? ""
        : selected.kind === "unlabeled"
          ? " without a label"
          : ` with the label “${selected.name}”`,
  });
}

function ClearDoneDialog({
  tasks: done,
  scope,
  onClose,
}: {
  tasks: Task[];
  scope: string;
  onClose: () => void;
}) {
  const withAgents = done.filter((t) => agentSessionFor(t.id)).length;
  const count = done.length === 1 ? "1 Done task" : `${done.length} Done tasks`;
  return (
    <Dialog title="Clear Done tasks" onCancel={onClose}>
      <p>
        {count}
        {scope} will be deleted permanently. This cannot be undone.
      </p>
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
  showMode,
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
  showMode: (mode: Mode) => void;
  pendingAdd: RefObject<boolean>;
  addRequest: number;
}) {
  const attention = useAgentAttention();
  const shown = selection(doc);
  // The selection is a new object with every document; its key keeps memos and effects.
  const shownKey = JSON.stringify(shown);
  const grouped = useMemo(() => groups(doc, shown), [doc, shownKey]);
  const projects = useMemo(() => projectColors(doc), [doc]);
  const mode: Mode = doc.preferences.mode === "jira" ? "jira" : "local";
  const sections = useMemo(
    () => sectionsOf(doc, grouped, shown),
    [doc, grouped, shownKey],
  );
  const sectionOf = (key: string) => sections.find((s) => s.key === key);
  const { jira } = useIntegrations();
  const jiraOn = jiraConnected(jira);
  const [refreshing, setRefreshing] = useState(false);
  async function refreshBoard() {
    setRefreshing(true);
    await tasks.jiraRefresh();
    setRefreshing(false);
  }
  // The JIRA board is read when it is shown (the panel opens on it, or the user switches).
  useEffect(() => {
    if (mode === "jira" && jiraOn) void refreshBoard();
  }, [mode, jiraOn]);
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
  // Adding moves with the selection: another label starts without an open quick add.
  useEffect(() => setAdding(null), [shownKey]);
  useEffect(() => {
    if (!pendingAdd.current) return;
    pendingAdd.current = false;
    if (mode === "local") setAdding("todo");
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
      ?.closest<HTMLElement>("[data-section]");
    if (!section || !root.current?.contains(section)) return null;
    const key = section.dataset.section!;
    const target = sectionOf(key);
    if (!target) return null;
    // A JIRA issue moves to another column (JIRA keeps the order); Other takes none.
    if (!target.local)
      return target.column === null || key === drag.current?.from
        ? null
        : { section: key, index: Infinity };
    // A collapsed section accepts drops at its end.
    if (isCollapsed(view.collapsed, key, target.status))
      return { section: key, index: Infinity };
    const rows = [
      ...section.querySelectorAll<HTMLElement>("[data-task]"),
    ].filter((row) => row.dataset.task !== id);
    const index = rows.findIndex((row) => {
      const box = row.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    return { section: key, index: index < 0 ? rows.length : index };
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
      from: sections.find((s) => s.tasks.includes(task))?.key ?? task.status,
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
    const target = sectionOf(d.target.section),
      from = sectionOf(d.from),
      task = doc.tasks.find((t) => t.id === d.id);
    if (!target || !task) return;
    const group = target.tasks,
      rest = group.filter((t) => t.id !== d.id);
    const index = Math.min(d.target.index, rest.length);
    if (
      target.key === d.from &&
      group.findIndex((t) => t.id === d.id) === index
    )
      return;
    // A JIRA issue's column changes in JIRA, through its transition.
    const column = target.column;
    const jiraMove =
      column !== null
        ? () => tasks.jiraMove(d.id, column, target.name)
        : undefined;
    // Dropping agent work on Done goes through the same checks and cleanup as its menu.
    const session =
      target.status === "done" &&
      from?.status !== "done" &&
      agentSessionFor(d.id);
    if (session) {
      void completeAgentTask(task, jiraMove);
      return;
    }
    if (jiraMove) {
      void jiraMove();
      return;
    }
    const { before, after } = anchors(rest, index);
    void tasks.move(d.id, target.status, before, after);
  }
  function rowKey(event: KeyboardEvent<HTMLButtonElement>, task: Task) {
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    const up = matches(event, "items.up");
    // An issue on the JIRA board is never deleted in Mozaik.
    if (matches(event, "items.delete") && !task.jira?.onBoard) {
      event.preventDefault();
      ask({ kind: "delete-task", task });
    } else if (!task.jira && (up || matches(event, "items.down"))) {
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

  const labels = allLabels(doc);
  const pick = (selected: Selection) => ({
    label: selectionName(selected),
    checked: sameSelection(shown, selected),
    action: () => void tasks.select(selected),
  });
  const pickerItems: MenuItem[] = [
    pick({ kind: "all" }),
    pick({ kind: "unlabeled" }),
    ...(labels.length > 0 ? ["separator" as const] : []),
    ...labels.map((name) => pick({ kind: "label", name })),
  ];
  const label = selectionName(shown);
  const rest = (key: string) =>
    (sectionOf(key)?.tasks ?? []).filter((t) => t.id !== dragView?.id);
  const dropBefore =
    dragView?.target &&
    rest(dragView.target.section)[dragView.target.index]?.id;
  const dragged = dragView
    ? sections.flatMap((s) => s.tasks).find((t) => t.id === dragView.id)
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
      {/* On the board: the title, the labels under it, and a footer with the issue key, the
          agent's state and the priority. In the list all of it is one row. */}
      <span className="task-title">{task.title}</span>
      {task.labels.length > 0 && (
        <span className="task-labels">
          {task.labels.map((name) => (
            <span
              key={name}
              className="task-label-name"
              style={tint(labelColor(name))}
            >
              {name}
            </span>
          ))}
        </span>
      )}
      <span className="task-card-foot">
        {/* A local board shows only local tasks: only JIRA issues name their source. */}
        {task.jira && (
          <span
            className={`task-source task-jira${task.jira.onBoard ? "" : " off-board"}`}
            style={tint(
              projects.get(projectKey(task.jira.key)) ?? "var(--muted)",
            )}
            title={
              task.jira.onBoard
                ? `${task.jira.statusName} in JIRA`
                : "No longer on your JIRA board; kept for its agent work"
            }
          >
            <span className="task-project" aria-hidden="true" />
            {task.jira.key}
            {!task.jira.onBoard && (
              <span className="task-off-board">off board</span>
            )}
          </span>
        )}
        <AgentBadge taskId={task.id} />
        {(!task.jira || task.jira.priorityName) && (
          <PriorityIcon
            level={
              task.jira ? priorityLevel(task.jira.priorityName) : task.priority
            }
            name={priorityText(task)}
          />
        )}
      </span>
    </>
  );
  const quickAdd = (status: Status) => (
    <QuickAdd
      status={status}
      labels={shown.kind === "label" ? [shown.name] : []}
      onClose={() => setAdding(null)}
    />
  );
  return (
    <div className={`tasks-list${dragView ? " dragging" : ""}`}>
      <div className="tasks-toolbar">
        <div className="tasks-modes" role="group" aria-label="Board">
          {(["local", "jira"] as const).map((m) => (
            <button
              key={m}
              aria-pressed={mode === m}
              data-autofocus={mode === m || undefined}
              title={
                m === "local"
                  ? "Your tasks in Mozaik"
                  : "Your issues on the JIRA board, as JIRA has them"
              }
              onClick={() => mode !== m && showMode(m)}
            >
              {m === "local" ? "Local" : "JIRA"}
            </button>
          ))}
        </div>
        {(mode === "local" || sections.length > 0) && (
          <button
            className="tasks-picker"
            aria-haspopup="menu"
            aria-expanded={!!picker}
            aria-label={`Label: ${label}`}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setPicker({ x: box.left, y: box.bottom + 2 });
            }}
          >
            <span>{label}</span>
            <ChevronIcon />
          </button>
        )}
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
        <Connections
          board={mode === "jira"}
          refreshing={refreshing}
          refresh={() => void refreshBoard()}
        />
      </div>
      {picker && (
        <Menu
          label="Labels"
          items={pickerItems}
          x={picker.x}
          y={picker.y}
          onClose={() => setPicker(null)}
        />
      )}
      {mode === "jira" && sections.length === 0 ? (
        <div className="tasks-state">
          <p className="muted">
            {!jiraOn
              ? "Connect JIRA in Settings → Tasks to see your issues on its board."
              : refreshing
                ? "Reading the JIRA board…"
                : "The JIRA board has not been read yet."}
          </p>
          {jiraOn && !refreshing && (
            <button onClick={() => void refreshBoard()}>Refresh</button>
          )}
        </div>
      ) : (
        <div
          className="tasks-sections"
          style={{ "--columns": sections.length } as CSSProperties}
        >
          {sections.map((section) => {
            const { key, status } = section;
            const collapsed = isCollapsed(view.collapsed, key, status);
            const heading = `tasks-${key.replace(":", "-")}`;
            const dropEnd =
              dragView?.target?.section === key &&
              dragView.target.index >= rest(key).length;
            return (
              <section
                key={key}
                className={`tasks-section${dropEnd ? " drop-end" : ""}`}
                data-section={key}
                aria-labelledby={heading}
              >
                <header className="tasks-section-header">
                  <button
                    id={heading}
                    className="tasks-toggle"
                    aria-expanded={!collapsed}
                    onClick={() => toggleSection(instanceId, key, status)}
                  >
                    <ChevronIcon />
                    <span>{section.name}</span>
                    <span className="tasks-count">{section.tasks.length}</span>
                  </button>
                  {section.local && (
                    <button
                      className="tasks-add-icon"
                      aria-label={`Add task to ${section.name}`}
                      title="Add task"
                      onClick={() => {
                        if (collapsed) toggleSection(instanceId, key, status);
                        setAdding(status);
                      }}
                    >
                      +
                    </button>
                  )}
                  {section.local &&
                    status === "done" &&
                    grouped.done.length > 0 && (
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
                      {section.tasks.map((task) => (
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
                              title={
                                task.jira
                                  ? "Drag to another column to move it in JIRA"
                                  : "Drag to reorder or change status"
                              }
                              onPointerDown={(e) => handleDown(e, task)}
                            >
                              <GripIcon />
                            </span>
                            <button
                              className="task-open"
                              title={task.title}
                              // The title first, although the labels lead visually.
                              aria-label={`${task.title}, ${sourceLabel(task)}, ${priorityText(task)}${task.labels
                                .map((name) => `, ${name}`)
                                .join("")}`}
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
                    {section.local && adding === status && quickAdd(status)}
                  </>
                )}
              </section>
            );
          })}
        </div>
      )}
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
 * worktree or pushed clone (keeps dirty or unpushed data as Cleanup Required) and moves a
 * local task; an unmerged merge request needs the user's explicit choice. A JIRA issue then
 * moves to the Done column the user chose (`then`). */
async function completeAgentTask(task: Task, then?: () => Promise<unknown>) {
  try {
    let result = await taskAgentsBackend.complete(task.id);
    if (!result.completed && result.warning) {
      if (!window.confirm(`${result.warning} Mark the task Done anyway?`))
        return;
      result = await taskAgentsBackend.complete(task.id, true);
    }
    if (result.warning) window.alert(result.warning);
    if (result.completed && then) await then();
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
  labels,
  onClose,
}: {
  status: Status;
  /** A task added while a label is shown gets that label. */
  labels: string[];
  onClose: () => void;
}) {
  const [title, setTitle] = useState(""),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  async function submit() {
    if (!title.trim() || busy) return;
    setBusy(true);
    const failure = await tasks.createTask(labels, status, title);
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
      await tasks.update(task.id, { status });
      return;
    }
    await completeAgentTask(task);
  }
  /** A JIRA issue's column: JIRA's transition, after the agent's Done checks. */
  async function changeColumn(index: number) {
    const column = doc.jiraBoard?.columns[index];
    if (!column) return;
    const move = () => tasks.jiraMove(task.id, index, column.name);
    if (column.category === "done" && task.status !== "done" && agentSession)
      await completeAgentTask(task, move);
    else await move();
  }
  const jiraColumn = task.jira
    ? (doc.jiraBoard?.columns.findIndex((c) =>
        c.statusIds.includes(task.jira!.statusId),
      ) ?? -1)
    : -1;
  // A description draft in wiki markup is previewed through Rust's converter.
  const [wikiPreview, setWikiPreview] = useState<string | null>(null);
  const wikiDraft = task.jira ? description?.value : undefined;
  useEffect(() => {
    if (wikiDraft === undefined || mode !== "preview") return;
    let live = true;
    void taskJiraBackend
      .preview(wikiDraft)
      .then((markdown) => live && setWikiPreview(markdown))
      .catch(() => live && setWikiPreview(null));
    return () => {
      live = false;
    };
  }, [wikiDraft, mode]);
  const previewSource =
    task.jira && wikiDraft !== undefined
      ? (wikiPreview ?? "")
      : (description?.value ?? task.descriptionMarkdown);
  const savedDescription = task.jira
    ? task.jira.descriptionWiki
    : task.descriptionMarkdown;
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
  ) => (
    <label>
      <span>{label}</span>
      <select value={value} onChange={(event) => change(event.target.value)}>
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
        <span
          className="task-detail-key"
          title={
            task.jira
              ? "Changes here are saved in JIRA; JIRA's newer changes are never overwritten"
              : undefined
          }
        >
          {task.jira ? `JIRA · ${task.jira.key}` : "Local"}
        </span>
        <span className="task-save-state" role="status">
          {state}
        </span>
        {description?.error && (
          <button onClick={() => void commit(task.id, "descriptionMarkdown")}>
            Retry
          </button>
        )}
        {(!task.jira || !task.jira.onBoard) && (
          <button className="danger" onClick={remove}>
            Delete
          </button>
        )}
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
              {/* Named as Status and Priority are; the fields keep their own accessible names. */}
              <span className="task-field-name" aria-hidden="true">
                Title
              </span>
              <input
                ref={titleField}
                className="task-title-input"
                aria-label="Task title"
                aria-invalid={!!title?.error}
                maxLength={task.jira ? 255 : 500}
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
              {title?.error && (
                <p className="tasks-error" role="alert">
                  {title.error}
                </p>
              )}
              <div className="task-fields">
                {task.jira
                  ? select(
                      "Status",
                      jiraColumn < 0 ? "" : String(jiraColumn),
                      [
                        ...(jiraColumn < 0
                          ? [["", task.jira.statusName] as [string, string]]
                          : []),
                        ...(doc.jiraBoard?.columns ?? []).map(
                          (c, i): [string, string] => [String(i), c.name],
                        ),
                      ],
                      (index) => index && void changeColumn(Number(index)),
                    )
                  : select(
                      "Status",
                      task.status,
                      statuses.map((s) => [s, statusLabel[s]]),
                      (status) => void changeStatus(status as Status),
                    )}
                {task.jira
                  ? select(
                      "Priority",
                      task.jira.priorityId,
                      [
                        ...(doc.jiraBoard?.priorities.some(
                          (p) => p.id === task.jira!.priorityId,
                        )
                          ? []
                          : [
                              [
                                task.jira.priorityId,
                                task.jira.priorityName || "None",
                              ] as [string, string],
                            ]),
                        ...(doc.jiraBoard?.priorities ?? []).map(
                          (p): [string, string] => [p.id, p.name],
                        ),
                      ],
                      (priorityId) =>
                        priorityId &&
                        void tasks.jiraEdit(task.id, { priorityId }),
                    )
                  : select(
                      "Priority",
                      task.priority,
                      priorities.map((p) => [p, priorityLabel[p]]),
                      (priority) =>
                        void tasks.update(task.id, {
                          priority: priority as Task["priority"],
                        }),
                    )}
                {/* Beside Priority; it wraps under them when the panel is narrow. */}
                <LabelsField doc={doc} task={task} />
              </div>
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
                      aria-label={
                        task.jira
                          ? "Description (JIRA wiki markup)"
                          : "Description (Markdown)"
                      }
                      placeholder={
                        task.jira
                          ? "Add a description in JIRA wiki markup"
                          : "Add a description in Markdown"
                      }
                      spellCheck={false}
                      value={description?.value ?? savedDescription}
                      onChange={(event) =>
                        setDraft(
                          task.id,
                          "descriptionMarkdown",
                          event.target.value,
                        )
                      }
                      onBlur={() => void commit(task.id, "descriptionMarkdown")}
                    />
                  ) : (
                    <Markdown
                      source={previewSource}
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
              {task.jira && <TimeTrackingField key={task.id} task={task} />}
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

/** What Cancel confirms: the session and its folder go (Rust keeps a folder with changes),
 * and Start work shows again. */
function cancelQuestion(session: AgentSessionData) {
  const kept =
    session.workspace.mode === "local"
      ? `The worktree is removed; branch ${session.workspace.workspace.branch} and its commits stay.`
      : session.workspace.workspace.mergeRequestUrl
        ? "The task's clone is removed; the merge request stays on GitLab."
        : "The task's clone is removed.";
  return `End this agent session and start the work again? ${kept} A folder with uncommitted or unpushed changes is kept and the session stays.`;
}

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
        {(resumable || (!done && session.state === "failed")) && (
          <button
            disabled={busy}
            title="End this session and start the work again"
            onClick={() => {
              if (window.confirm(cancelQuestion(session)))
                void act(() => taskAgentsBackend.discard(session.taskId));
            }}
          >
            Cancel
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

/** The toolbar's right side: the connections Settings → Tasks saved, and on the JIRA board
 * its Refresh. */
function Connections({
  board,
  refreshing,
  refresh,
}: {
  board: boolean;
  refreshing: boolean;
  refresh: () => void;
}) {
  const { gitlab, jira } = useIntegrations();
  const gitlabOn = gitlabConnected(gitlab);
  const jiraOn = jiraConnected(jira);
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
      {board && (
        <button
          type="button"
          disabled={!jiraOn || refreshing}
          title={
            jiraOn
              ? "Read the board and your issues from JIRA again"
              : "Connect JIRA in Settings → Tasks first"
          }
          onClick={refresh}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      )}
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

/** The branch name rule of Settings → Tasks, followed as it changes. */
function useBranchRule() {
  const [rule, setRule] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void preferencesBackend
      .get()
      .then((preferences) => live && setRule(preferences.taskBranchRule))
      .catch(() => {});
    const unlisten = preferencesBackend.onChange(
      (preferences) => live && setRule(preferences.taskBranchRule),
    );
    return () => {
      live = false;
      void unlisten.then((stop) => stop());
    };
  }, []);
  return rule;
}

/** Whether a branch name matches the rule. A rule JavaScript cannot read (RE2 syntax it
 * lacks) is left to Rust's check on start. */
function followsRule(rule: string, branch: string) {
  try {
    return new RegExp(rule, "u").test(branch);
  } catch {
    return true;
  }
}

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
  // A typed name that is one of the repository's local branches checks that branch out;
  // any other name is a new branch from the base ref.
  const existingBranch = !!branches?.local.includes(branch.trim());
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new branch must follow the branch name rule (Rust checks it again on start).
  const branchRule = useBranchRule();
  const newBranch =
    mode === "local"
      ? existingBranch
        ? ""
        : branch.trim()
      : sourceBranch.trim();
  const ruleRefuses =
    !!branchRule && !!newBranch && !followsRule(branchRule, newBranch);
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
          branch: branch.trim(),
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
  /** The group may hold many projects: they are picked in the palette, which searches them. */
  async function chooseProject() {
    if (!projects?.length) return;
    const choice = await pick(
      "Choose Project",
      projects.map((project) => ({
        id: String(project.id),
        label: project.pathWithNamespace,
        detail: project.name,
      })),
      projectId ? { selected: String(projectId) } : undefined,
    );
    if (!choice) return;
    setError(null);
    setProjectId(Number(choice));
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
          <div className="task-start-field">
            <span id="task-start-branch">Branch</span>
            <BranchField
              labelledBy="task-start-branch"
              value={branch}
              branches={branches?.local ?? []}
              current={branches?.current ?? null}
              onChange={setBranch}
            />
            {branches && branch.trim() && (
              <span className="task-start-hint" role="note">
                {existingBranch
                  ? "Existing branch: the agent works on it; Base ref is not used."
                  : baseRef
                    ? `New branch from ${baseRef}.`
                    : "New branch."}
              </span>
            )}
          </div>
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
            <input
              readOnly
              className="task-path-picker"
              disabled={!projects?.length}
              value={
                projects?.find((item) => item.id === projectId)
                  ?.pathWithNamespace ?? ""
              }
              placeholder={
                projects
                  ? `No projects in ${gitlab?.group}`
                  : "Loading projects…"
              }
              onClick={() => void chooseProject()}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                void chooseProject();
              }}
            />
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
      {ruleRefuses && (
        <p className="tasks-error" role="alert">
          The branch name does not follow the branch name rule of Settings →
          Tasks: <code>{branchRule}</code>
        </p>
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
            ruleRefuses ||
            !prompt.trim() ||
            (mode === "local"
              ? !repository ||
                !branch.trim() ||
                !branches ||
                (!existingBranch && !baseRef)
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

/**
 * A JIRA issue's time tracking, read only as JIRA keeps it, and Log work: the time spent,
 * when it started (now by default) and a comment, sent to JIRA only on the user's Log
 * (decision 039).
 */
function TimeTrackingField({ task }: { task: Task }) {
  const tracking = task.jira?.timeTracking;
  const [form, setForm] = useState<{
    spent: string;
    started: string;
    comment: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logging, setLogging] = useState(false);
  const spentField = useRef<HTMLInputElement>(null);
  const formOpen = form !== null;
  useEffect(() => {
    if (formOpen) spentField.current?.focus();
  }, [formOpen]);
  const share = tracking ? loggedShare(tracking) : null;
  const facts = tracking
    ? [
        ["Logged", tracking.timeSpent],
        ["Remaining", tracking.remainingEstimate],
        ["Estimate", tracking.originalEstimate],
      ].filter(([, value]) => value)
    : [];
  function open() {
    setError(null);
    setForm({ spent: "", started: localDateTime(new Date()), comment: "" });
  }
  async function log() {
    if (!form || logging) return;
    if (!form.spent.trim()) {
      setError("Enter the time spent, for example 2h 30m or 1d");
      return;
    }
    const started = jiraStarted(form.started);
    if (!started) {
      setError("Enter when the work started");
      return;
    }
    setLogging(true);
    const failure = await tasks.jiraLogWork(task.id, {
      timeSpent: form.spent,
      started,
      comment: form.comment,
    });
    setLogging(false);
    setError(failure);
    if (!failure) setForm(null);
  }
  return (
    <div className="task-time" role="group" aria-label="Time tracking">
      <span className="task-field-name" aria-hidden="true">
        Time tracking
      </span>
      <div className="task-time-box">
        {share !== null && (
          <div
            className="task-time-bar"
            role="meter"
            aria-label="Time logged"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
          >
            <span style={{ width: `${share * 100}%` }} />
          </div>
        )}
        <div className="task-time-row">
          <span className="task-time-facts">
            {facts.length === 0
              ? "No estimate or logged time"
              : facts.map(([name, value]) => (
                  <span key={name}>
                    <span className="muted">{name}</span> {value}
                  </span>
                ))}
          </span>
          {!form && (
            <button type="button" onClick={open}>
              Log work
            </button>
          )}
        </div>
        {form && (
          <form
            className="task-time-form"
            aria-label="Log work"
            onSubmit={(event) => {
              event.preventDefault();
              void log();
            }}
            onKeyDown={(event) => {
              // Escape cancels the form, not the details panel.
              if (event.key !== "Escape" || event.nativeEvent.isComposing)
                return;
              event.preventDefault();
              setForm(null);
              setError(null);
            }}
          >
            <div className="task-time-fields">
              <label>
                <span>Time spent</span>
                <input
                  ref={spentField}
                  placeholder="e.g. 2h 30m"
                  maxLength={40}
                  value={form.spent}
                  aria-invalid={!!error}
                  onChange={(event) => {
                    setForm({ ...form, spent: event.target.value });
                    setError(null);
                  }}
                />
              </label>
              <label>
                <span>Started</span>
                <input
                  type="datetime-local"
                  value={form.started}
                  onChange={(event) => {
                    setForm({ ...form, started: event.target.value });
                    setError(null);
                  }}
                />
              </label>
            </div>
            <label>
              <span>Comment</span>
              <textarea
                className="task-markdown"
                placeholder="Optional, in JIRA wiki markup"
                spellCheck={false}
                value={form.comment}
                onChange={(event) =>
                  setForm({ ...form, comment: event.target.value })
                }
              />
            </label>
            {error && (
              <p className="tasks-error" role="alert">
                {error}
              </p>
            )}
            <div className="task-start-actions">
              <button
                type="button"
                onClick={() => {
                  setForm(null);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="primary" disabled={logging}>
                {logging ? "Logging…" : "Log work"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

/** A task's labels: chips to remove and a field to add one (the labels in use on the same
 * board suggested). A JIRA issue's are saved in JIRA. */
function LabelsField({ doc, task }: { doc: TasksDocument; task: Task }) {
  const [text, setText] = useState("");
  const suggestions = `task-labels-${task.id}`;
  const save = (labels: string[]) =>
    void (task.jira
      ? tasks.jiraEdit(task.id, { labels })
      : tasks.update(task.id, { labels }));
  const known = allLabels(doc, task.jira ? "jira" : "local");
  function add() {
    const name = text.trim();
    setText("");
    if (name && !task.labels.includes(name)) save([...task.labels, name]);
  }
  return (
    <div className="task-labels-field" role="group" aria-label="Labels">
      <span className="task-field-name" aria-hidden="true">
        Labels
      </span>
      <div className="task-label-chips">
        {task.labels.map((name) => (
          <span
            key={name}
            className="task-label-name"
            style={tint(labelColor(name))}
          >
            {name}
            <button
              className="task-label-remove"
              aria-label={`Remove label ${name}`}
              onClick={() => save(task.labels.filter((l) => l !== name))}
            >
              ×
            </button>
          </span>
        ))}
        {
          <>
            <input
              className="task-label-input"
              aria-label="Add label"
              placeholder="Add label"
              list={suggestions}
              maxLength={task.jira ? 255 : 80}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onBlur={add}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  add();
                }
              }}
            />
            <datalist id={suggestions}>
              {known
                .filter((name) => !task.labels.includes(name))
                .map((name) => (
                  <option key={name} value={name} />
                ))}
            </datalist>
          </>
        }
      </div>
    </div>
  );
}

/**
 * A local task's branch: typed (a new branch) or picked from the repository's local branches
 * (an existing one). As Settings' font field, the list shows every branch when it opens and
 * filters only once the user types (a datalist would show only names matching the typed one).
 */
function BranchField({
  labelledBy,
  value,
  branches,
  current,
  onChange,
}: {
  labelledBy: string;
  value: string;
  branches: string[];
  current: string | null;
  onChange: (branch: string) => void;
}) {
  const list = `${labelledBy}-list`;
  // null: closed; "": every branch; otherwise the typed filter.
  const [filter, setFilter] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const typed = (filter ?? "").trim().toLowerCase();
  const shown = branches.filter((name) => name.toLowerCase().includes(typed));
  const open = filter !== null && shown.length > 0;
  const show = () => {
    setFilter("");
    setActive(Math.max(0, branches.indexOf(value.trim())));
  };
  const pick = (name: string) => {
    onChange(name);
    setFilter(null);
  };
  return (
    <div className="combo-field">
      <input
        type="text"
        role="combobox"
        aria-labelledby={labelledBy}
        aria-expanded={open}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${list}-${active}` : undefined}
        spellCheck={false}
        autoComplete="off"
        value={value}
        onClick={() => filter === null && show()}
        onBlur={() => setFilter(null)}
        onChange={(event) => {
          onChange(event.target.value);
          setFilter(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) return show();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((active + step + shown.length) % shown.length);
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            pick(shown[Math.min(active, shown.length - 1)]);
          } else if (event.key === "Escape" && open) {
            // Closes the list, not the dialog.
            event.preventDefault();
            event.stopPropagation();
            setFilter(null);
          }
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Show local branches"
        disabled={branches.length === 0}
        onMouseDown={(event) => {
          event.preventDefault();
          (event.currentTarget.previousSibling as HTMLInputElement).focus();
          if (open) setFilter(null);
          else show();
        }}
      >
        ▾
      </button>
      {open && (
        <div className="combo-list" role="listbox" id={list}>
          {shown.map((name, index) => (
            <div
              key={name}
              id={`${list}-${index}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? "active" : undefined}
              ref={(element) => {
                if (index === active)
                  element?.scrollIntoView({ block: "nearest" });
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(name);
              }}
              onMouseMove={() => index !== active && setActive(index)}
            >
              {name}
              {name === current && (
                <span className="muted"> · checked out</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
