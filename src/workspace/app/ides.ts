import type { RefObject } from "react";
import { type AddMode } from "../../components/Launcher";
import {
  allPanels,
  isFloating,
  type Node,
  parentOf,
  contains,
  panels,
  type Panel as PanelNode,
  type Action,
  type Workspace,
} from "../model";
import {
  ideProject,
  registry,
  textEditor,
  codeEditor,
  ideStatus,
  idePanel,
  ideAgent,
} from "../../plugins/registry";
import { ideBackend } from "../../services/ide";
import { baseName } from "../../lib/paths";
import { windowBackend } from "../../services/windows";
import { type PluginDefinition } from "../../plugins/contract";
import { MAX_IDES, type PickOptions, type OpenAction } from "./parts";
import {
  createStatus,
  getPanel,
  statusProject,
} from "../../plugins/ide/panels";
import { markEmptyArea, type PickItem } from "../../plugins/ide/editor/editors";
import { abandon } from "../../plugins/ide/remote";
import {
  openFolder,
  allProjects,
  getProject,
} from "../../plugins/ide/project/projects";
import { agentProject } from "../../plugins/ide/agents";
import { hasDocument, getDocument, dirty } from "../../documents/documents";

/** What the IDEs need from the App. */
interface IdesContext {
  addTab: (panelId: string, make?: () => string) => void;
  browseFolder: (
    title: string,
    options?: { files?: boolean; start?: string | null },
  ) => Promise<string | null>;
  choose: (
    title: string,
    items: PickItem[],
    options?: PickOptions,
  ) => Promise<string | null>;
  codePanel: (project?: string | null) => PanelNode | undefined;
  create: (
    mode: AddMode,
    plugin?: PluginDefinition,
    newFile?: boolean,
    project?: { root: string | null },
  ) => Promise<void>;
  dispatch: (action: Action, quiet?: boolean) => boolean;
  hasIde: () => boolean;
  ideCount: () => number;
  ideOpen: () => boolean;
  openAt: (target: string, action: Omit<OpenAction, "type">) => boolean;
  openIdePanel: (
    project: string,
    code?: PanelNode | null,
  ) => `${string}-${string}-${string}-${string}-${string}` | null;
  panelWith: (tabId: string) => PanelNode | undefined;
  pluginOf: (id: string) => PluginDefinition;
  report: (error: unknown) => void;
  sidebarRatio: (panelId: string) => number;
  state: RefObject<Workspace>;
}

