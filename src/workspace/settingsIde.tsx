import type { Dispatch, SetStateAction } from "react";
import { type Item, FONT_SIZES, type Draft, type Tab } from "./settingsParts";
import { busy, FEATURES } from "../plugins/ide/features";
import {
  MINIMAP_WIDTH,
  MINIMAP_SCALES,
  IDE_FONT_SIZE,
  DEFAULT_TODO_TAGS,
  type FontSizes,
} from "../services/preferences";
import {
  ICON_THEMES,
  DEFAULT_ICON_THEME,
} from "../plugins/ide/project/fileIcons";
import {
  ServerProgram,
  ClangTidyProgram,
  CargoProgram,
  CMakeProgram,
  Kits,
  TodoTags,
} from "../plugins/ide/IdeSettings";
import { CPP_THEMES, DEFAULT_CPP_THEME } from "../plugins/ide/editor/cppThemes";
import { type AnalysisInfo, type AnalysisSettings } from "../services/analysis";
import { type CMakeSettingsInfo, type CMakeSettings } from "../services/cmake";
import { type FontModule } from "./fonts";
import { type RustSettings } from "../services/rust";

/** What the IDE settings need from Settings. */
interface IdeSettingsContext {
  analysisInfo: AnalysisInfo | null;
  analysisItem: (
    field: keyof AnalysisSettings,
    label: string,
    description: string,
  ) => Item;
  cmakeInfo: CMakeSettingsInfo | null;
  cmakeItem: (
    field: keyof CMakeSettings,
    label: string,
    description: string,
  ) => Item;
  draft: Draft;
  fail: (e: unknown) => void;
  fontItem: (
    tab: Tab,
    module: FontModule,
    label: string,
    description: string,
  ) => Item;
  fontSizeItem: (
    tab: Tab,
    module: keyof FontSizes,
    label: string,
    description: string,
  ) => Item;
  rustItem: (
    field: keyof RustSettings,
    label: string,
    description: string,
  ) => Item;
  setDraft: Dispatch<SetStateAction<Draft>>;
}

