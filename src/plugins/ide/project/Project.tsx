import { useEffect, useRef, useState, type RefObject } from "react";
import { type ViewProps } from "../../contract";
import { Menu, type MenuItem } from "../../../components/Menu";
import { useCommands } from "../../../workspace/commands";
import {
  BranchIcon,
  DebugIcon,
  FilesIcon,
  GearIcon,
  ListIcon,
  SearchIcon,
  TestIcon,
  CoverageIcon,
  SonarIcon,
  TodoIcon,
} from "../../../components/Icons";
import { DockToggle } from "../Panel";
import { RunAndDebug } from "../debug/RunAndDebug";
import { Todos } from "../todos/TodoView";
import { Testing } from "../testing/TestingView";
import { Coverage } from "../testing/CoverageView";
import { Sonar } from "../analysis/SonarView";
import { createProject as createCMakeProject, useCMake } from "../build/cmake";
import { host, message, setResults, useEditors } from "../editor/editors";
import { keysOf } from "../../../workspace/keybindings";
import {
  openFolder,
  reload,
  setView,
  useProject,
  type Project as ProjectState,
} from "./projects";
import { useFeatures, type Feature } from "../features";
import { pick } from "../../contract/workspace";
import { baseName, isRemote } from "../../../lib/paths";
import { ideBackend } from "../../../services/ide";
import { agentBackend, lastUsed, type Kind } from "../../../services/agent";
import { windowBackend } from "../../../services/windows";

/** The folders the IDE opened before, newest first, then Browse…; only Browse… while there are
 * none. */
async function chooseFolder() {
  const BROWSE = "<browse>"; // never a path: those are absolute
  const recents = await ideBackend.recents().catch(() => [] as string[]);
  const choice = recents.length
    ? await pick("Open Folder", [
        { id: BROWSE, label: "Browse…", detail: "type or browse to a folder" },
        ...recents.map((root) => ({
          id: root,
          label: baseName(root),
          detail: root,
        })),
      ])
    : BROWSE;
  return choice === BROWSE ? host().browseFolder("Open Folder") : choice;
}

/** The Agent module's new session in this folder (decision 059): its agent picked in the
 * palette (the last used one picked), then the Agent's panel opened or raised in a workspace window of its own. */
async function openInAgent(folder: string) {
  // The agent of the Agent's last used session comes picked.
  const last = lastUsed(await agentBackend.recents().catch(() => []))?.kind;
  const kind = await pick(
    "Open in Agent",
    [
      { id: "claude", label: "Claude Code" },
      { id: "codex", label: "Codex" },
      { id: "opencode", label: "OpenCode" },
    ],
    { selected: last },
  );
  if (!kind) return;
  try {
    await agentBackend.requestSession(kind as Kind, folder);
    await windowBackend.openModule("agent");
  } catch (error) {
    host().report(message(error));
  }
}
import { Explorer } from "./Explorer";
import { Search, ResultList } from "./Search";
import { SourceControl } from "./SourceControl";
import { SettingsDialog } from "./SettingsDialog";

export default function Project({
  instanceId,
  focused,
  collapsed,
  onCollapse,
}: ViewProps) {
  const project = useProject(instanceId);
  const ref = useRef<HTMLDivElement>(null);
  const commands = useCommands("IDE", instanceId, focused);
  useEffect(() => {
    if (!focused || ref.current?.contains(document.activeElement)) return;
    // The view's own selection first; minimized, the activity bar.
    for (const selector of [
      ".project-main [aria-selected=true]",
      ".project-open",
      ".project-main input",
      "[aria-selected=true]",
      "button",
    ]) {
      const target = ref.current?.querySelector<HTMLElement>(selector);
      if (target) return target.focus();
    }
  }, [focused]);
  if (!project) return null;
  return (
    <div className="project" ref={ref}>
      <Sidebar
        project={project}
        collapsed={!!collapsed}
        onCollapse={onCollapse}
        commands={commands}
      />
    </div>
  );
}

const VIEW_TITLES: Record<ProjectState["view"], string> = {
  explorer: "Explorer",
  search: "Search",
  scm: "Source Control",
  debug: "Run and Debug",
  testing: "Testing",
  coverage: "Coverage",
  sonar: "SonarQube",
  todos: "TODOs",
  results: "Results",
};

/** The views with a shortcut (VS Code's), which the App handles. */
const VIEW_KEYS: Partial<Record<ProjectState["view"], string>> = {
  explorer: "view.explorer",
  search: "view.search",
  scm: "view.scm",
  debug: "view.debug",
};

