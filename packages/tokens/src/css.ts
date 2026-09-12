/**
 * The stylesheet, rendered from the schema.
 *
 * The tokens ship as a real `.css` file (`src/tokens.css`, reachable as
 * `@luma/tokens/css`) because that is what an application imports, and as the text
 * this module returns, because a test, an SSR pass or the showcase needs the same
 * stylesheet without a bundler in the way. Both come from `renderTokenCss()`: the
 * committed file *is* this function's output, and `css.test.ts` fails the moment
 * the two disagree, so there is no second copy of a value to keep in step.
 *
 * ## How a theme is selected, and why it is shaped like this
 *
 * ```
 * light  : :root, [data-theme="light"]
 * dark   : [data-theme="dark"]                                     (explicit)
 *          @media (prefers-color-scheme: dark) :root:not(...light) (the OS)
 * ```
 *
 * (one selector per line in the file, as Prettier writes them — the generated
 * stylesheet is committed, so it has to survive `pnpm format:check` unchanged.)
 *
 * Light is the base, so a page with no attribute and no dark OS preference is
 * light; `system` mode is the absence of an override rather than a value, which is
 * what lets the OS drive it with no script running. The dark declarations are
 * emitted twice — once for the attribute, once inside the media query — because
 * CSS has no way to alias a block, and both come from the same declaration list
 * here, so they cannot drift.
 *
 * The dark selector matches *any* element rather than `:root`, so a subtree can be
 * forced into a theme (`<div data-theme="dark">` around the showcase's dark
 * preview, a player page that stays dark inside a light app) — the values are
 * scoped to that element and inherited by its children.
 */

import { TOKENS, TOKEN_GROUPS, TOKEN_NAMES, type TokenName } from "./schema";
import { THEME_ATTRIBUTE, type ResolvedTheme } from "./theme";

const INDENT = "  ";

/** Light is the default: no attribute at all, or an explicit light choice. */
const LIGHT_SELECTORS = [":root", `[${THEME_ATTRIBUTE}="light"]`] as const;
const DARK_SELECTORS = [`[${THEME_ATTRIBUTE}="dark"]`] as const;
/** The dark half of `system` mode: everything that has not explicitly chosen light. */
const SYSTEM_DARK_SELECTORS = [`:root:not([${THEME_ATTRIBUTE}="light"])`] as const;
/** What reduced motion has to reach: both themes, however the theme was chosen. */
const REDUCED_MOTION_SELECTORS = [
  ":root",
  `[${THEME_ATTRIBUTE}="light"]`,
  `[${THEME_ATTRIBUTE}="dark"]`,
] as const;

/**
 * The durations the reduced-motion block substitutes.
 *
 * 1ms rather than 0s: a zero-length transition does not run at all, so
 * `transitionend` never fires and any component that unmounts on that event —
 * a closing panel, a toast — stays on screen forever. One millisecond is
 * imperceptible and still completes the transition.
 *
 * Only the token-driven transitions are covered here. Keyframe animations are not:
 * a spinner must keep spinning under reduced motion (it is the alternative to an
 * indeterminate progress bar, not decoration), so components own their `animation`
 * declarations deliberately.
 */
const REDUCED_MOTION_DECLARATIONS = ["--motion-fast: 1ms;", "--motion-normal: 1ms;"];

const HEADER = `/*
 * Luma design tokens, as CSS custom properties.
 *
 * GENERATED FILE — do not edit. Rendered from the schema in src/schema.ts; edit
 * that, then run \`LUMA_TOKENS_WRITE=1 npx vitest run --project core packages/tokens\`
 * to rewrite this one. css.test.ts fails whenever the two disagree, which is what
 * makes one edit enough.
 *
 * Which theme applies is decided by the "data-theme" attribute, or by the OS when
 * there is no attribute — that is what "system" means, and it keeps working with
 * no JavaScript at all. applyTheme(document.documentElement, mode) writes it.
 *
 * Overriding a token needs no component change, only a rule at least as specific
 * as the block being overridden. Override a themed token inside a themed block:
 *
 *   [data-theme="dark"] { --color-accent: #c084fc; }
 *
 * or, for both themes at once, \`[data-theme="light"], [data-theme="dark"]\`.
 * Overriding a semantic token is the supported path; a component that reaches for
 * a raw value is a value nothing measures.
 */`;

