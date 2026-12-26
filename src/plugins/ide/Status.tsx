import { useEffect } from "react";
import type { ViewProps } from "../contract";
import {
  build,
  cancel,
  choices,
  configure,
  loadKits,
  refresh,
  run,
  selectBuildPreset,
  selectBuildTarget,
  selectConfigurePreset,
  selectKit,
  selectRunTarget,
  selectVariant,
  useCMake,
  useCMakeStore,
  variantOf,
} from "./build/cmake";
import {
  allProblems,
  current,
  host,
  useCursor,
  useEditors,
} from "./editor/editors";
import {
  BranchIcon,
  BuildIcon,
  GearIcon,
  KitIcon,
  PackageIcon,
  PresetIcon,
} from "../../components/Icons";
import {
  endingLabel,
  endingTitle,
  getDocument,
  useDocuments,
} from "../../documents/documents";
import { startDebugging, stopDebugging, useDebug } from "./debug/debug";
import { useStatus } from "./panels";
import { dismissMessage, useLatestMessage } from "./channels";
import { isRemote, within } from "../../lib/paths";
import { useProject } from "./project/projects";
import { cancelAnalysis, useAnalysis } from "./analysis/analysis";
import { useFeatures } from "./features";
import { pickEncoding } from "../shared/encoding";
import { encodingLabel } from "../../documents/encodings";
import {
  buildCargo,
  cancelCargo,
  cargoChoices,
  profileOf,
  refreshCargo,
  runCargo,
  selectBuildTarget as selectCargoBuildTarget,
  selectProfile,
  selectRunTarget as selectCargoRunTarget,
  useCargo,
} from "./build/cargo";
import { targetLabel } from "./build/cargoModel";
import { systemOf } from "./build/buildSystem";

const STEPS = {
  configure: "Configuring",
  reconfigure: "Configuring",
  build: "Building",
  clean: "Cleaning",
  cleanRebuild: "Building",
};

/**
 * The IDE's status bar: Git branch, CMake choices and actions, messages, the code file's
 * line ending and encoding, problem counts.
 */
export default function Status({ instanceId }: ViewProps) {
  const project = useProject(useStatus(instanceId) ?? "");
  useEditors();
  useDocuments();
  const root = project?.root ?? null;
  const code = current();
  const doc = code ? getDocument(code) : null;
  const cursor = useCursor(code);
  const latest = useLatestMessage();
  const on = useFeatures();
  let errors = 0,
    warnings = 0;
  for (const { path, items } of allProblems())
    if (!root || within(root, path))
      for (const d of items) {
        if (d.severity === 1) errors++;
        else if (d.severity === 2) warnings++;
      }
  return (
    <div className="ide-status" role="status">
      {project?.git && on("sourceControl") && (
        <span
          className="ide-status-branch"
          title={`Git branch: ${project.git.branch}`}
        >
          <BranchIcon />
          <Label text={project.git.branch} />
        </span>
      )}
      {project && root && on("cmake") && (
        <CMakeStatus
          id={project.id}
          root={root}
          source={project.settings.cmake?.sourceDirectory ?? ""}
        />
      )}
      {project && root && on("cargo") && (
        <CargoStatus id={project.id} root={root} />
      )}
      {project && root && on("analysis") && (
        <AnalysisStatus id={project.id} root={root} />
      )}
      {latest && (
        <button
          type="button"
          className="ide-status-message"
          title={`${latest} (Output → IDE)`}
          onClick={() => {
            dismissMessage();
            host().showPanel(root, "output", "IDE");
          }}
        >
          ⓘ {latest}
        </button>
      )}
      {doc && cursor && (
        <span className="ide-status-cursor" title="Line and column">
          Ln {cursor.line}, Col {cursor.column}
        </span>
      )}
      {doc && (
        <span
          className="ide-status-file"
          title={
            endingTitle(doc) ?? "Line ending and encoding of the code file"
          }
        >
          {endingLabel(doc)}
        </span>
      )}
      {doc && (
        <button
          type="button"
          className="ide-status-encoding"
          title="Select Encoding"
          aria-label={`Encoding: ${encodingLabel(doc)}. Select Encoding`}
          onClick={() => void pickEncoding(doc.id, (e) => host().report(e))}
        >
          {encodingLabel(doc)}
        </button>
      )}
      <button
        type="button"
        className="ide-status-problems"
        onClick={() => host().showProblems(root)}
        aria-label={`Problems: ${errors} errors, ${warnings} warnings`}
      >
        ⊗ {errors} ⚠ {warnings}
      </button>
    </div>
  );
}

