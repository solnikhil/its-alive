// ESLint flat config for the whole monorepo.
//
// TypeScript files are linted with type information: the project service
// picks the nearest tsconfig.json for each file (per package, or the root
// tsconfig.json for scripts/ and root config files).

import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    "**/node_modules/",
    "**/dist/",
    "**/.wrangler/",
    "coverage/",
    "playwright-report/",
    "test-results/",
    "tests/e2e/.assets/",
    "**/worker-configuration.d.ts",
    // Hand-written creatures (task 6.4): model-style Creature_Code under the
    // creature contract (four top-level declarations that nothing in the
    // file references), checked by the Parse_Check and run in the sandbox,
    // not repo JavaScript.
    "tools/phase0/fixtures/**/*.creature.js",
  ]),

  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-import-type-side-effects": "error",
      eqeqeq: ["error", "always"],
      "no-console": "off",
    },
  },

  {
    files: ["**/*.{js,mjs,cjs}"],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },

  {
    files: ["packages/page/src/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat["recommended-latest"]],
    languageOptions: { globals: globals.browser },
  },

  {
    files: ["packages/frame/src/**/*.ts"],
    languageOptions: { globals: globals.browser },
  },

  {
    files: ["scripts/**/*.ts", "tools/**/*.ts", "*.ts", "packages/page/vite.config.ts"],
    languageOptions: { globals: globals.node },
  },
);
