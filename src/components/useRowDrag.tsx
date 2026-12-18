import { useRef, useState, type PointerEvent, type RefObject } from "react";

interface Drag {
  pointer: number;
  x: number;
  y: number;
  path: string;
  name: string;
  started: boolean;
  target: string | null;
}

/**
 * Moving one row of a file tree into a folder, for the Text Editor's folder and Notes. A row
 * names the folder a drop on it goes to in `data-drop`; the free space is `root`. Pointer events
 * rather than HTML5 drag, which the native file drop handler can swallow in WebView2.
 */
export function useRowDrag({
  tree,
  root,
  allowed,
  onDrop,
}: {
  tree: RefObject<HTMLElement | null>;
  root: string;
  allowed: (path: string, target: string) => boolean;
  onDrop: (path: string, target: string) => void;
}) {
  const drag = useRef<Drag | null>(null);
  const ended = useRef(false);
  const [over, setOver] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{
    x: number;
    y: number;
    name: string;
  } | null>(null);
  const stop = () => {
    drag.current = null;
    setOver(null);
    setGhost(null);
  };
  return {
    /** The folder the pointer would drop into. */
    over,
    /** True once for the click that ends a drag: it opens and selects nothing. */
    dragged: () => {
      const was = ended.current;
      ended.current = false;
      return was;
    },
    start: (event: PointerEvent, path: string, name: string) => {
      ended.current = false;
      if (event.button !== 0 || event.ctrlKey || event.shiftKey) return;
      drag.current = {
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        path,
        name,
        started: false,
        target: null,
      };
    },
    handlers: {
      onPointerMove: (event: PointerEvent) => {
        const d = drag.current;
        if (!d || d.pointer !== event.pointerId) return;
        if (!d.started) {
          if (Math.hypot(event.clientX - d.x, event.clientY - d.y) <= 5) return;
          d.started = true;
          tree.current?.setPointerCapture(event.pointerId);
        }
        const under = document.elementFromPoint(event.clientX, event.clientY);
        const inside = !!under && !!tree.current?.contains(under);
        const target =
          under?.closest<HTMLElement>("[data-drop]")?.dataset.drop ?? root;
        d.target = inside && allowed(d.path, target) ? target : null;
        setOver(d.target);
        setGhost({ x: event.clientX, y: event.clientY, name: d.name });
      },
      onPointerUp: () => {
        const d = drag.current;
        stop();
        if (!d?.started) return;
        ended.current = true;
        if (d.target !== null) onDrop(d.path, d.target);
      },
      onPointerCancel: stop,
    },
    ghost: ghost && (
      <div
        className="project-drag-ghost"
        style={{ left: ghost.x + 12, top: ghost.y + 8 }}
        aria-hidden="true"
      >
        <span className="project-drag-name">{ghost.name}</span>
      </div>
    ),
  };
}
