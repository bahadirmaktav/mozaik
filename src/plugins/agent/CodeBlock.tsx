import { useEffect, useState } from "react";
import { CheckIcon } from "../../components/Icons";
import { highlightCode, type Token } from "../../editor-core/highlightCode";

const CopyIcon = () => (
  <svg className="agent-glyph" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1" />
  </svg>
);

/** A button that copies `text` and shows a check for a moment. */
export function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      className={className}
      title={copied ? "Copied" : label}
      aria-label={copied ? "Copied" : label}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => {},
        )
      }
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

/** A fenced code block of an answer: its language, a copy button and highlighted code. */
export function CodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  // Highlighted as it streams in too; the language loads once.
  useEffect(() => {
    let live = true;
    void highlightCode(code, language).then(
      (found) => live && setTokens(found),
    );
    return () => {
      live = false;
    };
  }, [code, language]);
  const text = code.replace(/\n$/, "");
  return (
    <div className="agent-code">
      <div className="agent-code-head">
        <span>{language || "text"}</span>
        <CopyButton text={text} label="Copy code" className="agent-code-copy" />
      </div>
      <pre>
        <code>
          {tokens
            ? tokens.map((token, index) =>
                token.className ? (
                  <span key={index} className={token.className}>
                    {token.text}
                  </span>
                ) : (
                  token.text
                ),
              )
            : text}
        </code>
      </pre>
    </div>
  );
}
