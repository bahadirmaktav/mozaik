import type { Dispatch, SetStateAction } from "react";
import {
  type FontPreferences,
  type FontSizes,
  IDE_FONT_SIZE,
} from "../services/preferences";
import {
  validFont,
  systemFont,
  shownFamily,
  CODE_FONT,
  type FontModule,
  TERMINAL_FONT,
} from "./fonts";
import {
  type Tab,
  type Item,
  FontSetting,
  tabName,
  FONT_SIZES,
  type Draft,
} from "./settingsParts";

/** What the font fields need from Settings. */
interface FontFieldsContext {
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
}

/** The font and the font size of the general text and of each module. */
export function fontFields({ draft, setDraft }: FontFieldsContext) {
  const fonts = draft.preferences.fonts;
  const setFonts = (change: Partial<FontPreferences>) =>
    setDraft({
      ...draft,
      preferences: { ...draft.preferences, fonts: { ...fonts, ...change } },
    });
  const everywhere = fonts.all && !!fonts.ui?.trim();
  // Each field's empty value, named after the font it shows where it is known.
  const named = (label: string, font: string | null) =>
    font ? `${label} (${font})` : label;
  const general = fonts.ui?.trim();
  const generalFont = general && validFont(general) ? general : systemFont();
  const codeDefault = named("Default", shownFamily(CODE_FONT));
  const fontDefaults: Record<FontModule, string> = {
    textEditor: codeDefault,
    ide: codeDefault,
    terminal: named("Default", shownFamily(TERMINAL_FONT)),
    fileManager: named("General font", generalFont),
    tasks: named("General font", generalFont),
    notes: named("General font", generalFont),
  };
  const fontItem = (
    tab: Tab,
    module: FontModule,
    label: string,
    description: string,
  ): Item => ({
    tab,
    section: "Font",
    label,
    description: everywhere
      ? `${description} General → Use for all modules is on.`
      : description,
    keywords: "font family typeface",
    control: (
      <FontSetting
        name={label === "Font" ? `${tabName(tab)} font` : label}
        value={fonts[module]}
        defaultLabel={fontDefaults[module]}
        disabled={everywhere}
        disabledReason="General → Use for all modules is on, so this module uses the General font."
        onChange={(font) => setFonts({ [module]: font })}
      />
    ),
    wide: true,
    reset: (d) => ({
      ...d,
      preferences: {
        ...d.preferences,
        fonts: { ...d.preferences.fonts, [module]: null },
      },
    }),
  });
  /** A module's font size: its text, rows and tabs follow it, as in the IDE. */
  const fontSizeItem = (
    tab: Tab,
    module: keyof FontSizes,
    label: string,
    description: string,
  ): Item => ({
    tab,
    section: "Font",
    label,
    description,
    keywords: "font size zoom text scale",
    control: (
      <select
        aria-label={label === "Font size" ? `${tabName(tab)} font size` : label}
        value={draft.preferences.fontSizes[module]}
        onChange={(e) =>
          setDraft({
            ...draft,
            preferences: {
              ...draft.preferences,
              fontSizes: {
                ...draft.preferences.fontSizes,
                [module]: Number(e.target.value),
              },
            },
          })
        }
      >
        {FONT_SIZES.map((size) => (
          <option key={size} value={size}>
            {size}px{size === IDE_FONT_SIZE.default ? " (default)" : ""}
          </option>
        ))}
      </select>
    ),
    reset: (d) => ({
      ...d,
      preferences: {
        ...d.preferences,
        fontSizes: {
          ...d.preferences.fontSizes,
          [module]: IDE_FONT_SIZE.default,
        },
      },
    }),
  });
  return { named, fonts, setFonts, fontItem, fontSizeItem };
}
