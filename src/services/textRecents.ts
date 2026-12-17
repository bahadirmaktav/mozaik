import { native } from "./native";

/** The files and folders the Text Editor opened last, newest first, apart from the IDE's. */
export interface TextRecents {
  files: string[];
  folders: string[];
}

/** Typed adapter for `text_recents.rs`; browser tests replace it. */
export const textRecentsBackend = {
  /** Only those that still exist. */
  list: () => native<TextRecents>("text_recents"),
  add: (kind: "file" | "folder", path: string) =>
    native<void>("text_recents_add", { kind, path }),
};
