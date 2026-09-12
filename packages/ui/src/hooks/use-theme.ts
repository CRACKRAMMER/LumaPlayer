import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { applyTheme, isThemeMode, resolveTheme, systemThemeSource } from "@luma/tokens";
import type { ResolvedTheme, SystemThemeSource, ThemeMode, ThemeRoot } from "@luma/tokens";

import { useControllableState } from "./use-controllable-state";
import { useSyncedLayoutEffect } from "./use-synced-layout-effect";

/**
 * The React half of theming.
 *
 * `@luma/tokens` owns the palette, the `data-theme` attribute and the OS
 * preference port; it deliberately has no React and no state. What is left over
 * is the part a component cannot do for itself: remembering which mode the user
 * chose, telling the DOM about it, and answering "what does that resolve to right
 * now" for the places CSS cannot reach — a canvas, a `<meta name="theme-color">`,
 * a native window's background.
 *
 * ## This does not replace the inline script
 *
 * An app shell should still write `data-theme` from an inline `<script>` in
 * `<head>`, before first paint. This hook cannot: it runs after React mounts,
 * which is after the browser has already painted the default theme. A user who
 * chose dark on a light desktop gets a white flash, and no amount of care in here
 * prevents it. The script and this hook write the same attribute through the same
 * `applyTheme`, so they agree by construction — the script just gets there first.
 *
 * ## The resolved theme is derived, never stored
 *
 * It would be easy to keep a `resolvedTheme` state and update it from
 * `applyTheme`'s `onResolve` callback. That would also be a second subscription to
 * the same media query, and two subscribers answering one question is how they
 * end up disagreeing. Instead the OS preference is read through
 * `useSyncExternalStore` and the resolved theme is computed from it during render,
 * so there is one source and no state to fall out of step.
 */

/**
 * Where a chosen mode is remembered between sessions.
 *
 * A structural port rather than an imported interface: `@luma/ui` has to stay
 * liftable into a React project that has never heard of Luma, so it cannot depend
 * on the platform storage adapters — and it does not need to. A browser app passes
 * two `localStorage` calls; a desktop app passes whatever its settings store
 * offers; neither side imports the other, and TypeScript checks the shape.
 *
 * `read` returns `unknown` because that is the truth of it: this is a string in a
 * file a user can edit, a value left by an older version, or nothing at all. It is
 * validated on the way in rather than trusted.
 */
export interface ThemeStore {
  /** The stored mode, or anything else that happens to be there. */
  read(): unknown;
  write(mode: ThemeMode): void;
}

export interface UseThemeOptions {
  /**
   * The mode, when the caller wants to own it.
   *
   * Passing it makes the hook controlled: the prop is the truth, `setMode` only
   * reports, and `store` is ignored — a caller who owns the value owns persisting
   * it too, and half-owning it here is how the store and the prop start
   * disagreeing. Passing nothing leaves the hook in charge of its own state.
   */
  mode?: ThemeMode;
  /** The mode to start from when uncontrolled, and nothing was stored. */
  defaultMode?: ThemeMode;
  /** Called with every mode the hook is asked to move to, in both modes. */
  onModeChange?: (mode: ThemeMode) => void;
  /**
   * Persistence for the uncontrolled value: read once to seed, written on every
   * change. Must be stable across renders — a module-level constant, or a
   * `useMemo` — because it is read by the setter, which is passed to dependency
   * arrays and must not change identity.
   */
  store?: ThemeStore;
  /**
   * The element to write `data-theme` to. Defaults to `document.documentElement`,
   * which is what makes the theme global. Pass one to theme a subtree — a preview
   * pane inside an otherwise light app — or to keep a test off the global
   * document.
   */
  root?: ThemeRoot;
  /**
   * The OS preference source. Defaults to `matchMedia`; a desktop host that knows
   * the system theme from somewhere else can supply its own.
   */
  source?: SystemThemeSource;
}

export interface ThemeController {
  /** The mode that was chosen, which is what the attribute says. */
  readonly mode: ThemeMode;
  /** What that mode means right now — `system` resolved against the OS. */
  readonly resolvedTheme: ResolvedTheme;
  /** Choose a mode. In controlled mode this only reports. */
  readonly setMode: (mode: ThemeMode) => void;
}

