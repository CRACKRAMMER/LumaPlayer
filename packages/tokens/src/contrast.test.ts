import { describe, expect, it } from "vitest";
import { composite, contrastRatio, parseColor, relativeLuminance, type Rgba } from "./contrast";
import {
  TOKENS,
  TOKEN_NAMES,
  themeTokenValues,
  type TokenGroup,
  type TokenName,
  type TokenValues,
} from "./schema";
import { RESOLVED_THEMES, type ResolvedTheme } from "./theme";

/**
 * The palette, measured.
 *
 * Every number here is computed from `TOKENS`, never typed in, so this file is a
 * statement about the schema rather than a second copy of it: changing a hex
 * changes what is measured, and a colour that looks well in a screenshot but
 * fails AA fails the build instead.
 *
 * What "AA" means per table, and why each bar is where it is:
 *
 * - **Text (4.5:1)** — WCAG 2.1 § 1.4.3, against *every* backdrop text can land
 *   on, which is six per theme: the three elevation levels, and the same three
 *   with the hover fill composited over them. The hovered ones are not padding —
 *   a row shows its metadata under the cursor — and they are the worst case,
 *   which is what caps how strong that fill is allowed to be.
 * - **Fills (4.5:1)** — a filled button's label is text, so it gets the text
 *   bar. § 1.4.11's 3:1 would cover the shape alone; an unreadable label is the
 *   failure that actually happens.
 * - **Boundaries (3:1)** — § 1.4.11 (non-text contrast). A focus ring, and the
 *   border that is the only thing identifying a control, have to be
 *   distinguishable from what is next to them. Same six backdrops.
 * - **`--player-*` (4.5:1)** — video has no colour to test against, so the test
 *   names the worst case for it: a blown-out white frame, which is both the
 *   hardest backdrop for a black scrim to rescue and the one that happens
 *   whenever someone scrubs through a bright scene.
 */

/** WCAG 2.1 AA for text (§ 1.4.3). */
const AA_TEXT = 4.5;

/** WCAG 2.1 AA for non-text content: boundaries, states, focus (§ 1.4.11). */
const AA_NON_TEXT = 3;

const VALUES: Record<ResolvedTheme, TokenValues> = {
  light: themeTokenValues("light"),
  dark: themeTokenValues("dark"),
};

function colour(theme: ResolvedTheme, name: TokenName): Rgba {
  return parseColor(VALUES[theme][name]);
}

/** One measurement, and what it is of — a test per row, so a failure names the pair. */
interface Measured {
  readonly label: string;
  readonly measured: number;
}

/** The elevation ladder: the page, a panel on it, a panel above it. */
const SURFACES: readonly TokenName[] = [
  "--color-background",
  "--color-surface",
  "--color-surface-elevated",
];

const HOVER: TokenName = "--color-surface-hover";

/**
 * Every backdrop a foreground or a boundary can land on, already opaque: each
 * surface, and each surface under the translucent hover fill.
 *
 * Composited rather than assumed: a translucent fill over a backdrop nobody
 * named is exactly the grey that passes review and fails in the app.
 */
function backdrops(
  theme: ResolvedTheme,
): readonly { readonly name: string; readonly colour: Rgba }[] {
  const everywhere: { name: string; colour: Rgba }[] = [];

  for (const surface of SURFACES) {
    const base = colour(theme, surface);
    everywhere.push({ name: surface, colour: base });
    everywhere.push({
      name: `${surface} + ${HOVER}`,
      colour: composite(colour(theme, HOVER), base),
    });
  }

  return everywhere;
}

/** The three text weights, strongest first. */
const TEXT_STEPS: readonly TokenName[] = [
  "--color-text",
  "--color-text-muted",
  "--color-text-subtle",
];

/**
 * Everything used as a foreground on a surface.
 *
 * The status colours are here as well as in `FILLS`: each is used both ways —
 * "3 items failed" in red, a red delete button — and red is the colour most
 * often made illegible by only ever checking its fill.
 */
