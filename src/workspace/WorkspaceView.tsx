import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { registry } from "../plugins/registry";
import {
  apply,
  collapsedDock,
  dockOf,
  gapOf,
  geometry,
  groupRoot,
  minimum,
  type Workspace,
  type Floating,
  type Node,
  type Panel,
  type Action,
  type Rect,
  type Edge,
  type Limits,
} from "./model";
import { PluginBoundary } from "../components/PluginBoundary";
import {
  CloseIcon,
  DockIcon,
  MaximizeIcon,
  PlusIcon,
} from "../components/Icons";
import { Menu, type MenuItem } from "../components/Menu";
import { InlineName } from "../components/InlineName";

const views = new Map([...registry].map(([id, p]) => [id, lazy(p.loadView)]));
type Props = {
  state: Workspace;
  bounds: Rect;
  control: boolean;
  limits: Limits;
  dispatch: (a: Action) => boolean;
  close: (ids: string[]) => void;
  /** Whether a tab, alone or not in its panel, offers to close; by default every one does. */
  closable?: (tabId: string, count: number) => boolean;
  /** Whether a floating panel offers to dock; by default every one does. */
  dockable?: (panel: Panel) => boolean;
  /** The header's close button for a panel whose active tab is not `closable`, such as a
   * Text Editor's page, which closes the panel; without it the button is left out. */
  closePanel?: (panel: Panel) => (() => void) | null;
  /** Splits a tab into a new panel on that side; without it the tab menu has no Split. */
  split?: (tabId: string, axis: "x" | "y") => void;
  /** Whether `split` can act on a tab of a panel with `count` tabs. */
  splittable?: (tabId: string, count: number) => boolean;
  /** Adds a new tab to a panel whose active tab `canAdd` accepts (from its + or a double
   * click on its tab strip). */
  addTab?: (panelId: string) => void;
  /** The menu of such a panel's + (it may load first); without it the + adds a tab at once. */
  addItems?: (panelId: string) => MenuItem[] | Promise<MenuItem[]>;
  /** The name of a panel's + and its menu. */
  addLabel?: (panelId: string) => string;
  canAdd?: (tabId: string) => boolean;
  /** Shown at the left of a panel's content, such as a Text Editor panel's folder. */
  aside?: (panelId: string, tabId: string) => React.ReactNode;
  /** Buttons of a panel's header, before its own (the IDE's coding agents). */
  tools?: (panel: Panel) => React.ReactNode;
  /** Tabs left out of the tab strip (the IDE's empty code area). */
  hidden?: (tabId: string) => boolean;
  /** A tab's name in place of its module's title (a Text Editor page's folder). */
  label?: (panelId: string, tabId: string) => string | null;
  /**
   * Whether the panels in the layout are an IDE's, so a drawing or diagram among its code
   * editors takes the IDE's size; floating panels keep their module's.
   */
  ide?: boolean;
};
type Drag = {
  panel: string;
  tab?: string;
  x: number;
  y: number;
  started: boolean;
};
type Target = { panel: string; edge?: Edge; index?: number };
/** A floating panel being moved (`dir` empty) or resized from the edges in `dir`. */
type Frame = {
  panel: Panel;
  dir: string;
  x: number;
  y: number;
  rect: Rect;
};
const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
function targetAt(x: number, y: number): Target | null {
  const element = document.elementFromPoint(x, y);
  const panel = element?.closest<HTMLElement>("[data-panel]");
  if (!panel) return null;
  const rect = panel.getBoundingClientRect(),
    px = (x - rect.left) / rect.width,
    py = (y - rect.top) / rect.height;
  const tab = element?.closest<HTMLElement>("[data-tab-index]");
  // A floating panel takes tabs, but has no edges to split at.
  const edge =
    tab || panel.dataset.floating
      ? undefined
      : px < 0.2
        ? "left"
        : px > 0.8
          ? "right"
          : py < 0.2
            ? "top"
            : py > 0.8
              ? "bottom"
              : undefined;
  return {
    panel: panel.dataset.panel!,
    edge,
    index: tab ? Number(tab.dataset.tabIndex) : undefined,
  };
}
export function WorkspaceView({
  state,
  bounds,
  control,
  limits,
  dispatch,
  close,
  closable = () => true,
  dockable,
  ide = false,
  closePanel = () => null,
  split,
  splittable = () => false,
  addTab,
  addItems,
  addLabel = () => "New File or Open File",
  canAdd = () => false,
  aside,
  tools,
  hidden = () => false,
  label = () => null,
}: Props) {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const unsubscribe = [...registry.values()].map((p) => p.subscribe(refresh));
    return () => unsubscribe.forEach((fn) => fn());
  }, []);
  const drag = useRef<Drag | null>(null),
    frame = useRef<Frame | null>(null);
  const [preview, setPreview] = useState<Target | null>(null);
  const [tabMenu, setTabMenu] = useState<{
    panel: Panel;
    tab: string;
    x: number;
    y: number;
  } | null>(null);
  const [addMenu, setAddMenu] = useState<{
    label: string;
    items: MenuItem[];
    x: number;
    y: number;
  } | null>(null);
  // A tab named in place (from its menu's Rename).
  const [renaming, setRenaming] = useState<string | null>(null);
  /** The tab menu, as in VS Code: close this, the others or all, or split it off. */
  function tabItems(panel: Panel, tab: string): MenuItem[] {
    const count = panel.tabs.length;
    const others = panel.tabs
      .map((t) => t.id)
      .filter((id) => id !== tab && closable(id, count));
    const plugin = registry.get(
      panel.tabs.find((t) => t.id === tab)?.plugin ?? "",
    );
    const items: MenuItem[] = [
      ...(plugin?.rename
        ? ([
            { label: "Rename", action: () => setRenaming(tab) },
            "separator",
          ] as MenuItem[])
        : []),
      {
        label: "Close",
        disabled: !closable(tab, count),
        action: () => close([tab]),
      },
      {
        label: "Close Others",
        disabled: !others.length,
        action: () => close(others),
      },
      {
        label: "Close All",
        disabled: !others.length && !closable(tab, count),
        action: () =>
          close(
            panel.tabs.map((t) => t.id).filter((id) => closable(id, count)),
          ),
      },
    ];
    if (split)
      items.push(
        "separator",
        {
          label: "Split Right",
          disabled: !splittable(tab, count),
          action: () => split(tab, "x"),
        },
        {
          label: "Split Down",
          disabled: !splittable(tab, count),
          action: () => split(tab, "y"),
        },
      );
    return items;
  }
  const maximizedPanel =
    state.maximized &&
    (findPanel(state.root, state.maximized) ??
      state.floating.find((f) => f.panel.id === state.maximized)?.panel);
  // Editor groups maximize together: they are one Text Editor panel.
  const maximized =
    maximizedPanel &&
    (groupRoot(state.root, maximizedPanel.id) ?? maximizedPanel);
  const rects = geometry(
    maximized && maximized.kind === "split" ? maximized : state.root,
    bounds,
    limits,
  );
  const layout = useRef<HTMLDivElement>(null);
  useLayoutMotion(
    layout,
    `${maximized ? maximized.id : ""}|${shapeOf(state.root)}|${state.floating
      .map((f) => f.panel.id)
      .sort()
      .join(",")}`,
  );
  function begin(event: PointerEvent, panel: Panel, tab?: string) {
    if (event.button !== 0 || (!tab && !control)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      panel: panel.id,
      tab,
      x: event.clientX,
      y: event.clientY,
      started: false,
    };
  }
  function beginFrame(event: PointerEvent, floating: Floating, dir = "") {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    frame.current = {
      panel: floating.panel,
      dir,
      x: event.clientX,
      y: event.clientY,
      rect: shown(floating.rect),
    };
  }
  /** Keeps a floating panel's header reachable inside the workspace area. */
  function shown(rect: Rect): Rect {
    return {
      ...rect,
      x: Math.max(80 - rect.width, Math.min(bounds.width - 80, rect.x)),
      y: Math.max(0, Math.min(bounds.height - 30, rect.y)),
    };
  }
  function moveFrame(event: PointerEvent, f: Frame) {
    const dx = event.clientX - f.x,
      dy = event.clientY - f.y,
      min = minimum(f.panel, limits);
    let { x, y, width, height } = f.rect;
    if (!f.dir) {
      x += dx;
      y += dy;
    }
    if (f.dir.includes("e")) width = Math.max(min.width, width + dx);
    if (f.dir.includes("s")) height = Math.max(min.height, height + dy);
    if (f.dir.includes("w")) {
      width = Math.max(min.width, width - dx);
      x = f.rect.x + f.rect.width - width;
    }
    if (f.dir.includes("n")) {
      height = Math.max(min.height, height - dy);
      y = f.rect.y + f.rect.height - height;
    }
    dispatch({
      type: "float",
      panelId: f.panel.id,
      rect: shown({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      }),
    });
  }
  function move(event: PointerEvent) {
    if (frame.current) return moveFrame(event, frame.current);
    const d = drag.current;
    if (!d) return;
    d.started ||= Math.hypot(event.clientX - d.x, event.clientY - d.y) > 5;
    if (d.started) {
      const target = targetAt(event.clientX, event.clientY);
      if (!target) {
        setPreview(null);
        return;
      }
      try {
        const next = apply(
          state,
          {
            type: "drop",
            sourcePanel: d.panel,
            tabId: d.tab,
            targetPanel: target.panel,
            edge: target.edge,
            index: target.index,
            panelId: "__preview-panel",
            splitId: "__preview-split",
          },
          bounds,
          limits,
        );
        setPreview(next === state ? null : target);
      } catch {
        setPreview(null);
      }
    }
  }
  function end(event: PointerEvent) {
    if (frame.current) {
      frame.current = null;
      return;
    }
    const d = drag.current,
      target = targetAt(event.clientX, event.clientY);
    if (d?.started && target)
      dispatch({
        type: "drop",
        sourcePanel: d.panel,
        tabId: d.tab,
        targetPanel: target.panel,
        edge: target.edge,
        index: target.index,
        panelId: crypto.randomUUID(),
        splitId: crypto.randomUUID(),
      });
    drag.current = null;
    setPreview(null);
  }
  function render(node: Node, floating?: Floating, z = 0): React.ReactNode {
    if (node.kind === "panel") {
      const tab = node.tabs.find((t) => t.id === node.active)!,
        View = views.get(tab.plugin)!;
      // A docked tool draws its own bar; it moves from anywhere while Ctrl+Shift is held.
      const docked = !!dockOf(node, limits);
      const adds = !!addTab && canAdd(node.active);
      const closeHere = closePanel(node);
      return (
        <section
          key={node.id}
          data-panel={node.id}
          data-floating={floating ? "true" : undefined}
          data-plugin={tab.plugin}
          data-ide={ide && !floating ? "true" : undefined}
          className={`panel ${state.focused === node.id ? "focused" : ""}${docked ? " docked" : ""}${node.collapsed ? " collapsed" : ""}${floating ? " floating" : ""}`}
          style={
            floating && {
              zIndex: z + 11, // over a tiled panel's own layers (up to 10), under menus (20)
              left: shown(floating.rect).x,
              top: shown(floating.rect).y,
              width: floating.rect.width,
              height: floating.rect.height,
            }
          }
          onPointerDownCapture={(e) => {
            if (state.focused !== node.id)
              dispatch({ type: "activate", panelId: node.id });
            if (docked && control) begin(e, node);
          }}
        >
          {!docked && (
            <header
              className="panel-header"
              // While Ctrl+Shift is held the whole header, tabs included, moves a tiled
              // panel; its buttons and a tab's name field stay theirs.
              onPointerDownCapture={(e) => {
                if (
                  floating ||
                  !control ||
                  (e.target as Element).closest(".panel-actions, input")
                )
                  return;
                e.stopPropagation();
                begin(e, node);
              }}
              // A floating panel moves by its header, like a window.
              onPointerDown={(e) => {
                if (
                  floating &&
                  (e.target === e.currentTarget ||
                    (e.target as Element).classList.contains("tabs"))
                )
                  beginFrame(e, floating);
              }}
              // A double click on the free part of the tab strip adds a tab, as in VS Code.
              onDoubleClick={(e) => {
                const target = e.target as Element;
                if (
                  adds &&
                  (target === e.currentTarget ||
                    target.classList.contains("tabs"))
                )
                  addTab!(node.id);
              }}
            >
              <div className="tabs" role="tablist" aria-label="Panel tabs">
                {node.tabs.map((t, index) =>
                  hidden(t.id) ? null : (
                    <div
                      key={t.id}
                      role="presentation"
                      className={`tab${t.id === node.active ? " selected" : ""}`}
                      data-tab-index={index}
                      // The middle button closes a tab; its autoscroll never starts,
                      // and on Linux its release does not paste the primary selection
                      // into the focused editor.
                      onMouseDown={(e) => {
                        if (e.button === 1) e.preventDefault();
                      }}
                      onMouseUp={(e) => {
                        if (e.button === 1) e.preventDefault();
                      }}
                      onAuxClick={(e) => {
                        if (e.button !== 1) return;
                        e.preventDefault();
                        if (closable(t.id, node.tabs.length)) close([t.id]);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setTabMenu({
                          panel: node,
                          tab: t.id,
                          x: e.clientX,
                          y: e.clientY,
                        });
                      }}
                    >
                      {renaming === t.id ? (
                        <InlineName
                          label="Tab name"
                          initial={registry.get(t.plugin)!.title(t.id)}
                          submit={async (name) => {
                            registry.get(t.plugin)!.rename?.(t.id, name);
                            return null;
                          }}
                          onDone={() => setRenaming(null)}
                        />
                      ) : (
                        <button
                          role="tab"
                          aria-selected={t.id === node.active}
                          onPointerDown={(e) => begin(e, node, t.id)}
                          onClick={() =>
                            dispatch({
                              type: "activate",
                              panelId: node.id,
                              tabId: t.id,
                            })
                          }
                        >
                          {label(node.id, t.id) ??
                            registry.get(t.plugin)!.title(t.id)}
                          {registry.get(t.plugin)!.modified(t.id) ? " •" : ""}
                        </button>
                      )}
                      {closable(t.id, node.tabs.length) && (
                        <button
                          type="button"
                          className="tab-close"
                          tabIndex={-1}
                          aria-label={`Close ${label(node.id, t.id) ?? registry.get(t.plugin)!.title(t.id)}`}
                          title="Close"
                          onClick={() => close([t.id])}
                        >
                          <CloseIcon />
                        </button>
                      )}
                    </div>
                  ),
                )}
              </div>
              <div className="panel-actions">
                {tools?.(node)}
                {adds && (
                  <button
                    title={addItems ? addLabel(node.id) : "New File"}
                    aria-label={addItems ? addLabel(node.id) : "New File"}
                    aria-haspopup={addItems ? "menu" : undefined}
                    onClick={(e) => {
                      if (!addItems) return addTab!(node.id);
                      const rect = e.currentTarget.getBoundingClientRect();
                      const label = addLabel(node.id);
                      void Promise.resolve(addItems(node.id)).then((items) =>
                        setAddMenu({
                          label,
                          items,
                          x: rect.left,
                          y: rect.bottom,
                        }),
                      );
                    }}
                  >
                    <PlusIcon />
                  </button>
                )}
                {floating && (dockable?.(node) ?? true) && (
                  <button
                    title="Dock panel"
                    aria-label="Dock panel"
                    onClick={() =>
                      dispatch({
                        type: "dock",
                        panelId: node.id,
                        splitId: crypto.randomUUID(),
                      })
                    }
                  >
                    <DockIcon />
                  </button>
                )}
                <button
                  title="Maximize / restore panel"
                  aria-label="Maximize panel"
                  onClick={() =>
                    dispatch({ type: "maximize", panelId: node.id })
                  }
                >
                  <MaximizeIcon />
                </button>
                {closable(node.active, node.tabs.length) ? (
                  <button
                    title="Close active tab"
                    aria-label="Close tab"
                    onClick={() => close([node.active])}
                  >
                    <CloseIcon />
                  </button>
                ) : (
                  closeHere && (
                    <button
                      title="Close panel"
                      aria-label="Close panel"
                      onClick={closeHere}
                    >
                      <CloseIcon />
                    </button>
                  )
                )}
              </div>
            </header>
          )}
          {wrap(
            aside?.(node.id, tab.id),
            <div className="panel-content" data-plugin={tab.plugin}>
              <PluginBoundary key={tab.id}>
                <Suspense fallback={null}>
                  <View
                    instanceId={tab.id}
                    focused={state.focused === node.id}
                    {...(docked && {
                      collapsed: !!node.collapsed,
                      onCollapse: (collapsed: boolean) =>
                        dispatch({
                          type: "collapse",
                          panelId: node.id,
                          collapsed,
                        }),
                    })}
                  />
                </Suspense>
              </PluginBoundary>
            </div>,
          )}
          {preview?.panel === node.id && (
            <div className={`drop-preview ${preview.edge ?? "center"}`} />
          )}
          {floating &&
            EDGES.map((dir) => (
              <div
                key={dir}
                className={`float-resize ${dir}`}
                onPointerDown={(e) => beginFrame(e, floating, dir)}
              />
            ))}
        </section>
      );
    }
    const rect = rects.get(node.id)!,
      first = rects.get(node.first.id)!;
    const available =
      (node.axis === "x" ? rect.width : rect.height) - gapOf(node);
    // A side reduced to its bar has a fixed size: there is nothing to resize.
    const locked = [node.first, node.second].some(
      (n) => collapsedDock(n, limits)?.axis === node.axis,
    );
    return (
      <div
        key={node.id}
        className={`split ${node.axis}${node.group ? " group" : ""}`}
      >
        <div
          className="branch"
          style={{
            flex: `0 0 ${Math.max(0, node.axis === "x" ? first.width : first.height)}px`,
          }}
        >
          {render(node.first)}
        </div>
        {locked ? (
          <div className="splitter locked" />
        ) : (
          <div
            className="splitter"
            role="separator"
            tabIndex={0}
            aria-label={node.group ? "Resize editor groups" : "Resize panels"}
            aria-orientation={node.axis === "x" ? "vertical" : "horizontal"}
            aria-valuenow={Math.round(node.ratio * 100)}
            aria-valuemin={1}
            aria-valuemax={99}
            onKeyDown={(e) => {
              if (
                ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(
                  e.key,
                )
              ) {
                e.preventDefault();
                dispatch({
                  type: "resize",
                  splitId: node.id,
                  ratio:
                    node.ratio +
                    (["ArrowLeft", "ArrowUp"].includes(e.key) ? -0.02 : 0.02),
                });
              }
            }}
            onPointerDown={(e) => {
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const parent =
                e.currentTarget.parentElement!.getBoundingClientRect();
              const pos =
                node.axis === "x"
                  ? e.clientX - parent.left
                  : e.clientY - parent.top;
              const minA = minimum(node.first, limits),
                minB = minimum(node.second, limits);
              const lower =
                (node.axis === "x" ? minA.width : minA.height) / available;
              const upper =
                1 - (node.axis === "x" ? minB.width : minB.height) / available;
              if (lower <= upper)
                dispatch({
                  type: "resize",
                  splitId: node.id,
                  ratio: Math.max(lower, Math.min(upper, pos / available)),
                });
            }}
          />
        )}
        <div className="branch" style={{ flex: 1 }}>
          {render(node.second)}
        </div>
      </div>
    );
  }
  return (
    <div
      ref={layout}
      className={`layout ${control ? "control" : ""}`}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={() => {
        drag.current = null;
        frame.current = null;
        setPreview(null);
      }}
    >
      {maximized
        ? render(maximized)
        : [
            state.root && render(state.root),
            // In a stable order, so bringing one to the front moves no DOM node.
            ...[...state.floating]
              .sort((a, b) => (a.panel.id < b.panel.id ? -1 : 1))
              .map((f) => render(f.panel, f, state.floating.indexOf(f))),
          ]}
      {addMenu && (
        <Menu
          label={addMenu.label}
          items={addMenu.items}
          x={addMenu.x}
          y={addMenu.y}
          onClose={() => setAddMenu(null)}
        />
      )}
      {tabMenu && (
        <Menu
          label="Tab actions"
          items={tabItems(tabMenu.panel, tabMenu.tab)}
          x={tabMenu.x}
          y={tabMenu.y}
          onClose={() => setTabMenu(null)}
        />
      )}
    </div>
  );
}
/**
 * The layout's structure: which panels there are and how they are split, without ratios,
 * so a splitter drag or a window resize is not animated.
 */
