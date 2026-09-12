import { describe, expect, it } from "vitest";
import { parseColor } from "./contrast";
import {
  TOKENS,
  TOKEN_GROUPS,
  TOKEN_GROUP_META,
  TOKEN_NAMES,
  themeTokenValues,
  type TokenGroup,
} from "./schema";
import { RESOLVED_THEMES } from "./theme";

/**
 * The tokens the brief (§ Design Tokens) names outright.
 *
 * Spelled out rather than derived, because the point of the list is that it is
 * somebody else's requirement: a refactor that renames `--color-text` to something
 * tidier is a broken application, and this is the test that says so.
 */
const REQUIRED_BY_BRIEF = [
  "--color-background",
  "--color-surface",
  "--color-surface-elevated",
  "--color-overlay",
  "--color-text",
  "--color-text-muted",
  "--color-text-subtle",
  "--color-accent",
  "--color-danger",
  "--color-warning",
  "--color-success",
  "--color-border",
  "--color-focus-ring",
  "--player-overlay",
  "--player-control-background",
  "--player-control-active",
  "--radius-control",
  "--radius-panel",
  "--control-height-sm",
  "--control-height-md",
  "--control-height-lg",
  "--motion-fast",
  "--motion-normal",
];

/** Groups whose values are colours, and are therefore measured by contrast.test.ts. */
const COLOUR_GROUPS: readonly TokenGroup[] = ["surface", "text", "status", "border", "player"];

/** Groups whose values are a size or a duration, and must carry a unit. */
const DIMENSION_GROUPS: readonly TokenGroup[] = ["radius", "control", "motion"];

/**
 * The schema as pairs, keyed the way the rest of this file indexes it.
 *
 * `TOKEN_NAMES` rather than `Object.entries`: it is the one place the key type is
 * re-asserted, so going through it keeps every name below a `TokenName` and lets
 * the maps be indexed without a cast.
 */
const entries = TOKEN_NAMES.map((name) => [name, TOKENS[name]] as const);

describe("the token set", () => {
  it("carries every token the brief requires", () => {
    expect(TOKEN_NAMES).toEqual(expect.arrayContaining(REQUIRED_BY_BRIEF));
  });

  it("names every token as a CSS custom property", () => {
    const malformed = TOKEN_NAMES.filter((name) => !/^--[a-z0-9]+(-[a-z0-9]+)*$/.test(name));
    expect(malformed).toEqual([]);
  });

  it("has no duplicated names", () => {
    expect(new Set(TOKEN_NAMES).size).toBe(TOKEN_NAMES.length);
  });

  it("keeps the names list in step with the schema", () => {
    // `TOKEN_NAMES` is the one place a key type is re-asserted; if it ever stops
    // covering the schema, every consumer iterating it silently loses tokens.
    expect([...TOKEN_NAMES].sort()).toEqual(Object.keys(TOKENS).sort());
  });

  it("describes and justifies every token", () => {
    const undocumented = entries
      .filter(
        ([, token]) => token.description.trim().length === 0 || token.rationale.trim().length === 0,
      )
      .map(([name]) => name);
    expect(undocumented).toEqual([]);
  });

  it("gives a reason that is not just the description again", () => {
    // Compared as strings: each token's description and rationale are distinct
    // literal types, so the compiler can see the comparison below as impossible
    // and would reject it as a mistake rather than as the assertion it is.
    const restated = entries
      .filter(([, token]) => String(token.rationale) === String(token.description))
      .map(([name]) => name);
    expect(restated).toEqual([]);
  });
});

describe("the groups", () => {
  it("uses only declared groups", () => {
    const stray = entries
      .map(([, token]) => token.group)
      .filter((group) => !TOKEN_GROUPS.includes(group));
    expect(stray).toEqual([]);
  });

  it("documents every group and leaves none empty", () => {
    for (const group of TOKEN_GROUPS) {
      expect(TOKEN_GROUP_META[group].title.length, `${group} needs a title`).toBeGreaterThan(0);
      expect(TOKEN_GROUP_META[group].summary.length, `${group} needs a summary`).toBeGreaterThan(0);
      expect(
        TOKEN_NAMES.filter((name) => TOKENS[name].group === group).length,
        `group ${group} is empty`,
      ).toBeGreaterThan(0);
    }
  });
});

describe("themed and static tokens", () => {
  it("gives a themed token two different values", () => {
    // A themed colour whose two values match is a theme that has not been written
    // yet — the dark half of the file would look finished and render light.
    const flat = entries
      .filter(([, token]) => token.kind === "themed" && token.light === token.dark)
      .map(([name]) => name);
    expect(flat).toEqual([]);
  });

  it("keeps the app's colours themed and the player's chrome static", () => {
    const wrong: string[] = [];

    for (const [name, token] of entries) {
      if (name.startsWith("--color-") && token.kind !== "themed") wrong.push(name);
      if (name.startsWith("--player-") && token.kind !== "static") wrong.push(name);
    }

    // The rules in one line each: a `--color-*` token that is static gives one
    // theme the other's palette, and a `--player-*` token that is themed puts a
    // light-mode colour on dark chrome over video.
    expect(wrong).toEqual([]);
  });

  it("resolves every token under every theme", () => {
    for (const theme of RESOLVED_THEMES) {
      const values = themeTokenValues(theme);
      expect(Object.keys(values).sort()).toEqual([...TOKEN_NAMES].sort());
      expect(Object.values(values).filter((value) => value.trim().length === 0)).toEqual([]);
    }
  });

  it("resolves a static token to the same value in both themes", () => {
    const light = themeTokenValues("light");
    const dark = themeTokenValues("dark");
    const statics = entries.filter(([, token]) => token.kind === "static").map(([name]) => name);

    expect(statics.length).toBeGreaterThan(0);
    for (const name of statics) expect(light[name]).toBe(dark[name]);
  });
});

describe("the values", () => {
  it("writes colours as literal colours, never as a reference", () => {
    // A `var()` or `color-mix()` in a token value would move the decision out of
    // the schema and out of reach of the contrast test, which reads these strings.
    const colours = entries.filter(([, token]) => COLOUR_GROUPS.includes(token.group));

    expect(colours.length).toBeGreaterThan(0);
    for (const [name, token] of colours) {
      const values = token.kind === "themed" ? [token.light, token.dark] : [token.value];
      for (const value of values)
        expect(() => parseColor(value), `${name}: ${value}`).not.toThrow();
    }
  });

  it("gives radii, control heights and durations a unit", () => {
    const unitless: string[] = [];

    for (const [name, token] of entries.filter(([, definition]) =>
      DIMENSION_GROUPS.includes(definition.group),
    )) {
      const values = token.kind === "themed" ? [token.light, token.dark] : [token.value];
      for (const value of values) {
        if (!/^\d+(\.\d+)?(px|rem|em|ms|s|%)$/.test(value)) unitless.push(`${name}: ${value}`);
      }
    }

    expect(unitless).toEqual([]);
  });

  it("orders the control heights small to large", () => {
    // Density is chosen by picking a token; a scale whose tokens do not increase
    // makes `-md` a guess rather than a default.
    const values = themeTokenValues("dark");
    const heights = [
      values["--control-height-sm"],
      values["--control-height-md"],
      values["--control-height-lg"],
    ].map((height) => Number.parseFloat(height));

    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(new Set(heights).size).toBe(heights.length);
  });
});
