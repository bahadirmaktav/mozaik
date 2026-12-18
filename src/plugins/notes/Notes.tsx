import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { ViewProps } from "../contract";
import type { EditorView } from "@codemirror/view";
import { matches } from "../../workspace/keybindings";
import { useCommands } from "../../workspace/commands";
import { Dialog } from "../../components/Dialog";
import { Menu, type MenuItem } from "../../components/Menu";
import { NewFileIcon, NewFolderIcon, TrashIcon } from "../../components/Icons";
import { useRowDrag } from "../../components/useRowDrag";
import {
  MarkdownView,
  ModeButtons,
  PREVIEW_ORDER,
  type PreviewMode,
} from "../../editor-core/MarkdownPreview";
import { InlineName } from "../../components/InlineName";
import {
  groupOf,
  isNote,
  nameOf,
  type NotesListing,
} from "../../services/notes";
import {
  chooseNotesFolder,
  commit,
  draftOf,
  isExpanded,
  load,
  modeOf,
  notes,
  overwriteNote,
  refresh,
  reloadNote,
  savedText,
  setMode,
  targetGroup,
  unreadable,
  useNotes,
  type Mode,
} from "./store";
import { baseName, join, relative, within } from "../../lib/paths";
import { NoteEditor } from "./NoteEditor";

/** A name typed in the tree, as in a file explorer: a new note or group, or a rename. */
type Naming =
  | { kind: "note" | "group"; group: string }
  | { kind: "rename"; path: string }
  | null;
interface Row {
  path: string;
  name: string;
  group: boolean;
  depth: number;
}
/** Groups first, then notes, by name; the contents of open groups follow each group. */
function rowsOf(listing: NotesListing): Row[] {
  const rows: Row[] = [];
  const walk = (group: string, depth: number) => {
    for (const path of listing.groups)
      if (groupOf(path) === group) {
        rows.push({ path, name: nameOf(path), group: true, depth });
        if (isExpanded(path)) walk(path, depth + 1);
      }
    for (const note of listing.notes)
      if (groupOf(note.path) === group)
        rows.push({ path: note.path, name: note.title, group: false, depth });
  };
  walk("", 0);
  return rows;
}
/** The preview modes of the Text Editor's bar, for a note. */
const MODES: Record<Mode, PreviewMode> = {
  edit: "off",
  split: "side",
  preview: "only",
};
function showMode(path: string, shown: PreviewMode) {
  if (shown === "only") void commit(path);
  const mode = (Object.keys(MODES) as Mode[]).find((m) => MODES[m] === shown);
  if (mode) setMode(path, mode);
}
const nextMode = (path: string) =>
  showMode(
    path,
    PREVIEW_ORDER[
      (PREVIEW_ORDER.indexOf(MODES[modeOf(path)]) + 1) % PREVIEW_ORDER.length
    ],
  );
const title = (path: string) => nameOf(path).replace(/\.md$/i, "");

