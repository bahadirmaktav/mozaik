import { baseName, plainPath } from "../../lib/paths";
import type { PickItem } from "../../plugins/ide/editor/editors";
import type { FileModule } from "../../plugins/registry";
import { textRecentsBackend } from "../../services/textRecents";

interface BoundFilesContext {
  choose: (title: string, items: PickItem[]) => Promise<string | null>;
  /** Shows the opened item; false when it found no place. */
  show: (id: string, module: FileModule, path: string | null) => boolean;
  hidden: (id: string) => boolean;
  report: (error: unknown) => void;
}

/**
 * Opening Excalidraw's drawings and Diagrams' files. Without a path, their Open… offers the
 * module's files opened before, newest first (the `drawings` list of `text_recents.rs`), then
 * Browse…, the module's open dialog, which opens at once while there are none (decision 016).
 */
export function createBoundOpener({
  choose,
  show,
  hidden,
  report,
}: BoundFilesContext) {
  /** A recent file, \`null\` for the dialog, or \`undefined\` when the list was closed. */
  async function chooseRecent(module: FileModule) {
    const BROWSE = "<browse>"; // never a path: those are absolute
    const recents = await textRecentsBackend
      .list()
      .then((all) => (all.drawings ?? []).filter(module.files.isPath))
      .catch(() => [] as string[]);
    if (!recents.length) return null;
    const choice = await choose(`Open ${module.plugin.name} File`, [
      { id: BROWSE, label: "Browse…", detail: "the open dialog" },
      ...recents.map((path) => ({
        id: path,
        label: baseName(path),
        detail: path,
      })),
    ]);
    return choice === null ? undefined : choice === BROWSE ? null : choice;
  }
  /** Opens a drawing or diagram file; \`null\` asks for one. */
  return async function openBound(
    module: FileModule,
    path: string | null = null,
  ) {
    try {
      const chosen = path ?? (await chooseRecent(module));
      if (chosen === undefined) return;
      const id = await module.files.openFile(chosen);
      const opened = id ? module.files.get(id).path : null;
      // Only a convenience for the next Open…: a failure here changes nothing.
      if (opened)
        void textRecentsBackend
          .add("drawing", plainPath(opened))
          .catch(() => {});
      // An already open file is only activated; never dispose it.
      const shown = !id || show(id, module, path);
      if (id && !shown && hidden(id)) module.plugin.dispose(id);
    } catch (e) {
      report(e);
    }
  };
}
