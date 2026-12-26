import { useEffect, useState } from "react";
import { Menu, type MenuItem } from "../../../components/Menu";
import { fileSystem } from "../../../services/filesystem";
import { EntryIcon } from "./fileIcons";
import {
  RefreshIcon,
  DiscardIcon,
  FileIcon,
  MinusIcon,
  PlusIcon,
} from "../../../components/Icons";
import { Sections, useSectionState } from "../Sections";
import { GitGraph, GraphAuthorsToggle } from "../git/GitGraph";
import {
  emptySelection,
  select as selectRows,
  type Selection,
} from "../../../lib/selection";
import { ideBackend, type GitChange } from "../../../services/ide";
import { host, message, reveal } from "../editor/editors";
import { matches } from "../../../workspace/keybindings";
import {
  refreshGit,
  reload,
  revealInTree,
  setView,
  type Project as ProjectState,
} from "./projects";
import { baseName, parent, pathKey, relative } from "../../../lib/paths";

export const GIT_LABELS: Record<string, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  U: "Untracked",
  C: "Conflict",
};

type GitAction = "stage" | "unstage" | "discard";

/**
 * The project's Git changes in two groups, as in VS Code: Staged Changes and Changes. A row
 * opens its comparison; its buttons open the file, stage, unstage or discard (confirmed;
 * untracked files go to the Trash).
 */
