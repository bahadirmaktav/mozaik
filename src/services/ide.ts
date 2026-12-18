import { Channel, isTauri } from "@tauri-apps/api/core";
import { native, type FileData } from "./native";
import { defaultCMake, type ProjectCMake } from "./cmake";
import { defaultCargo, type ProjectCargo } from "./rust";

export interface ProjectSettings {
  formatOnSave: boolean;
  tabSize: number;
  insertSpaces: boolean;
  /** Gitignore-style patterns left out of quick open and project search. */
  exclude: string[];
  /** Missing in settings saved before CMake support. */
  cmake?: ProjectCMake;
  /** Missing in settings saved before Cargo support. */
  cargo?: ProjectCargo;
}
export const defaultSettings: ProjectSettings = {
  formatOnSave: false,
  tabSize: 4,
  insertSpaces: true,
  exclude: [],
  cmake: defaultCMake,
  cargo: defaultCargo,
};
export interface OpenedProject {
  root: string;
  name: string;
  settings: ProjectSettings;
}
export interface SearchQuery {
  text: string;
  regex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  /** Also search what `.gitignore` leaves out. */
  ignored?: boolean;
}
/** Columns and lengths are UTF-16 code units, like editor offsets; lines start at 1. */
export interface SearchMatch {
  line: number;
  column: number;
  length: number;
  preview: string;
  offset: number;
}
export interface FileMatches {
  path: string;
  relative: string;
  revision: string;
  matches: SearchMatch[];
}
export interface SearchResult {
  files: FileMatches[];
  truncated: boolean;
  skipped: number;
}
export interface Replaced {
  path: string;
  error: string | null;
  file: FileData | null;
}
export type GitState = "M" | "A" | "D" | "R" | "U" | "C";
export interface GitChange {
  path: string;
  /** Both sides together, as the explorer shows it. */
  status: GitState;
  /** The change in the index, if any. */
  staged: GitState | null;
  /** The working tree change, if any (untracked and conflicted files too). */
  unstaged: GitState | null;
}
export interface GitStatus {
  root: string;
  branch: string;
  /** The commit `HEAD` names; null before the first commit. */
  head?: string | null;
  changes: GitChange[];
  /** Ignored files and folders; a wholly ignored folder is one entry. */
  ignored: string[];
}
/** One commit of the Source Control graph. */
export interface GitCommit {
  hash: string;
  parents: string[];
  author: string;
  /** Seconds since the Unix epoch. */
  date: number;
  /** Branches, tags and `HEAD` here, as `git log` decorates them. */
  refs: string[];
  subject: string;
}
/** A file a commit changed against its first parent. */
export interface GitCommitFile {
  path: string;
  /** The name before a rename or copy. */
  oldPath: string | null;
  /** `A` added, `M` modified, `D` deleted, `R` renamed, `C` copied, `T` type changed. */
  status: string;
}
export interface ServerInfo {
  id: string;
  languages: string;
  path: string | null;
  configured: boolean;
  /** Why a program that is there cannot run (rustup without the component). */
  note?: string | null;
}
export type LspEvent =
  | { kind: "message"; data: string }
  | { kind: "exit"; code: number | null; log: string };

/**
 * Typed adapter for the native IDE commands. It is a mutable object so browser tests can
 * substitute a fake project, Git and language server; views must not call IPC directly.
 */
export const ideBackend = {
  /** `null` shows the folder picker. */
  open: (path: string | null) =>
    native<OpenedProject | null>("project_open", { path }),
  /** The folder opened last, if it still exists. */
  recent: () => native<string | null>("project_recent"),
  /** The folders opened last that still exist, newest first (at most 10). */
  recents: () => native<string[]>("project_recents"),
  /** A starter CMake project (CMakeLists.txt and main.cpp) in an empty folder. */
  createCMake: (root: string) =>
    native<string[]>("project_create_cmake", { root }),
  /** The project's files or, with `ignored`, only those .gitignore leaves out. */
  files: (root: string, ignored = false) =>
    native<{ files: string[]; truncated: boolean }>("project_files", {
      root,
      ignored,
    }),
  search: (root: string, query: SearchQuery) =>
    native<SearchResult>("project_search", { root, query }),
  replaceText: (text: string, query: SearchQuery, replacement: string) =>
    native<string>("project_replace_text", { text, query, replacement }),
  replace: (
    root: string,
    query: SearchQuery,
    replacement: string,
    targets: { path: string; revision: string }[],
  ) =>
    native<Replaced[]>("project_replace", {
      root,
      query,
      replacement,
      targets,
    }),
  setSettings: (root: string, settings: ProjectSettings) =>
    native<ProjectSettings>("project_set_settings", { root, settings }),
  read: (path: string) => native<FileData>("read_file", { path }),
  save: (request: {
    path: string;
    text: string;
    revision: string;
    bom: boolean;
    ending: string;
    encoding?: string;
    name: string;
  }) => native<FileData>("save_file", { request }),
  gitStatus: (root: string) => native<GitStatus | null>("git_status", { root }),
  gitLog: (root: string, skip: number, limit: number) =>
    native<GitCommit[] | null>("git_log", { root, skip, limit }),
  commitFiles: (root: string, revision: string) =>
    native<GitCommitFile[]>("git_commit_files", { root, revision }),
  /** A file's text at a commit; null when it is not in it. */
  commitText: (root: string, revision: string, path: string) =>
    native<string | null>("git_commit_text", { root, revision, path }),
  headText: (path: string) => native<string | null>("git_head_text", { path }),
  indexText: (path: string) =>
    native<string | null>("git_index_text", { path }),
  stage: (root: string, paths: string[]) =>
    native<void>("git_stage", { root, paths }),
  unstage: (root: string, paths: string[]) =>
    native<void>("git_unstage", { root, paths }),
  /** Tracked files only; untracked ones go to the Trash through the file system. */
  discard: (root: string, paths: string[]) =>
    native<void>("git_discard", { root, paths }),
  servers: () => native<ServerInfo[]>("lsp_servers"),
  chooseServer: (server: string) =>
    native<ServerInfo | null>("lsp_choose_server", { server }),
  resetServer: (server: string) =>
    native<ServerInfo>("lsp_reset_server", { server }),
  lspStart(
    id: string,
    server: string,
    root: string,
    onEvent: (event: LspEvent) => void,
  ) {
    if (!isTauri()) return native<string>("lsp_start");
    const events = new Channel<LspEvent>();
    events.onmessage = onEvent;
    return native<string>("lsp_start", { id, server, root, events });
  },
  lspSend: (id: string, message: string) =>
    native<void>("lsp_send", { id, message }),
  lspStop: (id: string) => native<void>("lsp_stop", { id }),
};