const FOREGROUNDS: readonly TokenName[] = [
  ...TEXT_STEPS,
  "--color-accent",
  "--color-danger",
  "--color-warning",
  "--color-success",
];

/** A status colour and the label drawn on it when it is a fill. */
const FILLS: readonly (readonly [TokenName, TokenName])[] = [
  ["--color-accent", "--color-accent-foreground"],
  ["--color-accent-solid", "--color-accent-solid-foreground"],
  ["--color-danger", "--color-danger-foreground"],
  ["--color-warning", "--color-warning-foreground"],
  ["--color-success", "--color-success-foreground"],
];

/** § 1.4.11 applies to these: each is the only thing marking what it marks. */
const BOUNDARIES: readonly TokenName[] = ["--color-focus-ring", "--color-border-strong"];

const PLAYER_TOKENS: readonly TokenName[] = [
  "--player-overlay",
  "--player-control-background",
  "--player-control-foreground",
  "--player-control-active",
];

/** A cold white frame: the worst video frame there is, and a common one. */
const WHITE_FRAME = parseColor("#ffffff");

/** Every foreground measured against every backdrop of one theme. */
function textTable(theme: ResolvedTheme): readonly Measured[] {
  return backdrops(theme).flatMap((backdrop) =>
    FOREGROUNDS.map((foreground) => ({
      label: `${foreground} on ${backdrop.name}`,
      measured: contrastRatio(colour(theme, foreground), backdrop.colour),
    })),
  );
}

/** Every status fill measured against every backdrop, for § 1.4.11. */
function fillTable(theme: ResolvedTheme): readonly Measured[] {
  return backdrops(theme).flatMap((backdrop) =>
    FILLS.map(([fill]) => ({
      label: `${fill} on ${backdrop.name}`,
      measured: contrastRatio(colour(theme, fill), backdrop.colour),
    })),
  );
}

/** Every boundary token measured against every backdrop, for § 1.4.11. */
function boundaryTable(theme: ResolvedTheme): readonly Measured[] {
  return backdrops(theme).flatMap((backdrop) =>
    BOUNDARIES.map((boundary) => ({
      label: `${boundary} on ${backdrop.name}`,
      measured: contrastRatio(colour(theme, boundary), backdrop.colour),
    })),
  );
}

/** The label on a filled badge or button, measured on the fill it sits on. */
function fillLabelTable(theme: ResolvedTheme): readonly Measured[] {
  return FILLS.map(([fill, foreground]) => ({
    label: `${foreground} on ${fill}`,
    measured: contrastRatio(colour(theme, foreground), colour(theme, fill)),
  }));
}

function report(theme: ResolvedTheme, { label, measured }: Measured): string {
  return `${label} in ${theme} measures ${measured.toFixed(2)}:1`;
}

