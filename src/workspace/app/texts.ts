import type { RefObject } from "react";
import { allPanels, type Panel as PanelNode, type Workspace } from "../model";
import { terminal, textEditor } from "../../plugins/registry";
import { type MenuItem } from "../../components/Menu";
import { loadShells } from "../../terminal-core/ShellSetting";
import { createSession } from "../../terminal-core/sessions";
import { getDocument, hasDocument, markBlank } from "../../documents/documents";
import { textRecentsBackend } from "../../services/textRecents";
import { plainPath, baseName, parent } from "../../lib/paths";
import {
  openFolder as openPanelFolder,
  folderOf,
} from "../../plugins/text-editor/folders";
import { fileSystem } from "../../services/filesystem";
import { textLike, notText } from "../../documents/textLike";
import { openFile } from "../../services/native";
import { type PluginDefinition } from "../../plugins/contract";
import { type PickItem } from "../../plugins/ide/editor/editors";
import { type PickOptions, type OpenAction } from "./parts";

/** What the text panels need from the App. */
interface TextsContext {
  addTab: (panelId: string, make?: () => string) => void;
  attach: (
    id: string,
    mode: "auto" | "tab" | "float",
    plugin?: PluginDefinition,
  ) => boolean;
  browseFolder: (
    title: string,
    options?: { files?: boolean; start?: string | null },
  ) => Promise<string | null>;
  choose: (
    title: string,
    items: PickItem[],
    options?: PickOptions,
  ) => Promise<string | null>;
  dropEmptyArea: (panel: PanelNode | undefined) => void;
  guests: RefObject<Set<string>>;
  hasIde: () => boolean;
  hidden: (id: string) => boolean;
  keyLabel: (id: string) => string;
  lastTerminal: RefObject<string | null>;
  lastText: RefObject<string | null>;
  openAt: (target: string, action: Omit<OpenAction, "type">) => boolean;
  openIn: (panelId: string, path?: string) => Promise<undefined>;
  panelWith: (tabId: string) => PanelNode | undefined;
  pluginOf: (id: string) => PluginDefinition;
  report: (error: unknown) => void;
  state: RefObject<Workspace>;
  textPanel: (panelId: string) => boolean;
}

