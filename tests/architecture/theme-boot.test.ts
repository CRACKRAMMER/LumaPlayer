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

function read(relative: string): string {
  return readFileSync(path.join(repoRoot, relative), "utf8");
}

describe("the pre-paint theme script", () => {
  it.each(ENTRY_POINTS)("%s reads the key the app writes", (file) => {
    const html = read(file);

    // Asserted as "the literal appears inside a getItem call", because a bare
    // substring match would also pass on the key appearing in a comment — and
    // these files are mostly comment.
    expect(html).toContain(`localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})`);
  });

  it.each(ENTRY_POINTS)("%s writes the attribute the stylesheet matches", (file) => {
    const html = read(file);

    expect(html).toContain(
      `setAttribute(${JSON.stringify(THEME_ATTRIBUTE)}, stored)`,
    );
  });

  it.each(ENTRY_POINTS)("%s accepts exactly the modes the type defines", (file) => {
    const html = read(file);

    // The script's own comparison, which is a chain of `||` over string
    // literals. Reading it out of the file rather than restating it is the
    // point: a mode added to `ThemeMode` and not to the HTML fails here.
    const compared = [...html.matchAll(/stored === "([a-z]+)"/g)].map((match) => match[1]);
    expect([...compared].sort()).toEqual([...THEME_MODES].sort());
  });

  it("is the same script in every entry point", () => {
    // The files are duplicates by necessity — HTML cannot import — so this
    // compares the parts that matter rather than the whole file, which differs
    // in the manifest link and in the comments explaining that.
    const body = (html: string): string =>
      /\(function \(\) \{[\s\S]*?\}\)\(\);\n/.exec(html)?.[0] ?? "";

    const scripts = ENTRY_POINTS.map((file) => [file, body(read(file))] as const);
    // An empty body would make every entry point "the same script" as every
    // other one that also has none, so the comparison is anchored to a script
    // actually being there. Without this the whole file passes if the regex
    // stops matching, which is how this kind of test dies.
    for (const [file, script] of scripts) {
      expect(script, `${file} has no pre-paint script`).toContain("localStorage.getItem");
    }

    const [, reference] = scripts[0] ?? [];
    for (const [file, script] of scripts) {
      expect(script, `${file} differs from ${ENTRY_POINTS[0]}`).toBe(reference);
    }
  });
});
