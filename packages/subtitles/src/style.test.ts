import { describe, expect, it } from "vitest";

import {
  alignmentFromAssNumpad,
  alignmentFromSsa,
  alignmentFromVttCue,
  findSubtitleStylePreset,
  mergeSubtitleStyle,
  outlineTextShadow,
  presetStyle,
  resolveSubtitleStyle,
  ssaAlignmentToNumpad,
  stylePatchFromDefinition,
  toCssVariables,
  DEFAULT_PRIMARY_STYLE,
  DEFAULT_SECONDARY_STYLE,
  SUBTITLE_ALIGNMENTS,
  SUBTITLE_CSS_VARIABLE_PREFIX,
  SUBTITLE_STYLE_DEFAULTS,
  SUBTITLE_STYLE_PRESETS,
  SUBTITLE_STYLE_PRESET_IDS,
} from "./style";
import type { SubtitleStyleDefinition } from "./style";

describe("defaults and presets", () => {
  it("names the two dual-subtitle lines", () => {
    expect(SUBTITLE_STYLE_DEFAULTS.primary).toBe(DEFAULT_PRIMARY_STYLE);
    expect(SUBTITLE_STYLE_DEFAULTS.secondary).toBe(DEFAULT_SECONDARY_STYLE);
  });

  it("makes the secondary line smaller, dimmer and higher up", () => {
    expect(DEFAULT_SECONDARY_STYLE.fontSize).toBeLessThan(DEFAULT_PRIMARY_STYLE.fontSize);
    expect(DEFAULT_SECONDARY_STYLE.opacity).toBeLessThan(DEFAULT_PRIMARY_STYLE.opacity);
    // A larger bottom offset means further from the bottom edge, i.e. above.
    expect(DEFAULT_SECONDARY_STYLE.position.verticalOffset).toBeGreaterThan(
      DEFAULT_PRIMARY_STYLE.position.verticalOffset,
    );
  });

  it("offers every preset id a real preset with a name and a description", () => {
    expect([...SUBTITLE_STYLE_PRESET_IDS]).toEqual([
      "classic",
      "large",
      "high-contrast",
      "minimal",
    ]);
    expect(SUBTITLE_STYLE_PRESETS).toHaveLength(SUBTITLE_STYLE_PRESET_IDS.length);

    for (const id of SUBTITLE_STYLE_PRESET_IDS) {
      const preset = findSubtitleStylePreset(id);
      expect(preset?.id).toBe(id);
      expect(preset?.name.length).toBeGreaterThan(0);
      expect(preset?.description.length).toBeGreaterThan(0);
    }
    expect(findSubtitleStylePreset("large")?.name).toBe("Large");
    expect(findSubtitleStylePreset("high-contrast")?.name).toBe("High contrast");
    expect(findSubtitleStylePreset("minimal")?.name).toBe("Minimal");
  });

  it("expands the large preset into a bigger style than the default", () => {
    const large = presetStyle("large");

    expect(large.fontSize).toBe(6);
    expect(large.outline.width).toBe(0.1);
    expect(large.position.verticalOffset).toBe(5);
    // Everything the preset does not mention is inherited, not reset.
    expect(large.fontFamily).toBe(DEFAULT_PRIMARY_STYLE.fontFamily);
    expect(large.lineHeight).toBe(DEFAULT_PRIMARY_STYLE.lineHeight);
  });

  it("expands the high-contrast preset with a solid background", () => {
    const highContrast = presetStyle("high-contrast");

    expect(highContrast.fontWeight).toBe(700);
    expect(highContrast.background.opacity).toBe(0.75);
    expect(highContrast.background.padding).toBe(0.35);
    expect(highContrast.shadow.blur).toBe(0);
    expect(toCssVariables(highContrast)["--luma-subtitle-background-color"]).toBe(
      "rgba(0, 0, 0, 0.75)",
    );
  });

  it("expands the minimal preset with no outline and a soft shadow", () => {
    const minimal = presetStyle("minimal");

    expect(minimal.fontWeight).toBe(400);
    expect(minimal.outline.width).toBe(0);
    // The outline ring is gone, so what is left is the shadow alone.
    expect(toCssVariables(minimal)["--luma-subtitle-text-shadow"]).toBe(
      "0em 0.03em 0.12em rgba(0, 0, 0, 0.9)",
    );
  });

  it("falls back to the classic default for an id it does not know", () => {
    expect(presetStyle("classic")).toEqual(DEFAULT_PRIMARY_STYLE);
    expect(presetStyle(undefined)).toEqual(DEFAULT_PRIMARY_STYLE);
    // A preset id from a newer version of the app, or from a saved profile.
    expect(presetStyle("neon" as never)).toEqual(DEFAULT_PRIMARY_STYLE);
  });
});

