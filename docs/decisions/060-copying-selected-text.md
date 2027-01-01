# 060 — Copying selected text

On 2027-01-01 the user reported that after selecting text in the Agent's chat and pressing
Ctrl+C nothing shows that it was copied, there and in other modules, and asked for a Copy on
right click.

## Decision

- One component beside the application (`components/CopySelection.tsx`) serves every module.
- **"Copied" shows above the pointer** for 1.2 s when read-only text or a terminal's selection is
  copied (a terminal also clears its selection). Text fields and editors stay as they are:
  the selection stays there, and copying in them is frequent.
- **A right click on selected text offers Copy**, in text fields, editors and terminals too. A
  module's own context menu comes first, and without a selection no menu appears. The copy is the
  WebView's own, so formatting is kept; if the selected text was drawn again meanwhile (an answer
  still being written), its plain text is copied.
