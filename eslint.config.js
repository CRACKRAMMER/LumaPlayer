import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * Luma lint configuration.
 *
 * Scope note: the toolchain runs TypeScript 7, which `typescript-eslint`
 * (8.x) cannot parse yet — its peer range stops at `<6.1.0`. Rather than pin
 * the compiler to an older major, ESLint owns only what it can do without a
 * type-aware parser (syntax, React rules, import boundaries), and `tsc
 * --strict` owns type correctness. Type-aware lint rules are deliberately not
 * configured here; see docs/DEVELOPMENT.md § Toolchain.
 *
 * The `no-restricted-imports` blocks below are load-bearing: they enforce the
 * dependency direction documented in docs/ARCHITECTURE.md § Dependency Rules,
 * so layering cannot rot silently.
 */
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
      "no-undef": "off", // TypeScript handles this; the base parser cannot see type-only globals.
      "no-unused-vars": "off", // ditto — `tsc --noUnusedLocals` covers it.
    },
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
