import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { FindAction, FindToggle } from "../components/FindParts";
import {
  findMatches,
  findPattern,
  MATCH_LIMIT,
  type FindOptions,
} from "./previewSearch";

/**
 * Find in a Markdown preview: the editors' widget without Replace or Find in Selection, over
 * the rendered text. Matches are drawn with the CSS Custom Highlight API (the DOM the
 * preview renders is never changed), counted, and Enter, Shift+Enter or F3 step through
 * them. A preview that redraws while typing in its source is searched again.
 */
export interface PreviewFindHandle {
  /** Shows the widget (with the preview's selection as the search) and focuses it. */
  open(): void;
}

// One highlight per kind for every preview: each pane adds and removes its own ranges.
let shared: { all: Highlight; current: Highlight } | null = null;
function highlights() {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return null;
  if (!shared) {
    shared = { all: new Highlight(), current: new Highlight() };
    CSS.highlights.set("md-find", shared.all);
    CSS.highlights.set("md-find-current", shared.current);
  }
  return shared;
}

/** The text of the rendered Markdown and where each text node starts in it. */
function textOf(root: Element) {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
    starts.push(text.length);
    text += node.nodeValue ?? "";
  }
  return { nodes, starts, text };
}
function rangesOf(root: Element, pattern: RegExp) {
  const { nodes, starts, text } = textOf(root);
  // The last text node starting at or before the offset (the end of a match: before it).
  const at = (offset: number, end: boolean) => {
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (end ? starts[mid] < offset : starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { node: nodes[lo], offset: offset - starts[lo] };
  };
  return findMatches(text, pattern).map(([from, to]) => {
    const start = at(from, false);
    const end = at(to, true);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return { range, from };
  });
}

export const PreviewFind = forwardRef<
  PreviewFindHandle,
  {
    /** The preview's pane: its first child is the scrolled Markdown. */
    pane: RefObject<HTMLDivElement | null>;
    shown: boolean;
    onShown: (shown: boolean) => void;
  }
>(function PreviewFind({ pane, shown, onShown }, ref) {
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [options, setOptions] = useState<FindOptions>({
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  });
  const [result, setResult] = useState({ index: -1, count: 0 });
  const [invalid, setInvalid] = useState(false);
  const found = useRef<{ range: Range; from: number }[]>([]);
  const index = useRef(-1);
  // Where the current match starts: a new search goes on from there.
  const anchor = useRef(0);

  const markdown = () => pane.current?.firstElementChild ?? null;
  function paint() {
    const h = highlights();
    if (!h) return;
    h.current.clear();
    const current = found.current[index.current];
    if (current) h.current.add(current.range);
  }
  function clear() {
    const h = highlights();
    for (const { range } of found.current) {
      h?.all.delete(range);
      h?.current.delete(range);
    }
    found.current = [];
    index.current = -1;
  }
  function reveal() {
    const scroller = markdown();
    const current = found.current[index.current];
    if (!scroller || !current) return;
    const box = scroller.getBoundingClientRect();
    const rect = current.range.getBoundingClientRect();
    if (rect.top >= box.top && rect.bottom <= box.bottom) return;
    scroller.scrollTop += rect.top - box.top - box.height / 2;
  }
  function search(scroll: boolean) {
    clear();
    const root = markdown();
    const pattern = text && shown ? findPattern(text, options) : null;
    setInvalid(Boolean(text && shown && !pattern));
    if (!root || !pattern) {
      paint();
      setResult({ index: -1, count: 0 });
      return;
    }
    found.current = rangesOf(root, pattern);
    const h = highlights();
    for (const { range } of found.current) h?.all.add(range);
    const next = found.current.findIndex(({ from }) => from >= anchor.current);
    index.current = found.current.length ? Math.max(next, 0) : -1;
    paint();
    if (scroll) reveal();
    setResult({ index: index.current, count: found.current.length });
  }
  function step(forward: boolean) {
    const count = found.current.length;
    if (!count) return;
    index.current = (index.current + (forward ? 1 : -1) + count) % count;
    anchor.current = found.current[index.current].from;
    paint();
    reveal();
    setResult({ index: index.current, count });
  }

  // Typing or a toggle searches from the current match.
  useEffect(() => {
    search(true);
  }, [text, options, shown]);
  // The preview redraws on its own (typing in the source, a diagram drawn): search again.
  // Observed while shown, not again on every render: a render while a search waits for its
  // frame (the next key typed in the source) would call that search off.
  const latest = useRef(search);
  latest.current = search;
  useEffect(() => {
    const root = markdown();
    if (!shown || !root) return;
    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => latest.current(false));
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [shown]);
  useEffect(() => () => clear(), []);

  useImperativeHandle(ref, () => ({
    open() {
      const selection = window.getSelection();
      const selected = selection?.toString() ?? "";
      const root = markdown();
      onShown(true);
      // The preview's selection, on one line, becomes the search.
      if (
        selected &&
        !selected.includes("\n") &&
        root &&
        selection?.anchorNode &&
        root.contains(selection.anchorNode)
      )
        setText(selected);
      requestAnimationFrame(() => {
        field.current?.focus();
        field.current?.select();
      });
    },
  }));

  function close() {
    onShown(false);
    pane.current?.focus();
  }
  const flip = (key: keyof FindOptions) =>
    setOptions((o) => ({ ...o, [key]: !o[key] }));
  function keydown(event: ReactKeyboardEvent) {
    const plain = !event.ctrlKey && !event.metaKey && !event.shiftKey;
    const toggle =
      event.altKey && plain
        ? (
            { KeyC: "caseSensitive", KeyW: "wholeWord", KeyR: "regex" } as const
          )[event.code as "KeyC"]
        : undefined;
    if (toggle) flip(toggle);
    else if (event.key === "Enter" || event.key === "F3") step(!event.shiftKey);
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  if (!shown) return null;
  const count =
    !text || result.count === 0
      ? "No results"
      : `${result.index + 1} of ${
          result.count >= MATCH_LIMIT ? `${MATCH_LIMIT}+` : result.count
        }`;
  return (
    <div className="cm-find md-find" role="search" onKeyDown={keydown}>
      <div className="cm-find-rows">
        <div className="cm-find-row">
          <div className={invalid ? "cm-find-input invalid" : "cm-find-input"}>
            <input
              ref={field}
              type="text"
              placeholder="Find"
              aria-label="Find"
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <FindToggle
              label="Match Case (Alt+C)"
              text="Aa"
              on={options.caseSensitive}
              onClick={() => flip("caseSensitive")}
            />
            <FindToggle
              label="Match Whole Word (Alt+W)"
              text="ab"
              on={options.wholeWord}
              className="cm-find-word"
              onClick={() => flip("wholeWord")}
            />
            <FindToggle
              label="Use Regular Expression (Alt+R)"
              text=".*"
              on={options.regex}
              onClick={() => flip("regex")}
            />
          </div>
          <span
            className={
              text && result.count === 0
                ? "cm-find-count none"
                : "cm-find-count"
            }
            aria-live="polite"
          >
            {count}
          </span>
          <FindAction
            label="Previous Match (Shift+Enter)"
            icon="up"
            onClick={() => step(false)}
          />
          <FindAction
            label="Next Match (Enter)"
            icon="down"
            onClick={() => step(true)}
          />
          <FindAction label="Close (Escape)" icon="close" onClick={close} />
        </div>
      </div>
    </div>
  );
});
