import { useCallback, useEffect, useState } from "react";

export type ScreenId =
  | "library"
  | "continue"
  | "favourites"
  | "playlists"
  | "history"
  | "player"
  | "settings";

export interface AppRoute {
  readonly screen: ScreenId;
  readonly playlistId?: string;
}

const VALID_SCREENS: ReadonlySet<string> = new Set<ScreenId>([
  "library",
  "continue",
  "favourites",
  "playlists",
  "history",
  "player",
  "settings",
]);

export function parseHashRoute(hash: string): AppRoute {
  const cleaned = hash.replace(/^#\/?/, "").trim();
  if (cleaned === "") return { screen: "library" };
  const [rawScreen, ...rest] = cleaned.split("/");
  if (rawScreen === undefined || !VALID_SCREENS.has(rawScreen)) {
    return { screen: "library" };
  }
  const screen = rawScreen as ScreenId;
  if (screen === "playlists" && rest.length > 0 && rest[0] !== "") {
    try {
      const playlistId = decodeURIComponent(rest[0] ?? "");
      if (playlistId !== "") return { screen, playlistId };
    } catch {
      return { screen };
    }
  }
  return { screen };
}

export function formatHashRoute(route: AppRoute): string {
  if (route.screen === "playlists" && route.playlistId !== undefined && route.playlistId !== "") {
    return `#/playlists/${encodeURIComponent(route.playlistId)}`;
  }
  return `#/${route.screen}`;
}

function readCurrentHash(): AppRoute {
  if (typeof window === "undefined") return { screen: "library" };
  return parseHashRoute(window.location.hash);
}

/**
 * Hash-based navigation synced with browser/PWA Back & Forward history.
 *
 * Keeps route state purely in the URL fragment (`#/library`, `#/playlists/:id`,
 * etc.) so static hosting, offline PWAs, and Tauri WebViews never require server
 * rewrites and Back gestures work naturally on both desktop and mobile.
 */
export function useHashRoute(): {
  readonly route: AppRoute;
  readonly navigate: (screen: ScreenId, options?: { readonly playlistId?: string; readonly replace?: boolean }) => void;
} {
  const [route, setRoute] = useState<AppRoute>(readCurrentHash);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = (): void => {
      setRoute(readCurrentHash());
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback(
    (
      screen: ScreenId,
      options: { readonly playlistId?: string; readonly replace?: boolean } = {},
    ): void => {
      const next: AppRoute =
        screen === "playlists" && options.playlistId !== undefined && options.playlistId !== ""
          ? { screen, playlistId: options.playlistId }
          : { screen };
      setRoute(next);
      if (typeof window === "undefined") return;
      const targetHash = formatHashRoute(next);
      if (window.location.hash === targetHash) return;
      try {
        if (options.replace) {
          window.history.replaceState(null, "", targetHash);
        } else {
          window.location.hash = targetHash;
        }
      } catch {
        // Sandboxed or opaque-origin history APIs fall back to React state only.
      }
    },
    [],
  );

  return { route, navigate };
}
