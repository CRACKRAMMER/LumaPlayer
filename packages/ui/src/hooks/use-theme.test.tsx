import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SystemThemeSource, ThemeMode } from "@luma/tokens";

import { useTheme, type ThemeStore } from "./use-theme";

/**
 * The theme hook owns two things a test has to reach outside React for: the
 * `data-theme` attribute on a real element, and the OS preference. Both are
 * supplied through the hook's own options wherever possible — `root` and
 * `source` exist for exactly this — so only the tests that are *about* the
 * defaults touch anything global.
 */

const DARK_QUERY = "(prefers-color-scheme: dark)";

describe("useTheme", () => {
  const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");

  afterEach(() => {
    document.documentElement.removeAttribute("data-theme");

    // Restored by hand rather than with `vi.restoreAllMocks`, because jsdom
    // defines `matchMedia` on the window prototype: the stub is an own property
    // shadowing it, and restoring means removing that property again.
    if (originalMatchMedia === undefined) Reflect.deleteProperty(window, "matchMedia");
    else Object.defineProperty(window, "matchMedia", originalMatchMedia);
  });

  it("starts in system mode, resolved against the OS", () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useTheme());

    expect(result.current.mode).toBe("system");
    expect(result.current.resolvedTheme).toBe("light");
    expect(window.matchMedia).toHaveBeenCalledWith(DARK_QUERY);
  });

  it("seeds the mode from the store", () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useTheme({ store: memoryStore("dark") }));

    expect(result.current.mode).toBe("dark");
  });

  it("ignores a stored value that is not a mode", () => {
    // Storage is a text file the user can edit, and an older build may have
    // written something this one no longer understands. Either way, the fallback
    // is the default rather than an invalid mode reaching `resolveTheme`.
    installMatchMedia(false);

    for (const stored of ["blue", 42, null, {}, ""]) {
      const { result } = renderHook(() =>
        useTheme({ store: memoryStore(stored), defaultMode: "dark" }),
      );
      expect(result.current.mode).toBe("dark");
    }
  });

  it("survives a store that throws on read", () => {
    // `localStorage` throws when storage is blocked, and a theme preference is
    // not worth taking the application down for.
    installMatchMedia(false);
    const store: ThemeStore = {
      read: () => {
        throw new Error("storage is blocked");
      },
      write: () => {},
    };

    const { result } = renderHook(() => useTheme({ store, defaultMode: "dark" }));
    expect(result.current.mode).toBe("dark");
  });

  it("survives a store that throws on write", () => {
    installMatchMedia(false);
    const store: ThemeStore = {
      read: () => undefined,
      write: () => {
        throw new Error("quota exceeded");
      },
    };

    const { result } = renderHook(() => useTheme({ store }));
    act(() => result.current.setMode("dark"));

    // The theme changed; only remembering it across sessions did not.
    expect(result.current.mode).toBe("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  });

  it("writes the chosen mode to the store", () => {
    installMatchMedia(false);
    const store = memoryStore();
    const { result } = renderHook(() => useTheme({ store }));

    act(() => result.current.setMode("dark"));
    expect(store.writes).toEqual(["dark"]);
  });

  it("writes data-theme to the document root", () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useTheme());

    expect(document.documentElement).toHaveAttribute("data-theme", "system");

    act(() => result.current.setMode("dark"));
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  });

  it("writes to a supplied root instead, leaving the document alone", () => {
    installMatchMedia(false);
    const root = document.createElement("div");

    const { result } = renderHook(() => useTheme({ root }));
    act(() => result.current.setMode("dark"));

    expect(root).toHaveAttribute("data-theme", "dark");
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });

  it("follows the OS preference while in system mode", () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useTheme());

    expect(result.current.resolvedTheme).toBe("dark");
  });

  it("ignores the OS preference in an explicit mode", () => {
    // The whole point of choosing a theme is that the OS stops deciding.
    installMatchMedia(true);
    const { result } = renderHook(() => useTheme({ defaultMode: "light" }));

    expect(result.current.mode).toBe("light");
    expect(result.current.resolvedTheme).toBe("light");
  });

  it("updates when the OS preference changes mid-session", () => {
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useTheme());

    expect(result.current.resolvedTheme).toBe("light");

    act(() => media.set(true));
    expect(result.current.resolvedTheme).toBe("dark");
  });

  it("stops following the OS once an explicit mode is chosen", () => {
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useTheme());

    act(() => result.current.setMode("light"));
    act(() => media.set(true));

    expect(result.current.resolvedTheme).toBe("light");
  });

  it("reports every change, in both modes", () => {
    installMatchMedia(false);
    const onModeChange = vi.fn();
    const { result } = renderHook(() => useTheme({ onModeChange }));

    act(() => result.current.setMode("dark"));
    act(() => result.current.setMode("light"));
    expect(onModeChange.mock.calls).toEqual([["dark"], ["light"]]);
  });

  it("keeps the setter's identity across renders", () => {
    // It goes into dependency arrays — a keyboard shortcut effect, a native menu
    // handler — where a changing identity means re-subscribing every render.
    installMatchMedia(false);
    const { result, rerender } = renderHook(({ mode }) => useTheme({ mode }), {
      initialProps: { mode: "dark" as ThemeMode },
    });

    const first = result.current.setMode;
    rerender({ mode: "light" });
    expect(result.current.setMode).toBe(first);
  });

  it("lets a controlled caller own the mode", () => {
    installMatchMedia(false);
    const onModeChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ mode }: { mode: ThemeMode }) => useTheme({ mode, onModeChange }),
      { initialProps: { mode: "dark" as ThemeMode } },
    );

    act(() => result.current.setMode("light"));

    // The request happened and was reported; the component renders what it was
    // given until the caller changes the prop. That is the contract.
    expect(onModeChange).toHaveBeenCalledWith("light");
    expect(result.current.mode).toBe("dark");

    rerender({ mode: "light" });
    expect(result.current.mode).toBe("light");
  });

  it("does not persist a mode the caller controls", () => {
    // Two records of one decision is how the store and the prop start
    // disagreeing.
    installMatchMedia(false);
    const store = memoryStore();
    const { result } = renderHook(() => useTheme({ mode: "dark", store }));

    act(() => result.current.setMode("light"));
    expect(store.writes).toEqual([]);
  });

  it("takes a supplied source instead of matchMedia", () => {
    // The port a desktop host uses when the system theme arrives over IPC.
    installMatchMedia(false);
    const { source, set } = fakeSource(true);

    const { result } = renderHook(() => useTheme({ source }));
    expect(result.current.resolvedTheme).toBe("dark");

    act(() => set(false));
    expect(result.current.resolvedTheme).toBe("light");
  });
});

