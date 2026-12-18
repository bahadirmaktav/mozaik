# 029: Markdown preview links and pictures, recent projects, VS Code-like dark themes

Status: accepted. The user asked that a Markdown preview open the files it links to (a
README's link to `AGENTS.md`) and show a README's pictures, as VS Code's preview does, and for
more dark themes after VS Code's.

## Markdown preview

- **A README's HTML layout.** The Text and Code Editors' preview (`MarkdownPane`) parses with
  `parseMarkdown(source, { html: true })`: a fixed set of tags (`p`, `div`, `a`, `img`, `br`,
  `sub`, `sup`, `b`, `i`, `table`, `tr`, `td`, `details`, `summary`, `kbd`, headings, lists…)
  becomes elements, with only `align`, sizes (`width`/`height` as numbers, px or %), cell spans,
  `href`, `src`, `alt`, `title` and `open` kept. Event handlers, `style`, classes and other
  attributes are dropped; `script`, `style`, `iframe`, `svg`, `object`, `template` and similar
  tags are dropped with their content (since [031](031-editor-structure-and-diagrams.md) a
  closed `<svg>…</svg>` is drawn as a picture instead); other tags keep only their text. HTML still never reaches
  the page as markup: the parser makes the same plain node tree React renders. Tasks and Notes
  keep raw HTML as text (decision 005).
- **Links** are `role="link"` spans, never `<a href>`, so the WebView cannot navigate. A
  `#heading` scrolls the preview to the heading with that GitHub anchor; a relative or `file:`
  link is resolved against the document's folder (`markdownLinks.ts`) and opened by the App:
  beside code with the IDE's `reveal` (pictures and other files as file tabs), elsewhere as a
  Text Editor tab of that panel. A file that is not text opens in no other application from a
  link, only a notice says so: a link's text and tooltip can name another file, and types that
  are not programs still act on their own (`.rdp` connects to a server, `.iqy` fetches a web
  query, `.docm` holds macros, `.iso` mounts), so a README must not launch them with one click.
  The File Manager, where the user sees the file's real name, still opens them (found in the
  v0.14.0 security check, before any release had links). A root-relative link (`/docs/x.md`) is the repository root on GitHub and
  opens nothing on Windows, and no link or picture of a local document names another computer
  (`\\server\share`, `//server`, `file://server`, also percent-encoded): reading it would make
  Windows sign in to that server and send the user's NTLM hash (tested). Web links open in the system's browser since
  [053](053-web-addresses.md); `mailto:` opens nothing. Their address is the tooltip. Other schemes
  (`javascript:`, `data:`) open nothing.
- **Pictures** with a local address and an image extension are read with the existing
  `drawings_read_image` command (images only) and shown from blob URLs, as image tabs are, so
  an SVG's scripts and references never run or load. Each picture is read once while the
  preview is shown; web pictures stay their text, and the CSP keeps them from loading anyway.

## Recent projects

The user asked that **Add to Workspace: IDE** in the palette list Empty Project first and the
ten projects opened last under it, to open a project in one step. `ide-recent.json` keeps the
ten folders opened last (`roots`, newest first, one entry per folder, compared without case on
Windows) and still writes `root`, the newest, which earlier versions read; their file is read
as a list of one. `project_recents` returns those that still exist. The palette then shows a
pick list: Empty Project opens an IDE without a folder, even as the window's first IDE (which
otherwise reopens the folder opened last); a folder opens the IDE on it. The launcher and
templates keep their behavior.

## Dark themes

Removed on 2026-12-05: five calm themes replace them ([021](021-themes-and-zoom.md)).

Ten dark themes join the six original ones, after VS Code's own dark themes and two
well-known ones: Dark Modern, Dark+, Monokai, One Dark, Dracula, Solarized Dark, Abyss,
Tomorrow Night Blue, Kimbie Dark and High Contrast Dark. Each maps its editor, side bar,
widget, list-hover, selection and token colors onto Mozaik's tokens; a few muted and comment
colors are a little brighter than the originals for readable labels. They are plain token
sets in `themes.ts`, like the others; nothing is loaded.

Ten more dark themes follow well-known editor color schemes the same way (2026-11-10): Nord,
Gruvbox Dark, Tokyo Night, Catppuccin Mocha, GitHub Dark, Ayu Mirage, Everforest Dark, Rosé
Pine, Night Owl and Material Palenight. Terminals take their colors from the tokens, as with
the others.
