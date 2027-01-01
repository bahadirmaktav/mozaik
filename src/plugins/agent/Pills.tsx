import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Popup, useDismiss } from "../../components/Menu";
import "./menu.css";

/** A choice of a pill's menu: a label, and a line that says what it does. */
export interface PillOption {
  id: string;
  label: string;
  detail?: string;
  /** A short mark after the label (a plan). */
  badge?: string;
  /** A button at the row's end, beside the choice. */
  action?: ReactNode;
  /** Drawn before the label (an effort's level). */
  icon?: ReactNode;
}
export interface PillSection {
  title?: string;
  value: string;
  options: PillOption[];
  /** Further choices, folded under "More models". */
  more?: PillOption[];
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
    // Its first control takes the focus, or (nothing to press) the popup, so Escape closes it.
    const popup = ref.current;
    (
      popup?.querySelector<HTMLElement>("input, [aria-checked=true], button") ??
      popup?.querySelector<HTMLElement>("[tabindex='-1']")
    )?.focus();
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

interface Picking {
  value: string;
  onPick: (id: string) => void;
}
/** A choice of a menu, and its button at the row's end. */
function Choice({ option, value, onPick }: { option: PillOption } & Picking) {
  return (
    <div className="agent-menu-row">
      <button
        role="menuitemradio"
        aria-checked={option.id === value}
        tabIndex={-1}
        onClick={() => onPick(option.id)}
      >
        <span className="agent-menu-check" aria-hidden="true">
          {option.id === value ? "✓" : ""}
        </span>
        {option.icon}
        <span className="agent-menu-text">
          <span>
            {option.label}
            {option.badge && (
              <span className="agent-menu-badge">{option.badge}</span>
            )}
          </span>
          {option.detail && (
            <span className="agent-menu-detail">{option.detail}</span>
          )}
        </span>
      </button>
      {option.action}
    </div>
  );
}
/** The older choices, unfolded when one of them is picked. */
function More({ section, ...pick }: { section: PillSection } & Picking) {
  const more = section.more ?? [];
  const [open, setOpen] = useState(() =>
    more.some((option) => option.id === pick.value),
  );
  return (
    <>
      <button
        className="agent-menu-more"
        aria-expanded={open}
        tabIndex={-1}
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M4 2.5 6.5 5 4 7.5" />
        </svg>
        More models
      </button>
      {open && (
        <div className="agent-menu-older">
          {more.map((option) => (
            <Choice key={option.id} option={option} {...pick} />
          ))}
        </div>
      )}
    </>
  );
}

/** A small text button under the message box that opens its choices above it. */
export function Pill({
  label,
  text,
  icon,
  sections,
  extra,
  onOpen,
}: {
  label: string;
  text: string;
  icon?: ReactNode;
  sections: PillSection[];
  /** More choices under the sections (a slider): the panel then stays open after a pick. */
  extra?: ReactNode;
  /** Called as it opens (to read what it shows). */
  onOpen?: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const choice = (section: PillSection): Picking => ({
    value: section.value,
    onPick: (id) => {
      if (!extra) setAnchor(null);
      section.onPick(id);
    },
  });
  return (
    <>
      <button
        className="agent-pill"
        aria-label={`${label}: ${text}`}
        aria-haspopup={extra ? "dialog" : "menu"}
        aria-expanded={Boolean(anchor)}
        title={label}
        onClick={(event) => {
          if (!anchor) onOpen?.();
          setAnchor(anchor ? null : (event.currentTarget as HTMLElement));
        }}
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
                  <Choice
                    key={option.id}
                    option={option}
                    {...choice(section)}
                  />
                ))}
                {Boolean(section.more?.length) && (
                  <More section={section} {...choice(section)} />
                )}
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
  open,
  onOpenChange,
}: {
  label: string;
  button: ReactNode;
  children: ReactNode;
  /** Opened and closed by its owner too (`/mcp` typed), when given. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const set = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  return (
    <>
      <button
        ref={ref}
        className="agent-icon-button"
        aria-label={label}
        aria-expanded={shown}
        title={label}
        onClick={() => set(!shown)}
      >
        {button}
      </button>
      {shown && ref.current && (
        <Anchored
          anchor={ref.current}
          label={label}
          role="dialog"
          onClose={() => set(false)}
        >
          <div className="agent-facts" tabIndex={-1}>
            {children}
          </div>
        </Anchored>
      )}
    </>
  );
}
