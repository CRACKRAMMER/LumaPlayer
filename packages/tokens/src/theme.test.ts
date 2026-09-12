import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RESOLVED_THEMES,
  THEME_ATTRIBUTE,
  THEME_MODES,
  applyTheme,
  isThemeMode,
  resolveTheme,
  systemThemeSource,
  type ResolvedTheme,
  type SystemThemeSource,
  type ThemeMode,
  type ThemeRoot,
} from "./theme";

/** A `ThemeRoot` that records what was written to it — all theming needs of a DOM. */
function fakeRoot(): { root: ThemeRoot; attributes: Map<string, string> } {
  const attributes = new Map<string, string>();

  return {
    root: {
      setAttribute: (name, value) => {
        attributes.set(name, value);
      },
    },
    attributes,
  };
}

/** A `SystemThemeSource` a test can flip, standing in for `matchMedia`. */
function fakeSource(prefersDark: boolean): {
  source: SystemThemeSource;
  flip: (next: boolean) => void;
  listeners: () => number;
} {
  const current = { prefersDark };
  const listeners = new Set<(prefersDark: boolean) => void>();

  return {
    source: {
      get prefersDark() {
        return current.prefersDark;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    flip: (next) => {
      current.prefersDark = next;
      for (const listener of listeners) listener(next);
    },
    listeners: () => listeners.size,
  };
}

/** A source that fails the test if anything reads the OS while a mode is explicit. */
const forbiddenSource: SystemThemeSource = {
  get prefersDark(): boolean {
    throw new Error("the OS preference must not be consulted for an explicit mode");
  },
  subscribe: () => {
    throw new Error("the OS preference must not be watched for an explicit mode");
  },
};

describe("resolveTheme", () => {
  const cases: [ThemeMode, boolean, ResolvedTheme][] = [
    ["light", false, "light"],
    ["light", true, "light"],
    ["dark", true, "dark"],
    ["dark", false, "dark"],
    ["system", false, "light"],
    ["system", true, "dark"],
  ];

  it.each(cases)("resolves %s with prefersDark=%s to %s", (mode, prefersDark, expected) => {
    expect(resolveTheme(mode, prefersDark)).toBe(expected);
  });

  it("never resolves to a mode the stylesheet does not implement", () => {
    for (const mode of THEME_MODES) {
      for (const prefersDark of [true, false]) {
        expect(RESOLVED_THEMES).toContain(resolveTheme(mode, prefersDark));
      }
    }
  });
});

describe("isThemeMode", () => {
  it.each(THEME_MODES)("accepts %s", (mode) => {
    expect(isThemeMode(mode)).toBe(true);
  });

  it.each(["", "Dark", "auto", "system ", "null", 0, 1, null, undefined, {}, ["dark"]])(
    "rejects %j",
    (value) => {
      expect(isThemeMode(value)).toBe(false);
    },
  );
});

describe("applyTheme", () => {
  it("writes the mode itself, not the resolved theme", () => {
    const { root, attributes } = fakeRoot();

    applyTheme(root, "system", { source: fakeSource(true).source });

    // The attribute is the *mode*: keeping it is what lets the stylesheet's media
    // query follow the OS with no further help from JavaScript.
    expect(attributes.get(THEME_ATTRIBUTE)).toBe("system");
  });

  it.each([
    ["light", "light"],
    ["dark", "dark"],
  ] as const)("resolves an explicit %s immediately", (mode, resolved) => {
    const { root } = fakeRoot();
    const seen: ResolvedTheme[] = [];

    applyTheme(root, mode, { onResolve: (theme) => seen.push(theme) });

    expect(seen).toEqual([resolved]);
  });

  it("never consults the OS for an explicit mode", () => {
    const { root } = fakeRoot();

    // `forbiddenSource` throws from both members, so this asserts the property
    // rather than merely tolerating a source that happens to be unused.
    expect(() => applyTheme(root, "dark", { source: forbiddenSource })).not.toThrow();
  });

  it("reports what the OS preference resolved to, and follows it while it changes", () => {
    const { root } = fakeRoot();
    const os = fakeSource(false);
    const seen: ResolvedTheme[] = [];

    applyTheme(root, "system", { source: os.source, onResolve: (theme) => seen.push(theme) });
    expect(seen).toEqual(["light"]);

    os.flip(true);
    expect(seen).toEqual(["light", "dark"]);

    os.flip(false);
    expect(seen).toEqual(["light", "dark", "light"]);
  });

  it("detaches the OS watcher when the cleanup runs, exactly once", () => {
    const { root } = fakeRoot();
    const os = fakeSource(false);
    const seen: ResolvedTheme[] = [];
    const cleanup = applyTheme(root, "system", {
      source: os.source,
      onResolve: (theme) => seen.push(theme),
    });

    expect(os.listeners()).toBe(1);

    cleanup();
    expect(os.listeners()).toBe(0);

    os.flip(true);
    expect(seen).toEqual(["light"]);

    // Detaching twice is the normal case — a React effect cleanup can run more
    // than once — and must stay quiet.
    expect(() => cleanup()).not.toThrow();
  });

  it("does not subscribe at all when nothing wants the resolved theme", () => {
    const { root, attributes } = fakeRoot();
    const os = fakeSource(true);

    const cleanup = applyTheme(root, "system", { source: os.source });

    // The CSS media query already does the whole job; a listener with no listener
    // would be a leak that never reports anything.
    expect(os.listeners()).toBe(0);
    expect(attributes.get(THEME_ATTRIBUTE)).toBe("system");
    expect(() => cleanup()).not.toThrow();
  });

  it("works with no browser at all, defaulting to light", () => {
    const { root, attributes } = fakeRoot();
    const seen: ResolvedTheme[] = [];

    // The vitest `core` project runs in Node, so this *is* the environment the
    // default source is being exercised in: no `matchMedia`, no throw.
    applyTheme(root, "system", { onResolve: (theme) => seen.push(theme) });

    expect(attributes.get(THEME_ATTRIBUTE)).toBe("system");
    expect(seen).toEqual(["light"]);
  });
});

describe("systemThemeSource", () => {
  it("reports light and never fires where there is no matchMedia", () => {
    const source = systemThemeSource();
    const seen: ResolvedTheme[] = [];
    source.subscribe((prefersDark) => seen.push(resolveTheme("system", prefersDark)));

    expect(source.prefersDark).toBe(false);
    expect(seen).toEqual([]);
  });

  it("returns a cleanup that can be called more than once", () => {
    const cleanup = systemThemeSource().subscribe(() => undefined);

    expect(() => cleanup()).not.toThrow();
    expect(() => cleanup()).not.toThrow();
  });
});

/**
 * The other half of `systemThemeSource`: the branch that runs in every actual
 * browser, and that nothing here was covering.
 *
 * The `core` project runs in Node, where the function sees no `window` and
 * returns the fallback before reaching any of this. That is why the tests above
 * can only assert the no-browser answer — and why the fake source in this file
 * was free to be *more* capable than the real one for as long as it liked: it
 * reported the preference through a getter, the real implementation captured it
 * once, and no test compared the two.
 */
describe("systemThemeSource with a browser", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports the preference as it is now, not as it was at construction", () => {
    const media = installMatchMedia(false);
    const source = systemThemeSource();

    expect(media.queries).toEqual(["(prefers-color-scheme: dark)"]);
    expect(source.prefersDark).toBe(false);

    media.set(true);
    expect(source.prefersDark).toBe(true);
  });

  it("fires on change, and stops once the cleanup detaches it", () => {
    const media = installMatchMedia(false);
    const source = systemThemeSource();
    const seen: boolean[] = [];

    const detach = source.subscribe((prefersDark) => seen.push(prefersDark));

    media.set(true);
    expect(seen).toEqual([true]);

    // A listener that outlives its subscription is a leak that keeps calling
    // `onResolve` — and, in `@luma/ui`, a React update on an unmounted tree.
    detach();
    media.set(false);
    expect(seen).toEqual([true]);
  });
});

/**
 * Put a `window` in place, since this project's environment has none.
 *
 * A `MediaQueryList` whose `matches` is a getter over mutable state, because the
 * whole question is whether the preference is read live.
 */
function installMatchMedia(initial: boolean): {
  set: (matches: boolean) => void;
  queries: string[];
} {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const state = { matches: initial };
  const queries: string[] = [];

  const query = {
    get matches() {
      return state.matches;
    },
    media: "",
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

  vi.stubGlobal("window", {
    matchMedia: (query_: string) => {
      queries.push(query_);
      return query;
    },
  });

  return {
    queries,
    set(matches: boolean) {
      state.matches = matches;
      for (const listener of listeners) listener({ matches } as MediaQueryListEvent);
    },
  };
}

describe("the theme root", () => {
  /**
   * A type-level assertion, which is the only part of the browser path that can be
   * checked in Node: a real element has to satisfy `ThemeRoot` with no cast, or
   * every call site in the apps would need one.
   */
  const acceptsRealElements: HTMLElement extends ThemeRoot ? true : never = true;

  it("accepts an element from the DOM without a cast", () => {
    expect(acceptsRealElements).toBe(true);
  });
});
