import type { Dispatch, SetStateAction } from "react";
import {
  type CMakeSettings,
  defaultCMakeSettings,
  type CMakeSettingsInfo,
} from "../services/cmake";
import { type Item, type Draft } from "./settingsParts";
import { CMakeField } from "../plugins/ide/IdeSettings";
import { type RustSettings, defaultRustSettings } from "../services/rust";
import {
  type AnalysisSettings,
  defaultAnalysisSettings,
} from "../services/analysis";

/** What the IDE's fields need from Settings. */
interface LanguageFieldsContext {
  analysisError: string;
  cmakeError: string;
  cmakeInfo: CMakeSettingsInfo | null;
  draft: Draft;
  rustError: string;
  setDraft: Dispatch<SetStateAction<Draft>>;
}

/** The fields of CMake, Rust and clang-tidy, each saved in its own backend. */
export function languageFields({
  analysisError,
  cmakeError,
  cmakeInfo,
  draft,
  rustError,
  setDraft,
}: LanguageFieldsContext) {
  const cmake = draft.cmake;
  const cmakeItem = (
    field: keyof CMakeSettings,
    label: string,
    description: string,
  ): Item => ({
    tab: "ide",
    section: "CMake",
    label,
    description,
    keywords: "cmake build",
    control: cmake ? (
      <CMakeField
        field={field}
        value={cmake}
        generators={cmakeInfo?.generators ?? []}
        onChange={(value) => setDraft({ ...draft, cmake: value })}
      />
    ) : (
      <span className="muted">{cmakeError || "Reading…"}</span>
    ),
    wide: field === "buildDirectory",
    reset: (d) =>
      d.cmake
        ? { ...d, cmake: { ...d.cmake, [field]: defaultCMakeSettings[field] } }
        : d,
  });
  const rust = draft.rust;
  const rustItem = (
    field: keyof RustSettings,
    label: string,
    description: string,
  ): Item => {
    const set = (change: Partial<RustSettings>) =>
      rust && setDraft({ ...draft, rust: { ...rust, ...change } });
    const value = rust?.[field];
    return {
      tab: "ide",
      section: "Rust",
      label,
      description,
      keywords: "rust cargo rust-analyzer clippy check",
      control: !rust ? (
        <span className="muted">{rustError || "Reading…"}</span>
      ) : field === "checkCommand" ? (
        <select
          aria-label={label}
          value={rust.checkCommand}
          onChange={(e) =>
            set({
              checkCommand: e.target.value as RustSettings["checkCommand"],
            })
          }
        >
          <option value="check">cargo check</option>
          <option value="clippy">cargo clippy</option>
        </select>
      ) : field === "parallelJobs" ? (
        <input
          type="number"
          aria-label={label}
          min={0}
          max={1024}
          value={rust.parallelJobs}
          onChange={(e) =>
            set({
              parallelJobs: Math.max(
                0,
                Math.min(1024, Math.round(Number(e.target.value) || 0)),
              ),
            })
          }
        />
      ) : (
        <input
          type="checkbox"
          aria-label={label}
          checked={!!value}
          onChange={(e) => set({ [field]: e.target.checked })}
        />
      ),
      reset: (d) =>
        d.rust
          ? { ...d, rust: { ...d.rust, [field]: defaultRustSettings[field] } }
          : d,
    };
  };
  const analysis = draft.analysis;
  const analysisItem = (
    field: keyof AnalysisSettings,
    label: string,
    description: string,
  ): Item => {
    const set = (change: Partial<AnalysisSettings>) =>
      analysis && setDraft({ ...draft, analysis: { ...analysis, ...change } });
    return {
      tab: "ide",
      section: "C/C++",
      label,
      description,
      keywords: "analysis lint static clang-tidy clangd checks warnings unused",
      wide: field === "defaultChecks" || field === "warningFlags",
      control: !analysis ? (
        <span className="muted">{analysisError || "Reading…"}</span>
      ) : field === "clangTidyEnabled" ? (
        <input
          type="checkbox"
          aria-label={label}
          checked={analysis.clangTidyEnabled}
          onChange={(e) => set({ clangTidyEnabled: e.target.checked })}
        />
      ) : field === "defaultChecks" || field === "warningFlags" ? (
        <input
          type="text"
          aria-label={label}
          spellCheck={false}
          value={analysis[field] ?? ""}
          onChange={(e) => set({ [field]: e.target.value })}
        />
      ) : field === "maxParallelJobs" ? (
        <input
          type="number"
          aria-label={label}
          min={1}
          max={16}
          value={analysis.maxParallelJobs}
          onChange={(e) =>
            set({
              maxParallelJobs: Math.min(
                16,
                Math.max(1, Math.round(Number(e.target.value) || 1)),
              ),
            })
          }
        />
      ) : (
        <select
          aria-label={label}
          value={analysis.autoAnalysis}
          onChange={(e) =>
            set({
              autoAnalysis: e.target.value as AnalysisSettings["autoAnalysis"],
            })
          }
        >
          <option value="off">Off</option>
          <option value="onSave">The saved file</option>
        </select>
      ),
      reset: (d) =>
        d.analysis
          ? {
              ...d,
              analysis: {
                ...d.analysis,
                [field]: defaultAnalysisSettings[field],
              },
            }
          : d,
    };
  };
  return { analysisItem, rustItem, cmakeItem };
}
