import type { RefObject } from "react";
import { type Command } from "../../components/CommandPalette";
import { type AddMode } from "../../components/Launcher";
import {
  ideProject,
  pluginLimits,
  type FileModule,
} from "../../plugins/registry";
import {
  allPanels,
  isFloating,
  type Action,
  type Panel as PanelNode,
  type Workspace,
} from "../model";
import type { SettingsTab } from "../settingsParts";
import { windowBackend } from "../../services/windows";
import { enabled } from "../../plugins/ide/features";
import {
  attachContainer,
  connectSsh,
  openInContainer,
} from "../../plugins/ide/remote";
import { AGENTS } from "../../plugins/ide/agents";
import { moduleCommands } from "../commands";
import { commands as cmakeCommands } from "../../plugins/ide/build/cmake";
import { cargoCommands } from "../../plugins/ide/build/cargo";
import { commands as testCommands } from "../../plugins/ide/testing/testing";
import { commands as coverageCommands } from "../../plugins/ide/testing/coverage";
import { commands as analysisCommands } from "../../plugins/ide/analysis/analysis";
import { commands as sonarCommands } from "../../plugins/ide/analysis/sonar";
import {
  isDebugging,
  commands as debugCommands,
} from "../../plugins/ide/debug/debug";
import { type PluginDefinition } from "../../plugins/contract";
import { type BoundFile } from "../../plugins/shared/boundFiles";
import { type AgentName } from "../../terminal-core/sessions";
import { type Preferences } from "../../services/preferences";

/** What the palette's commands need from the App. */
interface CommandsContext {
  addable: () => PluginDefinition[];
  /** With `remote`, that folder of a remote target (Dev Containers) as a new IDE. */
  addIde: (mode: AddMode, remote?: string) => Promise<void>;
  bound: { module: FileModule; item: BoundFile } | undefined;
  chooseCppTheme: () => Promise<void>;
  chooseIconTheme: () => Promise<void>;
  chooseTheme: () => Promise<void>;
  close: (ids: string[], keepPages?: boolean) => Promise<void>;
  closeModule: () => Promise<void>;
  create: (
    mode: AddMode,
    plugin?: PluginDefinition,
    newFile?: boolean,
    project?: { root: string | null },
  ) => Promise<void>;
  deleteTemplate: () => Promise<void>;
  dispatch: (action: Action, quiet?: boolean) => boolean;
  editorLine: () => { path: string; line: number } | null;
  focused: PanelNode | undefined;
  groupCommands: () => Command[];
  ide: boolean;
  isGuest: (panel: { tabs: { id: string }[] }) => boolean;
  keyLabel: (id: string) => string;
  newFile: (mode: "tab" | "auto") => void;
  open: (path?: string) => Promise<undefined>;
  openAgent: (agent: AgentName, fresh?: boolean) => void;
  openBound: (module: FileModule, path?: string | null) => Promise<void>;
  openFolderIn: (panelId?: string) => void;
  openLauncher: () => void;
  openTemplate: () => Promise<void>;
  palette: string | null;
  preferences: Preferences;
  preferencesRef: RefObject<Preferences>;
  reloadWindow: () => Promise<void>;
  report: (error: unknown) => void;
  saveFocused: (as: boolean) => void;
  savePreferences: (next: Preferences) => void;
  saveTemplate: () => Promise<void>;
  setAbout: React.Dispatch<React.SetStateAction<boolean>>;
  setSettings: React.Dispatch<React.SetStateAction<SettingsTab | null>>;
  textPanel: (panelId: string) => boolean;
  toggleAgent: (agent: AgentName) => void;
  toggleTerminal: () => void;
  windowAction: (action: "maximize" | "minimize" | "close") => void;
  workspace: Workspace;
  zoomIde: (step: number | null) => void;
}

