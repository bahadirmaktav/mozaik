/**
 * The color themes of Workspace Settings → General → Theme and the palette's Preferences:
 * Color Theme: Mozaik Dark and four well-known
 * dark palettes. A theme sets the visual tokens (`styles/tokens.css`), the code highlighting
 * colors (`--syntax-*`) and the terminals' colors on the page; its absence keeps the
 * default, Mozaik Dark.
 */
export interface Theme {
  id: string;
  name: string;
  dark: boolean;
  /** CSS variable (without `--`) to color. */
  colors: Record<string, string>;
}

const DARK_SYNTAX = {
  "syntax-keyword": "#c6a0f6",
  "syntax-type": "#7fd1c7",
  "syntax-function": "#8ab4f8",
  "syntax-string": "#a5d6a7",
  "syntax-number": "#f2b880",
  "syntax-comment": "#7a8494",
  "syntax-meta": "#e2b77e",
  "syntax-property": "#b8c7e0",
  "syntax-invalid": "#f28b82",
};

export const DEFAULT_THEME = "mozaik-dark";
export const THEMES: Theme[] = [
  {
    id: "mozaik-dark",
    name: "Mozaik Dark",
    dark: true,
    colors: {
      canvas: "#111316",
      surface: "#1a1d22",
      editor: "#16191e",
      popup: "#252a32",
      hover: "#272c33",
      border: "#30363f",
      text: "#dce0e6",
      muted: "#929ba8",
      accent: "#94b5ab",
      warning: "#e2b77e",
      selected: "#263732",
      selection: "#37564f",
      danger: "#c4554a",
      error: "#f28b82",
      success: "#9ccc9c",
      ...DARK_SYNTAX,
    },
  },
  {
    // The Mocha palette of catppuccin.com.
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    dark: true,
    colors: {
      canvas: "#11111b",
      surface: "#181825",
      editor: "#1e1e2e",
      popup: "#313244",
      hover: "#2a2b3c",
      border: "#45475a",
      text: "#cdd6f4",
      muted: "#a6adc8",
      accent: "#b4befe",
      warning: "#f9e2af",
      selected: "#363a58",
      selection: "#45486a",
      danger: "#c4506d",
      error: "#f38ba8",
      success: "#a6e3a1",
      "syntax-keyword": "#cba6f7",
      "syntax-type": "#f9e2af",
      "syntax-function": "#89b4fa",
      "syntax-string": "#a6e3a1",
      "syntax-number": "#fab387",
      "syntax-comment": "#9399b2",
      "syntax-meta": "#f5c2e7",
      "syntax-property": "#b4befe",
      "syntax-invalid": "#f38ba8",
    },
  },
  {
    // The dark palette of morhetz/gruvbox.
    id: "gruvbox-dark",
    name: "Gruvbox Dark",
    dark: true,
    colors: {
      canvas: "#1d2021",
      surface: "#282828",
      editor: "#242424",
      popup: "#3c3836",
      hover: "#32302f",
      border: "#504945",
      text: "#ebdbb2",
      muted: "#a89984",
      accent: "#d8a657",
      warning: "#fabd2f",
      selected: "#45392a",
      selection: "#504532",
      danger: "#cc241d",
      error: "#fb4934",
      success: "#b8bb26",
      "syntax-keyword": "#fb4934",
      "syntax-type": "#fabd2f",
      "syntax-function": "#b8bb26",
      "syntax-string": "#b8bb26",
      "syntax-number": "#d3869b",
      "syntax-comment": "#928374",
      "syntax-meta": "#fe8019",
      "syntax-property": "#83a598",
      "syntax-invalid": "#fb4934",
    },
  },
  {
    // The palette of nordtheme.com.
    id: "nord",
    name: "Nord",
    dark: true,
    colors: {
      canvas: "#242933",
      surface: "#2e3440",
      editor: "#2b303b",
      popup: "#3b4252",
      hover: "#353c4a",
      border: "#4c566a",
      text: "#d8dee9",
      muted: "#a3adbf",
      accent: "#88c0d0",
      warning: "#ebcb8b",
      selected: "#3a4a5a",
      selection: "#434c5e",
      danger: "#bf616a",
      error: "#d98a92",
      success: "#a3be8c",
      "syntax-keyword": "#81a1c1",
      "syntax-type": "#8fbcbb",
      "syntax-function": "#88c0d0",
      "syntax-string": "#a3be8c",
      "syntax-number": "#b48ead",
      "syntax-comment": "#8490a8",
      "syntax-meta": "#d08770",
      "syntax-property": "#d8dee9",
      "syntax-invalid": "#d98a92",
    },
  },
  {
    // The default dark palette of GitHub.
    id: "github-dark",
    name: "GitHub Dark",
    dark: true,
    colors: {
      canvas: "#010409",
      surface: "#151b23",
      editor: "#0d1117",
      popup: "#212830",
      hover: "#1c232c",
      border: "#30363d",
      text: "#e6edf3",
      muted: "#9198a1",
      accent: "#58a6ff",
      warning: "#d29922",
      selected: "#16304f",
      selection: "#1f4675",
      danger: "#da3633",
      error: "#f85149",
      success: "#3fb950",
      "syntax-keyword": "#ff7b72",
      "syntax-type": "#ffa657",
      "syntax-function": "#d2a8ff",
      "syntax-string": "#a5d6ff",
      "syntax-number": "#79c0ff",
      "syntax-comment": "#8b949e",
      "syntax-meta": "#ffa657",
      "syntax-property": "#79c0ff",
      "syntax-invalid": "#f85149",
    },
  },
];

export const themeOf = (id: string | null | undefined) =>
  THEMES.find((t) => t.id === id) ?? THEMES[0];

// Terminals follow the theme without the settings loading their lazy runtime.
let current = themeOf(DEFAULT_THEME);
const listeners = new Set<(theme: Theme) => void>();
export const currentTheme = () => current;
export function onTheme(fn: (theme: Theme) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Puts a theme's colors into the page (also to preview it in the palette). */
export function applyTheme(id: string | null | undefined) {
  const theme = themeOf(id);
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.colors))
    root.style.setProperty(`--${name}`, value);
  root.style.setProperty("color-scheme", theme.dark ? "dark" : "light");
  root.dataset.theme = theme.dark ? "dark" : "light";
  if (theme === current) return;
  current = theme;
  listeners.forEach((fn) => fn(theme));
}
