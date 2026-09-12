/**
 * `@luma/tokens` — Luma's design tokens.
 *
 * Three things live here, and nothing else:
 *
 *  1. **The schema** (`./schema`): every token, its group, what it is for and its
 *     value per theme. It is the only place a value is written down; the
 *     stylesheet, the runtime map and the contrast tests are all derived from it.
 *  2. **The stylesheet** (`@luma/tokens/css`, rendered by `./css`): the custom
 *     properties an application imports once, themes through the `data-theme`
 *     attribute, and overrides without touching a component.
 *  3. **The theme runtime** (`./theme`): the mode union, `applyTheme`, and the
 *     OS-preference port. Small on purpose — the CSS does the switching, because
 *     CSS is what keeps working when no script has run yet.
 *
 * Typical use, in an application entry point:
 *
 * ```ts
 * import "@luma/tokens/css";
 * import { applyTheme, type ThemeMode } from "@luma/tokens";
 *
 * const stored: unknown = JSON.parse(localStorage.getItem("luma.theme") ?? "null");
 * applyTheme(document.documentElement, isThemeMode(stored) ? stored : "system");
 * ```
 *
 * Components then write `background: var(--color-surface)` and never a raw value:
 * the point of the layer is that a component has no opinion about colour, so a
 * theme change — or an application that overrides two tokens — is not a component
 * change.
 *
 * No React, no state library, no runtime dependencies: this package is imported by
 * `@luma/ui`, which has to stay usable by a React project that has never heard of
 * Luma, and by the apps, which run in a webview.
 */

export * from "./schema";
export * from "./css";
export * from "./theme";
