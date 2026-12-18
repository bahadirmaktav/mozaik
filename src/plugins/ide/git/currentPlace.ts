import { lineDiff } from "./lineDiff";

/** Where `offset` of a compared text is in the file's current text; null in a changed part. */
export function currentOffset(shown: string, current: string, offset: number) {
  if (shown === current) return offset;
  let moved = 0;
  for (const change of lineDiff(shown, current)) {
    if (offset < change.fromA) break;
    if (offset < change.toA) return null;
    moved = change.toB - change.toA;
  }
  return offset + moved;
}
export function positionAt(text: string, offset: number) {
  const before = text.slice(0, offset);
  return {
    line: before.split("\n").length - 1,
    character: offset - (before.lastIndexOf("\n") + 1),
  };
}
