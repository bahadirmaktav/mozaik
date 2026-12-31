import { native } from "./native";

/** The files and folders the Text Editor opened last, and the drawings and diagrams Excalidraw
 * and Diagrams did, newest first, apart from the IDE's folders. */
export interface TextRecents {
  files: string[];
  folders: string[];
  drawings: string[];
}

/** Typed adapter for `text_recents.rs`; browser tests replace it. */
export const textRecentsBackend = {
  /** Only those that still exist. */
  list: () => native<TextRecents>("text_recents"),
  add: (kind: "file" | "folder" | "drawing", path: string) =>
    native<void>("text_recents_add", { kind, path }),
};
