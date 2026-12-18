import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import {
  allPanels,
  apply,
  isFloating,
  emptyWorkspace,
  groupRoot,
  neighbor,
  parentOf,
  type Action,
  type Panel as PanelNode,
  type Workspace,
} from "./workspace/model";
import { WorkspaceView } from "./workspace/WorkspaceView";
import {
  keysOf,
  label,
  matches,
  parse,
  setCustom,
  useKeybindings,
} from "./workspace/keybindings";
import {
  command,
  DEFAULT_MODIFIER,
  isModifierKey,
  modifierDown,
  modifierLabel,
  moveKeys,
  opensFindBar,
  reloadsPage,
  type Modifier,
} from "./workspace/shortcuts";
import {
  codeEditor,
  codeView,
  diff as diffPlugin,
  coverage as coveragePlugin,
  excalidraw,
  fileManager,
  fileModules,
  fileTab,
  ideProject,
  pluginLimits,
  registry,
  terminal,
  textEditor,
  type FileModule,
} from "./plugins/registry";
import {
  setFolderBrowser,
  setConfirm,
  setReporter,
  setModuleFiles,
  setPicker,
  setTerminalOpener,
  setTextOpener,
} from "./plugins/contract/workspace";
import { windowBackend, type TextRequest } from "./services/windows";
import { imageType } from "./lib/images";
import {
  dirty as boundDirty,
  type BoundFile,
} from "./plugins/shared/boundFiles";
import { drawingsBackend } from "./services/drawings";
import { taskAgentsBackend } from "./services/taskAgents";
import type { PluginDefinition } from "./plugins/contract";
import {
  allDocuments,
  createDocument,
  dirty,
  getDocument,
  hasDocument,
  isBlank,
  markBlank,
  updateDocument,
  useDocuments,
} from "./documents/documents";
import {
  afterSave,
  beforeSave,
  checkExternal,
  native,
  openFile,
  saveDocument,
  type Recovery,
  type FileData,
} from "./services/native";
import { Dialog } from "./components/Dialog";
import { AboutDialog } from "./components/About";
import { FolderSidebar } from "./plugins/text-editor/FolderSidebar";
import { setMarkdownLinkOpener } from "./editor-core/MarkdownPreview";
import { NamePrompt } from "./components/NamePrompt";
import {
  folderOf,
  keepFolders,
  useFolders,
} from "./plugins/text-editor/folders";
import { Launcher, type AddMode } from "./components/Launcher";
import { CommandPalette } from "./components/CommandPalette";
import { FolderBrowser } from "./components/FolderBrowser";
import { Settings } from "./workspace/Settings";
import type { SettingsTab } from "./workspace/settingsParts";
import {
  defaultFontSizes,
  defaultPreferences,
  IDE_FONT_SIZE,
  MINIMAP_WIDTH,
  preferencesBackend,
  SCROLLBACK,
  type Preferences,
} from "./services/preferences";
import { setScrollback } from "./terminal-core/scrollback";
import { applyTheme, THEMES } from "./workspace/themes";
import { setPinsPlacement } from "./services/pins";
import { setMinimap } from "./plugins/ide/editor/minimap";
import { setDiffChangesOnly } from "./plugins/ide/git/diffs";
import { CPP_THEMES, setCppTheme } from "./plugins/ide/editor/cppThemes";
import {
  current as currentCode,
  isEmptyArea,
  message,
  reveal,
  setHost,
  viewOf,
  type PickItem,
} from "./plugins/ide/editor/editors";
import { createCodeView, viewDocument } from "./plugins/ide/editor/codeViews";
import { createFileTab, fileTabFor } from "./plugins/ide/fileTabs";
import { AGENTS } from "./plugins/ide/agents";
import { AgentButton } from "./plugins/ide/AgentPanel";
import { debugShortcut, isDebugging } from "./plugins/ide/debug/debug";
import { DebugToolbar } from "./plugins/ide/debug/DebugConsole";
import { setIdeZoom } from "./workspace/ideZoom";
import { logMessage } from "./plugins/ide/channels";
import { noteProject } from "./plugins/ide/build/cmake";
import { useQuickModes } from "./plugins/ide/quick";
import {
  commitDiffFor,
  createDiff,
  diffDocument,
  diffFor,
} from "./plugins/ide/git/diffs";
import {
  coverageTabFor,
  createCoverageTab,
} from "./plugins/ide/testing/coverage";
import { formatBeforeSave } from "./plugins/ide/editor/save";
import {
  analyzeAfterSave,
  loadInfo as loadAnalysis,
} from "./plugins/ide/analysis/analysis";
import { FixPreview } from "./plugins/ide/analysis/FixPreview";
import { setTodoTags } from "./plugins/ide/todos/todos";
import { enabled, setDisabledFeatures } from "./plugins/ide/features";
import { setWordWrap } from "./plugins/text-editor/wrap";
import { applyFonts } from "./workspace/fonts";
import { applyFontSizes } from "./workspace/moduleZoom";
import { hasStatus } from "./plugins/ide/panels";
import { createInstance as createFileManager } from "./plugins/file-manager/instances";
import {
  allProjects,
  projectFor,
  useProjectTitle,
} from "./plugins/ide/project/projects";
import { SearchIcon } from "./components/Icons";
import { readingTime, Toast } from "./components/Toast";
import { within } from "./lib/paths";
import {
  DEFAULT_ICON_THEME,
  ICON_THEMES,
  setIconTheme,
} from "./plugins/ide/project/fileIcons";
import "./styles/index.css";
import { type PickOptions } from "./workspace/app/parts";
import { createTemplates } from "./workspace/app/templates";
import { createTexts } from "./workspace/app/texts";
import { createIdes } from "./workspace/app/ides";
import { createEditorGroups } from "./workspace/app/editorGroups";
import { createIdePanels } from "./workspace/app/idePanels";
import { createClosing } from "./workspace/app/closing";
import { appCommands } from "./workspace/app/commands";

/** A pick list's entry selected first, and what follows the entry under the cursor. */
/** A module's question over the corner (`confirmAction`). */
type CornerQuestion = {
  title: string;
  text: string;
  action: string;
  at: number;
  answer: (yes: boolean) => void;
};
type Question = {
  title: string;
  message: string;
  choices: string[];
  resolve: (choice: string) => void;
};
const clockFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
/** The notice of an open document whose file is gone; it goes if the file comes back. */
const DELETED_ON_DISK =
  "The file was deleted or moved on disk (or cannot be read). Save As to keep its text, or close the tab.";
