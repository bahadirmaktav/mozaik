import { useEffect, useId, useRef, useState } from "react";
import { statusLabel, type Status } from "../../services/tasks";
import { failureText } from "./SessionView";
import { report } from "../contract/workspace";
import {
  taskJiraBackend,
  type JiraSearchResult,
} from "../../services/taskJira";
import { tasks } from "./store";
import { type AddKind } from "./parts";

/**
 * A new task at the end of a column: a title typed here, or, with JIRA connected, one of the
 * user's open assigned JIRA issues found by searching (decision 040). The search runs as the
 * user types (after a pause) and once when the JIRA form opens; nothing is kept.
 */
export function QuickAdd({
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
        } catch (failure) {
          if (live) report(failureText(failure));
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
    if (failure) report(failure);
  }
  async function submit() {
    if (kind === "jira") return add(results?.[active]);
    if (!title.trim() || busy) return;
    setBusy(true);
    const failure = await tasks.createTask(labels, status, title);
    setBusy(false);
    if (failure) report(failure);
    else setTitle("");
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
    </form>
  );
}
