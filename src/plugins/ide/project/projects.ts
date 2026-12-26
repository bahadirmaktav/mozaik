import { loadSaved } from "../agentSaved";
import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fileSystem, isDirectory } from "../../../services/filesystem";
import {
  defaultSettings,
  ideBackend,
  type GitStatus,
  type ProjectSettings,
  type SearchQuery,
  type SearchResult,
} from "../../../services/ide";
import { message } from "../editor/editors";
import { sortEntries, type Entry } from "../../../lib/tree";
import { isRemote, join, parent, pathKey, within } from "../../../lib/paths";
import { enabled, onFeatures } from "../features";
import { onFileHistory } from "../../../files/history";

export interface SearchState {
  query: SearchQuery;
  replacement: string;
  result: SearchResult | null;
  running: boolean;
  error: string | null;
  /** The Replace field shows, as VS Code's twisty opens it. */
  showReplace: boolean;
}
export interface Project {
  id: string;
  root: string | null;
  name: string;
  settings: ProjectSettings;
  view:
    | "explorer"
    | "search"
    | "scm"
    | "debug"
    | "testing"
    | "coverage"
    | "sonar"
    | "todos"
    | "results";
  /** Expanded folders: path by path key. */
  expanded: Map<string, string>;
  /** Loaded folder contents by path key. */
  children: Map<string, Entry[]>;
  errors: Map<string, string>;
  selected: string | null;
  git: GitStatus | null;
  search: SearchState;
  /** The folded sections and section heights of each sidebar view, kept across views. */
  sections: Record<string, SectionLayout>;
  error: string | null;
}
export interface SectionLayout {
  closed: string[];
  /** Relative heights of the sections, by section ID. */
  sizes: Record<string, number>;
}
interface Store {
  projects: Map<string, Project>;
  /** Watch owner IDs per project and folder key. */
  watches: Map<string, Map<string, string>>;
  timers: Map<string, number>;
  listeners: Set<() => void>;
  version: number;
  started: boolean;
}
const store: Store = import.meta.hot?.data.ideProjects ?? {
  projects: new Map(),
  watches: new Map(),
  timers: new Map(),
  listeners: new Set(),
  version: 0,
  started: false,
};
if (import.meta.hot) import.meta.hot.data.ideProjects = store;
const { projects, listeners } = store;

function emit() {
  store.version++;
  listeners.forEach((fn) => fn());
}
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useProject(id: string) {
  useSyncExternalStore(subscribe, () => store.version);
  return projects.get(id) ?? null;
}
export function useProjects() {
  useSyncExternalStore(subscribe, () => store.version);
  return [...projects.values()];
}
export const getProject = (id: string) => projects.get(id) ?? null;
export const allProjects = () => [...projects.values()];
/** The name shown by the OS window and command center. Unrelated project updates do not
 * re-render their host because the snapshot stays the same. */
export function useProjectTitle(id: string | null) {
  return useSyncExternalStore(subscribe, () =>
    id ? (projects.get(id)?.name ?? "Project") : null,
  );
}
function update(id: string, change: Partial<Project>) {
  const project = projects.get(id);
  if (!project) return;
  projects.set(id, { ...project, ...change });
  emit();
}
export function title(id: string) {
  return projects.get(id)?.name ?? "Project";
}
/** The open project containing a path (the innermost when roots nest). */
export function projectFor(path: string) {
  return (
    [...projects.values()]
      .filter((p) => p.root && within(p.root, path))
      .sort((a, b) => b.root!.length - a.root!.length)[0] ?? null
  );
}

export function createProject() {
  const id = crypto.randomUUID();
  projects.set(id, {
    id,
    root: null,
    name: "Project",
    settings: defaultSettings,
    view: "explorer",
    expanded: new Map(),
    children: new Map(),
    errors: new Map(),
    selected: null,
    git: null,
    search: {
      query: {
        text: "",
        regex: false,
        matchCase: false,
        wholeWord: false,
        ignored: false,
      },
      replacement: "",
      result: null,
      running: false,
      error: null,
      showReplace: false,
    },
    sections: {},
    error: null,
  });
  start();
  emit();
  return id;
}
export function disposeProject(id: string) {
  for (const owner of store.watches.get(id)?.values() ?? [])
    void fileSystem.watch(owner, null).catch(() => {});
  store.watches.delete(id);
  projects.delete(id);
  emit();
}

