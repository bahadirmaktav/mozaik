import { Prec } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { trimAddress, WEB_ADDRESS, webAddressAt } from "../lib/webAddresses";
import { openWebAddress } from "../services/web";

const mark = Decoration.mark({
  class: "cm-web-link",
  attributes: { title: "Ctrl+click to open in the browser" },
});
const addresses = new MatchDecorator({
  regexp: WEB_ADDRESS,
  decorate: (add, from, _to, match) =>
    add(from, from + trimAddress(match[0]).length, mark),
});

/** Web addresses are underlined, and Ctrl+click opens one in the system's browser. A plain
 * click places the cursor, as everywhere in an editor. */
export const webLinks = [
  ViewPlugin.fromClass(
    class {
      marks: DecorationSet;
      constructor(view: EditorView) {
        this.marks = addresses.createDeco(view);
      }
      update(update: ViewUpdate) {
        this.marks = addresses.updateDeco(update, this.marks);
      }
    },
    { decorations: (plugin) => plugin.marks },
  ),
  // Before the Code Editor's go to definition, which takes the same click.
  Prec.highest(
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (
          event.button !== 0 ||
          !event.ctrlKey ||
          event.altKey ||
          event.shiftKey
        )
          return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        const line = view.state.doc.lineAt(pos);
        const found = webAddressAt(line.text, pos - line.from);
        if (!found) return false;
        event.preventDefault();
        openWebAddress(found.url);
        return true;
      },
    }),
  ),
];