export default function NotesPanel({ instanceId, focused }: ViewProps) {
  const { listing, loading, loadError, error, selected } = useNotes();
  const commands = useCommands("Notes", instanceId, focused);
  const root = useRef<HTMLDivElement>(null);
  const [trashing, setTrashing] = useState<string | null>(null);
  const [naming, setNaming] = useState<Naming>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    row: Row | null;
  } | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const drag = useRowDrag({
    tree,
    root: "",
    allowed: (path, group) =>
      groupOf(path) !== group && !`${group}/`.startsWith(`${path}/`),
    onDrop: (path, group) => void notes.move(path, group),
  });
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    if (focused && !root.current?.contains(document.activeElement))
      root.current
        ?.querySelector<HTMLElement>(
          ".note-editor, .notes-tree [aria-selected=true], .notes-tree [role=treeitem]",
        )
        ?.focus();
  }, [focused]);
  function askTrash(path: string) {
    opener.current = document.activeElement;
    setTrashing(path);
  }
  function closeTrash() {
    setTrashing(null);
    setTimeout(() => {
      // Focus that moved on meanwhile (a row, its rename field) stays where it is.
      if (document.activeElement && document.activeElement !== document.body)
        return;
      const previous = opener.current as HTMLElement | null;
      if (previous?.isConnected) previous.focus();
      else root.current?.focus();
    });
  }
  /** A new note or group is named in a row at the top of its group, which opens. */
  function create(kind: "note" | "group", group = targetGroup()) {
    if (group) notes.toggle(group, true);
    setNaming({ kind, group });
  }
  /** Ends naming; focus goes to the named row, or back to the tree. */
  function doneNaming(path: string | null) {
    setNaming(null);
    setTimeout(() => {
      const row =
        (path &&
          root.current?.querySelector<HTMLElement>(
            `[data-path="${CSS.escape(path)}"]`,
          )) ||
        root.current?.querySelector<HTMLElement>(
          ".notes-tree [aria-selected=true], .notes-tree [role=treeitem]",
        );
      (row ?? root.current)?.focus();
    });
  }

  commands.current = listing?.root
    ? [
        { label: "New Note", action: () => create("note") },
        { label: "New Group", action: () => create("group") },
      ]
    : [];
  if (!listing?.root)
    return (
      <div className="notes" ref={root} tabIndex={-1}>
        <div className="tasks-state notes-folder">
          {loadError ? (
            <>
              <p role="alert">{loadError}</p>
              <div className="dialog-actions">
                <button onClick={() => void refresh()}>Try again</button>
                <button onClick={() => void chooseNotesFolder()}>
                  Choose another folder…
                </button>
              </div>
            </>
          ) : listing ? (
            <>
              <p>
                Notes are the Markdown files of a folder you choose; its
                subfolders are groups.
              </p>
              <button onClick={() => void chooseNotesFolder()}>
                Choose notes folder…
              </button>
              {error && (
                <p className="tasks-error" role="alert">
                  {error}
                </p>
              )}
            </>
          ) : (
            <p className="muted">{loading ? "Loading notes…" : ""}</p>
          )}
        </div>
      </div>
    );
  const rows = rowsOf(listing);
  // The row that names a new item goes first in its group.
  const adding =
    naming && naming.kind !== "rename"
      ? {
          ...naming,
          index: naming.group
            ? rows.findIndex((r) => r.path === naming.group) + 1
            : 0,
          depth: naming.group
            ? (rows.find((r) => r.path === naming.group)?.depth ?? -1) + 1
            : 0,
        }
      : null;
  const note = selected && isNote(selected) ? selected : null;
  const focusRow = (path: string) =>
    root.current
      ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)
      ?.focus();
  function rowKey(event: KeyboardEvent<HTMLElement>, row: Row) {
    const index = rows.indexOf(row);
    const plain =
      !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
    const go = (target: Row | undefined) => {
      if (!target) return;
      notes.select(target.path);
      focusRow(target.path);
    };
    if (matches(event, "items.delete")) askTrash(row.path);
    else if (matches(event, "items.rename"))
      setNaming({ kind: "rename", path: row.path });
    else if (!plain) return;
    else if (event.key === "ArrowDown") go(rows[index + 1]);
    else if (event.key === "ArrowUp") go(rows[index - 1]);
    else if (event.key === "Home") go(rows[0]);
    else if (event.key === "End") go(rows[rows.length - 1]);
    else if (event.key === "ArrowRight" && row.group) {
      if (!isExpanded(row.path)) notes.toggle(row.path, true);
      else go(rows[index + 1]);
    } else if (event.key === "ArrowLeft") {
      if (row.group && isExpanded(row.path)) notes.toggle(row.path, false);
      else go(rows.find((r) => r.path === groupOf(row.path)));
    } else if (event.key === "Enter") {
      if (row.group) notes.toggle(row.path);
      else notes.select(row.path);
    } else return;
    event.preventDefault();
  }
  function menuItems(row: Row | null): MenuItem[] {
    // Beside a note, in a group, or at the top on the free space.
    const group = !row ? "" : row.group ? row.path : groupOf(row.path);
    const added: MenuItem[] = [
      { label: "New Note", action: () => create("note", group) },
      { label: "New Group", action: () => create("group", group) },
    ];
    if (!row) return added;
    return [
      ...added,
      "separator",
      {
        label: "Rename",
        shortcut: "F2",
        action: () => setNaming({ kind: "rename", path: row.path }),
      },
      {
        label: "Move to Trash…",
        shortcut: "Delete",
        action: () => askTrash(row.path),
      },
    ];
  }
  const shownIndex = rows.findIndex((r) => r.path === selected);
  return (
    <div className="notes" ref={root} tabIndex={-1}>
      <div className="notes-layout">
        <nav className="notes-list" aria-label="Notes">
          <div className="notes-list-header" title={listing.root}>
            <span className="notes-folder-name">{baseName(listing.root)}</span>
            <button
              className="icon-button"
              title="New note in the selected group"
              aria-label="New note"
              onClick={() => create("note")}
            >
              <NewFileIcon />
            </button>
            <button
              className="icon-button"
              title="New group in the selected group"
              aria-label="New group"
              onClick={() => create("group")}
            >
              <NewFolderIcon />
            </button>
          </div>
          <div
            className={`notes-tree${drag.over === "" ? " drop-target" : ""}`}
            role="tree"
            aria-label="Notes and groups"
            ref={tree}
            onClick={(e) => {
              // A click on the free space selects the folder: new items go to its top.
              if (!drag.dragged() && e.target === e.currentTarget)
                notes.select(null);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, row: null });
            }}
            {...drag.handlers}
          >
            {rows.map((row, index) => {
              const draft = !row.group && draftOf(row.path);
              const active = row.path === selected;
              const renaming =
                naming?.kind === "rename" && naming.path === row.path;
              const item = (
                <div
                  key={row.path}
                  role="treeitem"
                  data-path={row.path}
                  data-drop={row.group ? row.path : groupOf(row.path)}
                  aria-level={row.depth + 1}
                  aria-expanded={row.group ? isExpanded(row.path) : undefined}
                  aria-selected={active}
                  tabIndex={active || (shownIndex < 0 && index === 0) ? 0 : -1}
                  className={`note-row${active ? " selected" : ""}${row.group ? " group" : ""}${row.group && drag.over === row.path ? " drop-target" : ""}`}
                  style={{ paddingLeft: 6 + row.depth * 14 }}
                  onPointerDown={(e) => drag.start(e, row.path, row.name)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (drag.dragged()) return;
                    notes.select(row.path);
                    if (row.group) notes.toggle(row.path);
                  }}
                  onKeyDown={(e) => rowKey(e, row)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    notes.select(row.path);
                    setMenu({ x: e.clientX, y: e.clientY, row });
                  }}
                >
                  <span className="project-twisty" aria-hidden>
                    {row.group ? (isExpanded(row.path) ? "▾" : "▸") : ""}
                  </span>
                  {renaming ? (
                    <InlineName
                      label={`Rename ${row.name}`}
                      initial={row.group ? row.name : title(row.path)}
                      submit={(name) => notes.rename(row.path, name)}
                      onDone={(done) =>
                        doneNaming(
                          done
                            ? pathFor(
                                row.group ? "group" : "note",
                                groupOf(row.path),
                                done,
                              )
                            : row.path,
                        )
                      }
                    />
                  ) : (
                    <span className="note-label">
                      {row.name}
                      {draft ? " •" : ""}
                    </span>
                  )}
                </div>
              );
              return adding?.index === index ? (
                <Fragment key={row.path}>
                  <NewRow {...adding} onDone={doneNaming} />
                  {item}
                </Fragment>
              ) : (
                item
              );
            })}
            {adding && adding.index >= rows.length && (
              <NewRow {...adding} onDone={doneNaming} />
            )}
            {!rows.length && !adding && (
              <p className="muted notes-empty">
                No notes yet. Create one above.
              </p>
            )}
          </div>
          {listing.truncated && (
            <p className="muted notes-empty">
              This folder is too large to list completely.
            </p>
          )}
        </nav>
        <section className="note-page" aria-label="Note">
          {(error || loadError) && (
            <div className="tasks-notice" role="alert">
              <span>{error ?? loadError}</span>
              <button
                onClick={() => (error ? notes.dismissError() : void refresh())}
              >
                {error ? "Dismiss" : "Retry"}
              </button>
            </div>
          )}
          {note ? (
            <NotePage
              key={note}
              path={note}
              tab={instanceId}
              root={listing.root}
              onTrash={() => askTrash(note)}
            />
          ) : (
            <p className="muted notes-empty">Select or create a note.</p>
          )}
        </section>
      </div>
      {drag.ghost}
      {menu && (
        <Menu
          label="Note actions"
          items={menuItems(menu.row)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
      {trashing && (
        <Dialog
          title={
            isNote(trashing) ? "Move note to Trash" : "Move group to Trash"
          }
          onCancel={closeTrash}
        >
          <p>
            {isNote(trashing)
              ? `Move “${title(trashing)}” to the Trash?`
              : `Move the group “${nameOf(trashing)}” and the ${
                  listing.notes.filter((n) => n.path.startsWith(`${trashing}/`))
                    .length
                } notes in it to the Trash?`}{" "}
            Unsaved changes in it are discarded.
          </p>
          <div className="dialog-actions">
            <button
              className="danger"
              onClick={() => {
                void notes.trash(trashing);
                closeTrash();
              }}
            >
              Move to Trash
            </button>
            <button data-autofocus onClick={closeTrash}>
              Cancel
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function NotePage({
  path,
  tab,
  root,
  onTrash,
}: {
  path: string;
  tab: string;
  /** The notes folder. */
  root: string;
  onTrash: () => void;
}) {
  useNotes();
  useEffect(() => void load(path), [path]);
  const [name, setName] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const view = useRef<EditorView | null>(null);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const saved = savedText(path);
  const failure = unreadable(path);
  const draft = draftOf(path);
  async function rename() {
    if (name === null) return;
    if (!name.trim()) return setNameError("A note needs a title");
    const error =
      name.trim() === title(path) ? null : await notes.rename(path, name);
    setNameError(error);
    if (!error) setName(null);
  }
  if (failure)
    return (
      <div className="note">
        <p role="alert">{failure}</p>
        <button onClick={() => void load(path, true)}>Try again</button>
      </div>
    );
  if (saved === undefined) return null;
  const text = draft?.value ?? saved;
  const mode = MODES[modeOf(path)];
  const file = join(root, path);
  return (
    <div
      className="note"
      onKeyDownCapture={(event) => {
        if (!matches(event.nativeEvent, "markdown.preview")) return;
        event.preventDefault();
        event.stopPropagation();
        nextMode(path);
      }}
    >
      <div className="note-header">
        <input
          className="note-title"
          aria-label="Note title"
          maxLength={120}
          value={name ?? title(path)}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
          onBlur={() => void rename()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void rename();
            } else if (e.key === "Escape" && name !== null) {
              e.preventDefault();
              e.stopPropagation();
              setName(null);
              setNameError(null);
            }
          }}
        />
        <button
          className="icon-button note-delete"
          aria-label="Move to Trash"
          title="Move to Trash"
          onClick={onTrash}
        >
          <TrashIcon />
        </button>
      </div>
      {nameError && (
        <div className="tasks-notice" role="alert">
          <span>Not renamed: {nameError}</span>
        </div>
      )}
      {draft?.error && (
        <div className="tasks-notice" role="alert">
          <span>Not saved: {draft.error}</span>
          {draft.conflict ? (
            <>
              <button onClick={() => void reloadNote(path)}>
                Reload from Disk
              </button>
              <button onClick={() => void overwriteNote(path)}>
                Overwrite
              </button>
            </>
          ) : (
            <button onClick={() => void commit(path)}>Retry</button>
          )}
        </div>
      )}
      <div className={`md-split ${mode}`}>
        <NoteEditor path={path} text={text} view={view} onCursor={setCursor} />
        {mode !== "off" && (
          <MarkdownView
            text={text}
            base={file}
            mode={mode}
            tab={tab}
            view={view}
            label="Note preview"
            onFile={(target) => {
              // A link to another note shows it here.
              const inside = within(root, target) && relative(root, target);
              if (!inside || !isNote(inside)) return false;
              notes.select(inside.replace(/\\/g, "/"));
              return true;
            }}
          />
        )}
      </div>
      <div className="editor-status" role="group" aria-label="Note status">
        <span className="editor-path" title={file}>
          <bdi>{file}</bdi>
        </span>
        <ModeButtons mode={mode} onMode={(next) => showMode(path, next)} />
        <span>
          Ln {cursor.line}, Col {cursor.column}
        </span>
        <span>Markdown</span>
        {/* Keeps its place: saving on blur must not move a button under the pressed mouse. */}
        <span style={{ visibility: draft ? undefined : "hidden" }}>
          Modified
        </span>
      </div>
    </div>
  );
}

/** The path of a note or group named `name` in `group`. */
function pathFor(kind: "note" | "group", group: string, name: string) {
  const base = kind === "note" ? `${name.trim()}.md` : name.trim();
  return group ? `${group}/${base}` : base;
}

/** The row that names a new note or group, at the top of its group. */
function NewRow({
  kind,
  group,
  depth,
  onDone,
}: {
  kind: "note" | "group";
  group: string;
  depth: number;
  onDone: (path: string | null) => void;
}) {
  return (
    <div
      className="note-row naming"
      style={{ paddingLeft: 6 + depth * 14 }}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="project-twisty" aria-hidden>
        {kind === "group" ? "▸" : ""}
      </span>
      <InlineName
        label={kind === "note" ? "New note title" : "New group name"}
        initial=""
        submit={(name) =>
          kind === "note"
            ? notes.create(name, group)
            : notes.createGroup(name, group)
        }
        onDone={(name) => onDone(name && pathFor(kind, group, name))}
      />
    </div>
  );
}
