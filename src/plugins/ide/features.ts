/**
 * The IDE's built-in features, each of which the user can turn off in Workspace Settings →
 * IDE → Features, as extensions are in VS Code (`docs/decisions/024-ide-features.md`). They
 * are trusted parts of Mozaik, not loaded plugins: a feature that is off hides its views,
 * status bar items, commands and menus and starts none of its processes. All are on by
 * default; the preference keeps the ones turned off.
 */
import { useSyncExternalStore } from "react";

export type Feature =
  | "languageServer"
  | "rustAnalyzer"
  | "sourceControl"
  | "cmake"
  | "cargo"
  | "debugging"
  | "testing"
  | "coverage"
  | "analysis"
  | "sonarqube"
  | "todos"
  | "agents"
  | "devContainers"
  | "remoteSsh";

export const FEATURES: {
  id: Feature;
  name: string;
  description: string;
  /** Works only while one of these is on. */
  needs?: Feature[];
}[] = [
  {
    id: "languageServer",
    name: "C/C++ Language Server (clangd)",
    description:
      "Completion, diagnostics, navigation, rename and formatting for C and C++.",
  },
  {
    id: "rustAnalyzer",
    name: "Rust Language Server (rust-analyzer)",
    description:
      "Completion, diagnostics, inlay hints, navigation, rename, formatting and macro expansion for Rust.",
  },
  {
    id: "sourceControl",
    name: "Source Control (Git)",
    description:
      "The Source Control view, the branch in the status bar and file states in the Explorer.",
  },
  {
    id: "cmake",
    name: "CMake",
    description:
      "Kits, presets, configure, build and run from the status bar and the palette.",
  },
  {
    id: "cargo",
    name: "Cargo",
    description:
      "Profiles, targets, build, check, Clippy and run of Rust packages from the status bar and the palette.",
  },
  {
    id: "debugging",
    name: "Run and Debug",
    description: "The debugger (GDB, LLDB), breakpoints and the Debug Console.",
    needs: ["cmake", "cargo"],
  },
  {
    id: "testing",
    name: "Testing (CTest)",
    description: "The Testing view: lists and runs the build folder's tests.",
    needs: ["cmake"],
  },
  {
    id: "coverage",
    name: "Coverage",
    description: "The Coverage view for an LCOV or Cobertura report.",
  },
  {
    id: "analysis",
    name: "Code Analysis (clang-tidy)",
    description: "clang-tidy runs on a file or the project, with fix previews.",
  },
  {
    id: "sonarqube",
    name: "SonarQube",
    description:
      "The SonarQube view: issues and Quality Gate of the analysis CI made, read from your server on Refresh.",
  },
  {
    id: "todos",
    name: "TODOs",
    description: "The TODOs view of the project's TODO and FIXME comments.",
  },
  {
    id: "agents",
    name: "Coding Agents (Claude Code, Codex, OpenCode)",
    description:
      "Buttons and commands that run claude, codex or opencode in a terminal beside the code.",
  },
  {
    id: "devContainers",
    name: "Dev Containers",
    description:
      "Open a folder in a running Linux container, as VS Code's Dev Containers does (Docker).",
  },
  {
    id: "remoteSsh",
    name: "Remote - SSH",
    description:
      "Open a folder on a Linux host over SSH, as VS Code's Remote - SSH does (your OpenSSH).",
  },
];
/** Why a feature cannot be turned off now (an open remote project), or null. */
export const busy = new Map<Feature, () => string | null>();
const IDS = new Set<string>(FEATURES.map((f) => f.id));

let off = new Set<Feature>();
let version = 0;
const listeners = new Set<() => void>();

/** The features the user turned off (from the preferences). */
export function setDisabledFeatures(list: readonly string[]) {
  const next = new Set(list.filter((id) => IDS.has(id)) as Feature[]);
  if (next.size === off.size && [...next].every((id) => off.has(id))) return;
  off = next;
  version++;
  // For CSS: the breakpoint gutter hides with Run and Debug.
  document.documentElement.dataset.ideOff = FEATURES.filter(
    (f) => !enabled(f.id),
  )
    .map((f) => f.id)
    .join(" ");
  for (const listener of listeners) listener();
}
/** Whether a feature is on: itself and one of what it needs. */
export function enabled(feature: Feature): boolean {
  if (off.has(feature)) return false;
  const needs = FEATURES.find((f) => f.id === feature)?.needs;
  return !needs || needs.some(enabled);
}
export function onFeatures(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** Re-renders when a feature is turned on or off; returns `enabled`. */
export function useFeatures() {
  useSyncExternalStore(onFeatures, () => version);
  return enabled;
}
