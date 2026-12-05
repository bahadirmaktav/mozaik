import {
  dirty,
  getDocument,
  hasDocument,
  updateDocument,
} from "../../documents/documents";
import {
  ENCODINGS,
  encodingLabel,
  encodingOf,
} from "../../documents/encodings";
import { native, saveDocument, type FileData } from "../../services/native";
import { pick } from "../contract/workspace";

/**
 * VS Code's encoding picker, shared by the Text and Code Editors' status bars: Reopen with
 * Encoding reads the saved file again in the chosen encoding (only without unsaved edits);
 * Save with Encoding writes the text in it, a character it cannot hold refusing the save.
 */
export async function pickEncoding(
  id: string,
  report: (error: unknown) => void,
) {
  if (!hasDocument(id)) return;
  const doc = getDocument(id);
  const action = doc.path
    ? await pick(
        `Select Action (${encodingLabel(doc)})`,
        [
          { id: "reopen", label: "Reopen with Encoding" },
          { id: "save", label: "Save with Encoding" },
        ],
        { selected: "reopen" },
      )
    : "save";
  if (!action || !hasDocument(id)) return;
  const current = getDocument(id);
  if (action === "reopen" && dirty(current)) {
    report(
      `Save or undo the changes to ${current.name} before reopening it with another encoding.`,
    );
    return;
  }
  const BOM = "UTF-8 BOM"; // never an encoding name
  const items =
    action === "save"
      ? [
          { name: "UTF-8", label: "UTF-8" },
          { name: BOM, label: "UTF-8 with BOM" },
          ...ENCODINGS.slice(1),
        ]
      : ENCODINGS;
  const selected =
    action === "save" && encodingOf(current) === "UTF-8" && current.bom
      ? BOM
      : encodingOf(current);
  const choice = await pick(
    action === "save" ? "Save with Encoding" : "Reopen with Encoding",
    items.map((e) => ({
      id: e.name,
      label: e.label,
      detail: e.name === selected ? "current" : undefined,
    })),
    { selected },
  );
  if (!choice || !hasDocument(id)) return;
  const doc2 = getDocument(id);
  try {
    if (action === "reopen") {
      if (!doc2.path || dirty(doc2)) return;
      const file = await native<FileData>("read_file", {
        path: doc2.path,
        encoding: choice,
      });
      if (!hasDocument(id) || dirty(getDocument(id))) return;
      updateDocument(id, { ...file, saved: file.text, conflict: null });
      return;
    }
    const encoding = choice === BOM ? "UTF-8" : choice;
    // UTF-16 always carries its byte order mark, a legacy encoding has none.
    const bom = choice === BOM || encoding.startsWith("UTF-16");
    const before = { encoding: doc2.encoding, bom: doc2.bom };
    updateDocument(id, { encoding, bom });
    let saved = false;
    try {
      saved = await saveDocument(id);
    } finally {
      if (!saved && hasDocument(id)) updateDocument(id, before);
    }
  } catch (e) {
    report(e);
  }
}
