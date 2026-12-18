import type { RefObject } from "react";
import {
  fileSystem,
  type FileEntry,
  isDirectory,
  isShortcut,
  type TransferMode,
  type Listing,
} from "../../services/filesystem";
import {
  navigate,
  transfer,
  type Decision,
  parentOf,
  refresh,
  type Operation,
  update,
  getInstance,
  type FileManagerState,
} from "./instances";
import {
  openFiles,
  failures,
  message,
  type Prompt,
  type Naming,
} from "./parts";
import { setClipboard, type Clipboard } from "../../files/clipboard";
import { samePath } from "./model";
import { record } from "../../files/history";
import { select, type Selection } from "../../lib/selection";
import { pins, type Pin } from "../../services/pins";

/** What the file operations need from the File Manager. */
interface OperationsContext {
  ask: <T>(make: (resolve: (value: T) => void) => Prompt) => Promise<T>;
  clipboard: Clipboard;
  confirm: (title: string, text: string, action: string) => Promise<boolean>;
  ensureVisible: (index: number) => void;
  id: string;
  list: RefObject<HTMLDivElement | null>;
  listing: Listing | null;
  namingRef: RefObject<Naming | null>;
  operable: (entries: FileEntry[]) => boolean;
  order: string[];
  pinned: Pin[];
  report: (text: string | null) => void;
  run: (work: () => Promise<unknown>) => undefined;
  selected: FileEntry[];
  selection: Selection;
  separator: string;
  setNaming: (next: Naming | null) => void;
  setSelection: (next: Selection) => void;
  state: FileManagerState | undefined;
}

