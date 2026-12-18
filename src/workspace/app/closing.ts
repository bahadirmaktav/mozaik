import type { RefObject } from "react";
import {
  allPanels,
  panels,
  type Panel as PanelNode,
  type Action,
  type Split,
  type Workspace,
} from "../model";
import {
  registry,
  textEditor,
  ideProject,
  codeEditor,
  codeView,
  fileModules,
  diff as diffPlugin,
  ideAgent,
} from "../../plugins/registry";
import {
  viewsOfDocument,
  viewDocument,
} from "../../plugins/ide/editor/codeViews";
import { isEmptyArea, markEmptyArea } from "../../plugins/ide/editor/editors";
import {
  isBlank,
  markBlank,
  hasDocument,
  getDocument,
} from "../../documents/documents";
import { isTauri } from "@tauri-apps/api/core";
import { native } from "../../services/native";
import { diffDocument } from "../../plugins/ide/git/diffs";
import { projectFor } from "../../plugins/ide/project/projects";

/** What closing needs from the App. */
interface ClosingContext {
  ask: (title: string, message: string, choices: string[]) => Promise<string>;
  closing: RefObject<boolean>;
  codePanel: (project?: string | null) => PanelNode | undefined;
  dispatch: (action: Action, quiet?: boolean) => boolean;
  grouped: (panel: PanelNode | undefined) => Split | null;
  hasIde: () => boolean;
  hideAgents: (id: string) => void;
  ideOf: (id: string) => string | null;
  ideRegion: (project: string) => string[];
  ideTabs: (project: string) => string[];
  isCode: (p: PanelNode) => boolean;
  panelWith: (tabId: string) => PanelNode | undefined;
  report: (error: unknown) => void;
  save: (id: string, as?: boolean) => Promise<boolean>;
  snapshotQueue: RefObject<Promise<unknown>>;
  state: RefObject<Workspace>;
}

