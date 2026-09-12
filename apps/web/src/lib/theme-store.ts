import type { ThemeMode } from "@luma/tokens";
import type { ThemeStore } from "@luma/ui/theme";

/**
 * Where the chosen theme is remembered.
 *
 * `localStorage`, through the structural port `@luma/ui` declares — this file is
 * the whole adapter, which is the point of the port being structural rather than
 * an interface both sides import.
 *
 * The key is duplicated in `index.html`'s pre-paint script, which runs before any
 * module and so cannot import it. `theme-boot.test.ts` asserts the two agree.
 */
export const THEME_STORAGE_KEY = "luma.theme";

/**
 * Reading and writing both throw in a browser with storage blocked, and
 * `useTheme` catches on both sides: the theme change still happens, it just is
 * not remembered. Nothing here needs to defend itself, and a `try` that swallowed
 * the error at this level would hide which of the two failed.
 */
export const themeStore: ThemeStore = {
  read: () => localStorage.getItem(THEME_STORAGE_KEY),
  write: (mode: ThemeMode) => {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  },
};
