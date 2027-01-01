import { useEffect, useState } from "react";
import { AgentIcon } from "../../components/AgentIcon";
import { ListIcon, TrashIcon } from "../../components/Icons";
import { InlineName } from "../../components/InlineName";
import {
  agentBackend,
  type AgentInfo,
  type Conversation,
  type Kind,
} from "../../services/agent";
import { report } from "../contract/workspace";
import { RenameIcon } from "./icons";
import { Anchored } from "./Pills";
import {
  openConversation,
  removed,
  renamed,
  runs,
  session as find,
  type Panel,
} from "./store";

/** `profile`: Claude's profile it is in, null for the default one. */
type Listed = Conversation & { kind: Kind; profile: string | null };

const ago = (ms: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
};

/** The folder's conversations of every agent and Claude profile, the newest first. */
async function read(folder: string, about: AgentInfo | null) {
  const kinds = (["claude", "codex", "opencode"] as Kind[]).filter(
    (kind) => !about || about[kind],
  );
  const others = (about?.profiles ?? [])
    .filter((p) => !p.isDefault)
    .map((p) => p.name);
  const lists = await Promise.allSettled(
    kinds
      .flatMap((kind) =>
        [null, ...(kind === "claude" ? others : [])].map((profile) => ({
          kind,
          profile,
        })),
      )
      .map(({ kind, profile }) =>
        agentBackend
          .conversations({ kind, folder, profile })
          .then((found) => found.map((c): Listed => ({ ...c, kind, profile }))),
      ),
  );
  for (const list of lists) if (list.status === "rejected") report(list.reason);
  return lists
    .flatMap((list) => (list.status === "fulfilled" ? list.value : []))
    .sort((a, b) => b.modified - a.modified);
}