/** The latest clang-tidy run: progress with Cancel, then whether its findings are current. */
function AnalysisStatus({ id, root }: { id: string; root: string }) {
  const state = useAnalysis(id);
  if (!state?.status) return null;
  if (state.status === "running")
    return (
      <span className="ide-status-analysis" aria-label="Analysis">
        <span className="ide-status-task">
          clang-tidy {state.done}/{state.total || "…"}
        </span>
        <button
          type="button"
          title="Analysis: Cancel"
          aria-label="Cancel analysis"
          onClick={() => cancelAnalysis(id)}
        >
          ✕
        </button>
      </span>
    );
  const stale = allProblems().some(
    ({ path, items }) =>
      within(root, path) &&
      items.some((d) => d.source === "clang-tidy-cli" && d.stale),
  );
  const text =
    state.status === "failed"
      ? "clang-tidy failed"
      : state.status === "cancelled"
        ? "clang-tidy cancelled"
        : stale
          ? "clang-tidy: stale"
          : "clang-tidy: current";
  return (
    <button
      type="button"
      className={`ide-status-analysis ${state.status}${stale ? " stale" : ""}`}
      title={
        state.error ??
        (stale
          ? "Files or the build folder changed since the last analysis (Output → Analysis)"
          : "The last analysis (Output → Analysis)")
      }
      onClick={() => host().showPanel(root, "output", "Analysis")}
    >
      {text}
    </button>
  );
}

const CARGO_STEPS = {
  build: "Building",
  check: "Checking",
  clippy: "Running Clippy",
  clean: "Cleaning",
};
/** Cargo's choices and actions, as CMake's: profile, build, targets, run and debug. */
function CargoStatus({ id, root }: { id: string; root: string }) {
  const { cargo, task } = useCargo(id);
  const debug = useDebug();
  const on = useFeatures();
  useEffect(() => {
    void refreshCargo(id);
  }, [id, root]);
  if (!cargo) return null;
  const act = (work: () => Promise<unknown>) => () =>
    void work().catch((e) => host().report(e));
  const choices = cargoChoices(id);
  const profile = profileOf(choices);
  // A folder with a CMakeLists.txt too debugs with CMake's button.
  const debugs = on("debugging") && systemOf(id) === "cargo";
  return (
    <div className="ide-status-cargo" aria-label="Cargo">
      <button
        type="button"
        title={`Cargo: Select Profile (${profile})`}
        onClick={act(() => selectProfile(id))}
      >
        <PackageIcon />
        <Label text={profile} />
      </button>
      {task ? (
        <>
          <span className="ide-status-task">{CARGO_STEPS[task.step]}…</span>
          <button
            type="button"
            title="Cargo: Cancel"
            aria-label="Cancel Cargo task"
            onClick={() => cancelCargo(id)}
          >
            ✕
          </button>
        </>
      ) : (
        <button
          type="button"
          title="Cargo: Build"
          onClick={act(() => buildCargo(id))}
        >
          <BuildIcon />
          Build
        </button>
      )}
      <button
        type="button"
        title={`Cargo: Select Build Target (${choices.buildTarget ? targetLabel(choices.buildTarget) : "default"})`}
        onClick={act(() => selectCargoBuildTarget(id))}
      >
        <Label
          text={`[${choices.buildTarget ? targetLabel(choices.buildTarget) : "default"}]`}
        />
      </button>
      <button
        type="button"
        title="Cargo: Run"
        aria-label="Run"
        disabled={!!task}
        onClick={act(() => runCargo(id))}
      >
        ▶
      </button>
      {!debugs ? null : debug.session?.project === id ? (
        <button
          type="button"
          className="ide-status-debugging"
          title="Debug: Stop"
          aria-label="Stop debugging"
          onClick={act(stopDebugging)}
        >
          ■ {debug.session.state === "stopped" ? "Paused" : "Debugging"}
        </button>
      ) : (
        <button
          type="button"
          title="Debug: Start Debugging (builds the run target first)"
          aria-label="Start Debugging"
          disabled={!!task || !!debug.session || debug.phase !== "idle"}
          onClick={act(() => startDebugging(id))}
        >
          ⛭
        </button>
      )}
      <button
        type="button"
        title={`Cargo: Select Run Target (${choices.runTarget ? targetLabel(choices.runTarget) : "no target"})`}
        onClick={act(() => selectCargoRunTarget(id))}
      >
        <Label
          text={`[${choices.runTarget ? targetLabel(choices.runTarget) : "no target"}]`}
        />
      </button>
    </div>
  );
}