/** IDEs of the window: adding one, opening a project, and which panels belong to it. */
export function createIdes({
  addTab,
  browseFolder,
  choose,
  codePanel,
  create,
  dispatch,
  hasIde,
  ideCount,
  ideOpen,
  openAt,
  openIdePanel,
  panelWith,
  pluginOf,
  report,
  sidebarRatio,
  state,
}: IdesContext) {
  /**
   * Add to Workspace: IDE in the palette: Empty Project, then the folders opened last
   * (newest first), so a project opens in one step.
   */
  async function addIde(mode: AddMode, remote?: string) {
    if (remote !== undefined) return addRemoteIde(remote);
    // Ctrl+Shift+Enter in a window that is already in use, past the IDE limit too: the
    // chosen project opens in a new window of its own.
    if (mode === "window" && allPanels(state.current).length)
      return void ideInNewWindow().catch(report);
    const refused = refusal(ideProject);
    if (refused) return report(refused);
    const recents = await ideBackend.recents().catch(() => [] as string[]);
    const EMPTY = "<empty>"; // never a folder: those are absolute paths
    const BROWSE = "<browse>";
    const choice = await choose("Open Project", [
      { id: BROWSE, label: "Browse…", detail: "type or browse to a folder" },
      { id: EMPTY, label: "Empty Project", detail: "an IDE without a folder" },
      ...recents.map((root) => ({
        id: root,
        label: baseName(root),
        detail: root,
      })),
    ]);
    if (choice === null) return;
    const root =
      choice === BROWSE
        ? await browseFolder("Open Project")
        : choice === EMPTY
          ? null
          : choice;
    if (choice === BROWSE && !root) return;
    // The window may have filled while the folder was typed.
    const late = refusal(ideProject);
    if (late) return report(late);
    await create(mode, ideProject, false, { root });
  }
  /** A folder on a remote target (Dev Containers) as a new IDE of this window. */
  async function addRemoteIde(root: string) {
    const refused = refusal(ideProject);
    if (refused) {
      abandon(root);
      return report(refused);
    }
    try {
      await create("auto", ideProject, false, { root });
    } catch (error) {
      abandon(root);
      report(error);
    }
  }
  /** Add to Workspace: IDE in a new window: a folder, then the window with its IDE. */
  async function ideInNewWindow() {
    const recents = await ideBackend.recents().catch(() => [] as string[]);
    const PICK = "<pick>"; // never a folder: those are absolute paths
    const choice = await choose("Open Project in New Window", [
      { id: PICK, label: "Browse…", detail: "type or browse to a folder" },
      ...recents.map((root) => ({
        id: root,
        label: baseName(root),
        detail: root,
      })),
    ]);
    if (choice === null) return;
    const root =
      choice === PICK
        ? await browseFolder("Open Project in New Window")
        : choice;
    if (root) await windowBackend.open(root);
  }
  /**
   * An IDE keeps its window to itself, so its parts stay one whole: another module is added
   * in a new window, and it does not join other modules.
   */
  function refusal(plugin: PluginDefinition) {
    if (plugin === ideProject)
      return !hasIde() && allPanels(state.current).length
        ? "The IDE takes a window of its own. Close the other panels here, or open a new window (Ctrl+Alt+N)."
        : ideCount() >= MAX_IDES
          ? `A window holds at most ${MAX_IDES} IDEs. Open a new window (Ctrl+Alt+N) for another.`
          : null;
    return hasIde()
      ? `The IDE takes this window to itself. Open ${plugin.name} in a new window with Ctrl+Shift+Enter.`
      : null;
  }
  /** What the launcher and palette offer; beside an IDE the others open only in a new window. */
  function addable() {
    return [...registry.values()].filter((p) => p.listed !== false);
  }
  /** Ctrl+N: a new file where files go in this window. */
  function newFile(mode: "tab" | "auto") {
    const code = ideOpen() ? codePanel() : null;
    if (!code) return void create(mode, textEditor, true);
    if (mode === "tab") return addTab(code.id);
    const id = codeEditor.create();
    if (
      !openAt(code.id, {
        tab: { id, plugin: codeEditor.id },
        panelId: crypto.randomUUID(),
        splitId: crypto.randomUUID(),
        mode: "auto",
        group: true,
      })
    ) {
      codeEditor.dispose(id);
      report("There is no room to split this panel");
    }
  }
  /**
   * The IDE opens as a whole around its sidebar: a status bar under all of it, an empty
   * code editor and the bottom panel under that. Parts without room are left out.
   */
  function openIde(project: string, root: string | null = null, empty = false) {
    const sidebar = () => panelWith(project)!.id;
    const ids = () => ({
      panelId: crypto.randomUUID(),
      splitId: crypto.randomUUID(),
    });
    const status = createStatus(project);
    if (
      !openAt(sidebar(), {
        tab: { id: status, plugin: ideStatus.id },
        ...ids(),
        mode: "y",
        ratio: 0.95,
      })
    )
      ideStatus.dispose(status);
    const code = codeEditor.create();
    markEmptyArea(code);
    if (
      openAt(sidebar(), {
        tab: { id: code, plugin: codeEditor.id },
        ...ids(),
        mode: "x",
        ratio: sidebarRatio(sidebar()),
      })
    )
      openIdePanel(project, panelWith(code) ?? null);
    else {
      codeEditor.dispose(code);
      openIdePanel(project, null);
    }
    dispatch({ type: "activate", panelId: sidebar() });
    // A window opened for a folder shows it; the first IDE of a window otherwise continues
    // with the folder opened last, unless Empty Project was chosen.
    if (root) void openFolder(project, root).catch(report);
    else if (!empty && allProjects().length === 1)
      void ideBackend
        .recent()
        .catch(() => null)
        .then((root) => {
          if (root && getProject(project)?.root === null)
            return openFolder(project, root);
        })
        .catch(report);
  }
  /** The open tabs of one project's IDE: sidebar, bottom panel and status bar. */
  function ideTabs(project: string) {
    return allPanels(state.current)
      .flatMap((p) => p.tabs)
      .filter(
        (t) =>
          t.id === project ||
          (t.plugin === idePanel.id && getPanel(t.id)?.project === project) ||
          (t.plugin === ideStatus.id && statusProject(t.id) === project) ||
          (t.plugin === ideAgent.id && agentProject(t.id) === project),
      )
      .map((t) => t.id);
  }
  /**
   * The tiled panels of one IDE's part of the window: the largest part of the layout around
   * its sidebar that holds no other IDE's sidebar.
   */
  function ideRegion(project: string) {
    const root = state.current.root;
    const sidebar = panelWith(project);
    if (!root || !sidebar || isFloating(state.current, sidebar.id)) return [];
    const others = allPanels(state.current)
      .filter(
        (p) =>
          p.id !== sidebar.id && p.tabs.some((t) => t.plugin === ideProject.id),
      )
      .map((p) => p.id);
    let node: Node = sidebar;
    for (;;) {
      const parent = parentOf(root, node.id);
      if (!parent || others.some((id) => contains(parent, id))) break;
      node = parent;
    }
    return panels(node).map((p) => p.id);
  }
  /** The project whose IDE part a tab is, if it is one. */
  function ideOf(id: string) {
    const plugin = pluginOf(id);
    return plugin === ideProject
      ? id
      : plugin === idePanel
        ? getPanel(id)?.project || null
        : plugin === ideStatus
          ? statusProject(id) || null
          : null;
  }
  /** The empty code editor an IDE opens with, still untouched. */
  function blank(id: string) {
    if (!hasDocument(id)) return false;
    const doc = getDocument(id);
    return !doc.path && !doc.text && !dirty(doc);
  }
  return {
    ideOf,
    addable,
    addIde,
    newFile,
    refusal,
    openIde,
    ideRegion,
    blank,
    ideTabs,
  };
}