/** The command palette's commands. */
export function appCommands({
  addable,
  addIde,
  bound,
  chooseCppTheme,
  chooseIconTheme,
  chooseTheme,
  close,
  closeModule,
  create,
  deleteTemplate,
  dispatch,
  editorLine,
  focused,
  groupCommands,
  ide,
  isGuest,
  keyLabel,
  newFile,
  open,
  openAgent,
  openBound,
  openFolderIn,
  openLauncher,
  openTemplate,
  palette,
  preferences,
  preferencesRef,
  reloadWindow,
  report,
  saveFocused,
  savePreferences,
  saveTemplate,
  setAbout,
  setSettings,
  textPanel,
  toggleAgent,
  toggleTerminal,
  windowAction,
  workspace,
  zoomIde,
}: CommandsContext) {
  const inText = !!focused && textPanel(focused.id);
  const ideShown = allPanels(workspace).some((p) =>
    p.tabs.some((t) => t.plugin === ideProject.id),
  );
  const commands: Command[] = [
    {
      id: "launcher",
      label: "Add to Workspace…",
      shortcut: keyLabel("launcher"),
      run: openLauncher,
    },
    ...addable().map((plugin) => ({
      id: `add:${plugin.id}`,
      label: `Add to Workspace: ${plugin.name}`,
      adds: true,
      run: (mode: AddMode = "auto") =>
        void (plugin === ideProject ? addIde(mode) : create(mode, plugin)),
    })),
    {
      id: "new",
      label: "New File",
      shortcut: keyLabel("new"),
      run: () => newFile("tab"),
    },
    {
      id: "open",
      label: "Open File…",
      shortcut: keyLabel("open"),
      run: () => void (bound ? openBound(bound.module) : open()),
    },
    // Without a Text Editor it opens one; beside an IDE, whose folder is its project, it does not.
    ...(inText || !ideShown
      ? [
          {
            id: "open.folder",
            label: "Open Folder…",
            run: () => openFolderIn(inText ? focused.id : undefined),
          },
        ]
      : []),
    {
      id: "save",
      label: "Save",
      shortcut: keyLabel("save"),
      run: () => saveFocused(false),
    },
    {
      id: "save-as",
      label: "Save As…",
      shortcut: keyLabel("save.as"),
      run: () => saveFocused(true),
    },
    {
      id: "close",
      label: "Close Tab",
      shortcut: keyLabel("close"),
      run: () => void (focused?.active && close([focused.active])),
    },
    {
      id: "module.close",
      label: "Close Panel",
      shortcut: keyLabel("module.close"),
      run: () => void closeModule(),
    },
    ...(focused &&
    !pluginLimits()[focused.tabs[0].plugin]?.dock &&
    !isGuest(focused)
      ? [
          isFloating(workspace, focused.id)
            ? {
                id: "panel.dock",
                label: "Dock Panel",
                run: () =>
                  void dispatch({
                    type: "dock",
                    panelId: focused.id,
                    splitId: crypto.randomUUID(),
                  }),
              }
            : {
                id: "panel.float",
                label: "Float Panel",
                run: () =>
                  void dispatch({ type: "float", panelId: focused.id }),
              },
        ]
      : []),
    {
      id: "layout.save",
      label: "Save Layout as Template…",
      run: () => void saveTemplate().catch(report),
    },
    {
      id: "layout.open",
      label: "Open Layout Template…",
      run: () => void openTemplate().catch(report),
    },
    {
      id: "layout.delete",
      label: "Delete Layout Template…",
      run: () => void deleteTemplate().catch(report),
    },
    {
      id: "window.close",
      label: "Close Window",
      shortcut: keyLabel("window.close"),
      run: () => windowAction("close"),
    },
    {
      id: "window.minimize",
      label: "Minimize Window",
      shortcut: keyLabel("window.minimize"),
      run: () => windowAction("minimize"),
    },
    {
      id: "window",
      label: "New Window",
      shortcut: keyLabel("window"),
      run: () => void windowBackend.open().catch(report),
    },
    {
      id: "settings",
      label: "Workspace Settings…",
      shortcut: keyLabel("settings"),
      run: () => setSettings("general"),
    },
    {
      id: "theme",
      label: "Preferences: Color Theme…",
      run: () => void chooseTheme(),
    },
    {
      id: "icon-theme",
      label: "Preferences: File Icon Theme…",
      run: () => void chooseIconTheme(),
    },
    {
      id: "cpp-theme",
      label: "Preferences: C++ Highlight Theme…",
      run: () => void chooseCppTheme(),
    },
    {
      id: "view.top-bar",
      label: "View: Toggle Top Bar",
      run: () =>
        savePreferences({
          ...preferencesRef.current,
          topBar: preferencesRef.current.topBar === false,
        }),
    },
    {
      id: "about",
      label: "Help: About Mozaik",
      run: () => setAbout(true),
    },
    {
      id: "window.reload",
      label: "Developer: Reload Window",
      run: () => void reloadWindow(),
    },
    ...(ide
      ? [
          {
            id: "view.terminal",
            label: "View: Toggle Terminal",
            shortcut: keyLabel("view.terminal"),
            run: toggleTerminal,
          },
          ...groupCommands(),
          ...(enabled("agents")
            ? AGENTS.flatMap((agent) => [
                {
                  id: `agent.${agent.id}`,
                  label: `IDE: Toggle ${agent.name}`,
                  run: () => toggleAgent(agent.id),
                },
                {
                  id: `agent.${agent.id}.new`,
                  label: `IDE: New ${agent.name} Session`,
                  run: () => openAgent(agent.id, true),
                },
              ])
            : []),
          {
            id: "ide.zoom.in",
            label: "IDE: Zoom In",
            shortcut: keyLabel("ide.zoom.in"),
            run: () => zoomIde(1),
          },
          {
            id: "ide.zoom.out",
            label: "IDE: Zoom Out",
            shortcut: keyLabel("ide.zoom.out"),
            run: () => zoomIde(-1),
          },
          {
            id: "ide.zoom.reset",
            label: "IDE: Reset Zoom",
            detail: `${preferences.ideFontSize}px`,
            run: () => zoomIde(null),
          },
        ]
      : []),
    ...(palette !== null ? moduleCommands() : []),
    // A feature turned off in Settings → IDE → Features adds no commands.
    ...(ide && enabled("cmake") ? cmakeCommands() : []),
    ...(ide && enabled("cargo") ? cargoCommands() : []),
    ...(ide && enabled("testing") ? testCommands() : []),
    ...(ide && enabled("coverage") ? coverageCommands() : []),
    ...(ide && enabled("analysis") ? analysisCommands() : []),
    ...(ide && enabled("sonarqube") ? sonarCommands() : []),
    ...(palette !== null && enabled("devContainers")
      ? [
          {
            id: "remote.attach",
            label: "Dev Containers: Attach to Running Container…",
            run: () =>
              void attachContainer().then((root) =>
                root ? addIde("auto", root) : undefined,
              ),
          },
          ...(ide
            ? [false, true].map((rebuild) => ({
                id: rebuild ? "remote.rebuild" : "remote.open",
                label: rebuild
                  ? "Dev Containers: Rebuild and Open Folder in Container"
                  : "Dev Containers: Open Folder in Container",
                run: () =>
                  void openInContainer(rebuild).then((root) =>
                    root ? addIde("auto", root) : undefined,
                  ),
              }))
            : []),
        ]
      : []),
    ...(palette !== null && enabled("remoteSsh")
      ? [
          {
            id: "remote.ssh",
            label: "Remote-SSH: Connect to Host…",
            run: () =>
              void connectSsh().then((root) =>
                root ? addIde("auto", root) : undefined,
              ),
          },
        ]
      : []),
    ...((ide && enabled("debugging")) || (palette !== null && isDebugging())
      ? debugCommands(editorLine())
      : []),
  ];
  return commands;
}
