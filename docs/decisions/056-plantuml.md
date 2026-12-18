# 056: PlantUML beside Mermaid

Status: accepted (2026-12-18). The user asked for PlantUML in the same module as Mermaid, with the
language chosen in its settings, and chose to run it with their own Java and `plantuml.jar`.

- **One module, Diagrams.** Its ID stays `mermaid`, so layout templates keep working. A file's
  extension says its language (`.mmd`, `.mermaid`; `.puml`, `.plantuml`). A new diagram takes the
  one of Settings → Diagrams → Language, and its bar changes it until it has a file. Save As offers
  `.puml` for PlantUML. Files follow the diagram rules of [008](008-mermaid.md).
- **The user's tools.** PlantUML is a Java program: Mozaik runs the `plantuml.jar` the user chose in
  Settings with the `java` on `PATH` (or in `JAVA_HOME`). It bundles and downloads neither. Without
  them the preview says what is missing; Mermaid needs none of it.
- **A closed process.** Rust builds the command line; the renderer only sends the text. The diagram
  goes in and the SVG comes out through pipes, with PlantUML's `SANDBOX` security profile, so an
  `!include` or a picture reads no file and no address. One drawing runs at a time, ends after 30
  seconds, and its output is limited. Layout is PlantUML's own Smetana: Graphviz is not started.
- **Shown as a picture.** The SVG is an `<img>` on white, not markup of the page: scripts and links
  in it do nothing.

## Not done

PlantUML blocks in Markdown previews, a skin for the dark theme, completion of PlantUML's syntax.
