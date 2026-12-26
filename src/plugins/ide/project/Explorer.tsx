import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { InlineName } from "../../../components/InlineName";
import { Menu, type MenuItem } from "../../../components/Menu";
import {
  fileSystem,
  type Resolution,
  type TransferMode,
} from "../../../services/filesystem";
import {
  getClipboard,
  setClipboard,
  useClipboard,
} from "../../../files/clipboard";
import { EntryIcon } from "./fileIcons";
import {
  followRename,
  record,
  recordTransfer,
  redo,
  undo,
  useFileHistory,
} from "../../../files/history";
import {
  CollapseAllIcon,
  NewFileIcon,
  NewFolderIcon,
  RefreshIcon,
} from "../../../components/Icons";
import { Sections } from "../Sections";
import { getDocument, useDocuments } from "../../../documents/documents";
import { current, host, message, reveal, useEditors } from "../editor/editors";
import { decorations, ignoredBy } from "../model";
import { rows, type Entry } from "../../../lib/tree";
import { keysOf, matches } from "../../../workspace/keybindings";
import {
  collapseAll,
  reload,
  select,
  toggle,
  type Project as ProjectState,
} from "./projects";
import {
  baseName,
  join,
  parent,
  pathKey,
  plainPath,
  relative,
  separator,
  within,
} from "../../../lib/paths";
import { GIT_LABELS } from "./SourceControl";
import { Outline } from "./Outline";

type Edit =
  | { kind: "create"; parent: string; directory: boolean }
  | { kind: "rename"; entry: Entry };

