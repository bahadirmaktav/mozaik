import type { Dispatch, RefObject, SetStateAction } from "react";
import { textFiles } from "../contract/workspace";
import { within, samePath } from "./model";
import { parentOf } from "./instances";
import { type PointerEvent } from "react";
import {
  type FileEntry,
  isDirectory,
  type TransferMode,
} from "../../services/filesystem";
import { select, type Selection } from "../../lib/selection";
import { openFiles, type Drag } from "./parts";

/** What dragging rows needs from the File Manager. */
interface RowDragContext {
  drag: RefObject<Drag | null>;
  list: RefObject<HTMLDivElement | null>;
  move: (
    paths: string[],
    destination: string,
    mode: TransferMode,
  ) => Promise<boolean>;
  operable: (entries: FileEntry[]) => boolean;
  order: string[];
  root: RefObject<HTMLDivElement | null>;
  rows: FileEntry[];
  run: (work: () => Promise<unknown>) => undefined;
  selection: Selection;
  separator: string;
  setDragView: Dispatch<
    SetStateAction<{
      x: number;
      y: number;
      count: number;
      target: string | null;
      panel: string | null;
      valid: boolean;
    } | null>
  >;
  setSelection: (next: Selection) => void;
  suppressClick: RefObject<boolean>;
}

/** Dragging rows onto folders and other File Managers, and marking rows by a frame. */
export function createRowDrag({
  drag,
  list,
  move,
  operable,
  order,
  root,
  rows,
  run,
  selection,
  separator,
  setDragView,
  setSelection,
  suppressClick,
}: RowDragContext) {
  // Internal drag: move selected entries onto a folder row or breadcrumb, in any File Manager.
  function dropTarget(x: number, y: number) {
    const element = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-drop-directory]");
    return element?.dataset.dropDirectory ?? null;
  }
  /** A Text Editor panel other than this one, under the pointer. */
  function panelTarget(x: number, y: number) {
    const panel = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-panel]");
    const id = panel?.dataset.panel;
    return id &&
      panel !== root.current?.closest("[data-panel]") &&
      textFiles.accepts(id)
      ? id
      : null;
  }
  function dropAllowed(target: string | null, paths: string[]) {
    if (!target) return false;
    return !paths.some(
      (source) =>
        within(target, source, separator) ||
        samePath(target, parentOf(source, separator), separator),
    );
  }
  function rowPointerDown(event: PointerEvent, entry: FileEntry) {
    if (event.button !== 0) return;
    let paths = [...selection.paths];
    if (!selection.paths.has(entry.path) && !event.ctrlKey && !event.shiftKey) {
      setSelection(select(selection, order, entry.path, {}));
      paths = [entry.path];
    }
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      paths,
      started: false,
      target: null,
      panel: null,
      valid: false,
    };
  }
  function listPointerMove(event: PointerEvent) {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId) return;
    if (!d.started) {
      if (Math.hypot(event.clientX - d.x, event.clientY - d.y) <= 5) return;
      const entries = rows.filter((e) => d.paths.includes(e.path));
      if (!operable(entries)) {
        drag.current = null;
        return;
      }
      d.started = true;
      list.current!.setPointerCapture(event.pointerId);
    }
    d.target = dropTarget(event.clientX, event.clientY);
    d.panel = d.target ? null : panelTarget(event.clientX, event.clientY);
    // Only files open in an editor; a folder among them makes the drop invalid there.
    d.valid = d.panel
      ? rows.every((e) => !d.paths.includes(e.path) || !isDirectory(e))
      : dropAllowed(d.target, d.paths);
    setDragView({
      x: event.clientX,
      y: event.clientY,
      count: d.paths.length,
      target: d.target,
      panel: d.panel,
      valid: d.valid,
    });
  }
  function listPointerUp() {
    const d = drag.current;
    drag.current = null;
    if (!d?.started) return;
    suppressClick.current = true;
    setDragView(null);
    if (d.valid && d.panel) {
      const panel = d.panel;
      run(() => openFiles(d.paths, panel));
    } else if (d.valid && d.target) {
      const target = d.target;
      run(() => move(d.paths, target, "move"));
    }
  }
  function listPointerCancel() {
    drag.current = null;
    setDragView(null);
  }
  return { listPointerMove, listPointerUp, listPointerCancel, rowPointerDown };
}