/** A choice's text, cut with an ellipsis when the bar is narrow (its title has it whole). */
function Label({ text }: { text: string }) {
  return <span className="ide-status-label">{text}</span>;
}

function CMakeStatus({
  id,
  root,
  source,
}: {
  id: string;
  root: string;
  source: string;
}) {
  const { info, task } = useCMake(id);
  const debug = useDebug();
  const on = useFeatures();
  const { kits } = useCMakeStore();
  useEffect(() => {
    void refresh(id);
  }, [id, root, source]);
  const cmake = choices(id);
  useEffect(() => {
    if (info?.cmake && !info.presets && cmake.kit)
      void loadKits().catch(() => {});
  }, [info?.cmake, info?.presets, cmake.kit]);
  if (!info?.cmake) return null;
  const act = (work: () => Promise<unknown>) => () =>
    void work().catch((e) => host().report(e));
  const kit =
    cmake.kit === "unspecified"
      ? "[Unspecified]"
      : cmake.kit
        ? (kits?.find((k) => k.id === cmake.kit)?.name ?? "Unknown kit")
        : "No kit";
  const preset =
    info.configurePresets.find((p) => p.name === cmake.configurePreset) ??
    info.configurePresets[0];
  const buildPreset = info.buildPresets.find(
    (p) => p.name === cmake.buildPreset,
  );
  return (
    <div className="ide-status-cmake" aria-label="CMake">
      {info.presets ? (
        <>
          <button
            type="button"
            title={`CMake: Select Configure Preset (${preset?.display ?? "No preset"})`}
            onClick={act(() => selectConfigurePreset(id))}
          >
            <PresetIcon />
            <Label text={preset?.display ?? "No preset"} />
          </button>
          {info.buildPresets.length > 0 && (
            <button
              type="button"
              title={`CMake: Select Build Preset (${buildPreset?.display ?? "[Default]"})`}
              onClick={act(() => selectBuildPreset(id))}
            >
              <PackageIcon />
              <Label text={buildPreset?.display ?? "[Default]"} />
            </button>
          )}
        </>
      ) : (
        <>
          {/* A remote project builds with its target's compiler: local kits do not apply. */}
          {!isRemote(info.source) && (
            <button
              type="button"
              title={`CMake: Select Kit (${kit})`}
              onClick={act(() => selectKit(id))}
            >
              <KitIcon />
              <Label text={kit} />
            </button>
          )}
          <button
            type="button"
            title={`CMake: Select Variant (${variantOf(cmake)})`}
            onClick={act(() => selectVariant(id))}
          >
            <Label text={variantOf(cmake)} />
          </button>
        </>
      )}
      {task ? (
        <>
          <span className="ide-status-task">{STEPS[task.step]}…</span>
          <button
            type="button"
            title="CMake: Cancel"
            aria-label="Cancel CMake task"
            onClick={() => cancel(id)}
          >
            ✕
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            title="CMake: Configure"
            onClick={act(() => configure(id))}
          >
            <GearIcon />
            Configure
          </button>
          <button
            type="button"
            title="CMake: Build"
            onClick={act(() => build(id))}
          >
            <BuildIcon />
            Build
          </button>
        </>
      )}
      <button
        type="button"
        title={`CMake: Select Build Target (${cmake.buildTarget ?? "all"})`}
        onClick={act(() => selectBuildTarget(id))}
      >
        <Label text={`[${cmake.buildTarget ?? "all"}]`} />
      </button>
      <button
        type="button"
        title="CMake: Run"
        aria-label="Run"
        disabled={!!task}
        onClick={act(() => run(id))}
      >
        ▶
      </button>
      {!on("debugging") ? null : debug.session?.project === id ? (
        <button
          type="button"
          className="ide-status-debugging"
          title="Debug: Stop"
          aria-label="Stop debugging"
          onClick={act(stopDebugging)}
        >
          ■ {debug.session.state === "stopped" ? "Paused" : "Debugging"}
        </button>
      ) : (
        <button
          type="button"
          title="Debug: Start Debugging (builds the run target first)"
          aria-label="Start Debugging"
          disabled={!!task || !!debug.session || debug.phase !== "idle"}
          onClick={act(() => startDebugging(id))}
        >
          ⛭
        </button>
      )}
      <button
        type="button"
        title={`CMake: Select Run Target (${cmake.runTarget ?? "no target"})`}
        onClick={act(() => selectRunTarget(id))}
      >
        <Label text={`[${cmake.runTarget ?? "no target"}]`} />
      </button>
    </div>
  );
}
