import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { host, message } from "./editors";

/** Go to definition by Ctrl+click, in the Code Editor and a comparison's current side. */
export interface DefinitionLinks {
  /** Whether a language server can answer now. */
  ready: () => boolean;
  /** Goes to the definition of what the cursor is on. */
  follow: (view: EditorView) => Promise<void>;
}

/** The word under the pointer while Ctrl is held: a link to its definition. */
const setLink = StateEffect.define<{ from: number; to: number } | null>();
const linkMark = Decoration.mark({ class: "cm-definition-link" });
const linkField = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setLink))
        return effect.value
          ? Decoration.set(linkMark.range(effect.value.from, effect.value.to))
          : Decoration.none;
    return transaction.docChanged ? Decoration.none : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
/** As in VS Code: with Ctrl held, the word under the pointer is underlined like a link. */
const hover = ({ ready }: DefinitionLinks): Extension => [
  linkField,
  ViewPlugin.fromClass(
    class {
      pointer: { x: number; y: number } | null = null;
      ctrl = false;
      constructor(readonly view: EditorView) {
        window.addEventListener("keydown", this.key, true);
        window.addEventListener("keyup", this.key, true);
        window.addEventListener("blur", this.clear);
      }
      key = (event: KeyboardEvent) => {
        if (event.key !== "Control") return;
        this.ctrl = event.type === "keydown";
        this.show();
      };
      clear = () => {
        this.ctrl = false;
        this.show();
      };
      show() {
        const view = this.view;
        let range: { from: number; to: number } | null = null;
        if (this.ctrl && this.pointer && ready()) {
          const pos = view.posAtCoords(this.pointer, false);
          const word = pos === null ? null : view.state.wordAt(pos);
          if (word) range = { from: word.from, to: word.to };
        }
        const shown = view.state.field(linkField).iter();
        const now = shown.value ? { from: shown.from, to: shown.to } : null;
        if (
          (!range && !now) ||
          (range && now && now.from === range.from && now.to === range.to)
        )
          return;
        view.dispatch({ effects: setLink.of(range) });
      }
      destroy() {
        window.removeEventListener("keydown", this.key, true);
        window.removeEventListener("keyup", this.key, true);
        window.removeEventListener("blur", this.clear);
      }
    },
    {
      eventHandlers: {
        mousemove(event) {
          this.pointer = { x: event.clientX, y: event.clientY };
          this.ctrl = event.ctrlKey && !event.altKey && !event.shiftKey;
          this.show();
        },
        mouseleave() {
          this.pointer = null;
          this.show();
        },
      },
    },
  ),
];
const click = ({ ready, follow }: DefinitionLinks) =>
  EditorView.domEventHandlers({
    mousedown(event, view) {
      if (
        event.button !== 0 ||
        !event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey
      )
        return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (!ready() || pos === null) return false;
      event.preventDefault();
      view.dispatch({ selection: { anchor: pos } });
      void follow(view).catch((e) => host().report(message(e)));
      return true;
    },
  });
export const definitionLinks = (options: DefinitionLinks): Extension => [
  click(options),
  hover(options),
];