/** The local date and time, updated at each minute. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setTimeout(
      () => setNow(new Date()),
      60_000 - (now.getTime() % 60_000) + 50,
    );
    return () => clearTimeout(timer);
  }, [now]);
  return (
    <time
      className="status-clock"
      dateTime={now.toISOString()}
      data-tauri-drag-region
    >
      {clockFormat.format(now)}
    </time>
  );
}
const DEBUG_KEYS = [
  "debug.continue",
  "debug.pause",
  "debug.stepOver",
  "debug.stepInto",
  "debug.stepOut",
  "debug.stop",
  "debug.restart",
  "debug.breakpoint",
];

export default function App() {
  const [workspace, setWorkspace] = useState(emptyWorkspace),
    state = useRef(workspace);
  // Opening a named layout gives this window an identity until another layout replaces it.
  const [layoutName, setLayoutName] = useState<string | null>(null);
  // Modules added beside an IDE: they stay in floating panels of their own (`guestsApart`).
  const guests = useRef(new Set<string>());
  const [bounds, setBounds] = useState({
    x: 0,
    y: 0,
    width: 1000,
    height: 700,
  });
  const area = useRef<HTMLDivElement>(null);
  const [control, setControl] = useState(false),
    [modifier, setModifier] = useState<Modifier>(DEFAULT_MODIFIER);
  const held = useRef(false),
    launcherReturn = useRef<Element | null>(null),
    lastCode = useRef<string | null>(null),
    lastText = useRef<string | null>(null),
    lastTerminal = useRef<string | null>(null);
  const [launcher, setLauncher] = useState(false),
    // The palette's starting text: `>` commands, empty files, `@` symbols.
    [palette, setPalette] = useState<string | null>(null),
    [pick, setPick] = useState<{
      title: string;
      items: PickItem[];
      resolve: (id: string | null) => void;
      options?: PickOptions;
    } | null>(null),
    // A folder (or file) typed or browsed to in the palette (`browseFolder`).
    [browse, setBrowse] = useState<{
      title: string;
      files?: boolean;
      start?: string | null;
      resolve: (folder: string | null) => void;
    } | null>(null),
    // Workspace Settings, open on that tab.
    [settings, setSettings] = useState<SettingsTab | null>(null),
    [naming, setNaming] = useState<{
      existing: string[];
      resolve: (name: string | null) => void;
    } | null>(null);
  // Each report is its own notice, so the same text reported again shows for its full time.
  const [notice, setNotice] = useState<{ text: string; at: number } | null>(
      null,
    ),
    [question, setQuestion] = useState<Question | null>(null);
  const [cornerQuestion, setCornerQuestion] = useState<CornerQuestion | null>(
    null,
  );
  const askedInCorner = useRef<CornerQuestion | null>(null);
  const [about, setAbout] = useState(false);
  const [recoveries, setRecoveries] = useState<Recovery[]>([]);
  const [preferences, setPreferences] = useState(defaultPreferences);
  const preferencesRef = useRef(defaultPreferences);
  // Menus and the palette show the current keys.
  useKeybindings();
  const snapshotQueue = useRef<Promise<unknown>>(Promise.resolve());
  useFolders();
  const docs = useDocuments(),
    closing = useRef(false);
  // Drawings and diagrams; the hooks re-render on their changes.
  const boundItems = fileModules.map((m) => m.files.useAll());
  const focused = allPanels(workspace).find((p) => p.id === workspace.focused);
  // A layout's name lasts only while something of it is open.
  const empty = allPanels(workspace).length === 0;
  useEffect(() => {
    if (empty) setLayoutName(null);
  }, [empty]);
  // A comparison saves the document of its file, as in VS Code.
  const active = docs.find(
    (d) =>
      d.id === focused?.active ||
      (!!focused?.active &&
        (d.id === diffDocument(focused.active) ||
          d.id === viewDocument(focused.active))),
  );
  const bound = fileModules
    .map((module) => ({
      module,
      item: module.files.all().find((d) => d.id === focused?.active),
    }))
    .find((b) => b.item) as { module: FileModule; item: BoundFile } | undefined;
  const latest = useRef({
    bounds,
    modifier,
    active,
    bound,
    tab: focused?.active,
  });
  latest.current = { bounds, modifier, active, bound, tab: focused?.active };
  const report = (error: unknown) =>
    setNotice({ text: String(error).replace(/^Error: /, ""), at: Date.now() });
  /** `quiet` leaves a rejected layout change unreported, for optional IDE panels. */
  function dispatch(action: Action, quiet = false) {
    // A Text Editor tab dropped at an edge of a Text Editor divides it into editor groups.
    if (
      action.type === "drop" &&
      action.edge &&
      action.tabId &&
      action.group === undefined &&
      ((pluginOf(action.tabId) === textEditor &&
        textPanel(action.targetPanel)) ||
        codeTarget(action.targetPanel))
    )
      action = { ...action, group: true };
    // A tab added to a guest's floating panel is a guest too.
    if (action.type === "open" && action.mode === "tab") {
      const target = allPanels(state.current).find(
        (p) => p.id === state.current.focused,
      );
      if (target?.tabs.every((t) => guests.current.has(t.id)))
        guests.current.add(action.tab.id);
    }
    try {
      const next = apply(
        state.current,
        action,
        latest.current.bounds,
        pluginLimits(),
      );
      if (!guestsApart(next))
        throw new Error(
          "Beside an IDE, other modules stay in floating panels of their own",
        );
      state.current = next;
      setWorkspace(next);
      // A tab dropped among others takes the place of an empty code or text area there.
      if (action.type === "drop" && action.tabId) {
        const panel = panelWith(action.tabId);
        if (panel && panel.tabs.length > 1)
          dropEmptyArea({
            ...panel,
            tabs: panel.tabs.filter((t) => t.id !== action.tabId),
          });
      }
      return true;
    } catch (error) {
      if (!quiet) report(error);
      return false;
    }
  }
  /**
   * With an IDE in the window, a module added beside it floats in panels of its own: it
   * neither docks nor shares a panel with a part of the IDE.
   */
  function guestsApart(next: Workspace) {
    const panels = allPanels(next);
    if (!panels.some((p) => p.tabs.some((t) => t.plugin === ideProject.id)))
      return true;
    return panels.every((p) => {
      const count = p.tabs.filter((t) => guests.current.has(t.id)).length;
      return count === 0 || (count === p.tabs.length && isFloating(next, p.id));
    });
  }
  const isGuest = (panel: { tabs: { id: string }[] }) =>
    ideOpen() && panel.tabs.every((t) => guests.current.has(t.id));
  function release() {
    held.current = false;
    setControl(false);
  }
  function openLauncher() {
    launcherReturn.current = document.activeElement;
    setLauncher(true);
  }
  /** Cancelling returns focus to where it was, such as the editor or terminal. */
  function closeLauncher() {
    setLauncher(false);
    const previous = launcherReturn.current;
    launcherReturn.current = null;
    setTimeout(() => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    });
  }
  function openPalette(initial = ">") {
    if (document.querySelector("dialog[open]")) return;
    launcherReturn.current = document.activeElement;
    setPalette(initial);
  }
  /** Focus goes back first, so a command acts on the tool that had it. */
  function closePalette(then?: () => void) {
    setPalette(null);
    const previous = launcherReturn.current;
    launcherReturn.current = null;
    setTimeout(() => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
      then?.();
    });
  }
  /** A pick list in the palette; resolves with the chosen ID, or null. */
  function choose(title: string, items: PickItem[], options?: PickOptions) {
    pick?.resolve(null);
    launcherReturn.current = document.activeElement;
    return new Promise<string | null>((resolve) =>
      setPick({ title, items, resolve, options }),
    );
  }
  /** Preferences: Color Theme: the theme under the cursor shows at once, as in VS Code;
   * Escape puts the saved one back. */
  async function chooseTheme() {
    const saved = preferencesRef.current.theme;
    const id = await choose(
      "Select Color Theme",
      THEMES.map((t) => ({
        id: t.id,
        label: t.name,
        detail: t.dark ? "dark" : "light",
      })),
      { selected: saved, preview: (id) => applyTheme(id ?? saved) },
    );
    if (id && id !== preferencesRef.current.theme)
      savePreferences({ ...preferencesRef.current, theme: id });
    else applyTheme(preferencesRef.current.theme);
  }
  /** Preferences: C++ Highlight Theme: as the color theme, it shows at once. */
  async function chooseCppTheme() {
    const saved = preferencesRef.current.ideCppTheme;
    const id = await choose(
      "Select C++ Highlight Theme",
      CPP_THEMES.map((t) => ({ id: t.id, label: t.name })),
      { selected: saved, preview: (id) => setCppTheme(id ?? saved) },
    );
    if (id && id !== preferencesRef.current.ideCppTheme)
      savePreferences({ ...preferencesRef.current, ideCppTheme: id });
    else setCppTheme(preferencesRef.current.ideCppTheme);
  }
  /** Preferences: File Icon Theme: as the color theme, the icons under the cursor show
   * in the Explorer at once; Escape puts the saved ones back. */
  async function chooseIconTheme() {
    const saved = preferencesRef.current.ideIconTheme;
    const id = await choose(
      "Select File Icon Theme",
      ICON_THEMES.map((t) => ({ id: t.id, label: t.name, detail: t.detail })),
      { selected: saved, preview: (id) => setIconTheme(id ?? saved) },
    );
    if (id && id !== preferencesRef.current.ideIconTheme)
      savePreferences({ ...preferencesRef.current, ideIconTheme: id });
    else setIconTheme(preferencesRef.current.ideIconTheme);
  }
  /** Developer: Reload Window: closes everything (asking about unsaved files) and starts
   * the page again; an open IDE comes back on its folder, as in VS Code. */
  async function reloadWindow() {
    if (!isTauri() || closing.current) return;
    closing.current = true;
    try {
      const ids = allPanels(state.current).flatMap((p) =>
        p.tabs.map((t) => t.id),
      );
      if (!(await confirmClose(ids))) return;
      const root = allProjects().find((p) => p.root)?.root ?? null;
      await snapshotQueue.current;
      await native("clear_snapshots");
      await windowBackend.prepareReload(root);
      location.reload();
    } catch (e) {
      report(e);
    } finally {
      closing.current = false;
    }
  }
  /** IDE: Zoom In/Out/Reset: the size of the whole IDE (its code text size), for every window. */
  function zoomIde(step: number | null) {
    const size = preferencesRef.current.ideFontSize;
    const next =
      step === null
        ? IDE_FONT_SIZE.default
        : Math.min(IDE_FONT_SIZE.max, Math.max(IDE_FONT_SIZE.min, size + step));
    if (next !== size)
      savePreferences({ ...preferencesRef.current, ideFontSize: next });
  }
  /** Asks for a template name in the palette; resolves with it, or null. */
  function askTemplateName(existing: string[]) {
    naming?.resolve(null);
    return new Promise<string | null>((resolve) =>
      setNaming({ existing, resolve }),
    );
  }
  /** A yes/no question as a palette pick list; Enter takes `action`. */
  async function confirmPick(title: string, action: string, detail?: string) {
    const answer = await choose(title, [
      { id: "yes", label: action, detail },
      { id: "no", label: "Cancel" },
    ]);
    return answer === "yes";
  }
  function closePick(id: string | null) {
    const resolve = pick?.resolve;
    setPick(null);
    const previous = launcherReturn.current;
    launcherReturn.current = null;
    setTimeout(() => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
      resolve?.(id);
    });
  }
  /**
   * A folder typed or browsed to in the palette, instead of the system's folder dialog. It
   * starts in `start`, else the new terminals' start folder (home when none is set). With
   * `files` it chooses a file.
   */
  function browseFolder(
    title: string,
    options: { files?: boolean; start?: string | null } = {},
  ) {
    browse?.resolve(null);
    launcherReturn.current = document.activeElement;
    return new Promise<string | null>((resolve) =>
      setBrowse({ title, ...options, resolve }),
    );
  }
  function closeBrowse(folder: string | null) {
    const resolve = browse?.resolve;
    setBrowse(null);
    const previous = launcherReturn.current;
    launcherReturn.current = null;
    setTimeout(() => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
      resolve?.(folder);
    });
  }
  const { saveTemplate, openTemplate, deleteTemplate } = createTemplates({
    askTemplateName,
    choose,
    close: (...args) => close(...args),
    confirmPick,
    dispatch,
    latest,
    openIde: (...args) => openIde(...args),
    report,
    setLayoutName,
    state,
  });
  const {
    openFolderIn,
    browseTextFile,
    rememberText,
    openText,
    openTextFolder,
    openTerminal,
    addItems,
    terminalPanel,
  } = createTexts({
    addTab,
    attach,
    browseFolder,
    choose,
    dropEmptyArea,
    guests,
    hasIde: (...args) => hasIde(...args),
    hidden: (...args) => hidden(...args),
    keyLabel: (...args) => keyLabel(...args),
    lastTerminal,
    lastText,
    openAt: (...args) => openAt(...args),
    openIn,
    panelWith: (...args) => panelWith(...args),
    pluginOf: (...args) => pluginOf(...args),
    report,
    state,
    textPanel: (...args) => textPanel(...args),
  });
  const {
    ideOf,
    addable,
    addIde,
    newFile,
    refusal,
    openIde,
    ideRegion,
    blank,
    ideTabs,
  } = createIdes({
    addTab,
    browseFolder,
    choose,
    codePanel: (...args) => codePanel(...args),
    create,
    dispatch,
    hasIde: (...args) => hasIde(...args),
    ideCount: (...args) => ideCount(...args),
    ideOpen: (...args) => ideOpen(...args),
    openAt: (...args) => openAt(...args),
    openIdePanel: (...args) => openIdePanel(...args),
    panelWith: (...args) => panelWith(...args),
    pluginOf: (...args) => pluginOf(...args),
    report,
    sidebarRatio: (...args) => sidebarRatio(...args),
    state,
  });
  const {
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
  } = createEditorGroups({
    close: (...args) => close(...args),
    dispatch,
    emptyArea: (...args) => emptyArea(...args),
    ideRegion,
    keyLabel: (...args) => keyLabel(...args),
    lastCode,
    panelWith: (...args) => panelWith(...args),
    pluginOf: (...args) => pluginOf(...args),
    splitTab,
    state,
  });
  const {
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
  } = createIdePanels({
    attach,
    blank,
    codeGroups,
    codePanel,
    currentProject,
    dispatch,
    isCodeTab,
    latest,
    panelWith: (...args) => panelWith(...args),
    report,
    state,
  });
  const { pluginOf, confirmClose, close, closeModule } = createClosing({
    ask,
    closing,
    codePanel,
    dispatch,
    grouped: (...args) => grouped(...args),
    hasIde: (...args) => hasIde(...args),
    hideAgents,
    ideOf,
    ideRegion,
    ideTabs,
    isCode,
    panelWith: (...args) => panelWith(...args),
    report,
    save,
    snapshotQueue,
    state,
  });
  // With two IDEs the focused one names the window.
  const ideProjectId =
    focused?.tabs.map((tab) => ideOf(tab.id)).find(Boolean) ??
    allPanels(workspace)
      .flatMap((panel) => panel.tabs)
      .find((tab) => tab.plugin === ideProject.id)?.id ??
    null;
  const projectName = useProjectTitle(ideProjectId);
  const windowName = projectName ?? layoutName ?? "Mozaik";
  const windowTitle =
    windowName === "Mozaik" ? windowName : `${windowName} — Mozaik`;
  useEffect(() => {
    document.title = windowTitle;
    if (isTauri()) void getCurrentWindow().setTitle(windowTitle).catch(report);
  }, [windowTitle]);
  const keyLabel = (id: string) => label(keysOf(id), modifierLabel(modifier));
  // The palette: workspace actions, a command per module to add it, then the commands of the
  // modules in the workspace (the focused one first). The IDE's command groups are listed
  // only while an IDE is in the workspace (Debug also while a session runs).
  const ide = palette !== null && ideOpen();
  const commands = appCommands({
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
  });
  const quickModes = useQuickModes(palette !== null);
  /** The focused code editor's file and cursor line, for Debug: Toggle Breakpoint. */
  function editorLine() {
    const id = currentCode();
    const view = id ? viewOf(id) : null;
    const path = id ? getDocument(id).path : null;
    return view && path
      ? {
          path,
          line: view.state.doc.lineAt(view.state.selection.main.head).number,
        }
      : null;
  }
  function saveFocused(as: boolean) {
    const { bound, active } = latest.current;
    if (bound) void bound.module.files.save(bound.item.id, as).catch(report);
    // The IDE's empty code area has nothing to save.
    if (active && !isEmptyArea(active.id)) void save(active.id, as);
  }
  /** A module's yes/no question as a toast; a newer question cancels the one shown. */
  function confirmInCorner(title: string, text: string, action: string) {
    askedInCorner.current?.answer(false);
    return new Promise<boolean>((resolve) => {
      const opener = document.activeElement as HTMLElement | null;
      const question: CornerQuestion = {
        title,
        text,
        action,
        at: Date.now(),
        answer(yes) {
          askedInCorner.current = null;
          setCornerQuestion(null);
          if (opener?.isConnected) opener.focus({ preventScroll: true });
          resolve(yes);
        },
      };
      askedInCorner.current = question;
      setCornerQuestion(question);
    });
  }
  function ask(title: string, message: string, choices: string[]) {
    return new Promise<string>((resolve) =>
      setQuestion({ title, message, choices, resolve }),
    );
  }
  function answer(choice: string) {
    question?.resolve(choice);
    setQuestion(null);
  }
  function attach(
    id: string,
    mode: "auto" | "tab" | "float",
    plugin: PluginDefinition = textEditor,
  ) {
    const existing = allPanels(state.current).find((p) =>
      p.tabs.some((t) => t.id === id),
    );
    if (existing)
      return dispatch({ type: "activate", panelId: existing.id, tabId: id });
    // An IDE is one whole: another one goes to the right of the whole window, not into it.
    const besideIde = plugin === ideProject && hasIde();
    // Its half of the window keeps the sidebar's width: the sidebar's share doubles first.
    const sidebars = besideIde
      ? allPanels(state.current)
          .filter((p) => p.tabs.some((t) => t.plugin === ideProject.id))
          .map((p) => {
            const s = parentOf(state.current.root, p.id);
            return s?.axis === "x" && s.first.id === p.id ? s : null;
          })
          .filter((s) => s !== null)
          .map((s) => ({ id: s.id, ratio: s.ratio }))
      : [];
    for (const s of sidebars)
      dispatch(
        {
          type: "resize",
          splitId: s.id,
          ratio: Math.min(0.6, s.ratio * 2),
        },
        true,
      );
    const opened = dispatch({
      type: "open",
      tab: { id, plugin: plugin.id },
      panelId: crypto.randomUUID(),
      splitId: crypto.randomUUID(),
      mode: besideIde ? "x" : mode,
      ...(besideIde && { whole: true }),
    });
    if (!opened)
      for (const s of sidebars)
        dispatch({ type: "resize", splitId: s.id, ratio: s.ratio }, true);
    return opened;
  }
  const hidden = (id: string) =>
    !allPanels(state.current).some((p) => p.tabs.some((t) => t.id === id));
  /**
   * Adds a tool. A Text Editor in a panel of its own starts as a page without a tab; one
   * added among tabs, or as `newFile` (New File), is an Untitled tab in place of a page.
   */
  async function create(
    mode: AddMode,
    plugin: PluginDefinition = textEditor,
    newFile = false,
    /** For an IDE: the folder chosen in the palette, or null for Empty Project. */
    project?: { root: string | null },
  ) {
    setLauncher(false);
    if (mode === "window") {
      // An empty window is already one of its own.
      if (allPanels(state.current).length)
        return void windowBackend
          .openModule(
            plugin.id,
            plugin.float && {
              width: plugin.float.width,
              height: plugin.float.height + 40, // the top strip
            },
          )
          .catch(report);
      mode = "auto";
    }
    const refused = refusal(plugin);
    if (refused) return report(refused);
    // A single-panel plugin shown in another window focuses that window instead.
    if (plugin.claim && !(await plugin.claim().catch(report))) return;
    const restored = plugin.restore
      ? await plugin.restore().catch((e) => {
          report(e);
          return null;
        })
      : null;
    if (restored?.errors.length) report(restored.errors.join("\n"));
    if (restored?.ids.length) {
      const [first, ...rest] = restored.ids;
      if (!attach(first, mode, plugin)) {
        restored.ids.filter(hidden).forEach((id) => plugin.dispose(id));
        return;
      }
      for (const id of rest)
        if (!attach(id, "tab", plugin) && hidden(id)) plugin.dispose(id);
      return;
    }
    const id = plugin.create();
    if (!attach(id, mode, plugin)) return plugin.dispose(id);
    if (plugin === textEditor) {
      const panel = panelWith(id);
      if (!newFile && panel?.tabs.length === 1) markBlank(id);
      else dropEmptyArea(panel);
    }
    if (plugin === ideProject)
      openIde(
        id,
        project?.root ?? null,
        project !== undefined && !project.root,
      );
  }
  function windowAction(action: "maximize" | "minimize" | "close") {
    if (!isTauri()) return;
    const currentWindow = getCurrentWindow();
    const request =
      action === "maximize"
        ? currentWindow.toggleMaximize()
        : action === "minimize"
          ? currentWindow.minimize()
          : currentWindow.close();
    void request.catch(report);
  }
  /** Files open as code in a window with an IDE, and as text elsewhere. */
  async function open(path?: string) {
    try {
      if (ideOpen()) {
        if (path) return void (await reveal(path));
        const id = await openFile();
        if (id && !place(id, codeEditor) && hidden(id)) codeEditor.dispose(id);
        return;
      }
      const chosen = path ?? (await browseTextFile());
      if (!chosen) return;
      const id = await openFile(chosen);
      if (!id) return;
      rememberText(id);
      if (!attach(id, "tab", textEditor)) {
        if (hidden(id)) textEditor.dispose(id);
        return;
      }
      dropEmptyArea(panelWith(id));
    } catch (e) {
      report(e);
    }
  }
  const panelWith = (tabId: string) =>
    allPanels(state.current).find((p) => p.tabs.some((t) => t.id === tabId));
  const ideCount = () =>
    allPanels(state.current)
      .flatMap((p) => p.tabs)
      .filter((t) => t.plugin === ideProject.id).length;
  const hasIde = () => ideCount() > 0;
  /**
   * While an IDE is open its code area stays, and a Text Editor panel stays a page to write
   * on: neither empty area has a tab to close. An editor group's page closes the group.
   */
  const emptyArea = (id: string) => isEmptyArea(id) || isBlank(id);
  const closable = (id: string) =>
    !isEmptyArea(id) && !(isBlank(id) && !grouped(panelWith(id)));
  /** The editor group around a panel, if it is one of several. */
  const grouped = (panel: PanelNode | undefined) =>
    panel ? groupRoot(state.current.root, panel.id) : null;
  const floats = (panelId: string) =>
    state.current.floating.some((f) => f.panel.id === panelId);
  /**
   * A tab splits off into a new panel beside its own. A Text Editor alone in its panel opens
   * a new, empty editor there instead: each tab owns its document; it splits into editor
   * groups inside its panel, as in Sublime Text. A code editor shows its file in the new
   * group too, as in VS Code.
   */
  const splittable = (id: string, count: number) => {
    const panel = panelWith(id);
    if (!panel || floats(panel.id)) return false;
    const plugin = pluginOf(id);
    return (
      count > 1 ||
      plugin === textEditor ||
      plugin === codeEditor ||
      plugin === codeView
    );
  };
  function splitTab(id: string, axis: "x" | "y", before = false) {
    const panel = panelWith(id);
    if (!panel || !splittable(id, panel.tabs.length)) return;
    const ids = { panelId: crypto.randomUUID(), splitId: crypto.randomUUID() };
    const plugin = pluginOf(id);
    const code = isCode(panel);
    const group = plugin === textEditor || code;
    if (plugin === codeEditor || plugin === codeView) {
      const fresh = createCodeView(viewDocument(id) ?? id);
      if (
        !openAt(panel.id, {
          tab: { id: fresh, plugin: codeView.id },
          ...ids,
          mode: axis,
          before,
          group,
        })
      ) {
        codeView.dispose(fresh);
        report("There is no room to split this panel");
      }
      return;
    }
    if (panel.tabs.length > 1) {
      dispatch({
        type: "drop",
        sourcePanel: panel.id,
        tabId: id,
        targetPanel: panel.id,
        edge: axis === "x" ? "right" : "bottom",
        ...ids,
        group,
      });
      return;
    }
    const fresh = plugin.create();
    // A new editor group is a page to write on.
    if (group) markBlank(fresh);
    if (
      !openAt(panel.id, {
        tab: { id: fresh, plugin: plugin.id },
        ...ids,
        mode: axis,
        group,
      })
    ) {
      plugin.dispose(fresh);
      report("There is no room to split this panel");
    }
  }
  /**
   * A new, empty tab in a panel of text or code editors. In the IDE's empty code area the
   * new code editor takes the area's place.
   */
  function addTab(panelId: string, make?: () => string) {
    const panel = allPanels(state.current).find((p) => p.id === panelId);
    // Whichever tab shows in the code area, a new one there is a code file.
    const plugin = panel?.active
      ? isCode(panel)
        ? codeEditor
        : pluginOf(panel.active)
      : textEditor;
    const id = make ? make() : plugin.create();
    if (
      !openAt(panelId, {
        tab: { id, plugin: plugin.id },
        panelId: crypto.randomUUID(),
        splitId: crypto.randomUUID(),
        mode: "tab",
      })
    )
      return plugin.dispose(id);
    dropEmptyArea(panel);
  }
  /** An empty code or text area gives way to the first tab added to its panel. */
  function dropEmptyArea(panel: PanelNode | undefined) {
    for (const tab of panel?.tabs ?? [])
      if (emptyArea(tab.id)) {
        dispatch({ type: "close", tabId: tab.id });
        pluginOf(tab.id).dispose(tab.id);
      }
  }
  /**
   * From a panel's + menu or folder: the file (without `path`, the one chosen in the
   * dialog) opens as a tab of that panel, as text or code like the panel.
   */
  async function openIn(panelId: string, path?: string) {
    try {
      const panel = allPanels(state.current).find((p) => p.id === panelId);
      const plugin = panel && isCode(panel) ? codeEditor : textEditor;
      // A Text Editor's file is chosen in the palette; a code panel's in the system dialog.
      if (!path && plugin === textEditor) {
        path = (await browseTextFile(panelId)) ?? undefined;
        if (!path) return;
      }
      const id = await openFile(path);
      if (!id) return;
      if (plugin === textEditor) rememberText(id);
      if (panelWith(id)) return void attach(id, "tab", plugin);
      const fresh = allPanels(state.current).find((p) => p.id === panelId);
      if (
        !fresh ||
        !openAt(panelId, {
          tab: { id, plugin: plugin.id },
          panelId: crypto.randomUUID(),
          splitId: crypto.randomUUID(),
          mode: "tab",
        })
      ) {
        if (!attach(id, "tab", plugin) && hidden(id)) plugin.dispose(id);
        return;
      }
      dropEmptyArea(fresh);
    } catch (e) {
      report(e);
    }
  }
  // A panel's folder goes with the panel.
  useEffect(
    () => keepFolders(new Set(allPanels(workspace).map((p) => p.id))),
    [workspace],
  );
  useEffect(() => {
    setPicker((title, items, options) => choose(title, items, options));
    setFolderBrowser((title) => browseFolder(title));
    setReporter(report);
    setConfirm(confirmInCorner);
    setHost({
      showCode: (id, options) => place(id, codeEditor, options?.side),
      showDrawing: (path, options) => {
        const module = fileModules.find((m) => m.files.isPath(path));
        if (!module) return false;
        void module.files
          .openFile(path)
          .then((id) => {
            // An already open drawing is only activated; never dispose it.
            if (
              id &&
              !place(id, module.plugin, options?.side, path) &&
              hidden(id)
            )
              module.plugin.dispose(id);
          })
          .catch(report);
        return true;
      },
      showFile(path, options) {
        const existing = fileTabFor(path);
        const id = existing ?? createFileTab(path);
        const shown = place(id, fileTab, options?.side, path);
        if (!shown && !existing) fileTab.dispose(id);
        return shown;
      },
      keepOpen(id, beside) {
        if (panelWith(id)) return true;
        const panel = panelWith(beside);
        if (!panel) return false;
        dispatch({ type: "activate", panelId: panel.id });
        const opened = dispatch({
          type: "open",
          tab: { id, plugin: codeEditor.id },
          panelId: crypto.randomUUID(),
          splitId: crypto.randomUUID(),
          mode: "tab",
        });
        dispatch({ type: "activate", panelId: panel.id, tabId: beside });
        return opened;
      },
      shows: (id) => !!panelWith(id),
      // A comparison is a tab among the code editors, as in VS Code.
      showDiff(path, staged = false) {
        const existing = diffFor(path, staged);
        const id = existing ?? createDiff(path, staged);
        if (!place(id, diffPlugin, false, path) && !existing)
          diffPlugin.dispose(id);
      },
      showCommitDiff(path, commit) {
        const existing = commitDiffFor(path, commit.hash);
        const id = existing ?? createDiff(path, false, commit);
        if (!place(id, diffPlugin, false, path) && !existing)
          diffPlugin.dispose(id);
      },
      showCoverage(project, path) {
        const existing = coverageTabFor(path);
        const id = existing ?? createCoverageTab(project, path);
        if (!place(id, coveragePlugin, false, path) && !existing)
          coveragePlugin.dispose(id);
      },
      showProblems(path) {
        const id = showPanel(path ?? null, "problems", true);
        if (!id) report("There is no room for the IDE panel here");
      },
      showPanel: (path, view, channel) => showPanel(path, view, false, channel),
      openTerminal(folder) {
        const id = showPanel(folder, "terminal", true, undefined, folder);
        if (!id) report("There is no room for the IDE panel here");
      },
      revealInFileManager(folder) {
        // Beside an IDE a File Manager floats as a guest.
        const id = createFileManager(folder);
        guests.current.add(id);
        if (!attach(id, "float", fileManager)) fileManager.dispose(id);
      },
      pick: (title, items, options) => choose(title, items, options),
      browseFolder: (title) => browseFolder(title),
      quickOpen: (prefix) => openPalette(prefix),
      openSettings: () => setSettings("ide"),
      closeTab: (id) => void close([id]),
      closeDeleted(paths) {
        const gone = (id: string | null) => {
          if (!id || !hasDocument(id)) return false;
          const doc = getDocument(id);
          return (
            !!doc.path &&
            !dirty(doc) &&
            paths.some((root) => within(root, doc.path!))
          );
        };
        const ids = allPanels(state.current)
          .flatMap((p) => p.tabs)
          .filter((t) => {
            const plugin = pluginOf(t.id);
            if (plugin === codeView) return gone(viewDocument(t.id));
            return (
              (plugin === codeEditor || plugin === textEditor) &&
              !isEmptyArea(t.id) &&
              gone(t.id)
            );
          })
          .map((t) => t.id);
        if (ids.length) void close(ids);
      },
      hideAgents,
      closeIde: (project) => void close(ideTabs(project)),
      ask,
      // IDE messages go to Output → IDE and the IDE status bar, not over the workspace;
      // without a status bar they are a notice as before.
      report(error) {
        logMessage(message(error));
        if (!hasStatus()) report(error);
      },
    });
    beforeSave.add(formatBeforeSave);
    afterSave.add(analyzeAfterSave);
    if (isTauri()) void loadAnalysis().catch(() => {});
    return () => {
      setHost(null);
      setPicker(null);
      setFolderBrowser(null);
      setReporter(null);
      setConfirm(null);
      beforeSave.delete(formatBeforeSave);
      afterSave.delete(analyzeAfterSave);
    };
  }, []);
  useEffect(() => {
    if (!focused) return;
    const plugin = focused.tabs.find((t) => t.id === focused.active)?.plugin;
    if (plugin && isCodeTab(plugin) && plugin !== codeEditor.id)
      lastCode.current = focused.id;
    if (plugin === textEditor.id) lastText.current = focused.id;
    if (plugin === terminal.id) lastTerminal.current = focused.id;
    const shown =
      plugin === codeEditor.id
        ? focused.active
        : plugin === codeView.id
          ? viewDocument(focused.active)
          : null;
    if (shown) {
      lastCode.current = focused.id;
      const path = hasDocument(shown) ? getDocument(shown).path : null;
      noteProject((path && projectFor(path)?.id) || null);
    } else if (focused.active) noteProject(ideOf(focused.active));
  }, [focused?.id, focused?.active]);
  /** Opens a drawing or diagram file; `null` shows the module's open dialog. */
  async function openBound(module: FileModule, path: string | null = null) {
    try {
      const id = await module.files.openFile(path);
      // An already open file is only activated; never dispose it.
      const shown =
        !id ||
        (ideOpen()
          ? place(id, module.plugin, false, path)
          : attach(id, "tab", module.plugin));
      if (id && !shown && hidden(id)) module.plugin.dispose(id);
    } catch (e) {
      report(e);
    }
  }
  async function save(id: string, as = false) {
    try {
      return await saveDocument(id, as);
    } catch (e) {
      report(e);
      return false;
    }
  }
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setBounds({
        x: 0,
        y: 0,
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    function down(event: KeyboardEvent) {
      // Only the WebView's reload is stopped: the event still reaches the File Manager's
      // Refresh and a terminal's shell.
      if (reloadsPage(event)) event.preventDefault();
      const modifier = latest.current.modifier;
      // Ctrl+Shift held lets a panel's grip move the whole panel.
      setControl(event.key !== "Escape" && moveKeys(event));
      if (isModifierKey(event, modifier)) {
        if (!event.getModifierState("AltGraph")) {
          held.current = true;
          // A bare Alt press would otherwise move focus to the WebView's menu handling.
          if (modifier === "AltLeft") event.preventDefault();
        }
        return;
      }
      // A keyup missed while another application had focus reads as released here.
      if (held.current && !modifierDown(event, modifier)) held.current = false;
      const workspace = command(event, modifier, held.current);
      if (workspace) {
        // Taken before any module sees it: no shell byte, editor command or drawing tool.
        event.preventDefault();
        event.stopPropagation();
        if (document.querySelector("dialog[open]")) return;
        const id = neighbor(
          state.current,
          latest.current.bounds,
          workspace.edge,
          pluginLimits(),
        );
        if (id) dispatch({ type: "activate", panelId: id });
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      // Debug keys (F5, F10, …) act while they have something to do, except in a terminal,
      // File Manager, drawing or calculator, which keep their own F keys.
      const debugKey = DEBUG_KEYS.find((id) => matches(event, id));
      if (debugKey) {
        const run =
          (ideOpen() && enabled("debugging")) || isDebugging()
            ? debugShortcut(debugKey, editorLine())
            : null;
        const target = event.target as Element | null;
        if (
          run &&
          !target?.closest?.(
            '.terminal-host, .excalidraw, .calculator, .panel[data-plugin="file-manager"]',
          )
        ) {
          event.preventDefault();
          event.stopPropagation();
          void Promise.resolve().then(run).catch(report);
          return;
        }
      }
      const actions: [string, () => void][] = [
        ["launcher", openLauncher],
        ["module.close", () => void closeModule()],
        ["window.close", () => windowAction("close")],
        ["window.minimize", () => windowAction("minimize")],
        ["window", () => void windowBackend.open().catch(report)],
        ["new", () => newFile("tab")],
        ["new.split", () => newFile("auto")],
        [
          "open",
          () => {
            const { bound } = latest.current;
            void (bound ? openBound(bound.module) : open());
          },
        ],
        ["save", () => saveFocused(false)],
        ["save.as", () => saveFocused(true)],
        [
          "close",
          () => void (latest.current.tab && close([latest.current.tab])),
        ],
        ["settings", () => setSettings("general")],
        ["view.terminal", toggleTerminal],
        ["view.explorer", () => showSidebar("explorer")],
        ["view.search", () => showSidebar("search")],
        ["view.scm", () => showSidebar("scm")],
        ["view.debug", () => showSidebar("debug")],
        ["ide.zoom.in", () => ideOpen() && zoomIde(1)],
        ["ide.zoom.out", () => ideOpen() && zoomIde(-1)],
        [
          "code.split.right",
          () => {
            const panel = codePanel();
            if (panel && !emptyArea(panel.active)) splitTab(panel.active, "x");
          },
        ],
        ["code.group.1", () => focusGroup(0)],
        ["code.group.2", () => focusGroup(1)],
        ["code.group.3", () => focusGroup(2)],
        ["code.move.next", () => moveTab(1)],
        ["code.move.previous", () => moveTab(-1)],
        ["palette", () => openPalette(">")],
        ["palette.files", () => openPalette("")],
        ["palette.symbols", () => openPalette("@")],
      ];
      const found = actions.find(([id]) => matches(event, id));
      if (!found) return;
      // Editor group keys belong to the code area; elsewhere they stay with the module.
      if (
        /^code\.(split|group|move)/.test(found[0]) &&
        !allPanels(state.current).some(
          (p) => p.id === state.current.focused && isCode(p),
        )
      )
        return;
      const target = event.target as Element | null;
      // While a drawing has focus, Excalidraw keeps its command palette (Ctrl+Shift+P), font
      // size (Ctrl+Shift+,) and image export (Ctrl+Shift+E), and the IDE's view keys
      // (Ctrl+Shift+D/F/G…) stay with it.
      if (
        (found[0].startsWith("palette") ||
          found[0] === "settings" ||
          found[0] === "window.close" ||
          /^view\.(explorer|search|scm|debug)$/.test(found[0])) &&
        target?.closest?.(".excalidraw")
      )
        return;
      // Without an IDE, the view keys stay with the focused module.
      if (/^view\.(explorer|search|scm|debug)$/.test(found[0]) && !ideOpen())
        return;
      // A terminal copies its selection with Ctrl+Shift+C, as terminals do; without a
      // selection the panel closes.
      if (
        found[0] === "module.close" &&
        target?.closest?.(".terminal-host")?.querySelector("[data-selection]")
      )
        return;
      // Shell line editing owns plain Ctrl+letter keys inside a terminal, such as Ctrl+N/O/S/W
      // (next, operate, XOFF, word).
      const combo = parse(keysOf(found[0]))!;
      if (
        combo.ctrl &&
        !combo.alt &&
        !combo.shift &&
        /^[A-Z]$/.test(combo.key) &&
        (event.target as Element | null)?.closest?.(".terminal-host")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      found[1]();
    }
    const up = (e: KeyboardEvent) => {
      setControl(moveKeys(e));
      if (isModifierKey(e, latest.current.modifier)) held.current = false;
    };
    const hidden = () => {
      if (document.hidden) release();
    };
    // After the modules: a find key nothing took must not open the WebView's find bar.
    const findBar = (e: KeyboardEvent) => {
      if (opensFindBar(e)) e.preventDefault();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keydown", findBar);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keydown", findBar);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  function applyPreferences(next: Preferences) {
    preferencesRef.current = next;
    setPreferences(next);
    applyTheme(next.theme);
    document.documentElement.style.setProperty(
      "--ide-font-size",
      `${next.ideFontSize}px`,
    );
    setIdeZoom(next.ideFontSize / IDE_FONT_SIZE.default);
    setCustom(next.keybindings);
    setTodoTags(next.todoTags);
    setDisabledFeatures(next.ideDisabledFeatures ?? []);
    setIconTheme(next.ideIconTheme ?? DEFAULT_ICON_THEME);
    setPinsPlacement(next.pinsPlacement ?? "menu");
    setMinimap({
      shown: next.ideMinimap ?? true,
      width: next.ideMinimapWidth ?? MINIMAP_WIDTH.default,
      scale: next.ideMinimapScale ?? 1,
    });
    setCppTheme(next.ideCppTheme);
    setDiffChangesOnly(next.ideDiffChangesOnly ?? false);
    setScrollback(next.terminalScrollback ?? SCROLLBACK.default);
    document.documentElement.style.setProperty(
      "--palette-zoom",
      String((next.paletteSize ?? 100) / 100),
    );
    setWordWrap(next.wordWrap);
    applyFonts(next.fonts);
    applyFontSizes(next.fontSizes ?? defaultFontSizes);
    document.documentElement.style.setProperty(
      "--window-opacity",
      String(next.opacity),
    );
  }
  function showWindow() {
    if (!isTauri()) return;
    const current = getCurrentWindow();
    void current
      .show()
      .then(() => current.setFocus())
      .catch(report);
  }
  function savePreferences(next: Preferences) {
    applyPreferences(next);
    void preferencesBackend.set(next).catch(report);
  }
  useEffect(() => {
    void preferencesBackend
      .get()
      .then(applyPreferences)
      .catch(report)
      // The window starts hidden (no white WebView surface); it shows in its theme.
      .finally(showWindow);
    // Settings changed in any window apply to every window.
    const unlisten = preferencesBackend.onChange(applyPreferences);
    return () => void unlisten.then((fn) => fn());
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    void native<Modifier>("get_modifier").then(setModifier).catch(report);
    void native<Recovery[]>("list_recovery").then(setRecoveries).catch(report);
    const cleanups: (() => void)[] = [];
    let disposed = false;
    function add(unlisten: () => void) {
      if (disposed) unlisten();
      else cleanups.push(unlisten);
    }
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        if (closing.current) return;
        closing.current = true;
        try {
          const ids = allPanels(state.current).flatMap((p) =>
            p.tabs.map((t) => t.id),
          );
          // Task agents belong to the application: only the last window's close ends them,
          // and only after the user chose so (docs/decisions/036-tasks-agent-board.md).
          const agents = await taskAgentsBackend.active();
          if (
            agents &&
            (await ask(
              "Coding agents are running",
              "Task agents are still working. Closing Mozaik stops them.",
              ["Back to Work", "Stop Agents and Exit"],
            )) !== "Stop Agents and Exit"
          )
            return;
          if (await confirmClose(ids)) {
            if (agents) await taskAgentsBackend.stopAll();
            await snapshotQueue.current;
            await native("clear_snapshots");
            // Drawings of the last window are reopened by the next session.
            await drawingsBackend.closeWindow().catch(report);
            await getCurrentWindow().destroy();
          }
        } catch (e) {
          report(e);
        } finally {
          closing.current = false;
        }
      })
      .then(add)
      .catch(report);
    // Another window asked this one to show its single-panel plugin (for example Tasks).
    void getCurrentWebviewWindow()
      .listen<string>("focus-plugin", (event) => {
        const plugin = registry.get(event.payload);
        if (plugin) void create("tab", plugin);
      })
      .then(add)
      .catch(report);
    // `mozaik -t <file>` in one of this window's terminals: beside that Terminal tab, or
    // in the code editors when an IDE terminal or coding agent ran it.
    void getCurrentWebviewWindow()
      .listen<TextRequest>("text-request", (event) => {
        const { terminal: session, path } = event.payload;
        const panel = panelWith(session);
        const options = { outside: false };
        if (panel && pluginOf(session) === terminal)
          void openText([path], undefined, undefined, {
            ...options,
            into: panel.id,
          }).catch(report);
        else if (ideOpen()) void reveal(path).catch(report);
        else void openText([path], undefined, undefined, options).catch(report);
      })
      .then(add)
      .catch(report);
    // Another window was asked to open a drawing or diagram this one already shows.
    void getCurrentWebviewWindow()
      .listen<string>("focus-drawing", (event) => {
        for (const module of fileModules) {
          const id = module.files.findByPath(event.payload);
          if (id) attach(id, "tab", module.plugin);
        }
      })
      .then(add)
      .catch(report);
    void getCurrentWindow()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop")
          void (async () => {
            // Native drop positions are physical pixels; the workspace uses CSS pixels.
            const scale = await getCurrentWindow().scaleFactor();
            if (event.payload.type !== "drop") return;
            const x = event.payload.position.x / scale,
              y = event.payload.position.y / scale;
            const target = document
              .elementFromPoint(x, y)
              ?.closest<HTMLElement>("[data-panel]");
            if (target)
              dispatch({ type: "activate", panelId: target.dataset.panel! });
            const panel = allPanels(state.current).find(
              (p) => p.id === target?.dataset.panel,
            );
            const drawing =
              panel?.tabs.find((t) => t.id === panel.active)?.plugin ===
              excalidraw.id
                ? panel.active
                : null;
            const images: string[] = [];
            for (const path of event.payload.paths) {
              const module = fileModules.find((m) => m.files.isPath(path));
              if (module) await openBound(module, path);
              else if (drawing && imageType(path)) images.push(path);
              else await open(path);
            }
            // Images dropped onto a drawing go to Excalidraw's own image drop at that point.
            if (drawing && images.length) {
              const { dropFiles } =
                await import("./plugins/excalidraw/runtime");
              const files = await Promise.all(
                images.map(
                  async (path) =>
                    new File(
                      [await drawingsBackend.readImage(path)],
                      path.split(/[\\/]/).pop()!,
                      { type: imageType(path)! },
                    ),
                ),
              );
              dropFiles(drawing, files, x, y);
            }
          })().catch(report);
      })
      .then(add)
      .catch(report);
    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    for (const doc of docs)
      void native("watch_document", { id: doc.id, path: doc.path }).catch(
        report,
      );
  }, [docs.map((d) => `${d.id}:${d.path}`).join("|")]);
  const boundList = boundItems.flat();
  useEffect(() => {
    if (!isTauri()) return;
    for (const d of boundList)
      void native("watch_document", { id: d.id, path: d.path }).catch(report);
  }, [boundList.map((d) => `${d.id}:${d.path}`).join("|")]);
  // Rust keeps this window's file-bound drawings and diagrams, in tab order, for the next
  // session.
  const tabs = allPanels(workspace).flatMap((p) => p.tabs);
  const openPaths = fileModules.map((_, index) =>
    tabs
      .map((t) => boundItems[index].find((d) => d.id === t.id)?.path)
      .filter((path): path is string => !!path),
  );
  useEffect(() => {
    if (isTauri())
      fileModules.forEach(
        (module, index) =>
          void drawingsBackend
            .setOpen(openPaths[index], module.files.kind)
            .catch(report),
      );
  }, [openPaths.map((paths) => paths.join("\n")).join("\0")]);
  useEffect(() => {
    setTextOpener({
      open: (paths, panelId, from) =>
        void openText(paths, panelId, from).catch(report),
      openFolder: openTextFolder,
      accepts: textPanel,
      report,
    });
    setTerminalOpener(openTerminal);
    // A Markdown preview's link: beside code as code (pictures as file tabs), else as text.
    setMarkdownLinkOpener((from, path) => {
      const panel = panelWith(from);
      if (panel && isCode(panel)) return void reveal(path).catch(report);
      // Never in another application: a link's text and tooltip can name another file, and
      // types such as .rdp, .iqy or .docm are not programs yet act on their own.
      void openText([path], panel?.id, undefined, { outside: false }).catch(
        report,
      );
    });
    return () => {
      setMarkdownLinkOpener(null);
      setTextOpener(null);
      setTerminalOpener(null);
    };
  }, []);
  // A window opened for a folder (File Manager's Open in IDE, `mozaik -i`) starts with an
  // IDE on it; one opened for a file (`mozaik -t` outside a Mozaik terminal) shows it, and
  // one opened for a module (Ctrl+Shift+Enter in the launcher) holds that module.
  useEffect(() => {
    if (!isTauri()) return;
    void windowBackend
      .takeStart()
      .then((start) => {
        if (!start) return;
        if (start.kind === "text")
          return openText([start.path], undefined, undefined, {
            outside: false,
          });
        if (start.kind === "module") {
          const plugin = addable().find((p) => p.id === start.path);
          return plugin && create("auto", plugin);
        }
        const id = ideProject.create();
        if (attach(id, "auto", ideProject)) openIde(id, start.path);
        else ideProject.dispose(id);
      })
      .catch(report);
  }, []);
  useEffect(() => {
    setModuleFiles(fileModules.map((module) => module.files));
    const unsubscribe = fileModules.map((module) => {
      module.files.setOpener((path) => void openBound(module, path));
      return module.files.onError(report);
    });
    return () => {
      setModuleFiles([]);
      fileModules.forEach((module) => module.files.setOpener(null));
      unsubscribe.forEach((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    const written = new Map<string, number>();
    // Periodic checkpoints also protect continuous typing; never write per keystroke.
    const timer = window.setInterval(() => {
      if (closing.current) return;
      snapshotQueue.current = snapshotQueue.current
        .then(async () => {
          if (closing.current) return;
          const live = new Set(
            [
              ...allDocuments(),
              ...fileModules.flatMap((m) => m.files.all()),
            ].map((d) => d.id),
          );
          for (const id of written.keys()) {
            if (!live.has(id)) written.delete(id);
          }
          for (const doc of allDocuments()) {
            if (written.get(doc.id) === doc.generation) continue;
            await native(
              dirty(doc) ? "write_snapshot" : "remove_snapshot",
              dirty(doc)
                ? {
                    id: doc.id,
                    snapshot: {
                      name: doc.name,
                      text: doc.text,
                      bom: doc.bom,
                      ending: doc.ending,
                    },
                  }
                : { id: doc.id },
            );
            written.set(doc.id, doc.generation);
          }
          for (const module of fileModules)
            for (const d of module.files.all()) {
              if (written.get(d.id) === d.generation) continue;
              await native(
                boundDirty(d) ? "write_snapshot" : "remove_snapshot",
                boundDirty(d)
                  ? {
                      id: d.id,
                      snapshot: {
                        name: d.name,
                        text: d.text,
                        bom: d.bom,
                        ending: d.ending,
                        kind: module.snapshot,
                      },
                    }
                  : { id: d.id },
              );
              written.set(d.id, d.generation);
            }
        })
        .catch(report);
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let running = false,
      disposed = false,
      pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      if (disposed) return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        for (const doc of allDocuments()) {
          // A deleted file is checked again: it may come back (Undo, a checkout).
          if (!doc.path || (doc.conflict && doc.conflict !== DELETED_ON_DISK))
            continue;
          try {
            await checkExternal(doc.id);
            if (
              hasDocument(doc.id) &&
              getDocument(doc.id).conflict === DELETED_ON_DISK
            )
              updateDocument(doc.id, { conflict: null });
          } catch (e) {
            if (!hasDocument(doc.id)) continue;
            const conflict = /File is missing/.test(String(e))
              ? DELETED_ON_DISK
              : String(e);
            if (getDocument(doc.id).conflict !== conflict)
              updateDocument(doc.id, { conflict });
          }
        }
        for (const module of fileModules)
          for (const d of module.files.all()) {
            if (!d.path || d.conflict) continue;
            try {
              await module.files.check(d.id);
            } catch (e) {
              if (module.files.has(d.id))
                module.files.update(d.id, {
                  conflict: String(e).replace(/^Error: /, ""),
                });
            }
          }
      } finally {
        running = false;
        if (pending) {
          pending = false;
          void check();
        }
      }
    }
    const registered = listen("disk-change", () => {
      clearTimeout(timer);
      timer = setTimeout(() => void check(), 150);
    });
    const errors = listen<string>("watch-error", (event) =>
      report(event.payload),
    );
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      clearTimeout(timer);
      void registered.then((fn) => fn());
      void errors.then((fn) => fn());
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  async function recover(item: Recovery) {
    const module = fileModules.find((m) => m.snapshot === item.kind);
    if (module && ideOpen())
      return report(
        `A window with an IDE holds only the IDE. Recover ${item.name} in a new window.`,
      );
    if (module) {
      // A recovered drawing or diagram is new and unsaved; it never writes to the original.
      const id = module.files.create({
        name: `${module.files.baseName(item.name)} (recovered)`,
        text: item.text,
        bom: item.bom,
        ending: item.ending,
      });
      if (attach(id, "tab", module.plugin)) {
        await native("write_snapshot", { id, snapshot: item });
        await native("discard_recovery", { key: item.key });
        setRecoveries((list) => list.filter((r) => r.key !== item.key));
      } else module.plugin.dispose(id);
      return;
    }
    const id = createDocument({
      name: `${item.name} (recovered)`,
      text: item.text,
      bom: item.bom,
      ending: item.ending,
    });
    if (ideOpen() ? place(id, codeEditor) : attach(id, "tab")) {
      // Keep the original snapshot until the recovered document has its own durable snapshot.
      await native("write_snapshot", { id, snapshot: item });
      await native("discard_recovery", { key: item.key });
      setRecoveries((list) => list.filter((r) => r.key !== item.key));
    } else if (hidden(id)) textEditor.dispose(id);
  }
  return (
    <main
      className={`shell${preferences.topBar === false ? " without-top-bar" : ""}`}
      data-tauri-drag-region
    >
      {/* The status line doubles as the window's drag strip (double-click maximizes). Its
          centered command control opens the existing palette over the same place. Settings
          → General → Window (or View: Toggle Top Bar) hides it for tiling window managers. */}
      {preferences.topBar !== false && (
        <header
          className="titlebar status"
          data-tauri-drag-region
          onDoubleClick={() => windowAction("maximize")}
        >
          <span className="status-left" data-tauri-drag-region>
            <button
              className="status-logo"
              aria-label="About Mozaik"
              title="About Mozaik"
              onClick={() => setAbout(true)}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <img src="/mozaik.svg" alt="" draggable={false} />
            </button>
          </span>
          <button
            className="command-center"
            aria-label="Open command palette"
            title={`${windowName} — ${keyLabel("palette")}`}
            onClick={() => openPalette(">")}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <SearchIcon />
            <span>{projectName ?? "Command Palette"}</span>
          </button>
          <span className="status-right" data-tauri-drag-region>
            <Clock />
          </span>
        </header>
      )}
      {/* Messages lie over the bottom-right corner instead of pushing the panels down. A
          plain notice goes by itself; recovery and a file conflict wait for a choice. */}
      <div className="toasts">
        <Toast value={recoveries.length ? recoveries : null}>
          {(items) => (
            <>
              <span className="toast-title">Recoverable work</span>
              {items.map((item) => (
                <div key={item.key} className="toast-row">
                  <span>{item.name}</span>
                  <button onClick={() => void recover(item).catch(report)}>
                    Recover
                  </button>
                  <button
                    onClick={() =>
                      void (async () => {
                        if (
                          (await ask(
                            "Discard recovery",
                            `Permanently discard ${item.name}?`,
                            ["Discard", "Cancel"],
                          )) === "Discard"
                        ) {
                          await native("discard_recovery", { key: item.key });
                          setRecoveries((list) =>
                            list.filter((r) => r.key !== item.key),
                          );
                        }
                      })().catch(report)
                    }
                  >
                    Discard
                  </button>
                </div>
              ))}
            </>
          )}
        </Toast>
        <Toast value={active?.conflict ? active : null}>
          {(doc) => (
            <>
              <span className="toast-title">{doc.name}</span>
              <span className="toast-text">{doc.conflict}</span>
              <div className="toast-actions">
                <button onClick={() => void save(doc.id, true)}>Save As</button>
                {doc.conflict !== DELETED_ON_DISK && (
                  <button
                    onClick={() =>
                      void (async () => {
                        if (
                          dirty(getDocument(doc.id)) &&
                          (await ask(
                            "Reload file",
                            "Discard local edits and reload the disk version?",
                            ["Reload", "Cancel"],
                          )) !== "Reload"
                        )
                          return;
                        const file = await native<FileData>("read_file", {
                          path: doc.path,
                        });
                        updateDocument(doc.id, {
                          ...file,
                          saved: file.text,
                          conflict: null,
                        });
                      })().catch(report)
                    }
                  >
                    Reload
                  </button>
                )}
              </div>
            </>
          )}
        </Toast>
        {/* Its user pressed something to get here, so it takes the focus (the button that changes nothing). */}
        <Toast value={cornerQuestion}>
          {(question) => (
            <div
              key={question.at}
              className="toast-question"
              role="group"
              aria-label={question.title}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                question.answer(false);
              }}
            >
              <span className="toast-title">{question.title}</span>
              <span className="toast-text">{question.text}</span>
              <div className="toast-actions">
                <button autoFocus onClick={() => question.answer(false)}>
                  Keep as is
                </button>
                <button
                  className="primary"
                  onClick={() => question.answer(true)}
                >
                  {question.action}
                </button>
              </div>
            </div>
          )}
        </Toast>
        <Toast
          value={notice}
          duration={notice ? readingTime(notice.text) : undefined}
          onExpire={() => setNotice(null)}
        >
          {({ text }) => (
            <>
              <span className="toast-text">{text}</span>
              <button
                className="toast-close"
                aria-label="Dismiss notification"
                onClick={() => setNotice(null)}
              >
                ×
              </button>
            </>
          )}
        </Toast>
      </div>
      <DebugToolbar />
      <FixPreview />
      <div className="workspace-area" ref={area}>
        {workspace.root || workspace.floating.length ? (
          <WorkspaceView
            state={workspace}
            bounds={bounds}
            control={control}
            limits={pluginLimits()}
            dispatch={dispatch}
            close={(ids) => void close(ids)}
            closable={closable}
            dockable={(panel) => !isGuest(panel)}
            ide={hasIde()}
            // A Text Editor's page has no tab to close: its button closes the panel.
            closePanel={(panel) =>
              isBlank(panel.active)
                ? () =>
                    void close(
                      panel.tabs.map((t) => t.id),
                      false,
                    )
                : // An empty editor group goes while another stays.
                  isEmptyArea(panel.active) && codeGroups().length > 1
                  ? () => void close(panel.tabs.map((t) => t.id))
                  : null
            }
            tools={(panel) =>
              isCode(panel) && enabled("agents") && !agentsShown()
                ? AGENTS.map((agent) => (
                    <AgentButton
                      key={agent.id}
                      agent={agent.id}
                      label={`Open ${agent.name}`}
                      count={agentSessions(agent.id)}
                      pressed={false}
                      onClick={() => openAgent(agent.id)}
                    />
                  ))
                : null
            }
            split={splitTab}
            splittable={splittable}
            addTab={addTab}
            addItems={addItems}
            addLabel={(panelId) =>
              terminalPanel(panelId) ? "New Terminal" : "New File or Open File"
            }
            aside={(panelId, tabId) =>
              pluginOf(tabId) === textEditor && (
                <FolderSidebar
                  panel={panelId}
                  onOpen={(path) => void openIn(panelId, path)}
                />
              )
            }
            canAdd={(id) =>
              pluginOf(id) === textEditor ||
              pluginOf(id) === terminal ||
              isCodeTab(pluginOf(id).id)
            }
            hidden={(id) =>
              isEmptyArea(id) ||
              (isBlank(id) && !folderOf(panelWith(id)?.id ?? ""))
            }
            // A page with a folder beside it shows a tab named after the folder.
            label={(panelId, id) =>
              isBlank(id) ? (folderOf(panelId)?.name ?? null) : null
            }
          />
        ) : (
          <section className="empty">
            <img className="workspace-mark" src="/mozaik.svg" alt="" />
            <h1>A little space to think.</h1>
            <p>
              Press <kbd>{keyLabel("palette")}</kbd> for commands.
            </p>
          </section>
        )}
      </div>
      {launcher && (
        <Launcher
          plugins={addable()}
          onPick={(plugin, mode) => {
            // An IDE for a new window asks for its folder first (`addIde`).
            if (plugin === ideProject && mode === "window") {
              setLauncher(false);
              void addIde(mode);
            } else void create(mode, plugin);
          }}
          onCancel={closeLauncher}
        />
      )}
      {palette !== null && (
        <CommandPalette
          commands={commands}
          modes={quickModes}
          initial={palette}
          onPick={(command, mode) => closePalette(() => command.run(mode))}
          onCancel={() => closePalette()}
        />
      )}
      {pick && (
        <CommandPalette
          key={pick.title}
          title={pick.title}
          selected={pick.options?.selected}
          onActive={pick.options?.preview}
          commands={pick.items.map((item) => ({ ...item, run: () => {} }))}
          onPick={(item) => closePick(item.id)}
          onCancel={() => closePick(null)}
        />
      )}
      {browse && (
        <FolderBrowser
          key={browse.title}
          title={browse.title}
          files={browse.files}
          start={browse.start ?? preferences.terminalFolder}
          onPick={(folder) => closeBrowse(folder)}
          onCancel={() => closeBrowse(null)}
        />
      )}
      {settings && (
        <Settings
          tab={settings}
          modifier={modifier}
          preferences={preferences}
          ask={ask}
          onClose={() => setSettings(null)}
          onSave={(draft) => {
            if (draft.modifier !== modifier) {
              release();
              setModifier(draft.modifier);
              if (isTauri())
                void native("set_modifier", { modifier: draft.modifier }).catch(
                  report,
                );
            }
            savePreferences(draft.preferences);
          }}
        />
      )}
      {naming && (
        <NamePrompt
          title="Save Layout as Template"
          placeholder="Template name"
          maxLength={60}
          action={(name) =>
            naming.existing.some((e) => e.toLowerCase() === name.toLowerCase())
              ? `Replace the template “${name}” with this layout`
              : `Save this layout as “${name}”`
          }
          existing={naming.existing}
          existingCaption="saved templates"
          onSubmit={(name) => {
            setNaming(null);
            naming.resolve(name);
          }}
          onCancel={() => {
            setNaming(null);
            naming.resolve(null);
          }}
        />
      )}
      {about && <AboutDialog onClose={() => setAbout(false)} />}
      {question && (
        <Dialog title={question.title} onCancel={() => answer("Cancel")}>
          <p>{question.message}</p>
          <div className="dialog-actions">
            {question.choices.map((choice) => (
              <button key={choice} onClick={() => answer(choice)}>
                {choice}
              </button>
            ))}
          </div>
        </Dialog>
      )}
    </main>
  );
}
