import { fileSystem } from "../../services/filesystem";
import { followRename, record, recordTransfer } from "../../files/history";
import { baseName, join, parent, pathKey, within } from "../../lib/paths";
import type { Entry } from "../../lib/tree";
import { reload, select } from "./folders";

/**
 * What the folder beside a Text Editor does with files: create, rename, move and trash, through
 * the File Manager's commands and its undo history. Nothing is ever replaced.
 */
const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error: /, "");

/** Resolves with the new item, or the error to show in the name field. */
export async function createEntry(
  panel: string,
  folder: string,
  name: string,
  directory: boolean,
): Promise<{ path: string } | { error: string }> {
  try {
    const entry = await fileSystem.create(folder, name, directory);
    record({ kind: "create", path: entry.path, directory });
    await reload(panel);
    select(panel, entry.path);
    return { path: entry.path };
  } catch (e) {
    return { error: message(e) };
  }
}
export async function renameEntry(panel: string, path: string, name: string) {
  try {
    const entry = await fileSystem.rename(path, name);
    record({ kind: "rename", from: path, to: entry.path });
    followRename(path, entry.path);
    await reload(panel);
    select(panel, entry.path);
    return null;
  } catch (e) {
    return message(e);
  }
}
export const canMove = (path: string, target: string) =>
  pathKey(parent(path)) !== pathKey(target) && !within(path, target);
export async function moveEntry(panel: string, path: string, target: string) {
  const { conflicts } = await fileSystem.plan([path], target, "move");
  if (conflicts.length)
    throw new Error(
      `${baseName(target)} already has an item named ${baseName(path)}`,
    );
  const report = await fileSystem.transfer(
    {
      id: crypto.randomUUID(),
      sources: [path],
      destination: target,
      mode: "move",
      resolutions: {},
    },
    () => {},
  );
  recordTransfer("move", target, {}, report);
  if (report.completed.length) followRename(path, join(target, baseName(path)));
  await reload(panel);
  if (report.completed.length) select(panel, report.completed[0]);
  if (report.failed.length)
    throw new Error(
      report.failed.map((f) => `${f.name}: ${f.error}`).join("\n"),
    );
}
/** False when the place has no Recycle Bin: only another answer deletes it for good. */
export async function trashEntry(
  panel: string,
  entry: Entry,
  permanently: boolean,
) {
  if (!permanently && (await fileSystem.withoutTrash([entry.path])).length > 0)
    return false;
  const failures = permanently
    ? await fileSystem.deletePermanently([entry.path])
    : await fileSystem.trash([entry.path]);
  if (!permanently && !failures.length)
    record({ kind: "trash", paths: [entry.path] });
  await reload(panel);
  if (failures.length) throw new Error(failures.map((f) => f.error).join("\n"));
  return true;
}
