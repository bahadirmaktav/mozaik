import { useEffect, useMemo, useState } from "react";
import { getDocument, useDocuments } from "../../../documents/documents";
import {
  current,
  host,
  message,
  reveal,
  useEditors,
  viewOf,
} from "../editor/editors";
import {
  documentSymbols,
  serverOf,
  useServers,
  type OutlineSymbol,
} from "../editor/lsp";
import { symbolKind } from "../quick";
import { type Project as ProjectState } from "./projects";
import { within } from "../../../lib/paths";

/** The symbols of the current code file; mounted only while its section is open. */
export function Outline({ project }: { project: ProjectState }) {
  const editors = useEditors();
  const servers = useServers();
  useDocuments();
  const [symbols, setSymbols] = useState<OutlineSymbol[] | null>(null);
  const [error, setError] = useState("");
  const id = current();
  const doc = id ? getDocument(id) : null;
  const path = doc?.path && within(project.root!, doc.path) ? doc.path : null;
  const server = serverOf(path);
  const text = doc?.text;
  useEffect(() => {
    if (!id || !path || server?.status !== "ready") {
      setSymbols(null);
      return;
    }
    let live = true;
    // Ask again shortly after typing stops, not on every keystroke.
    const timer = setTimeout(() => {
      const view = viewOf(id);
      if (!view) return;
      documentSymbols(view)
        .then((result) => {
          if (live) {
            setSymbols(result);
            setError("");
          }
        })
        .catch((e) => live && setError(message(e)));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, path, server?.status, text, editors.views.size, servers.version]);
  // This view re-renders with each keystroke; a long file's symbols change only with an answer.
  const tree = useMemo(() => {
    const render = (list: OutlineSymbol[], depth: number): React.ReactNode =>
      list.map((symbol, index) => (
        <li key={`${depth}-${index}-${symbol.name}`}>
          <button
            type="button"
            className="outline-symbol"
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() =>
              path &&
              void reveal(path, symbol.start).catch((e) => host().report(e))
            }
          >
            <span className="outline-kind">{symbolKind(symbol.kind)}</span>
            <span>{symbol.name}</span>
          </button>
          {symbol.children.length > 0 && (
            <ul>{render(symbol.children, depth + 1)}</ul>
          )}
        </li>
      ));
    return symbols && render(symbols, 0);
  }, [symbols, path]);
  return (
    <div className="outline-body">
      {!path ? (
        <p className="muted">Open a file of this project.</p>
      ) : !server ? (
        <p className="muted">No language server for this file type.</p>
      ) : server.status !== "ready" ? (
        <p className="muted">Waiting for the language server.</p>
      ) : error ? (
        <p className="muted">{error}</p>
      ) : symbols?.length ? (
        <ul className="outline-list">{tree}</ul>
      ) : (
        <p className="muted">{symbols ? "No symbols." : "Loading…"}</p>
      )}
    </div>
  );
}
