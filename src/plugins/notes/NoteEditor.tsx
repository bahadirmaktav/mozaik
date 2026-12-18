import { useEffect, useRef, type RefObject } from "react";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  keymap,
  placeholder,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { theme } from "../../editor-core/theme";
import { cursorClicks, editingKeys, typable } from "../../editor-core/editing";
import { findKeys, findPanel } from "../../editor-core/find";
import { language } from "../../editor-core/syntax";
import { commit, setDraft } from "./store";

/** Text set from the note (a reload), not typed: it is no draft. */
const external = Annotation.define<boolean>();

/**
 * A note's Markdown source, with the editing shortcuts and Find / Replace of the Text Editor
 * and the Code Editor (Workspace Settings → Text Editor). Text reaches the note's draft on
 * every edit; leaving the editor saves it.
 */
export function NoteEditor({
  path,
  text,
  view: viewRef,
  onCursor,
}: {
  path: string;
  text: string;
  view: RefObject<EditorView | null>;
  onCursor: (cursor: { line: number; column: number }) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const syntax = new Compartment();
    const view = new EditorView({
      state: EditorState.create({
        doc: text,
        extensions: [
          drawSelection(),
          history(),
          EditorState.allowMultipleSelections.of(true),
          cursorClicks,
          findPanel,
          keymap.of(
            typable([
              { any: editingKeys },
              ...defaultKeymap,
              ...findKeys,
              ...historyKeymap,
              indentWithTab,
            ]),
          ),
          syntax.of([]),
          theme,
          EditorView.lineWrapping,
          placeholder("Write in Markdown"),
          EditorView.contentAttributes.of({
            "aria-label": "Note content (Markdown)",
            spellcheck: "false",
          }),
          EditorView.domEventHandlers({
            blur: () => void commit(path),
          }),
        ],
      }),
      parent: host.current!,
      dispatch: (transaction) => {
        view.update([transaction]);
        if (transaction.docChanged || transaction.selection) {
          const head = view.state.selection.main.head;
          const line = view.state.doc.lineAt(head);
          onCursor({ line: line.number, column: head - line.from + 1 });
        }
        if (transaction.docChanged && !transaction.annotation(external))
          setDraft(path, view.state.doc.toString());
      },
    });
    viewRef.current = view;
    void language(path).then((extension) => {
      if (viewRef.current === view)
        view.dispatch({ effects: syntax.reconfigure(extension) });
    });
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [path, viewRef, onCursor]);
  // Reload from Disk and Overwrite change the text outside the editor.
  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== text)
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: external.of(true),
      });
  }, [text, viewRef]);
  return <div className="note-editor" ref={host} />;
}
