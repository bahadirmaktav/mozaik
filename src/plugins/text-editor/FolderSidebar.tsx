import { Fragment, useEffect, useRef, useState } from "react";
import { rows, type Entry } from "../../lib/tree";
import { parent, pathKey } from "../../lib/paths";
import { CloseIcon, NewFileIcon, NewFolderIcon } from "../../components/Icons";
import { Dialog } from "../../components/Dialog";
import { InlineName } from "../../components/InlineName";
import { Menu, type MenuItem } from "../../components/Menu";
import { useRowDrag } from "../../components/useRowDrag";
import { matches } from "../../workspace/keybindings";
import { WidthResizer } from "../../components/WidthResizer";
import { closeFolder, select, setWidth, toggle, useFolder } from "./folders";
import {
  canMove,
  createEntry,
  moveEntry,
  renameEntry,
  trashEntry,
} from "./folderFiles";

/** A name typed in the tree: a new item in `folder`, or an item's new name. */
type Naming =
  | { kind: "create"; folder: string; directory: boolean }
  | { kind: "rename"; path: string };

/**
 * A Text Editor panel's folder, as in Sublime Text's sidebar: a lazy tree whose files open
 * in one tab of the panel, each in place of the one before. A right click, or the buttons shown over the sidebar, create, rename
 * and trash; dragging a row moves it. Its right edge resizes it.
 */
