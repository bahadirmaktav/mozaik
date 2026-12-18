import type { RefObject } from "react";
import {
  allPanels,
  type Panel as PanelNode,
  panels,
  type Action,
  type Workspace,
} from "../model";
import {
  textEditor,
  codeEditor,
  codeView,
  fileTab,
  diff as diffPlugin,
  coverage as coveragePlugin,
  ideProject,
} from "../../plugins/registry";
import { allProjects, projectFor } from "../../plugins/ide/project/projects";
import { type Command } from "../../components/CommandPalette";
import { current as currentCode } from "../../plugins/ide/editor/editors";
import { getDocument } from "../../documents/documents";
import { type PluginDefinition } from "../../plugins/contract";

/** What the code editors need from the App. */
interface EditorGroupsContext {
  close: (ids: string[], keepPages?: boolean) => Promise<void>;
  dispatch: (action: Action, quiet?: boolean) => boolean;
  emptyArea: (id: string) => boolean;
  ideRegion: (project: string) => string[];
  keyLabel: (id: string) => string;
  lastCode: RefObject<string | null>;
  panelWith: (tabId: string) => PanelNode | undefined;
  pluginOf: (id: string) => PluginDefinition;
  splitTab: (id: string, axis: "x" | "y", before?: boolean) => void;
  state: RefObject<Workspace>;
}

/** The IDE's editor groups: which panels show code, moving between them and their commands. */
export function createEditorGroups({
  close,
  dispatch,
  emptyArea,
  ideRegion,
  keyLabel,
  lastCode,
  panelWith,
  pluginOf,
  splitTab,
  state,
}: EditorGroupsContext) {
  /** Whether a panel shows a Text Editor, which can show a folder at its left. */
  function textPanel(panelId: string) {
    const panel = allPanels(state.current).find((p) => p.id === panelId);
    return !!panel?.active && pluginOf(panel.active) === textEditor;
  }
  function isCodeTab(plugin: string) {
    return (
      plugin === codeEditor.id ||
      plugin === codeView.id ||
      plugin === fileTab.id ||
      plugin === diffPlugin.id ||
      plugin === coveragePlugin.id
    );
  }
  function isCode(p: PanelNode) {
    return p.tabs.some((t) => isCodeTab(t.plugin));
  }
  /**
   * The last focused code panel, else any. With two IDEs in the window and a `project`,
   * only the code panels in that project's part of the window count.
   */
  function codePanel(project?: string | null) {
    let all = allPanels(state.current);
    if (project && allProjects().filter((p) => panelWith(p.id)).length > 1) {
      const region = new Set(ideRegion(project));
      if (region.size) all = all.filter((p) => region.has(p.id));
    }
    return (
      all.find((p) => p.id === lastCode.current && isCode(p)) ??
      all.find(isCode)
    );
  }
  /** Whether a tab dropped on this panel's edge makes an editor group of the code area. */
  function codeTarget(panelId: string) {
    const panel = allPanels(state.current).find((p) => p.id === panelId);
    return !!panel && isCode(panel);
  }
  /** The code panels from the left and top down: the editor groups. */
  function codeGroups() {
    return panels(state.current.root).filter(isCode);
  }
  function focusGroup(index: number) {
    const panel = codeGroups()[index];
    if (panel) dispatch({ type: "activate", panelId: panel.id });
  }
  /** Moves the active tab one group on; past the last group it opens a new one, as in VS Code. */
  function moveTab(step: 1 | -1) {
    const panel = codePanel();
    if (!panel) return;
    const groups = codeGroups();
    const target = groups[groups.findIndex((p) => p.id === panel.id) + step];
    if (!target && panel.tabs.length < 2) return;
    dispatch({
      type: "drop",
      sourcePanel: panel.id,
      tabId: panel.active,
      targetPanel: target?.id ?? panel.id,
      edge: target ? undefined : step > 0 ? "right" : "left",
      panelId: crypto.randomUUID(),
      splitId: crypto.randomUUID(),
      group: true,
    });
  }
  /** VS Code's commands for editor groups. */
  function groupCommands(): Command[] {
    const split =
      (axis: "x" | "y", before = false) =>
      () => {
        const panel = codePanel();
        if (panel && !emptyArea(panel.active))
          splitTab(panel.active, axis, before);
      };
    const multiple = codeGroups().length > 1;
    return [
      {
        id: "code.split.right",
        label: "View: Split Editor Right",
        shortcut: keyLabel("code.split.right"),
        run: split("x"),
      },
      {
        id: "code.split.left",
        label: "View: Split Editor Left",
        run: split("x", true),
      },
      {
        id: "code.split.down",
        label: "View: Split Editor Down",
        run: split("y"),
      },
      {
        id: "code.split.up",
        label: "View: Split Editor Up",
        run: split("y", true),
      },
      {
        id: "code.move.next",
        label: "View: Move Editor into Next Group",
        shortcut: keyLabel("code.move.next"),
        run: () => moveTab(1),
      },
      {
        id: "code.move.previous",
        label: "View: Move Editor into Previous Group",
        shortcut: keyLabel("code.move.previous"),
        run: () => moveTab(-1),
      },
      ...(multiple
        ? [1, 2, 3].map((n) => ({
            id: `code.group.${n}`,
            label: `View: Focus ${["First", "Second", "Third"][n - 1]} Editor Group`,
            shortcut: keyLabel(`code.group.${n}`),
            run: () => focusGroup(n - 1),
          }))
        : []),
      ...(multiple
        ? [
            {
              id: "code.group.close",
              label: "View: Close Editor Group",
              run: () => {
                const panel = codePanel();
                if (panel) void close(panel.tabs.map((t) => t.id));
              },
            },
          ]
        : []),
    ];
  }
  /** The project of the code file in use, else the window's first IDE. */
  function currentProject() {
    const code = currentCode();
    const path = code ? getDocument(code).path : null;
    return (
      (path && projectFor(path)?.id) ||
      allPanels(state.current)
        .flatMap((p) => p.tabs)
        .find((t) => t.plugin === ideProject.id)?.id ||
      null
    );
  }
  return {
    textPanel,
    codeTarget,
    groupCommands,
    codePanel,
    isCode,
    currentProject,
    codeGroups,
    isCodeTab,
    focusGroup,
    moveTab,
  };
}
