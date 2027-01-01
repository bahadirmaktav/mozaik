import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronIcon } from "../../components/Icons";
import { Markdown } from "../../components/Markdown";
import { ZoomPicture } from "../../components/ZoomPicture";
import type { DiagramKind } from "../../components/parseMarkdown";
import { diagramPicture } from "../../editor-core/diagrams";
import { linkTarget } from "../../editor-core/markdownLinks";
import { imageType } from "../../lib/images";
import { pictureUrl, releasePicture } from "../../lib/pictures";
import { drawingsBackend } from "../../services/drawings";
import { isWebAddress, openWebAddress } from "../../services/web";
import { moduleFiles, textFiles } from "../contract/workspace";
import { keysOf, label } from "../../workspace/keybindings";
import { CodeBlock, CopyButton } from "./CodeBlock";
import { currentStep, groupSteps, stepsSummary, type Block } from "./steps";
import { answer } from "./store";
import { toolSummary, type Item } from "./transcript";

const code = (text: string, language: string) => (
  <CodeBlock code={text} language={language} />
);

/** Links, local pictures and diagrams of Claude's answers, relative to the chat's folder. */
function useLoaders(folder: string) {
  // Any file in the folder serves as the base of relative links.
  const base = `${folder.replace(/[\\/]+$/, "")}/.`;
  const pictures = useRef(new Map<string, Promise<string | null>>());
  const diagrams = useRef(new Map<string, Promise<string>>());
  useEffect(() => {
    const shown = pictures.current;
    const drawn = diagrams.current;
    return () => {
      for (const url of shown.values())
        void url.then((u) => u && releasePicture(u));
      for (const url of drawn.values()) void url.then(releasePicture, () => {});
      shown.clear();
      drawn.clear();
    };
  }, [folder]);
  const onLink = useCallback(
    (href: string) => {
      const target = linkTarget(base, href);
      if (target?.kind === "web") {
        if (isWebAddress(target.url)) openWebAddress(target.url);
      } else if (target?.kind === "file" && !moduleFiles.open(target.path))
        textFiles.open([target.path]);
    },
    [base],
  );
  // Only local pictures: an answer's web address never loads anything.
  const image = useCallback(
    (src: string) => {
      const target = linkTarget(base, src);
      if (target?.kind !== "file") return null;
      const type = imageType(target.path);
      if (!type) return null;
      let pending = pictures.current.get(target.path);
      if (!pending) {
        pending = drawingsBackend
          .readImage(target.path)
          .then((data) => pictureUrl(new Blob([data], { type })))
          .catch(() => null);
        pictures.current.set(target.path, pending);
      }
      return pending;
    },
    [base],
  );
  const diagram = useCallback(
    (kind: DiagramKind, code: string, wanted: () => boolean) => {
      const key = `${kind}:${code}`;
      let url = diagrams.current.get(key);
      if (!url) {
        url = diagramPicture(kind, code, wanted).then((blob) => {
          if (!blob) throw new Error("The diagram is no longer shown.");
          return pictureUrl(blob);
        });
        diagrams.current.set(key, url);
        url.catch(() => diagrams.current.delete(key));
      }
      return url;
    },
    [],
  );
  return { onLink, image, diagram };
}

