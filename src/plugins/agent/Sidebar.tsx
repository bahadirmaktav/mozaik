import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronIcon, FolderIcon, PlusIcon } from "../../components/Icons";
import { InlineName } from "../../components/InlineName";
import { WidthResizer } from "../../components/WidthResizer";
import type { AgentInfo, Kind, Recent } from "../../services/agent";
import { agentBackend } from "../../services/agent";
import { windowBackend } from "../../services/windows";
import { browseFolder, pick, report } from "../contract/workspace";
import { AgentIcon } from "../../components/AgentIcon";
import { IdeIcon, NewIcon, RenameIcon } from "./icons";
import { Conversations } from "./Conversations";
import { Anchored } from "./Pills";
import { useBranches } from "./useBranches";
import {
  addSession,
  closeSession,
  forget,
  LIST_WIDTH,
  loadRecents,
  openRecent,
  renameSession,
  restore,
  selectSession,
  setListWidth,
  session as find,
  status,
  useListWidth,
  useRecents,
  useSession,
  useVersion,
  type Panel,
} from "./store";
import { createOrder } from "./listOrder";

export const AGENTS: [Kind, string][] = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["opencode", "OpenCode"],
];
export const agentName = (kind: Kind) =>
  AGENTS.find(([k]) => k === kind)?.[1] ?? kind;
export const folderName = (folder: string) =>
  folder
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || folder;
const ago = (ms: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
};

/** Opens a folder in an IDE of its own window, as the File Manager's Open in IDE does. */
export const openInIde = (folder: string) =>
  void windowBackend.open(folder).catch(report);

/** A session of an agent in a folder picked as the IDE picks a project: Browse…, then the
 * folders the Agent opened sessions in. */
export async function startIn(panelId: string, kind: Kind) {
  const folders = await agentBackend.folders().catch(() => [] as string[]);
  const BROWSE = "<browse>"; // never a folder: those are absolute paths
  const title = `New ${agentName(kind)} Session`;
  const choice = await pick(title, [
    { id: BROWSE, label: "Browse…", detail: "type or browse to a folder" },
    ...folders.map((folder) => ({
      id: folder,
      label: folderName(folder),
      detail: folder,
    })),
  ]);
  const folder = choice === BROWSE ? await browseFolder(title) : choice;
  if (folder) addSession(panelId, kind, folder);
}

/** A button whose menu opens below it. */
function MenuButton({
  label,
  className,
  children,
  menu,
}: {
  label: string;
  className: string;
  children: ReactNode;
  menu: (close: () => void) => ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      <button
        className={className}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(anchor ? null : (event.currentTarget as HTMLElement));
        }}
      >
        {children}
      </button>
      {anchor && (
        <Anchored
          anchor={anchor}
          label={label}
          role="menu"
          below
          onClose={close}
        >
          <div className="agent-menu">{menu(close)}</div>
        </Anchored>
      )}
    </>
  );
}

/** The two agents, as a menu's items. */
function AgentItems({
  about,
  onPick,
}: {
  about: AgentInfo | null;
  onPick: (kind: Kind) => void;
}) {
  return AGENTS.map(([kind, name]) => (
    <button
      key={kind}
      role="menuitem"
      tabIndex={-1}
      className="agent-menu-agent"
      disabled={about !== null && !about[kind]}
      title={about && !about[kind] ? `${name} is not installed` : undefined}
      onClick={() => onPick(kind)}
    >
      <AgentIcon agent={kind} />
      <span>{name}</span>
    </button>
  ));
}

