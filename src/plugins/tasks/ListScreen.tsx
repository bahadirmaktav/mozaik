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
import { matches } from "../../workspace/keybindings";
import { Menu, type MenuItem } from "../../components/Menu";
import { ChevronIcon, RefreshIcon } from "../../components/Icons";
import {
  statuses,
  statusLabel,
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
  labelColor,
  priorityLevel,
  projectColors,
  projectKey,
  sameSelection,
  selection,
  selectionName,
  step,
} from "./model";
import {
  agentStateLabel,
  mergeRequestOf,
  presenceOf,
  refreshMergeRequests,
  useAgentAttention,
  useAgentSchedule,
  useAgentSession,
} from "./agentSessions";
import { AgentDot, agentDotId, mergeRequestLabel } from "./SessionView";
import {
  gitlabConnected,
  jiraConnected,
  useIntegrations,
} from "./integrations";
import { tasks, toggleSection, useJiraRefresh, type TasksView } from "./store";
import {
  type Prompt,
  type AddKind,
  tint,
  PriorityIcon,
  priorityText,
  sourceLabel,
  refreshTime,
  scheduleTime,
} from "./parts";
import { changeColumn } from "./moves";
import { QuickAdd } from "./QuickAdd";

/** A section key: its status. */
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

/** Clear Done asks first, for the Done tasks the panel shows (all, unlabeled or one label). */
export function askClearDone(
  doc: TasksDocument,
  ask: (prompt: Prompt) => void,
) {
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

export function ListScreen({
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
  /** The last press carried its card: the click that may follow it opens nothing. */
  const carried = useRef(false);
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
    carried.current = false;
    if (event.button !== 0) return;
    drag.current?.stop();
    const row = event.currentTarget.getBoundingClientRect();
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
    d.started = carried.current = true;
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
      {/* On the board: the title, and under it the issue key, the labels, the agent's state
          and the priority. In the list all of it is one row. */}
      <span className="task-title">{task.title}</span>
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
      <AgentDot taskId={task.id} />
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
                  `${doc.tasks.find((t) => t.id === session.taskId)?.title ?? "A task"}: ${agentStateLabel(session.state)}`,
              )
              .join("\n")}
          >
            {attention.length === 1
              ? "1 agent needs"
              : `${attention.length} agents need`}{" "}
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
                {collapsed && section.tasks.length > 0 && (
                  // A closed column would look empty beside the others.
                  <button
                    className="tasks-show"
                    onClick={() => toggleSection(instanceId, key, status)}
                  >
                    Show {section.tasks.length} task
                    {section.tasks.length === 1 ? "" : "s"}
                  </button>
                )}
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
                            onPointerDown={(e) => handleDown(e, task)}
                          >
                            <button
                              className="task-open"
                              title={task.title}
                              // The title first, although the labels lead visually.
                              aria-label={`${task.title}, ${sourceLabel(task)}, ${priorityText(task)}${task.labels
                                .map((name) => `, ${name}`)
                                .join("")}`}
                              aria-describedby={agentDotId(task.id)}
                              aria-current={openId === task.id || undefined}
                              onClick={(e) => {
                                // A key's click (detail 0) always opens it.
                                if (e.detail === 0 || !carried.current)
                                  open(task.id);
                              }}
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
          <span className="task-open">{card(dragged)}</span>
        </div>
      )}
    </div>
  );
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
  // The dot says that a reviewed turn's session is open; the column says the rest.
  const word = session.closing
    ? "Writing JIRA Comment"
    : session.state === "review" || session.state === "closed"
      ? null
      : agentStateLabel(session.state);
  return (
    <>
      {word && (
        <span className={`task-agent-state presence-${presenceOf(session)}`}>
          {word}
        </span>
      )}
      {session.cleanupRequired && (
        <span
          className="task-agent-state presence-waiting"
          title="The task's folder has changes and was kept"
        >
          Cleanup Required
        </span>
      )}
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