describe("mergeSubtitleStyle", () => {
  it("merges the grouped sub-styles field by field", () => {
    const merged = mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, {
      outline: { color: "#ff0000" },
      position: { alignment: "top-center" },
    });

    expect(merged.outline.color).toBe("#ff0000");
    // The width the patch did not mention survives; a shallow merge would have
    // replaced the whole outline and lost it.
    expect(merged.outline.width).toBe(DEFAULT_PRIMARY_STYLE.outline.width);
    expect(merged.position).toEqual({ alignment: "top-center", verticalOffset: 6 });
  });

  it("lets an explicit zero win over a non-zero default", () => {
    const merged = mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { outline: { width: 0 } });

    expect(merged.outline.width).toBe(0);
  });

  it("applies the patches in order, later ones winning", () => {
    const merged = mergeSubtitleStyle(
      DEFAULT_PRIMARY_STYLE,
      { color: "#111111", fontSize: 5 },
      { color: "#222222" },
    );

    expect(merged.color).toBe("#222222");
    expect(merged.fontSize).toBe(5);
  });

  it("ignores absent patches and never mutates the base", () => {
    const before = JSON.stringify(DEFAULT_PRIMARY_STYLE);
    const merged = mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, undefined, {}, { color: "#123456" });

    expect(merged.color).toBe("#123456");
    expect(JSON.stringify(DEFAULT_PRIMARY_STYLE)).toBe(before);
    expect(merged).not.toBe(DEFAULT_PRIMARY_STYLE);
    expect(DEFAULT_SECONDARY_STYLE.outline.width).toBe(0.07);
  });
});

describe("resolveSubtitleStyle", () => {
  it("resolves defaults when given nothing", () => {
    expect(resolveSubtitleStyle()).toEqual(DEFAULT_PRIMARY_STYLE);
    expect(resolveSubtitleStyle({}).fontSize).toBe(4.5);
  });

  it("applies preset, document, cue and user overrides in that order", () => {
    const resolved = resolveSubtitleStyle({
      preset: "large",
      document: { fontFamily: "Document Font", color: "#123456", lineHeight: 2 },
      cue: { fontFamily: "Cue Font", fontWeight: 800 },
      overrides: { fontFamily: "User Font" },
    });

    // The user wins over the cue, the cue over the document.
    expect(resolved.fontFamily).toBe("User Font");
    expect(resolved.fontWeight).toBe(800);
    // Nobody overrode the document's colour or line height.
    expect(resolved.color).toBe("#123456");
    expect(resolved.lineHeight).toBe(2);
    // The preset's size survives because it was not overridden.
    expect(resolved.fontSize).toBe(6);
  });

  it("lets a user's preset beat the preset chosen for the document", () => {
    const resolved = resolveSubtitleStyle({
      preset: "large",
      document: { fontSize: 5 },
      overrides: { preset: "minimal" },
    });

    // Defaults → large → minimal → document → cue → overrides. The user's own
    // preset comes after the document's, so its 4.2 survives.
    expect(resolved.fontSize).toBe(4.2);
    expect(resolved.outline.width).toBe(0);
  });

  it("lets a user override a single field without restating the preset", () => {
    const resolved = resolveSubtitleStyle({
      preset: "high-contrast",
      overrides: { background: { opacity: 0 } },
    });

    expect(resolved.background.opacity).toBe(0);
    expect(resolved.background.padding).toBe(0.35);
    expect(resolved.color).toBe(DEFAULT_PRIMARY_STYLE.color);
  });

  it("starts from a secondary base when one is given", () => {
    const resolved = resolveSubtitleStyle({ base: DEFAULT_SECONDARY_STYLE });

    expect(resolved.fontSize).toBe(DEFAULT_SECONDARY_STYLE.fontSize);
    expect(resolved.opacity).toBe(DEFAULT_SECONDARY_STYLE.opacity);
  });
});

