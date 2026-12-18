import { useEffect, useRef, useState } from "react";
import { type ViewProps } from "../contract";
import { useCommands } from "../../workspace/commands";
import { Dialog } from "../../components/Dialog";
import { type Task } from "../../services/tasks";
import { agentSessionFor } from "./agentSessions";
import { jiraConnected, useIntegrations } from "./integrations";
import { navigate, refresh, tasks, useTasks } from "./store";
import { type Prompt, type AddKind } from "./parts";
import { askClearDone, ListScreen } from "./ListScreen";
import { saveDrafts } from "./moves";
import { TaskDetail } from "./TaskDetail";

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
              unpushed changes{" "}
              {prompt.task.status === "done"
                ? "stays on the disk."
                : "keeps the task."}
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

function ClearDoneDialog({
  tasks: done,
  scope,
  onClose,
}: {
  tasks: Task[];
  scope: string;
  onClose: () => void;
}) {
  const withAgents = done.some((t) => agentSessionFor(t.id));
  const count = done.length === 1 ? "1 Done task" : `${done.length} Done tasks`;
  return (
    <Dialog title="Clear Done tasks" onCancel={onClose}>
      <p>
        {count}
        {scope} will be deleted permanently. This cannot be undone.
      </p>
      {withAgents && (
        <p>
          Their agent work goes too: the worktree or clone is removed (the
          branch stays). Only a folder with uncommitted or unpushed changes, or
          one that cannot be checked, stays on the disk.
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