function shapeOf(node: Node | null): string {
  if (!node) return "";
  return node.kind === "panel"
    ? `${node.id}${node.collapsed ? "_" : ""}`
    : `(${node.axis} ${shapeOf(node.first)} ${shapeOf(node.second)})`;
}
const MOTION = { duration: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };
/**
 * When panels are added, split, moved, docked, minimized or closed, each panel glides from
 * where it was to its new place and a new one grows in, as tiling window managers
 * (Hyprland) animate windows. Only the transform animates, on the compositor: the layout
 * itself changes at once, so no module resizes more than once and nothing waits for it.
 * The first panel of an empty window grows in too. Reduced motion turns it off.
 */
function useLayoutMotion(
  container: React.RefObject<HTMLDivElement | null>,
  shape: string,
) {
  const placed = useRef(new Map<string, DOMRect>()),
    last = useRef<string | null>(null);
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const elements = [
      ...root.querySelectorAll<HTMLElement>(":scope [data-panel]"),
    ];
    const now = new Map(
      elements.map((el) => [el.dataset.panel!, el.getBoundingClientRect()]),
    );
    const before = placed.current;
    placed.current = now;
    // The view mounts with the window's first panel: that one grows in as well.
    const changed = last.current !== shape;
    last.current = shape;
    if (
      !changed ||
      typeof root.animate !== "function" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    for (const el of elements) {
      const to = now.get(el.dataset.panel!)!,
        from = before.get(el.dataset.panel!);
      if (!to.width || !to.height) continue;
      if (!from) {
        el.animate(
          [
            { opacity: 0, transform: "scale(0.94)" },
            { opacity: 1, transform: "none" },
          ],
          MOTION,
        );
        continue;
      }
      const dx = from.left - to.left,
        dy = from.top - to.top,
        // Positive: the panel grew on that side; negative: it shrank.
        right = to.width - from.width,
        bottom = to.height - from.height;
      if (
        Math.abs(dx) < 1 &&
        Math.abs(dy) < 1 &&
        Math.abs(right) < 1 &&
        Math.abs(bottom) < 1
      )
        continue;
      // A panel is never scaled: its tab strip, text and icons would stretch (a docked tool
      // minimized or restored changes its size many times over). Its content is drawn at its
      // final size; it glides there, and a clip moves its right and bottom edge from the old
      // size to the new one. A shrinking panel's clip starts outside its box, over a fill of
      // its own background, so its edge meets the neighbor growing into that place.
      const fill = getComputedStyle(el).backgroundColor,
        r = Math.max(0, -right),
        b = Math.max(0, -bottom),
        // A floating panel keeps its own shadow while it only grows or moves.
        shadow = (r || b) && {
          boxShadow: `${r}px 0 0 0 ${fill}, 0 ${b}px 0 0 ${fill}, ${r}px ${b}px 0 0 ${fill}`,
        };
      el.animate(
        [
          {
            transform: `translate(${dx}px, ${dy}px)`,
            clipPath: `inset(0 ${right}px ${bottom}px 0)`,
            ...shadow,
          },
          { transform: "none", clipPath: "inset(0 0 0 0)", ...shadow },
        ],
        MOTION,
      );
    }
  });
}
/** A panel's content, with what `aside` shows at its left. */
function wrap(side: React.ReactNode, content: React.ReactNode) {
  if (!side) return content;
  return (
    <div className="panel-body">
      {side}
      {content}
    </div>
  );
}
function findPanel(root: Node | null, id: string): Panel | null {
  if (!root) return null;
  return root.kind === "panel"
    ? root.id === id
      ? root
      : null
    : (findPanel(root.first, id) ?? findPanel(root.second, id));
}
