/**
 * The pre-paint theme script has to agree with the code it cannot import.
 *
 * A theme has to be set before the first paint, so the script that sets it
 * cannot be a module: by the time any import runs, the browser has already
 * painted white. That leaves the attribute name and the storage key spelled out
 * in raw HTML — in one entry point per application, which is three of them — and
 * compares each against `THEME_ATTRIBUTE` and `THEME_STORAGE_KEY` in
 * `@luma/tokens`.
 *
 * ## What each mismatch looks like
 *
 * They are not equally bad, and the difference is why this file asserts on the
 * pairs rather than on "the script ran":
 *
 *  - A **key** that drifted means the script reads nothing, decides the user has
 *    no preference, and paints the OS theme. The user's choice still works for
 *    the session and is forgotten on every reload — a bug that looks like a
 *    browser setting.
 *  - An **attribute** that drifted means the script writes an attribute no
 *    stylesheet matches. The dark palette never applies before paint, so a dark
 *    user gets a white flash on every navigation, and the light theme looks
 *    perfect to whoever is testing it.
 *
 * ## It also checks the mode list, which is the one that will actually rot
 *
 * The script accepts three literal strings. A fourth mode added to `ThemeMode`
 * would compile, ship, and be silently ignored by both HTML files — the app
 * would offer a mode that does not survive a reload. So the accepted list is
 * read out of the HTML and compared against the type's own values.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { THEME_ATTRIBUTE, THEME_MODES, THEME_STORAGE_KEY } from "@luma/tokens";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/** Every HTML entry point in the repository that boots the theme. */
const ENTRY_POINTS = [
  "apps/web/index.html",
  "apps/desktop/index.html",
  "apps/showcase/index.html",
] as const;

/** The external pre-paint script each HTML entry point loads synchronously. */
const BOOT_SCRIPTS = [
  "apps/web/public/theme-boot.js",
  "apps/desktop/public/theme-boot.js",
  "apps/showcase/public/theme-boot.js",
] as const;

function read(relative: string): string {
  return readFileSync(path.join(repoRoot, relative), "utf8");
}

describe("the pre-paint theme script", () => {
  it.each(ENTRY_POINTS)("%s loads the synchronous external /theme-boot.js without inline scripts", (file) => {
    const html = read(file);

    expect(html).toContain('<script src="/theme-boot.js"></script>');
    expect(html).not.toMatch(/<script(?:\s[^>]*)?>[\s\S]*?localStorage\.getItem/);
  });

  it("enforces a strict script-src 'self' CSP and no-referrer policy on the web app", () => {
    const html = read("apps/web/index.html");

    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src 'self'");
    expect(html).not.toContain("frame-ancestors");
    expect(html).toContain('name="referrer" content="no-referrer"');
  });

  it.each(BOOT_SCRIPTS)("%s reads the key the app writes", (file) => {
    const script = read(file);

    expect(script).toContain(`localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})`);
  });

  it.each(BOOT_SCRIPTS)("%s writes the attribute the stylesheet matches", (file) => {
    const script = read(file);

    expect(script).toContain(`setAttribute(${JSON.stringify(THEME_ATTRIBUTE)}, stored)`);
  });

  it.each(BOOT_SCRIPTS)("%s accepts exactly the modes the type defines", (file) => {
    const script = read(file);

    const compared = [...script.matchAll(/stored === "([a-z]+)"/g)].map((match) => match[1]);
    expect([...compared].sort()).toEqual([...THEME_MODES].sort());
  });

  it("is byte-identical in every entry point", () => {
    const scripts = BOOT_SCRIPTS.map((file) => [file, read(file)] as const);
    for (const [file, script] of scripts) {
      expect(script, `${file} has no pre-paint script`).toContain("localStorage.getItem");
    }

    const [, reference] = scripts[0] ?? [];
    for (const [file, script] of scripts) {
      expect(script, `${file} differs from ${BOOT_SCRIPTS[0]}`).toBe(reference);
    }
  });
});
