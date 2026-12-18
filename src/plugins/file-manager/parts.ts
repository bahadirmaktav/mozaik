import {
  fileSystem,
  type Conflict,
  type Failure,
  type TransferMode,
} from "../../services/filesystem";
import { moduleFiles, textFiles } from "../contract/workspace";
import { type Decision } from "./instances";

/**
 * Other files open in a Text Editor of the workspace (`panelId`: the one dropped on), else
 * as tabs beside the File Manager `from`; the workspace sends those that are not text to
 * their default application.
 */
export async function openFiles(
  paths: string[],
  panelId?: string,
  from?: string,
) {
  const rest = paths.filter((path) => !moduleFiles.open(path));
  if (rest.length && !textFiles.open(rest, panelId, from))
    for (const path of rest) await fileSystem.open(path);
}

export const BASE_ROW = 26,
  // Rows drawn past the visible ones, so fast scrolling does not show gaps.
  OVERSCAN = 24,
  // Empty space under the last row, to right-click on in a full list.
  TRAILING_ROWS = 3,
  PINS_ASIDE_MIN = 380,
  PINS_LIST_MIN = 220;

export const message = (error: unknown) =>
  String(error).replace(/^Error: /, "");

export const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** The pointer is on the list's empty space, not on a row. */
export const emptySpace = (event: { target: EventTarget }) =>
  !(event.target as Element).closest?.(".fm-row");

export const failures = (verb: string, failed: Failure[]) =>
  `${verb} ${failed.length === 1 ? "1 item" : `${failed.length} items`} failed: ${failed
    .slice(0, 3)
    .map((f) => `${f.name}: ${f.error}`)
    .join("; ")}${failed.length > 3 ? "; …" : ""}`;

/** A name typed in the list: a new file or folder at its top, or a row renamed in place. */
export type Naming =
  { kind: "file" | "folder" } | { kind: "rename"; path: string };

export type Prompt =
  | {
      kind: "conflict";
      conflict: Conflict;
      remaining: number;
      mode: TransferMode;
      resolve: (decision: Decision) => void;
    }
  | {
      kind: "confirm";
      title: string;
      message: string;
      action: string;
      resolve: (ok: boolean) => void;
    };

export type Drag = {
  pointer: number;
  x: number;
  y: number;
  paths: string[];
  started: boolean;
  target: string | null;
  /** A Text Editor panel under the pointer, which opens the dragged files. */
  panel: string | null;
  valid: boolean;
};