function watch(id: string, directory: string, on: boolean) {
  if (!isTauri()) return;
  const owners = store.watches.get(id) ?? new Map<string, string>();
  store.watches.set(id, owners);
  const key = pathKey(directory);
  const owner = owners.get(key);
  if (on && !owner) {
    const created = crypto.randomUUID();
    owners.set(key, created);
    void fileSystem.watch(created, directory).catch(() => owners.delete(key));
  } else if (!on && owner) {
    owners.delete(key);
    void fileSystem.watch(owner, null).catch(() => {});
  }
}
/** The latest listing asked for each project folder; older answers are dropped. */
const loads = new Map<string, number>();
async function load(id: string, directory: string) {
  const token = `${id}\0${pathKey(directory)}`;
  const asked = (loads.get(token) ?? 0) + 1;
  loads.set(token, asked);
  // A listing read while a delete was going on must not answer after a newer one.
  const latest = () => loads.get(token) === asked;
  try {
    const listing = await fileSystem.list(directory);
    if (!latest()) return;
    const entries = sortEntries(
      listing.entries
        .filter((e) => e.name !== ".git" && !e.unsupported)
        .map((e) => ({
          path: e.path,
          name: e.name,
          directory: isDirectory(e),
        })),
    );
    const project = projects.get(id);
    if (!project) return;
    const children = new Map(project.children).set(pathKey(directory), entries);
    const errors = new Map(project.errors);
    errors.delete(pathKey(directory));
    // Expanded folders that are gone (deleted, moved) fold and lose their watches, which
    // on Windows would otherwise hold them.
    const present = new Set(
      entries.filter((e) => e.directory).map((e) => pathKey(e.path)),
    );
    const gone = [...project.expanded.values()].filter(
      (d) =>
        pathKey(d) !== pathKey(directory) &&
        pathKey(parent(d)) === pathKey(directory) &&
        !present.has(pathKey(d)),
    );
    let expanded = project.expanded;
    if (gone.length) {
      expanded = new Map(expanded);
      for (const [key, d] of project.expanded)
        if (gone.some((g) => within(g, d))) {
          expanded.delete(key);
          children.delete(key);
          errors.delete(key);
          watch(id, d, false);
        }
    }
    update(id, { children, errors, expanded });
  } catch (e) {
    const project = projects.get(id);
    if (!project || !latest()) return;
    update(id, {
      errors: new Map(project.errors).set(pathKey(directory), message(e)),
    });
  }
}
/** The folder a loaded listing belongs to while it shows: the root always shows. */
function shownFolder(project: Project, key: string) {
  if (project.root && pathKey(project.root) === key) return project.root;
  return project.expanded.get(key) ?? null;
}
const gitRequests = new Map<string, number>();
export async function refreshGit(id: string) {
  const root = projects.get(id)?.root;
  if (!root) return;
  // Source Control turned off (Settings → IDE → Features), or a remote project, whose Git
  // comes in a later step of decision 058: no Git command runs.
  if (!enabled("sourceControl") || isRemote(root)) {
    if (projects.get(id)?.git) update(id, { git: null });
    return;
  }
  const asked = (gitRequests.get(id) ?? 0) + 1;
  gitRequests.set(id, asked);
  // Only the latest answer counts: a slower, older status must not hide newer changes.
  const latest = () =>
    gitRequests.get(id) === asked && projects.get(id)?.root === root;
  try {
    const git = await ideBackend.gitStatus(root);
    if (latest()) update(id, { git });
  } catch {
    // Without Git the explorer simply shows no states.
    if (latest()) update(id, { git: null });
  }
}
onFeatures(() => {
  for (const id of projects.keys()) void refreshGit(id);
});
// Undo and Redo of file operations change folders the watchers may report late.
onFileHistory(() => {
  for (const id of projects.keys()) void reload(id).catch(() => {});
});
/** Folders waiting for the debounced reload, per project: events in quick succession (an
 * agent writing several files) add up instead of replacing each other. */
const pending = new Map<string, Set<string>>();
/** Reloads loaded folders affected by changed paths (all of them for an empty list). */
function changed(paths: string[]) {
  for (const project of projects.values()) {
    if (!project.root) continue;
    const affected = pending.get(project.id) ?? new Set<string>();
    for (const path of paths) {
      if (!within(project.root, path)) continue;
      if (project.children.has(pathKey(parent(path))))
        affected.add(pathKey(parent(path)));
      if (project.children.has(pathKey(path))) affected.add(pathKey(path));
    }
    if (!paths.length)
      for (const key of project.children.keys()) affected.add(key);
    const relevant =
      !paths.length || paths.some((p) => within(project.root!, p));
    if (!relevant) continue;
    pending.set(project.id, affected);
    clearTimeout(store.timers.get(project.id));
    store.timers.set(
      project.id,
      window.setTimeout(() => {
        pending.delete(project.id);
        const current = projects.get(project.id);
        if (!current?.root) return;
        for (const key of affected) {
          const directory = shownFolder(current, key);
          if (directory) void load(project.id, directory);
        }
        void refreshGit(project.id);
      }, 200),
    );
  }
}
function start() {
  if (store.started || !isTauri()) return;
  store.started = true;
  void listen<string[]>("disk-change", (event) => changed(event.payload));
  window.addEventListener("focus", () => {
    for (const project of projects.values()) void refreshGit(project.id);
  });
}

