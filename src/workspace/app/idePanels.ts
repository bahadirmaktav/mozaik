import type { RefObject } from "react";
import { type AgentName } from "../../terminal-core/sessions";
import {
  getProject,
  projectFor,
  setView,
} from "../../plugins/ide/project/projects";
import {
  ensureAgentPanel,
  agentPanelOf,
  addAgentSession,
  showAgent,
  sessionsOf,
  rememberCodeShare,
} from "../../plugins/ide/agents";
import {
  ideAgent,
  idePanel,
  pluginLimits,
  codeEditor,
  ideProject,
  type FileModule,
} from "../../plugins/registry";
import {
  parentOf,
  allPanels,
  geometry,
  type Panel as PanelNode,
  type Action,
  type Workspace,
} from "../model";
import {
  getPanel,
  createPanel,
  type PanelView,
  newTerminal,
  showView,
} from "../../plugins/ide/panels";
import { type OpenAction } from "./parts";
import { type PluginDefinition } from "../../plugins/contract";
import {
  hasDocument,
  getDocument,
  type Document,
} from "../../documents/documents";
import { viewDocument } from "../../plugins/ide/editor/codeViews";
import {
  preferView,
  current as currentCode,
} from "../../plugins/ide/editor/editors";
import { type ChannelName } from "../../plugins/ide/channels";
import { enabled } from "../../plugins/ide/features";
import { type Modifier } from "../shortcuts";
import { type BoundFile } from "../../plugins/shared/boundFiles";

/** What the IDE's panels need from the App. */
interface IdePanelsContext {
  attach: (
    id: string,
    mode: "auto" | "tab" | "float",
    plugin?: PluginDefinition,
  ) => boolean;
  blank: (id: string) => boolean;
  codeGroups: () => PanelNode[];
  codePanel: (project?: string | null) => PanelNode | undefined;
  currentProject: () => string | null;
  dispatch: (action: Action, quiet?: boolean) => boolean;
  isCodeTab: (plugin: string) => boolean;
  latest: RefObject<{
    bounds: { x: number; y: number; width: number; height: number };
    modifier: Modifier;
    active: Document | undefined;
    bound: { module: FileModule; item: BoundFile } | undefined;
    tab: string | undefined;
  }>;
  panelWith: (tabId: string) => PanelNode | undefined;
  report: (error: unknown) => void;
  state: RefObject<Workspace>;
}

