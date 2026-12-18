import type { CommitSide } from "./git/diffs";
import type { Text } from "@codemirror/state";
import type { GitState } from "../../services/ide";
import { parent, pathKey, within } from "../../lib/paths";

/** Pure IDE logic: explorer rows, Git decorations, quick open ranking, location history
 * and LSP text edits. No DOM, IPC or editor state. */

// A folder takes the color of its most important change, as in VS Code.
const WEIGHT: Record<GitState, number> = { C: 6, M: 5, R: 4, D: 3, A: 2, U: 1 };
export interface Decoration {
  status: GitState;
  /** A folder holding changed files, not a change itself. */
  folder: boolean;
}
/** Changed files by key, plus every folder above them (shown as containing changes). */
export function decorations(
  root: string,
  changes: { path: string; status: GitState }[],
) {
  const files = new Map<string, GitState>();
  const folders = new Map<string, GitState>();
  for (const change of changes) {
    files.set(pathKey(change.path), change.status);
    let directory = parent(change.path);
    while (within(root, directory)) {
      const key = pathKey(directory);
      const known = folders.get(key);
      if (known && WEIGHT[known] >= WEIGHT[change.status]) break;
      folders.set(key, change.status);
      if (key === pathKey(root)) break;
      directory = parent(directory);
    }
  }
  /** A file inside an untracked folder is untracked too. */
  function state(path: string): Decoration | undefined {
    const own = files.get(pathKey(path));
    if (own) return { status: own, folder: false };
    let directory = parent(path);
    while (within(root, directory)) {
      if (files.get(pathKey(directory)) === "U")
        return { status: "U", folder: false };
      if (pathKey(directory) === pathKey(root)) break;
      directory = parent(directory);
    }
    const folder = folders.get(pathKey(path));
    return folder ? { status: folder, folder: true } : undefined;
  }
  return state;
}
/** Whether Git ignores a path: it or a folder above it is in `ignored`. */
export function ignoredBy(root: string, ignored: string[]) {
  const keys = new Set(ignored.map(pathKey));
  return (path: string) => {
    for (
      let current = path;
      within(root, current) && pathKey(current) !== pathKey(root);
      current = parent(current)
    )
      if (keys.has(pathKey(current))) return true;
    return false;
  };
}

/** Subsequence match favouring the file name, word starts and runs; `null` if no match. */
export function score(query: string, candidate: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return 0;
  const c = candidate.toLowerCase();
  const nameStart = candidate.lastIndexOf("/") + 1;
  let total = 0,
    previous = -2,
    index = -1;
  for (const char of q) {
    index = c.indexOf(char, index + 1);
    if (index < 0) return null;
    const boundary = index === 0 || "/._- ".includes(c[index - 1]);
    total +=
      1 +
      (index === previous + 1 ? 3 : 0) +
      (boundary ? 2 : 0) +
      (index >= nameStart ? 2 : 0);
    previous = index;
  }
  // Prefer shorter paths when the match quality is equal.
  return total - candidate.length / 1000;
}
export function rank(query: string, files: string[], limit = 50) {
  return files
    .map((file) => ({ file, score: score(query, file) }))
    .filter((r): r is { file: string; score: number } => r.score !== null)
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, limit)
    .map((r) => r.file);
}

/** A visited place: a file and a position from 0, or a comparison of the file. */
export interface Place {
  path: string;
  line: number;
  character: number;
  /** The place is the file's comparison: with the index, or of a commit. */
  diff?: { staged: boolean; commit?: CommitSide };
}
/** The visited places; `index` is where the user is now (-1 without any). */
export interface Trail {
  places: Place[];
  index: number;
}
const LIMIT = 50;
/** As in VS Code, a move within this many lines is not a place of its own. */
const NEAR = 10;
export const emptyTrail = (): Trail => ({ places: [], index: -1 });
const sameView = (a: Place, b: Place) =>
  pathKey(a.path) === pathKey(b.path) &&
  !a.diff === !b.diff &&
  a.diff?.staged === b.diff?.staged &&
  a.diff?.commit?.hash === b.diff?.commit?.hash;
