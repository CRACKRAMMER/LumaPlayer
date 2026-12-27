/**
 * The shared application, and the reason `apps/desktop` depends on this app.
 *
 * ## Why one app rather than two
 *
 * Luma's desktop build is the same product in a WebView with a shell behind it.
 * The difference between the two builds is which `PlatformAdapter` the entry
 * point constructs and whether a `luma://` resolver is available — two facts,
 * both of which the composition root knows before it renders anything. So the
 * application itself takes them as props and is otherwise identical, which is
 * what makes "the UI does not know which platform it is on" true rather than
 * aspirational: there is no second copy that could come to disagree.
 *
 * ## Why apps may import apps here
 *
 * `docs/ARCHITECTURE.md`'s direction is `packages` never import `apps`, and
 * `eslint.config.js` enforces it — a package that knew about an application
 * could not be lifted into another project. The reverse is not forbidden and is
 * not the same thing: this is one application's entry points sharing its shell,
 * and the dependency runs app → app. The alternative was a tenth package
 * holding the shared screens, which would have to be added to the brief's
 * package list and to every list that mirrors it, to hold an `App` that is
 * already exactly where both entry points need it.
 *
 * `exports` points at TypeScript source, like every package in this repository:
 * Vite is what turns it into a bundle, and `apps/desktop/vite.config.ts` and
 * `apps/desktop/src/styles.css` are where the two consequences of reaching
 * across a workspace link are handled.
 *
 * ## What is exported, and what deliberately is not
 *
 * `App`, `mount` and `createSession` — the three things an entry point needs to
 * start the application. The screens, the hooks and the player frame are not:
 * they are this app's internals, and an entry point that reached past `mount`
 * into a screen would be an entry point that has to be updated whenever a screen
 * is.
 */

export { App } from "./app";
export type { AppProps } from "./app";
export { ROOT_ELEMENT_ID, mount } from "./mount";
export { createSession } from "./lib/session";
export type {
  ConversionManager,
  ConversionMode,
  ConversionOutcome,
  ConversionState,
  LumaSession,
  SessionOptions,
} from "./lib/session";
export { createWebLocalSourceResolver } from "./lib/web-local-source";
export { THEME_STORAGE_KEY, themeStore } from "./lib/theme-store";
