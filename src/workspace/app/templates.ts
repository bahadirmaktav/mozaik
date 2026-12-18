import type { RefObject } from "react";
import {
  idePanel,
  ideStatus,
  ideAgent,
  codeEditor,
  codeView,
  fileTab,
  diff as diffPlugin,
  coverage as coveragePlugin,
  textEditor,
  ideProject,
  registry,
  type FileModule,
} from "../../plugins/registry";
import { layoutsBackend } from "../../services/layouts";
import { templateOf, workspaceOf } from "../templates";
import { allPanels, type Action, type Workspace } from "../model";
import { type PluginDefinition } from "../../plugins/contract";
import { markBlank, type Document } from "../../documents/documents";
import { type PickItem } from "../../plugins/ide/editor/editors";
import { type PickOptions } from "./parts";
import { type Modifier } from "../shortcuts";
import { type BoundFile } from "../../plugins/shared/boundFiles";

/** What the templates need from the App. */
interface TemplatesContext {
  askTemplateName: (existing: string[]) => Promise<string | null>;
  choose: (
    title: string,
    items: PickItem[],
    options?: PickOptions,
  ) => Promise<string | null>;
  close: (ids: string[], keepPages?: boolean) => Promise<void>;
  confirmPick: (
    title: string,
    action: string,
    detail?: string,
  ) => Promise<boolean>;
  dispatch: (action: Action, quiet?: boolean) => boolean;
  latest: RefObject<{
    bounds: { x: number; y: number; width: number; height: number };
    modifier: Modifier;
    active: Document | undefined;
    bound: { module: FileModule; item: BoundFile } | undefined;
    tab: string | undefined;
  }>;
  openIde: (project: string, root?: string | null, empty?: boolean) => void;
  report: (error: unknown) => void;
  setLayoutName: React.Dispatch<React.SetStateAction<string | null>>;
  state: RefObject<Workspace>;
}

/** Layout templates: saving the modules and their places, opening and deleting them. */
export function createTemplates({
  askTemplateName,
  choose,
  close,
  confirmPick,
  dispatch,
  latest,
  openIde,
  report,
  setLayoutName,
  state,
}: TemplatesContext) {
  /**
   * A template keeps the layout only: the IDE is kept as its project sidebar (it opens its
   * other parts around it again) and a panel's text tabs as one page to write on.
   */
  const templateTab = (tab: { plugin: string }) =>
    [
      idePanel,
      ideStatus,
      ideAgent,
      codeEditor,
      codeView,
      fileTab,
      diffPlugin,
      coveragePlugin,
    ].some((p) => p.id === tab.plugin)
      ? null
      : tab.plugin;
  async function saveTemplate() {
    if (!state.current.root && !state.current.floating.length)
      return report("The workspace is empty: there is no layout to save");
    const name = await askTemplateName(
      (await layoutsBackend.list()).map((t) => t.name),
    );
    if (!name) return;
    const same = (await layoutsBackend.list()).some(
      (t) => t.name.toLowerCase() === name.toLowerCase(),
    );
    if (
      same &&
      !(await confirmPick(
        `Replace the template “${name}” with this layout?`,
        "Replace",
        "The saved layout is overwritten",
      ))
    )
      return;
    await layoutsBackend.save(
      templateOf(
        name,
        state.current,
        latest.current.bounds,
        templateTab,
        (plugin) => plugin === textEditor.id,
      ),
      same,
    );
  }
  async function pickTemplate(title: string) {
    const templates = await layoutsBackend.list();
    if (!templates.length) {
      report(
        "There are no layout templates yet. Save one with Save Layout as Template…",
      );
      return null;
    }
    const name = await choose(
      title,
      templates.map((t) => ({ id: t.name, label: t.name })),
    );
    return templates.find((t) => t.name === name) ?? null;
  }
  /**
   * Opens a template in this window. Its panels replace the workspace's, after asking and
   * after the usual questions about unsaved files; every module starts fresh.
   */
  async function openTemplate() {
    const template = await pickTemplate("Open Layout Template");
    if (!template) return;
    const all = allPanels(state.current);
    if (all.length) {
      if (
        !(await confirmPick(
          `Close every panel of this window and open “${template.name}”?`,
          "Close and Open",
          "Unsaved files are asked about first",
        ))
      )
        return;
      await close(
        all.flatMap((p) => p.tabs.map((t) => t.id)),
        false,
      );
      // Cancelled at a question about unsaved changes.
      if (allPanels(state.current).length) return;
    }
    // A single-panel module (Tasks, Notes) open in another window is left out here.
    const plugins = new Set<string>();
    const walk = (node: typeof template.root): void => {
      if (!node) return;
      if (node.kind === "panel") node.tabs.forEach((p) => plugins.add(p));
      else [node.first, node.second].forEach(walk);
    };
    walk(template.root);
    template.floating.forEach((f) => f.tabs.forEach((p) => plugins.add(p)));
    // An older template may hold an IDE beside other modules; the IDE keeps its window.
    const onlyIde = plugins.has(ideProject.id);
    const claimed = new Set<string>();
    for (const id of plugins) {
      const plugin = registry.get(id);
      if (plugin?.claim && (await plugin.claim().catch(() => false)))
        claimed.add(id);
    }
    const created: { id: string; plugin: PluginDefinition }[] = [];
    const next = workspaceOf(
      template,
      latest.current.bounds,
      (id) => {
        const plugin = registry.get(id);
        if (
          !plugin ||
          templateTab({ plugin: plugin.id }) === null ||
          (onlyIde && plugin !== ideProject) ||
          (plugin.claim && !claimed.delete(id))
        )
          return null;
        const tab = plugin.create();
        if (plugin === textEditor) markBlank(tab);
        created.push({ id: tab, plugin });
        return { id: tab, plugin: plugin.id };
      },
      () => crypto.randomUUID(),
    );
    if (!created.length || !dispatch({ type: "load", workspace: next })) {
      created.forEach(({ id, plugin }) => plugin.dispose(id));
      if (!created.length)
        report("None of this template's tools can open here");
      return;
    }
    setLayoutName(template.name);
    for (const { id, plugin } of created)
      if (plugin === ideProject) openIde(id);
  }
  async function deleteTemplate() {
    const template = await pickTemplate("Delete Layout Template");
    if (
      template &&
      (await confirmPick(
        `Delete the template “${template.name}”?`,
        "Delete",
        "Open panels are not affected",
      ))
    )
      await layoutsBackend.delete(template.name);
  }
  return { saveTemplate, openTemplate, deleteTemplate };
}