/** One row: an open session, or one opened before. */
function Row({
  kind,
  title,
  open,
  active,
  state,
  used,
  onPick,
  onRename,
  onClose,
  closeLabel,
}: {
  kind: Kind;
  title: string;
  open: boolean;
  active: boolean;
  state: "working" | "waiting" | "idle";
  used: number | null;
  onPick: () => void;
  onRename: (name: string) => Promise<string | null>;
  onClose: () => void;
  closeLabel: string;
}) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div
      className={`agent-session ${open ? "open" : ""} ${active ? "active" : ""}`}
      role="listitem"
    >
      {renaming ? (
        <span className="agent-session-rename">
          <AgentIcon agent={kind} />
          <InlineName
            label="Session name"
            initial={title}
            submit={onRename}
            onDone={() => setRenaming(false)}
          />
        </span>
      ) : (
        <>
          <button
            className="agent-session-open"
            aria-current={active ? "true" : undefined}
            aria-label={`${title}, ${agentName(kind)}${
              state === "working"
                ? ", working"
                : state === "waiting"
                  ? ", needs permission"
                  : ""
            }`}
            title={title}
            onClick={onPick}
            onDoubleClick={() => setRenaming(true)}
          >
            <AgentIcon agent={kind} />
            <span className="agent-session-title">{title}</span>
            {state !== "idle" ? (
              <span
                className={`agent-session-dot ${state}`}
                aria-label={
                  state === "working" ? "Working" : "Needs permission"
                }
              />
            ) : (
              used !== null && (
                <span className="agent-session-time">{ago(used)}</span>
              )
            )}
          </button>
          <span className="agent-session-actions">
            <button
              className="agent-row-action"
              title="Rename"
              aria-label={`Rename ${title}`}
              onClick={() => setRenaming(true)}
            >
              <RenameIcon />
            </button>
            <button
              className="agent-row-action"
              title={closeLabel}
              aria-label={`${closeLabel}: ${title}`}
              onClick={onClose}
            >
              <span aria-hidden="true">×</span>
            </button>
          </span>
        </>
      )}
    </div>
  );
}

const failure = (error: unknown) => String(error);

function OpenRow({
  panelId,
  id,
  active,
}: {
  panelId: string;
  id: string;
  active: boolean;
}) {
  const s = useSession(id);
  if (!s) return null;
  const title = s.title ?? "New session";
  return (
    <Row
      kind={s.kind}
      title={title}
      open
      active={active}
      state={status(s)}
      used={null}
      onPick={() => selectSession(panelId, id)}
      onRename={async (name) => {
        if (!s.session) return "Write to the session first";
        try {
          await renameSession(
            { kind: s.kind, folder: s.folder, session: s.session },
            name,
          );
          return null;
        } catch (error) {
          return failure(error);
        }
      }}
      onClose={() => closeSession(panelId, id)}
      closeLabel="Close"
    />
  );
}

function RecentRow({ panelId, recent }: { panelId: string; recent: Recent }) {
  return (
    <Row
      kind={recent.kind}
      title={recent.title}
      open={false}
      active={false}
      state="idle"
      used={recent.used}
      onPick={() => void openRecent(panelId, recent)}
      onRename={async (name) => {
        try {
          await renameSession(recent, name);
          return null;
        } catch (error) {
          return failure(error);
        }
      }}
      onClose={() => forget(recent.session)}
      closeLabel="Remove from list"
    />
  );
}

/** A session of the list: open in the panel (`key`), or one opened before. */
type Listed = { folder: string } & (
  { key: string; session: string | null } | { recent: Recent }
);
interface Group {
  folder: string;
  rows: Listed[];
}
const idsOf = (row: Listed) =>
  "recent" in row
    ? [row.recent.session]
    : row.session
      ? [row.key, row.session]
      : [row.key];
// For as long as the window lives: the list may be hidden and shown again.
const folderOrder = createOrder();
const rowOrder = createOrder();

/**
 * The kept sessions in their own order, then the panel's that are not kept yet, grouped by
 * folder. Nothing moves as sessions are opened, used, closed or removed; a new one is the last
 * of its folder, and a new folder the last of the list.
 */
function groups(panel: Panel, recents: Recent[] | null): Group[] {
  const open = panel.sessions.flatMap((key) => {
    const s = find(key);
    return s ? [{ key, folder: s.folder, session: s.session }] : [];
  });
  const kept = new Set(recents?.map((r) => r.session));
  const found: Listed[] = [
    ...(recents ?? []).map(
      (recent) =>
        open.find((o) => o.session === recent.session) ?? {
          folder: recent.folder,
          recent,
        },
    ),
    ...open.filter((o) => !o.session || !kept.has(o.session)),
  ];
  // Places are given once the whole list is known.
  const rows = recents ? rowOrder(found, idsOf) : found;
  const byFolder = new Map<string, Listed[]>();
  for (const row of rows)
    byFolder.set(row.folder, [...(byFolder.get(row.folder) ?? []), row]);
  const all = [...byFolder].map(([folder, rows]) => ({ folder, rows }));
  return recents ? folderOrder(all, (group) => [group.folder]) : all;
}

