import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["dist/", "src-tauri/", "node_modules/"]),
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  reactHooks.configs.flat["recommended-latest"],
  {
    languageOptions: {
      globals: globals.browser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  // The end-to-end suite runs in node, not in the window.
  { files: ["e2e/**/*.ts"], languageOptions: { globals: globals.node } },
  // This file belongs to no tsconfig, so it has no type information.
  { files: ["eslint.config.js"], extends: [tseslint.configs.disableTypeChecked] },
);
