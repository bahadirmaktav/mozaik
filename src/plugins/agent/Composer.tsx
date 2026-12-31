import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import type {
  AgentDefaults,
  AgentInfo,
  CodexModel,
  Kind,
  PermissionMode,
  Picture,
} from "../../services/agent";
import { report } from "../contract/workspace";
import { AgentIcon } from "../../components/AgentIcon";
import { matches } from "../../workspace/keybindings";
import { Disclosure, Pill, type PillOption } from "./Pills";
import {
  choose,
  AGENT_NAMES,
  agentDefaults,
  codexModels,
  openCodeModels,
  commands,
  interrupt,
  prepare,
  type Session,
} from "./store";
import type { Command } from "./transcript";
import type { Limit } from "./transcript";

const CLAUDE_MODELS: PillOption[] = [
  { id: "fable", label: "Fable" },
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];
const EFFORTS: PillOption[] = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra high" },
  { id: "max", label: "Max" },
];
type Mode = PillOption & { id: PermissionMode; short: string };
const MODES: Record<Kind, Mode[]> = {
  claude: [
    {
      id: "default",
      label: "Ask before acting",
      short: "Ask",
      detail: "Asks before edits and commands",
    },
    {
      id: "acceptEdits",
      label: "Accept edits",
      short: "Edits",
      detail: "Edits go ahead, commands ask",
    },
    {
      id: "plan",
      label: "Plan only",
      short: "Plan",
      detail: "Changes nothing",
    },
    {
      id: "auto",
      label: "Auto",
      short: "Auto",
      detail: "A classifier decides each action",
    },
  ],
  codex: [
    {
      id: "default",
      label: "Ask before acting",
      short: "Ask",
      detail: "Asks before untrusted commands",
    },
    {
      id: "acceptEdits",
      label: "Work in the folder",
      short: "Folder",
      detail: "Free inside the folder",
    },
    {
      id: "plan",
      label: "Read only",
      short: "Read only",
      detail: "Changes nothing",
    },
    {
      id: "auto",
      label: "Auto",
      short: "Auto",
      detail: "A reviewer decides what leaves it",
    },
  ],
  opencode: [
    {
      id: "default",
      label: "Ask before acting",
      short: "Ask",
      detail: "Asks before edits and commands",
    },
    {
      id: "acceptEdits",
      label: "Accept edits",
      short: "Edits",
      detail: "Edits go ahead, commands ask",
    },
    {
      id: "plan",
      label: "Plan only",
      short: "Plan",
      detail: "OpenCode's plan agent, no edits",
    },
    {
      id: "auto",
      label: "Auto",
      short: "Auto",
      detail: "Edits and commands go ahead",
    },
  ],
};
const LIMIT_NAMES: Record<string, string> = {
  five_hour: "5-hour limit",
  seven_day: "Weekly limit",
  seven_day_opus: "Weekly Opus limit",
  seven_day_sonnet: "Weekly Sonnet limit",
};

