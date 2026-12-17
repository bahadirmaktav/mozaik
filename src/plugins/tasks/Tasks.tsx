import {
  Fragment,
  useEffect,
  useId,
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
import {
  ChevronIcon,
  CloseIcon,
  GripIcon,
  RefreshIcon,
} from "../../components/Icons";
import {
  priorities,
  priorityLabel,
  statuses,
  statusLabel,
  type AgentDefaults,
  type Status,
  type Selection,
  type Task,
  type TasksDocument,
} from "../../services/tasks";
import {
  allLabels,
  anchors,
  branchSlug,
  branchTemplate,
  fillBranch,
  groups,
  labelAgentDefaults,
  isCollapsed,
  labelColor,
  agentPrompt,
  extraPrompt,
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
import { Select } from "./Select";
import { DateTimeField } from "./DateTimeField";
import {
  agentScheduleFor,
  agentSessionFor,
  agentStateLabel,
  mergedRequest,
  mergeRequestOf,
  refreshMergeRequests,
  useAgentAttention,
  useAgentSchedule,
  useAgentSession,
} from "./agentSessions";
import { browseFolder, pick, report } from "../contract/workspace";
import { baseName, plainPath } from "../../lib/paths";
import { windowBackend } from "../../services/windows";
import { preferencesBackend } from "../../services/preferences";
import {
  taskAgentsBackend,
  taskSchedulesBackend,
  type AgentModel,
  type AgentProvider,
  type AgentSchedule,
  type ScheduledStart,
  type LocalBranches,
  type StartLocalRequest,
  type StartRemoteRequest,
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
import {
  taskJiraBackend,
  type JiraSearchResult,
} from "../../services/taskJira";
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
  useJiraRefresh,
  useTasks,
  type TasksView,
} from "./store";

type Prompt =
  | { kind: "delete-task"; task: Task }
  | { kind: "clear-done"; tasks: Task[]; scope: string }
  | null;
/** A section key: its status. */
type DropTarget = { section: string; index: number };
/** What a new task is: one typed here, or a JIRA issue the user picks. */
type AddKind = "local" | "jira";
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

/** Where a task comes from: JIRA or Mozaik. */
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

/** A card's priority: an icon in its color, named for screen readers and on hover. Without a
 * name it only decorates a field that already says the priority (the details). */
function PriorityIcon({
  level,
  name,
}: {
  level: PriorityLevel;
  name?: string;
}) {
  return (
    <span
      className={`task-priority priority-${level}`}
      {...(name
        ? {
            role: "img",
            "aria-label": `Priority: ${name}`,
            title: `Priority: ${name}`,
          }
        : { "aria-hidden": true })}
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

/** A column of the board: one status. */
interface Section {
  key: string;
  name: string;
  status: Status;
  tasks: Task[];
}
const sectionsOf = (grouped: Record<Status, Task[]>) =>
  statuses.map((status): Section => ({
    key: status,
    name: statusLabel[status],
    status,
    tasks: grouped[status],
  }));

export default function TasksPanel({ instanceId, focused }: ViewProps) {
  const { document: doc, loading, loadError, view } = useTasks(instanceId);
  const root = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState<Prompt>(null);
  const opener = useRef<Element | null>(null);
  // New Task from the palette: the list screen opens its quick add once it is shown.
  const pendingAdd = useRef<AddKind | null>(null);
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

  const { jira } = useIntegrations();
  const jiraOn = jiraConnected(jira);
  const addTask = (kind: AddKind) => {
    pendingAdd.current = kind;
    navigate(instanceId, { kind: "list" });
    setAddRequest((n) => n + 1);
  };
  commands.current = !doc
    ? []
    : [
        { label: "New Task", action: () => addTask("local") },
        ...(jiraOn
          ? [
              { label: "Add JIRA Task", action: () => addTask("jira") },
              {
                label: "Refresh JIRA Tasks",
                action: () => void tasks.jiraRefresh(),
              },
            ]
          : []),
        { label: "Clear Done Tasks…", action: () => askClearDone(doc, ask) },
      ];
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
      <ListScreen
        doc={doc}
        view={view}
        instanceId={instanceId}
        root={root}
        openId={task?.id ?? null}
        // A press on the board beside the cards closes the open card's details.
        closeOpen={() => task && setCloseRequest((n) => n + 1)}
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
              {prompt.task.jira.key} goes from the board; the issue stays in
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
  closeOpen,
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
  closeOpen: () => void;
  open: (id: string) => void;
  ask: (prompt: Prompt) => void;
  pendingAdd: RefObject<AddKind | null>;
  addRequest: number;
}) {
  const attention = useAgentAttention();
  const shown = selection(doc);
  // The selection is a new object with every document; its key keeps memos and effects.
  const shownKey = JSON.stringify(shown);
  const grouped = useMemo(() => groups(doc, shown), [doc, shownKey]);
  const projects = useMemo(() => projectColors(doc), [doc]);
  const sections = useMemo(() => sectionsOf(grouped), [grouped]);
  const sectionOf = (key: string) => sections.find((s) => s.key === key);
  const { jira } = useIntegrations();
  const jiraOn = jiraConnected(jira);
  const hasJira = doc.tasks.some((t) => t.jira);
  // The JIRA tasks are read again when the panel opens (and on Refresh); nothing polls.
  useEffect(() => {
    if (jiraOn && hasJira) void tasks.jiraRefresh();
  }, [jiraOn]);
  // The merge requests of the tasks in In Review are read again as the board opens (a merge
  // on GitLab shows on the card); nothing polls.
  useEffect(() => {
    void refreshMergeRequests(
      doc.tasks.filter((t) => t.status === "in_review").map((t) => t.id),
    );
  }, []);
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const [adding, setAdding] = useState<{
    status: Status;
    kind: AddKind;
  } | null>(null);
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
    const kind = pendingAdd.current;
    if (!kind) return;
    pendingAdd.current = null;
    setAdding({ status: "todo", kind });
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
    const { before, after } = anchors(rest, index);
    void changeColumn(doc, task, target.status, () =>
      tasks.move(d.id, target.status, before, after),
    );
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
        {/* Only JIRA tasks name their source: the issue key in its project's color. */}
        {task.jira && (
          <span
            className={`task-source task-jira${task.jira.missing ? " off-board" : ""}`}
            style={tint(
              projects.get(projectKey(task.jira.key)) ?? "var(--muted)",
            )}
            title={
              task.jira.missing
                ? "JIRA did not return this issue on the last refresh"
                : `${task.jira.statusName} in JIRA`
            }
          >
            <span className="task-project" aria-hidden="true" />
            {task.jira.key}
            {task.jira.missing && (
              <span className="task-off-board">not found</span>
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
  const quickAdd = (status: Status, kind: AddKind) => (
    <QuickAdd
      key={kind}
      status={status}
      kind={jiraOn ? kind : "local"}
      jira={jiraOn}
      onBoard={doc.tasks.flatMap((t) => (t.jira ? [t.jira.key] : []))}
      labels={shown.kind === "label" ? [shown.name] : []}
      setKind={(next) => setAdding({ status, kind: next })}
      onClose={() => setAdding(null)}
    />
  );
  return (
    <div
      className={`tasks-list${dragView ? " dragging" : ""}`}
      onPointerDown={(event) => {
        // Cards open (or switch) the details themselves; a menu or dialog keeps them.
        const target = event.target as Element;
        if (
          event.button === 0 &&
          event.currentTarget.contains(target) &&
          !target.closest(".task-row, .menu, [role=dialog]")
        )
          closeOpen();
      }}
    >
      <div className="tasks-toolbar">
        <button
          className="tasks-picker"
          data-autofocus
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
        <Connections board={hasJira} />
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
      {
        <div
          className="tasks-sections"
          style={{ "--columns": sections.length } as CSSProperties}
        >
          {sections.map((section) => {
            const { key, status } = section;
            const collapsed = isCollapsed(view.collapsed, key, status);
            const heading = `tasks-${key}`;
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
                  <button
                    className="tasks-add-icon"
                    aria-label={`Add task to ${section.name}`}
                    title="Add task"
                    onClick={() => {
                      if (collapsed) toggleSection(instanceId, key, status);
                      setAdding({ status, kind: "local" });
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
                              title="Drag to reorder or change status"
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
                    {adding?.status === status && quickAdd(status, adding.kind)}
                  </>
                )}
              </section>
            );
          })}
        </div>
      }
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

/** Finish, or a move to Done, of a task with agent work (decision 047): never held back by
 * the merge request. Rust pulls the task branch, reads the merge request, moves the task to
 * Done, and either has the agent write the JIRA report (the session closes when it is sent)
 * or closes the session at once; a folder with unpushed or uncommitted work is kept. What
 * went wrong is the workspace's notice. */
async function completeAgentTask(task: Task) {
  try {
    const result = await taskAgentsBackend.complete(task.id);
    if (result.warning) report(result.warning);
  } catch (failure) {
    report(failureText(failure));
  }
}

/** What a move by hand that only the agent makes says (Rust refuses it too). */
const agentMoveRefusal =
  "A task with agent work moves with its agent: Finish (or a move to Done) takes it from In Review.";

/**
 * A task moved to another column by hand, on the board or with its Status (decision 047).
 * A task with agent work only goes from In Review to Done (Finish); its other moves are its
 * agent's. A task without agent work moves freely, but To Do → In Progress starts its agent
 * when Start work choices were kept for it. `move` places it (or changes its status).
 */
async function changeColumn(
  doc: TasksDocument,
  task: Task,
  status: Status,
  move: () => Promise<unknown>,
) {
  if (status === task.status) {
    await move();
    return;
  }
  if (agentSessionFor(task.id)) {
    if (task.status === "in_review" && status === "done")
      await completeAgentTask(task);
    else report(agentMoveRefusal);
    return;
  }
  if (
    task.status === "todo" &&
    status === "in_progress" &&
    (await startKept(doc, task)) !== "none"
  )
    return;
  await move();
}

/**
 * Start work with the choices kept for the task: those made in its details, or else those
 * its label kept, which the details offer too; the prompt as the details show it. "none":
 * nothing was kept, so the card just moves. A start that cannot run is reported and the card
 * stays in To Do. A start waiting for its time is replaced by this one.
 */
async function startKept(
  doc: TasksDocument,
  task: Task,
): Promise<"none" | "started" | "failed"> {
  const slug = branchSlug(task);
  const label = task.agentStart ? null : labelAgentDefaults(doc, task);
  const kept: AgentDefaults | null =
    task.agentStart ??
    (label && {
      ...label.defaults,
      branch: label.defaults.branch
        ? fillBranch(label.defaults.branch, slug)
        : undefined,
    });
  if (!kept) return "none";
  const branch = kept.branch?.trim() || `mozaik/${slug}`;
  const picked = { model: kept.model ?? null, effort: kept.effort ?? null };
  try {
    if (draftOf(task.id, "agentPrompt")) await commit(task.id, "agentPrompt");
    const current = doc.tasks.find((item) => item.id === task.id) ?? task;
    const extra = extraPrompt(current);
    const prompt = agentPrompt(current, extra);
    const replaceSchedule = async () => {
      if (agentScheduleFor(task.id)) await taskSchedulesBackend.cancel(task.id);
    };
    if (kept.mode === "local") {
      if (!kept.repository)
        throw new Error("Choose the repository in the task's details first");
      const branches = await taskAgentsBackend.localBranches(kept.repository);
      const existingBranch = branches.local.includes(branch);
      const baseRef = kept.baseRef || branches.current || "";
      if (!existingBranch && !baseRef)
        throw new Error("Choose the base ref in the task's details first");
      await replaceSchedule();
      await taskAgentsBackend.startLocal({
        taskId: task.id,
        provider: kept.provider,
        repository: kept.repository,
        baseRef,
        branch,
        existingBranch,
        prompt,
        extraPrompt: extra,
        ...picked,
      });
    } else {
      if (!kept.projectId || !kept.targetBranch)
        throw new Error(
          "Choose the project and target branch in the task's details first",
        );
      await replaceSchedule();
      await taskAgentsBackend.startRemote({
        taskId: task.id,
        provider: kept.provider,
        projectId: kept.projectId,
        targetBranch: kept.targetBranch,
        sourceBranch: branch,
        prompt,
        extraPrompt: extra,
        ...picked,
      });
    }
    return "started";
  } catch (failure) {
    report(`Start work: ${failureText(failure)}`);
    return "failed";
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

/**
 * A new task at the end of a column: a title typed here, or, with JIRA connected, one of the
 * user's open assigned JIRA issues found by searching (decision 040). The search runs as the
 * user types (after a pause) and once when the JIRA form opens; nothing is kept.
 */
function QuickAdd({
  status,
  kind,
  jira,
  onBoard,
  labels,
  setKind,
  onClose,
}: {
  status: Status;
  kind: AddKind;
  /** JIRA is connected: the form offers JIRA issues. */
  jira: boolean;
  /** Issue keys already on the board, which cannot be added again. */
  onBoard: string[];
  /** A task added while a label is shown gets that label. */
  labels: string[];
  setKind: (kind: AddKind) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(""),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<JiraSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const list = useId();
  useEffect(() => {
    if (kind !== "jira") return;
    let live = true;
    const timer = window.setTimeout(
      async () => {
        setSearching(true);
        try {
          const found = await taskJiraBackend.search(query);
          if (!live) return;
          setResults(found);
          setActive(0);
          setError(null);
        } catch (failure) {
          if (live) setError(failureText(failure));
        } finally {
          if (live) setSearching(false);
        }
      },
      query.trim() ? 400 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, query]);
  async function add(issue: JiraSearchResult | undefined) {
    if (!issue || busy || onBoard.includes(issue.key)) return;
    setBusy(true);
    const failure = await tasks.jiraAdd(issue.key, status);
    setBusy(false);
    setError(failure);
  }
  async function submit() {
    if (kind === "jira") return add(results?.[active]);
    if (!title.trim() || busy) return;
    setBusy(true);
    const failure = await tasks.createTask(labels, status, title);
    setBusy(false);
    setError(failure);
    if (!failure) setTitle("");
  }
  const typed = kind === "jira" ? query : title;
  return (
    <form
      ref={form}
      className="tasks-quick-add"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onBlur={(event) => {
        if (!typed.trim() && !form.current?.contains(event.relatedTarget))
          onClose();
      }}
      onKeyDown={(event) => {
        // Keys that confirm or cancel an IME composition are not commands.
        if (event.nativeEvent.isComposing) {
          if (event.key === "Enter") event.preventDefault();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (
          kind === "jira" &&
          results?.length &&
          (event.key === "ArrowDown" || event.key === "ArrowUp")
        ) {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActive((index) =>
            Math.min(results.length - 1, Math.max(0, index + step)),
          );
        }
      }}
    >
      {jira && (
        <div
          className="task-modes tasks-add-kind"
          role="group"
          aria-label="New task from"
        >
          {(["local", "jira"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={kind === option}
              onClick={() => {
                setError(null);
                setKind(option);
              }}
            >
              {option === "local" ? "Local" : "JIRA"}
            </button>
          ))}
        </div>
      )}
      {kind === "local" ? (
        <input
          autoFocus
          aria-label={`New task in ${statusLabel[status]}`}
          placeholder="Task title"
          value={title}
          maxLength={500}
          onChange={(event) => setTitle(event.target.value)}
        />
      ) : (
        <>
          <input
            autoFocus
            role="combobox"
            aria-label={`Add a JIRA issue to ${statusLabel[status]}`}
            aria-expanded={!!results?.length}
            aria-controls={list}
            aria-autocomplete="list"
            aria-activedescendant={
              results?.length ? `${list}-${active}` : undefined
            }
            placeholder="Search your open JIRA issues"
            value={query}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
          />
          {!!results?.length && (
            <ul id={list} role="listbox" className="tasks-jira-results">
              {results.map((issue, index) => {
                const added = onBoard.includes(issue.key);
                return (
                  <li
                    key={issue.key}
                    id={`${list}-${index}`}
                    role="option"
                    aria-selected={index === active}
                    aria-disabled={added || undefined}
                    className={index === active ? "active" : undefined}
                    // The search field keeps the focus, so the form stays open.
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => void add(issue)}
                  >
                    <span className="task-jira-result-key">{issue.key}</span>
                    <span className="task-jira-result-summary">
                      {issue.summary}
                    </span>
                    <span className="task-jira-result-status">
                      {added ? "On the board" : issue.statusName}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted tasks-jira-search-state" role="status">
            {searching
              ? "Searching JIRA…"
              : results?.length === 0
                ? "No open issue assigned to you matches."
                : ""}
          </p>
        </>
      )}
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

const DETAIL_WIDTH = "--task-detail-width";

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
  const agentSchedule = useAgentSchedule(task.id);
  const title = draftOf(task.id, "title"),
    description = draftOf(task.id, "descriptionMarkdown");
  const [mode, setMode] = useState<"edit" | "preview">(
    task.descriptionMarkdown ? "preview" : "edit",
  );
  // The width the user dragged the details to, for every card (CSS keeps it in bounds).
  const panel = useRef<HTMLElement>(null);
  const dragged = useRef(false);
  const [width, setWidth] = useState(
    () => Number(localStorage.getItem(DETAIL_WIDTH)) || null,
  );
  function keepWidth(next: number | null) {
    if (next) localStorage.setItem(DETAIL_WIDTH, String(next));
    else {
      localStorage.removeItem(DETAIL_WIDTH);
      panel.current!.style.removeProperty(DETAIL_WIDTH);
    }
    setWidth(next);
  }
  const titleField = useRef<HTMLInputElement>(null);
  const statusField = useRef<HTMLSelectElement>(null);
  // Task, Agent and Session fold as Workspace Settings' sections do; all start open.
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
  useEffect(
    () =>
      (titleField.current ?? statusField.current)?.focus({
        preventScroll: true,
      }),
    [],
  );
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
    await changeColumn(doc, task, status, () =>
      tasks.update(task.id, { status }),
    );
  }
  const saving = !!(title?.saving || description?.saving);
  const state = saving
    ? "Saving…"
    : description?.error
      ? "Not saved"
      : title || description
        ? "Unsaved changes"
        : "Saved";
  // A JIRA task's header takes its project's color, as its key on the card.
  const projectColor = task.jira
    ? (projectColors(doc).get(projectKey(task.jira.key)) ?? null)
    : null;
  return (
    <aside
      ref={panel}
      className={`task-detail${closing ? " closing" : ""}${projectColor ? " in-project" : ""}`}
      style={{
        ...(projectColor ? tint(projectColor) : undefined),
        ...(width ? { [DETAIL_WIDTH]: `${width}px` } : undefined),
      }}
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
      <div
        className="task-detail-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize task details"
        title="Drag to resize; double-click for the default width"
        tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          // Set on the element alone: nothing renders again while dragging.
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          dragged.current = true;
          panel.current!.style.setProperty(
            DETAIL_WIDTH,
            `${panel.current!.getBoundingClientRect().right - event.clientX}px`,
          );
        }}
        onLostPointerCapture={() => {
          // A click alone keeps the default width.
          if (dragged.current) keepWidth(panel.current!.offsetWidth);
          dragged.current = false;
        }}
        onDoubleClick={() => keepWidth(null)}
        onKeyDown={(event) => {
          const step =
            event.key === "ArrowLeft"
              ? 32
              : event.key === "ArrowRight"
                ? -32
                : 0;
          if (!step) return;
          event.preventDefault();
          event.stopPropagation();
          keepWidth(panel.current!.offsetWidth + step);
        }}
      />
      <div className="tasks-toolbar">
        <span
          className={`task-detail-key${task.jira ? " jira" : ""}`}
          title={
            task.jira
              ? `${task.jira.url}\nRead only: JIRA's title, priority, labels and description`
              : undefined
          }
        >
          {projectColor && <span className="task-project" aria-hidden="true" />}
          <span>{task.jira ? `JIRA · ${task.jira.key}` : "Local"}</span>
        </span>
        {task.jira && (
          <span className="task-jira-status" title="The issue's status in JIRA">
            {task.jira.missing
              ? "Not found in JIRA"
              : task.jira.statusName || "No status"}
          </span>
        )}
        <span className="task-save-state" role="status">
          {state}
        </span>
        {description?.error && (
          <button onClick={() => void commit(task.id, "descriptionMarkdown")}>
            Retry
          </button>
        )}
        <button
          className="danger"
          title={
            task.jira
              ? "Remove from the board; the issue stays in JIRA"
              : undefined
          }
          onClick={remove}
        >
          {task.jira ? "Remove" : "Delete"}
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
              {/* Named as Status and Priority are; the fields keep their own accessible names. */}
              <span className="task-field-name" aria-hidden="true">
                Title
              </span>
              {task.jira ? (
                // A JIRA task's title, priority, labels and description are JIRA's, read only.
                <p className="task-title-text" aria-label="Task title">
                  {task.title}
                </p>
              ) : (
                <>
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
                  {title?.error && (
                    <p className="tasks-error" role="alert">
                      {title.error}
                    </p>
                  )}
                </>
              )}
              <div className="task-fields">
                {/* The board's column; for a JIRA task too, JIRA's status is not changed. */}
                <label>
                  <span>Status</span>
                  <Select
                    ref={statusField}
                    value={task.status}
                    onChange={(event) =>
                      void changeStatus(event.target.value as Status)
                    }
                  >
                    {statuses.map((s) => (
                      <option
                        key={s}
                        value={s}
                        // Agent work changes column with its agent; the user only
                        // finishes it from In Review.
                        disabled={
                          !!agentSession &&
                          s !== task.status &&
                          !(task.status === "in_review" && s === "done")
                        }
                      >
                        {statusLabel[s]}
                      </option>
                    ))}
                  </Select>
                </label>
                {task.jira ? (
                  <div className="task-readonly-field">
                    <span>Priority</span>
                    <span className="task-readonly-value">
                      {task.jira.priorityName && (
                        <PriorityIcon
                          level={priorityLevel(task.jira.priorityName)}
                        />
                      )}
                      {task.jira.priorityName || "None"}
                    </span>
                  </div>
                ) : (
                  // The card's icon inside the select, before the chosen level.
                  <label>
                    <span>Priority</span>
                    <span className="task-priority-select">
                      <PriorityIcon level={task.priority} />
                      <Select
                        value={task.priority}
                        onChange={(event) =>
                          void tasks.update(task.id, {
                            priority: event.target.value as Task["priority"],
                          })
                        }
                      >
                        {priorities.map((p) => (
                          <option key={p} value={p}>
                            {priorityLabel[p]}
                          </option>
                        ))}
                      </Select>
                    </span>
                  </label>
                )}
                {/* Beside Priority; it wraps under them when the panel is narrow. */}
                {task.jira ? (
                  <div
                    className="task-labels-field"
                    role="group"
                    aria-label="Labels"
                  >
                    <span className="task-field-name" aria-hidden="true">
                      Labels
                    </span>
                    <div className="task-label-chips">
                      {task.labels.length === 0 && (
                        <span className="muted">None</span>
                      )}
                      {task.labels.map((name) => (
                        <span
                          key={name}
                          className="task-label-name"
                          style={tint(labelColor(name))}
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : (
                  <LabelsField doc={doc} task={task} />
                )}
              </div>
              {task.jira ? (
                <div className="task-description">
                  <span className="task-field-name" aria-hidden="true">
                    Description
                  </span>
                  <Markdown
                    source={task.jira.descriptionMarkdown}
                    className="task-preview task-jira-description"
                    label="JIRA description"
                    empty="No description in JIRA"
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
                <AgentSetup session={agentSession} />
              ) : agentSchedule ? (
                <ScheduledStart schedule={agentSchedule} />
              ) : (
                <StartWorkForm
                  key={task.id}
                  task={task}
                  kept={task.agentStart ? null : labelAgentDefaults(doc, task)}
                />
              )}
            </>
          )}
        </section>
        {/* The agent's work, once it started. */}
        {agentSession && (
          <section
            className="task-group"
            aria-labelledby={`task-group-session-${task.id}`}
          >
            <h3 className="task-group-title">
              <button
                type="button"
                id={`task-group-session-${task.id}`}
                aria-expanded={!closedGroups.has("session")}
                onClick={() => toggleGroup("session")}
              >
                <span aria-hidden>
                  {closedGroups.has("session") ? "▸" : "▾"}
                </span>{" "}
                Session
              </button>
            </h3>
            {!closedGroups.has("session") && (
              <AgentWork session={agentSession} task={task} />
            )}
          </section>
        )}
      </div>
    </aside>
  );
}

type AgentSessionData = import("../../services/taskAgents").AgentSession;

const providerName: Record<AgentProvider, string> = {
  codex: "Codex",
  claude: "Claude",
  opencode: "OpenCode",
};

/** What the agent was started with; read only once it started. */
function AgentSetup({ session }: { session: AgentSessionData }) {
  const { start } = session;
  const place = session.workspace;
  const picked = (value: string | null | undefined) =>
    start ? value || "Default" : "Not recorded";
  const rows: [string, string][] = [
    [
      "Workspace",
      place.mode === "local" ? "Local Repository" : "Remote Repository",
    ],
    ["Agent", providerName[session.provider]],
    ["Model", picked(start?.model)],
    ["Effort", picked(start?.effort)],
    ...(place.mode === "local"
      ? ([
          ["Repository", plainPath(place.workspace.repository)],
          ["Base ref", place.workspace.baseRef],
          ["Branch", place.workspace.branch],
        ] as [string, string][])
      : ([
          ["GitLab", place.workspace.gitlabOrigin],
          ["Project ID", String(place.workspace.projectId)],
          ["Target branch", place.workspace.targetBranch],
          ["Source branch", place.workspace.sourceBranch],
        ] as [string, string][])),
  ];
  return (
    <div className="task-agent-setup" role="region" aria-label="Agent settings">
      <dl className="task-schedule">
        {rows.map(([name, value]) => (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
      {start?.extraPrompt?.trim() && (
        <div className="task-start-field">
          <span>Additional prompt</span>
          <div className="task-description-box">
            <Markdown
              source={start.extraPrompt}
              className="task-preview"
              label="Additional prompt"
              empty=""
            />
          </div>
        </div>
      )}
    </div>
  );
}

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

/** GitLab's merge request states as the card and the details name them. */
const mergeRequestStates: Record<string, string> = {
  opened: "Open",
  merged: "Merged",
  closed: "Closed",
  locked: "Locked",
};
const mergeRequestLabel = (state: string | null) =>
  state ? (mergeRequestStates[state] ?? state) : "Unknown";

/** The state and the buttons that act on the session's work. */
function AgentActions({
  session,
  task,
  busy,
  act,
}: {
  session: AgentSessionData;
  task: Task;
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const done = task.status === "done";
  const merged = mergedRequest(session);
  const resumable =
    !done &&
    !merged &&
    (session.state === "cancelled" || session.state === "interrupted");
  const mr = mergeRequestOf(session);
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
        {finishable && (
          <button
            className="primary"
            disabled={busy}
            title="Mark the task Done: pull its branch, write the JIRA report if Tasks settings ask for one, then close the session"
            onClick={() =>
              void act(async () => {
                const result = await taskAgentsBackend.complete(session.taskId);
                if (result.warning) report(result.warning);
              })
            }
          >
            Finish
          </button>
        )}
      </span>
    </header>
  );
}

/** The task's agent in its details: its latest output (not the whole conversation), what it
 * waits for (an approval, answered here) and, in Review or once stopped, the next
 * instruction, which continues the same session. A merged merge request or Done ends that. */
function AgentWork({
  session,
  task,
}: {
  session: AgentSessionData;
  task: Task;
}) {
  const done = task.status === "done";
  const merged = mergedRequest(session);
  const working = session.state === "running" || session.state === "starting";
  const [text, setText] = useState("");
  const { busy, error, act } = useAgentAction();
  // The merge request's state is read again as the details open (a merge on GitLab shows).
  useEffect(() => {
    if (
      !done &&
      mergeRequestOf(session) &&
      !activeStates.includes(session.state)
    )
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
  const canSend =
    !done &&
    !merged &&
    !session.closing &&
    (session.state === "review" ||
      session.state === "cancelled" ||
      session.state === "interrupted");
  async function send() {
    if (!canSend || busy || !text.trim()) return;
    if (await act(() => taskAgentsBackend.followUp(session.taskId, text)))
      setText("");
  }
  return (
    <section className="task-agent-work" aria-label="Agent work">
      <AgentActions session={session} task={task} busy={busy} act={act} />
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
      {session.publishError && session.state === "publish_failed" && (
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
              session.closing
                ? "The agent writes the JIRA comment; the session closes after it"
                : done || session.state === "closed"
                  ? "The task is Done; this session is closed"
                  : merged
                    ? "The merge request was merged: Finish the task"
                    : canSend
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

/** The local date and time of a refresh, always as `05/12/2026-08:53`. */
function refreshTime(at: Date) {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(at.getDate())}/${two(at.getMonth() + 1)}/${at.getFullYear()}-${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** The toolbar's right side: the connections Settings → Tasks saved and, with JIRA tasks on
 * the board, their Refresh with the time of the last one. */
function Connections({ board }: { board: boolean }) {
  const { gitlab, jira } = useIntegrations();
  const { refreshing, refreshedAt } = useJiraRefresh();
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
        title={jiraOn ? jira!.origin! : "Not connected · Settings → Tasks"}
      >
        <span className="task-connection-dot" aria-hidden="true" />
        JIRA
        <span className="visually-hidden">
          {jiraOn ? " connected" : " not connected"}
        </span>
      </span>
      {board && (
        <span className="tasks-refresh">
          <button
            type="button"
            className={`tasks-refresh-button${refreshing ? " refreshing" : ""}`}
            // While it turns, presses do nothing and it keeps its look (no disabled flash).
            disabled={!jiraOn}
            aria-disabled={refreshing || undefined}
            aria-label="Refresh JIRA tasks"
            title={
              jiraOn
                ? "Read the JIRA tasks on the board from JIRA again"
                : "Connect JIRA in Settings → Tasks first"
            }
            onClick={() => {
              if (!refreshing) void tasks.jiraRefresh();
            }}
          >
            <RefreshIcon />
          </button>
          <span
            className="tasks-refresh-time"
            role="status"
            title="Last refresh"
          >
            {refreshedAt ? refreshTime(refreshedAt) : "Not refreshed"}
            {refreshing && (
              <span className="visually-hidden"> · refreshing</span>
            )}
          </span>
        </span>
      )}
    </div>
  );
}

/** Models per provider, asked once per session: listing Codex's starts its app-server. */
const agentModels = new Map<AgentProvider, Promise<AgentModel[]>>();
/** Cancelling replaces the schedule with the form. Keep exactly what that schedule contained
 * so the remounted form does not lose a typed branch (or any of its other choices). */
const cancelledScheduleStarts = new Map<
  string,
  { at: number; start: ScheduledStart }
>();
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
  String(failure)
    .replace(/^Error: /, "")
    .replace(/\btauri\b/gi, "Mozaik");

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
function StartWorkForm({
  task,
  kept,
}: {
  task: Task;
  /** The settings one of the task's labels kept from an earlier start, offered here. */
  kept: { label: string; defaults: AgentDefaults } | null;
}) {
  const [started, setStarted] = useState(false);
  const { gitlab } = useIntegrations();
  const slug = branchSlug(task);
  const cancelled = cancelledScheduleStarts.get(task.id);
  const cancelledRequest = cancelled?.start.request;
  const cancelledLocal =
    cancelled?.start.mode === "local" ? cancelled.start.request : null;
  const cancelledRemote =
    cancelled?.start.mode === "remote" ? cancelled.start.request : null;
  /** The choices made here before, kept with the task; else those a label kept. */
  const saved = task.agentStart;
  const initial = saved ?? kept?.defaults;
  const keptBranch = saved
    ? (saved.branch ?? null)
    : kept?.defaults.branch
      ? fillBranch(kept.defaults.branch, slug)
      : null;
  /** The user changed a choice here: from then on the form's choices are kept with the task. */
  const touched = useRef(false);
  const touch =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      touched.current = true;
      set(value);
    };
  /** What a label kept that waits for its list (models, branches, projects) to load. */
  const pending = useRef<Partial<AgentDefaults>>({
    ...initial,
    ...(cancelledRequest && {
      provider: cancelledRequest.provider,
      model: cancelledRequest.model ?? undefined,
      effort: cancelledRequest.effort ?? undefined,
    }),
    ...(cancelledLocal && {
      mode: "local" as const,
      repository: cancelledLocal.repository,
      baseRef: cancelledLocal.baseRef,
      branch: cancelledLocal.branch,
    }),
    ...(cancelledRemote && {
      mode: "remote" as const,
      projectId: cancelledRemote.projectId,
      targetBranch: cancelledRemote.targetBranch,
      branch: cancelledRemote.sourceBranch,
    }),
  });
  const [mode, setMode] = useState<"local" | "remote">(
    cancelled?.start.mode ?? initial?.mode ?? "local",
  );
  const [provider, setProvider] = useState<AgentProvider>(
    cancelledRequest?.provider ?? initial?.provider ?? "codex",
  );
  const [models, setModels] = useState<AgentModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [repository, setRepository] = useState(
    cancelledLocal?.repository ?? initial?.repository ?? "",
  );
  const [branches, setBranches] = useState<LocalBranches | null>(null);
  const [baseRef, setBaseRef] = useState("");
  const defaultBranch = `mozaik/${slug}`;
  const [branch, setBranch] = useState(
    cancelledLocal?.branch ||
      (initial?.mode === "local" && keptBranch) ||
      defaultBranch,
  );
  // A typed name that is one of the repository's local branches checks that branch out;
  // any other name is a new branch from the base ref.
  const existingBranch = !!branches?.local.includes(branch.trim());
  const [projects, setProjects] = useState<GitLabProject[] | null>(null);
  const [projectId, setProjectId] = useState(0);
  const [remoteBranches, setRemoteBranches] = useState<string[] | null>(null);
  const [targetBranch, setTargetBranch] = useState("");
  const [sourceBranch, setSourceBranch] = useState(
    cancelledRemote?.sourceBranch ||
      (initial?.mode === "remote" && keptBranch) ||
      defaultBranch,
  );
  /** The agent is given the task (its title and description; a JIRA task's key, summary and
   * JIRA's description), then what the user writes at the form's end, saved with the task.
   * How it works (on its own, without asking) is Rust's instruction to every agent. */
  const promptDraft = draftOf(task.id, "agentPrompt");
  const extra = promptDraft?.value ?? extraPrompt(task);
  const prompt = agentPrompt(task, extra);
  // As the description: shown as Markdown when there is text, Edit to change it.
  const [promptMode, setPromptMode] = useState<"edit" | "preview">(
    extra.trim() ? "preview" : "edit",
  );
  /** Empty: Start runs now; otherwise the local date and time it runs at (Schedule). */
  const [runAt, setRunAt] = useState(() =>
    cancelled ? scheduleInputTime(cancelled.at) : "",
  );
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
  // A task works on a branch of its own: not the one it starts from (or, in GitLab, the one
  // its merge request targets), and not one Git already has checked out in a worktree (the
  // repository's own folder included). Rust refuses both again on start.
  const branchConflict =
    mode === "local"
      ? !branches || !branch.trim()
        ? null
        : branches.checkedOut.includes(branch.trim())
          ? `${branch.trim()} is checked out in another worktree; give the task a new branch.`
          : branch.trim() === baseRef
            ? "The branch must differ from the base ref; give the task a new branch."
            : null
      : targetBranch && sourceBranch.trim() === targetBranch
        ? "The source branch must differ from the target branch; give the task a new branch."
        : null;

  useEffect(() => {
    let live = true;
    setModels(null);
    setModelsError(null);
    setModel("");
    setEffort("");
    loadModels(provider).then(
      (found) => {
        if (!live) return;
        setModels(found);
        // A label's model and effort, once, when its agent's models are known.
        const { model: keptModel, effort: keptEffort } = pending.current;
        pending.current.model = pending.current.effort = undefined;
        if (keptModel && found.some((item) => item.id === keptModel))
          setModel(keptModel);
        if (keptEffort) setEffort(keptEffort);
      },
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
        const keptRef = pending.current.baseRef;
        pending.current.baseRef = undefined;
        setBaseRef(
          (keptRef && all.includes(keptRef) ? keptRef : null) ??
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
        const keptId = pending.current.projectId;
        pending.current.projectId = undefined;
        const first =
          found.find((project) => project.id === keptId) ?? found[0];
        if (first) setProjectId(first.id);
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
        const keptTarget = pending.current.targetBranch;
        pending.current.targetBranch = undefined;
        setTargetBranch(
          keptTarget && found.includes(keptTarget)
            ? keptTarget
            : project?.defaultBranch && found.includes(project.defaultBranch)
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

  // The choices made here stay with the task: a move from To Do to In Progress starts the
  // agent with them (decision 047). Only after the user changed one; lists that load and
  // fill a field do not count.
  useEffect(() => {
    if (!touched.current) return;
    const chosen: AgentDefaults = {
      mode,
      provider,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(mode === "local"
        ? {
            ...(repository ? { repository } : {}),
            ...(baseRef ? { baseRef } : {}),
            ...(branch.trim() ? { branch: branch.trim() } : {}),
          }
        : {
            ...(projectId ? { projectId } : {}),
            ...(targetBranch ? { targetBranch } : {}),
            ...(sourceBranch.trim() ? { branch: sourceBranch.trim() } : {}),
          }),
    };
    const timer = window.setTimeout(() => {
      if (JSON.stringify(chosen) !== JSON.stringify(task.agentStart))
        void tasks.update(task.id, { agentStart: chosen });
    }, 500);
    return () => clearTimeout(timer);
  }, [
    mode,
    provider,
    model,
    effort,
    repository,
    baseRef,
    branch,
    projectId,
    targetBranch,
    sourceBranch,
  ]);

  async function start() {
    setBusy(true);
    setError(null);
    const picked = { model: model || null, effort: effort || null };
    // The prompt the agent starts with stays the task's.
    await commit(task.id, "agentPrompt");
    const local: StartLocalRequest = {
      taskId: task.id,
      provider,
      repository,
      baseRef,
      branch: branch.trim(),
      existingBranch,
      prompt,
      extraPrompt: extra,
      ...picked,
    };
    const remote: StartRemoteRequest = {
      taskId: task.id,
      provider,
      projectId,
      targetBranch,
      sourceBranch,
      prompt,
      extraPrompt: extra,
      ...picked,
    };
    // The next tasks with one of these labels start the same way (the branch named for them).
    const remember = () =>
      task.labels.length > 0 &&
      void tasks.rememberAgent(task.labels, {
        mode,
        provider,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(mode === "local"
          ? {
              repository,
              baseRef,
              branch: branchTemplate(branch.trim(), slug, existingBranch),
            }
          : {
              projectId,
              targetBranch,
              branch: branchTemplate(sourceBranch.trim(), slug, false),
            }),
      });
    try {
      if (runAt) {
        // The schedule that Rust keeps replaces the form (`task-schedules-changed`).
        const at = new Date(runAt).getTime();
        if (!Number.isFinite(at)) throw new Error("Choose a valid time");
        if (mode === "local")
          await taskSchedulesBackend.scheduleLocal(local, at);
        else await taskSchedulesBackend.scheduleRemote(remote, at);
        cancelledScheduleStarts.delete(task.id);
        remember();
        return;
      }
      if (mode === "local") await taskAgentsBackend.startLocal(local);
      else await taskAgentsBackend.startRemote(remote);
      cancelledScheduleStarts.delete(task.id);
      setStarted(true);
      remember();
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
    touched.current = true;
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
    touched.current = true;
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
      {saved && (
        <p className="task-start-hint" role="note">
          This task's choices: moving it to In Progress starts the agent with
          them.
        </p>
      )}
      {kept && (
        <p className="task-start-hint" role="note">
          The settings of the label{" "}
          <span
            className="task-label-name"
            style={tint(labelColor(kept.label))}
          >
            {kept.label}
          </span>
          , from its last start.
        </p>
      )}
      <label>
        <span>Workspace</span>
        <Select
          value={mode}
          onChange={(event) =>
            touch(setMode)(event.target.value as typeof mode)
          }
        >
          <option value="local">Local Repository</option>
          <option value="remote">Remote Repository</option>
        </Select>
      </label>
      <div className="task-start-row">
        <label>
          <span>Agent</span>
          <Select
            value={provider}
            onChange={(event) =>
              touch(setProvider)(event.target.value as AgentProvider)
            }
          >
            <option value="codex">Codex</option>
            <option value="claude">Claude</option>
            <option value="opencode">OpenCode</option>
          </Select>
        </label>
        <label>
          <span>Model</span>
          <Select
            value={model}
            disabled={!models}
            title={modelsError ?? undefined}
            onChange={(event) => touch(setModel)(event.target.value)}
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
          </Select>
        </label>
        <label>
          <span>Effort</span>
          <Select
            value={effort}
            disabled={efforts.length === 0}
            title={
              provider === "opencode"
                ? "OpenCode takes its effort from its own configuration"
                : undefined
            }
            onChange={(event) => touch(setEffort)(event.target.value)}
          >
            <option value="">
              {`Default${defaultEffort ? ` (${defaultEffort})` : ""}`}
            </option>
            {efforts.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </Select>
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
          <div className="task-start-row pair">
            <label>
              <span>Base ref</span>
              <Select
                value={baseRef}
                disabled={!branches || existingBranch}
                onChange={(event) => touch(setBaseRef)(event.target.value)}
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
              </Select>
            </label>
            <div className="task-start-field">
              <span id="task-start-branch">Branch</span>
              <BranchField
                labelledBy="task-start-branch"
                value={branch}
                branches={branches?.local ?? []}
                current={branches?.current ?? null}
                onChange={touch(setBranch)}
              />
            </div>
          </div>
          {branches && branch.trim() && !branchConflict && (
            <span className="task-start-hint" role="note">
              {existingBranch
                ? "Existing branch: the agent works on it; Base ref is not used."
                : baseRef
                  ? `New branch from ${baseRef}.`
                  : "New branch."}
            </span>
          )}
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
            <Select
              value={targetBranch}
              disabled={!remoteBranches?.length}
              onChange={(event) => touch(setTargetBranch)(event.target.value)}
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
            </Select>
          </label>
          <label>
            <span>Source branch</span>
            <input
              value={sourceBranch}
              onChange={(event) => touch(setSourceBranch)(event.target.value)}
            />
          </label>
        </>
      )}
      <div className="task-start-field">
        <span>Additional prompt</span>
        {/* Markdown, with Edit and Preview in its box as the description has. */}
        <div className="task-description-box">
          <div className="task-modes" role="group" aria-label="Prompt">
            <button
              type="button"
              aria-pressed={promptMode === "edit"}
              onClick={() => setPromptMode("edit")}
            >
              Edit
            </button>
            <button
              type="button"
              aria-pressed={promptMode === "preview"}
              onClick={() => setPromptMode("preview")}
            >
              Preview
            </button>
          </div>
          {promptMode === "edit" ? (
            <textarea
              className="task-markdown"
              aria-label="Prompt (Markdown)"
              placeholder="Instructions for the agent, added after the task's description"
              spellCheck={false}
              value={extra}
              onChange={(event) =>
                setDraft(task.id, "agentPrompt", event.target.value)
              }
              onBlur={() => void commit(task.id, "agentPrompt")}
            />
          ) : (
            <Markdown
              source={extra}
              className="task-preview"
              label="Prompt preview"
              empty="Nothing added"
            />
          )}
        </div>
        {promptDraft?.error && (
          <p className="tasks-error" role="alert">
            {promptDraft.error}
          </p>
        )}
      </div>
      {ruleRefuses && (
        <p className="tasks-error" role="alert">
          The branch name does not follow the branch name rule of Settings →
          Tasks: <code>{branchRule}</code>
        </p>
      )}
      {branchConflict && (
        <p className="tasks-error" role="alert">
          {branchConflict}
        </p>
      )}
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
      <div className="task-start-actions">
        <div className="task-start-when">
          <span aria-hidden="true">Run at</span>
          <DateTimeField
            label="Run at"
            empty="Now"
            title="Now: Start runs at once. A date and time: Schedule runs it then, while Mozaik runs."
            value={runAt}
            onChange={setRunAt}
          />
        </div>
        <button
          disabled={
            busy ||
            ruleRefuses ||
            !!branchConflict ||
            (mode === "local"
              ? !repository ||
                !branch.trim() ||
                !branches ||
                (!existingBranch && !baseRef)
              : !projectId || !targetBranch || !sourceBranch)
          }
          onClick={() => void start()}
        >
          {runAt
            ? busy
              ? "Scheduling…"
              : "Schedule"
            : busy
              ? "Starting…"
              : "Start"}
        </button>
      </div>
    </div>
  );
}

function AgentBadge({ taskId }: { taskId: string }) {
  const session = useAgentSession(taskId);
  const schedule = useAgentSchedule(taskId);
  if (!session && schedule) {
    return (
      <span
        className={`task-agent-state ${schedule.error ? "state-failed" : "state-scheduled"}`}
        title={
          schedule.error
            ? `The start at ${scheduleTime(schedule.at)} failed: ${schedule.error}`
            : `Starts at ${scheduleTime(schedule.at)}`
        }
      >
        {schedule.error
          ? "Schedule Failed"
          : `Scheduled · ${scheduleTime(schedule.at)}`}
      </span>
    );
  }
  if (!session) return null;
  const mr = mergeRequestOf(session);
  return (
    <>
      <span
        className={`task-agent-state state-${session.closing ? "running" : session.state}`}
        title={`${session.provider}: ${
          session.closing
            ? "Writing the JIRA comment"
            : agentStateLabel(session.state)
        }`}
      >
        {session.closing
          ? "Writing JIRA Comment"
          : agentStateLabel(session.state)}
      </span>
      {mr && (
        <span
          className={`task-mr-state mr-${mr.state ?? "unknown"}`}
          title={`Merge request !${mr.iid}: ${mergeRequestLabel(mr.state)} on GitLab, as last read`}
        >
          MR {mergeRequestLabel(mr.state)}
        </span>
      )}
    </>
  );
}

const scheduleTime = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

const scheduleInputTime = (at: number) => {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
};

const providerNames: Record<AgentProvider, string> = {
  codex: "Codex",
  claude: "Claude",
  opencode: "OpenCode",
};

/** A Start work waiting for its time (or one whose start failed), in place of the form. */
function ScheduledStart({ schedule }: { schedule: AgentSchedule }) {
  const { busy, error, act } = useAgentAction();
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
      {error && (
        <p className="tasks-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** A local task's labels: chips to remove and a field to add one (the labels in use
 * suggested). */
function LabelsField({ doc, task }: { doc: TasksDocument; task: Task }) {
  const [text, setText] = useState("");
  const suggestions = `task-labels-${task.id}`;
  const save = (labels: string[]) => void tasks.update(task.id, { labels });
  const known = allLabels(doc);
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
              maxLength={80}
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