describe("alignment conversion", () => {
  it("reads the ASS numpad straight across", () => {
    expect(SUBTITLE_ALIGNMENTS[0]).toBe("bottom-left");
    expect(alignmentFromAssNumpad(1)).toBe("bottom-left");
    expect(alignmentFromAssNumpad(2)).toBe("bottom-center");
    expect(alignmentFromAssNumpad(5)).toBe("middle-center");
    expect(alignmentFromAssNumpad(7)).toBe("top-left");
    expect(alignmentFromAssNumpad(9)).toBe("top-right");
    // Files write `\an7.0` and `Alignment: 5` as readily as the integer.
    expect(alignmentFromAssNumpad(4.6)).toBe("middle-center");
  });

  it("falls back to bottom-centre for a numpad value that is not one", () => {
    expect(alignmentFromAssNumpad(0)).toBe("bottom-center");
    expect(alignmentFromAssNumpad(10)).toBe("bottom-center");
    expect(alignmentFromAssNumpad(Number.NaN)).toBe("bottom-center");
    expect(alignmentFromAssNumpad(-3)).toBe("bottom-center");
  });

  it("reads the older SSA scheme, which is not the numpad", () => {
    expect(alignmentFromSsa(1)).toBe("bottom-left");
    expect(alignmentFromSsa(2)).toBe("bottom-center");
    expect(alignmentFromSsa(3)).toBe("bottom-right");
    expect(alignmentFromSsa(5)).toBe("top-left");
    expect(alignmentFromSsa(7)).toBe("top-right");
    // Reading 9 as top-right instead of middle-left is the classic SSA bug.
    expect(alignmentFromSsa(9)).toBe("middle-left");
    expect(alignmentFromSsa(10)).toBe("middle-center");
    expect(alignmentFromSsa(11)).toBe("middle-right");
    // 4 and 8 are not valid SSA values at all.
    expect(alignmentFromSsa(4)).toBe("bottom-center");
    expect(alignmentFromSsa(8)).toBe("bottom-center");
  });

  it("re-expresses an SSA alignment in the numpad scheme", () => {
    expect(ssaAlignmentToNumpad(1)).toBe(1);
    expect(ssaAlignmentToNumpad(2)).toBe(2);
    expect(ssaAlignmentToNumpad(6)).toBe(8);
    expect(ssaAlignmentToNumpad(7)).toBe(9);
    expect(ssaAlignmentToNumpad(9)).toBe(4);
    expect(ssaAlignmentToNumpad(11)).toBe(6);
    expect(ssaAlignmentToNumpad(4)).toBe(2);
  });

  it("maps WebVTT cue settings onto the same nine positions", () => {
    expect(alignmentFromVttCue(undefined, undefined)).toBe("bottom-center");
    expect(alignmentFromVttCue("start", undefined)).toBe("bottom-left");
    expect(alignmentFromVttCue("end", undefined)).toBe("bottom-right");
    expect(alignmentFromVttCue("left", undefined)).toBe("bottom-left");
    expect(alignmentFromVttCue("center", undefined)).toBe("bottom-center");
    // `line:10%` counts down from the top of the video box.
    expect(alignmentFromVttCue("start", 10)).toBe("top-left");
    expect(alignmentFromVttCue("center", 33.9)).toBe("top-center");
    expect(alignmentFromVttCue("center", 34)).toBe("middle-center");
    expect(alignmentFromVttCue("center", 66.9)).toBe("middle-center");
    expect(alignmentFromVttCue("center", 67)).toBe("bottom-center");
    expect(alignmentFromVttCue("END", 100)).toBe("bottom-right");
  });
});

