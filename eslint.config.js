import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

// Only rules that find mistakes: Prettier has the formatting, tsc the types and unused names.
export default defineConfig(
  { ignores: ["dist", "src-tauri", "test-results", "**/*.local"] },
  js.configs.recommended,
  // Messages are written for the user; `cause` also needs a newer TypeScript library target.
  { rules: { "preserve-caught-error": "off" } },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommended],
    rules: {
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "@typescript-eslint/await-thenable": "error",
      "react-hooks/rules-of-hooks": "error",
      // The cases from before the rule are listed in eslint-suppressions.json; add none.
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: ["scripts/**", "*.{js,ts}", "tests/**"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
