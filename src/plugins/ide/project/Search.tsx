import { useState } from "react";
import { EntryIcon } from "./fileIcons";
import {
  ChevronIcon,
  ClearAllIcon,
  CollapseAllIcon,
  IgnoredFilesIcon,
  ReplaceAllIcon,
  RefreshIcon,
} from "../../../components/Icons";
import { ideBackend } from "../../../services/ide";
import {
  allDocuments,
  updateDocument,
  useDocuments,
} from "../../../documents/documents";
import {
  host,
  message,
  reveal,
  viewOf,
  type ResultItem,
} from "../editor/editors";
import {
  refreshGit,
  runSearch,
  setSearch,
  type Project as ProjectState,
} from "./projects";
import { baseName, parent, pathKey, relative } from "../../../lib/paths";

export function Search({ project }: { project: ProjectState }) {
  const { query, replacement, result, running, error, showReplace } =
    project.search;
  const docs = useDocuments();
  const [replacing, setReplacing] = useState(false);
  const report = (e: unknown) => host().report(message(e));
  const toggleOption = (
    key: "matchCase" | "wholeWord" | "regex" | "ignored",
    label: string,
    text: React.ReactNode,
  ) => (
    <button
      type="button"
      className="search-toggle"
      aria-label={label}
      aria-pressed={!!query[key]}
      title={label}
      onClick={() =>
        setSearch(project.id, {
          query: { ...query, [key]: !query[key] },
          result: null,
        })
      }
    >
      {text}
    </button>
  );
  const total = result?.files.reduce((n, f) => n + f.matches.length, 0) ?? 0;
  async function replaceAll() {
    if (!result) return;
    const open = result.files.filter((f) =>
      docs.some((d) => d.path && pathKey(d.path) === pathKey(f.path)),
    );
    const closed = result.files.filter((f) => !open.includes(f));
    const choice = await host().ask(
      "Replace in project",
      `Replace ${total} match${total === 1 ? "" : "es"} in ${result.files.length} file${result.files.length === 1 ? "" : "s"}? ${closed.length} closed file${closed.length === 1 ? " is" : "s are"} saved directly; ${open.length} open file${open.length === 1 ? "" : "s"} change in the editor and stay unsaved. A file changed since the search is skipped.`,
      ["Replace", "Cancel"],
    );
    if (choice !== "Replace") return;
    setReplacing(true);
    try {
      const failures: string[] = [];
      for (const file of open) {
        const doc = allDocuments().find(
          (d) => d.path && pathKey(d.path) === pathKey(file.path),
        );
        if (!doc) continue;
        const text = await ideBackend.replaceText(doc.text, query, replacement);
        const view = viewOf(doc.id);
        if (view)
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: text },
            userEvent: "input.replace",
          });
        else updateDocument(doc.id, { text });
      }
      if (closed.length) {
        const done = await ideBackend.replace(
          project.root!,
          query,
          replacement,
          closed.map((f) => ({ path: f.path, revision: f.revision })),
        );
        for (const item of done)
          if (item.error)
            failures.push(`${baseName(item.path)}: ${item.error}`);
      }
      await runSearch(project.id);
      void refreshGit(project.id);
      if (failures.length)
        throw new Error(`Some files were not changed:\n${failures.join("\n")}`);
    } finally {
      setReplacing(false);
    }
  }
  return (
    <div className="project-search">
      <form
        className="search-form"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch(project.id);
        }}
      >
        <button
          type="button"
          className={`search-twisty${showReplace ? " open" : ""}`}
          aria-label="Toggle Replace"
          title="Toggle Replace"
          aria-expanded={showReplace}
          onClick={() => setSearch(project.id, { showReplace: !showReplace })}
        >
          <ChevronIcon />
        </button>
        <div className="search-fields">
          <div className="search-box">
            <input
              aria-label="Search in project"
              placeholder="Search"
              spellCheck={false}
              value={query.text}
              onKeyDown={(event) => {
                // Two text fields disable implicit form submission.
                if (event.key === "Enter") {
                  event.preventDefault();
                  void runSearch(project.id);
                }
              }}
              onChange={(e) =>
                setSearch(project.id, {
                  query: { ...query, text: e.target.value },
                  result: null,
                })
              }
            />
            {toggleOption("matchCase", "Match Case", "Aa")}
            {toggleOption("wholeWord", "Match Whole Word", "ab")}
            {toggleOption("regex", "Use Regular Expression", ".*")}
            {toggleOption(
              "ignored",
              "Search Files Ignored by Git",
              <IgnoredFilesIcon />,
            )}
          </div>
          {showReplace && (
            <div className="search-replace">
              <div className="search-box">
                <input
                  aria-label="Replace with"
                  placeholder="Replace"
                  spellCheck={false}
                  value={replacement}
                  onChange={(e) =>
                    setSearch(project.id, { replacement: e.target.value })
                  }
                />
              </div>
              <button
                type="button"
                className="search-action"
                aria-label="Replace All"
                title="Replace All"
                disabled={!result || !total || replacing || running}
                onClick={() => void replaceAll().catch(report)}
              >
                <ReplaceAllIcon />
              </button>
            </div>
          )}
        </div>
      </form>
      {running && <p className="muted">Searching…</p>}
      {error && (
        <p className="project-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <ResultList
          title={`${total} result${total === 1 ? "" : "s"} in ${result.files.length} file${result.files.length === 1 ? "" : "s"}${result.truncated ? " (first results only)" : ""}${result.skipped ? ` · ${result.skipped} skipped` : ""}`}
          items={result.files.flatMap((f) =>
            f.matches.map((m) => ({ path: f.path, ...m })),
          )}
          root={project.root!}
          onRefresh={() => void runSearch(project.id)}
          onClear={() => setSearch(project.id, { result: null })}
        />
      )}
    </div>
  );
}

