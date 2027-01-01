import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  agentBackend,
  type AgentInfo,
  type Picture,
} from "../../services/agent";
import type { ViewProps } from "../contract";
import { report } from "../contract/workspace";
import { Composer } from "./Composer";
import { Messages } from "./Messages";
import { AgentIcon } from "../../components/AgentIcon";
import { useReading } from "./useReading";
import { Sidebar, agentName, folderName } from "./Sidebar";
import {
  info,
  load,
  runCommand,
  takeRequest,
  commands,
  AGENT_NAMES,
  send,
  usePanel,
  useSession,
  type Session,
} from "./store";

const SidebarIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" className="agent-sidebar-icon">
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M6 3v10" />
  </svg>
);

/** The active session: its header, conversation and message box. */
function Chat({
  chat,
  about,
  focused,
  toggle,
}: {
  chat: Session;
  about: AgentInfo | null;
  focused: boolean;
  toggle: React.ReactNode;
}) {
  const key = chat.key;
  // Each session keeps its own unsent text.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = drafts[key] ?? "";
  const setDraft = (text: string) =>
    setDrafts((all) => ({ ...all, [key]: text }));
  const [allPictures, setAllPictures] = useState<Record<string, Picture[]>>({});
  const pictures = allPictures[key] ?? [];
  const setPictures = (change: (now: Picture[]) => Picture[]) =>
    setAllPictures((all) => ({ ...all, [key]: change(all[key] ?? []) }));
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { state } = chat;
  const fresh = !state.items.length && !chat.loading && !chat.unloaded;
  // A session shown again from the list reads its conversation when it is first shown.
  useEffect(() => {
    if (chat.unloaded) void load(key);
  }, [key, chat.unloaded]);
  // The box moves from the middle to the bottom with the first message: it keeps the focus.
  useEffect(() => {
    if (focused && !root.current?.contains(document.activeElement))
      input.current?.focus();
  }, [focused, key]);
  useEffect(() => {
    if (focused) input.current?.focus();
  }, [fresh, focused]);
  useLayoutEffect(() => {
    stick.current = true;
  }, [key]);
  // The newest output stays in view unless the user scrolled up to read.
  useLayoutEffect(() => {
    const view = scroller.current;
    if (view && stick.current) view.scrollTop = view.scrollHeight;
  }, [state.items, key]);
  const details = useReading(focused, root, scroller, stick);
  const submit = () => {
    if (!draft.trim() && !pictures.length) return;
    stick.current = true;
    // Codex's and OpenCode's commands are requests of their protocols; Claude's go as messages.
    const typed = /^\/(\S+)\s*([\s\S]*)$/.exec(draft.trim());
    const command =
      typed && !pictures.length
        ? commands(chat).find((c) => c.name === typed[1])
        : undefined;
    if (chat.kind !== "claude" && command && typed)
      void runCommand(key, command.name, typed[2].trim());
    else void send(key, draft, pictures);
    setDraft("");
    setPictures(() => []);
  };
  const name = agentName(chat.kind);
  const short = AGENT_NAMES[chat.kind];
  const composer = (
    <Composer
      id={key}
      chat={chat}
      about={about}
      draft={draft}
      setDraft={setDraft}
      pictures={pictures}
      setPictures={setPictures}
      input={input}
      onSubmit={submit}
      placeholder={`Ask ${short} to do something…`}
    />
  );
  return (
    <div className="agent-main" ref={root}>
      <div className="agent-header">
        {toggle}
        <div className="agent-place" title={`${name} · ${chat.folder}`}>
          <AgentIcon agent={chat.kind} />
          <span className="agent-folder-name">
            {chat.title ?? folderName(chat.folder)}
          </span>
          <span className="agent-folder-path">{chat.folder}</span>
        </div>
      </div>
      {about && !about[chat.kind] ? (
        <div className="agent-start">
          <h2>{name} was not found</h2>
          <p className="muted">
            <code>{chat.kind}</code> is not on PATH.
          </p>
        </div>
      ) : fresh ? (
        <div className="agent-start">
          <h2>
            What should {short} do in {folderName(chat.folder)}?
          </h2>
          {composer}
        </div>
      ) : (
        <>
          <div
            className="agent-messages"
            ref={scroller}
            onScroll={(event) => {
              const view = event.currentTarget;
              stick.current =
                view.scrollHeight - view.scrollTop - view.clientHeight < 40;
            }}
          >
            <div className="agent-column">
              {chat.loading ? (
                <div className="agent-working">Reading the conversation…</div>
              ) : (
                <Messages
                  id={key}
                  agent={short}
                  folder={chat.folder}
                  items={state.items}
                  busy={state.busy}
                  details={details}
                />
              )}
              {(state.busy || chat.starting) && (
                <div className="agent-working" aria-live="polite">
                  {chat.starting ? `Starting ${name}` : "Working"}
                </div>
              )}
            </div>
          </div>
          {composer}
        </>
      )}
    </div>
  );
}

export default function Agent({ instanceId: panelId, focused }: ViewProps) {
  const panel = usePanel(panelId);
  const chat = useSession(panel.active);
  const [about, setAbout] = useState<AgentInfo | null>(null);
  const [listed, setListed] = useState(true);
  // A session the IDE's Open in Agent asked for: when the panel shows, and while it does.
  useEffect(() => {
    void takeRequest(panelId);
    if (!isTauri()) return;
    const stop = agentBackend.onRequest(() => void takeRequest(panelId));
    return () => void stop.then((unlisten) => unlisten());
  }, [panelId]);
  useEffect(() => {
    let live = true;
    info().then(
      (found) => live && setAbout(found),
      (error: unknown) => report(error),
    );
    return () => {
      live = false;
    };
  }, []);
  const toggle = (
    <button
      className="agent-icon-button"
      title={listed ? "Hide sessions" : "Show sessions"}
      aria-label={listed ? "Hide sessions" : "Show sessions"}
      aria-pressed={listed}
      onClick={() => setListed(!listed)}
    >
      <SidebarIcon />
    </button>
  );
  return (
    <div className="agent">
      {listed && <Sidebar panelId={panelId} panel={panel} about={about} />}
      {chat ? (
        <Chat chat={chat} about={about} focused={focused} toggle={toggle} />
      ) : (
        <div className="agent-main">
          <div className="agent-header">{toggle}</div>
        </div>
      )}
    </div>
  );
}
