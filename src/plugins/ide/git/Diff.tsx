import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Annotation, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { gotoLine, highlightSelectionMatches } from "@codemirror/search";
import { MergeView } from "@codemirror/merge";
import type { ViewProps } from "../../contract";
import { theme } from "../../../editor-core/theme";
import {
  cursorClicks,
  editingKeys,
  typable,
} from "../../../editor-core/editing";
import { findKeys, findPanel } from "../../../editor-core/find";
import { matches } from "../../../workspace/keybindings";
import {
  dirty,
  disposeDocument,
  getDocument,
  hasDocument,
  subscribe as subscribeDocuments,
  updateDocument,
} from "../../../documents/documents";
import { ideBackend } from "../../../services/ide";
import {
  documentFor,
  host,
  message,
  navigate,
  recordPlace,
} from "../editor/editors";
import { DiffOverview } from "./diffOverview";
import { DiffSides } from "./diffSides";
import { lineDiff } from "./lineDiff";
import { currentSide } from "./currentSide";
import { baseName } from "../../../lib/paths";
import {
  diffChangesOnly,
  diffSource,
  setDiffDocument,
  subscribe,
  usedByDiff,
  version,
} from "./diffs";
import { displayPath } from "../editor/lsp";
import { language } from "../../../editor-core/syntax";

/** Changes only: three lines around each change, the rest folded once six lines or more. */
const COLLAPSE = { margin: 3, minSize: 6 };

/**
 * A side's editing, as in the Code Editor: its selection shortcuts (Ctrl+L, Ctrl+D, added
 * cursors), Go to line and Find; the current side also edits (undo, comments, brackets,
 * Replace). A read-only side refuses every change, also from those shortcuts.
 */
function sideEditing(editable: boolean): Extension {
  return [
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    highlightSelectionMatches(),
    cursorClicks,
    findPanel,
    editable
      ? [history(), indentOnInput(), bracketMatching(), closeBrackets()]
      : EditorState.transactionFilter.of((tr) => (tr.docChanged ? [] : tr)),
    keymap.of(
      typable([
        {
          any: (view, event) => {
            if (editingKeys(view, event)) return true;
            if (!matches(event, "editor.line")) return false;
            event.preventDefault();
            return gotoLine(view);
          },
        },
        ...(editable ? closeBracketsKeymap : []),
        ...findKeys,
        ...defaultKeymap,
        ...(editable ? [...historyKeymap, indentWithTab] : []),
      ]),
    ),
  ];
}

/** Marks the editor following its document, so that it is not an edit of its own. */
const fromDocument = Annotation.define<boolean>();

/** The smallest change turning `old` into `next`, so the cursor and scroll stay. */
function difference(old: string, next: string) {
  let from = 0;
  while (from < old.length && from < next.length && old[from] === next[from])
    from++;
  let to = old.length,
    end = next.length;
  while (to > from && end > from && old[to - 1] === next[end - 1]) {
    to--;
    end--;
  }
  return { from, to, insert: next.slice(from, end) };
}