/** Opening, copying, moving, naming and deleting the selected files, and their pins. */
export function createOperations({
  ask,
  clipboard,
  confirm,
  ensureVisible,
  id,
  list,
  listing,
  namingRef,
  operable,
  order,
  pinned,
  report,
  run,
  selected,
  selection,
  separator,
  setNaming,
  setSelection,
  state,
}: OperationsContext) {
  /**
   * A Windows shortcut opens what it points at: a folder here, a file like any other file, a
   * program started without the shortcut's arguments. A script stays unstarted: Mozaik runs
   * scripts only in a Terminal.
   */
  async function openShortcut(path: string) {
    const target = await fileSystem.shortcutTarget(path);
    if (target.kind === "folder") await navigate(id, target.path);
    else if (target.kind === "file")
      await openFiles([target.path], undefined, id);
    else if (!(await fileSystem.launch(target.path)))
      report(
        `This shortcut points to a script (${target.path}). Mozaik runs scripts only in a Terminal.`,
      );
  }
  /** Starts the programs among `paths` (decision 045) and opens the other files. */
  async function openOrStart(paths: string[]) {
    const others: string[] = [];
    for (const path of paths)
      if (!(await fileSystem.launch(path))) others.push(path);
    if (others.length) await openFiles(others, undefined, id);
  }
  function openEntries(entries: FileEntry[]) {
    if (!operable(entries)) return;
    if (entries.length === 1 && isDirectory(entries[0]))
      return void navigate(id, entries[0].path);
    const files = entries.filter((e) => !isDirectory(e));
    run(async () => {
      for (const link of files.filter((e) => isShortcut(e.name)))
        await openShortcut(link.path);
      await openOrStart(
        files.filter((e) => !isShortcut(e.name)).map((e) => e.path),
      );
    });
  }
  function copy(mode: TransferMode) {
    if (operable(selected))
      setClipboard({ mode, paths: selected.map((e) => e.path) });
  }
  async function move(
    paths: string[],
    destination: string,
    mode: TransferMode,
  ) {
    const result = await transfer(
      id,
      paths,
      destination,
      mode,
      (conflict, remaining) =>
        ask<Decision>((resolve) => ({
          kind: "conflict",
          conflict,
          remaining,
          mode,
          resolve,
        })),
    );
    if (!result) return false;
    if (result.failed.length)
      report(failures(mode === "copy" ? "Copying" : "Moving", result.failed));
    else if (result.cancelled) report("The operation was cancelled.");
    return !result.failed.length && !result.cancelled;
  }
  function paste() {
    if (!clipboard || !listing || state?.page !== "folder") return;
    // Items cut and pasted where they are stay; there is nothing to move.
    const paths = clipboard.paths.filter(
      (path) =>
        clipboard.mode === "copy" ||
        !samePath(parentOf(path, separator), listing.directory, separator),
    );
    if (!paths.length) {
      if (clipboard.mode === "move") setClipboard(null);
      return;
    }
    run(async () => {
      const done = await move(paths, listing.directory, clipboard.mode);
      if (done && clipboard.mode === "move") setClipboard(null);
    });
  }
  /** Renames the selected item in its row, as a file explorer does. */
  function rename() {
    if (selected.length !== 1 || !operable(selected)) return;
    ensureVisible(order.indexOf(selected[0].path));
    setNaming({ kind: "rename", path: selected[0].path });
  }
  /**
   * A new file or folder is named in a row at the top of the list; a file's name is typed
   * with its extension, nothing asks for a type.
   */
  function create(directory: boolean) {
    if (!listing) return;
    list.current?.scrollTo({ top: 0 });
    setNaming({ kind: directory ? "folder" : "file" });
  }
  /** Creates or renames as named; resolves with the error to show, or null. */
  async function submitName(name: string) {
    const current = namingRef.current;
    if (!current || !listing) return null;
    try {
      const entry =
        current.kind === "rename"
          ? await fileSystem.rename(current.path, name)
          : await fileSystem.create(
              listing.directory,
              name,
              current.kind === "folder",
            );
      record(
        current.kind === "rename"
          ? { kind: "rename", from: current.path, to: entry.path }
          : {
              kind: "create",
              path: entry.path,
              directory: current.kind === "folder",
            },
      );
      setSelection(select(selection, [entry.path], entry.path, {}));
      await refresh(id);
      return null;
    } catch (e) {
      return message(e);
    }
  }
  function doneNaming() {
    setNaming(null);
    list.current?.focus();
  }
  function remove(permanent: boolean) {
    if (!operable(selected)) return;
    const paths = selected.map((e) => e.path);
    const what =
      paths.length === 1 ? `“${selected[0].name}”` : `${paths.length} items`;
    run(async () => {
      if (
        permanent &&
        !(await confirm(
          "Delete permanently",
          `Permanently delete ${what}? This cannot be undone: the items will not go to the Trash.`,
          "Delete permanently",
        ))
      )
        return;
      // A network share (or some removable drives) has no Recycle Bin: those items can only
      // go permanently, and only after the user says so.
      const bare = permanent ? [] : await fileSystem.withoutTrash(paths);
      if (
        bare.length &&
        !(await confirm(
          "Delete permanently",
          `${bare.length === paths.length ? (paths.length === 1 ? what : `These ${paths.length} items`) : `${bare.length} of ${paths.length} items`} cannot go to the Trash: their location (a network or removable drive) has no Recycle Bin. Delete ${bare.length === 1 ? "it" : "them"} permanently? This cannot be undone.`,
          "Delete permanently",
        ))
      )
        return;
      const operation: Operation = {
        id: crypto.randomUUID(),
        label: permanent ? "Deleting" : "Moving to Trash",
        files: 0,
        total: paths.length,
        current: "",
        uncancellable: true,
      };
      update(id, { operation });
      // The panel may close while the items go.
      const ours = () => {
        try {
          return getInstance(id).operation?.id === operation.id;
        } catch {
          return false;
        }
      };
      const progress = (p: { files: number; current: string }) =>
        ours() && update(id, { operation: { ...operation, ...p } });
      const trashed = permanent ? [] : paths.filter((p) => !bare.includes(p));
      const deleted = permanent ? paths : bare;
      let failed: Awaited<ReturnType<typeof fileSystem.trash>> = [];
      try {
        if (trashed.length) failed = await fileSystem.trash(trashed, progress);
        if (deleted.length)
          failed = [
            ...failed,
            ...(await fileSystem.deletePermanently(deleted, progress)),
          ];
      } finally {
        if (ours()) update(id, { operation: null });
      }
      if (trashed.length)
        record({
          kind: "trash",
          paths: trashed.filter(
            (p) => !failed.some((f) => f.name === p.split(separator).pop()),
          ),
        });
      await refresh(id);
      report(failed.length ? failures("Deleting", failed) : null);
    });
  }
  const pinOf = (path: string) =>
    pinned.find((p) => samePath(p.path, path, separator));
  function togglePin(path: string) {
    const pin = pinOf(path);
    run(() => (pin ? pins.remove(pin.id) : pins.add(path)));
  }
  function activatePin(path: string, kind: string) {
    if (kind === "directory") void navigate(id, path);
    else if (isShortcut(path)) run(() => openShortcut(path));
    else run(() => openOrStart([path]));
  }
  return {
    openEntries,
    remove,
    rename,
    copy,
    paste,
    move,
    create,
    pinOf,
    togglePin,
    activatePin,
    submitName,
    doneNaming,
  };
}
