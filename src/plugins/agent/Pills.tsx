import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Popup, useDismiss } from "../../components/Menu";

/** A choice of a pill's menu: a label, and a line that says what it does. */
export interface PillOption {
  id: string;
  label: string;
  detail?: string;
  /** Drawn before the label (an effort's level). */
  icon?: ReactNode;
}
export interface PillSection {
  title?: string;
  value: string;
  options: PillOption[];
  onPick: (id: string) => void;
}

/** A popup by its button, kept in the window: over it (the message box is at the panel's
 * bottom), or below it (the header's). */
export function Anchored({
  anchor,
  label,
  role,
  below = false,
  onClose,
  children,
}: {
  anchor: HTMLElement;
  label: string;
  role: "menu" | "dialog";
  below?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(() => anchor.getBoundingClientRect().left);
  useDismiss(ref, onClose);
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect();
    const width = ref.current?.offsetWidth ?? 0;
    setLeft(Math.max(4, Math.min(box.left, window.innerWidth - width - 4)));
    ref.current
      ?.querySelector<HTMLElement>("input, [aria-checked=true], button")
      ?.focus();
  }, [anchor, below]);
  const box = anchor.getBoundingClientRect();
  const place = below
    ? { top: box.bottom + 4 }
    : { bottom: window.innerHeight - box.top + 6 };
  return (
    <Popup
      ref={ref}
      label={label}
      role={role}
      style={{ left, ...place }}
      onClose={() => {
        onClose();
        anchor.focus();
      }}
    >
      {children}
    </Popup>
  );
}

/** A small text button under the message box that opens its choices above it. */
export function Pill({
  label,
  text,
  icon,
  sections,
  extra,
}: {
  label: string;
  text: string;
  icon?: ReactNode;
  sections: PillSection[];
  /** More choices under the sections (a slider): the panel then stays open after a pick. */
  extra?: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        className="agent-pill"
        aria-label={`${label}: ${text}`}
        aria-haspopup={extra ? "dialog" : "menu"}
        aria-expanded={Boolean(anchor)}
        title={label}
        onClick={(event) =>
          setAnchor(anchor ? null : (event.currentTarget as HTMLElement))
        }
      >
        {icon}
        <span>{text}</span>
        <svg
          className="agent-pill-caret"
          viewBox="0 0 10 10"
          aria-hidden="true"
        >
          <path d="M2.5 4 5 6.5 7.5 4" />
        </svg>
      </button>
      {anchor && (
        <Anchored
          anchor={anchor}
          label={label}
          role={extra ? "dialog" : "menu"}
          onClose={() => setAnchor(null)}
        >
          <div className="agent-menu">
            {sections.map((section, index) => (
              <div key={section.title ?? index} className="agent-menu-section">
                {section.title && (
                  <div className="agent-menu-title">{section.title}</div>
                )}
                {section.options.map((option) => (
                  <button
                    key={option.id}
                    role="menuitemradio"
                    aria-checked={option.id === section.value}
                    tabIndex={-1}
                    onClick={() => {
                      if (!extra) setAnchor(null);
                      section.onPick(option.id);
                    }}
                  >
                    <span className="agent-menu-check" aria-hidden="true">
                      {option.id === section.value ? "✓" : ""}
                    </span>
                    {option.icon}
                    <span className="agent-menu-text">
                      <span>{option.label}</span>
                      {option.detail && (
                        <span className="agent-menu-detail">
                          {option.detail}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            ))}
            {extra}
          </div>
        </Anchored>
      )}
    </>
  );
}

/** A button that opens a small panel of facts above it (the context and the limits). */
export function Disclosure({
  label,
  button,
  children,
}: {
  label: string;
  button: ReactNode;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        className="agent-icon-button"
        aria-label={label}
        aria-expanded={Boolean(anchor)}
        title={label}
        onClick={(event) =>
          setAnchor(anchor ? null : (event.currentTarget as HTMLElement))
        }
      >
        {button}
      </button>
      {anchor && (
        <Anchored
          anchor={anchor}
          label={label}
          role="dialog"
          onClose={() => setAnchor(null)}
        >
          <div className="agent-facts">{children}</div>
        </Anchored>
      )}
    </>
  );
}