/** Files and folders opened in Text Editors, and the terminals and items a panel's + adds. */
export function createTexts({
  addTab,
  attach,
  browseFolder,
  choose,
  dropEmptyArea,
  guests,
  hasIde,
  hidden,
  keyLabel,
  lastTerminal,
  lastText,
  openAt,
  openIn,
  panelWith,
  pluginOf,
  report,
  state,
  textPanel,
}: TextsContext) {
  const terminalPanel = (panelId: string) => {
    const panel = allPanels(state.current).find((p) => p.id === panelId);
    return !!panel?.active && pluginOf(panel.active) === terminal;
  };
  /**
   * A Terminal panel's + menu: a new terminal with one of the detected shells, the default
   * one marked. Outside the desktop app it offers the default shell only.
   */
  async function shellItems(panelId: string): Promise<MenuItem[]> {
    const choices = await loadShells().catch(() => null);
    if (!choices?.shells.length)
      return [{ label: "Default Shell", action: () => addTab(panelId) }];
    const preferred = choices.selected ?? choices.system;
    return choices.shells.map((shell) => ({
      label: shell.id === preferred ? `${shell.name} (default)` : shell.name,
      action: () => addTab(panelId, () => createSession(null, null, shell.id)),
    }));
  }
  /** A text or code editor panel's + menu, as in Sublime Text's File menu. */
  function addItems(panelId: string): MenuItem[] | Promise<MenuItem[]> {
    if (terminalPanel(panelId)) return shellItems(panelId);
    return [
      {
        label: "New File",
        shortcut: keyLabel("new"),
        action: () => addTab(panelId),
      },
      {
        label: "Open File…",
        shortcut: keyLabel("open"),
        action: () => void openIn(panelId),
      },
      ...(textPanel(panelId)
        ? [{ label: "Open Folder…", action: () => openFolderIn(panelId) }]
        : []),
    ];
  }
  /** Keeps a file the Text Editor opened for Open File's list; only a convenience. */
  function rememberText(id: string) {
    const path = getDocument(id).path;
    if (path)
      void textRecentsBackend.add("file", plainPath(path)).catch(() => {});
  }
  /** Shows a folder beside a Text Editor panel and keeps it for Open Folder's list. */
  async function showFolder(panelId: string, folder: string) {
    void textRecentsBackend.add("folder", plainPath(folder)).catch(() => {});
    await openPanelFolder(panelId, folder);
  }
  /**
   * One of the Text Editor's own recent files or folders, newest first, or `browse` for
   * Browse…, which is the only choice, and not asked for, while there are none.
   */
  async function chooseRecent(
    title: string,
    kind: "files" | "folders",
    browse: () => Promise<string | null>,
  ) {
    const BROWSE = "<browse>"; // never a path: those are absolute
    const recents = await textRecentsBackend
      .list()
      .then((all) => all[kind])
      .catch(() => [] as string[]);
    const choice = recents.length
      ? await choose(title, [
          {
            id: BROWSE,
            label: "Browse…",
            detail: `type or browse to a ${kind === "files" ? "file" : "folder"}`,
          },
          ...recents.map((path) => ({
            id: path,
            label: baseName(path),
            detail: path,
          })),
        ])
      : BROWSE;
    return choice === BROWSE ? browse() : choice;
  }
  /**
   * A text file picked in the palette: a recent one, or typed or browsed to, starting in the
   * panel's folder, else the folder of its file (the focused panel's without `panelId`).
   */
  function browseTextFile(panelId = state.current.focused) {
    const panel = allPanels(state.current).find((p) => p.id === panelId);
    const active = panel?.active;
    const file =
      active && hasDocument(active) ? getDocument(active).path : null;
    const start =
      (panel && folderOf(panel.id)?.root) ?? (file ? parent(file) : null);
    return chooseRecent("Open File", "files", () =>
      browseFolder("Open File", { files: true, start }),
    );
  }
  /** A folder shown at the left of a Text Editor panel, picked in the palette. */
  function openFolderIn(panelId: string) {
    void chooseRecent("Open Folder", "folders", () =>
      browseFolder("Open Folder"),
    )
      .then((folder) => (folder ? showFolder(panelId, folder) : undefined))
      .catch(report);
  }
  /**
   * Files from the File Manager open as Text Editor tabs: in the panel they were dropped on,
   * else in the last focused Text Editor panel (or any), else in the Notes panel, else in a
   * new panel beside the File Manager `from` (never as a tab among its folders). A file that is not text opens in its default
   * application, as before, unless `outside` is false (a Markdown link, whose text may hide
   * what it points at): then it opens nowhere and a notice says so.
   */
  async function openText(
    paths: string[],
    panelId?: string,
    from?: string,
    {
      outside = true,
      into,
    }: {
      outside?: boolean;
      /** The panel the files join as tabs, whatever it shows (`mozaik -t` in a terminal). */
      into?: string;
    } = {},
  ) {
    const elsewhere = async (path: string) => {
      if (outside) return fileSystem.open(path).catch(report);
      report(
        `${path} is not a text file. A Markdown link opens only text files here; open it from the File Manager.`,
      );
    };
    for (const path of paths) {
      if (!textLike(path)) {
        await elsewhere(path);
        continue;
      }
      let id: string | null;
      try {
        id = await openFile(path);
      } catch (e) {
        if (notText(e)) await elsewhere(path);
        else report(e);
        continue;
      }
      if (!id) continue;
      rememberText(id);
      if (panelWith(id)) {
        attach(id, "tab", textEditor);
        continue;
      }
      const panels = allPanels(state.current);
      const target =
        (into && allPanels(state.current).some((p) => p.id === into) && into) ||
        (panelId && textPanel(panelId) && panelId) ||
        (lastText.current && textPanel(lastText.current) && lastText.current) ||
        panels.find((p) => textPanel(p.id))?.id ||
        // Without a Text Editor, beside the notes; else a new panel beside the File Manager
        // rather than a tab among its folders.
        panels.find((p) => p.tabs.some((t) => t.plugin === "notes"))?.id;
      if (
        target &&
        openAt(target, {
          tab: { id, plugin: textEditor.id },
          panelId: crypto.randomUUID(),
          splitId: crypto.randomUUID(),
          mode: "tab",
        })
      ) {
        dropEmptyArea(panelWith(id));
        continue;
      }
      const beside = from ? panelWith(from)?.id : undefined;
      if (
        beside &&
        openAt(beside, {
          tab: { id, plugin: textEditor.id },
          panelId: crypto.randomUUID(),
          splitId: crypto.randomUUID(),
          mode: "auto",
        })
      )
        continue;
      if (!attach(id, "auto", textEditor) && hidden(id)) textEditor.dispose(id);
    }
  }
  /**
   * The File Manager's Open in Text Editor on a folder: a new Text Editor panel beside it (a
   * floating one beside an IDE), a page to write on with the folder at its left, as Sublime
   * Text opens a folder in a window of its own.
   */
  function openTextFolder(directory: string) {
    const mode = hasIde() ? "float" : "auto";
    const id = textEditor.create();
    if (hasIde()) guests.current.add(id);
    if (!attach(id, mode, textEditor)) {
      textEditor.dispose(id);
      return report("There is no room for a Text Editor here");
    }
    const panel = panelWith(id);
    if (!panel) return;
    if (panel.tabs.length === 1) markBlank(id);
    void showFolder(panel.id, directory).catch(report);
  }
  /**
   * A terminal in `directory` (the File Manager's Open in Terminal): a tab of the last
   * focused Terminal panel (or any), else a new panel beside.
   */
  function openTerminal(directory: string) {
    const id = createSession(directory);
    const target =
      (lastTerminal.current &&
        terminalPanel(lastTerminal.current) &&
        lastTerminal.current) ||
      allPanels(state.current).find((p) => terminalPanel(p.id))?.id;
    if (
      target &&
      openAt(target, {
        tab: { id, plugin: terminal.id },
        panelId: crypto.randomUUID(),
        splitId: crypto.randomUUID(),
        mode: "tab",
      })
    )
      return;
    if (!attach(id, "auto", terminal)) {
      terminal.dispose(id);
      report("There is no room for a terminal here");
    }
  }
  return {
    openFolderIn,
    browseTextFile,
    rememberText,
    openText,
    openTextFolder,
    openTerminal,
    addItems,
    terminalPanel,
  };
}