export function FolderSidebar({
  panel,
  onOpen,
}: {
  panel: string;
  onOpen: (path: string) => void;
}) {
  const folder = useFolder(panel);
  const tree = useRef<HTMLDivElement>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    entry: Entry | null;
  } | null>(null);
  const [trashing, setTrashing] = useState<{
    entry: Entry;
    permanently: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = (e: unknown) =>
    setError(String(e instanceof Error ? e.message : e));
  const drag = useRowDrag({
    tree,
    root: folder?.root ?? "",
    allowed: canMove,
    onDrop: (path, target) => {
      setError(null);
      void moveEntry(panel, path, target).catch(report);
    },
  });
  useEffect(() => {
    tree.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [folder?.selected]);
  if (!folder) return null;
  const visible = rows(folder.root, folder.expanded, folder.children);
  const selected = visible.find((r) => r.entry.path === folder.selected);
  const activate = (path: string, directory: boolean) => {
    if (directory) void toggle(panel, path);
    else {
      select(panel, path);
      onOpen(path);
    }
  };
  const focusTree = () =>
    setTimeout(() => {
      // A new file's editor may have taken the focus.
      if (document.activeElement && document.activeElement !== document.body)
        return;
      (
        tree.current?.querySelector<HTMLElement>("[aria-selected=true]") ??
        tree.current
      )?.focus();
    });
  /** New items go into the folder of the row, or beside a file; else to the top. */
  function create(entry: Entry | null, directory: boolean) {
    const into = !entry
      ? folder!.root
      : entry.directory
        ? entry.path
        : parent(entry.path);
    if (!folder!.expanded.has(pathKey(into))) void toggle(panel, into);
    setNaming({ kind: "create", folder: into, directory });
  }
  async function submit(name: string) {
    if (naming?.kind === "rename") return renameEntry(panel, naming.path, name);
    if (!naming) return null;
    const { directory } = naming;
    const made = await createEntry(panel, naming.folder, name, directory);
    if ("error" in made) return made.error;
    if (!directory) onOpen(made.path);
    return null;
  }
  const doneNaming = () => {
    setNaming(null);
    focusTree();
  };
  async function remove() {
    if (!trashing) return;
    const { entry, permanently } = trashing;
    setTrashing(null);
    setError(null);
    try {
      if (!(await trashEntry(panel, entry, permanently)))
        return setTrashing({ entry, permanently: true });
    } catch (e) {
      report(e);
    }
    focusTree();
  }
  const menuItems = (entry: Entry | null): MenuItem[] => [
    { label: "New File…", action: () => create(entry, false) },
    { label: "New Folder…", action: () => create(entry, true) },
    ...(entry
      ? ([
          "separator",
          {
            label: "Rename",
            shortcut: "F2",
            action: () => setNaming({ kind: "rename", path: entry.path }),
          },
          {
            label: "Move to Trash…",
            shortcut: "Delete",
            action: () => setTrashing({ entry, permanently: false }),
          },
        ] as MenuItem[])
      : []),
  ];
  const newRow = (at: string, depth: number) =>
    naming?.kind === "create" &&
    pathKey(naming.folder) === pathKey(at) && (
      <div
        className="project-row naming"
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        <span className="project-twisty" aria-hidden>
          {naming.directory ? "▸" : ""}
        </span>
        <InlineName
          label={naming.directory ? "New folder name" : "New file name"}
          initial=""
          submit={submit}
          onDone={doneNaming}
        />
      </div>
    );
  function keyDown(event: React.KeyboardEvent) {
    const index = selected ? visible.indexOf(selected) : -1;
    const at = (i: number) => {
      const row = visible[Math.max(0, Math.min(visible.length - 1, i))];
      if (row) select(panel, row.entry.path);
    };
    const entry = selected?.entry;
    const open = (path: string) => folder!.expanded.has(pathKey(path));
    if (entry && matches(event, "items.delete"))
      setTrashing({ entry, permanently: false });
    else if (entry && matches(event, "items.rename"))
      setNaming({ kind: "rename", path: entry.path });
    else if (event.key === "ArrowDown") at(index + 1);
    else if (event.key === "ArrowUp") at(index < 0 ? 0 : index - 1);
    else if (event.key === "Home") at(0);
    else if (event.key === "End") at(visible.length - 1);
    else if (event.key === "ArrowRight" && entry?.directory) {
      if (!open(entry.path)) void toggle(panel, entry.path);
      else at(index + 1);
    } else if (event.key === "ArrowLeft" && entry) {
      if (entry.directory && open(entry.path)) void toggle(panel, entry.path);
      else if (pathKey(parent(entry.path)) !== pathKey(folder!.root))
        select(panel, parent(entry.path));
    } else if (event.key === "Enter" && entry)
      activate(entry.path, entry.directory);
    else return;
    event.preventDefault();
  }
  return (
    <aside
      className="folder-sidebar"
      aria-label={`Folder ${folder.name}`}
      style={{ width: folder.width }}
    >
      <div className="folder-header" title={folder.root}>
        <span className="folder-name">{folder.name}</span>
        <button
          type="button"
          className="hover-action"
          aria-label="New File…"
          title="New File…"
          onClick={() => create(selected?.entry ?? null, false)}
        >
          <NewFileIcon />
        </button>
        <button
          type="button"
          className="hover-action"
          aria-label="New Folder…"
          title="New Folder…"
          onClick={() => create(selected?.entry ?? null, true)}
        >
          <NewFolderIcon />
        </button>
        <button
          type="button"
          aria-label="Close folder"
          title="Close folder"
          onClick={() => closeFolder(panel)}
        >
          <CloseIcon />
        </button>
      </div>
      <div
        className={`project-tree folder-tree${drag.over === folder.root ? " drop-target" : ""}`}
        role="tree"
        aria-label="Folder files"
        tabIndex={visible.length ? -1 : 0}
        ref={tree}
        onKeyDown={keyDown}
        onClick={(event) => {
          // A click on the free space selects the folder: new items go to its top.
          if (!drag.dragged() && event.target === event.currentTarget)
            select(panel, null);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY, entry: null });
        }}
        {...drag.handlers}
      >
        {error && (
          <p className="project-error" role="alert">
            {error}
          </p>
        )}
        {newRow(folder.root, 0)}
        {folder.errors.get(pathKey(folder.root)) && (
          <p className="project-error" role="alert">
            {folder.errors.get(pathKey(folder.root))}
          </p>
        )}
        {visible.map(({ entry, depth }) => {
          const isOpen =
            entry.directory && folder.expanded.has(pathKey(entry.path));
          const active = selected?.entry === entry;
          const renaming =
            naming?.kind === "rename" && naming.path === entry.path;
          return (
            <Fragment key={pathKey(entry.path)}>
              <div
                role="treeitem"
                data-drop={entry.directory ? entry.path : parent(entry.path)}
                aria-level={depth + 1}
                aria-expanded={entry.directory ? isOpen : undefined}
                aria-selected={active}
                tabIndex={
                  active || (!selected && entry === visible[0].entry) ? 0 : -1
                }
                className={`project-row${entry.directory && drag.over === entry.path ? " drop-target" : ""}`}
                style={{ paddingLeft: 8 + depth * 14 }}
                title={entry.path}
                onPointerDown={(event) =>
                  drag.start(event, entry.path, entry.name)
                }
                onClick={(event) => {
                  event.stopPropagation();
                  if (!drag.dragged()) activate(entry.path, entry.directory);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  select(panel, entry.path);
                  setMenu({ x: event.clientX, y: event.clientY, entry });
                }}
              >
                <span className="project-twisty" aria-hidden>
                  {entry.directory ? (isOpen ? "▾" : "▸") : ""}
                </span>
                {renaming ? (
                  <InlineName
                    label={`Rename ${entry.name}`}
                    initial={entry.name}
                    stem={!entry.directory}
                    submit={submit}
                    onDone={doneNaming}
                  />
                ) : (
                  <span className="project-label">{entry.name}</span>
                )}
              </div>
              {isOpen && newRow(entry.path, depth + 1)}
            </Fragment>
          );
        })}
      </div>
      <WidthResizer
        className="folder-resize"
        label="Resize folder"
        width={folder.width}
        onWidth={(width) => setWidth(panel, width)}
      />
      {drag.ghost}
      {menu && (
        <Menu
          label="File actions"
          items={menuItems(menu.entry)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
      {trashing && (
        <Dialog
          title={trashing.permanently ? "Delete permanently" : "Move to Trash"}
          onCancel={() => setTrashing(null)}
        >
          <p>
            {trashing.permanently
              ? `${trashing.entry.name} cannot go to the Trash: the location has no Recycle Bin. Delete it permanently? This cannot be undone.`
              : `Move ${trashing.entry.name} to the Trash?${trashing.entry.directory ? " Everything in the folder goes with it." : ""} Its open tabs stay open.`}
          </p>
          <div className="dialog-actions">
            <button className="danger" onClick={() => void remove()}>
              {trashing.permanently ? "Delete permanently" : "Move to Trash"}
            </button>
            <button data-autofocus onClick={() => setTrashing(null)}>
              Cancel
            </button>
          </div>
        </Dialog>
      )}
    </aside>
  );
}