/** The activity bar and the chosen view; minimized, only the activity bar stays. */
function Sidebar({
  project,
  collapsed,
  onCollapse,
  commands,
}: {
  project: ProjectState;
  collapsed: boolean;
  onCollapse?: (collapsed: boolean) => void;
  commands: RefObject<MenuItem[]>;
}) {
  const { results } = useEditors();
  const [dialog, setDialog] = useState<"settings" | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const report = (e: unknown) => host().report(message(e));
  // A folder opened before, or one typed in the palette (`FolderBrowser`), as Open Project.
  const open = () =>
    void chooseFolder()
      .then((folder) => (folder ? openFolder(project.id, folder) : false))
      .catch(report);
  const cmakeInfo = useCMake(project.id).info;
  const on = useFeatures();
  const items: MenuItem[] = project.root
    ? [
        {
          label: "Go to File…",
          shortcut: keysOf("palette.files"),
          action: () => host().quickOpen(""),
        },
        { label: "Open Folder…", action: open },
        ...(cmakeInfo && !cmakeInfo.cmake && on("cmake")
          ? [
              {
                label: "New CMake Project",
                action: () => void createCMakeProject(project.id).catch(report),
              },
            ]
          : []),
        {
          label: "Refresh",
          action: () => void reload(project.id).catch(report),
        },
        ...(isRemote(project.root)
          ? []
          : [
              {
                label: "Open in Agent…",
                action: () => openInAgent(project.root!),
              },
            ]),
        "separator",
        { label: "Problems", action: () => host().showProblems(project.root) },
        { label: "Project Settings…", action: () => setDialog("settings") },
      ]
    : [{ label: "Open Folder…", action: open }];
  items.push("separator", {
    label: "Close IDE",
    action: () => host().closeIde(project.id),
  });
  const tabs = (
    [
      ["explorer", FilesIcon],
      ["search", SearchIcon],
      ["scm", BranchIcon, "sourceControl"],
      ["debug", DebugIcon, "debugging"],
      ["testing", TestIcon, "testing"],
      ["coverage", CoverageIcon, "coverage"],
      ["sonar", SonarIcon, "sonarqube"],
      ["todos", TodoIcon, "todos"],
    ] as [ProjectState["view"], () => React.JSX.Element, Feature?][]
  ).filter(([, , feature]) => !feature || on(feature));
  if (results) tabs.push(["results", ListIcon]);
  // A view whose feature was turned off shows the Explorer.
  const view = tabs.some(([id]) => id === project.view)
    ? project.view
    : "explorer";
  const changes = project.git?.changes.length ?? 0;
  // As in most code editors: the shown view's icon minimizes, another one restores.
  function pick(id: ProjectState["view"]) {
    if (collapsed) {
      setView(project.id, id);
      onCollapse?.(false);
    } else if (id === view) onCollapse?.(true);
    else setView(project.id, id);
  }
  commands.current = [
    ...items,
    ...tabs.map(([id]) => ({
      label: `Show ${VIEW_TITLES[id]}`,
      ...(VIEW_KEYS[id] && { shortcut: keysOf(VIEW_KEYS[id]) }),
      action: () => {
        setView(project.id, id);
        onCollapse?.(false);
      },
    })),
  ];
  return (
    <div className="project-layout">
      <div className="project-activity">
        <div
          className="project-activity-tabs"
          role="tablist"
          aria-label="Project views"
          aria-orientation="vertical"
        >
          {tabs.map(([id, Glyph]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-label={VIEW_TITLES[id]}
              title={
                id === "scm" && changes
                  ? `${VIEW_TITLES[id]} (${changes} change${changes === 1 ? "" : "s"})`
                  : VIEW_TITLES[id]
              }
              aria-selected={!collapsed && view === id}
              onClick={() => pick(id)}
            >
              <Glyph />
              {id === "scm" && changes > 0 && (
                <span className="activity-badge" aria-hidden>
                  {changes > 99 ? "99+" : changes}
                </span>
              )}
            </button>
          ))}
        </div>
        {/* At the bottom, as in VS Code: Workspace Settings on its IDE tab. */}
        <button
          type="button"
          className="activity-settings"
          aria-label="IDE Settings"
          title="IDE Settings"
          onClick={() => host().openSettings()}
        >
          <GearIcon />
        </button>
      </div>
      {!collapsed && (
        <div className="project-main">
          <div className="project-header ide-bar">
            <span className="ide-bar-title">{VIEW_TITLES[view]}</span>
            <div className="ide-bar-actions">
              <button
                type="button"
                aria-label="Project actions"
                aria-haspopup="menu"
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setMenu(
                    menu ? null : { x: rect.right - 200, y: rect.bottom + 4 },
                  );
                }}
              >
                ⋯
              </button>
              <DockToggle
                collapsed={false}
                label="sidebar"
                onCollapse={onCollapse}
              />
            </div>
          </div>
          {!project.root ? (
            <div className="project-empty">
              <p>Open a project folder to browse, search and edit its code.</p>
              <button className="project-open" onClick={open}>
                Open Folder…
              </button>
            </div>
          ) : view === "explorer" ? (
            <Explorer project={project} />
          ) : view === "search" ? (
            <Search project={project} />
          ) : view === "scm" ? (
            <SourceControl project={project} />
          ) : view === "debug" ? (
            <RunAndDebug project={project} />
          ) : view === "testing" ? (
            <Testing project={project} />
          ) : view === "coverage" ? (
            <Coverage project={project} />
          ) : view === "sonar" ? (
            <Sonar project={project} />
          ) : view === "todos" ? (
            <Todos project={project} />
          ) : (
            results && (
              <ResultList
                title={results.title}
                items={results.items}
                root={project.root}
                lines
                onClear={() => {
                  setResults(null);
                  setView(project.id, "explorer");
                }}
              />
            )
          )}
        </div>
      )}
      {menu && (
        <Menu
          label="Project actions"
          items={items}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
      {dialog === "settings" && (
        <SettingsDialog project={project} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
