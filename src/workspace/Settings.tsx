import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Dialog } from "../components/Dialog";
import { native } from "../services/native";
import {
  type FontPreferences,
  type Preferences,
} from "../services/preferences";
import { loadShells, type ShellChoices } from "../terminal-core/ShellSetting";
import {
  loadSettings,
  saveCMakeSettings,
  useCMakeStore,
} from "../plugins/ide/build/cmake";
import { message } from "../plugins/ide/editor/editors";
import { analysisBackend } from "../services/analysis";
import {
  loadInfo as loadAnalysis,
  setInfo as setAnalysisInfo,
  useAnalysisInfo,
} from "../plugins/ide/analysis/analysis";
import { restart as restartClangd } from "../plugins/ide/editor/lsp";
import { loadRustSettings, saveRustSettings } from "../plugins/ide/build/cargo";
import { allProjects } from "../plugins/ide/project/projects";
import { validFont } from "./fonts";
import { applyTheme } from "./themes";
import { setIconTheme } from "../plugins/ide/project/fileIcons";
import { setCppTheme } from "../plugins/ide/editor/cppThemes";
import { modifierLabel, type Modifier } from "./shortcuts";
import {
  type Tab,
  type Draft,
  type Item,
  tabName,
  TABS,
} from "./settingsParts";
import { languageFields } from "./settingsLanguages";
import { fontFields } from "./settingsFonts";
import { generalSettings } from "./settingsGeneral";
import { ideSettings } from "./settingsIde";
import { moduleSettings } from "./settingsModules";