const tokens = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`
    : n >= 1000
      ? `${Math.round(n / 1000)}k`
      : String(n);
const resets = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const label = (options: PillOption[], id: string) =>
  options.find((o) => o.id === id)?.label ?? id;

/** A small ring: how full the context window is (or the fullest limit, without one). */
function Ring({ share }: { share: number }) {
  const r = 6;
  const length = 2 * Math.PI * r;
  const tone = share > 0.9 ? "danger" : share > 0.7 ? "warning" : "";
  return (
    <svg
      className={`agent-ring ${tone}`}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r={r} />
      <circle
        cx="8"
        cy="8"
        r={r}
        strokeDasharray={`${Math.min(1, share) * length} ${length}`}
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
}

function Meter({ share }: { share: number }) {
  return (
    <span className="agent-fact-bar" aria-hidden="true">
      <span style={{ width: `${Math.min(100, share * 100)}%` }} />
    </span>
  );
}

function Usage({ chat }: { chat: Session }) {
  const { context, limits, cost } = chat.state;
  if (!context?.used && !limits.length) return null;
  const share = context?.size ? context.used / context.size : null;
  const fullest = Math.max(0, ...limits.map((l: Limit) => l.utilization ?? 0));
  return (
    <Disclosure
      label="Context and usage limits"
      button={
        <>
          <Ring share={share ?? fullest} />
          {share !== null && (
            <span className="agent-ring-text">{Math.round(share * 100)}%</span>
          )}
        </>
      }
    >
      {context?.used ? (
        <div className="agent-fact">
          <div className="agent-fact-row">
            <span>Context</span>
            <span>
              {tokens(context.used)}
              {context.size ? ` / ${tokens(context.size)}` : ""}
            </span>
          </div>
          {share !== null && <Meter share={share} />}
        </div>
      ) : null}
      {limits.map((limit) => (
        <div key={limit.name} className="agent-fact">
          <div className="agent-fact-row">
            <span>
              {LIMIT_NAMES[limit.name] ?? limit.name.replace(/_/g, " ")}
            </span>
            <span className={limit.status === "allowed" ? "" : "agent-warning"}>
              {limit.utilization === null
                ? limit.status
                : `${Math.round(limit.utilization * 100)}%`}
            </span>
          </div>
          {limit.utilization !== null && <Meter share={limit.utilization} />}
          {limit.resetsAt !== null && (
            <div className="agent-fact-note">
              Resets {resets(limit.resetsAt)}
            </div>
          )}
        </div>
      ))}
      {cost !== null && (
        <div className="agent-fact-note">
          ${cost.toFixed(2)} at API prices this session
        </div>
      )}
    </Disclosure>
  );
}

/** The effort as a slider over its levels. */
function EffortSlider({
  options,
  value,
  onChange,
}: {
  options: PillOption[];
  value: string;
  onChange: (effort: string) => void;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  return (
    <div className="agent-effort">
      <div className="agent-effort-head">
        <span>Effort</span>
        <span>{options[index]?.label}</span>
      </div>
      <input
        type="range"
        min={0}
        max={options.length - 1}
        step={1}
        value={index}
        aria-label="Effort"
        aria-valuetext={options[index]?.label}
        onChange={(event) => onChange(options[Number(event.target.value)].id)}
      />
      <div className="agent-effort-ticks" aria-hidden="true">
        {options.map((o) => (
          <span key={o.id}>{o.label.replace("Extra high", "XHigh")}</span>
        ))}
      </div>
    </div>
  );
}
const ProfileIcon = () => (
  <svg className="agent-pill-icon" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="5.5" r="2.8" />
    <path d="M2.5 14c.8-2.8 2.9-4.2 5.5-4.2s4.7 1.4 5.5 4.2" />
  </svg>
);
const ModeIcon = () => (
  <svg className="agent-pill-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M8 1.5 3 3.5v4c0 3 2.2 5.6 5 7 2.8-1.4 5-4 5-7v-4z" />
  </svg>
);
const SendIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
  </svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" />
  </svg>
);

/** Claude's level when neither the user nor its settings name one. */
const CLAUDE_EFFORT = "high";
/** A Claude model id from its settings as a name: `claude-opus-5-5` is Opus 5.5. */
const modelName = (id: string) => {
  const [family = id, ...version] = id.replace(/^claude-/, "").split("-");
  return [family[0]?.toUpperCase() + family.slice(1), version.join(".")]
    .filter(Boolean)
    .join(" ");
};

/** The model and effort the agent uses unpicked, from its settings. */
function useDefaults(kind: Kind, profile: string) {
  const [found, setFound] = useState<AgentDefaults>({
    model: null,
    effort: null,
  });
  useEffect(() => {
    let live = true;
    void agentDefaults(kind, kind === "claude" ? profile : "").then(
      (read) => live && setFound(read),
    );
    return () => {
      live = false;
    };
  }, [kind, profile]);
  return found;
}

/** Codex's or OpenCode's models (read once, when such a session first shows its box). */
function useModels(kind: Kind) {
  const [models, setModels] = useState<CodexModel[]>([]);
  useEffect(() => {
    if (kind === "claude") return;
    let live = true;
    (kind === "codex" ? codexModels() : openCodeModels()).then(
      (found) => live && setModels(found),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [kind]);
  return models;
}

/** The commands a typed `/word` matches, by name or alias: those starting with it first. */
function matching(all: Command[], word: string) {
  const query = word.toLowerCase();
  const names = (c: Command) =>
    [c.name, ...c.aliases].map((n) => n.toLowerCase());
  const starts = all.filter((c) => names(c).some((n) => n.startsWith(query)));
  const contains = all.filter(
    (c) => !starts.includes(c) && names(c).some((n) => n.includes(query)),
  );
  return [...starts, ...contains];
}

const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_PICTURES = 8;
const MAX_PICTURE = 5 << 20;

/** A pasted file as a picture the agents take, or why it cannot be one. */
function readPicture(file: File): Promise<Picture> {
  if (!PICTURE_TYPES.includes(file.type))
    return Promise.reject(
      new Error("Only PNG, JPEG, GIF and WebP pictures can be sent."),
    );
  if (file.size > MAX_PICTURE)
    return Promise.reject(new Error("A picture may be at most 5 MB."));
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      done({ mediaType: file.type, data: url.slice(url.indexOf(",") + 1) });
    };
    reader.onerror = () =>
      fail(reader.error ?? new Error("The picture could not be read."));
    reader.readAsDataURL(file);
  });
}

export function Composer({
  id,
  chat,
  about,
  draft,
  setDraft,
  pictures,
  setPictures,
  input,
  onSubmit,
  placeholder,
}: {
  id: string;
  chat: Session;
  about: AgentInfo | null;
  draft: string;
  setDraft: (text: string) => void;
  pictures: Picture[];
  setPictures: (change: (pictures: Picture[]) => Picture[]) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  onSubmit: () => void;
  placeholder: string;
}) {
  const { choices, kind } = chat;
  const working = chat.state.busy || chat.starting;
  const disabled = !about?.[kind];
  const codex = useModels(kind);
  const settings = useDefaults(kind, choices.profile);
  // The box grows with its text, up to a third of the panel.
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [draft, input]);
  const modes = MODES[kind];
  const mode = modes.find((m) => m.id === choices.mode) ?? modes[0];
  const profiles = kind === "claude" ? (about?.profiles ?? []) : [];
  const mainProfile = profiles.find((p) => p.isDefault)?.name ?? "";
  // No "Default" entry: the model, effort and profile the agent would use are the ones shown.
  const usual =
    kind === "claude"
      ? settings.model || "opus"
      : kind === "codex"
        ? (codex.find((m) => m.isDefault) ?? codex[0])?.id
        : settings.model || chat.state.model || codex[0]?.id;
  const modelId = choices.model || usual || "";
  const listed: PillOption[] =
    kind === "claude"
      ? CLAUDE_MODELS
      : codex.map((m) => ({ id: m.id, label: m.label }));
  const models: PillOption[] =
    modelId && !listed.some((m) => m.id === modelId)
      ? [
          ...listed,
          {
            id: modelId,
            label: kind === "claude" ? modelName(modelId) : modelId,
          },
        ]
      : listed;
  const picked = codex.find((m) => m.id === modelId);
  const efforts: PillOption[] =
    kind === "codex" && picked?.efforts.length
      ? picked.efforts.map((e) => ({ id: e, label: label(EFFORTS, e) }))
      : EFFORTS;
  const effort =
    choices.effort ||
    (kind === "codex"
      ? (picked?.defaultEffort ??
        efforts[Math.floor(efforts.length / 2)]?.id ??
        "")
      : settings.effort || CLAUDE_EFFORT);
  const model = modelId ? label(models, modelId) : "…";
  // A `/word` typed alone offers the session's slash commands.
  const [chosen, setChosen] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const word = /^\/([^\s]*)$/.exec(draft)?.[1];
  const offered =
    word !== undefined && draft !== dismissed
      ? matching(commands(chat), word)
      : [];
  const current = Math.min(chosen, Math.max(0, offered.length - 1));
  // Claude names its commands as it starts: a `/` typed before the first message starts it.
  const asking = word !== undefined && kind !== "codex";
  const idle = chat.running === null && !chat.starting;
  useEffect(() => {
    if (asking && idle && !chat.state.commands.length && about?.[kind])
      prepare(id);
  }, [asking, idle, id, chat.state.commands.length, about, kind]);
  const accept = (name: string) => {
    setDraft(`/${name} `);
    setChosen(0);
    input.current?.focus();
  };
  // A screenshot or copied picture pasted into the box joins the message.
  const paste = (event: React.ClipboardEvent) => {
    const files = [...event.clipboardData.items]
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (!files.length) return;
    if (!event.clipboardData.types.includes("text/plain"))
      event.preventDefault();
    if (pictures.length + files.length > MAX_PICTURES)
      return report(`A message takes at most ${MAX_PICTURES} pictures.`);
    void Promise.all(files.map(readPicture)).then(
      (read) => setPictures((now) => [...now, ...read]),
      (error: unknown) => report(error),
    );
  };
  return (
    <div className="agent-composer">
      <div
        className={`agent-box ${disabled ? "disabled" : ""}`}
        onClick={(event) => {
          if (event.target === event.currentTarget) input.current?.focus();
        }}
      >
        {asking && !offered.length && !commands(chat).length && (
          <div className="agent-commands" role="status">
            <div className="agent-commands-reading">Reading commands…</div>
          </div>
        )}
        {offered.length > 0 && (
          <div
            id="agent-commands"
            className="agent-commands"
            role="listbox"
            aria-label="Commands"
          >
            {offered.map(({ name, hint, description }, index) => (
              <div
                key={name}
                id={`agent-command-${index}`}
                role="option"
                aria-selected={index === current}
                className={index === current ? "current" : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setChosen(index)}
                onClick={() => accept(name)}
              >
                <span className="agent-command-name">/{name}</span>
                {hint && <span className="agent-command-hint">{hint}</span>}
                {description && (
                  <span className="agent-command-detail">{description}</span>
                )}
              </div>
            ))}
          </div>
        )}
        {pictures.length > 0 && (
          <div className="agent-pictures" role="list" aria-label="Pictures">
            {pictures.map((picture, index) => (
              <div key={index} className="agent-picture" role="listitem">
                <img
                  src={`data:${picture.mediaType};base64,${picture.data}`}
                  alt={`Picture ${index + 1}`}
                />
                <button
                  className="agent-picture-remove"
                  aria-label={`Remove picture ${index + 1}`}
                  title="Remove"
                  onClick={() =>
                    setPictures((now) => now.filter((_, i) => i !== index))
                  }
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          onPaste={paste}
          ref={input}
          rows={1}
          aria-label={`Message to ${AGENT_NAMES[kind]}`}
          placeholder={placeholder}
          disabled={disabled}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          aria-controls={offered.length ? "agent-commands" : undefined}
          aria-activedescendant={
            offered.length ? `agent-command-${current}` : undefined
          }
          onKeyDown={(event) => {
            const key = event.nativeEvent;
            if (key.isComposing) return;
            // The command list's keys, as the palette's.
            if (offered.length) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setChosen((current + step + offered.length) % offered.length);
                return;
              }
              if (event.key === "Tab" || event.key === "Enter") {
                event.preventDefault();
                accept(offered[current].name);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDismissed(draft);
                return;
              }
            }
            if (matches(key, "agent.send")) {
              event.preventDefault();
              onSubmit();
            } else if (working && matches(key, "agent.interrupt")) {
              event.preventDefault();
              event.stopPropagation();
              interrupt(id);
            }
          }}
        />
        <div className="agent-box-bar">
          <Pill
            label="Permissions"
            text={mode.short}
            icon={<ModeIcon />}
            sections={[
              {
                value: choices.mode,
                options: modes,
                onPick: (picked) =>
                  choose(id, { mode: picked as PermissionMode }),
              },
            ]}
          />
          <span className="agent-bar-divider" aria-hidden="true" />
          <Pill
            label={kind === "opencode" ? "Model" : "Model and effort"}
            text={
              kind === "opencode"
                ? model
                : `${model} · ${label(efforts, effort)}`
            }
            icon={<AgentIcon agent={kind} />}
            sections={[
              {
                title: "Model",
                value: modelId,
                options: models,
                onPick: (picked) => choose(id, { model: picked }),
              },
            ]}
            extra={
              kind !== "opencode" && (
                <EffortSlider
                  options={efforts}
                  value={effort}
                  onChange={(effort) => choose(id, { effort })}
                />
              )
            }
          />
          {profiles.length > 1 && (
            <Pill
              label="Claude profile"
              text={choices.profile || mainProfile}
              icon={<ProfileIcon />}
              sections={[
                {
                  title: "Profile",
                  value: choices.profile || mainProfile,
                  options: profiles.map((p) => ({ id: p.name, label: p.name })),
                  onPick: (picked) =>
                    choose(id, {
                      profile: picked === mainProfile ? "" : picked,
                    }),
                },
              ]}
            />
          )}
          <span className="agent-spacer" />
          <Usage chat={chat} />
          {working ? (
            <button
              className="agent-send stop"
              aria-label="Stop"
              title="Stop"
              disabled={chat.starting}
              onClick={() => interrupt(id)}
            >
              <StopIcon />
            </button>
          ) : (
            <button
              className="agent-send"
              aria-label="Send"
              title="Send"
              disabled={disabled || (!draft.trim() && !pictures.length)}
              onClick={onSubmit}
            >
              <SendIcon />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
