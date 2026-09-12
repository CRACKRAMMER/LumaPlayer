import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import babelParser from "@babel/eslint-parser";

/**
 * Luma lint configuration.
 *
 * ## Why Babel parses TypeScript here
 *
 * The toolchain runs TypeScript 7, which is the native (Go) port: its package
 * exports `lib/version.cjs` as the main entry and ships no compiler API at all.
 * `typescript-eslint` drives that API, so it cannot run against it — its peer
 * range stopping at `<6.1.0` is a symptom, not the cause, and no version bump
 * fixes it. `@babel/eslint-parser` strips the type syntax and yields an AST
 * good enough for every rule below, none of which needs type information.
 *
 * The tradeoff is explicit: rules that need the type checker
 * (`no-floating-promises`, `no-misused-promises`, `consistent-type-imports`,
 * …) are not available. `tsc --strict` covers type *correctness*; this file
 * covers syntax, React, and — most importantly — the import boundaries below.
 *
 * ## The boundaries are load-bearing
 *
 * The `no-restricted-imports` blocks enforce the dependency direction in
 * docs/ARCHITECTURE.md § Dependency Rules. They are the only automated defence
 * against the layering rotting, so if this file stops parsing TypeScript the
 * *entire* architecture guarantee silently disappears — which is exactly what
 * happened once already. `pnpm lint` must therefore never be run with a
 * parser that cannot read the files it is pointed at.
 */

/**
 * Babel parser options for TypeScript.
 *
 * The type syntax is enabled through `parserOpts.plugins`, not through
 * `@babel/preset-typescript`. That is not a style choice: when `babelrc` and
 * `configFile` are both false, `@babel/eslint-parser` skips `@babel/core`
 * entirely and calls `@babel/parser` directly with exactly
 * `getParserPlugins(babelOptions)` — which reads `parserOpts.plugins` and
 * nothing else. Presets passed here would be silently ignored and every
 * TypeScript file would fail to parse.
 *
 * `.ts` and `.tsx` need different plugin options (`isTSX` decides whether `<`
 * opens a type argument or a JSX element), so they get separate config blocks.
 * The `estree` plugin ESLint requires is prepended by the parser itself.
 */
const babelParserOptions = (isTSX) => ({
  babelrc: false,
  configFile: false,
  sourceType: "module",
  parserOpts: {
    plugins: [
      ["typescript", { isTSX, disallowAmbiguousJSXLike: isTSX }],
      "jsx",
    ],
  },
});

/**
 * Shared rule overrides for TypeScript.
 *
 * `no-undef` and `no-unused-vars` cannot work on TypeScript: the parser strips
 * the types, so type-only globals look undefined and Babel emits no scope
 * binding for a `declare`d name. `tsc --strict` owns both.
 */
const typescriptRules = {
  "no-undef": "off",
  "no-unused-vars": "off",
  "no-useless-constructor": "off",
};
export default [
  {
    ignores: [
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/node_modules/**",
      "**/playwright-report/**",
      "**/test-results/**",
      "src-tauri/target/**",
      "**/*.d.ts",
    ],
  },

  js.configs.recommended,

  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    rules: {
      "no-console": ["warn", { allow: ["warn", "error"] }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": "error",
      "no-var": "error",
    },
  },

  // TypeScript files get the Babel parser and a TS-aware rule set.
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        ecmaFeatures: { jsx: true },
        babelOptions: babelParserOptions(false),
      },
    },
    rules: typescriptRules,
  },
  {
    files: ["**/*.tsx"],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        ecmaFeatures: { jsx: true },
        babelOptions: babelParserOptions(true),
      },
    },
    rules: typescriptRules,
  },

  // React packages
  {
    files: ["packages/ui/**/*.{ts,tsx}", "packages/media-ui/**/*.{ts,tsx}", "apps/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },

  // ---- Architectural boundaries -------------------------------------------
  {
    files: ["packages/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@luma/media-ui",
                "@luma/player-core",
                "@luma/media-core",
                "@luma/platform",
                "@luma/library-core",
                "@luma/subtitles",
                "@luma/web",
                "@luma/desktop",
                "@luma/showcase",
                "@tauri-apps/*",
                "zustand",
                "hls.js",
                "dashjs",
              ],
              message:
                "@luma/ui must stay free of media, player, platform and app concerns — it has to be reusable by unrelated React projects.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/media-ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@tauri-apps/*",
                "@luma/platform",
                "@luma/library-core",
                "@luma/web",
                "@luma/desktop",
                "@luma/showcase",
                "react-router*",
                "@tanstack/react-router",
              ],
              message:
                "@luma/media-ui may understand media, but not platforms, storage, routing or the Luma app shell.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "packages/player-core/**/*.ts",
      "packages/media-core/**/*.ts",
      "packages/subtitles/**/*.ts",
      "packages/library-core/**/*.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "react",
                "react-dom",
                "react/*",
                "@luma/media-ui",
                "@luma/ui",
                "@luma/platform",
                "@tauri-apps/*",
                "@luma/web",
                "@luma/desktop",
                "zustand",
              ],
              message:
                "Core packages are headless: no React, no UI, no platform SDKs, no app code.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/*/src/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@luma/web", "@luma/desktop", "@luma/showcase", "../../../apps/*"],
              message:
                "Packages must never import an application. (docs/ARCHITECTURE.md § Dependency Rules)",
            },
          ],
        },
      ],
    },
  },

  // Tests and scripts get a looser leash.
  {
    files: ["**/*.test.{ts,tsx}", "tests/**", "scripts/**", "e2e/**"],
    rules: {
      "no-console": "off",
    },
  },
];
