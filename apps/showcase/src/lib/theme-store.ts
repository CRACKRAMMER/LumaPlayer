import { THEME_STORAGE_KEY } from "@luma/tokens";
import type { ThemeMode } from "@luma/tokens";
import type { ThemeStore } from "@luma/ui/theme";

/**
 * Where the workbench remembers its theme.
 *
 * Six lines, and deliberately its own rather than imported from either
 * application — apps do not import apps, and persistence is the application's
 * job by design: `@luma/tokens` exports the *key* (because `index.html` cannot
 * import it and three copies of a string is how they drift) and nothing more,
 * and `@luma/ui` exports the `ThemeStore` shape and no implementation. What is
 * left is one object literal per app, which is what "the application's to
 * persist" looks like.
 */
export const themeStore: ThemeStore = {
  read: () => localStorage.getItem(THEME_STORAGE_KEY),
  write: (mode: ThemeMode) => {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  },
};