export function SourceControl({ project }: { project: ProjectState }) {
  const root = project.root!;
  const { closed, toggle: fold } = useSectionState(project, "scm");
  const [busy, setBusy] = useState(false);
  // Which rows are marked, in one group at a time (a file can be in both groups).
  const [marked, setMarked] = useState<{
    group: string;
    selection: Selection;
  }>({ group: "", selection: emptySelection() });
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    change: GitChange;
    inIndex: boolean;
    list: GitChange[];
  } | null>(null);
  const [graphVersion, setGraphVersion] = useState(0);
  // Each time the view opens: what changed in folders nothing watches shows at once.
  useEffect(() => {
    void refreshGit(project.id);
  }, [project.id]);
  const refreshButton = (
    <button
      type="button"
      aria-label="Refresh Source Control"
      title="Refresh Source Control"
      onClick={() => {
        void refreshGit(project.id);
        setGraphVersion((v) => v + 1);
      }}
    >
      <RefreshIcon />
    </button>
  );
  if (!project.git)
    return (
      <div className="project-scm">
        <div className="todo-bar">
          <span className="muted" />
          {refreshButton}
        </div>
        <p className="project-hint">
          This folder is not in a Git repository, or Git is not available.
        </p>
      </div>
    );
  const sorted = [...project.git.changes].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  const staged = sorted.filter((c) => c.staged);
  const unstaged = sorted.filter((c) => c.unstaged);
  const report = (e: unknown) => host().report(message(e));
  async function act(action: GitAction, list: GitChange[]) {
    if (!list.length || busy) return;
    if (action === "discard") {
      const untracked = list.filter((c) => c.unstaged === "U");
      const name =
        list.length === 1 ? baseName(list[0].path) : `${list.length} files`;
      const choice = await host().ask(
        "Discard changes",
        `Discard the changes in ${name}? ${
          !untracked.length
            ? "Changes that are not staged are lost."
            : untracked.length === list.length
              ? "Untracked files go to the Trash."
              : "Untracked files go to the Trash; the others lose their unstaged changes."
        }`,
        ["Discard", "Cancel"],
      );
      if (choice !== "Discard") return;
    }
    setBusy(true);
    setMarked({ group: "", selection: emptySelection() });
    try {
      const paths = list.map((c) => c.path);
      if (action === "stage") await ideBackend.stage(root, paths);
      else if (action === "unstage") await ideBackend.unstage(root, paths);
      else {
        const tracked = list.filter((c) => c.unstaged !== "U");
        const untracked = list.filter((c) => c.unstaged === "U");
        if (tracked.length)
          await ideBackend.discard(
            root,
            tracked.map((c) => c.path),
          );
        if (untracked.length) {
          const paths = untracked.map((c) => c.path);
          // A remote target (or a network drive) has no Trash: only a second, explicit
          // answer deletes those files permanently.
          const bare = await fileSystem.withoutTrash(paths);
          if (
            bare.length &&
            (await host().ask(
              "Delete permanently",
              `${bare.length === 1 ? "This file" : `${bare.length} files`} cannot go to the Trash: the location has no Recycle Bin. Delete permanently? This cannot be undone.`,
              ["Delete permanently", "Cancel"],
            )) !== "Delete permanently"
          )
            return;
          const failures = [
            ...(await fileSystem.trash(paths.filter((p) => !bare.includes(p)))),
            ...(bare.length ? await fileSystem.deletePermanently(bare) : []),
          ];
          if (failures.length)
            throw new Error(failures.map((f) => f.error).join("\n"));
          await reload(project.id);
        }
      }
    } finally {
      setBusy(false);
      await refreshGit(project.id);
    }
  }
  function show(change: GitChange, inIndex: boolean) {
    // Untracked items have nothing committed to compare with: the file opens (a folder
    // is shown in the explorer).
    if (inIndex || change.unstaged !== "U")
      return host().showDiff(change.path, inIndex);
    openFile(change.path);
  }
  function openFile(path: string) {
    reveal(path).catch(() => {
      setView(project.id, "explorer");
      void revealInTree(project.id, path);
    });
  }
  const group = (
    id: string,
    title: string,
    list: GitChange[],
    inIndex: boolean,
  ) => {
    const shown = !closed.has(id);
    const run = (action: GitAction, items: GitChange[]) =>
      void act(action, items).catch(report);
    const order = list.map((c) => c.path);
    const selection = marked.group === id ? marked.selection : emptySelection();
    const choose = (next: Selection) =>
      setMarked({ group: id, selection: next });
    /** A marked row's buttons act on every marked row; another row's on itself. */
    const targets = (change: GitChange) =>
      selection.paths.has(change.path)
        ? list.filter((c) => selection.paths.has(c.path))
        : [change];
    const listKey = (event: React.KeyboardEvent<HTMLUListElement>) => {
      const native = event.nativeEvent;
      if (matches(native, "explorer.all")) {
        event.preventDefault();
        choose({
          paths: new Set(order),
          anchor: order[0] ?? null,
          cursor: selection.cursor,
        });
      } else if (event.key === "Escape" && selection.paths.size) {
        event.preventDefault();
        choose(emptySelection());
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const at = selection.cursor ? order.indexOf(selection.cursor) : -1;
        const next = at + (event.key === "ArrowDown" ? 1 : -1);
        const target = order[Math.max(0, Math.min(order.length - 1, next))];
        if (!target) return;
        event.preventDefault();
        choose(selectRows(selection, order, target, { shift: event.shiftKey }));
        event.currentTarget
          .querySelector<HTMLElement>(
            `[data-row="${CSS.escape(target)}"] .project-row`,
          )
          ?.focus();
      }
    };
    const actions = (items: GitChange[], all: boolean) => {
      const many = !all && items.length > 1;
      const label = (verb: string) =>
        all
          ? `${verb} All ${title}`
          : many
            ? `${verb} ${items.length} Files`
            : `${verb} ${baseName(items[0].path)}`;
      const hint = (verb: string) =>
        many
          ? `${verb} ${items.length} Files`
          : `${verb}${all ? " All" : ""} Changes`;
      return (
        <span className="scm-actions">
          {!all && (
            <button
              type="button"
              aria-label={`Open ${baseName(items[0].path)}`}
              title="Open File"
              onClick={() => openFile(items[0].path)}
            >
              <FileIcon />
            </button>
          )}
          {!inIndex && (
            <button
              type="button"
              aria-label={label("Discard")}
              title={hint("Discard")}
              disabled={busy}
              onClick={() => run("discard", items)}
            >
              <DiscardIcon />
            </button>
          )}
          <button
            type="button"
            aria-label={label(inIndex ? "Unstage" : "Stage")}
            title={hint(inIndex ? "Unstage" : "Stage")}
            disabled={busy}
            onClick={() => run(inIndex ? "unstage" : "stage", items)}
          >
            {inIndex ? <MinusIcon /> : <PlusIcon />}
          </button>
        </span>
      );
    };
    return (
      <section className="scm-group" aria-label={title}>
        <div className="scm-group-title">
          <button
            type="button"
            className="project-section"
            aria-expanded={shown}
            onClick={() => fold(id)}
          >
            {shown ? "▾" : "▸"} {title}
          </button>
          {list.length > 0 && actions(list, true)}
          <span className="project-count">{list.length}</span>
        </div>
        {shown && (
          <ul
            className="project-scm-list"
            aria-label={title}
            onKeyDown={listKey}
          >
            {list.map((change) => {
              const folder = relative(root, parent(change.path));
              const status = (inIndex ? change.staged : change.unstaged)!;
              const chosen = selection.paths.has(change.path);
              return (
                <li
                  key={pathKey(change.path)}
                  className={`scm-row${chosen ? " selected" : ""}`}
                  data-row={change.path}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    const next = chosen
                      ? selection
                      : selectRows(selection, order, change.path, {});
                    if (!chosen) choose(next);
                    setMenu({
                      x: event.clientX,
                      y: event.clientY,
                      change,
                      inIndex,
                      list: chosen ? targets(change) : [change],
                    });
                  }}
                >
                  <button
                    type="button"
                    className={`project-row git-${status}`}
                    aria-pressed={chosen}
                    title={`${GIT_LABELS[status]}: ${relative(root, change.path)}`}
                    onClick={(event) => {
                      const ctrl = event.ctrlKey || event.metaKey;
                      choose(
                        selectRows(selection, order, change.path, {
                          ctrl,
                          shift: event.shiftKey,
                        }),
                      );
                      // Ctrl and Shift mark, as in the File Manager; a plain click opens.
                      if (!ctrl && !event.shiftKey) show(change, inIndex);
                    }}
                  >
                    <EntryIcon
                      name={baseName(change.path)}
                      directory={/[\\/]$/.test(change.path)}
                    />
                    <span className="project-label">
                      {baseName(change.path)}
                    </span>
                    {folder && (
                      <span className="project-scm-folder">{folder}</span>
                    )}
                  </button>
                  {actions(targets(change), false)}
                  <span className={`project-git git-${status}`}>{status}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  };
  const menuItems = (open: NonNullable<typeof menu>): MenuItem[] => {
    const count = open.list.length;
    const files = count > 1 ? ` ${count} Files` : "";
    const items: MenuItem[] = [];
    if (count === 1)
      items.push(
        {
          label: "Open Changes",
          action: () => show(open.change, open.inIndex),
        },
        { label: "Open File", action: () => openFile(open.change.path) },
        "separator",
      );
    items.push(
      open.inIndex
        ? {
            label: `Unstage${files || " Changes"}`,
            action: () => void act("unstage", open.list).catch(report),
          }
        : {
            label: `Stage${files || " Changes"}`,
            action: () => void act("stage", open.list).catch(report),
          },
    );
    if (!open.inIndex)
      items.push({
        label: `Discard${files || " Changes"}…`,
        action: () => void act("discard", open.list).catch(report),
      });
    return items;
  };
  return (
    <div className="project-scm">
      <Sections
        project={project}
        view="scm"
        sections={[
          {
            id: "list",
            title: project.git.branch,
            label: "Source Control changes",
            size: 3,
            actions: refreshButton,
            body: (
              <div className="scm-lists">
                {staged.length > 0 &&
                  group("staged", "Staged Changes", staged, true)}
                {group("changes", "Changes", unstaged, false)}
                {!sorted.length && <p className="project-hint">No changes.</p>}
              </div>
            ),
          },
          {
            id: "graph",
            title: "Graph",
            size: 2,
            actions: <GraphAuthorsToggle />,
            body: <GitGraph project={project} version={graphVersion} />,
          },
        ]}
      />
      {menu && (
        <Menu
          label="Change actions"
          items={menuItems(menu)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
