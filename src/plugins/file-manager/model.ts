import { isDirectory, type FileEntry } from "../../services/filesystem";

export type SortKey = "name" | "size" | "modified";
export interface Sort {
  by: SortKey;
  direction: "asc" | "desc";
}
export const defaultSort: Sort = { by: "name", direction: "asc" };
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const byName = (a: FileEntry, b: FileEntry) =>
  collator.compare(a.name, b.name) ||
  (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Folders always come first; ties fall back to name, then path, so rows never jump. */
export function sortEntries(entries: FileEntry[], sort: Sort) {
  const sign = sort.direction === "asc" ? 1 : -1;
  const value = (e: FileEntry) =>
    sort.by === "size" ? (e.size ?? -1) : (e.modified ?? -1);
  return [...entries].sort((a, b) => {
    const folders = Number(isDirectory(b)) - Number(isDirectory(a));
    if (folders) return folders;
    const primary =
      sort.by === "name" ? byName(a, b) : value(a) - value(b) || 0;
    return primary ? primary * sign : byName(a, b);
  });
}
/** Filters by name within the listed folder only; never searches subfolders. */
export function visibleEntries(
  entries: FileEntry[],
  filter: string,
  showHidden: boolean,
) {
  const query = filter.trim().toLocaleLowerCase();
  return entries.filter(
    (e) =>
      (showHidden || !e.hidden) &&
      (!query || e.name.toLocaleLowerCase().includes(query)),
  );
}
/** The Details view's columns; Folder shows only with search results. */
export type Column = "name" | "folder" | "size" | "modified";
/** Widths in pixels the user dragged a column to; a column without one keeps its default. */
export type ColumnWidths = Partial<Record<Column, number>>;
export const COLUMN_WIDTH = { min: 40, max: 2000 };
/**
 * The grid of the header and rows, as Windows Explorer's Details view: a dragged column keeps
 * its width; Name (and Folder) share the free room until dragged, after which an empty column
 * takes it. `width` is the least the row needs, so wider columns scroll sideways.
 */
export function columnLayout(widths: ColumnWidths, search: boolean) {
  const px = (column: Column, fallback: string) => {
    const width = widths[column];
    return width === undefined ? fallback : `${width}px`;
  };
  const tracks = [
    px("name", "minmax(0, 1fr)"),
    ...(search ? [px("folder", "minmax(0, 0.8fr)")] : []),
    px("size", "calc(76px * var(--ide-zoom))"),
    px("modified", "minmax(0, calc(150px * var(--ide-zoom)))"),
  ];
  const shown: Column[] = search
    ? ["name", "folder", "size", "modified"]
    : ["name", "size", "modified"];
  const fixed = shown.filter((c) => widths[c] !== undefined);
  // Without a flexible column the free room goes to an empty one at the end.
  if (widths.name !== undefined && (!search || widths.folder !== undefined))
    tracks.push("minmax(0, 1fr)");
  return {
    template: tracks.join(" "),
    width: fixed.reduce((sum, c) => sum + widths[c]!, 0),
  };
}
export const clampColumn = (width: number) =>
  Math.round(Math.max(COLUMN_WIDTH.min, Math.min(COLUMN_WIDTH.max, width)));
export function toggleSort(sort: Sort, by: SortKey): Sort {
  return sort.by === by
    ? { by, direction: sort.direction === "asc" ? "desc" : "asc" }
    : { by, direction: "asc" };
}

export interface History {
  back: string[];
  forward: string[];
}
/** A new location after Back discards the forward branch. */
export const visit = (h: History, from: string | null): History =>
  from ? { back: [...h.back, from], forward: [] } : h;
export function goBack(h: History, current: string) {
  const target = h.back[h.back.length - 1];
  return target === undefined
    ? null
    : {
        target,
        history: {
          back: h.back.slice(0, -1),
          forward: [current, ...h.forward],
        },
      };
}
export function goForward(h: History, current: string) {
  const [target, ...forward] = h.forward;
  return target === undefined
    ? null
    : { target, history: { back: [...h.back, current], forward } };
}

const units = ["B", "KB", "MB", "GB", "TB"];
/** A search result's folder relative to the searched folder (`.` for the folder itself). */
export function relativeFolder(path: string, root: string, separator: string) {
  const folder = path.slice(0, path.lastIndexOf(separator));
  const base = root.endsWith(separator) ? root.slice(0, -1) : root;
  if (folder.length <= base.length) return ".";
  return folder.slice(base.length + 1);
}
export function formatSize(bytes: number | null) {
  if (bytes === null) return "—";
  let value = bytes,
    unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0
    ? `${value} B`
    : `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
const dates = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
export const formatDate = (ms: number | null) =>
  ms === null ? "" : dates.format(ms);

/** Path identity as the native side defines it: case-insensitive on Windows. */
export function samePath(a: string, b: string, separator: string) {
  return separator === "\\" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
/** True when `path` is `base` or lies below it (lexically). */
export function within(path: string, base: string, separator: string) {
  const prefix = base.endsWith(separator) ? base : base + separator;
  return (
    samePath(path, base, separator) ||
    samePath(path.slice(0, prefix.length), prefix, separator)
  );
}
/** True when `path` names an item directly inside `directory`, or the directory itself. */
export function affects(path: string, directory: string, separator: string) {
  if (samePath(path, directory, separator)) return true;
  const prefix = directory.endsWith(separator)
    ? directory
    : directory + separator;
  return (
    samePath(path.slice(0, prefix.length), prefix, separator) &&
    !path.slice(prefix.length).includes(separator)
  );
}