const DEFAULT_MODE: ThemeMode = "system";

/**
 * The server's answer to "does the user prefer dark".
 *
 * Light, arbitrarily but not indifferently: a server has no idea, and of the two
 * wrong answers, guessing light matches the stylesheet's own default and the
 * `<html>` an unstyled page renders as. A client that hydrates into dark corrects
 * it on the first commit.
 */
const serverPrefersDark = (): boolean => false;

/**
 * The theme, as React state.
 *
 * ```tsx
 * const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore });
 *
 * <meta name="theme-color" content={resolvedTheme === "dark" ? "#000" : "#fff"} />
 * ```
 */
export function useTheme(options: UseThemeOptions = {}): ThemeController {
  const {
    mode: controlledMode,
    defaultMode = DEFAULT_MODE,
    onModeChange,
    store,
    root,
    source,
  } = options;

  // Read once and lazily. Reading storage on every render would be a side effect
  // in the render path, and the value can only matter on the first one anyway —
  // `useState` ignores its initial argument after that.
  const [storedMode] = useState<ThemeMode | undefined>(() =>
    controlledMode === undefined ? readStoredMode(store) : undefined,
  );

  const [mode, setModeState] = useControllableState<ThemeMode>({
    value: controlledMode,
    defaultValue: storedMode ?? defaultMode,
    onChange: onModeChange,
  });

  // Read by the setter and by an effect that must not re-run when they change.
  // A ref is the only place a value can live that an event handler reads but a
  // dependency array ignores — and writing it during render is what
  // `react-hooks/refs` objects to, correctly, so it happens in a layout effect.
  const storeRef = useRef(store);
  const rootRef = useRef(root);
  const controlledRef = useRef(controlledMode);
  useSyncedLayoutEffect(() => {
    storeRef.current = store;
    rootRef.current = root;
    controlledRef.current = controlledMode;
  });

  const themeSource = useMemo(() => source ?? systemThemeSource(), [source]);

  const prefersDark = useSyncExternalStore(
    useCallback(
      (onStoreChange) => themeSource.subscribe(() => onStoreChange()),
      [themeSource],
    ),
    useCallback(() => themeSource.prefersDark, [themeSource]),
    serverPrefersDark,
  );

  // Before paint, not after. A mode change applied from a passive effect lands one
  // frame late, and that frame is the old theme — the same flash the inline script
  // exists to avoid, arriving by a different route.
  useSyncedLayoutEffect(() => {
    const target = rootRef.current ?? defaultThemeRoot();
    if (target === null) return;

    // Deliberately without `onResolve`: the resolved theme is derived above from
    // this same source, and calling `applyTheme` with a callback would open a
    // second subscription to answer a question already answered.
    applyTheme(target, mode);
  }, [mode]);

  const setMode = useCallback(
    (next: ThemeMode) => {
      setModeState(next);

      // Only when the hook owns the value. A controlled caller has taken the mode
      // over, so persisting it here would leave two records of one decision.
      if (controlledRef.current === undefined) writeStoredMode(storeRef.current, next);
    },
    [setModeState],
  );

  const resolvedTheme = resolveTheme(mode, prefersDark);

  return useMemo(
    () => ({ mode, resolvedTheme, setMode }),
    [mode, resolvedTheme, setMode],
  );
}

/** The element theming applies to by default, or `null` where there is none. */
function defaultThemeRoot(): ThemeRoot | null {
  return typeof document === "undefined" ? null : document.documentElement;
}

/**
 * The stored mode, if there is one and it is usable.
 *
 * The `catch` is not defensive padding: `localStorage` throws on read in a
 * browser with storage blocked, and a theme preference is not worth taking the
 * application down for. A user in that state gets the default theme and a
 * functioning player, which is the correct trade.
 */
function readStoredMode(store: ThemeStore | undefined): ThemeMode | undefined {
  if (store === undefined) return undefined;

  try {
    const stored = store.read();
    return isThemeMode(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

/** The same trade on the way out: a failed write must not break the mode change. */
function writeStoredMode(store: ThemeStore | undefined, mode: ThemeMode): void {
  try {
    store?.write(mode);
  } catch {
    // The theme still changed; only remembering it across sessions did not.
  }
}
