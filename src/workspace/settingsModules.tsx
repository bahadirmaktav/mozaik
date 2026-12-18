import type { Dispatch, SetStateAction } from "react";
import {
  type Item,
  FolderSetting,
  SCOPE_TABS,
  type Draft,
} from "./settingsParts";
import { isTauri } from "@tauri-apps/api/core";
import { ShellSetting, type ShellChoices } from "../terminal-core/ShellSetting";
import {
  SCROLLBACK,
  preferencesBackend,
  type Preferences,
} from "../services/preferences";
import { TaskIntegrationSettings } from "../plugins/tasks/IntegrationSettings";
import { shortcuts } from "./keybindings";
import { ShortcutRow } from "./ShortcutSettings";

/** What the other modules' settings need from Settings. */
interface ModuleSettingsContext {
  draft: Draft;
  fail: (e: unknown) => void;
  key: string;
  setDraft: Dispatch<SetStateAction<Draft>>;
  shells: ShellChoices | null;
}

/** The settings of the other modules, then the shortcuts of every tab. */
export function moduleSettings({
  draft,
  fail,
  key,
  setDraft,
  shells,
}: ModuleSettingsContext) {
  const moduleItems: Item[] = [
    {
      tab: "terminal",
      section: "Shell",
      label: "Default shell",
      description: "For new terminals.",
      keywords: "powershell bash cmd",
      control: isTauri() ? (
        <ShellSetting
          choices={shells}
          value={draft.shell}
          onChange={(shell) => setDraft({ ...draft, shell })}
        />
      ) : (
        <span className="muted">Shell selection requires the desktop app.</span>
      ),
      reset: (d) => (shells?.system ? { ...d, shell: shells.system } : d),
    },
    {
      tab: "terminal",
      section: "Shell",
      label: "Start folder",
      description:
        "Where new terminals start; empty is the home folder. IDE terminals start in the project folder.",
      keywords: "directory cwd working folder home",
      control: (
        <FolderSetting
          name="Terminal start folder"
          value={draft.preferences.terminalFolder}
          onChange={(terminalFolder) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, terminalFolder },
            })
          }
          onError={fail}
        />
      ),
      wide: true,
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, terminalFolder: null },
      }),
    },
    {
      tab: "terminal",
      section: "Shell",
      label: "Scrollback",
      description:
        "How many lines a terminal keeps above its screen. Every terminal holds its lines in memory, so more lines cost more memory; fewer drop the oldest at once.",
      keywords: "scrollback history lines buffer memory",
      control: (
        <select
          aria-label="Scrollback"
          value={draft.preferences.terminalScrollback ?? SCROLLBACK.default}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                terminalScrollback: Number(e.target.value),
              },
            })
          }
        >
          {SCROLLBACK.choices.map((lines) => (
            <option key={lines} value={lines}>
              {lines.toLocaleString("en-US")} lines
              {lines === SCROLLBACK.default ? " (default)" : ""}
            </option>
          ))}
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: {
          ...d.preferences,
          terminalScrollback: SCROLLBACK.default,
        },
      }),
    },
    {
      tab: "terminal",
      section: "Shell",
      label: "PowerShell prompt",
      description:
        "A .ps1 file new PowerShell terminals run after your profile, usually to set the prompt; empty keeps the shell's own prompt. The repository has an example in examples/powershell.",
      keywords: "prompt profile style script ps1 pwsh git venv",
      control: (
        <FolderSetting
          name="PowerShell prompt file"
          placeholder="Shell's own prompt"
          value={draft.preferences.powershellPrompt}
          choose={preferencesBackend.choosePrompt}
          onChange={(powershellPrompt) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, powershellPrompt },
            })
          }
          onError={fail}
        />
      ),
      wide: true,
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, powershellPrompt: null },
      }),
    },
    {
      tab: "diagrams",
      section: "New diagrams",
      label: "Language",
      description:
        "What a new diagram is written in. A file's extension decides for itself: .mmd and .mermaid are Mermaid, .puml and .plantuml PlantUML.",
      keywords: "mermaid plantuml uml default",
      control: (
        <select
          aria-label="Language of new diagrams"
          value={draft.preferences.diagramLanguage}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                diagramLanguage: e.target
                  .value as Preferences["diagramLanguage"],
              },
            })
          }
        >
          <option value="mermaid">Mermaid</option>
          <option value="plantuml">PlantUML</option>
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, diagramLanguage: "mermaid" },
      }),
    },
    {
      tab: "diagrams",
      section: "PlantUML",
      label: "plantuml.jar",
      description:
        "Your own copy of PlantUML, which Mozaik runs with the Java on PATH, without access to files or the network. Mozaik downloads neither; Mermaid needs none of this.",
      keywords: "plantuml java jar uml program",
      control: (
        <FolderSetting
          name="PlantUML file"
          placeholder="Not chosen"
          value={draft.preferences.plantumlJar}
          choose={preferencesBackend.choosePlantuml}
          onChange={(plantumlJar) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, plantumlJar },
            })
          }
          onError={fail}
        />
      ),
      wide: true,
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, plantumlJar: null },
      }),
    },
    {
      tab: "files",
      section: "Folders",
      label: "Start folder",
      description:
        "The folder a new File Manager panel shows; empty is the home folder.",
      keywords: "directory home location",
      control: (
        <FolderSetting
          name="File Manager start folder"
          value={draft.preferences.fileManagerFolder}
          onChange={(fileManagerFolder) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, fileManagerFolder },
            })
          }
          onError={fail}
        />
      ),
      wide: true,
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, fileManagerFolder: null },
      }),
    },
    {
      tab: "files",
      section: "Pinned items",
      label: "Show pinned items",
      description:
        "Behind the pin button of the toolbar, or always in a list at the left of the panel (a narrow panel keeps the button).",
      keywords: "pins pinned quick access sidebar favorites",
      control: (
        <select
          aria-label="Show pinned items"
          value={draft.preferences.pinsPlacement}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                pinsPlacement: e.target.value as Preferences["pinsPlacement"],
              },
            })
          }
        >
          <option value="menu">Behind the pin button</option>
          <option value="sidebar">At the left of the panel</option>
        </select>
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, pinsPlacement: "menu" },
      }),
    },
    {
      tab: "tasks",
      section: "Agent work",
      label: "Branch name rule",
      description:
        "A regular expression every new task branch must match, such as your GitLab push rule's branch name rule. Start work refuses another name; empty allows any.",
      keywords:
        "branch naming regex regular expression push rule gitlab jira convention",
      control: (
        <input
          type="text"
          aria-label="Branch name rule"
          placeholder="^(feature|bugfix)/[A-Z]+-\d+-[a-z0-9-]+$"
          spellCheck={false}
          maxLength={500}
          value={draft.preferences.taskBranchRule ?? ""}
          onChange={(e) =>
            setDraft({
              ...draft,
              preferences: {
                ...draft.preferences,
                taskBranchRule: e.target.value || null,
              },
            })
          }
        />
      ),
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, taskBranchRule: null },
      }),
      wide: true,
    },
    {
      tab: "tasks",
      section: "Integrations",
      label: "GitLab and JIRA",
      description:
        "Connections apply immediately. Tokens are stored separately in Mozaik's config folder (credentials.json).",
      keywords: "gitlab jira server data center token board remote repository",
      control: <TaskIntegrationSettings />,
      wide: true,
    },
    {
      tab: "notes",
      section: "Folder",
      label: "Notes folder",
      description:
        "Each note is a Markdown file in this folder and each group a subfolder.",
      keywords: "directory markdown groups",
      control: (
        <FolderSetting
          name="Notes folder"
          placeholder="Not chosen"
          value={draft.preferences.notesFolder}
          onChange={(notesFolder) =>
            setDraft({
              ...draft,
              preferences: { ...draft.preferences, notesFolder },
            })
          }
          onError={fail}
        />
      ),
      wide: true,
      reset: (d) => ({
        ...d,
        preferences: { ...d.preferences, notesFolder: null },
      }),
    },
    ...shortcuts.flatMap((shortcut): Item[] =>
      SCOPE_TABS[shortcut.scope].map((tab) => ({
        tab,
        section:
          shortcut.scope === "Editors"
            ? "Shortcuts (text and code editors, notes)"
            : "Shortcuts",
        label: shortcut.label,
        keywords: `shortcut key ${shortcut.keys} ${shortcut.scope}`,
        control: (
          <ShortcutRow
            shortcut={shortcut}
            custom={draft.preferences.keybindings}
            workspaceKey={key}
            onChange={(keybindings) =>
              setDraft({
                ...draft,
                preferences: { ...draft.preferences, keybindings },
              })
            }
          />
        ),
        reset: (d) => {
          const keybindings = { ...d.preferences.keybindings };
          delete keybindings[shortcut.id];
          return { ...d, preferences: { ...d.preferences, keybindings } };
        },
      })),
    ),
  ];
  return moduleItems;
}
