# 043 — Text files in other encodings

The user asked on 2026-12-05 that the Text and Code Editors open files VS Code opens, such as a
C++ header whose Turkish comments were written in Windows-1254: Mozaik refused it as
"Unsupported encoding: only UTF-8 text is accepted".

## Decision

- **Read.** `files.rs` reads a byte order mark first (UTF-8, UTF-16 LE/BE), then UTF-8 when the
  bytes are valid UTF-8, else the legacy encoding Firefox's detector (`chardetng`, decoding by
  `encoding_rs`) guesses. A file whose bytes contain NUL (outside UTF-16) or control characters
  stays refused as binary. A legacy encoding is used only when encoding the text again gives
  back the very same bytes, so a save of an unchanged file never changes it.
- **Save in the same encoding.** `FileData` and `SaveRequest` carry `encoding` (the WHATWG
  name; requests without one are UTF-8). A save, search replace and a language server's edit
  of a closed file write the file's own encoding. A character the encoding cannot hold stops
  the save with its name instead of writing a replacement.
- **The user decides otherwise.** The encoding in the editors' status bars (`UTF-8`,
  `UTF-8 BOM`, `Windows 1254`, ...) opens VS Code's picker (`plugins/shared/encoding.ts`, also
  the Text Editor's palette command Change File Encoding): Reopen with Encoding reads the saved
  file again in the chosen one (refused while it has unsaved edits), Save with Encoding writes it
  in the chosen one (UTF-8, UTF-8 with BOM, UTF-16 with its BOM, or a legacy encoding).
- **Kept as before.** Notes keep the encoding their note was read in. Excalidraw drawings and
  Mermaid diagrams open only in UTF-8, since their autosave would otherwise change a file's
  encoding without asking. Recovery snapshots are recovered as new UTF-8 documents.