function List({
  panelId,
  panel,
  folder,
  about,
  onClose,
}: {
  panelId: string;
  panel: Panel;
  folder: string;
  about: AgentInfo | null;
  onClose: () => void;
}) {
  const [found, setFound] = useState<Listed[] | null>(null);
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  // Read each time the list opens.
  useEffect(() => {
    void read(folder, about).then(setFound);
  }, [folder, about]);
  const current = find(panel.active)?.session ?? null;
  const words = query.trim().toLowerCase();
  const shown = (found ?? []).filter((c) =>
    c.title.toLowerCase().includes(words),
  );
  const where = (c: Listed) => ({
    kind: c.kind,
    folder,
    profile: c.profile,
  });
  const open = (c: Listed) => {
    onClose();
    void openConversation(panelId, c.kind, folder, c.id, c.title, c.profile);
  };
  const remove = async (c: Listed) => {
    setConfirming(null);
    try {
      await agentBackend.remove(where(c), c.id);
      setFound((list) => list?.filter((item) => item.id !== c.id) ?? null);
      removed(panelId, c.id);
    } catch (error) {
      report(error);
    }
  };
  // All shown at once, but none a session runs: Claude's to the Trash, the others archived.
  const removable = shown.filter((c) => !runs(c.id));
  const removeAll = async () => {
    setClearing(false);
    const done: string[] = [];
    for (const c of removable) {
      try {
        await agentBackend.remove(where(c), c.id);
        done.push(c.id);
        removed(panelId, c.id);
      } catch (error) {
        report(error);
      }
    }
    setFound((list) => list?.filter((item) => !done.includes(item.id)) ?? null);
  };
  const rename = (c: Listed, title: string | null) => {
    setRenaming(null);
    if (!title) return;
    renamed(c.id, title.trim());
    setFound(
      (list) =>
        list?.map((item) =>
          item.id === c.id
            ? { ...item, title: title.trim(), named: true }
            : item,
        ) ?? null,
    );
  };
  return (
    <div className="agent-history">
      {clearing ? (
        <div
          className="agent-history-confirm all"
          role="group"
          aria-label="Remove all conversations"
        >
          <span>Remove {removable.length}?</span>
          <button className="danger" autoFocus onClick={() => void removeAll()}>
            Remove all
          </button>
          <button onClick={() => setClearing(false)}>Cancel</button>
        </div>
      ) : (
        <div className="agent-history-top">
          <input
            className="agent-history-search"
            aria-label="Search conversations"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && shown[0]) {
                event.preventDefault();
                open(shown[0]);
              }
            }}
          />
          <button
            className="agent-history-action shown"
            aria-label="Remove all conversations"
            title="Remove all shown (Claude's to the Trash, the others archived; running ones stay)"
            disabled={!removable.length}
            onClick={() => setClearing(true)}
          >
            <TrashIcon />
          </button>
        </div>
      )}
      <div className="agent-history-list" role="list">
        {found === null ? (
          <div className="agent-history-empty">Reading…</div>
        ) : !shown.length ? (
          <div className="agent-history-empty">
            {found.length ? "No match" : "No conversations"}
          </div>
        ) : (
          shown.map((c) => {
            const running = runs(c.id);
            const removal = c.kind === "claude" ? "Move to Trash" : "Archive";
            return (
              <div
                key={c.id}
                role="listitem"
                className={`agent-history-row ${current === c.id ? "current" : ""}`}
              >
                {confirming === c.id ? (
                  <div
                    className="agent-history-confirm"
                    role="group"
                    aria-label="Remove conversation"
                  >
                    <span>{removal}?</span>
                    <button
                      className="danger"
                      autoFocus
                      onClick={() => void remove(c)}
                    >
                      {removal}
                    </button>
                    <button onClick={() => setConfirming(null)}>Cancel</button>
                  </div>
                ) : renaming === c.id ? (
                  <InlineName
                    label="Conversation name"
                    initial={c.title}
                    submit={async (title) => {
                      try {
                        await agentBackend.rename(where(c), c.id, title);
                        return null;
                      } catch (error) {
                        return String(error);
                      }
                    }}
                    onDone={(title) => rename(c, title)}
                  />
                ) : (
                  <>
                    <button
                      className="agent-history-open"
                      title={c.title}
                      onClick={() => open(c)}
                    >
                      <AgentIcon agent={c.kind} />
                      <span className="agent-history-title">{c.title}</span>
                      <span className="agent-history-time">
                        {ago(c.modified)}
                      </span>
                    </button>
                    <button
                      className="agent-history-action"
                      aria-label={`Rename ${c.title}`}
                      title={
                        running ? "Running: close its session first" : "Rename"
                      }
                      disabled={running}
                      onClick={() => setRenaming(c.id)}
                    >
                      <RenameIcon />
                    </button>
                    <button
                      className="agent-history-action"
                      aria-label={`Delete ${c.title}`}
                      title={
                        running ? "Running: close its session first" : removal
                      }
                      disabled={running}
                      onClick={() => setConfirming(c.id)}
                    >
                      <TrashIcon />
                    </button>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/** A folder's button for its conversations (Claude Code's, Codex's and OpenCode's): one picked opens as
 * a session of the list. */
export function Conversations({
  panelId,
  panel,
  folder,
  about,
  name,
}: {
  panelId: string;
  panel: Panel;
  folder: string;
  about: AgentInfo | null;
  name: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        className="agent-row-action"
        title="Conversations"
        aria-label={`Conversations in ${name}`}
        aria-expanded={Boolean(anchor)}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(anchor ? null : (event.currentTarget as HTMLElement));
        }}
      >
        <ListIcon />
      </button>
      {anchor && (
        <Anchored
          anchor={anchor}
          label="Conversations"
          role="dialog"
          below
          onClose={() => setAnchor(null)}
        >
          <List
            panelId={panelId}
            panel={panel}
            folder={folder}
            about={about}
            onClose={() => setAnchor(null)}
          />
        </Anchored>
      )}
    </>
  );
}
