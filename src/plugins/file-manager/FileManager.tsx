import type { CSSProperties, ReactNode } from "react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import { type ViewProps } from "../contract";
import { keysOf, matches } from "../../workspace/keybindings";
import { useCommands } from "../../workspace/commands";
import { InlineName } from "../../components/InlineName";
import { WidthResizer } from "../../components/WidthResizer";
import {
  BackIcon,
  ComputerIcon,
  FileIcon,
  FolderIcon,
  ForwardIcon,
  LinkIcon,
  MoreIcon,
  PinIcon,
  UpIcon,
} from "../../components/Icons";
import {
  fileSystem,
  isDirectory,
  isShortcut,
  type FileEntry,
} from "../../services/filesystem";
import { usePins } from "../../services/pins";
import { redo, undo, useFileHistory } from "../../files/history";
import { terminals, textFiles } from "../contract/workspace";
import { windowBackend } from "../../services/windows";
import { pathKey, plainPath } from "../../lib/paths";
import {
  back,
  forward,
  getInstance,
  navigate,
  parentOf,
  refresh,
  setQuery,
  setShowHidden,
  PINS_WIDTH,
  THIS_PC,
  thisPc,
  up,
  update,
  useFileManager,
} from "./instances";
import {
  formatDate,
  formatSize,
  relativeFolder,
  sortEntries,
  toggleSort,
  clampColumn,
  columnLayout,
  type Column,
  visibleEntries,
  type SortKey,
} from "./model";
import { select } from "../../lib/selection";
import { setClipboard } from "../../files/clipboard";
import { Menu, type MenuItem } from "../../components/Menu";
import { useModuleZoom } from "../../workspace/moduleZoom";
import {
  BASE_ROW,
  PINS_ASIDE_MIN,
  PINS_LIST_MIN,
  type Prompt,
  type Naming,
  type Drag,
  message,
  editable,
  OVERSCAN,
  emptySpace,
  TRAILING_ROWS,
} from "./parts";
import { cancelPrompt, PromptDialog } from "./PromptDialog";
import { PinSidebar, Drives, PinMenu } from "./Sidebar";
import { createOperations } from "./operations";
import { createRowDrag } from "./rowDrag";