/** Closing tabs, panels and modules, asking about what is unsaved. */
export function createClosing({
  ask,
  closing,
  codePanel,
  dispatch,
  grouped,
  hasIde,
  hideAgents,
  ideOf,
  ideRegion,
  ideTabs,
  isCode,
  panelWith,
  report,
  save,
  snapshotQueue,
  state,
}: ClosingContext) {
  function pluginOf(id: string) {
    const tab = allPanels(state.current)
      .flatMap((p) => p.tabs)
      .find((t) => t.id === id);
    return registry.get(tab?.plugin ?? textEditor.id)!;
  }
  async function confirmClose(ids: string[]) {
    for (const id of ids) {
      const plugin = pluginOf(id);
      await plugin.settle?.(id);
      while (!plugin.beforeClose(id)) {
        const result = await ask(
          "Unsaved changes",
          `Save changes to ${plugin.title(id)}?`,
          ["Save", "Discard", "Cancel"],
        );
        if (
          result === "Cancel" ||
          (result === "Save" &&
            !(await (plugin.save ? plugin.save(id) : save(id))))
        )
          return false;
        if (result === "Discard") break;
        // If typing continued while a native save dialog was open, ask again for those edits.
      }
    }
    return true;
  }
  /** `keepPages`: a Text Editor panel losing its last tab keeps a page (not for Close Panel). */
  async function close(ids: string[], keepPages = true) {
    if (closing.current) return;
    closing.current = true;
    // The IDE's own parts have no close buttons and close together.
    ids = [
      ...new Set(
        ids.flatMap((id) => {
          const project = ideOf(id);
          return project ? [id, ...ideTabs(project)] : [id];
        }),
      ),
    ];
    const all = allPanels(state.current);
    const ideStays = all.some((p) =>
      p.tabs.some((t) => t.plugin === ideProject.id && !ids.includes(t.id)),
    );
    // The last IDE takes its code editors and comparisons with it; one of two IDEs takes
    // those in its own part of the window.
    const closingIdes = ids.filter((id) => pluginOf(id) === ideProject);
    const region = new Set(
      ideStays ? closingIdes.flatMap((id) => ideRegion(id)) : [],
    );
    if (closingIdes.length)
      ids = [
        ...new Set([
          ...ids,
          ...all.flatMap((p) =>
            isCode(p) && (!ideStays || region.has(p.id))
              ? p.tabs.map((t) => t.id)
              : [],
          ),
        ]),
      ];
    // A file split into views stays open with what is left: a view that stays takes the
    // place of the document's own tab, and closes in its stead.
    for (const id of [...ids]) {
      if (pluginOf(id) !== codeEditor) continue;
      const stays = viewsOfDocument(id).find(
        (view) => panelWith(view) && !ids.includes(view),
      );
      if (!stays) continue;
      dispatch({
        type: "swapTabs",
        first: { id, plugin: codeEditor.id },
        second: { id: stays, plugin: codeView.id },
      });
      ids = ids.map((other) => (other === id ? stays : other));
    }
    // Views go before their document.
    ids = [
      ...ids.filter((id) => viewDocument(id)),
      ...ids.filter((id) => !viewDocument(id)),
    ];
    const wasCode = allPanels(state.current).some(
      (p) => p.id === state.current.focused && isCode(p),
    );
    try {
      if (!(await confirmClose(ids))) return;
      // Otherwise a code area closing its last tab keeps an empty area, as in VS Code; one of
      // several editor groups goes.
      const groupStays = () =>
        allPanels(state.current).some(
          (p) => isCode(p) && p.tabs.some((t) => !ids.includes(t.id)),
        );
      if (ideStays)
        for (const panel of allPanels(state.current)) {
          if (
            !isCode(panel) ||
            region.has(panel.id) ||
            panel.tabs.some((t) => !ids.includes(t.id))
          )
            continue;
          if (groupStays()) continue;
          const empty = panel.tabs.find((t) => isEmptyArea(t.id));
          if (empty) {
            ids = ids.filter((id) => id !== empty.id);
            continue;
          }
          const code = codeEditor.create();
          markEmptyArea(code);
          dispatch({ type: "activate", panelId: panel.id });
          if (
            !dispatch({
              type: "open",
              tab: { id: code, plugin: codeEditor.id },
              panelId: crypto.randomUUID(),
              splitId: crypto.randomUUID(),
              mode: "tab",
            })
          )
            codeEditor.dispose(code);
        }
      // A Text Editor panel closing its last tab stays a page to write on, as in Sublime Text.
      if (keepPages)
        for (const panel of allPanels(state.current)) {
          if (
            isCode(panel) ||
            panel.tabs.some((t) => !ids.includes(t.id)) ||
            !panel.tabs.some((t) => t.plugin === textEditor.id)
          )
            continue;
          // An editor group with nothing left goes; its line goes with it.
          const group = grouped(panel);
          if (
            group &&
            panels(group).some(
              (p) =>
                p.id !== panel.id && p.tabs.some((t) => !ids.includes(t.id)),
            )
          )
            continue;
          const page = panel.tabs.find((t) => isBlank(t.id));
          if (page) {
            ids = ids.filter((id) => id !== page.id);
            continue;
          }
          const fresh = textEditor.create();
          markBlank(fresh);
          dispatch({ type: "activate", panelId: panel.id });
          if (
            !dispatch({
              type: "open",
              tab: { id: fresh, plugin: textEditor.id },
              panelId: crypto.randomUUID(),
              splitId: crypto.randomUUID(),
              mode: "tab",
            })
          )
            textEditor.dispose(fresh);
        }
      await snapshotQueue.current;
      for (const id of ids) {
        const plugin = pluginOf(id);
        if (
          isTauri() &&
          (plugin === textEditor ||
            plugin === codeEditor ||
            fileModules.some((m) => m.plugin === plugin))
        ) {
          await native("remove_snapshot", { id });
          await native("watch_document", { id, path: null });
        }
        const read = plugin === diffPlugin ? diffDocument(id) : null;
        dispatch({ type: "close", tabId: id });
        plugin.dispose(id);
        // The document a comparison read for itself went with it.
        if (read && !hasDocument(read) && isTauri())
          await native("watch_document", { id: read, path: null });
      }
      // The focus stays among the code editors when a group goes.
      const editor = wasCode && codePanel();
      if (
        editor &&
        !allPanels(state.current).some(
          (p) => p.id === state.current.focused && isCode(p),
        )
      )
        dispatch({ type: "activate", panelId: editor.id });
    } catch (e) {
      report(e);
    } finally {
      closing.current = false;
    }
  }
  /**
   * Closes the focused module: every tab of its panel. A part of an IDE (its code editors
   * included) closes the whole IDE, after asking.
   */
  async function closeModule() {
    const panel = allPanels(state.current).find(
      (p) => p.id === state.current.focused,
    );
    if (!panel) return;
    // The agents panel only minimizes: closing it would end every session in it.
    if (pluginOf(panel.active) === ideAgent) return hideAgents(panel.active);
    const part = panel.tabs.map((t) => ideOf(t.id)).find(Boolean);
    const path =
      pluginOf(panel.active) === codeEditor
        ? getDocument(panel.active).path
        : null;
    const project =
      part ??
      (isCode(panel) && hasIde()
        ? ((path && projectFor(path)?.id) ??
          allPanels(state.current)
            .flatMap((p) => p.tabs)
            .find((t) => t.plugin === ideProject.id)?.id ??
          null)
        : null);
    // A Text Editor closes with all its editor groups.
    const group = grouped(panel);
    if (!project)
      return close(
        (group ? panels(group) : [panel]).flatMap((p) =>
          p.tabs.map((t) => t.id),
        ),
        false,
      );
    const others = allPanels(state.current).some((p) =>
      p.tabs.some((t) => t.plugin === ideProject.id && t.id !== project),
    );
    const answer = await ask(
      "Close IDE",
      `Close the IDE of ${ideProject.title(project)}${others ? "" : " and its code editors"}?`,
      ["Close IDE", "Cancel"],
    );
    if (answer === "Close IDE") await close(ideTabs(project));
  }
  return { pluginOf, confirmClose, close, closeModule };
}