export function Explorer({ project }: { project: ProjectState }) {
  const docs = useDocuments();
  useEditors();
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    entry: Entry | null;
  } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const drag = useRef<{
    pointer: number;
    x: number;
    y: number;
    paths: string[];
    started: boolean;
    target: string | null;
  } | null>(null);
  const suppressClick = useRef(false);
  const [over, setOver] = useState<string | null>(null);
  // The dragged items follow the pointer, as in VS Code.
  const [ghost, setGhost] = useState<{
    x: number;
    y: number;
    name: string;
    directory: boolean;
    count: number;
  } | null>(null);
  // Ctrl/Shift+click marks several rows; without marks the selected row is the selection.
  const [marked, setMarked] = useState<{
    keys: Set<string>;
    anchor: string | null;
  }>({ keys: new Set(), anchor: null });
  const clipboard = useClipboard();
  const history = useFileHistory();
  const cut = new Set(
    clipboard?.mode === "move" ? clipboard.paths.map(pathKey) : [],
  );
  const tree = useRef<HTMLDivElement>(null);
  const root = project.root!;
  const visible = rows(root, project.expanded, project.children);
  const state = useMemo(
    () => decorations(root, project.git?.changes ?? []),
    [root, project.git],
  );
  const ignored = useMemo(
    () => ignoredBy(root, project.git?.ignored ?? []),
    [root, project.git],
  );
  const dirty = new Set(
    docs
      .filter((d) => d.path && d.text !== d.saved)
      .map((d) => pathKey(d.path!)),
  );
  const report = (e: unknown) => host().report(message(e));
  const selected = visible.find(
    (r) =>
      project.selected && pathKey(r.entry.path) === pathKey(project.selected),
  );
  const folderOf = (entry: Entry | null) =>
    !entry ? root : entry.directory ? entry.path : parent(entry.path);
  /** The marked rows, else the selected one, in tree order. */
  const chosen = (): Entry[] => {
    const keys = marked.keys.size
      ? marked.keys
      : new Set(selected ? [pathKey(selected.entry.path)] : []);
    return visible
      .filter((r) => keys.has(pathKey(r.entry.path)))
      .map((r) => r.entry);
  };
  const isMarked = (key: string) =>
    marked.keys.size
      ? marked.keys.has(key)
      : !!selected && pathKey(selected.entry.path) === key;
  /** Ctrl toggles a row, Shift marks the range from the anchor, as in the File Manager. */
  function mark(entry: Entry, how: { ctrl?: boolean; shift?: boolean }) {
    const key = pathKey(entry.path);
    const current = selected ? pathKey(selected.entry.path) : null;
    if (how.shift) {
      const anchor = marked.anchor ?? current ?? key;
      const keys = visible.map((r) => pathKey(r.entry.path));
      const to = keys.indexOf(key);
      const from = keys.indexOf(anchor) < 0 ? to : keys.indexOf(anchor);
      const range = keys.slice(Math.min(from, to), Math.max(from, to) + 1);
      setMarked({
        keys: new Set(how.ctrl ? [...marked.keys, ...range] : range),
        anchor,
      });
    } else if (how.ctrl) {
      const keys = new Set(
        marked.keys.size ? marked.keys : current ? [current] : [],
      );
      if (!keys.delete(key)) keys.add(key);
      setMarked({ keys, anchor: key });
    } else setMarked({ keys: new Set(), anchor: key });
    select(project.id, entry.path);
  }
  function copy(mode: TransferMode) {
    const paths = chosen().map((e) => e.path);
    if (paths.length) setClipboard({ mode, paths });
  }
  /** The chosen rows' paths on the system clipboard, one per line as in VS Code. */
  function copyPaths(fromRoot: boolean) {
    const shown = chosen().map((e) =>
      fromRoot
        ? (relative(root, e.path) ?? e.path).replace(/\//g, separator(root))
        : plainPath(e.path),
    );
    return navigator.clipboard.writeText(shown.join("\n"));
  }
  /** Pastes cut or copied files (also from a File Manager) into `target`. */
  async function paste(target: string) {
    const clip = getClipboard();
    if (!clip) return;
    const sources = clip.paths.filter(
      (s) => clip.mode === "copy" || pathKey(parent(s)) !== pathKey(target),
    );
    if (!sources.length) {
      // Cut and pasted where they are: nothing moves, and they no longer look cut.
      if (clip.mode === "move") setClipboard(null);
      return;
    }
    if (await transfer(sources, target, clip.mode))
      if (clip.mode === "move") setClipboard(null);
  }
  /**
   * Copies or moves files into `target`. A name in use asks Keep Both, Replace or Skip; a
   * file copied onto itself keeps both, as VS Code names a copy.
   */
  async function transfer(
    sources: string[],
    target: string,
    mode: TransferMode,
  ) {
    if (sources.some((s) => within(s, target)))
      throw new Error("A folder cannot be placed inside itself.");
    const { conflicts } = await fileSystem.plan(sources, target, mode);
    const resolutions: Record<string, Resolution> = {};
    for (const c of conflicts) if (c.same) resolutions[c.source] = "keepBoth";
    const others = conflicts.filter((c) => !c.same);
    if (others.length) {
      const names = others.map((c) => c.name).join(", ");
      const choice = await host().ask(
        mode === "copy" ? "Copy" : "Move",
        `${names} already ${others.length === 1 ? "exists" : "exist"} in ${baseName(target)}.`,
        ["Keep Both", "Replace", "Skip", "Cancel"],
      );
      if (choice === "Cancel") return false;
      const resolution: Resolution =
        choice === "Keep Both"
          ? "keepBoth"
          : choice === "Replace"
            ? "replace"
            : "skip";
      for (const c of others) resolutions[c.source] = resolution;
    }
    const report = await fileSystem.transfer(
      {
        id: crypto.randomUUID(),
        sources,
        destination: target,
        mode,
        resolutions,
      },
      () => {},
    );
    recordTransfer(mode, target, resolutions, report);
    // Open tabs follow moved files that kept their name.
    const done = new Set(report.completed.map(pathKey));
    if (mode === "move")
      for (const source of sources) {
        const moved = join(target, baseName(source));
        if (done.has(pathKey(moved))) followRename(source, moved);
      }
    await reload(project.id);
    if (report.completed.length) {
      setMarked({ keys: new Set(done), anchor: null });
      select(project.id, report.completed[0]);
    }
    if (report.failed.length)
      throw new Error(
        report.failed.map((f) => `${f.name}: ${f.error}`).join("\n"),
      );
    return true;
  }

  async function open(entry: Entry, side = false) {
    select(project.id, entry.path);
    if (entry.directory) await toggle(project.id, entry.path);
    else await reveal(entry.path, undefined, { side });
  }
  /**
   * A click shows the file but keeps the focus in the tree, as in VS Code, so F2, Delete and
   * the clipboard keys act on the row; a double click or Enter goes to the editor.
   */
  async function preview(entry: Entry) {
    await open(entry);
    if (entry.directory) return;
    tree.current
      ?.querySelector<HTMLElement>(`[role=treeitem][tabindex="0"]`)
      ?.focus();
  }
  async function remove(entries: Entry[]) {
    if (!entries.length) return;
    const one = entries.length === 1 ? entries[0] : null;
    const choice = await host().ask(
      "Move to Trash",
      one
        ? `Move ${one.name} to the Trash?${one.directory ? " Everything in the folder goes with it." : ""} Open tabs with unsaved changes stay open.`
        : `Move ${entries.length} items to the Trash? Folders go with everything in them. Open tabs with unsaved changes stay open.`,
      ["Move to Trash", "Cancel"],
    );
    if (choice !== "Move to Trash") return;
    // A project on a network share has no Recycle Bin: only a second, explicit answer
    // deletes those items permanently.
    const bare = await fileSystem.withoutTrash(entries.map((e) => e.path));
    if (
      bare.length &&
      (await host().ask(
        "Delete permanently",
        `${bare.length === 1 ? "This item" : `${bare.length} items`} cannot go to the Trash: the location (a network or removable drive, or a remote target) has no Recycle Bin. Delete permanently? This cannot be undone.`,
        ["Delete permanently", "Cancel"],
      )) !== "Delete permanently"
    )
      return;
    const failures = [
      ...(await fileSystem.trash(
        entries.map((e) => e.path).filter((p) => !bare.includes(p)),
      )),
      ...(bare.length ? await fileSystem.deletePermanently(bare) : []),
    ];
    const trashed = entries
      .filter(
        (e) =>
          !bare.includes(e.path) && !failures.some((f) => f.name === e.name),
      )
      .map((e) => e.path);
    const gone = entries
      .filter((e) => !failures.some((f) => f.name === e.name))
      .map((e) => e.path);
    record({ kind: "trash", paths: trashed });
    host().closeDeleted(gone);
    setMarked({ keys: new Set(), anchor: null });
    await reload(project.id);
    if (failures.length)
      throw new Error(failures.map((f) => f.error).join("\n"));
  }
  const menuItems = (entry: Entry | null): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: "New File…",
        action: () => void startCreate(entry, false).catch(report),
      },
      {
        label: "New Folder…",
        action: () => void startCreate(entry, true).catch(report),
      },
    ];
    const pasteItem: MenuItem = {
      label: "Paste",
      shortcut: keysOf("explorer.paste"),
      disabled: !clipboard,
      action: () => void paste(folderOf(entry)).catch(report),
    };
    if (!entry)
      return [
        ...items,
        "separator",
        pasteItem,
        {
          label: history.undo ? `Undo ${history.undo}` : "Undo",
          shortcut: keysOf("explorer.undo"),
          disabled: !history.undo,
          action: () => void undo().catch(report),
        },
        {
          label: history.redo ? `Redo ${history.redo}` : "Redo",
          shortcut: keysOf("explorer.redo"),
          disabled: !history.redo,
          action: () => void redo().catch(report),
        },
      ];
    if (!entry.directory)
      items.unshift(
        { label: "Open", action: () => void open(entry).catch(report) },
        {
          label: "Open to the Side",
          action: () => void open(entry, true).catch(report),
        },
        "separator",
      );
    const several = chosen().length > 1;
    items.push(
      "separator",
      {
        label: "Cut",
        shortcut: keysOf("explorer.cut"),
        action: () => copy("move"),
      },
      {
        label: "Copy",
        shortcut: keysOf("explorer.copy"),
        action: () => copy("copy"),
      },
      pasteItem,
      "separator",
      {
        label: "Reveal in File Manager",
        disabled: several,
        action: () => host().revealInFileManager(folderOf(entry)),
      },
      {
        label: "Open in Integrated Terminal",
        disabled: several,
        action: () => host().openTerminal(folderOf(entry)),
      },
      "separator",
      {
        label: "Copy Path",
        action: () => void copyPaths(false).catch(report),
      },
      {
        label: "Copy Relative Path",
        action: () => void copyPaths(true).catch(report),
      },
      "separator",
      {
        label: "Rename",
        shortcut: keysOf("explorer.rename"),
        disabled: several,
        action: () => setEdit({ kind: "rename", entry }),
      },
      {
        label: several ? "Move Selected to Trash…" : "Move to Trash…",
        shortcut: "Delete",
        action: () => void remove(chosen()).catch(report),
      },
    );
    const status = state(entry.path);
    if (!entry.directory && status && status.status !== "D")
      items.push("separator", {
        label: "Open Changes",
        action: () => host().showDiff(entry.path),
      });
    return items;
  };

  /** Starts naming a new file or folder in a row under its folder, as in VS Code. */
  async function startCreate(entry: Entry | null, directory: boolean) {
    const folder = folderOf(entry);
    if (
      pathKey(folder) !== pathKey(root) &&
      !project.expanded.has(pathKey(folder))
    )
      await toggle(project.id, folder);
    setEdit({ kind: "create", parent: folder, directory });
  }
  /** Creates or renames as typed in the row; resolves with the error to show, or null. */
  async function submitName(name: string): Promise<string | null> {
    const current = edit;
    if (!current) return null;
    try {
      if (current.kind === "create") {
        const entry = await fileSystem.create(
          current.parent,
          name,
          current.directory,
        );
        record({
          kind: "create",
          path: entry.path,
          directory: current.directory,
        });
        await reload(project.id);
        select(project.id, entry.path);
        if (!current.directory) await reveal(entry.path);
      } else {
        const entry = await fileSystem.rename(current.entry.path, name);
        record({ kind: "rename", from: current.entry.path, to: entry.path });
        followRename(current.entry.path, entry.path);
        await reload(project.id);
        select(project.id, entry.path);
      }
      return null;
    } catch (e) {
      return message(e);
    }
  }
  function doneNaming() {
    setEdit(null);
    // Back to the tree, unless a new file's editor took the focus.
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body)
        return;
      (
        tree.current?.querySelector<HTMLElement>("[aria-selected=true]") ??
        tree.current
      )?.focus();
    });
  }
  const creating = edit?.kind === "create" ? edit : null;
  const naming = (depth: number) =>
    creating && (
      <div
        className="project-row naming"
        style={{ paddingLeft: 8 + depth * 14 }}
        role="presentation"
      >
        <span className="project-twisty" aria-hidden />
        <EntryIcon name="" directory={creating.directory} />
        <InlineName
          label={creating.directory ? "New folder name" : "New file name"}
          initial=""
          submit={submitName}
          onDone={doneNaming}
        />
      </div>
    );

  function keyDown(event: React.KeyboardEvent) {
    if ((event.target as HTMLElement).closest("input")) return;
    const index = visible.findIndex((r) => r === selected);
    // Shift+arrows extend the marked range, as in the File Manager.
    const at = (i: number) => {
      const row = visible[Math.max(0, Math.min(visible.length - 1, i))];
      if (row) mark(row.entry, { shift: event.shiftKey });
    };
    const entry = selected?.entry;
    if (matches(event, "explorer.copy")) copy("copy");
    else if (matches(event, "explorer.cut")) copy("move");
    else if (matches(event, "explorer.paste")) {
      void paste(folderOf(entry ?? null)).catch(report);
    } else if (matches(event, "explorer.undo")) {
      void undo().catch(report);
    } else if (matches(event, "explorer.redo")) {
      void redo().catch(report);
    } else if (matches(event, "explorer.all")) {
      setMarked({
        keys: new Set(visible.map((r) => pathKey(r.entry.path))),
        anchor: null,
      });
    } else if (
      event.key === "Escape" &&
      (marked.keys.size || getClipboard()?.mode === "move")
    ) {
      // As in VS Code: Escape also calls off a cut, and the files look as before.
      setMarked({ keys: new Set(), anchor: null });
      if (getClipboard()?.mode === "move") setClipboard(null);
    } else if (event.key === "ArrowDown") at(index + 1);
    else if (event.key === "ArrowUp") at(index < 0 ? 0 : index - 1);
    else if (event.key === "Home") at(0);
    else if (event.key === "End") at(visible.length - 1);
    else if (event.key === "ArrowRight" && entry?.directory) {
      if (!project.expanded.has(pathKey(entry.path)))
        void toggle(project.id, entry.path);
      else at(index + 1);
    } else if (event.key === "ArrowLeft" && entry) {
      if (entry.directory && project.expanded.has(pathKey(entry.path)))
        void toggle(project.id, entry.path);
      else if (pathKey(parent(entry.path)) !== pathKey(root))
        select(project.id, parent(entry.path));
    } else if (event.key === "Enter" && entry) void open(entry).catch(report);
    else if (matches(event, "explorer.rename") && entry)
      setEdit({ kind: "rename", entry });
    else if (event.key === "Delete" && entry && !event.shiftKey)
      void remove(chosen()).catch(report);
    else return;
    event.preventDefault();
  }
  useEffect(() => {
    tree.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [project.selected]);

  // The Outline's title names the code file it shows.
  const shownId = current();
  const shown = shownId ? getDocument(shownId) : null;
  const outlined = shown?.path && within(root, shown.path) ? shown : null;
  const files = (
    <div
      className={`project-tree${over === pathKey(root) ? " drop-target" : ""}`}
      role="tree"
      aria-label="Project files"
      tabIndex={visible.length ? -1 : 0}
      ref={tree}
      onKeyDown={keyDown}
      // A click on the empty space below the rows clears the selection, as in VS Code.
      onClick={(event) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          return;
        }
        const target = event.target as HTMLElement;
        if (target.closest("[role=treeitem], .naming")) return;
        setMarked({ keys: new Set(), anchor: null });
        select(project.id, null);
        tree.current?.focus();
      }}
      onContextMenu={(event) => {
        if ((event.target as HTMLElement).closest("[role=treeitem]")) return;
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY, entry: null });
      }}
      // Pointer events rather than HTML5 drag: the native file drop handler can swallow
      // HTML5 drags in WebView2 (as in the File Manager).
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d || d.pointer !== event.pointerId) return;
        if (!d.started) {
          if (Math.hypot(event.clientX - d.x, event.clientY - d.y) <= 5) return;
          d.started = true;
          tree.current!.setPointerCapture(event.pointerId);
        }
        const row = document
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest<HTMLElement>("[role=treeitem]");
        const target = !row
          ? root
          : row.dataset.directory
            ? row.dataset.path!
            : parent(row.dataset.path!);
        const allowed = d.paths.every(
          (path) =>
            pathKey(parent(path)) !== pathKey(target) && !within(path, target),
        );
        d.target = allowed ? target : null;
        setOver(allowed ? pathKey(target) : null);
        const first = visible.find(
          (r) => pathKey(r.entry.path) === pathKey(d.paths[0]),
        )?.entry;
        setGhost({
          x: event.clientX,
          y: event.clientY,
          name: first?.name ?? baseName(d.paths[0]),
          directory: !!first?.directory,
          count: d.paths.length,
        });
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        setGhost(null);
        if (!d?.started) return;
        suppressClick.current = true;
        setOver(null);
        if (d.target) void transfer(d.paths, d.target, "move").catch(report);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setOver(null);
        setGhost(null);
      }}
    >
      {project.errors.get(pathKey(root)) && (
        <p className="project-error" role="alert">
          {project.errors.get(pathKey(root))}
        </p>
      )}
      {creating && pathKey(creating.parent) === pathKey(root) && naming(0)}
      {visible.map(({ entry, depth }) => {
        const key = pathKey(entry.path);
        const status = state(entry.path);
        const isOpen = entry.directory && project.expanded.has(key);
        const active = selected?.entry === entry;
        return (
          <Fragment key={key}>
            <div
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={entry.directory ? isOpen : undefined}
              aria-selected={isMarked(key)}
              tabIndex={
                active ||
                (!selected && depth === 0 && entry === visible[0].entry)
                  ? 0
                  : -1
              }
              className={`project-row${active ? " focused" : ""}${over === key ? " drop-target" : ""}${cut.has(key) ? " cut" : ""}${status ? ` git-${status.status}` : ""}${ignored(entry.path) ? " git-ignored" : ""}`}
              style={{ paddingLeft: 8 + depth * 14 }}
              data-path={entry.path}
              data-directory={entry.directory ? "true" : undefined}
              onPointerDown={(event) => {
                // A marked row drags every marked row; another row drags alone.
                if (event.button === 0 && !event.ctrlKey && !event.shiftKey)
                  drag.current = {
                    pointer: event.pointerId,
                    x: event.clientX,
                    y: event.clientY,
                    paths:
                      marked.keys.size > 1 && marked.keys.has(key)
                        ? chosen().map((e) => e.path)
                        : [entry.path],
                    started: false,
                    target: null,
                  };
              }}
              onClick={(event) => {
                if (suppressClick.current) {
                  suppressClick.current = false;
                  return;
                }
                const ctrl = event.ctrlKey || event.metaKey;
                mark(entry, { ctrl, shift: event.shiftKey });
                if (!ctrl && !event.shiftKey) void preview(entry).catch(report);
              }}
              onDoubleClick={(event) => {
                if (!entry.directory && !event.ctrlKey && !event.shiftKey)
                  void open(entry).catch(report);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                // Right-clicking outside the marked rows works on that row alone.
                if (!isMarked(key)) mark(entry, {});
                setMenu({ x: event.clientX, y: event.clientY, entry });
              }}
              title={
                status
                  ? status.folder
                    ? "Contains changes"
                    : GIT_LABELS[status.status]
                  : undefined
              }
            >
              <span className="project-twisty" aria-hidden>
                {entry.directory ? (isOpen ? "▾" : "▸") : ""}
              </span>
              <EntryIcon
                name={entry.name}
                directory={entry.directory}
                open={isOpen}
              />
              {edit?.kind === "rename" && pathKey(edit.entry.path) === key ? (
                <InlineName
                  label={`Rename ${entry.name}`}
                  initial={entry.name}
                  stem={!entry.directory}
                  submit={submitName}
                  onDone={doneNaming}
                />
              ) : (
                <span className="project-label">{entry.name}</span>
              )}
              {dirty.has(key) && (
                <span className="project-dirty" aria-label="Unsaved changes">
                  ●
                </span>
              )}
              {status && (
                <span className="project-git" aria-hidden>
                  {status.folder ? "•" : status.status}
                </span>
              )}
            </div>
            {creating && pathKey(creating.parent) === key && naming(depth + 1)}
          </Fragment>
        );
      })}
    </div>
  );
  return (
    <div className="project-explorer">
      <Sections
        project={project}
        view="explorer"
        sections={[
          {
            id: "files",
            title: <span className="project-root">{project.name}</span>,
            label: project.name,
            hint: root,
            size: 3,
            body: files,
            hoverActions: true,
            actions: (
              <>
                <button
                  type="button"
                  aria-label="New File…"
                  title="New File…"
                  onClick={() =>
                    void startCreate(selected?.entry ?? null, false).catch(
                      report,
                    )
                  }
                >
                  <NewFileIcon />
                </button>
                <button
                  type="button"
                  aria-label="New Folder…"
                  title="New Folder…"
                  onClick={() =>
                    void startCreate(selected?.entry ?? null, true).catch(
                      report,
                    )
                  }
                >
                  <NewFolderIcon />
                </button>
                <button
                  type="button"
                  aria-label="Refresh Explorer"
                  title="Refresh Explorer"
                  onClick={() => void reload(project.id).catch(report)}
                >
                  <RefreshIcon />
                </button>
                <button
                  type="button"
                  aria-label="Collapse Folders in Explorer"
                  title="Collapse Folders in Explorer"
                  onClick={() => collapseAll(project.id)}
                >
                  <CollapseAllIcon />
                </button>
              </>
            ),
          },
          {
            id: "outline",
            title: `Outline${outlined ? ` · ${outlined.name}` : ""}`,
            label: "Outline",
            size: 2,
            body: <Outline project={project} />,
          },
        ]}
      />
      {ghost && (
        <div
          className="project-drag-ghost"
          style={{ left: ghost.x + 12, top: ghost.y + 8 }}
          aria-hidden="true"
        >
          <EntryIcon name={ghost.name} directory={ghost.directory} />
          <span className="project-drag-name">
            {ghost.count > 1 ? `${ghost.count} items` : ghost.name}
          </span>
        </div>
      )}
      {menu && (
        <Menu
          label="File actions"
          items={menuItems(menu.entry)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
