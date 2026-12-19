import { useEffect, useRef, useState } from "react";
import { CloseIcon, TrashIcon } from "../../components/Icons";
import {
  priorities,
  priorityLabel,
  statuses,
  statusLabel,
  type Status,
  type Task,
  type TasksDocument,
} from "../../services/tasks";
import {
  allLabels,
  labelAgentDefaults,
  labelColor,
  priorityLevel,
  projectColors,
  projectKey,
} from "./model";
import { Markdown } from "../../components/Markdown";
import { Select } from "./Select";
import {
  agentMove,
  isActive,
  useAgentSchedule,
  useAgentSession,
} from "./agentSessions";
import { AgentWork } from "./SessionView";
import { commit, discardDraft, draftOf, setDraft, tasks } from "./store";
import { saveDrafts, changeColumn } from "./moves";
import { tint, PriorityIcon } from "./parts";
import { AgentSetup, ScheduledStart } from "./AgentSetup";
import { StartWorkForm } from "./StartWorkForm";

const DETAIL_WIDTH = "--task-detail-width";

const detailTabs = [
  ["task", "Task"],
  ["agent", "Agent"],
  ["session", "Session"],
] as const;

type DetailTab = (typeof detailTabs)[number][0];

export function TaskDetail({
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
  const [tab, setTab] = useState<DetailTab>("task");
  /** Where Start work puts its actions. */
  const [startSlot, setStartSlot] = useState<HTMLElement | null>(null);
  // Work that starts while the card is open shows its session.
  const hadSession = useRef(!!agentSession);
  useEffect(() => {
    if (agentSession && !hadSession.current) setTab("session");
    hadSession.current = !!agentSession;
  }, [agentSession]);
  // No scroll: the panel starts outside the right edge, and scrolling it into view would
  // shift the board while the panel slides in.
  useEffect(
    () =>
      (titleField.current ?? statusField.current)?.focus({
        preventScroll: true,
      }),
    [],
  );
  /** The details over the whole board, for the agent's terminal. */
  const [expanded, setExpanded] = useState(false);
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
  /** Why a working agent keeps the card where it is. */
  const moved =
    agentSession && isActive(agentSession)
      ? agentMove(agentSession, task.status, "todo")
      : null;
  const refusal = moved?.kind === "refused" ? moved.why : null;
  const saving = !!(title?.saving || description?.saving);
  // Saved is the rule and says nothing; only what is not saved shows.
  const state = saving
    ? "Saving…"
    : description?.error
      ? "Not saved"
      : title || description
        ? "Unsaved changes"
        : "";
  // The header takes the color of a JIRA task's project, as its key on the card; a local
  // task's is the accent.
  const sourceColor =
    (task.jira && projectColors(doc).get(projectKey(task.jira.key))) ||
    "var(--accent)";
  return (
    <aside
      ref={panel}
      className={`task-detail${closing ? " closing" : ""}${expanded && tab === "session" ? " expanded" : ""}`}
      style={{
        ...tint(sourceColor),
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
          <span className="task-project" aria-hidden="true" />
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
        <span ref={setStartSlot} className="task-start-slot" />
        <button
          className="task-icon-action danger"
          aria-label={task.jira ? "Remove" : "Delete"}
          title={
            task.jira
              ? "Remove from the board; the issue stays in JIRA"
              : "Delete task"
          }
          onClick={remove}
        >
          <TrashIcon />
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
      <div className="task-tabs" role="tablist" aria-label="Task details">
        {detailTabs.map(([id, name], index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`task-tab-${id}-${task.id}`}
            aria-controls={`task-panel-${id}-${task.id}`}
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(event) => {
              const step =
                event.key === "ArrowRight"
                  ? 1
                  : event.key === "ArrowLeft"
                    ? -1
                    : 0;
              if (!step) return;
              event.preventDefault();
              const next =
                (index + step + detailTabs.length) % detailTabs.length;
              setTab(detailTabs[next][0]);
              (
                event.currentTarget.parentElement!.children[next] as HTMLElement
              ).focus();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {/* Every tab stays mounted: what was typed or loaded in one is there on return. */}
      <div
        className="task-body"
        role="tabpanel"
        id={`task-panel-task-${task.id}`}
        aria-labelledby={`task-tab-task-${task.id}`}
        hidden={tab !== "task"}
      >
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
            {/* Only what the field itself refuses; a failed save is the window's notice. */}
            {title?.error && !title.value.trim() && (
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
              title={refusal ?? undefined}
              value={task.status}
              onChange={(event) =>
                void changeStatus(event.target.value as Status)
              }
            >
              {statuses.map((s) => (
                <option
                  key={s}
                  value={s}
                  disabled={
                    !!agentSession &&
                    agentMove(agentSession, task.status, s).kind === "refused"
                  }
                >
                  {statusLabel[s]}
                </option>
              ))}
            </Select>
          </label>
          {/* The card's icon inside the select, before the level; JIRA's cannot be changed. */}
          <label>
            <span>Priority</span>
            <span className="task-priority-select">
              {(!task.jira || task.jira.priorityName) && (
                <PriorityIcon
                  level={
                    task.jira
                      ? priorityLevel(task.jira.priorityName)
                      : task.priority
                  }
                />
              )}
              {task.jira ? (
                <Select
                  disabled
                  title="JIRA's priority, read only"
                  value="jira"
                >
                  <option value="jira">
                    {task.jira.priorityName || "None"}
                  </option>
                </Select>
              ) : (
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
              )}
            </span>
          </label>
          {/* Beside Priority; it wraps under them when the panel is narrow. */}
          {task.jira ? (
            <div className="task-labels-field" role="group" aria-label="Labels">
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
              className="task-preview"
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
              <div className="task-modes" role="group" aria-label="Description">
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
                    setDraft(task.id, "descriptionMarkdown", event.target.value)
                  }
                  onBlur={() => void commit(task.id, "descriptionMarkdown")}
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
          </div>
        )}
      </div>
      <div
        className="task-body"
        role="tabpanel"
        id={`task-panel-agent-${task.id}`}
        aria-labelledby={`task-tab-agent-${task.id}`}
        hidden={tab !== "agent"}
      >
        {agentSession ? (
          <AgentSetup session={agentSession} />
        ) : agentSchedule ? (
          <ScheduledStart schedule={agentSchedule} />
        ) : (
          <StartWorkForm
            key={task.id}
            task={task}
            header={startSlot}
            kept={task.agentStart ? null : labelAgentDefaults(doc, task)}
          />
        )}
      </div>
      <div
        className="task-body task-session"
        role="tabpanel"
        id={`task-panel-session-${task.id}`}
        aria-labelledby={`task-tab-session-${task.id}`}
        hidden={tab !== "session"}
      >
        {agentSession ? (
          <AgentWork
            session={agentSession}
            task={task}
            shown={tab === "session"}
            expanded={expanded}
            expand={setExpanded}
          />
        ) : (
          <p className="muted">
            The agent's terminal opens here once its work starts in the Agent
            tab.
          </p>
        )}
      </div>
    </aside>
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