export default function Diff({ instanceId, focused }: ViewProps) {
  useSyncExternalStore(subscribe, version);
  const source = diffSource(instanceId);
  const path = source?.path ?? "";
  const staged = !!source?.staged;
  const commit = source?.commit ?? null;
  const container = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);
  // The setting's choice until this comparison's bar switches it.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const changesOnly = chosen ?? diffChangesOnly();
  const collapse = useRef(changesOnly);
  collapse.current = changesOnly;
  const shown = useRef<MergeView | null>(null);
  useEffect(() => {
    shown.current?.reconfigure({
      collapseUnchanged: changesOnly ? COLLAPSE : undefined,
    });
  }, [changesOnly]);
  // A comparison is a place of Back and Forward too.
  useEffect(() => {
    if (focused && path)
      recordPlace({
        path,
        line: 0,
        character: 0,
        diff: { staged, commit: commit ?? undefined },
      });
  }, [focused, path, staged, commit]);
  useEffect(() => {
    if (!path) return;
    let merge: MergeView | null = null,
      overview: DiffOverview | null = null,
      sides: DiffSides | null = null,
      unsubscribe = () => {},
      live = true;
    // The right side navigates as the Code Editor does.
    const side = currentSide(path);
    // Both sides' updates (edits, folds, sizes) draw the overview and place the bars again.
    const follow = EditorView.updateListener.of(() => {
      overview?.schedule();
      sides?.schedule();
    });
    const common = () => ({
      parent: container.current!,
      collapseUnchanged: collapse.current ? COLLAPSE : undefined,
      gutter: true,
      // Whole lines first, as Git compares them (see lineDiff).
      diffConfig: { override: lineDiff },
    });
    const show = (view: MergeView) => {
      merge = shown.current = view;
      overview = new DiffOverview(view, container.current!);
      body.current!.append(overview.dom);
      overview.schedule();
      sides = new DiffSides(view);
      body.current!.after(sides.bars);
    };
    void (async () => {
      if (commit) {
        const { root, hash, parent, oldPath } = commit;
        const [before, after, syntax] = await Promise.all([
          parent
            ? ideBackend.commitText(root, parent, oldPath ?? path)
            : Promise.resolve(null),
          ideBackend.commitText(root, hash, path),
          language(baseName(path)),
        ]);
        if (!live) return;
        const readOnly = [
          lineNumbers(),
          theme,
          syntax,
          follow,
          EditorState.readOnly.of(true),
          sideEditing(false),
        ];
        show(
          new MergeView({
            a: {
              doc: before ?? "",
              extensions: [
                ...readOnly,
                EditorView.contentAttributes.of({
                  "aria-label": "Parent version",
                }),
              ],
            },
            b: {
              doc: after ?? "",
              extensions: [
                ...readOnly,
                side.navigation,
                EditorView.contentAttributes.of({
                  "aria-label": "Commit version",
                }),
              ],
            },
            ...common(),
          }),
        );
        setError(
          after === null
            ? "The commit deleted this file."
            : before === null
              ? "The commit added this file."
              : "",
        );
        return;
      }
      const [head, index, syntax] = await Promise.all([
        ideBackend.headText(path),
        ideBackend.indexText(path),
        language(baseName(path)),
      ]);
      // The working tree side is the file's document: its unsaved edits, and edits here go
      // to it (no document when the file is gone).
      const doc = staged ? null : await documentFor(path).catch(() => null);
      if (doc) {
        setDiffDocument(instanceId, doc);
        // The comparison was closed meanwhile: nothing keeps a document read for it.
        if (
          !diffSource(instanceId) &&
          !usedByDiff(doc) &&
          !host().shows(doc) &&
          !dirty(getDocument(doc))
        )
          disposeDocument(doc);
      }
      if (!live) return;
      const config = [lineNumbers(), theme, syntax, follow];
      const readOnly = [EditorState.readOnly.of(true), sideEditing(false)];
      const [before, after] = staged
        ? [head ?? "", index ?? ""]
        : [index ?? head ?? "", doc ? getDocument(doc).text : ""];
      // An edit or revert here first keeps the file open in a code tab behind this one,
      // which saves it and asks before closing; without room the edit is refused.
      const editing = doc
        ? [
            sideEditing(true),
            EditorState.transactionFilter.of((tr) => {
              if (!tr.docChanged || tr.annotation(fromDocument)) return tr;
              if (!hasDocument(doc)) return [];
              if (host().keepOpen(doc, instanceId)) return tr;
              host().report("There is no room to open this file for editing");
              return [];
            }),
            EditorView.updateListener.of((update) => {
              if (!update.docChanged || !hasDocument(doc)) return;
              const text = update.state.doc.toString();
              if (getDocument(doc).text !== text) updateDocument(doc, { text });
            }),
          ]
        : readOnly;
      const view = new MergeView({
        a: {
          doc: before,
          extensions: [
            ...config,
            ...readOnly,
            EditorView.contentAttributes.of({
              "aria-label": staged ? "Committed version" : "Staged version",
            }),
          ],
        },
        b: {
          doc: after,
          extensions: [
            ...config,
            ...editing,
            side.navigation,
            EditorView.contentAttributes.of({
              "aria-label": staged ? "Staged version" : "Current version",
            }),
          ],
        },
        ...common(),
        // As in VS Code: an arrow beside each change puts the staged lines back.
        ...(doc && { revertControls: "a-to-b" as const }),
      });
      show(view);
      if (doc) {
        const editor = view.b;
        unsubscribe = subscribeDocuments(() => {
          // Its code tab was closed (and the edits saved or discarded): read the file again.
          if (!hasDocument(doc)) {
            setDiffDocument(instanceId, null);
            setRound((r) => r + 1);
            return;
          }
          const text = getDocument(doc).text,
            current = editor.state.doc.toString();
          if (text !== current)
            editor.dispatch({
              changes: difference(current, text),
              annotations: fromDocument.of(true),
            });
        });
      }
      setError(
        head === null && index === null
          ? "This file is not in the last commit."
          : "",
      );
    })().catch((e) => live && setError(message(e)));
    return () => {
      live = false;
      unsubscribe();
      overview?.destroy();
      sides?.destroy();
      merge?.destroy();
      side.leave();
      if (shown.current === merge) shown.current = null;
    };
  }, [path, staged, commit, round]);
  return (
    <div
      className="diff diff-compare"
      onKeyDownCapture={(event) => {
        const back = matches(event.nativeEvent, "code.back");
        if (!back && !matches(event.nativeEvent, "code.forward")) return;
        event.preventDefault();
        event.stopPropagation();
        void navigate(back ? "back" : "forward");
      }}
    >
      <div className="code-bar">
        <span className="code-path">{path ? displayPath(path) : ""}</span>
        <span className="code-status">
          {commit
            ? `${commit.parent ? commit.parent.slice(0, 7) : "Empty"} ↔ ${commit.hash.slice(0, 7)}`
            : staged
              ? "Last commit ↔ staged"
              : "Staged ↔ current"}
        </span>
        <button
          type="button"
          className="diff-changes-only"
          aria-pressed={changesOnly}
          title={
            changesOnly
              ? "Show the whole file with its changes"
              : "Show only the changes, the unchanged lines folded"
          }
          onClick={() => setChosen(!changesOnly)}
        >
          Changes Only
        </button>
        <button type="button" onClick={() => setRound(round + 1)}>
          Refresh
        </button>
      </div>
      {error && <p className="muted diff-note">{error}</p>}
      <div className="diff-body" ref={body}>
        <div className="diff-host" ref={container} />
      </div>
    </div>
  );
}