describe("stylePatchFromDefinition", () => {
  const definition: SubtitleStyleDefinition = {
    name: "Sign",
    fontFamily: "Arial",
    fontSize: 48,
    fontWeight: 700,
    italic: true,
    primaryColor: "#ffff00",
    outlineColor: "#000000",
    outlineWidth: 2,
    alignment: "top-left",
    fields: {},
  };

  it("converts PlayRes measurements against the play resolution", () => {
    const patch = stylePatchFromDefinition(definition, { width: 1280, height: 720 });

    // 48 units of a 720-unit script is 6.667% of the video height.
    expect(patch.fontSize).toBe(6.667);
    // The outline is measured against the font, not the script height: 2/48.
    expect(patch.outline).toEqual({ color: "#000000", width: 0.042 });
    expect(patch.position).toEqual({ alignment: "top-left" });
    expect(patch.fontFamily).toBe("Arial");
    expect(patch.fontWeight).toBe(700);
    expect(patch.italic).toBe(true);
    expect(patch.color).toBe("#ffff00");
  });

  it("leaves the measurements alone when the resolution is unknown", () => {
    const patch = stylePatchFromDefinition(definition);

    // Guessing a resolution would put a 48-unit font on screen at 48% of the
    // video height; the fields are dropped instead and the default stands.
    expect(patch.fontSize).toBeUndefined();
    expect(patch.outline).toEqual({ color: "#000000" });
    expect(patch.position).toEqual({ alignment: "top-left" });
  });

  it("converts nothing it cannot divide by", () => {
    const zeroHeight = stylePatchFromDefinition(definition, { width: 1280, height: 0 });
    const zeroFont = stylePatchFromDefinition(
      { ...definition, fontSize: 0 },
      { width: 1280, height: 720 },
    );
    const noFields = stylePatchFromDefinition(
      { name: "Empty", fields: {} },
      { width: 1280, height: 720 },
    );

    expect(zeroHeight.fontSize).toBeUndefined();
    expect(zeroFont.outline).toEqual({ color: "#000000" });
    expect(noFields).toEqual({});
  });
});

describe("outlineTextShadow", () => {
  const noShadow = { offsetX: 0, offsetY: 0, blur: 0, color: "#000000" };

  it("draws the outline as four diagonals around the glyph", () => {
    const shadow = outlineTextShadow(0.1, "#000000", noShadow);

    expect(shadow).toBe(
      "-0.1em -0.1em 0 #000000, 0.1em -0.1em 0 #000000, -0.1em 0.1em 0 #000000, 0.1em 0.1em 0 #000000",
    );
  });

  it("appends the drop shadow after the outline ring", () => {
    const shadow = outlineTextShadow(0.1, "#ffffff", {
      offsetX: 0.02,
      offsetY: 0.03,
      blur: 0.06,
      color: "#000000",
    });

    expect(shadow).toBe(
      "-0.1em -0.1em 0 #ffffff, 0.1em -0.1em 0 #ffffff, -0.1em 0.1em 0 #ffffff, " +
        "0.1em 0.1em 0 #ffffff, 0.02em 0.03em 0.06em #000000",
    );
    // An rgba() colour carries its own commas; they are part of one shadow, not
    // separators, so the ring is still one list entry each.
    expect(
      outlineTextShadow(0.1, "#ffffff", {
        offsetX: 0,
        offsetY: 0,
        blur: 0.06,
        color: "rgba(0, 0, 0, 0.85)",
      }).endsWith("0em 0em 0.06em rgba(0, 0, 0, 0.85)"),
    ).toBe(true);
  });

  it("produces nothing at all when there is neither outline nor shadow", () => {
    expect(outlineTextShadow(0, "#000000", noShadow)).toBe("");
    // A shadow with a zero blur but an offset is still visible.
    expect(outlineTextShadow(0, "#000000", { ...noShadow, offsetY: 0.05 })).toBe(
      "0em 0.05em 0em #000000",
    );
  });
});

