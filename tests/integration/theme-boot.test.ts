import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { THEME_ATTRIBUTE, THEME_MODES } from "@luma/tokens";
import { afterEach, describe, expect, it, vi } from "vitest";

// A test reaching into an app, which is allowed in this direction: the rule that
// matters is that no *package* imports an application. The constant is imported
// rather than repeated so that this file tests the duplication rather than
// adding a third copy of it.
import { THEME_STORAGE_KEY } from "../../apps/web/src/lib/theme-store";

/**
 * The theme is applied twice, by design, and the two have to agree.
 *
 * `index.html` sets the attribute in an inline script before any module runs —
 * `useTheme` cannot, because by the time React mounts the browser has painted,
 * and a user who chose dark on a light desktop sees a white flash. The script is
 * therefore the one place in the app that cannot import `THEME_ATTRIBUTE` or
 * `THEME_STORAGE_KEY`, so both strings exist twice.
 *
 * Nothing else checks that. A compiler cannot: they are strings in different
 * languages. The failure is silent and narrow — rename the key in the app and the
 * script finds nothing, sets nothing, and the flash comes back for exactly the
 * users it was written for.
 *
 * So this runs the script. Not a regex over its text, which would pass against
 * `setAttribute("data-themeeee", ...)`, but `new Function(script)` against the
 * real jsdom document and a real `localStorage`.
 */
describe("the theme boot script in index.html", () => {
  const script = extractBootScript();

  afterEach(() => {
    document.documentElement.removeAttribute(THEME_ATTRIBUTE);
    localStorage.clear();
  });

  it("writes the attribute the app reads, from the key the app writes", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    runBootScript();

    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
  });

  it.each(THEME_MODES)("accepts the stored mode %s", (mode) => {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
    runBootScript();

    expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe(mode);
  });

  it("sets nothing when nothing is stored", () => {
    // Nothing stored means no attribute, which the stylesheet reads as "follow
    // the OS" — the same thing it would do with no script at all.
    runBootScript();

    expect(document.documentElement.hasAttribute(THEME_ATTRIBUTE)).toBe(false);
  });

  it("ignores a stored value that is not a mode", () => {
    // Storage is editable by hand and survives upgrades, so a value from a future
    // version or a curious user must not reach the attribute.
    localStorage.setItem(THEME_STORAGE_KEY, "solarized");
    runBootScript();

    expect(document.documentElement.hasAttribute(THEME_ATTRIBUTE)).toBe(false);
  });

  it("survives storage being blocked", () => {
    // The reason the script has a `try` at all: reading `localStorage` throws in
    // a browser with storage disabled, and a theme is not worth an exception
    // before first paint.
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage is blocked");
    });

    expect(() => runBootScript()).not.toThrow();
    expect(document.documentElement.hasAttribute(THEME_ATTRIBUTE)).toBe(false);
  });
});

/** The boot script's source, out of the document it ships in. */
function extractBootScript(): string {
  const html = readFileSync(resolve(process.cwd(), "apps/web/index.html"), "utf8");

  // The bare tag, not `/<script/`: the module script has a `src`, and the one
  // being tested is the only inline script in the document.
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);

  if (match?.[1] === undefined) {
    throw new Error(
      "apps/web/index.html has no inline script. The theme boot is what stops a " +
        "dark-mode user seeing a white flash on every load.",
    );
  }

  return match[1];
}

/** Run it the way a browser would: no arguments, the real globals. */
function runBootScript(): void {
  new Function(extractBootScript())();
}
