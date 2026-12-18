import type { EditorState } from "@codemirror/state";
import type { PanZoomMemory } from "../../components/PanZoom";
import {
  preferencesBackend,
  type DiagramLanguage,
} from "../../services/preferences";
import {
  content,
  createBoundFiles,
  type BoundFile,
} from "../shared/boundFiles";

export type Diagram = BoundFile;
export { content, dirty } from "../shared/boundFiles";

/** A new diagram starts with an editable example; it is saved only through Save As. */
export const STARTER = `flowchart LR
  idea[Idea] --> draft[Draft]
  draft --> review{Review}
  review -->|ok| done[Done]
  review -->|changes| draft
`;
const PLANTUML_STARTER = `@startuml
actor User
User -> Mozaik : open a diagram
Mozaik --> User : its picture
@enduml
`;

/** What new diagrams are written in (Settings → Diagrams). */
let preferred: DiagramLanguage = "mermaid";
export function setDiagramLanguage(language: DiagramLanguage) {
  preferred = language;
}
void preferencesBackend
  .get()
  .then((preferences) => setDiagramLanguage(preferences.diagramLanguage))
  .catch(() => {});
void preferencesBackend.onChange((preferences) =>
  setDiagramLanguage(preferences.diagramLanguage),
);

// The language of a diagram without a file; a file's extension says it.
const languages = new Map<string, DiagramLanguage>();
export function languageOf(diagram: BoundFile): DiagramLanguage {
  if (diagram.path)
    return /\.(puml|plantuml)$/i.test(diagram.path) ? "plantuml" : "mermaid";
  return (
    languages.get(diagram.id) ??
    // A recovered diagram: its text tells.
    (/^\s*@start/.test(content(diagram) ?? "") ? "plantuml" : "mermaid")
  );
}
export function createDiagram() {
  const id = diagramFiles.create();
  languages.set(id, preferred);
  return id;
}
export function chooseLanguage(id: string, language: DiagramLanguage) {
  languages.set(id, language);
}
export const starterOf = (id: string) =>
  languageOf(diagramFiles.get(id)) === "plantuml" ? PLANTUML_STARTER : STARTER;

export const diagramFiles = createBoundFiles({
  kind: "mermaid",
  extensions: ["mmd", "mermaid", "puml", "plantuml"],
  empty: (id) => starterOf(id),
  fileName: (item, name) =>
    languageOf(item) === "plantuml" ? `${name}.puml` : name,
  noun: "diagram",
});
interface ViewState extends PanZoomMemory {
  /** Share of the source editor in the split, kept across remounts. */
  ratio: number;
  editor: EditorState | null;
}
const views: Map<string, ViewState> =
  import.meta.hot?.data.diagramViews ?? new Map();
if (import.meta.hot) import.meta.hot.data.diagramViews = views;
export function viewState(id: string) {
  let view = views.get(id);
  if (!view) views.set(id, (view = { ratio: 0.5, editor: null }));
  return view;
}
export function disposeDiagram(id: string) {
  views.delete(id);
  languages.delete(id);
  diagramFiles.dispose(id);
}
export const isDiagramPath = diagramFiles.isPath;