export function Settings({
  tab: initialTab = "general",
  modifier,
  preferences,
  onSave,
  onClose,
  ask,
}: {
  /** The tab shown first. */
  tab?: Tab;
  modifier: Modifier;
  preferences: Preferences;
  onSave: (draft: Draft) => void;
  onClose: () => void;
  ask: (title: string, message: string, choices: string[]) => Promise<string>;
}) {
  const initial: Draft = {
    modifier,
    preferences,
    shell: null,
    cmake: null,
    analysis: null,
    rust: null,
  };
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [shells, setShells] = useState<ShellChoices | null>(null);
  const [error, setError] = useState("");
  // Shown at the CMake values; the rest of the settings work without them.
  const [cmakeError, setCMakeError] = useState("");
  const { settings: cmakeInfo } = useCMakeStore();
  const analysisInfo = useAnalysisInfo();
  const [analysisError, setAnalysisError] = useState("");
  const [rustError, setRustError] = useState("");
  const fail = (e: unknown) => setError(message(e));
  useEffect(() => {
    if (isTauri())
      void loadShells()
        .then((choices) => {
          setShells(choices);
          const known = (d: Draft) => ({ ...d, shell: choices.selected });
          setBase(known);
          setDraft(known);
        })
        .catch(fail);
    void loadAnalysis(true)
      .then((info) => {
        const known = (d: Draft) => ({ ...d, analysis: info.settings });
        setBase(known);
        setDraft(known);
      })
      .catch((e) => setAnalysisError(message(e)));
    void loadSettings(true)
      .then((info) => {
        const known = (d: Draft) => ({ ...d, cmake: info.settings });
        setBase(known);
        setDraft(known);
      })
      .catch((e) => setCMakeError(message(e)));
    void loadRustSettings(true)
      .then((info) => {
        const known = (d: Draft) => ({ ...d, rust: info.settings });
        setBase(known);
        setDraft(known);
      })
      .catch((e) => setRustError(message(e)));
  }, []);
  // The window's opacity shows while it is chosen; leaving unsaved puts it back.
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--window-opacity",
      String(draft.preferences.opacity),
    );
  }, [draft.preferences.opacity]);
  useEffect(
    () => applyTheme(draft.preferences.theme),
    [draft.preferences.theme],
  );
  useEffect(
    () => setIconTheme(draft.preferences.ideIconTheme),
    [draft.preferences.ideIconTheme],
  );
  useEffect(
    () => setCppTheme(draft.preferences.ideCppTheme),
    [draft.preferences.ideCppTheme],
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  function leave() {
    document.documentElement.style.setProperty(
      "--window-opacity",
      String(base.preferences.opacity),
    );
    applyTheme(base.preferences.theme);
    setIconTheme(base.preferences.ideIconTheme);
    setCppTheme(base.preferences.ideCppTheme);
    onClose();
  }
  async function save() {
    const folder = (value: string | null) => value?.trim() || null;
    const fonts = Object.fromEntries(
      Object.entries(draft.preferences.fonts).map(([k, v]) => [
        k,
        typeof v === "string" ? folder(v) : v,
      ]),
    ) as unknown as FontPreferences;
    const badFont = Object.values(fonts).find(
      (v) => typeof v === "string" && !validFont(v),
    );
    if (badFont) {
      setError(
        `The font ${badFont} must be one font name, without quotes, commas or brackets.`,
      );
      return false;
    }
    const saved: Draft = {
      ...draft,
      preferences: {
        ...draft.preferences,
        fonts,
        terminalFolder: folder(draft.preferences.terminalFolder),
        fileManagerFolder: folder(draft.preferences.fileManagerFolder),
        notesFolder: folder(draft.preferences.notesFolder),
        powershellPrompt: folder(draft.preferences.powershellPrompt),
        taskBranchRule: draft.preferences.taskBranchRule?.trim() || null,
        plantumlJar: folder(draft.preferences.plantumlJar),
      },
    };
    const { terminalFolder, fileManagerFolder, notesFolder } =
      saved.preferences;
    const relative = [terminalFolder, fileManagerFolder, notesFolder].find(
      (value) => value && !/^([a-z]:[\\/]|[\\/])/i.test(value),
    );
    if (relative) {
      setError(
        `The folder ${relative} must be a full path, like C:\\Projects or /home/me.`,
      );
      return false;
    }
    const { plantumlJar, powershellPrompt: prompt } = saved.preferences;
    if (plantumlJar && !/^([a-z]:[\\/]|[\\/]).*\.jar$/i.test(plantumlJar)) {
      setError(`${plantumlJar} must be the full path of plantuml.jar.`);
      return false;
    }
    if (prompt && !/^([a-z]:[\\/]|[\\/]).*\.ps1$/i.test(prompt)) {
      setError(
        `The PowerShell prompt ${prompt} must be the full path of a .ps1 file.`,
      );
      return false;
    }
    try {
      if (draft.shell && draft.shell !== base.shell)
        await native("set_default_shell", { shell: draft.shell });
      if (
        draft.cmake &&
        JSON.stringify(draft.cmake) !== JSON.stringify(base.cmake)
      )
        await saveCMakeSettings(draft.cmake);
      if (
        draft.rust &&
        JSON.stringify(draft.rust) !== JSON.stringify(base.rust)
      )
        await saveRustSettings(draft.rust);
      if (
        draft.analysis &&
        JSON.stringify(draft.analysis) !== JSON.stringify(base.analysis)
      ) {
        setAnalysisInfo(await analysisBackend.setSettings(draft.analysis));
        // clangd starts with or without the live clang-tidy checks and the warnings.
        if (
          draft.analysis.clangTidyEnabled !== base.analysis?.clangTidyEnabled ||
          draft.analysis.warningFlags !== base.analysis?.warningFlags
        )
          for (const project of allProjects())
            if (project.root) restartClangd(project.root, "clangd");
      }
      onSave(saved);
      setBase(saved);
      // Trimmed values show as saved; the dialog stays open for more changes.
      setDraft(saved);
      setError("");
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }
  async function cancel() {
    if (!dirty) return leave();
    const choice = await ask("Unsaved settings", "Save the changed settings?", [
      "Save",
      "Discard",
      "Cancel",
    ]);
    if (choice === "Save") {
      if (await save()) onClose();
    } else if (choice === "Discard") leave();
  }

  const key = modifierLabel(draft.modifier);

  const { analysisItem, rustItem, cmakeItem } = languageFields({
    analysisError,
    cmakeError,
    cmakeInfo,
    draft,
    rustError,
    setDraft,
  });
  const { named, fonts, setFonts, fontItem, fontSizeItem } = fontFields({
    draft,
    setDraft,
  });
  const generalItems = generalSettings({
    draft,
    fontItem,
    fonts,
    fontSizeItem,
    named,
    setDraft,
    setFonts,
  });
  const ideItems = ideSettings({
    analysisInfo,
    analysisItem,
    cmakeInfo,
    cmakeItem,
    draft,
    fail,
    fontItem,
    fontSizeItem,
    rustItem,
    setDraft,
  });
  const moduleItems = moduleSettings({ draft, fail, key, setDraft, shells });
  const items = [...generalItems, ...ideItems, ...moduleItems];
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length
    ? items.filter((item) => {
        const text =
          `${tabName(item.tab)} ${item.section} ${item.label} ${item.description ?? ""} ${item.keywords ?? ""}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
    : items.filter((item) => item.tab === tab);
  const sections = new Map<string, Item[]>();
  for (const item of shown) {
    const name = words.length
      ? `${tabName(item.tab)} › ${item.section}`
      : item.section;
    sections.set(name, [...(sections.get(name) ?? []), item]);
  }
  return (
    <Dialog title="Workspace settings" onCancel={() => void cancel()}>
      <div className="settings-layout">
        <input
          className="settings-search"
          type="search"
          autoFocus
          placeholder="Search settings"
          aria-label="Search settings"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div
          className="settings-tabs"
          role="tablist"
          aria-label="Settings sections"
          aria-orientation="vertical"
        >
          {TABS.map(([id, name]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={!words.length && tab === id}
              aria-controls="settings-page"
              onClick={() => {
                setQuery("");
                setTab(id);
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <div
          className="settings"
          id="settings-page"
          role="tabpanel"
          aria-labelledby={words.length ? undefined : `settings-tab-${tab}`}
          aria-label={words.length ? "Search results" : undefined}
        >
          {!shown.length && (
            <p className="muted">No settings match “{query}”.</p>
          )}
          {[...sections].map(([name, list]) => {
            const id = words.length ? name : `${tab}:${name}`;
            // A search shows every match.
            const open = words.length > 0 || !closed.has(id);
            return (
              <section
                key={name}
                className="settings-section"
                aria-label={name}
              >
                <button
                  type="button"
                  className="settings-section-title"
                  aria-expanded={open}
                  onClick={() => {
                    const next = new Set(closed);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    setClosed(next);
                  }}
                >
                  <span aria-hidden>{open ? "▾" : "▸"}</span> {name}
                </button>
                {open &&
                  list.map((item) =>
                    item.section.startsWith("Shortcuts") ? (
                      <div key={item.label + item.keywords}>{item.control}</div>
                    ) : (
                      <div
                        key={item.label}
                        className={`settings-item${item.wide ? " wide" : ""}`}
                      >
                        <div className="settings-text">
                          <span className="settings-label">{item.label}</span>
                          {item.description && (
                            <span className="muted">{item.description}</span>
                          )}
                        </div>
                        <div className="settings-control">{item.control}</div>
                      </div>
                    ),
                  )}
              </section>
            );
          })}
        </div>
      </div>
      {error && (
        <p className="settings-warning" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions settings-actions">
        <button
          type="button"
          title={
            words.length
              ? "Reset the settings found to their defaults"
              : `Reset ${tabName(tab)} to its defaults`
          }
          onClick={() =>
            setDraft(shown.reduce((d, item) => item.reset?.(d) ?? d, draft))
          }
        >
          Reset to Default
        </button>
        <span className="settings-state muted">
          {dirty ? "Unsaved changes" : ""}
        </span>
        <button type="button" onClick={() => void cancel()}>
          {dirty ? "Cancel" : "Close"}
        </button>
        <button
          type="button"
          className="primary"
          disabled={!dirty}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
    </Dialog>
  );
}
