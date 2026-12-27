import js from "@eslint/js";
import globals from "globals";
import prettier from "eslint-config-prettier";

export default [
  { ignores: ["node_modules/"] },
  js.configs.recommended,
  {
    files: ["app.js", "query.js"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["tests/**/*.js"],
    languageOptions: { globals: globals.node },
  },
  // Smoke specs run in node but embed browser code inside
  // page.evaluate callbacks.
  {
    files: ["smoke/**/*.js", "playwright.config.js"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  // Prettier owns formatting; TypeScript (make check) owns types,
  // so no eslint jsdoc plugin rules here.
  prettier,
  {
    files: ["scripts/screenshots.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
];