/** The panels around the code: coding agents, the bottom panel, the sidebar and their places. */
export function createIdePanels({
  attach,
  blank,
  codeGroups,
  codePanel,
  currentProject,
  dispatch,
  isCodeTab,
  latest,
  panelWith,
  report,
  state,
}: IdePanelsContext) {
  /**
   * The Claude Code and Codex buttons and commands, as VS Code's extensions: a project has one
   * agents panel, in the layout only while it is shown. Opening it shows the agent's last
   * session, or starts one in the project's folder; `fresh` always starts one.
   */
  function openAgent(agent: AgentName, fresh = false) {
    const project = currentProject();
    const root = project && getProject(project)?.root;
    if (!project || !root)
      return report("Open a folder in the IDE to run a coding agent there");
    const id = ensureAgentPanel(project, root);
    const shown = panelWith(id);
    if (shown) dispatch({ type: "activate", panelId: shown.id });
    else {
      const beside = codeGroups().pop() ?? idePanelOf(project)?.panel;
      const remembered = agentPanelOf(project)?.codeShare;
      const opens = (ratio: number) =>
        openAt(beside!.id, {
          tab: { id, plugin: ideAgent.id },
          panelId: crypto.randomUUID(),
          splitId: crypto.randomUUID(),
          mode: "x",
          ratio,
        });
      if (!beside || !((remembered && opens(remembered)) || opens(0.6)))
        return report("There is no room beside the code for a coding agent");
    }
    if (fresh) addAgentSession(id, agent);
    else showAgent(id, agent);
  }
  function currentAgents() {
    const project = currentProject();
    return project ? agentPanelOf(project) : null;
  }
  /** While the panel is shown, the icons are on it instead of on the code panels. */
  function agentsShown() {
    const known = currentAgents();
    return !!known && !!panelWith(known.id);
  }
  function agentSessions(agent: AgentName) {
    const known = currentAgents();
    return known ? sessionsOf(known, agent).length : 0;
  }
  /** A command's toggle: the agent shown minimizes the panel, any other opens. */
  function toggleAgent(agent: AgentName) {
    const known = currentAgents();
    if (
      known &&
      panelWith(known.id) &&
      known.agent === agent &&
      sessionsOf(known, agent).length
    )
      hideAgents(known.id);
    else openAgent(agent);
  }
  /** Takes the panel out of the layout, without ending its sessions, and keeps its width. */
  function hideAgents(id: string) {
    const panel = panelWith(id);
    if (!panel) return;
    const split = parentOf(state.current.root, panel.id);
    if (split)
      rememberCodeShare(
        id,
        split.second.id === panel.id ? split.ratio : 1 - split.ratio,
      );
    dispatch({ type: "close", tabId: id });
    const editor = codePanel();
    if (editor) dispatch({ type: "activate", panelId: editor.id });
  }
  /** A visible IDE bottom panel: the project's, else (without one) any. */
  function idePanelOf(project: string | null) {
    for (const panel of allPanels(state.current))
      for (const tab of panel.tabs)
        if (
          tab.plugin === idePanel.id &&
          (!project || getPanel(tab.id)?.project === project)
        )
          return { panel, tab: tab.id };
    return null;
  }
  /** Keeps a project sidebar narrow, as in most code editors. */
  function sidebarRatio(panelId: string) {
    const width = geometry(
      state.current.root,
      latest.current.bounds,
      pluginLimits(),
    ).get(panelId)?.width;
    return width ? Math.min(0.5, Math.max(0.12, 320 / width)) : 0.5;
  }
  function openAt(target: string, action: Omit<OpenAction, "type">) {
    dispatch({ type: "activate", panelId: target });
    return dispatch({ type: "open", ...action }, true);
  }
  /**
   * Opens a project's bottom panel under the code editors, or beside the sidebar while no
   * code is open. It never spans the sidebar.
   */
  function openIdePanel(
    project: string,
    code: PanelNode | null = codePanel() ?? null,
  ) {
    const id = createPanel(project);
    const tab = { id, plugin: idePanel.id };
    const ids = { panelId: crypto.randomUUID(), splitId: crypto.randomUUID() };
    const sidebar = panelWith(project);
    // A sidebar sharing its panel with other tools may need more than the narrow share.
    const opened = code
      ? openAt(code.id, { tab, ...ids, mode: "y", ratio: 0.7 })
      : sidebar
        ? openAt(sidebar.id, {
            tab,
            ...ids,
            mode: "x",
            ratio: sidebarRatio(sidebar.id),
          }) || openAt(sidebar.id, { tab, ...ids, mode: "auto" })
        : dispatch({ type: "open", tab, ...ids, mode: "auto" }, true);
    if (!opened) {
      idePanel.dispose(id);
      return null;
    }
    return id;
  }
  /**
   * Where the IDE puts a tab: the panel of the last focused code editor, beside it with
   * `side`, else above the project's bottom panel, else right of the project sidebar.
   */
  function place(
    id: string,
    plugin: PluginDefinition,
    side = false,
    file: string | null = null,
  ) {
    const path =
      file ??
      (plugin === codeEditor && hasDocument(id) ? getDocument(id).path : null);
    // With two IDEs a file goes to the code editors of the IDE whose project holds it.
    const project = (path && projectFor(path)?.id) || null;
    const code = codePanel(project);
    // A file split into views shows in the group in use if one of them is there.
    const here = code?.tabs.find((t) => viewDocument(t.id) === id);
    if (code && here) {
      dispatch({ type: "activate", panelId: code.id, tabId: here.id });
      preferView(here.id);
      return true;
    }
    if (panelWith(id)) return attach(id, "tab", plugin);
    const tab = { id, plugin: plugin.id };
    const ids = { panelId: crypto.randomUUID(), splitId: crypto.randomUUID() };
    if (code) {
      // The first file takes the place of the IDE's empty editor; a drawing joins it, so
      // the code area stays.
      const blanks =
        side || !isCodeTab(plugin.id)
          ? []
          : code.tabs
              .filter((t) => t.plugin === codeEditor.id && blank(t.id))
              .map((t) => t.id);
      dispatch({ type: "activate", panelId: code.id });
      const opened = dispatch({
        type: "open",
        tab,
        ...ids,
        mode: side ? "x" : "tab",
        group: side,
      });
      if (opened)
        for (const id of blanks) {
          dispatch({ type: "close", tabId: id });
          codeEditor.dispose(id);
        }
      return opened;
    }
    const bottom = idePanelOf(project) ?? idePanelOf(null);
    if (
      bottom &&
      openAt(bottom.panel.id, {
        tab,
        ...ids,
        mode: "y",
        before: true,
        ratio: 0.7,
      })
    )
      return true;
    const target = allPanels(state.current).find(
      (p) => p.id === state.current.focused,
    );
    const sidebar = target?.tabs.some((t) => t.plugin === ideProject.id);
    const ratio = sidebar && target ? sidebarRatio(target.id) : 0.5;
    return dispatch({ type: "open", tab, ...ids, mode: "x", ratio });
  }
  /**
   * Shows a view of the bottom panel of the project containing `path` (opened under the
   * code when missing) and restores it when minimized. `focus` also activates it.
   */
  function showPanel(
    path: string | null,
    view: PanelView,
    focus: boolean,
    channel?: ChannelName,
    /** For the Terminal view: a new terminal started in this folder. */
    directory?: string,
  ) {
    const project = path ? (projectFor(path)?.id ?? null) : null;
    const found = idePanelOf(project) ?? (project ? null : idePanelOf(null));
    const id = found?.tab ?? openIdePanel(project ?? "");
    if (!id) return null;
    if (directory) newTerminal(id, null, directory);
    else showView(id, view, channel);
    const panel = panelWith(id);
    if (panel) {
      if (focus || !found)
        dispatch({ type: "activate", panelId: panel.id, tabId: id });
      if (panel.collapsed)
        dispatch({ type: "collapse", panelId: panel.id, collapsed: false });
    }
    return id;
  }
  function ideOpen() {
    return allPanels(state.current).some((p) =>
      p.tabs.some((t) => t.plugin === ideProject.id),
    );
  }
  /**
   * As in VS Code: shows and focuses the IDE terminal of the current code file's project;
   * when that terminal already has focus, minimizes the bottom panel and returns to the code.
   */
  function toggleTerminal() {
    if (!ideOpen()) return;
    const code = currentCode();
    const path = code ? getDocument(code).path : null;
    const project = path ? (projectFor(path)?.id ?? null) : null;
    const found = idePanelOf(project) ?? idePanelOf(null);
    if (
      found &&
      !found.panel.collapsed &&
      found.panel.active === found.tab &&
      getPanel(found.tab)?.view === "terminal" &&
      state.current.focused === found.panel.id
    ) {
      dispatch({ type: "collapse", panelId: found.panel.id, collapsed: true });
      const editor = codePanel();
      if (editor) dispatch({ type: "activate", panelId: editor.id });
      return;
    }
    const at = found ? getPanel(found.tab)?.project : project;
    const root = (at && getProject(at)?.root) || path;
    if (!showPanel(root ?? null, "terminal", true))
      report("There is no room for the IDE panel here");
  }
  /**
   * Ctrl+Shift+E/F/G/D, as in VS Code: shows that view of the project's sidebar, restoring a
   * minimized one, and focuses it; pressed while it is shown and focused, the sidebar
   * minimizes and the code editors take the focus, as its activity icon does.
   */
  function showSidebar(view: "explorer" | "search" | "scm" | "debug") {
    if (!ideOpen()) return;
    if (view === "scm" && !enabled("sourceControl")) return;
    if (view === "debug" && !enabled("debugging")) return;
    const project = currentProject();
    const panel = allPanels(state.current).find((p) =>
      p.tabs.some((t) => t.plugin === ideProject.id && t.id === project),
    );
    if (!project || !panel) return;
    if (
      !panel.collapsed &&
      getProject(project)?.view === view &&
      state.current.focused === panel.id
    ) {
      dispatch({ type: "collapse", panelId: panel.id, collapsed: true });
      const editor = codePanel();
      if (editor) dispatch({ type: "activate", panelId: editor.id });
      return;
    }
    setView(project, view);
    if (panel.collapsed)
      dispatch({ type: "collapse", panelId: panel.id, collapsed: false });
    dispatch({ type: "activate", panelId: panel.id });
  }
  return {
    ideOpen,
    toggleTerminal,
    toggleAgent,
    openAgent,
    openAt,
    sidebarRatio,
    openIdePanel,
    place,
    showPanel,
    hideAgents,
    showSidebar,
    agentsShown,
    agentSessions,
  };
}