export default function FileManagerView({
  instanceId: id,
  focused,
}: ViewProps) {
  const { state, showHidden, clipboard } = useFileManager(id);
  // Rows grow with the module's font size, in whole pixels.
  const ROW = Math.round(BASE_ROW * useModuleZoom("fileManager"));
  const history = useFileHistory();
  const commands = useCommands("File Manager", id, focused);
  const { pins: pinned, placement } = usePins();
  const [width, setWidth] = useState(Infinity);
  // A narrow panel keeps its width for the list; its pins stay behind the button.
  const pinsAside = placement === "sidebar" && width >= PINS_ASIDE_MIN;
  // However wide the pins were made, the list beside them keeps its room.
  const pinsFit = Math.max(PINS_WIDTH.min, width - PINS_LIST_MIN);
  const pinsWidth = Math.min(state?.pinsWidth ?? PINS_WIDTH.initial, pinsFit);
  const root = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null),
    crumbBar = useRef<HTMLDivElement>(null),
    columnBar = useRef<HTMLDivElement>(null);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    kind: "context" | "more" | "pins";
    x: number;
    y: number;
  } | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [naming, setNamingState] = useState<Naming | null>(null);
  // Read by the context menu's close, which runs before the field renders.
  const namingRef = useRef<Naming | null>(null);
  const setNaming = (next: Naming | null) => {
    namingRef.current = next;
    setNamingState(next);
  };
  const [scroll, setScroll] = useState(0),
    [height, setHeight] = useState(0);
  const drag = useRef<Drag | null>(null);
  const [dragView, setDragView] = useState<{
    x: number;
    y: number;
    count: number;
    target: string | null;
    panel: string | null;
    valid: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const listing = state?.listing ?? null;
  const separator = listing?.separator ?? "/";

  // While a search ran, its results replace the folder's entries.
  const search = state?.search ?? null;
  const rows = useMemo(
    () =>
      listing && state
        ? sortEntries(
            visibleEntries(
              state.search ? state.search.results : listing.entries,
              "",
              showHidden,
            ),
            state.sort,
          )
        : [],
    [listing, state?.search, state?.sort, showHidden],
  );
  const order = useMemo(() => rows.map((e) => e.path), [rows]);
  const selected = useMemo(
    () => rows.filter((e) => state?.selection.paths.has(e.path)),
    [rows, state?.selection],
  );
  const cursorIndex = state?.selection.cursor
    ? order.indexOf(state.selection.cursor)
    : -1;

  // Watch only the folder currently displayed; release it on navigation and unmount.
  const directory = listing?.directory;
  useEffect(() => {
    if (!directory || !isTauri()) return;
    let current = true;
    void fileSystem
      .watch(id, directory)
      .then(() => current && update(id, { watchError: null }))
      .catch(
        (e) =>
          current &&
          update(id, {
            watchError: `Live updates are unavailable (${message(e)}). Press F5 to refresh.`,
          }),
      );
    return () => {
      current = false;
      void fileSystem.watch(id, null).catch(() => {});
    };
  }, [id, directory]);
  // A remounted view may have missed changes while it was hidden.
  useEffect(() => {
    if (getInstance(id).listing) void refresh(id);
  }, [id]);
  useEffect(() => {
    if (focused && !root.current?.contains(document.activeElement))
      list.current?.focus();
  }, [focused]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  // The list is a new element after the This PC page: measure that one and start from where
  // it is, or the rows drawn would follow the old element's size and scroll position.
  const shownPage = state?.page;
  useEffect(() => {
    const viewport = list.current;
    if (!viewport) return;
    setScroll(viewport.scrollTop);
    const observer = new ResizeObserver(([entry]) =>
      setHeight(entry.contentRect.height),
    );
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [shownPage]);
  useEffect(() => {
    list.current?.scrollTo({ top: 0 });
    const bar = crumbBar.current;
    if (bar) bar.scrollLeft = bar.scrollWidth;
  }, [directory]);
  // Settle any open question if the view goes away (tab switch or close).
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  useEffect(() => () => cancelPrompt(promptRef.current), []);

  if (!state) return null;
  const selection = state.selection;
  const report = (text: string | null) => update(id, { notice: text });
  const operable = (entries: FileEntry[]) =>
    entries.length > 0 && entries.every((e) => !e.unsupported);

  function setSelection(next: typeof selection) {
    update(id, { selection: next });
  }
  function ensureVisible(index: number) {
    const viewport = list.current;
    if (!viewport || index < 0) return;
    const top = index * ROW;
    if (top < viewport.scrollTop) viewport.scrollTop = top;
    else if (top + ROW > viewport.scrollTop + viewport.clientHeight)
      viewport.scrollTop = top + ROW - viewport.clientHeight;
  }
  function ask<T>(make: (resolve: (value: T) => void) => Prompt) {
    return new Promise<T>((resolve) =>
      setPrompt(
        make((value) => {
          setPrompt(null);
          resolve(value);
          // The modal dialog keeps the page inert until it unmounts; refocus afterwards.
          setTimeout(() => list.current?.focus());
        }),
      ),
    );
  }
  const confirm = (title: string, text: string, action: string) =>
    ask<boolean>((resolve) => ({
      kind: "confirm",
      title,
      message: text,
      action,
      resolve,
    }));
  const run = (work: () => Promise<unknown>) =>
    void work().catch((e) => report(message(e)));
  const {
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
  } = createOperations({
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
  });
  const { listPointerMove, listPointerUp, listPointerCancel, rowPointerDown } =
    createRowDrag({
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
    });

  function moveCursor(index: number, extend: boolean) {
    if (!rows.length) return;
    const target = order[Math.max(0, Math.min(order.length - 1, index))];
    setSelection(select(selection, order, target, { shift: extend }));
    ensureVisible(order.indexOf(target));
  }
  function openContextMenu(x: number, y: number) {
    setMenu({ kind: "context", x, y });
  }
  function listKey(event: KeyboardEvent) {
    if (event.target !== list.current) return;
    const ctrl = event.ctrlKey || event.metaKey,
      key = event.key;
    const page = Math.max(1, Math.floor(height / ROW) - 1);
    const handled = () => event.preventDefault();
    if (key === "ArrowDown" || key === "ArrowUp") {
      handled();
      moveCursor(
        cursorIndex < 0 ? 0 : cursorIndex + (key === "ArrowDown" ? 1 : -1),
        event.shiftKey,
      );
    } else if (key === "PageDown" || key === "PageUp") {
      handled();
      moveCursor(
        cursorIndex + (key === "PageDown" ? page : -page),
        event.shiftKey,
      );
    } else if (key === "Home" || key === "End") {
      handled();
      moveCursor(key === "Home" ? 0 : rows.length - 1, event.shiftKey);
    } else if (key === " " && ctrl && state!.selection.cursor) {
      handled();
      setSelection(
        select(selection, order, state!.selection.cursor, { ctrl: true }),
      );
    } else if (key === "Enter") {
      handled();
      openEntries(selected);
    } else if (matches(event, "files.trash")) {
      handled();
      remove(false);
    } else if (matches(event, "files.delete")) {
      handled();
      remove(true);
    } else if (matches(event, "files.rename")) {
      handled();
      rename();
    } else if (
      key === "Escape" &&
      (selection.paths.size || clipboard?.mode === "move")
    ) {
      // Also calls off a cut: the files look as before and stay where they are.
      handled();
      setSelection({ paths: new Set(), anchor: null, cursor: null });
      if (clipboard?.mode === "move") setClipboard(null);
    } else if (matches(event, "files.all")) {
      handled();
      setSelection({
        paths: new Set(order),
        anchor: order[0] ?? null,
        cursor: state!.selection.cursor,
      });
    } else if (matches(event, "files.copy") || matches(event, "files.cut")) {
      handled();
      copy(matches(event, "files.copy") ? "copy" : "move");
    } else if (matches(event, "files.paste")) {
      handled();
      paste();
    } else if (matches(event, "files.undo")) {
      handled();
      run(undo);
    } else if (matches(event, "files.redo")) {
      handled();
      run(redo);
    } else if (key === "ContextMenu" || (key === "F10" && event.shiftKey)) {
      handled();
      const rect = list.current!.getBoundingClientRect();
      const index = Math.max(0, cursorIndex);
      openContextMenu(
        rect.left + 40,
        rect.top + index * ROW - list.current!.scrollTop + ROW,
      );
    }
  }
  function rootKey(event: KeyboardEvent) {
    const ctrl = event.ctrlKey || event.metaKey;
    if (matches(event, "files.path")) {
      event.preventDefault();
      setEditingPath(listing?.directory ?? "");
    } else if (matches(event, "files.refresh")) {
      event.preventDefault();
      void refresh(id);
    } else if (editable(event.target)) {
      return;
    } else if (matches(event, "files.back")) {
      event.preventDefault();
      back(id);
    } else if (matches(event, "files.forward")) {
      event.preventDefault();
      forward(id);
    } else if (
      (event.altKey && !ctrl && event.key === "ArrowUp") ||
      matches(event, "files.up")
    ) {
      event.preventDefault();
      up(id);
    }
  }

  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const last = Math.min(
    rows.length,
    Math.ceil((scroll + height) / ROW) + OVERSCAN,
  );
  // By key: the IDE Explorer spells a project's paths its own way.
  const cut =
    clipboard?.mode === "move" ? new Set(clipboard.paths.map(pathKey)) : null;
  const adding = naming && naming.kind !== "rename" ? naming : null;
  const shift = adding ? ROW : 0;
  const single = selected.length === 1 ? selected[0] : null;
  // The This PC page keeps the last folder's listing for Back; nothing acts on it there.
  const shown = state.page === "folder" ? listing : null;
  const createItems: MenuItem[] = [
    { label: "New file", disabled: !shown, action: () => create(false) },
    { label: "New folder", disabled: !shown, action: () => create(true) },
  ];
  // A folder right-clicked, else the folder shown, as in a file explorer.
  const here =
    single && isDirectory(single) && !single.unsupported
      ? single.path
      : (shown?.directory ?? null);
  const openHereItems: MenuItem[] = [
    {
      label: "Open in Terminal",
      disabled: !here,
      action: () => {
        if (here && !terminals.open(here))
          report("A terminal cannot open here.");
      },
    },
    {
      label: "Open in Text Editor",
      disabled: !here,
      action: () => {
        if (here && !textFiles.openFolder(here))
          report("A Text Editor cannot open here.");
      },
    },
    {
      label: "Open in IDE (New Window)",
      disabled: !here,
      action: () => here && run(() => windowBackend.open(here)),
    },
  ];
  const contextItems: MenuItem[] = [
    {
      label: "Open",
      shortcut: "Enter",
      disabled:
        !operable(selected) ||
        (selected.length > 1 && selected.some(isDirectory)),
      action: () => openEntries(selected),
    },
    "separator",
    {
      label: "Cut",
      shortcut: "Ctrl X",
      disabled: !operable(selected),
      action: () => copy("move"),
    },
    {
      label: "Copy",
      shortcut: "Ctrl C",
      disabled: !operable(selected),
      action: () => copy("copy"),
    },
    {
      label: "Paste",
      shortcut: "Ctrl V",
      disabled: !clipboard || !shown,
      action: paste,
    },
    {
      label: "Copy Path",
      disabled: !selected.length,
      // One path per line, as the IDE Explorer's Copy Path.
      action: () =>
        void navigator.clipboard
          .writeText(selected.map((e) => plainPath(e.path)).join("\n"))
          .catch(() => report("The path could not be copied.")),
    },
    {
      label: history.undo ? `Undo ${history.undo}` : "Undo",
      shortcut: keysOf("files.undo"),
      disabled: !history.undo,
      action: () => run(undo),
    },
    {
      label: history.redo ? `Redo ${history.redo}` : "Redo",
      shortcut: keysOf("files.redo"),
      disabled: !history.redo,
      action: () => run(redo),
    },
    "separator",
    {
      label: "Rename",
      shortcut: "F2",
      disabled: !single || single.unsupported,
      action: rename,
    },
    {
      label: single && pinOf(single.path) ? "Unpin" : "Pin",
      disabled: !single || single.unsupported || single.broken,
      action: () => single && togglePin(single.path),
    },
    "separator",
    {
      label: "Delete",
      shortcut: "Del",
      disabled: !operable(selected),
      action: () => remove(false),
    },
    "separator",
    ...createItems,
    "separator",
    ...openHereItems,
  ];
  const moreItems: MenuItem[] = [
    ...createItems,
    "separator",
    {
      label: "Show hidden files",
      checked: showHidden,
      action: () => run(() => setShowHidden(!showHidden)),
    },
    { label: "Refresh", shortcut: "F5", action: () => void refresh(id) },
    "separator",
    {
      label: "Delete permanently…",
      shortcut: "Shift Del",
      disabled: !operable(selected),
      action: () => remove(true),
    },
  ];
  commands.current = [
    {
      label: "Go Back",
      shortcut: keysOf("files.back"),
      action: () => back(id),
    },
    {
      label: "Go Forward",
      shortcut: keysOf("files.forward"),
      action: () => forward(id),
    },
    {
      label: "Parent Folder",
      shortcut: keysOf("files.up"),
      action: () => up(id),
    },
    {
      label: "Edit Path",
      shortcut: keysOf("files.path"),
      action: () => setEditingPath(listing?.directory ?? ""),
    },
    { label: thisPc(state), action: () => void navigate(id, THIS_PC) },
    ...moreItems,
    ...openHereItems,
  ];
  const hiddenCount = listing
    ? listing.entries.filter((e) => e.hidden).length
    : 0;
  const sortButton = (key: SortKey, label: string) => (
    <button
      role="columnheader"
      aria-sort={
        state.sort.by === key
          ? state.sort.direction === "asc"
            ? "ascending"
            : "descending"
          : "none"
      }
      onClick={() => update(id, { sort: toggleSort(state.sort, key) })}
    >
      {label}
      {state.sort.by === key && (
        <span aria-hidden="true">
          {state.sort.direction === "asc" ? " ▲" : " ▼"}
        </span>
      )}
    </button>
  );

  /** A column header with the edge that resizes it, as in Windows Explorer. */
  const column = (key: Column, title: string, cell: ReactNode) => (
    <div className={`fm-column fm-column-${key}`}>
      {cell}
      <WidthResizer
        className="fm-column-resize"
        label={`Resize ${title} column`}
        width={(handle) => handle.parentElement!.getBoundingClientRect().width}
        onWidth={(width) =>
          update(id, {
            columns: { ...state.columns, [key]: clampColumn(width) },
          })
        }
        onReset={() => {
          const columns = { ...state.columns };
          delete columns[key];
          update(id, { columns });
        }}
      />
    </div>
  );
  const layout = columnLayout(state.columns, Boolean(search));

  return (
    <div
      ref={root}
      className="file-manager"
      onKeyDown={rootKey}
      onMouseUp={(e) => {
        if (e.button === 3) back(id);
        if (e.button === 4) forward(id);
      }}
    >
      <div className="fm-toolbar">
        <button
          aria-label="Back"
          title="Back"
          disabled={!state.history.back.length}
          onClick={() => back(id)}
        >
          <BackIcon />
        </button>
        <button
          aria-label="Forward"
          title="Forward"
          disabled={!state.history.forward.length}
          onClick={() => forward(id)}
        >
          <ForwardIcon />
        </button>
        <button
          aria-label="Up"
          title="Up (Backspace)"
          disabled={!listing || state.page === "drives"}
          onClick={() => up(id)}
        >
          <UpIcon />
        </button>
        {editingPath !== null ? (
          <input
            className="fm-path"
            aria-label="Folder path"
            autoFocus
            spellCheck={false}
            value={editingPath}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setEditingPath(e.target.value)}
            onBlur={() => setEditingPath(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const target = editingPath.trim();
                setEditingPath(null);
                list.current?.focus();
                if (target) void navigate(id, target);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setEditingPath(null);
                list.current?.focus();
              }
            }}
          />
        ) : (
          <div
            ref={crumbBar}
            className="fm-crumbs"
            title="Click to type a path (Ctrl+L)"
            onClick={(e) => {
              if (e.target === e.currentTarget)
                setEditingPath(listing?.directory ?? "");
            }}
          >
            <nav aria-label="Folder path">
              {/* This PC leads the path, as in a file explorer; it lists the drives. */}
              <span>
                <button
                  className="fm-crumb fm-crumb-pc"
                  title={state.page === "drives" ? undefined : thisPc(state)}
                  aria-label={thisPc(state)}
                  aria-current={
                    state.page === "drives" ? "location" : undefined
                  }
                  onClick={() => void navigate(id, THIS_PC)}
                >
                  <ComputerIcon />
                  {state.page === "drives" && thisPc(state)}
                </button>
              </span>
              {state.page === "folder" &&
                listing?.crumbs.map((crumb, index) => (
                  <span key={crumb.path}>
                    <span className="fm-crumb-separator" aria-hidden="true">
                      ›
                    </span>
                    <button
                      className="fm-crumb"
                      data-drop-directory={crumb.path}
                      aria-current={
                        index === listing.crumbs.length - 1
                          ? "location"
                          : undefined
                      }
                      onClick={() => void navigate(id, crumb.path)}
                    >
                      {crumb.name}
                    </button>
                  </span>
                ))}
            </nav>
            <button
              className="fm-edit-path"
              aria-label="Edit path"
              onClick={() => setEditingPath(listing?.directory ?? "")}
            />
          </div>
        )}
        <input
          className="fm-filter"
          type="search"
          aria-label="Search this folder"
          placeholder={
            state.page === "drives" || !listing
              ? "Search"
              : `Search ${listing.crumbs[listing.crumbs.length - 1]?.name ?? ""}`
          }
          title="Names in this folder and its subfolders; * and ? match any characters"
          spellCheck={false}
          disabled={state.page === "drives"}
          value={state.query}
          onChange={(e) => setQuery(id, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && state.query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery(id, "");
            } else if (e.key === "Enter") {
              // Search again at once, as after typing.
              e.preventDefault();
              setQuery(id, state.query);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              list.current?.focus();
              if (!state.selection.cursor && order.length)
                setSelection(select(selection, order, order[0], {}));
            }
          }}
        />
        {!pinsAside && (
          <button
            aria-label="Pinned items"
            title="Pinned items"
            aria-haspopup="dialog"
            aria-expanded={menu?.kind === "pins"}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu(
                menu?.kind === "pins"
                  ? null
                  : { kind: "pins", x: rect.right - 260, y: rect.bottom + 4 },
              );
            }}
          >
            <PinIcon />
          </button>
        )}
        <button
          aria-label="More actions"
          title="More actions"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === "more"}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenu(
              menu?.kind === "more"
                ? null
                : { kind: "more", x: rect.right - 220, y: rect.bottom + 4 },
            );
          }}
        >
          <MoreIcon />
        </button>
      </div>
      {state.notice && (
        <div className="fm-notice" role="alert">
          <span>{state.notice}</span>
          <button aria-label="Dismiss message" onClick={() => report(null)}>
            ×
          </button>
        </div>
      )}
      <div className="fm-body">
        {pinsAside && (
          <>
            <PinSidebar
              width={pinsWidth}
              current={shown?.directory ?? null}
              dropTarget={dragView?.target ?? null}
              isPinned={(path) => !!pinOf(path)}
              onActivate={activatePin}
              onToggle={togglePin}
              onError={(e) => report(message(e))}
            />
            <WidthResizer
              className="fm-pins-resize"
              label="Resize pinned items"
              width={pinsWidth}
              onWidth={(next) =>
                update(id, {
                  pinsWidth: Math.round(
                    Math.max(
                      PINS_WIDTH.min,
                      Math.min(PINS_WIDTH.max, pinsFit, next),
                    ),
                  ),
                })
              }
            />
          </>
        )}
        <div
          className="fm-main"
          style={
            {
              "--fm-columns": layout.template,
              "--fm-width": `${layout.width}px`,
            } as CSSProperties
          }
        >
          {state.page === "drives" ? (
            <Drives
              drives={state.drives}
              onOpen={(path) => void navigate(id, path)}
            />
          ) : (
            <>
              <div className="fm-columns-bar" ref={columnBar}>
                <div className="fm-columns" role="row">
                  {column("name", "Name", sortButton("name", "Name"))}
                  {search &&
                    column(
                      "folder",
                      "Folder",
                      <span role="columnheader" className="fm-folder-header">
                        Folder
                      </span>,
                    )}
                  {column("size", "Size", sortButton("size", "Size"))}
                  {column(
                    "modified",
                    "Modified",
                    sortButton("modified", "Modified"),
                  )}
                </div>
              </div>
              <div
                ref={list}
                className={`fm-list ${dragView ? "dragging" : ""}${search ? " searching" : ""}`}
                role="listbox"
                aria-label="Folder contents"
                aria-multiselectable="true"
                aria-activedescendant={
                  cursorIndex >= first && cursorIndex < last
                    ? `${id}-row-${cursorIndex}`
                    : undefined
                }
                tabIndex={0}
                onScroll={(e) => {
                  setScroll(e.currentTarget.scrollTop);
                  // The header scrolls sideways with the rows.
                  if (columnBar.current)
                    columnBar.current.scrollLeft = e.currentTarget.scrollLeft;
                }}
                onKeyDown={listKey}
                onPointerMove={listPointerMove}
                onPointerUp={listPointerUp}
                onPointerCancel={listPointerCancel}
                onPointerDown={(e) => {
                  if (emptySpace(e) && e.button === 0)
                    setSelection({
                      paths: new Set(),
                      anchor: null,
                      cursor: null,
                    });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (emptySpace(e))
                    setSelection({
                      paths: new Set(),
                      anchor: null,
                      cursor: null,
                    });
                  openContextMenu(e.clientX, e.clientY);
                }}
              >
                <div
                  className="fm-rows"
                  style={{
                    height: (rows.length + TRAILING_ROWS) * ROW + shift,
                  }}
                >
                  {adding && (
                    <div
                      className="fm-row naming"
                      style={{ top: 0, height: ROW }}
                      role="presentation"
                    >
                      <span className="fm-name">
                        <span className="fm-icon">
                          {adding.kind === "folder" ? (
                            <FolderIcon />
                          ) : (
                            <FileIcon />
                          )}
                        </span>
                        <InlineName
                          label={
                            adding.kind === "folder"
                              ? "New folder name"
                              : "New file name"
                          }
                          initial=""
                          submit={submitName}
                          onDone={doneNaming}
                        />
                      </span>
                    </div>
                  )}
                  {rows.slice(first, last).map((entry, offset) => {
                    const index = first + offset;
                    const isSelected = selection.paths.has(entry.path);
                    const folder = isDirectory(entry);
                    return (
                      <div
                        key={entry.path}
                        id={`${id}-row-${index}`}
                        role="option"
                        aria-selected={isSelected}
                        className={[
                          "fm-row",
                          isSelected && "selected",
                          index === cursorIndex && "cursor",
                          cut?.has(pathKey(entry.path)) && "cut",
                          entry.hidden && "hidden-entry",
                          entry.broken && "broken",
                          entry.unsupported && "unsupported",
                          dragView?.target === entry.path &&
                            (dragView.valid ? "drop-ok" : "drop-no"),
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={{ top: index * ROW + shift, height: ROW }}
                        data-drop-directory={
                          folder && !entry.unsupported ? entry.path : undefined
                        }
                        title={
                          entry.unsupported
                            ? "This name is not valid Unicode; Mozaik cannot act on it"
                            : entry.broken
                              ? "Broken link: the target is missing or loops"
                              : entry.kind === "symlink"
                                ? "Link"
                                : isShortcut(entry.name)
                                  ? "Shortcut: opens what it points at"
                                  : undefined
                        }
                        onPointerDown={(e) => rowPointerDown(e, entry)}
                        onClick={(e) => {
                          if (suppressClick.current) {
                            suppressClick.current = false;
                            return;
                          }
                          setSelection(
                            select(selection, order, entry.path, {
                              ctrl: e.ctrlKey || e.metaKey,
                              shift: e.shiftKey,
                            }),
                          );
                        }}
                        onDoubleClick={() => openEntries([entry])}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!isSelected)
                            setSelection(
                              select(selection, order, entry.path, {}),
                            );
                          openContextMenu(e.clientX, e.clientY);
                        }}
                      >
                        <span className="fm-name">
                          <span className="fm-icon">
                            {folder ? <FolderIcon /> : <FileIcon />}
                            {(entry.kind === "symlink" ||
                              isShortcut(entry.name)) && (
                              <span className="fm-link" aria-label="link">
                                <LinkIcon />
                              </span>
                            )}
                          </span>
                          {naming?.kind === "rename" &&
                          naming.path === entry.path ? (
                            <InlineName
                              label={`Rename ${entry.name}`}
                              initial={entry.name}
                              stem={!folder}
                              submit={submitName}
                              onDone={doneNaming}
                            />
                          ) : (
                            <span className="fm-label">{entry.name}</span>
                          )}
                        </span>
                        {search && (
                          <span
                            className="fm-folder"
                            title={parentOf(entry.path, separator)}
                          >
                            {relativeFolder(entry.path, search.root, separator)}
                          </span>
                        )}
                        <span className="fm-size">
                          {folder ? "—" : formatSize(entry.size)}
                        </span>
                        <span className="fm-date">
                          {formatDate(entry.modified)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {!listing && state.error && (
                  <div className="fm-state" role="alert">
                    <p>{state.error}</p>
                    <button onClick={() => void navigate(id, null)}>
                      Open home folder
                    </button>
                  </div>
                )}
                {!listing && !state.error && (
                  <p className="fm-state muted">Loading…</p>
                )}
                {listing && !rows.length && (
                  <p className="fm-state muted">
                    {search
                      ? search.error
                        ? search.error
                        : search.running
                          ? "Searching…"
                          : `No items match “${search.query}”.`
                      : listing.entries.length
                        ? "Only hidden items are in this folder."
                        : "This folder is empty."}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="fm-status">
        {state.operation ? (
          <span className="fm-progress" role="status">
            {state.operation.label} ·{" "}
            {state.operation.total === undefined
              ? `${state.operation.files} files`
              : `${state.operation.files} of ${state.operation.total} items`}
            {state.operation.current && ` · ${state.operation.current}`}
            {!state.operation.uncancellable && (
              <button
                onClick={() =>
                  run(() => fileSystem.cancel(state.operation!.id))
                }
              >
                Cancel
              </button>
            )}
          </span>
        ) : (
          <span role="status">
            {state.loading && listing ? "Loading… · " : ""}
            {search?.running ? "Searching… · " : ""}
            {state.page === "drives"
              ? `${state.drives?.length ?? 0} drives`
              : rows.length === 1
                ? `1 ${search ? "result" : "item"}`
                : `${rows.length} ${search ? "results" : "items"}`}
            {search?.truncated ? " (more match; refine the search)" : ""}
            {selected.length ? ` · ${selected.length} selected` : ""}
            {!showHidden && hiddenCount ? ` · ${hiddenCount} hidden` : ""}
            {listing?.unreadable ? ` · ${listing.unreadable} unreadable` : ""}
          </span>
        )}
        {state.watchError && (
          <span className="fm-watch">{state.watchError}</span>
        )}
      </div>
      {menu?.kind === "context" && (
        <Menu
          label="File actions"
          items={contextItems}
          x={menu.x}
          y={menu.y}
          onClose={() => {
            setMenu(null);
            if (!namingRef.current) list.current?.focus();
          }}
        />
      )}
      {menu?.kind === "more" && (
        <Menu
          label="More actions"
          items={moreItems}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
      {menu?.kind === "pins" && (
        <PinMenu
          x={menu.x}
          y={menu.y}
          current={listing?.directory ?? null}
          isPinned={(path) => !!pinOf(path)}
          onActivate={(path, kind) => {
            setMenu(null);
            activatePin(path, kind);
          }}
          onToggle={(path) => togglePin(path)}
          onError={(e) => report(message(e))}
          onClose={() => setMenu(null)}
        />
      )}
      {dragView && (
        <div
          className={`fm-drag ${dragView.valid ? "" : "invalid"}`}
          style={{ left: dragView.x + 14, top: dragView.y + 10 }}
        >
          {dragView.panel
            ? dragView.valid
              ? `Open ${dragView.count === 1 ? "1 file" : `${dragView.count} files`} here`
              : "Only files open in an editor"
            : dragView.valid
              ? `Move ${dragView.count === 1 ? "1 item" : `${dragView.count} items`}`
              : "Drop on a different folder"}
        </div>
      )}
      {prompt && <PromptDialog prompt={prompt} />}
    </div>
  );
}
