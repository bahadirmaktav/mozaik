import { useRef, useState, type ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  IDE_FONT_SIZE,
  preferencesBackend,
  type Preferences,
} from "../services/preferences";
import { type CMakeSettings } from "../services/cmake";
import { type AnalysisSettings } from "../services/analysis";
import { type RustSettings } from "../services/rust";
import { installed, installedFonts, validFont } from "./fonts";
import { type Scope } from "./keybindings";
import { applyTheme, THEMES, themeOf } from "./themes";
import { type Modifier } from "./shortcuts";

export const FONT_SIZES = Array.from(
  { length: IDE_FONT_SIZE.max - IDE_FONT_SIZE.min + 1 },
  (_, i) => IDE_FONT_SIZE.min + i,
);

export type Tab =
  | "general"
  | "text"
  | "ide"
  | "terminal"
  | "files"
  | "tasks"
  | "notes"
  | "diagrams"
  | "calculator"
  | "agent";

export type SettingsTab = Tab;

/** General first, then one tab per module, as in VS Code's settings. */
export const TABS: [Tab, string][] = [
  ["general", "General"],
  ["text", "Text Editor"],
  ["ide", "IDE"],
  ["terminal", "Terminal"],
  ["files", "File Manager"],
  ["tasks", "Tasks"],
  ["notes", "Notes"],
  ["diagrams", "Diagrams"],
  ["calculator", "Calculator"],
  ["agent", "Agent"],
];

export const tabName = (t: Tab) => TABS.find(([id]) => id === t)![1];

export const SCOPE_TABS: Record<Scope, Tab[]> = {
  Workspace: ["general"],
  Editors: ["text"],
  "Code Editor": ["ide"],
  Terminal: ["terminal"],
  "File Manager": ["files"],
  Tasks: ["tasks"],
  Notes: ["notes"],
  "Tasks and Notes": ["tasks", "notes"],
  Calculator: ["calculator"],
  Agent: ["agent"],
};

/** Everything Save writes; nothing applies before (window opacity and the theme are
 * previewed). */
export interface Draft {
  modifier: Modifier;
  preferences: Preferences;
  /** null: the system's shell. */
  shell: string | null;
  /** null until read. */
  cmake: CMakeSettings | null;
  /** null until read. */
  analysis: AnalysisSettings | null;
  /** null until read. */
  rust: RustSettings | null;
}

export interface Item {
  tab: Tab;
  section: string;
  label: string;
  description?: string;
  /** More words the search finds it by. */
  keywords?: string;
  control: ReactNode;
  /** The control goes under the text (long values, lists). */
  wide?: boolean;
  reset?: (draft: Draft) => Draft;
}

/** A folder (or file): typed or chosen in the native dialog; empty is the default. */
/**
 * The color themes as a radio group of swatches: the arrow keys choose (the draft shows at
 * once), a theme under the pointer shows until the pointer leaves.
 */
