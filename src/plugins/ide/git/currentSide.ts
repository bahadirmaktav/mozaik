import { EditorView } from "@codemirror/view";
import {
  dirty,
  disposeDocument,
  getDocument,
  hasDocument,
} from "../../../documents/documents";
import { matches } from "../../../workspace/keybindings";
import { definitionLinks } from "../editor/definitionLinks";
import { documentFor, host, message } from "../editor/editors";
import {
  findReferences,
  forgetDocument,
  goTo,
  placeIn,
  serverForFile,
  subscribe,
} from "../editor/lsp";
import { currentOffset, positionAt } from "./currentPlace";
import { usedByDiff } from "./diffs";

/** A server that is still starting is waited for, not reported as missing. */
function started(path: string) {
  const starting = () => serverForFile(path)?.server.status === "starting";
  if (!starting()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const stop = subscribe(() => {
      if (starting()) return;
      stop();
      resolve();
    });
  });
}

/**
 * Navigation from a comparison's right side. The language server knows only the file as it is
 * now, so a place of a staged or committed text is looked up in the file's document first.
 */
export function currentSide(path: string) {
  let id: string | null = null;
  const place = async (view: EditorView) => {
    const { head } = view.state.selection.main;
    const shown = view.state.doc.toString();
    id = await documentFor(path);
    const { text } = getDocument(id);
    const offset = currentOffset(shown, text, head);
    if (offset === null)
      throw new Error("This code is not in the current file any more.");
    await started(path);
    return placeIn(id, path, positionAt(text, offset));
  };
  const definition = async (view: EditorView) =>
    goTo(view, "definition", await place(view));
  return {
    navigation: [
      definitionLinks({
        ready: () => serverForFile(path)?.server.status === "ready",
        follow: definition,
      }),
      EditorView.domEventHandlers({
        keydown(event, view) {
          const run = matches(event, "code.definition")
            ? definition(view)
            : matches(event, "code.references")
              ? place(view).then((at) => findReferences(view, at))
              : null;
          if (!run) return false;
          event.preventDefault();
          void run.catch((e) => host().report(message(e)));
          return true;
        },
      }),
    ],
    /** The comparison is hidden or closed: without a code tab the server lets the file go, and
     * a document read only for a jump goes too. */
    leave() {
      if (!id || !hasDocument(id) || host().shows(id)) return;
      forgetDocument(path);
      if (!usedByDiff(id) && !dirty(getDocument(id))) disposeDocument(id);
    },
  };
}