/**
 * The trail with the user at `place`, by VS Code's rules: another file, or a line at least ten
 * lines away, is a new place and drops the ones ahead; a nearer move only updates the present
 * one, unless it `jumped` there (a definition, a search result) to another line.
 */
export function visit(trail: Trail, place: Place, jumped = false): Trail {
  const { places, index } = trail;
  const now = places[index];
  const lines =
    now && sameView(now, place) ? Math.abs(now.line - place.line) : NEAR;
  if (lines === 0 || (lines < NEAR && !jumped))
    return {
      places: places.map((old, i) => (i === index ? place : old)),
      index,
    };
  const next = [...places.slice(0, index + 1), place].slice(-LIMIT);
  return { places: next, index: next.length - 1 };
}
/** The trail one place back (-1) or forward (1), or null at its end. */
export function step(trail: Trail, by: -1 | 1): Trail | null {
  const index = trail.index + by;
  return trail.places[index] ? { ...trail, index } : null;
}
/** The trail without its present place, which can no longer be shown, after a step `by`. */
export function dropPlace({ places, index }: Trail, by: -1 | 1): Trail {
  return {
    places: places.filter((_, i) => i !== index),
    index: by < 0 ? index : index - 1,
  };
}

export interface LspPosition {
  line: number;
  character: number;
}
export interface TextEdit {
  range: { start: LspPosition; end: LspPosition };
  newText: string;
}
/** An LSP position (UTF-16 columns) as an offset in `text`, clamped to the line. */
export function offsetAt(text: string, position: LspPosition) {
  let offset = 0;
  for (let line = 0; line < position.line; line++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return text.length;
    offset = next + 1;
  }
  const end = text.indexOf("\n", offset);
  return Math.min(offset + position.character, end < 0 ? text.length : end);
}
/** `offsetAt` in an editor's document, for many positions: it needs no scan of the text. */
export function offsetIn(doc: Text, position: LspPosition) {
  if (position.line >= doc.lines) return doc.length;
  const line = doc.line(position.line + 1);
  return Math.min(line.from + position.character, line.to);
}
/** Offsets of the edits in `text`, last first, so applying them in order keeps offsets valid. */
export function resolveEdits(text: string, edits: TextEdit[]) {
  const resolved = edits
    .map((edit, index) => ({
      from: offsetAt(text, edit.range.start),
      to: offsetAt(text, edit.range.end),
      insert: edit.newText.replace(/\r\n?/g, "\n"),
      index,
    }))
    .sort((a, b) => a.from - b.from || a.index - b.index);
  for (let i = 1; i < resolved.length; i++)
    if (resolved[i].from < resolved[i - 1].to)
      throw new Error("The language server sent overlapping edits");
  return resolved.map(({ from, to, insert }) => ({ from, to, insert }));
}
export function applyEdits(text: string, edits: TextEdit[]) {
  let result = text;
  for (const edit of resolveEdits(text, edits).reverse())
    result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  return result;
}
export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: (
    | { textDocument: { uri: string }; edits: TextEdit[] }
    | { kind: string; uri?: string; oldUri?: string }
  )[];
}
/** Text edits per file. Creating, renaming or deleting files is refused as a whole. */
export function fileEdits(edit: WorkspaceEdit) {
  const result = new Map<string, TextEdit[]>();
  const add = (uri: string, edits: TextEdit[]) =>
    edits.length && result.set(uri, [...(result.get(uri) ?? []), ...edits]);
  if (edit.documentChanges) {
    for (const change of edit.documentChanges) {
      if ("kind" in change)
        throw new Error(
          "This change would create, rename or delete files, which Mozaik does not apply.",
        );
      add(change.textDocument.uri, change.edits);
    }
  } else
    for (const [uri, edits] of Object.entries(edit.changes ?? {}))
      add(uri, edits);
  return result;
}