export function ThemeChoice({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const chosen = themeOf(value).id;
  const group = useRef<HTMLDivElement>(null);
  const choose = (index: number) => {
    const theme = THEMES[(index + THEMES.length) % THEMES.length];
    onChange(theme.id);
    group.current
      ?.querySelector<HTMLButtonElement>(`[data-theme-id="${theme.id}"]`)
      ?.focus();
  };
  return (
    <div
      ref={group}
      className="settings-themes"
      role="radiogroup"
      aria-label="Theme"
      onPointerLeave={() => applyTheme(chosen)}
    >
      {THEMES.map((t, index) => (
        <button
          key={t.id}
          type="button"
          role="radio"
          data-theme-id={t.id}
          aria-checked={t.id === chosen}
          tabIndex={t.id === chosen ? 0 : -1}
          className="settings-theme"
          onPointerEnter={() => applyTheme(t.id)}
          onClick={() => onChange(t.id)}
          onKeyDown={(event) => {
            const step =
              event.key === "ArrowRight" || event.key === "ArrowDown"
                ? 1
                : event.key === "ArrowLeft" || event.key === "ArrowUp"
                  ? -1
                  : 0;
            if (!step) return;
            event.preventDefault();
            event.stopPropagation();
            choose(index + step);
          }}
        >
          <span
            className="settings-theme-swatch"
            aria-hidden="true"
            style={{
              background: t.colors.editor,
              borderColor: t.colors.border,
            }}
          >
            <span style={{ background: t.colors.surface }} />
            <span style={{ background: t.colors.text }} />
            <span style={{ background: t.colors.accent }} />
            <span style={{ background: t.colors["syntax-keyword"] }} />
          </span>
          <span className="settings-theme-name">{t.name}</span>
          <span className="settings-theme-kind">
            {t.dark ? "Dark" : "Light"}
          </span>
        </button>
      ))}
    </div>
  );
}

export function FolderSetting({
  name,
  value,
  placeholder = "Home folder",
  choose = preferencesBackend.chooseFolder,
  onChange,
  onError,
}: {
  name: string;
  value: string | null;
  placeholder?: string;
  choose?: () => Promise<string | null>;
  onChange: (folder: string | null) => void;
  onError: (error: unknown) => void;
}) {
  return (
    <div className="settings-folder">
      <input
        type="text"
        aria-label={name}
        placeholder={placeholder}
        spellCheck={false}
        value={value ?? ""}
        onChange={(e) =>
          onChange(e.target.value.trim() ? e.target.value : null)
        }
      />
      {isTauri() && (
        <button
          type="button"
          onClick={() =>
            void choose()
              .then((folder) => folder && onChange(folder))
              .catch(onError)
          }
        >
          Choose…
        </button>
      )}
    </div>
  );
}

/**
 * A font family: typed, or picked from the installed common ones; empty is the default,
 * which the list offers first under `defaultLabel` (e.g. "System font (Segoe UI)"). The
 * list shows every font when it opens and filters only once the user types (a datalist
 * would show just the fonts matching the chosen one).
 */
export function FontSetting({
  name,
  value,
  defaultLabel,
  disabled,
  disabledReason,
  onChange,
}: {
  name: string;
  value: string | null;
  defaultLabel: string;
  disabled?: boolean;
  disabledReason?: string;
  onChange: (font: string | null) => void;
}) {
  const list = `fonts-${name.replace(/\W/g, "-")}`;
  const font = value?.trim();
  // null: closed; "": every font; otherwise the typed filter.
  const [filter, setFilter] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const typed = (filter ?? "").trim().toLowerCase();
  // null is the default font.
  const fonts = [null, ...installedFonts()].filter((f) =>
    (f ?? defaultLabel).toLowerCase().includes(typed),
  );
  const open = filter !== null && !disabled && fonts.length > 0;
  const show = () => {
    setFilter("");
    setActive(Math.max(0, [null, ...installedFonts()].indexOf(font || null)));
  };
  const pick = (f: string | null) => {
    onChange(f);
    setFilter(null);
  };
  const reason = disabled ? disabledReason : undefined;
  return (
    <div className="settings-font" title={reason}>
      <div className="settings-font-field">
        <input
          type="text"
          role="combobox"
          aria-label={name}
          aria-expanded={open}
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={open ? `${list}-${active}` : undefined}
          title={reason}
          placeholder={defaultLabel}
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
          value={value ?? ""}
          style={
            font && validFont(font) ? { fontFamily: `"${font}"` } : undefined
          }
          onClick={() => filter === null && show()}
          onBlur={() => setFilter(null)}
          onChange={(e) => {
            onChange(e.target.value.trim() ? e.target.value : null);
            setFilter(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) return show();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive((active + step + fonts.length) % fonts.length);
            } else if (e.key === "Enter" && open) {
              e.preventDefault();
              pick(fonts[Math.min(active, fonts.length - 1)]);
            } else if (e.key === "Escape" && open) {
              // Closes the list, not the settings.
              e.preventDefault();
              e.stopPropagation();
              setFilter(null);
            }
          }}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Show fonts for ${name}`}
          title={reason}
          disabled={disabled}
          onMouseDown={(e) => {
            e.preventDefault();
            (e.currentTarget.previousSibling as HTMLInputElement).focus();
            if (open) setFilter(null);
            else show();
          }}
        >
          ▾
        </button>
        {open && (
          <div className="settings-font-list" role="listbox" id={list}>
            {fonts.map((f, i) => (
              <div
                key={f ?? ""}
                id={`${list}-${i}`}
                role="option"
                aria-selected={i === active}
                className={i === active ? "active" : undefined}
                style={f ? { fontFamily: `"${f}"` } : undefined}
                ref={(el) => {
                  if (i === active) el?.scrollIntoView({ block: "nearest" });
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(f);
                }}
                onMouseMove={() => i !== active && setActive(i)}
              >
                {f ?? defaultLabel}
              </div>
            ))}
          </div>
        )}
      </div>
      {font && !disabled && (
        <span className="settings-warning" role="note">
          {!validFont(font)
            ? "One font name, without quotes, commas or brackets."
            : !installed(font)
              ? "Not found on this system; the default font is used."
              : ""}
        </span>
      )}
    </div>
  );
}
