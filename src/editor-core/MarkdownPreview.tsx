import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { isWebAddress, openWebAddress } from "../services/web";
import type { EditorView } from "@codemirror/view";
import { Markdown } from "../components/Markdown";
import type { DiagramKind } from "../components/parseMarkdown";
import { diagramPicture } from "./diagrams";
import { PLANTUML_DELAY } from "./plantuml";
import { keysOf, label as keyLabel, matches } from "../workspace/keybindings";
import { PreviewFind, type PreviewFindHandle } from "./PreviewFind";
import { drawingsBackend } from "../services/drawings";
import { imageType } from "../lib/images";
import { pictureUrl, releasePicture } from "../lib/pictures";
import { getDocument, hasDocument, useDocuments } from "../documents/documents";
import { samePath } from "../lib/paths";
import { headingSlug, linkTarget } from "./markdownLinks";

/**
 * The Markdown preview of the Text and Code Editors: beside the source or instead of it, kept
 * per tab while the window lives. It renders the unsaved text through the safe `Markdown`
 * component with a README's HTML layout. A link to a heading scrolls there and a link to a
 * local file opens it (through the App's opener); local pictures are read as bytes and
 * shown from blobs, so an SVG's scripts never run. Mermaid, PlantUML and SVG blocks
 * are drawn as pictures in the same way (Mermaid at its strict security level). Web links and pictures stay text: the
 * preview is offline and the WebView never navigates. Ctrl+F (the editors' Find) searches
 * the rendered text while the preview has the focus.
 */
type LinkOpener = (from: string, path: string) => void;
let linkOpener: LinkOpener | null = null;
/** The App opens a linked file: as code beside code, else as a Text Editor tab. */
export function setMarkdownLinkOpener(next: LinkOpener | null) {
  linkOpener = next;
}
export type PreviewMode = "off" | "side" | "only";
const modes = new Map<string, PreviewMode>();
const listeners = new Set<() => void>();
export const isMarkdown = (name: string) =>
  /\.(md|markdown|mdown|mkd|mdx)$/i.test(name);
export const previewMode = (id: string) => modes.get(id) ?? "off";
export function setPreviewMode(id: string, mode: PreviewMode) {
  modes.set(id, mode);
  listeners.forEach((fn) => fn());
}
export const PREVIEW_ORDER: PreviewMode[] = ["off", "side", "only"];
/** The shortcut's step: source, then beside it, then alone, then source again. */
export const nextPreviewMode = (id: string) =>
  setPreviewMode(
    id,
    PREVIEW_ORDER[
      (PREVIEW_ORDER.indexOf(previewMode(id)) + 1) % PREVIEW_ORDER.length
    ],
  );
/**
 * A Markdown file opened from disk shows its preview alone at first; a new document keeps
 * its source, also once it is saved as Markdown while being written. Decided when the tab
 * is first shown.
 */
