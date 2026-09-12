import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssVar, renderTokenCss } from "./css";
import { TOKENS, TOKEN_NAMES, themeTokenValues, type TokenName } from "./schema";
import { THEME_ATTRIBUTE, type ResolvedTheme } from "./theme";

const STYLESHEET = fileURLToPath(new URL("./tokens.css", import.meta.url));

const LIGHT_SELECTORS = [":root", `[${THEME_ATTRIBUTE}="light"]`];
const DARK_SELECTORS = [`[${THEME_ATTRIBUTE}="dark"]`];
const SYSTEM_DARK_SELECTORS = [`:root:not([${THEME_ATTRIBUTE}="light"])`];
/** Both themes, however the theme was chosen. */
const EVERY_THEME_SELECTORS = [
  ":root",
  `[${THEME_ATTRIBUTE}="light"]`,
  `[${THEME_ATTRIBUTE}="dark"]`,
];

const SYSTEM_DARK_MEDIA = "@media (prefers-color-scheme: dark) {";
const REDUCED_MOTION_MEDIA = "@media (prefers-reduced-motion: reduce) {";

const css = renderTokenCss();

/**
 * The stylesheet without its comment header.
 *
 * The extractions below search for selectors, and the header quotes the very
 * selectors it is explaining — so it is stripped first rather than worked
 * around. `expect(css.startsWith("/*"))` below is what keeps this honest.
 */
const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The text inside the braces of the block whose selector list is `selectors`. */
function blockOf(source: string, selectors: readonly string[], indent = ""): string {
  // Spelled out — one selector per line, indented — because that is the layout
  // Prettier requires of the committed file, and this is the test that says so.
  const head = `${selectors.map((selector) => `${indent}${selector}`).join(",\n")} {`;
  const start = source.indexOf(head);
  expect(start, `the stylesheet has no "${head}" block`).toBeGreaterThanOrEqual(0);

  // Braces are counted rather than "up to the next }" because a media block
  // contains a rule of its own.
  let depth = 0;
  let cursor = start;
  while (cursor < source.length) {
    const character = source[cursor];
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
    cursor += 1;
  }

  expect(depth, `the "${head}" block is unclosed`).toBe(0);
  return source.slice(source.indexOf("{", start) + 1, cursor);
}

/** A block's declarations, in order. */
function declarationsOf(block: string): Map<string, string> {
  const declarations = new Map<string, string>();

  for (const line of block.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    const separator = trimmed.indexOf(":");
    expect(separator, `"${trimmed}" is not a declaration`).toBeGreaterThan(0);

    declarations.set(
      trimmed.slice(0, separator).trim(),
      trimmed
        .slice(separator + 1)
        .replace(/;$/, "")
        .trim(),
    );
  }

  return declarations;
}

/** The contents of an `@media` block, found by its own opening line. */
function mediaBlockOf(source: string, head: string): string {
  const start = source.indexOf(head);
  expect(start, `the stylesheet has no ${head} block`).toBeGreaterThanOrEqual(0);

  return source.slice(start + head.length, source.indexOf("\n}", start));
}

const INDENT = "  ";

const light = declarationsOf(blockOf(rules, LIGHT_SELECTORS));
const dark = declarationsOf(blockOf(rules, DARK_SELECTORS));
const systemDark = declarationsOf(
  blockOf(mediaBlockOf(rules, SYSTEM_DARK_MEDIA), SYSTEM_DARK_SELECTORS, INDENT),
);
const reducedMotion = declarationsOf(
  blockOf(mediaBlockOf(rules, REDUCED_MOTION_MEDIA), EVERY_THEME_SELECTORS, INDENT),
);

const themedNames = TOKEN_NAMES.filter((name) => TOKENS[name].kind === "themed");
const staticNames = TOKEN_NAMES.filter((name) => TOKENS[name].kind === "static");