/**
 * Results by file, as in VS Code's Search: a file's row folds its matches and counts them;
 * a project search leaves out line numbers, which `lines` keeps for other answers.
 */
export function ResultList({
  title,
  items,
  root,
  lines = false,
  onRefresh,
  onClear,
}: {
  title: string;
  items: ResultItem[];
  root: string;
  lines?: boolean;
  onRefresh?: () => void;
  onClear?: () => void;
}) {
  const groups = new Map<string, ResultItem[]>();
  for (const item of items)
    groups.set(item.path, [...(groups.get(item.path) ?? []), item]);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const allFolded = folded.size > 0 && folded.size >= groups.size;
  const toggleFile = (path: string) => {
    const next = new Set(folded);
    if (!next.delete(path)) next.add(path);
    setFolded(next);
  };
  return (
    <div className="results">
      <div className="results-title">
        <span>{title}</span>
        {onRefresh && (
          <button
            type="button"
            aria-label="Refresh Results"
            title="Refresh"
            onClick={onRefresh}
          >
            <RefreshIcon />
          </button>
        )}
        <button
          type="button"
          aria-label={allFolded ? "Expand All" : "Collapse All"}
          title={allFolded ? "Expand All" : "Collapse All"}
          onClick={() =>
            setFolded(allFolded ? new Set() : new Set(groups.keys()))
          }
        >
          <CollapseAllIcon />
        </button>
        {onClear && (
          <button
            type="button"
            aria-label="Clear results"
            title="Clear Search Results"
            onClick={onClear}
          >
            <ClearAllIcon />
          </button>
        )}
      </div>
      <ul className="results-list" aria-label={title}>
        {[...groups].map(([path, matches]) => {
          const shown = !folded.has(path);
          const folder = relative(root, parent(path));
          return (
            <li key={path}>
              <button
                type="button"
                className="results-file"
                aria-expanded={shown}
                title={path}
                onClick={() => toggleFile(path)}
              >
                <span
                  className={`pane-twisty${shown ? " open" : ""}`}
                  aria-hidden
                >
                  <ChevronIcon />
                </span>
                <EntryIcon name={baseName(path)} directory={false} />
                <span className="results-name">{baseName(path)}</span>
                {folder && <span className="results-folder">{folder}</span>}
                <span className="results-count">{matches.length}</span>
              </button>
              {shown && (
                <ul>
                  {matches.map((m, index) => (
                    <li key={index}>
                      <button
                        type="button"
                        className="results-match"
                        title={`Line ${m.line}`}
                        onClick={() =>
                          void reveal(path, {
                            line: m.line,
                            column: m.column,
                          }).catch((e) => host().report(e))
                        }
                      >
                        {lines && (
                          <span className="results-line">{m.line}</span>
                        )}
                        <span className="results-preview">
                          {m.preview.slice(0, m.offset).trimStart()}
                          <mark>
                            {m.preview.slice(m.offset, m.offset + m.length)}
                          </mark>
                          {m.preview.slice(m.offset + m.length)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