/**
 * Token names grouped for emission, in the schema's own order inside each group.
 *
 * Deriving the grouping once means a token appended to the schema lands in its
 * group's block rather than at the end of the file, so adding one is still a
 * single edit.
 */
const NAMES_BY_GROUP: readonly (readonly TokenName[])[] = TOKEN_GROUPS.map((group) =>
  TOKEN_NAMES.filter((name) => TOKENS[name].group === group),
);

/**
 * The declarations one theme contributes.
 *
 * `includeStatic` is what keeps the dark blocks to the tokens that actually
 * change: statics are declared once, in the light block, and inherited from there.
 */
function declarationLines(theme: ResolvedTheme, includeStatic: boolean): string[] {
  const lines: string[] = [];

  for (const names of NAMES_BY_GROUP) {
    for (const name of names) {
      const token = TOKENS[name];

      if (token.kind === "static") {
        if (includeStatic) lines.push(`${name}: ${token.value};`);
        continue;
      }

      lines.push(`${name}: ${theme === "dark" ? token.dark : token.light};`);
    }
  }

  return lines;
}

/**
 * One rule, indented into whatever it is nested in.
 *
 * A selector list is written one selector per line because that is what Prettier
 * produces for a comma-separated list, and the committed stylesheet has to be
 * byte-identical to this function's output — see the sync test in `css.test.ts`.
 * Emitting the compact form instead would mean a formatter run silently
 * invalidating the file.
 */
function rule(selectors: readonly string[], declarations: readonly string[], indent = ""): string {
  const head = selectors.map((selector) => `${indent}${selector}`).join(",\n");
  const body = declarations.map((declaration) => `${indent}${INDENT}${declaration}`).join("\n");

  return `${head} {\n${body}\n${indent}}`;
}

function media(query: string, inner: string): string {
  return `@media ${query} {\n${inner}\n}`;
}

/**
 * The whole stylesheet, as text.
 *
 * `color-scheme` is emitted rather than tokenised: it is not a design value but a
 * hint to the user agent — it decides the colour of scrollbars, native form
 * controls and the canvas behind the page, and getting it wrong makes a dark theme
 * with white scrollbars. It belongs to the theme blocks for exactly that reason,
 * and nothing outside this file should have an opinion about it.
 */
export function renderTokenCss(): string {
  const light = declarationLines("light", true);
  const dark = declarationLines("dark", false);

  const blocks = [
    rule(LIGHT_SELECTORS, ["color-scheme: light;", ...light]),
    rule(DARK_SELECTORS, ["color-scheme: dark;", ...dark]),
    media(
      "(prefers-color-scheme: dark)",
      rule(SYSTEM_DARK_SELECTORS, ["color-scheme: dark;", ...dark], INDENT),
    ),
    media(
      "(prefers-reduced-motion: reduce)",
      rule(REDUCED_MOTION_SELECTORS, REDUCED_MOTION_DECLARATIONS, INDENT),
    ),
  ];

  return `${HEADER}\n\n${blocks.join("\n\n")}\n`;
}

/**
 * `cssVar("--color-text")` → `"var(--color-text)"`.
 *
 * For the places a rule cannot be written: an inline style computed at render
 * time, a canvas fill, a style object handed to a virtualised row. The fallback is
 * for a pre-hydration style, which renders before the stylesheet has loaded.
 */
export function cssVar(name: TokenName, fallback?: string): string {
  return fallback === undefined ? `var(${name})` : `var(${name}, ${fallback})`;
}