describe("the rendered stylesheet", () => {
  it("declares every token with the schema's value", () => {
    const expected: Record<ResolvedTheme, Record<TokenName, string>> = {
      light: themeTokenValues("light"),
      dark: themeTokenValues("dark"),
    };

    for (const name of TOKEN_NAMES) {
      expect(light.get(name), `${name} is missing from the light block`).toBe(expected.light[name]);
      if (TOKENS[name].kind === "themed") {
        expect(dark.get(name), `${name} is missing from the dark block`).toBe(expected.dark[name]);
      }
    }
  });

  it("emits the light theme as the default", () => {
    // No attribute and no dark preference is the common case on a fresh install,
    // so light has to be reachable without any selector more specific than :root.
    expect(rules).toContain(`${LIGHT_SELECTORS.join(",\n")} {`);
    expect(light.get("color-scheme")).toBe("light");
  });

  it("emits the dark theme twice, for the attribute and for the OS", () => {
    expect(rules).toContain(`${DARK_SELECTORS.join("")} {`);
    expect(rules).toContain(SYSTEM_DARK_MEDIA);
    expect(dark.get("color-scheme")).toBe("dark");
    expect(systemDark.get("color-scheme")).toBe("dark");
    // The two dark blocks are one declaration list printed twice, which is the
    // only reason a reader can trust that they agree.
    expect([...dark.entries()]).toEqual([...systemDark.entries()]);
  });

  it("flips only the tokens that are themed", () => {
    for (const name of staticNames) {
      const token = TOKENS[name];
      // Narrowed rather than assumed: reading `token.value` off a themed token
      // would be the same kind of mistake this test exists to catch.
      if (token.kind !== "static") throw new Error(`${name} is not static`);

      expect(dark.has(name), `${name} is static but is redeclared for dark`).toBe(false);
      expect(light.get(name), `${name} is missing from the base block`).toBe(token.value);
    }

    expect(themedNames.length).toBeGreaterThan(0);
    for (const name of themedNames)
      expect(dark.has(name), `${name} is themed but never flips`).toBe(true);
  });

  it("excludes an explicit light choice from the OS dark block", () => {
    // Without the :not(), a user who chose light on a dark desktop would be
    // overridden by their own OS preference.
    expect(rules).toContain(`:root:not([${THEME_ATTRIBUTE}="light"]) {`);
  });

  it("keys off the attribute the runtime writes", () => {
    // The one contract between this file and `applyTheme`, which no type can check.
    expect(rules).toContain(`[${THEME_ATTRIBUTE}="light"]`);
    expect(rules).toContain(`[${THEME_ATTRIBUTE}="dark"]`);
  });

  it("collapses motion under prefers-reduced-motion, after the theme blocks", () => {
    expect(reducedMotion.get("--motion-fast")).toBe("1ms");
    expect(reducedMotion.get("--motion-normal")).toBe("1ms");
    // A reduced-motion value of 0s would never fire `transitionend`; 1ms is a
    // transition that completes, imperceptibly. See REDUCED_MOTION_DECLARATIONS.
    expect([...reducedMotion.values()].every((value) => value !== "0s" && value !== "0ms")).toBe(
      true,
    );

    // Same specificity as the base block, so it has to come after it to win.
    expect(rules.indexOf(REDUCED_MOTION_MEDIA)).toBeGreaterThan(
      rules.indexOf(`${LIGHT_SELECTORS.join(",\n")} {`),
    );
  });

  it("reads back as declarations, so the tables above mean something", () => {
    // The extraction is only evidence if the blocks are well formed: every line a
    // declaration, every name a custom property, no name twice.
    for (const declarations of [light, dark, systemDark]) {
      const names = [...declarations.keys()];
      expect(names.filter((name) => !name.startsWith("--") && name !== "color-scheme")).toEqual([]);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("says how to regenerate itself, and that it is generated", () => {
    // The header is the only place a reader of the committed file learns that the
    // file is not the source. If it goes, the next edit happens in the wrong file.
    expect(css.startsWith("/*")).toBe(true);
    expect(css).toContain("GENERATED");
    expect(css).toContain("LUMA_TOKENS_WRITE=1");
  });

  it("ships the stylesheet the generator renders", async () => {
    // The file is the artifact an application imports, so it is committed; this is
    // what makes "one edit" true, by failing the moment the two disagree. The
    // environment variable is the regeneration path — the schema is still the
    // input, so this only ever writes what `renderTokenCss()` returns.
    if (process.env["LUMA_TOKENS_WRITE"] === "1") {
      await writeFile(STYLESHEET, css, "utf8");
      return;
    }

    expect(await readFile(STYLESHEET, "utf8")).toBe(css);
  });
});

describe("cssVar", () => {
  it("builds a var() reference", () => {
    expect(cssVar("--color-text")).toBe("var(--color-text)");
  });

  it("carries a fallback only when one is given", () => {
    // The fallback matters for a pre-hydration inline style, which renders before
    // the stylesheet has loaded; an empty string is a legitimate fallback value,
    // which is why the check is for `undefined` rather than falsiness.
    expect(cssVar("--color-surface", "#18181b")).toBe("var(--color-surface, #18181b)");
    expect(cssVar("--color-surface", "")).toBe("var(--color-surface, )");
  });
});
