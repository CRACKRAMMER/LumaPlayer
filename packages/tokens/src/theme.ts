/**
 * Theme modes, and the small runtime that applies one to a root element.
 *
 * Almost none of this is JavaScript's job. The stylesheet keys off the
 * `data-theme` attribute and off `prefers-color-scheme` itself, so switching
 * themes is one attribute write, and following the OS — including while the app is
 * open — is done by the browser re-evaluating a media query, not by a listener
 * this package has to keep alive. What is left is exactly two things: deciding
 * what the attribute should say, and telling a caller what the OS preference
 * *resolved* to, for the places CSS cannot reach (a canvas-rendered surface, a
 * `<meta name="theme-color">`, a native window's background).
 *
 * There is no React, no storage and no state here. Which mode the user chose is
 * the application's to persist — it arrives as an argument, and leaves as a
 * cleanup function.
 *
 * ## Why the attribute records the mode, not the resolved theme
 *
 * `applyTheme(root, "system")` writes `data-theme="system"` rather than reading
 * the OS and writing `"dark"` or `"light"`. The alternative — resolving in JS and
 * keeping a listener — means the page paints light until the script runs, and
 * stays wrong if it never runs. Letting the media query resolve it also means the
 * OS preference changing mid-session needs no code at all: the browser
 * re-evaluates it, and a component written against `var(--color-surface)` has
 * already changed colour before any listener could have fired.
 *
 * The cost is that app CSS cannot select on the resolved theme — `[data-theme="dark"]`
 * does not match in `system` mode on a dark desktop. App CSS that genuinely needs
 * this (inverting a logo, say) should use `@media (prefers-color-scheme: dark)`
 * for the same reason the tokens do; JavaScript that needs it takes the
 * `onResolve` callback.
 */

/** Every mode an application can be in. `system` follows the OS preference. */
export const THEME_MODES = ["light", "dark", "system"] as const;

export type ThemeMode = (typeof THEME_MODES)[number];

/** The two themes a mode can resolve to. */
export const RESOLVED_THEMES = ["light", "dark"] as const;

export type ResolvedTheme = (typeof RESOLVED_THEMES)[number];

/**
 * The attribute `applyTheme` writes and the stylesheet keys off.
 *
 * Exported because the pre-hydration script an app shell inlines (which sets the
 * attribute before first paint, to avoid a light flash for a user who chose dark
 * on a light desktop) has to write the same string, and three copies of
 * `"data-theme"` in three files is how they drift apart.
 */
export const THEME_ATTRIBUTE = "data-theme";

/**
 * The `localStorage` key an application remembers the chosen mode under.
 *
 * Here for the same reason as `THEME_ATTRIBUTE`, and it is the same drift with
 * one more copy: every app shell inlines a pre-paint script that reads this key
 * before any module can run, and there is now one such script per application.
 * The *mechanism* stays out of this package — no storage is touched here, and
 * persisting a mode is still the application's job — but the string is a fact
 * about the product rather than about any one shell, and three copies of it in
 * three HTML files is how they drift apart.
 */
export const THEME_STORAGE_KEY = "luma.theme";

/** Detaches whatever `applyTheme` subscribed. Safe to call more than once. */
export type ThemeCleanup = () => void;

/**
 * The part of an element that theming touches.
 *
 * `document.documentElement` satisfies this as it is, with no cast — the interface
 * exists so that a test can pass a two-method object instead, since the `core`
 * vitest project runs in Node with no DOM at all.
 */
export interface ThemeRoot {
  setAttribute(name: string, value: string): void;
}

/**
 * The OS light/dark preference, as something that can be read and watched.
 *
 * A port rather than a direct `matchMedia` call, for two reasons: this package's
 * runtime is tested in Node, and a desktop host may know the system theme from
 * somewhere else entirely (a Tauri window that reports it over IPC) and want to
 * supply its own answer.
 */
export interface SystemThemeSource {
  /** The preference right now. */
  readonly prefersDark: boolean;
  /**
   * Watch for changes. `listener` fires on *change only* — never immediately, so
   * a subscriber that also wants the current value reads `prefersDark` — and the
   * returned function detaches it.
   */
  subscribe(listener: (prefersDark: boolean) => void): ThemeCleanup;
}

