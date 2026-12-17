import { native } from "./native";

/** What a window opens at start: an IDE on a folder, a text file (`mozaik -t`), or a module
 * (`path` is then its ID). */
export interface WindowStart {
  kind: "ide" | "text" | "module";
  path: string;
}
/** `mozaik -t <file>` run in one of this window's terminals (`requests.rs`). */
export interface TextRequest {
  terminal: string;
  path: string;
}

/** Typed adapter for Mozaik's windows (`lib.rs`); browser tests replace it. */
export const windowBackend = {
  /** A new, empty window; with `ide`, it opens an IDE on that folder. */
  open: (ide: string | null = null) => native<void>("new_workspace", { ide }),
  /** A new window with that module in it, at `size` (within the window limits) if it has its
   * own. A module with one panel that is already open comes forward instead. */
  openModule: (module: string, size?: { width: number; height: number }) =>
    native<void>("new_workspace", {
      module,
      size: size ? [size.width, size.height] : null,
    }),
  /** What this window was opened for, once (null on a plain window). */
  takeStart: () => native<WindowStart | null>("take_window_start"),
  /** Ends what this window started before its page reloads; with `ide`, the reloaded page
   * opens an IDE on that folder. */
  prepareReload: (ide: string | null) => native<void>("reload_window", { ide }),
};
