import type { Dispatch, SetStateAction } from "react";
import { modifiers, type Modifier, DEFAULT_MODIFIER } from "./shortcuts";
import {
  type Item,
  ThemeChoice,
  FontSetting,
  type Draft,
  type Tab,
} from "./settingsParts";
import { DEFAULT_THEME } from "./themes";
import { systemFont, type FontModule } from "./fonts";
import {
  defaultFonts,
  PALETTE_SIZE,
  type FontPreferences,
  type FontSizes,
} from "../services/preferences";
import { McpSettings } from "./McpSettings";

/** What the General settings need from Settings. */
interface GeneralSettingsContext {
  draft: Draft;
  fontItem: (
    tab: Tab,
    module: FontModule,
    label: string,
    description: string,
  ) => Item;
  fonts: FontPreferences;
  fontSizeItem: (
    tab: Tab,
    module: keyof FontSizes,
    label: string,
    description: string,
  ) => Item;
  named: (label: string, font: string | null) => string;
  setDraft: Dispatch<SetStateAction<Draft>>;
  setFonts: (change: Partial<FontPreferences>) => void;
}

/** The General tab's settings. */
export function generalSettings({
  draft,
  fontItem,
  fonts,
  fontSizeItem,
  named,
  setDraft,
  setFonts,
}: GeneralSettingsContext) {
  const warning = modifiers.find((m) => m.value === draft.modifier)?.warning;
  const generalItems: Item[] = [
    {
      tab: "general",
      section: "Workspace",
      label: "Workspace key",
      description: "Held for the launcher, focus and panel drags.",
      keywords: "modifier ctrl alt",
      control: (
        <>
          <select
            aria-label="Workspace key"
            value={draft.modifier}
            onChange={(e) =>
              setDraft({ ...draft, modifier: e.target.value as Modifier })
            }
          >
            {modifiers.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          {warning && (
            <p className="settings-warning" role="note">
              {warning}
            </p>
          )}
        </>
      ),
      reset: (d) => ({ ...d, modifier: DEFAULT_MODIFIER }),
    },
    {
      tab: "general",
      section: "Window",
      label: "Theme",
      description:
        "The colors of the whole window. A theme under the pointer or chosen with the arrow keys shows at once; Save keeps it. Preferences: Color Theme in the command palette previews them too.",
      keywords: "color colour theme dark light appearance",
      wide: true,
      control: (
        <ThemeChoice
          value={draft.preferences.theme}
          onChange={(theme) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, theme },
            })
          }
        />
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, theme: DEFAULT_THEME },
      }),
    },
    {
      tab: "general",
      section: "Window",
      label: "Window opacity",
      description: "The whole window; dialogs stay opaque.",
      keywords: "transparency",
      control: (
        <span className="settings-range">
          <input
            type="range"
            aria-label="Window opacity"
            min={30}
            max={100}
            step={1}
            value={Math.round(draft.preferences.opacity * 100)}
            onChange={(e) =>
              setDraft({
                ...draft,
                preferences: {
                  ...draft.preferences,
                  opacity: Number(e.target.value) / 100,
                },
              })
            }
          />
          <output>{Math.round(draft.preferences.opacity * 100)}%</output>
        </span>
      ),
      reset: (d) => ({ ...d, preferences: { ...d.preferences, opacity: 1 } }),
    },
    {
      tab: "general",
      section: "Window",
      label: "Show the top bar",
      description:
        "The bar above the panels: the Mozaik mark, the command control and the clock, and the strip that moves the window. Off, the panels reach the top, for tiling window managers. The command palette's shortcuts and View: Toggle Top Bar still work; without a tiling window manager, Windows moves the window with Win+arrow keys or Alt+Space.",
      keywords:
        "title bar titlebar header status clock logo command center hide tiling window manager hyprland",
      control: (
        <input
          type="checkbox"
          aria-label="Show the top bar"
          checked={draft.preferences.topBar !== false}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, topBar: e.target.checked },
            })
          }
        />
      ),
      reset: (d) => ({ ...d, preferences: { ...d.preferences, topBar: true } }),
    },
    {
      tab: "general",
      section: "Font",
      label: "Font",
      description:
        "The interface font. Modules without their own font follow it; editors and terminals keep their monospace font.",
      keywords: "font family typeface interface ui",
      control: (
        <FontSetting
          name="General font"
          defaultLabel={named("System font", systemFont())}
          value={fonts.ui}
          onChange={(ui) => setFonts({ ui })}
        />
      ),
      wide: true,
      reset: (d) => ({
        ...d,
        preferences: {
          ...d.preferences,
          fonts: { ...d.preferences.fonts, ui: null },
        },
      }),
    },
    {
      tab: "general",
      section: "Font",
      label: "Use for all modules",
      description:
        "Every module (Text Editor, IDE, Terminal, File Manager, Tasks, Notes) uses the font above instead of its own.",
      keywords: "font family typeface all modules everywhere",
      control: (
        <input
          type="checkbox"
          aria-label="Use the General font for all modules"
          checked={fonts.all}
          disabled={!fonts.ui?.trim()}
          onChange={(e) => setFonts({ all: e.target.checked })}
        />
      ),
      reset: (d) => ({
        ...d,
        preferences: {
          ...d.preferences,
          fonts: { ...d.preferences.fonts, all: defaultFonts.all },
        },
      }),
    },
    {
      tab: "general",
      section: "Command Palette",
      label: "Size",
      description:
        "The size of the command palette, the launcher and Workspace Settings.",
      keywords:
        "palette launcher command panel settings scale zoom bigger text font size",
      control: (
        <select
          aria-label="Command palette size"
          value={draft.preferences.paletteSize}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                paletteSize: Number(e.target.value),
              },
            })
          }
        >
          {Array.from(
            {
              length:
                (PALETTE_SIZE.max - PALETTE_SIZE.min) / PALETTE_SIZE.step + 1,
            },
            (_, i) => PALETTE_SIZE.min + i * PALETTE_SIZE.step,
          ).map((size) => (
            <option key={size} value={size}>
              {size}%{size === PALETTE_SIZE.default ? " (default)" : ""}
            </option>
          ))}
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, paletteSize: PALETTE_SIZE.default },
      }),
    },
    {
      tab: "general",
      section: "MCP",
      label: "Agent clients",
      description:
        "Add Mozaik's MCP server to the user configuration of installed coding agents, so they can use Mozaik's tools. Changes apply immediately and only after you press a button.",
      keywords:
        "mcp model context protocol codex claude opencode install remove repair agent tools tasks",
      control: <McpSettings />,
      wide: true,
    },
    fontItem(
      "text",
      "textEditor",
      "Font",
      "Text Editor tabs and the source of diagrams.",
    ),
    fontSizeItem(
      "text",
      "textEditor",
      "Font size",
      "Text of Text Editor tabs and the source of diagrams, in pixels; their tabs, bars and Markdown preview follow it.",
    ),
  ];
  return generalItems;
}