/** The media query both the stylesheet and `systemThemeSource` are written against. */
const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The cleanup for a subscription that was never made. */
const noop: ThemeCleanup = () => undefined;

/**
 * The concrete theme a mode means right now. `system` is the only mode that needs
 * the OS preference, and it is passed in rather than read, so this is a pure
 * function an application can call with whatever it knows.
 */
export function resolveTheme(mode: ThemeMode, prefersDark: boolean): ResolvedTheme {
  if (mode === "system") return prefersDark ? "dark" : "light";
  return mode;
}

/**
 * Narrow an unknown — a value from `localStorage`, a settings file, a URL
 * parameter — to a mode. The settings layer persists a mode as a string, so
 * someone has to make that string safe to use; doing it here means nobody
 * downstream needs a cast.
 */
export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === "string" && (THEME_MODES as readonly string[]).includes(value);
}

/**
 * The browser's OS preference, via `matchMedia`.
 *
 * Where there is no `matchMedia` — Node, a worker, an embedded webview that does
 * not implement it — this reports light and never fires, so `system` mode works
 * everywhere instead of throwing on the one host that lacks it. A caller cannot
 * tell the difference between "no preference API" and "the user prefers light",
 * and for theming purposes there is none.
 *
 * `addEventListener("change")` is the modern form of the deprecated `addListener`;
 * every engine Luma targets (WebKit, Chromium, WebView2) has had it since 2020.
 */
export function systemThemeSource(): SystemThemeSource {
  const query =
    typeof window === "undefined" || typeof window.matchMedia !== "function"
      ? null
      : window.matchMedia(DARK_QUERY);

  if (query === null) return { prefersDark: false, subscribe: () => noop };

  return {
    // A getter, not `prefersDark: query.matches`. The property means "the
    // preference *right now*", and reading it once at construction gives a source
    // that reports the preference as it was when the page loaded, forever. It is
    // read again after every change notification by anything using this port as an
    // external store — `useSyncExternalStore` in `@luma/ui` is — and a snapshot
    // that never changes is a UI that never repaints.
    get prefersDark(): boolean {
      return query.matches;
    },
    subscribe: (listener) => {
      const onChange = (event: MediaQueryListEvent): void => listener(event.matches);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
  };
}

export interface ApplyThemeOptions {
  /**
   * Called with the resolved theme as soon as it is applied, and again every time
   * the OS preference flips while the mode is `system`.
   *
   * This is the whole reason `applyTheme` subscribes to anything: the tokens
   * themselves are already correct, but a canvas, a `<meta>` tag or a native
   * window has no way to read a CSS custom property.
   */
  readonly onResolve?: (theme: ResolvedTheme) => void;
  /**
   * The OS preference source, read in `system` mode only. Defaults to
   * `systemThemeSource()` — that is, to `matchMedia`.
   */
  readonly source?: SystemThemeSource;
}

/**
 * Apply a theme to a root element, and follow the OS while the mode is `system`.
 *
 * ```ts
 * const detach = applyTheme(document.documentElement, storedMode, {
 *   onResolve: (theme) => updateTitleBar(theme),
 * });
 * ```
 *
 * The attribute is the mode, always: `"light"` and `"dark"` override the OS, and
 * `"system"` leaves the stylesheet's media query in charge (see the note at the
 * top of this file for why). Nothing is persisted, and the returned cleanup
 * detaches the OS watcher — it deliberately does not remove the attribute, since
 * the next `applyTheme` is what decides the new value.
 */
export function applyTheme(
  root: ThemeRoot,
  mode: ThemeMode,
  options: ApplyThemeOptions = {},
): ThemeCleanup {
  root.setAttribute(THEME_ATTRIBUTE, mode);

  const { onResolve } = options;

  // An explicit mode is fully described by the attribute: the OS preference is
  // never consulted, and no source is even constructed.
  if (mode !== "system") {
    onResolve?.(mode);
    return noop;
  }

  const source = options.source ?? systemThemeSource();
  onResolve?.(resolveTheme(mode, source.prefersDark));

  // With nothing listening for the resolved theme there is nothing to watch for:
  // the CSS media query handles the whole job on its own.
  if (onResolve === undefined) return noop;

  return source.subscribe((prefersDark) => onResolve(resolveTheme(mode, prefersDark)));
}