function Tool({
  item,
  details,
}: {
  item: Extract<Item, { kind: "tool" }>;
  details: boolean;
}) {
  const [open, setOpen] = useState(details);
  const summary = toolSummary(item.input);
  const edit =
    typeof item.input.old_string === "string" &&
    typeof item.input.new_string === "string";
  const state =
    item.result === null ? "running" : item.error ? "failed" : "done";
  return (
    <div className={`agent-tool ${state}`}>
      <button
        className="agent-tool-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="agent-tool-dot" aria-label={state} />
        <span className="agent-tool-name">{item.name}</span>
        <span className="agent-tool-summary">{summary}</span>
      </button>
      {open && (
        <div className="agent-tool-body">
          {edit ? (
            <pre className="agent-diff">
              {String(item.input.old_string)
                .split("\n")
                .map((line, i) => (
                  <span key={`o${i}`} className="removed">
                    {`- ${line}\n`}
                  </span>
                ))}
              {String(item.input.new_string)
                .split("\n")
                .map((line, i) => (
                  <span key={`n${i}`} className="added">
                    {`+ ${line}\n`}
                  </span>
                ))}
            </pre>
          ) : (
            <pre>
              {Object.keys(item.input).length
                ? JSON.stringify(item.input, null, 2)
                : item.partial}
            </pre>
          )}
          {item.result !== null && (
            <pre className={item.error ? "agent-error" : undefined}>
              {item.result || "(no output)"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function Permission({
  id,
  agent,
  item,
}: {
  id: string;
  agent: string;
  item: Extract<Item, { kind: "permission" }>;
}) {
  const detail =
    typeof item.input.command === "string"
      ? item.input.command
      : toolSummary(item.input);
  const pending = item.state === "pending";
  return (
    <div
      className={`agent-permission ${item.state}`}
      role="group"
      aria-label={`Permission for ${item.tool}`}
    >
      <div className="agent-permission-title">
        {agent} wants to use <strong>{item.tool}</strong>
        {item.title && item.title !== item.tool ? `: ${item.title}` : ""}
      </div>
      {detail && <pre>{detail}</pre>}
      {pending ? (
        <div className="agent-permission-actions">
          <button
            className="primary"
            autoFocus
            onClick={() => answer(id, item.request, true)}
          >
            Allow
          </button>
          {item.canAlways && (
            <button onClick={() => answer(id, item.request, true, true)}>
              Allow for this session
            </button>
          )}
          <button onClick={() => answer(id, item.request, false)}>Deny</button>
        </div>
      ) : (
        <div className="muted">
          {item.state === "allowed"
            ? "Allowed"
            : item.state === "denied"
              ? "Denied"
              : "No longer asked"}
        </div>
      )}
    </div>
  );
}

function Thinking({
  text,
  streaming,
  details,
}: {
  text: string;
  streaming: boolean;
  details: boolean;
}) {
  return (
    <details className="agent-thinking" open={details}>
      <summary>{streaming ? "Thinking…" : "Thought"}</summary>
      <div>{text}</div>
    </details>
  );
}

/** The steps between two answers: one line that opens to each of them. */
function Steps({
  block,
  details,
  children,
}: {
  block: Extract<Block, { kind: "steps" }>;
  details: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(details);
  const { text, failed } = stepsSummary(block.items);
  const current = block.live ? currentStep(block.items) : null;
  return (
    <div className="agent-steps">
      <button
        className="agent-tool-head"
        aria-expanded={open}
        title={`${details ? "Hide" : "Show"} all details (${label(keysOf("agent.details"), "")})`}
        onClick={() => setOpen(!open)}
      >
        <span className={`agent-chevron${open ? " open" : ""}`}>
          <ChevronIcon />
        </span>
        {current ? (
          <>
            <span className="agent-tool-name">{current.name}</span>
            <span className="agent-tool-summary">{current.detail}</span>
          </>
        ) : (
          <span className="agent-steps-summary">{text}</span>
        )}
        {failed > 0 && (
          <span className="agent-steps-failed">{failed} failed</span>
        )}
      </button>
      {open && <div className="agent-steps-body">{children}</div>}
    </div>
  );
}

export function Messages({
  id,
  agent,
  folder,
  items,
  busy,
  details,
}: {
  id: string;
  /** The agent's name in its requests: Claude or Codex. */
  agent: string;
  folder: string;
  items: Item[];
  /** The agent is at a turn: its last steps show the one it is at. */
  busy: boolean;
  /** Every step is open, with its input and result; a click still opens or closes one. */
  details: boolean;
}) {
  const loaders = useLoaders(folder);
  // A step starts open or closed: switched for all, they start again.
  const fresh = (key: string) => `${key}-${details}`;
  const show = (item: Item) => {
    switch (item.kind) {
      case "user":
        return (
          <div key={item.key} className="agent-user">
            {item.pictures?.length ? (
              <div className="agent-user-pictures">
                {item.pictures.map((src, index) => (
                  <ZoomPicture
                    key={index}
                    url={src}
                    label={`Picture ${index + 1}`}
                    source={`Picture ${index + 1}`}
                  />
                ))}
              </div>
            ) : null}
            {item.text}
          </div>
        );
      case "text":
        return (
          <div key={item.key} className="agent-answer-wrap">
            <Markdown
              source={item.text}
              className="agent-answer"
              label={`${agent}'s answer`}
              empty=""
              code={code}
              {...loaders}
            />
            {!item.streaming && (
              <CopyButton
                text={item.text}
                label="Copy answer"
                className="agent-answer-copy"
              />
            )}
          </div>
        );
      case "thinking":
        return (
          <Thinking
            key={fresh(item.key)}
            details={details}
            text={item.text}
            streaming={item.streaming}
          />
        );
      case "tool":
        return <Tool key={fresh(item.key)} item={item} details={details} />;
      case "permission":
        return <Permission key={item.key} id={id} agent={agent} item={item} />;
      case "note":
        return (
          <div
            key={item.key}
            className={`agent-note ${item.tone}`}
            role={item.tone === "error" ? "alert" : undefined}
          >
            {item.text}
          </div>
        );
      case "turn":
        return item.ms === null ? null : (
          <div key={item.key} className="agent-turn muted">
            {item.ok ? "Done" : "Ended"} in {(item.ms / 1000).toFixed(1)} s
          </div>
        );
    }
  };
  return groupSteps(items, busy).map((block) =>
    block.kind === "item" ? (
      show(block.item)
    ) : (
      <Steps key={fresh(block.key)} block={block} details={details}>
        {block.items.map(show)}
      </Steps>
    ),
  );
}