/** Binds the panel to a folder; `null` shows the folder picker. */
export async function openFolder(id: string, path: string | null = null) {
  const opened = await ideBackend.open(path);
  if (!opened || !projects.has(id)) return false;
  const previous = projects.get(id)!;
  for (const owner of store.watches.get(id)?.values() ?? [])
    void fileSystem.watch(owner, null).catch(() => {});
  store.watches.delete(id);
  update(id, {
    root: opened.root,
    name: opened.name,
    settings: opened.settings,
    expanded: new Map([[pathKey(opened.root), opened.root]]),
    children: new Map(),
    errors: new Map(),
    selected: null,
    git: null,
    search: { ...previous.search, result: null, error: null },
    error: null,
  });
  watch(id, opened.root, true);
  // `.git` changes (commits, checkouts) refresh the branch and states.
  watch(id, join(opened.root, ".git"), true);
  // Not awaited: the project opens whatever becomes of its old agent sessions.
  // Coding agents never run on a remote target (decision 058).
  if (enabled("agents") && !isRemote(opened.root)) loadSaved(id, opened.root);
  await Promise.all([load(id, opened.root), refreshGit(id)]);
  return true;
}
export async function toggle(id: string, directory: string) {
  const project = projects.get(id);
  if (!project) return;
  const expanded = new Map(project.expanded);
  const key = pathKey(directory);
  const opening = !expanded.has(key);
  if (opening) expanded.set(key, directory);
  else expanded.delete(key);
  update(id, { expanded, selected: directory });
  watch(id, directory, opening);
  if (opening) await load(id, directory);
}
/** Expands the folders above a file so it is visible, and selects it. */
export async function revealInTree(id: string, path: string) {
  const project = projects.get(id);
  if (!project?.root || !within(project.root, path)) return;
  const chain: string[] = [];
  for (
    let directory = parent(path);
    within(project.root, directory) &&
    pathKey(directory) !== pathKey(project.root);
    directory = parent(directory)
  )
    chain.unshift(directory);
  for (const directory of chain)
    if (!projects.get(id)?.expanded.has(pathKey(directory)))
      await toggle(id, directory);
  update(id, { selected: path });
}
/** Folds every folder of the tree (Explorer: Collapse Folders). The root stays open and
 * watched: its entries always show. */
export function collapseAll(id: string) {
  const project = projects.get(id);
  if (!project) return;
  const root = project.root ? pathKey(project.root) : null;
  for (const [key, directory] of project.expanded)
    if (key !== root) watch(id, directory, false);
  update(id, {
    expanded: new Map(project.root && root ? [[root, project.root]] : []),
  });
}
export function select(id: string, path: string | null) {
  update(id, { selected: path });
}
export function setView(id: string, view: Project["view"]) {
  update(id, { view });
}
export async function reload(id: string) {
  const project = projects.get(id);
  if (!project?.root) return;
  // Refresh also starts watching the root again, should its watch have been lost.
  watch(id, project.root, true);
  await Promise.all([
    load(id, project.root),
    ...[...project.children.keys()].map((key) => {
      const directory = shownFolder(project, key);
      return directory && pathKey(directory) !== pathKey(project.root!)
        ? load(id, directory)
        : undefined;
    }),
    refreshGit(id),
  ]);
}
export function setSections(id: string, view: string, layout: SectionLayout) {
  const project = projects.get(id);
  if (project)
    update(id, { sections: { ...project.sections, [view]: layout } });
}
export function setSearch(id: string, change: Partial<SearchState>) {
  const project = projects.get(id);
  if (project) update(id, { search: { ...project.search, ...change } });
}
export async function runSearch(id: string) {
  const project = projects.get(id);
  if (!project?.root) return;
  const query = project.search.query;
  setSearch(id, { running: true, error: null });
  try {
    const result = await ideBackend.search(project.root, query);
    if (projects.get(id)?.search.query === query)
      setSearch(id, { result, running: false });
  } catch (e) {
    setSearch(id, { running: false, error: message(e), result: null });
  }
}
export async function saveSettings(id: string, settings: ProjectSettings) {
  const project = projects.get(id);
  if (!project?.root) return;
  const saved = await ideBackend.setSettings(project.root, settings);
  update(id, { settings: saved });
}
export function settingsFor(path: string | null) {
  return (path && projectFor(path)?.settings) || defaultSettings;
}