/** The IDE tab's settings, with the Text Editor's beside them. */
export function ideSettings({
  analysisInfo,
  analysisItem,
  cmakeInfo,
  cmakeItem,
  draft,
  fail,
  fontItem,
  fontSizeItem,
  rustItem,
  setDraft,
}: IdeSettingsContext) {
  const ideItems: Item[] = [
    // As extensions in VS Code: each built-in IDE feature can be turned off.
    ...FEATURES.map((feature): Item => {
      const off = draft.preferences.ideDisabledFeatures;
      const needs = FEATURES.filter((f) => feature.needs?.includes(f.id));
      // A feature in use (a remote project open) is turned off only after it is closed.
      const held = off.includes(feature.id)
        ? null
        : (busy.get(feature.id)?.() ?? null);
      const set = (on: boolean) =>
        setDraft({
          ...draft,
          preferences: {
            ...draft.preferences,
            ideDisabledFeatures: on
              ? off.filter((id) => id !== feature.id)
              : [...off, feature.id],
          },
        });
      return {
        tab: "ide",
        section: "Features",
        label: feature.name,
        description: [
          feature.description,
          needs.length ? `Needs ${needs.map((f) => f.name).join(" or ")}.` : "",
          held ?? "",
        ]
          .filter(Boolean)
          .join(" "),
        keywords: "feature extension plugin enable disable turn off",
        control: (
          <input
            type="checkbox"
            aria-label={feature.name}
            checked={!off.includes(feature.id)}
            disabled={
              Boolean(held) ||
              (needs.length > 0 && needs.every((f) => off.includes(f.id)))
            }
            onChange={(e) => set(e.target.checked)}
          />
        ),
        reset: (d) => ({
          ...d,
          preferences: {
            ...d.preferences,
            ideDisabledFeatures: d.preferences.ideDisabledFeatures.filter(
              (id) => id !== feature.id,
            ),
          },
        }),
      };
    }),
    fontItem(
      "ide",
      "ide",
      "Font",
      "Code editors, comparisons, Output, Debug Console and search results.",
    ),
    {
      tab: "ide",
      section: "Editor",
      label: "Minimap",
      description:
        "The code at a glance at the right of a code editor, with the lines Git sees as changed. A click or drag scrolls.",
      keywords: "minimap overview scroll map",
      control: (
        <input
          type="checkbox"
          aria-label="Minimap"
          checked={draft.preferences.ideMinimap}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                ideMinimap: e.target.checked,
              },
            })
          }
        />
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, ideMinimap: true },
      }),
    },
    {
      tab: "ide",
      section: "Editor",
      label: "Minimap width",
      description:
        "How wide the minimap is, in pixels at the IDE's default zoom; a wider one shows longer lines.",
      keywords: "minimap size width",
      control: (
        <select
          aria-label="Minimap width"
          value={draft.preferences.ideMinimapWidth}
          disabled={!draft.preferences.ideMinimap}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                ideMinimapWidth: Number(e.target.value),
              },
            })
          }
        >
          {Array.from(
            {
              length:
                (MINIMAP_WIDTH.max - MINIMAP_WIDTH.min) / MINIMAP_WIDTH.step +
                1,
            },
            (_, i) => MINIMAP_WIDTH.min + i * MINIMAP_WIDTH.step,
          ).map((size) => (
            <option key={size} value={size}>
              {size} px{size === MINIMAP_WIDTH.default ? " (default)" : ""}
            </option>
          ))}
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: {
          ...d.preferences,
          ideMinimapWidth: MINIMAP_WIDTH.default,
        },
      }),
    },
    {
      tab: "ide",
      section: "Editor",
      label: "Minimap scale",
      description:
        "How large the minimap draws the code: each line and character 1, 2 or 3 times its smallest size, as VS Code's minimap scale.",
      keywords: "minimap size scale zoom",
      control: (
        <select
          aria-label="Minimap scale"
          value={draft.preferences.ideMinimapScale}
          disabled={!draft.preferences.ideMinimap}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                ideMinimapScale: Number(e.target.value),
              },
            })
          }
        >
          {MINIMAP_SCALES.map((scale) => (
            <option key={scale} value={scale}>
              {scale}×{scale === 1 ? " (default)" : ""}
            </option>
          ))}
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, ideMinimapScale: 1 },
      }),
    },
    {
      tab: "ide",
      section: "Editor",
      label: "Comparisons show changes only",
      description:
        "A Source Control comparison opens with only its changes and three lines around each, the unchanged lines folded. Off, it shows the whole file with its changes. Changes Only in a comparison's bar switches it.",
      keywords:
        "diff comparison source control changes unchanged collapse fold whole file hide unchanged regions",
      control: (
        <input
          type="checkbox"
          aria-label="Comparisons show changes only"
          checked={draft.preferences.ideDiffChangesOnly}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                ideDiffChangesOnly: e.target.checked,
              },
            })
          }
        />
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, ideDiffChangesOnly: false },
      }),
    },
    {
      tab: "ide",
      section: "Explorer",
      label: "File icon theme",
      description:
        "The icons before the Explorer's files and folders. Preferences: File Icon Theme in the command palette previews them.",
      keywords: "icons seti minimal folders explorer",
      control: (
        <select
          aria-label="File icon theme"
          value={draft.preferences.ideIconTheme}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                ideIconTheme: e.target.value,
              },
            })
          }
        >
          {ICON_THEMES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, ideIconTheme: DEFAULT_ICON_THEME },
      }),
    },
    {
      tab: "ide",
      section: "Font",
      label: "Font size",
      description:
        "Text of the code editors, in pixels; the whole IDE (sidebar, tabs, bottom panel, terminals, status bar) scales with it. IDE: Zoom In and Zoom Out change it too.",
      keywords: "font size zoom text scale",
      control: (
        <select
          aria-label="IDE font size"
          value={draft.preferences.ideFontSize}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                ideFontSize: Number(e.target.value),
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
        preferences: { ...d.preferences, ideFontSize: IDE_FONT_SIZE.default },
      }),
    },
    fontItem(
      "terminal",
      "terminal",
      "Font",
      "Terminals, also in the IDE. A Nerd Font shows prompt icons.",
    ),
    fontSizeItem(
      "terminal",
      "terminal",
      "Font size",
      "Text of Terminal panels, in pixels. An IDE's terminals follow the IDE's font size.",
    ),
    fontItem("files", "fileManager", "Font", "The File Manager."),
    fontSizeItem(
      "files",
      "fileManager",
      "Font size",
      "Text of the File Manager, in pixels; its rows and tabs follow it.",
    ),
    fontItem("tasks", "tasks", "Font", "The Tasks panel."),
    fontSizeItem(
      "tasks",
      "tasks",
      "Font size",
      "Text of the Tasks panel, in pixels.",
    ),
    fontItem("notes", "notes", "Font", "The Notes panel and its editor."),
    fontSizeItem(
      "notes",
      "notes",
      "Font size",
      "Text of the Notes panel and its editor, in pixels.",
    ),
    {
      tab: "text",
      section: "Display",
      label: "Word wrap",
      description:
        "Long lines wrap at the panel's width; the wrapped part keeps the line's number and indentation.",
      keywords: "wrap soft lines",
      control: (
        <input
          type="checkbox"
          aria-label="Word wrap"
          checked={draft.preferences.wordWrap}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                wordWrap: e.target.checked,
              },
            })
          }
        />
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, wordWrap: true },
      }),
    },
    {
      tab: "ide",
      section: "C/C++",
      label: "clangd",
      description:
        "The C/C++ language server. A chosen program applies at once.",
      keywords: "lsp program",
      control: (
        <ServerProgram
          server="clangd"
          install="Install clangd (LLVM)"
          onError={fail}
        />
      ),
      wide: true,
    },
    {
      tab: "ide",
      section: "C/C++",
      label: "C++ highlight theme",
      description:
        "The colors of C and C++ code, apart from the color theme and following whether it is dark or light. With clangd they also tell classes, parameters, enumerators and macros apart. Preferences: C++ Highlight Theme in the command palette previews them.",
      keywords: "cpp c++ syntax colors semantic theme microsoft visual studio",
      control: (
        <select
          aria-label="C++ highlight theme"
          value={draft.preferences.ideCppTheme}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                ideCppTheme: e.target.value,
              },
            })
          }
        >
          {CPP_THEMES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, ideCppTheme: DEFAULT_CPP_THEME },
      }),
    },
    {
      tab: "ide",
      section: "C/C++",
      label: "clang-tidy program",
      description:
        "Runs the checks of the project's .clang-tidy on one file or the whole project. A chosen program applies at once.",
      keywords: "analysis lint static clang-tidy program",
      control: <ClangTidyProgram info={analysisInfo} onError={fail} />,
      wide: true,
    },
    analysisItem(
      "clangTidyEnabled",
      "clang-tidy checks",
      "clangd shows the project's clang-tidy checks while editing; the Analysis commands run clang-tidy itself.",
    ),
    analysisItem(
      "defaultChecks",
      "Checks without a .clang-tidy",
      "What clang-tidy checks in a project with no .clang-tidy of its own (its file always wins). * is every check, including other projects' house styles. clangd reads only a project's own file while editing, so these show when clang-tidy runs: from the Analysis commands or on save.",
    ),
    analysisItem(
      "warningFlags",
      "Compiler warnings",
      "Added for clangd and clang-tidy in front of the project's own flags, like -Wall -Wextra. Without -Wall nothing reports an unused variable. The build itself does not change.",
    ),
    analysisItem(
      "maxParallelJobs",
      "Parallel analyses",
      "How many files a project analysis checks at once.",
    ),
    analysisItem(
      "autoAnalysis",
      "Analyze on save",
      "Runs clang-tidy on a saved C/C++ file of an IDE project. Projects are only analyzed on request.",
    ),
    {
      tab: "ide",
      section: "Rust",
      label: "rust-analyzer",
      description:
        "The Rust language server of your Rust installation (rustup component add rust-analyzer). A chosen program applies at once.",
      keywords: "lsp program rust",
      control: (
        <ServerProgram
          server="rust-analyzer"
          install="Run rustup component add rust-analyzer"
          onError={fail}
        />
      ),
      wide: true,
    },
    {
      tab: "ide",
      section: "Rust",
      label: "Cargo program",
      description: "A chosen program applies at once.",
      keywords: "rust cargo rustup",
      control: <CargoProgram onError={fail} />,
      wide: true,
    },
    rustItem(
      "checkOnSave",
      "Check on save",
      "rust-analyzer runs Cargo after a Rust file is saved; its errors and warnings show in Problems.",
    ),
    rustItem(
      "checkCommand",
      "Check command",
      "What checks on save: cargo check, or Clippy's lints too.",
    ),
    rustItem(
      "buildScripts",
      "Build scripts and procedural macros",
      "rust-analyzer builds and runs the project's build.rs and procedural macros (serde, tokio…), code of the project and its dependencies. Off, the code they generate is unknown to it. Only for projects you trust.",
    ),
    rustItem(
      "inlayHints",
      "Inlay hints",
      "Inferred types and parameter names shown faintly in the code.",
    ),
    rustItem(
      "buildBeforeRun",
      "Build a Cargo target before Run",
      "Run builds its target first (Debug always does).",
    ),
    rustItem(
      "offline",
      "Offline builds",
      "Build, Run and Test with --offline: Cargo downloads no dependencies. rust-analyzer never downloads.",
    ),
    rustItem("parallelJobs", "Parallel jobs", "0 leaves it to Cargo."),
    {
      tab: "ide",
      section: "CMake",
      label: "CMake program",
      description: "A chosen program applies at once.",
      keywords: "cmake",
      control: <CMakeProgram info={cmakeInfo} onError={fail} />,
      wide: true,
    },
    cmakeItem(
      "generator",
      "Generator",
      "Ninja when found, unless one is chosen.",
    ),
    cmakeItem(
      "buildDirectory",
      "Build folder",
      "${sourceDir}, ${kit} and ${variant} are replaced. Presets use their own binaryDir.",
    ),
    cmakeItem("parallelJobs", "Parallel jobs", "0 leaves it to the generator."),
    cmakeItem(
      "buildBeforeRun",
      "Build the target before Run",
      "Run builds its target first.",
    ),
    {
      tab: "ide",
      section: "CMake",
      label: "Compilers",
      description: "Visual Studio, MinGW, Clang and GCC found on this system.",
      keywords: "kits msvc gcc clang compiler scan",
      control: <Kits onError={fail} />,
      wide: true,
    },
    {
      tab: "ide",
      section: "TODO Tree",
      label: "Tags",
      description:
        "Comment tags the TODOs view lists and the code editor highlights, one per line (e.g. TODO, FIXME, INFO).",
      keywords: "todo fixme note info tags comments todo tree",
      control: (
        <TodoTags
          tags={draft.preferences.todoTags}
          onChange={(todoTags) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, todoTags },
            })
          }
        />
      ),
      wide: true,
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, todoTags: DEFAULT_TODO_TAGS },
      }),
    },
  ];
  return ideItems;
}