describe("the colour maths", () => {
  it("measures the extremes as 21:1 and 1:1", () => {
    // The bounds every ratio comes from, straight out of the WCAG definition:
    // (1.0 + 0.05) / (0.0 + 0.05).
    expect(contrastRatio(parseColor("#ffffff"), parseColor("#000000"))).toBeCloseTo(21, 5);
    expect(contrastRatio(parseColor("#ffffff"), parseColor("#ffffff"))).toBeCloseTo(1, 5);
  });

  it("agrees with the published ratio for the darkest grey that passes on white", () => {
    // #767676 is the grey usually quoted as the AA boundary on white. It is here
    // because a checker that skips the sRGB transfer function — averaging the
    // channels instead — reports roughly 1.9:1 for this pair and passes things it
    // should not, and this one number is what catches that.
    expect(contrastRatio(parseColor("#767676"), WHITE_FRAME)).toBeCloseTo(4.54, 1);
  });

  it("uses the linear branch of the transfer function below the knee", () => {
    // WCAG's definition is piecewise, and the low branch is what keeps near-black
    // from collapsing to zero. Asserted directly: getting it wrong moves every
    // dark-theme number slightly, and nothing else would notice.
    expect(relativeLuminance(parseColor("#050505"))).toBeCloseTo(5 / 255 / 12.92, 6);
    expect(relativeLuminance(parseColor("#808080"))).toBeCloseTo(0.2159, 4);
  });

  it("composites a translucent fill over what is behind it", () => {
    const half = composite(parseColor("rgb(0 0 0 / 0.5)"), WHITE_FRAME);

    expect(half.r).toBeCloseTo(127.5, 5);
    expect(half.g).toBeCloseTo(127.5, 5);
    expect(half.b).toBeCloseTo(127.5, 5);
    expect(half.a).toBe(1);
  });

  it("reads the colour syntaxes the schema writes", () => {
    expect(parseColor("#abc")).toEqual({ r: 170, g: 187, b: 204, a: 1 });
    expect(parseColor(" #AABBCC ")).toEqual({ r: 170, g: 187, b: 204, a: 1 });
    expect(parseColor("rgb(1 2 3)")).toEqual({ r: 1, g: 2, b: 3, a: 1 });
    expect(parseColor("rgb(1, 2, 3)")).toEqual({ r: 1, g: 2, b: 3, a: 1 });
    expect(parseColor("rgb(24 24 27 / 0.04)")).toEqual({ r: 24, g: 24, b: 27, a: 0.04 });
  });

  it("refuses a value it cannot read, rather than guessing at one", () => {
    // A colour this file silently defaulted on would be a colour nothing
    // measures, so an unreadable value has to be loud — it is either a typo or a
    // syntax the parser has to grow. The legacy four-argument `rgba()` is in the
    // list on purpose: the schema does not write it, and refusing it here is
    // better than having a second alpha path that no token exercises.
    const unreadable = [
      "",
      "red",
      "#12345",
      "#gg0000",
      "rgb(1 2)",
      "rgb(300 0 0)",
      "rgb(1 2 3 / 2)",
      "rgba(0, 0, 0, 0.55)",
      "hsl(0 0% 0%)",
    ];

    for (const value of unreadable)
      expect(() => parseColor(value), `${value} must not parse`).toThrow();
  });

  it("refuses to measure a colour it cannot see through", () => {
    // Luminance belongs to what is painted. A translucent backdrop means the
    // caller has not said what that is, so any answer would be a guess.
    expect(() => relativeLuminance(parseColor("rgb(0 0 0 / 0.5)"))).toThrow();
    expect(() => contrastRatio(WHITE_FRAME, parseColor("rgb(0 0 0 / 0.5)"))).toThrow();
  });
});