/** A store shaped like `localStorage`, that also records what it was asked to keep. */
function memoryStore(initial?: unknown): ThemeStore & { writes: ThemeMode[] } {
  const state = {
    value: initial,
    writes: [] as ThemeMode[],
    read: () => state.value,
    write: (mode: ThemeMode) => {
      state.writes.push(mode);
      state.value = mode;
    },
  };
  return state;
}

/**
 * Replace `window.matchMedia` with one that answers the dark query, and can be
 * flipped to fire the change event a real browser fires.
 */
function installMatchMedia(initial: boolean): { set: (matches: boolean) => void } {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const state = { matches: initial };

  const query = {
    get matches() {
      return state.matches;
    },
    media: DARK_QUERY,
    onchange: null,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  };

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((_query: string) => query as unknown as MediaQueryList),
  });

  return {
    set(matches: boolean) {
      state.matches = matches;
      act(() => {
        for (const listener of listeners) listener({ matches } as MediaQueryListEvent);
      });
    },
  };
}

/** An OS preference source that is not the browser's. */
function fakeSource(initial: boolean): {
  source: SystemThemeSource;
  set: (value: boolean) => void;
} {
  const listeners = new Set<(prefersDark: boolean) => void>();
  const state = { prefersDark: initial };

  return {
    source: {
      get prefersDark() {
        return state.prefersDark;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    set(value: boolean) {
      state.prefersDark = value;
      act(() => {
        for (const listener of listeners) listener(value);
      });
    },
  };
}
