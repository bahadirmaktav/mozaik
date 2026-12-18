import { useState } from "react";
import { Dialog } from "../../../components/Dialog";
import { type ProjectSettings } from "../../../services/ide";
import { defaultCMake } from "../../../services/cmake";
import { defaultCargo } from "../../../services/rust";
import { isCargo } from "../build/cargo";
import { targetLabel } from "../build/cargoModel";
import { refresh as refreshCMake } from "../build/cmake";
import { message } from "../editor/editors";
import { restart } from "../editor/lsp";
import { saveSettings, type Project as ProjectState } from "./projects";

export function SettingsDialog({
  project,
  onClose,
}: {
  project: ProjectState;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState<ProjectSettings>(project.settings);
  const [exclude, setExclude] = useState(project.settings.exclude.join("\n"));
  const cmake = { ...defaultCMake, ...project.settings.cmake };
  const target = cmake.runTarget;
  const [source, setSource] = useState(cmake.sourceDirectory);
  const [args, setArgs] = useState(
    (target && cmake.launch[target]?.args.join("\n")) || "",
  );
  const [cwd, setCwd] = useState((target && cmake.launch[target]?.cwd) || "");
  const cargo = { ...defaultCargo, ...project.settings.cargo };
  const cargoTarget = cargo.runTarget;
  const [cargoArgs, setCargoArgs] = useState(
    (cargoTarget && cargo.launch[cargoTarget]?.args.join("\n")) || "",
  );
  const [cargoCwd, setCargoCwd] = useState(
    (cargoTarget && cargo.launch[cargoTarget]?.cwd) || "",
  );
  const [error, setError] = useState("");
  return (
    <Dialog title="Project settings" onCancel={onClose}>
      <form
        className="project-settings"
        onSubmit={(event) => {
          event.preventDefault();
          const launch = { ...cmake.launch };
          if (target) {
            const list = args.split("\n").filter((a) => a.trim());
            if (list.length || cwd.trim())
              launch[target] = { args: list, cwd: cwd.trim() };
            else delete launch[target];
          }
          const cargoLaunch = { ...cargo.launch };
          if (cargoTarget) {
            const list = cargoArgs.split("\n").filter((a) => a.trim());
            if (list.length || cargoCwd.trim())
              cargoLaunch[cargoTarget] = { args: list, cwd: cargoCwd.trim() };
            else delete cargoLaunch[cargoTarget];
          }
          const next = {
            ...settings,
            exclude: exclude
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean),
            cmake: { ...cmake, sourceDirectory: source.trim(), launch },
            cargo: { ...cargo, launch: cargoLaunch },
          };
          void saveSettings(project.id, next)
            .then(() => {
              if (source.trim() !== cmake.sourceDirectory) {
                void refreshCMake(project.id);
                restart(project.root!, "clangd");
              }
              onClose();
            })
            .catch((e) => setError(message(e)));
        }}
      >
        <p className="muted" title={project.root!}>
          {project.root}
        </p>
        <label>
          <input
            type="checkbox"
            checked={settings.formatOnSave}
            onChange={(e) =>
              setSettings({ ...settings, formatOnSave: e.target.checked })
            }
          />{" "}
          Format on save (with the language server)
        </label>
        <label>
          Tab size{" "}
          <input
            type="number"
            min={1}
            max={16}
            aria-label="Tab size"
            value={settings.tabSize}
            onChange={(e) =>
              setSettings({ ...settings, tabSize: Number(e.target.value) || 4 })
            }
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.insertSpaces}
            onChange={(e) =>
              setSettings({ ...settings, insertSpaces: e.target.checked })
            }
          />{" "}
          Indent with spaces
        </label>
        <label className="project-exclude">
          Exclude from quick open and search (one pattern per line, .gitignore
          syntax)
          <textarea
            aria-label="Exclude patterns"
            rows={4}
            value={exclude}
            onChange={(e) => setExclude(e.target.value)}
          />
        </label>
        <fieldset>
          <legend>CMake</legend>
          <label className="project-exclude">
            Source folder (with the top CMakeLists.txt; empty is the project)
            <input
              aria-label="CMake source folder"
              placeholder="."
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          {target ? (
            <>
              <label className="project-exclude">
                Run arguments for {target} (one per line)
                <textarea
                  aria-label="Run arguments"
                  rows={3}
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                />
              </label>
              <label className="project-exclude">
                Working folder (relative to the source folder; empty is the
                program's folder)
                <input
                  aria-label="Working folder"
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                />
              </label>
            </>
          ) : (
            <p className="muted">
              Choose a run target to give it arguments and a working folder.
            </p>
          )}
        </fieldset>
        {isCargo(project.id) && (
          <fieldset>
            <legend>Cargo</legend>
            {cargoTarget ? (
              <>
                <label className="project-exclude">
                  Run arguments for {targetLabel(cargoTarget)} (one per line)
                  <textarea
                    aria-label="Cargo run arguments"
                    rows={3}
                    value={cargoArgs}
                    onChange={(e) => setCargoArgs(e.target.value)}
                  />
                </label>
                <label className="project-exclude">
                  Working folder (relative to the project; empty is the project)
                  <input
                    aria-label="Cargo working folder"
                    value={cargoCwd}
                    onChange={(e) => setCargoCwd(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <p className="muted">
                Choose a Cargo run target to give it arguments and a working
                folder.
              </p>
            )}
          </fieldset>
        )}
        <fieldset>
          <legend>Language server</legend>
          <p className="muted">
            clangd, rust-analyzer, CMake and Cargo programs are chosen in
            Workspace Settings → IDE.
          </p>
          <div className="dialog-actions">
            <button type="button" onClick={() => restart(project.root!)}>
              Restart servers
            </button>
          </div>
        </fieldset>
        {error && (
          <p className="settings-warning" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button>Save</button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