describe.each(RESOLVED_THEMES)("the %s theme, measured", (theme) => {
  it.each([...textTable(theme)])("$label clears AA", (row) => {
    expect(row.measured, `${report(theme, row)}; AA needs ${AA_TEXT}`).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
  });

  it.each([...fillLabelTable(theme)])("$label clears AA", (row) => {
    expect(row.measured, `${report(theme, row)}; AA needs ${AA_TEXT}`).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
  });

  it.each([...fillTable(theme)])("$label clears non-text contrast", (row) => {
    // A status fill that is the same colour as the panel under it is a state
    // nobody can see, which is what § 1.4.11 exists to prevent.
    expect(
      row.measured,
      `${report(theme, row)}; 1.4.11 needs ${AA_NON_TEXT}`,
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  it.each([...boundaryTable(theme)])("$label clears non-text contrast", (row) => {
    expect(
      row.measured,
      `${report(theme, row)}; 1.4.11 needs ${AA_NON_TEXT}`,
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  it("keeps the decorative border decorative", () => {
    // `--color-border` is the one colour held to no ratio: § 1.4.11 exempts a
    // separator that repeats what the layout already says, and a divider at 3:1
    // would draw a visible grid over every screen. What is asserted instead is
    // that it stays quiet, and that it never overtakes the border that *is* a
    // boundary — the failure mode being a decorative line taking over a job.
    for (const backdrop of backdrops(theme)) {
      const decorative = contrastRatio(colour(theme, "--color-border"), backdrop.colour);
      const boundary = contrastRatio(colour(theme, "--color-border-strong"), backdrop.colour);

      expect(
        decorative,
        `--color-border on ${backdrop.name} measures ${decorative.toFixed(2)}:1 — too loud in ${theme}`,
      ).toBeLessThan(AA_NON_TEXT);
      expect(
        decorative,
        `--color-border overtakes --color-border-strong on ${backdrop.name} in ${theme}`,
      ).toBeLessThan(boundary);
    }
  });

  it("orders the three text weights", () => {
    // The steps exist to express hierarchy, so each has to be measurably weaker
    // than the one above it. Equal or inverted steps are the bug this catches:
    // a screen where a timestamp out-shouts a title reads as broken even when
    // every individual pairing passes AA.
    const onPage = TEXT_STEPS.map((name) =>
      contrastRatio(colour(theme, name), colour(theme, "--color-background")),
    );

    expect(onPage).toEqual([...onPage].sort((a, b) => b - a));
    expect(new Set(onPage).size).toBe(onPage.length);
  });

  it("lets the hover fill move a surface toward its text, never away", () => {
    // Both themes move toward the text colour on hover — lighter in dark, darker
    // in light — which is what makes a hovered row *easier* to read and why the
    // hovered backdrop is the worst case in the tables above. A fill that moved
    // the other way would quietly raise the bar those tables are held to.
    for (const surface of SURFACES) {
      const base = colour(theme, surface);
      const hovered = composite(colour(theme, HOVER), base);

      expect(hovered, `${HOVER} does nothing on ${surface} in ${theme}`).not.toEqual(base);
      for (const text of TEXT_STEPS) {
        const flat = contrastRatio(colour(theme, text), base);
        const hover = contrastRatio(colour(theme, text), hovered);

        expect(hover, `${HOVER} raises ${text}'s contrast on ${surface} in ${theme}`).toBeLessThan(
          flat,
        );
      }
    }
  });

  it("keeps the elevation ladder ordered, and rising", () => {
    // A panel is separated from the page by lightness alone here — there is no
    // shadow in the token set — so a rung out of order turns "elevated" into a
    // hole. Rising in both themes is the convention this scale picked: on a
    // near-black page and on a light one, up is closer to the viewer.
    const rungs = SURFACES.map((surface) => relativeLuminance(colour(theme, surface)));

    expect(rungs).toEqual([...rungs].sort((a, b) => a - b));
    expect(new Set(rungs).size).toBe(rungs.length);
  });

  it("keeps the overlay translucent, and dimming what it covers", () => {
    const overlay = colour(theme, "--color-overlay");

    // Opaque would make a dialog a second page rather than something over this
    // one, and the page behind it is the context the dialog is about.
    expect(overlay.a, `--color-overlay must be translucent in ${theme}`).toBeLessThan(1);
    expect(overlay.a, `--color-overlay must be visible in ${theme}`).toBeGreaterThan(0);

    for (const surface of SURFACES) {
      const base = colour(theme, surface);
      const dimmed = composite(overlay, base);

      expect(dimmed.a).toBe(1);
      expect(
        relativeLuminance(dimmed),
        `--color-overlay does not dim ${surface} in ${theme}`,
      ).toBeLessThan(relativeLuminance(base));
    }
  });
});

describe("the player's chrome, over the worst frame there is", () => {
  // `--player-*` is static, so one theme's values are both themes'; the equality
  // is asserted below rather than assumed here.
  const scrimOverWhite = composite(parseColor(VALUES.dark["--player-overlay"]), WHITE_FRAME);
  const controlOverWhite = composite(
    parseColor(VALUES.dark["--player-control-background"]),
    scrimOverWhite,
  );

  it("keeps the scrim translucent, so the video shows through", () => {
    for (const name of ["--player-overlay", "--player-control-background"] as const) {
      expect(parseColor(VALUES.light[name]).a, `${name} must not be opaque`).toBeLessThan(1);
    }
  });

  it("keeps a glyph legible on the scrim alone", () => {
    const measured = contrastRatio(
      parseColor(VALUES.dark["--player-control-foreground"]),
      scrimOverWhite,
    );

    expect(
      measured,
      `a glyph on the scrim over a white frame measures ${measured.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("keeps a glyph legible on a control, over the scrim, over white", () => {
    const measured = contrastRatio(
      parseColor(VALUES.dark["--player-control-foreground"]),
      controlOverWhite,
    );

    expect(
      measured,
      `a glyph on a control over a white frame measures ${measured.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("keeps an active control legible in the same worst case", () => {
    // The active state is carried by the glyph colour rather than by tinting the
    // button, because a fill change is the signal that disappears against a
    // white frame. That puts the state under the text bar rather than § 1.4.11's
    // 3:1 — the signal *is* the glyph.
    const measured = contrastRatio(
      parseColor(VALUES.dark["--player-control-active"]),
      controlOverWhite,
    );

    expect(
      measured,
      `an active control over a white frame measures ${measured.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("holds the same numbers in both themes", () => {
    // Static on purpose: the player sits on video, so its chrome is dark in both
    // themes rather than flipping with the app. If someone themes one of these,
    // a contrast number above silently becomes a light-mode-only fact.
    for (const name of PLAYER_TOKENS)
      expect(VALUES.light[name], `${name} is not static`).toBe(VALUES.dark[name]);
  });
});

/**
 * The colours deliberately held to no ratio, and what stands in for one.
 *
 * Listed rather than inferred, because adding a colour token has to be a
 * decision about how it is measured — and the coverage test below is what forces
 * that decision to be made in this file rather than skipped.
 */
const NO_RATIO_THRESHOLD: readonly (readonly [TokenName, string])[] = [
  [
    "--color-border",
    "decorative only — asserted below 3:1 and below --color-border-strong instead",
  ],
  [
    "--color-overlay",
    "a scrim, with nothing drawn on it — asserted translucent and dimming instead",
  ],
  [
    "--color-surface-hover",
    "a backdrop, never a foreground — measured composited, in every table above",
  ],
];

describe("coverage", () => {
  const COLOUR_GROUPS: readonly TokenGroup[] = ["surface", "text", "status", "border", "player"];
  const colourTokens = TOKEN_NAMES.filter((name) => COLOUR_GROUPS.includes(TOKENS[name].group));

  const measured = new Set<TokenName>([
    ...SURFACES,
    ...FOREGROUNDS,
    ...FILLS.flat(),
    ...BOUNDARIES,
    ...PLAYER_TOKENS,
    ...NO_RATIO_THRESHOLD.map(([name]) => name),
  ]);

  it("measures every colour token, or records why it is not measured", () => {
    const uncovered = colourTokens.filter((name) => !measured.has(name));

    expect(
      uncovered,
      "put a new colour in a table above, or in NO_RATIO_THRESHOLD with a reason",
    ).toEqual([]);
  });

  it("gives every exemption a reason", () => {
    // An exemption with no reason is indistinguishable from an oversight, which
    // is the risk this whole file is guarding against.
    for (const [name, reason] of NO_RATIO_THRESHOLD) {
      expect(reason.length, `${name} needs a reason`).toBeGreaterThan(0);
      expect(colourTokens, `${name} is not a colour token`).toContain(name);
      expect(
        FOREGROUNDS,
        `${name} is measured as a foreground and needs no exemption`,
      ).not.toContain(name);
    }
  });

  it("measures what it claims to", () => {
    // Guards the guard: if a table were emptied — a stray edit to a `filter`,
    // say — the coverage test above would still pass while measuring nothing.
    expect(FOREGROUNDS.length).toBeGreaterThanOrEqual(TEXT_STEPS.length);
    expect(FILLS.length).toBeGreaterThan(0);
    expect(BOUNDARIES.length).toBeGreaterThan(0);
    expect(PLAYER_TOKENS.length).toBeGreaterThan(0);
    expect(textTable("light").length).toBe(FOREGROUNDS.length * SURFACES.length * 2);
  });
});