function initialMode(id: string): PreviewMode {
  if (!hasDocument(id)) return "off";
  const { path, name } = getDocument(id);
  return path && isMarkdown(name) ? "only" : "off";
}
export function usePreviewMode(id: string) {
  if (!modes.has(id) && hasDocument(id)) modes.set(id, initialMode(id));
  const [, redraw] = useState(0);
  useEffect(() => {
    const listener = () => redraw((n) => n + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
  return previewMode(id);
}

/** Source, Split and Preview, for the editor's own bar. */
export function PreviewButtons({ id }: { id: string }) {
  return (
    <ModeButtons
      mode={usePreviewMode(id)}
      onMode={(mode) => setPreviewMode(id, mode)}
    />
  );
}
export function ModeButtons({
  mode,
  onMode,
}: {
  mode: PreviewMode;
  onMode: (mode: PreviewMode) => void;
}) {
  const shortcut = keyLabel(keysOf("markdown.preview"), "");
  const buttons: [PreviewMode, string][] = [
    ["off", "Source"],
    ["side", "Split"],
    ["only", "Preview"],
  ];
  return (
    <span
      className="md-modes"
      role="group"
      aria-label="Markdown preview"
      title={`Markdown preview (${shortcut})`}
    >
      {buttons.map(([value, text]) => (
        <button
          key={value}
          type="button"
          aria-pressed={mode === value}
          onClick={() => onMode(value)}
        >
          {text}
        </button>
      ))}
    </span>
  );
}

/** The rendered text; while beside the source, it scrolls along with it. */
export function MarkdownPane({
  id,
  tab = id,
  view,
  focused = false,
}: {
  id: string;
  /** The tab showing the document, when it is another view of it. */
  tab?: string;
  view: RefObject<EditorView | null>;
  /** The tab has the focus: alone, the preview takes it, so the tab's keys still work. */
  focused?: boolean;
}) {
  useDocuments();
  const mode = usePreviewMode(id);
  const doc = hasDocument(id) ? getDocument(id) : null;
  return (
    <MarkdownView
      text={doc?.text ?? ""}
      base={doc?.path ?? null}
      mode={mode}
      tab={tab}
      view={view}
      focused={focused}
    />
  );
}
/** The preview of a text wherever it is kept: a document's, or a note's. */
export function MarkdownView({
  text,
  base,
  mode,
  tab,
  view,
  focused = false,
  label = "Markdown preview",
  onFile,
}: {
  text: string;
  /** The file's path: links and pictures are relative to it. */
  base: string | null;
  mode: PreviewMode;
  tab: string;
  view: RefObject<EditorView | null>;
  focused?: boolean;
  label?: string;
  /** Takes a linked file itself by answering true. */
  onFile?: (path: string) => boolean;
}) {
  // Not on every key: a long document parses in the background of typing.
  const [shown, setShown] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setShown(text), 150);
    return () => clearTimeout(timer);
  }, [text]);
  const pane = useRef<HTMLDivElement>(null);
  const finder = useRef<PreviewFindHandle>(null);
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    if (focused && mode === "only") pane.current?.focus();
  }, [focused, mode]);
  useEffect(() => {
    const scroller = view.current?.scrollDOM;
    if (!scroller) return;
    const follow = () => {
      const target = pane.current?.firstElementChild;
      if (!target) return;
      const range = scroller.scrollHeight - scroller.clientHeight;
      target.scrollTop =
        range > 0
          ? (scroller.scrollTop / range) *
            (target.scrollHeight - target.clientHeight)
          : 0;
    };
    scroller.addEventListener("scroll", follow);
    return () => scroller.removeEventListener("scroll", follow);
  }, [view, view.current]);
  // Each picture is read once while the preview is shown.
  const pictures = useRef(new Map<string, Promise<string | null>>());
  useEffect(() => {
    const cache = pictures.current;
    return () => {
      for (const pending of cache.values())
        void pending.then((url) => url && releasePicture(url));
      cache.clear();
    };
  }, []);
  const image = useCallback(
    (src: string) => {
      const target = linkTarget(base, src);
      if (target?.kind !== "file") return null;
      const type = imageType(target.path);
      if (!type) return null;
      let pending = pictures.current.get(target.path);
      if (!pending) {
        pending = drawingsBackend
          .readImage(target.path)
          .then((data) => pictureUrl(new Blob([data], { type })))
          .catch(() => null);
        pictures.current.set(target.path, pending);
      }
      return pending;
    },
    [base],
  );
  // Diagrams by their source, so typing elsewhere redraws none; the oldest are let go.
  const diagrams = useRef(
    new Map<string, { url: Promise<string>; users: (() => boolean)[] }>(),
  );
  // Java starts at once for the text first shown, and after a pause for one being typed.
  const opened = useRef(shown);
  const latest = useRef(shown);
  latest.current = shown;
  useEffect(() => {
    const cache = diagrams.current;
    return () => {
      for (const { url } of cache.values())
        void url.then(releasePicture, () => {});
      cache.clear();
    };
  }, []);
  const diagram = useCallback(
    (kind: DiagramKind, code: string, wanted: () => boolean) => {
      const cache = diagrams.current;
      const key = `${kind}:${code}`;
      const known = cache.get(key);
      if (known) {
        known.users.push(wanted);
        return known.url;
      }
      const users = [wanted];
      const draw = async () => {
        if (kind === "plantuml" && latest.current !== opened.current)
          await new Promise((done) => setTimeout(done, PLANTUML_DELAY));
        const blob = await diagramPicture(kind, code, () => {
          if (users.some((user) => user())) return true;
          // Nobody waits for it: the same source typed again is drawn anew.
          if (cache.get(key) === entry) cache.delete(key);
          return false;
        });
        if (!blob) throw new Error("The diagram is no longer shown.");
        return pictureUrl(blob);
      };
      const entry = { url: draw(), users };
      cache.set(key, entry);
      for (const [old, { url }] of cache) {
        if (cache.size <= 64) break;
        cache.delete(old);
        void url.then(releasePicture, () => {});
      }
      return entry.url;
    },
    [],
  );
  const scrollTo = (slug: string) => {
    const wanted = slug.toLowerCase();
    const heading = [
      ...(pane.current?.querySelectorAll("h1, h2, h3, h4, h5, h6") ?? []),
    ].find((h) => headingSlug(h.textContent ?? "") === wanted);
    heading?.scrollIntoView({ block: "start" });
  };
  const onLink = (href: string) => {
    const target = linkTarget(base, href);
    if (!target) return;
    if (target.kind === "web") {
      if (isWebAddress(target.url)) openWebAddress(target.url);
      return;
    }
    if (target.kind === "anchor") return scrollTo(target.slug);
    if (base && samePath(target.path, base)) {
      if (target.slug) scrollTo(target.slug);
      return;
    }
    if (!onFile?.(target.path)) linkOpener?.(tab, target.path);
  };
  return (
    <div
      className="md-pane"
      ref={pane}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (!matches(event.nativeEvent, "editor.find")) return;
        // An enlarged diagram lies over the text.
        if ((event.target as Element).closest("dialog")) return;
        event.preventDefault();
        event.stopPropagation();
        finder.current?.open();
      }}
    >
      <Markdown
        source={shown}
        className="md-preview"
        label={label}
        empty="Nothing to preview yet."
        html
        onLink={onLink}
        image={image}
        diagram={diagram}
      />
      <PreviewFind
        ref={finder}
        pane={pane}
        shown={finding}
        onShown={setFinding}
      />
    </div>
  );
}