/** The Agent's left list: a new session of either agent, and the sessions to go back to. */
export function Sidebar({
  panelId,
  panel,
  about,
}: {
  panelId: string;
  panel: Panel;
  about: AgentInfo | null;
}) {
  useVersion();
  const recents = useRecents();
  const width = useListWidth();
  // Folders whose sessions are folded away.
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const toggle = (folder: string) =>
    setFolded((all) => {
      const next = new Set(all);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });
  // The sessions open when the Agent was last left come back once the list is read anew.
  useEffect(() => {
    void loadRecents().then(() => restore(panelId));
  }, [panelId]);
  const shown = groups(panel, recents);
  // A new session is its folder's last, which may be out of view.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [panel.active]);
  const working = panel.sessions.filter((key) => find(key)?.state.busy).length;
  const branches = useBranches(
    shown.map((group) => group.folder),
    working,
  );
  return (
    <nav className="agent-sidebar" aria-label="Sessions" style={{ width }}>
      <div className="agent-sidebar-top">
        <MenuButton
          label="New session"
          className="agent-new"
          menu={(close) => (
            <AgentItems
              about={about}
              onPick={(kind) => {
                close();
                void startIn(panelId, kind);
              }}
            />
          )}
        >
          <NewIcon />
          <span>New session</span>
        </MenuButton>
      </div>
      <div className="agent-sidebar-list" ref={list}>
        {recents !== null && !shown.length && (
          <div className="agent-sidebar-empty">No sessions</div>
        )}
        {shown.map(({ folder, rows }) => {
          const closed = folded.has(folder);
          const name = folderName(folder);
          const branch = branches[folder];
          return (
            <div key={folder} className="agent-folder-group">
              <div
                className="agent-folder-head"
                title={branch ? `${folder}\n${branch}` : folder}
              >
                <button
                  className="agent-folder-toggle"
                  aria-expanded={!closed}
                  aria-label={`${name}, ${rows.length} sessions${branch ? `, on ${branch}` : ""}`}
                  onClick={() => toggle(folder)}
                >
                  <span className={`agent-chevron ${closed ? "" : "open"}`}>
                    <ChevronIcon />
                  </span>
                  <FolderIcon />
                  <span className="agent-folder-label">{name}</span>
                  {branch && (
                    <span className="agent-folder-branch">{branch}</span>
                  )}
                </button>
                <Conversations
                  panelId={panelId}
                  panel={panel}
                  folder={folder}
                  about={about}
                  name={name}
                />
                <button
                  className="agent-row-action"
                  title="Open in IDE (new window)"
                  aria-label={`Open ${folderName(folder)} in IDE`}
                  onClick={() => openInIde(folder)}
                >
                  <IdeIcon />
                </button>
                <MenuButton
                  label={`New session in ${folderName(folder)}`}
                  className="agent-row-action"
                  menu={(close) => (
                    <AgentItems
                      about={about}
                      onPick={(kind) => {
                        close();
                        addSession(panelId, kind, folder);
                      }}
                    />
                  )}
                >
                  <PlusIcon />
                </MenuButton>
              </div>
              {!closed && (
                <div role="list" className="agent-folder-sessions">
                  {rows.map((row) =>
                    "recent" in row ? (
                      <RecentRow
                        key={row.recent.session}
                        panelId={panelId}
                        recent={row.recent}
                      />
                    ) : (
                      <OpenRow
                        key={row.key}
                        panelId={panelId}
                        id={row.key}
                        active={row.key === panel.active}
                      />
                    ),
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <WidthResizer
        className="agent-sidebar-resize"
        label="Resize sessions"
        width={width}
        onWidth={setListWidth}
        onReset={() => setListWidth(LIST_WIDTH.initial)}
      />
    </nav>
  );
}
