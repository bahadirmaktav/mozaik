/** What the IDE's language client tells clangd and rust-analyzer it supports. */
import { semanticCapabilities } from "./semanticTokens";
import { inactiveCapabilities } from "./inactiveRegions";

export const capabilities = {
  textDocument: {
    codeAction: {
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: [
            "",
            "quickfix",
            "refactor",
            "refactor.extract",
            "refactor.inline",
            "refactor.rewrite",
            "source",
          ],
        },
      },
      isPreferredSupport: true,
    },
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    rename: { prepareSupport: true },
    rangeFormatting: {},
    publishDiagnostics: { relatedInformation: false },
    semanticTokens: semanticCapabilities,
    // clangd's extension: code the preprocessor leaves out.
    inactiveRegionsCapabilities: inactiveCapabilities,
  },
  workspace: { applyEdit: true, workspaceEdit: { documentChanges: true } },
  window: { workDoneProgress: true },
};

/** rust-analyzer's extensions VS Code's client turns on. */
export const rustCapabilities = {
  ...capabilities,
  textDocument: { ...capabilities.textDocument, inlayHint: {} },
  experimental: { serverStatusNotification: true },
};