describe("toCssVariables", () => {
  it("emits every variable under the luma prefix", () => {
    const variables = toCssVariables(DEFAULT_PRIMARY_STYLE);

    expect(Object.keys(variables).length).toBeGreaterThan(20);
    for (const key of Object.keys(variables))
      expect(key.startsWith(SUBTITLE_CSS_VARIABLE_PREFIX)).toBe(true);
    // Plain values, not React style objects: this package has no React in it.
    for (const value of Object.values(variables)) {
      expect(["string", "number"]).toContain(typeof value);
    }
  });

  it("scales the font against the video box rather than the viewport", () => {
    const variables = toCssVariables(DEFAULT_PRIMARY_STYLE);

    // `cqh` needs the container to declare `container-type: size`; the renderer
    // owns that, and this is what makes a phone and a TV show the same layout.
    expect(variables["--luma-subtitle-font-size"]).toBe("4.5cqh");
    expect(variables["--luma-subtitle-max-width"]).toBe("90%");
    expect(variables["--luma-subtitle-line-height"]).toBe(1.25);
    expect(variables["--luma-subtitle-color"]).toBe("#ffffff");
  });

  it("says which edge the vertical offset is measured from", () => {
    const bottom = toCssVariables(DEFAULT_PRIMARY_STYLE);
    const top = toCssVariables(
      mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { position: { alignment: "top-center" } }),
    );

    expect(bottom["--luma-subtitle-vertical-anchor"]).toBe("bottom");
    expect(bottom["--luma-subtitle-vertical-offset"]).toBe("6%");
    expect(bottom["--luma-subtitle-text-align"]).toBe("center");
    expect(top["--luma-subtitle-vertical-anchor"]).toBe("top");
    expect(top["--luma-subtitle-text-align"]).toBe("center");
    expect(
      toCssVariables(
        mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { position: { alignment: "bottom-right" } }),
      )["--luma-subtitle-text-align"],
    ).toBe("right");
  });

  it("spells out the text decoration only when there is one", () => {
    expect(toCssVariables(DEFAULT_PRIMARY_STYLE)["--luma-subtitle-text-decoration"]).toBe("none");
    expect(
      toCssVariables(mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { underline: true }))[
        "--luma-subtitle-text-decoration"
      ],
    ).toBe("underline");
    expect(
      toCssVariables(
        mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { underline: true, strikeout: true }),
      )["--luma-subtitle-text-decoration"],
    ).toBe("underline line-through");
    expect(
      toCssVariables(mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { italic: true }))[
        "--luma-subtitle-font-style"
      ],
    ).toBe("italic");
  });

  it("folds the background opacity into its colour", () => {
    const faded = mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { background: { opacity: 0.5 } });
    const solid = mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { background: { opacity: 1 } });
    const invisible = mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, { background: { opacity: 0 } });
    const named = mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, {
      background: { color: "black", opacity: 0.5 },
    });

    expect(toCssVariables(faded)["--luma-subtitle-background-color"]).toBe("rgba(0, 0, 0, 0.5)");
    expect(toCssVariables(solid)["--luma-subtitle-background-color"]).toBe("#000000");
    expect(toCssVariables(invisible)["--luma-subtitle-background-color"]).toBe("transparent");
    // A named colour has no channels to fold an alpha into, so it is passed
    // through with the opacity left in its own variable.
    expect(toCssVariables(named)["--luma-subtitle-background-color"]).toBe("black");
    expect(toCssVariables(named)["--luma-subtitle-background-opacity"]).toBe(0.5);
  });

  it("takes a prefix, so two subtitle layers on one element do not collide", () => {
    const variables = toCssVariables(DEFAULT_PRIMARY_STYLE, { prefix: "--secondary-" });

    expect(variables["--secondary-font-size"]).toBe("4.5cqh");
    expect(variables["--luma-subtitle-font-size"]).toBeUndefined();
  });
});
