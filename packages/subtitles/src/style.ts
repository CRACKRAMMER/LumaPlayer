/**
 * Subtitle style model, presets and CSS custom-property conversion.
 *
 * Two rules shape this file.
 *
 * First, this package is React-free (enforced by the lint boundary in
 * `eslint.config.js`), so the style is *not* turned into a `CSSProperties`
 * object. It becomes a record of custom properties the React layer spreads onto
 * its container; that keeps the styling decisions here and the rendering
 * decisions there.
 *
 * Second, every length that should follow the video box is expressed relative to
 * it rather than in pixels, so a 480p window and a 4K fullscreen show the same
 * composition. Font sizes are percentages of the video **height** and are
 * emitted as `cqh` units, which requires the subtitle container to declare
 * `container-type: size`. Sizes that should follow the *text* (outline, shadow,
 * letter spacing) are emitted in `em`, so they scale with the font.
 */

/**
 * The nine positions an ASS alignment can express, named as the numpad they
 * come from. Every other format's alignment is mapped onto these.
 */
export const SUBTITLE_ALIGNMENTS = [
  "bottom-left",
  "bottom-center",
  "bottom-right",
  "middle-left",
  "middle-center",
  "middle-right",
  "top-left",
  "top-center",
  "top-right",
] as const;

export type SubtitleAlignment = (typeof SUBTITLE_ALIGNMENTS)[number];

export type SubtitleTextTransform = "none" | "uppercase" | "lowercase" | "capitalize";

export interface SubtitleOutlineStyle {
  /** Thickness in `em`, so it follows the font size. `0` disables the outline. */
  readonly width: number;
  readonly color: string;
}

export interface SubtitleShadowStyle {
  /** Offsets in `em`. */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly blur: number;
  readonly color: string;
}

export interface SubtitleBackgroundStyle {
  readonly color: string;
  /** 0-1. Applied to `color`, so `background-color` never needs an rgba() input. */
  readonly opacity: number;
  /** Padding in `em`. */
  readonly padding: number;
  /** Corner radius in `em`. */
  readonly radius: number;
}

export interface SubtitlePositionStyle {
  readonly alignment: SubtitleAlignment;
  /** Distance from the bottom edge (bottom alignments) as a percentage of height. */
  readonly verticalOffset: number;
}

export interface SubtitleStyle {
  readonly fontFamily: string;
  /** Percentage of the video box height. */
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikeout: boolean;
  readonly color: string;
  /** 0-1, applied to the whole text (not just the colour). */
  readonly opacity: number;
  readonly outline: SubtitleOutlineStyle;
  readonly shadow: SubtitleShadowStyle;
  readonly background: SubtitleBackgroundStyle;
  readonly position: SubtitlePositionStyle;
  readonly lineHeight: number;
  /** Letter spacing in `em`. */
  readonly letterSpacing: number;
  /** Percentage of the video box width. */
  readonly maxWidth: number;
  readonly textTransform: SubtitleTextTransform;
}

/**
 * A partial style where the grouped sub-styles are merged field by field.
 *
 * A shallow partial would make every caller restate the whole outline just to
 * change its colour, which is how defaults quietly get lost.
 */
export interface SubtitleStylePatch {
  readonly fontFamily?: string;
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikeout?: boolean;
  readonly color?: string;
  readonly opacity?: number;
  readonly outline?: Partial<SubtitleOutlineStyle>;
  readonly shadow?: Partial<SubtitleShadowStyle>;
  readonly background?: Partial<SubtitleBackgroundStyle>;
  readonly position?: Partial<SubtitlePositionStyle>;
  readonly lineHeight?: number;
  readonly letterSpacing?: number;
  readonly maxWidth?: number;
  readonly textTransform?: SubtitleTextTransform;
}

/** Per-track overrides: a patch that may also name the preset it was built from. */
export interface SubtitleStyleOverrides extends SubtitleStylePatch {
  readonly preset?: SubtitleStylePresetId;
}

/**
 * A style as it appears *inside a subtitle document*, i.e. an ASS/SSA `Style:`
 * line. It is the document's own vocabulary — PlayRes units, ASS colour packing
 * — rather than the render style above, which is why the two are separate types
 * and conversion is explicit (`stylePatchFromDefinition`).
 */
export interface SubtitleStyleDefinition {
  readonly name: string;
  readonly fontFamily?: string;
  /** PlayRes units, not pixels. */
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikeout?: boolean;
  readonly primaryColor?: string;
  readonly secondaryColor?: string;
  readonly outlineColor?: string;
  readonly backColor?: string;
  readonly outlineWidth?: number;
  readonly shadowDepth?: number;
  readonly alignment?: SubtitleAlignment;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly marginVertical?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly spacing?: number;
  readonly angle?: number;
  readonly borderStyle?: number;
  /** Retained verbatim so nothing a file said is silently lost. */
  readonly fields: Readonly<Record<string, string>>;
}

export const DEFAULT_PRIMARY_STYLE: SubtitleStyle = {
  fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  fontSize: 4.5,
  fontWeight: 600,
  italic: false,
  underline: false,
  strikeout: false,
  color: "#ffffff",
  opacity: 1,
  outline: { width: 0.08, color: "#000000" },
  shadow: { offsetX: 0.02, offsetY: 0.02, blur: 0.06, color: "rgba(0, 0, 0, 0.85)" },
  background: { color: "#000000", opacity: 0, padding: 0.2, radius: 0.15 },
  position: { alignment: "bottom-center", verticalOffset: 6 },
  lineHeight: 1.25,
  letterSpacing: 0,
  maxWidth: 90,
  textTransform: "none",
};

/**
 * The lower of the two dual-subtitle lines. It sits above the primary so the
 * two never overlap, and is slightly dimmer so the eye lands on the primary
 * language first — the whole point of showing two.
 */
export const DEFAULT_SECONDARY_STYLE: SubtitleStyle = {
  ...DEFAULT_PRIMARY_STYLE,
  fontSize: 3.4,
  fontWeight: 500,
  color: "#e8e8e8",
  opacity: 0.85,
  outline: { width: 0.07, color: "#000000" },
  position: { alignment: "bottom-center", verticalOffset: 15 },
};

/** Both dual-subtitle defaults, for callers that do not want to name them. */
export const SUBTITLE_STYLE_DEFAULTS = {
  primary: DEFAULT_PRIMARY_STYLE,
  secondary: DEFAULT_SECONDARY_STYLE,
} as const;

export const SUBTITLE_STYLE_PRESET_IDS = ["classic", "large", "high-contrast", "minimal"] as const;

export type SubtitleStylePresetId = (typeof SUBTITLE_STYLE_PRESET_IDS)[number];

export interface SubtitleStylePreset {
  readonly id: SubtitleStylePresetId;
  readonly name: string;
  readonly description: string;
  readonly patch: SubtitleStylePatch;
}

/**
 * Presets are patches over `DEFAULT_PRIMARY_STYLE` rather than whole styles, so
 * a new field added above is inherited by every preset instead of having to be
 * added four times.
 */
export const SUBTITLE_STYLE_PRESETS: readonly SubtitleStylePreset[] = [
  {
    id: "classic",
    name: "Classic",
    description: "Outlined white text at the bottom of the frame.",
    patch: {},
  },
  {
    id: "large",
    name: "Large",
    description: "Bigger text with a heavier outline, for small windows and phone screens.",
    patch: {
      fontSize: 6,
      outline: { width: 0.1 },
      position: { verticalOffset: 5 },
    },
  },
  {
    id: "high-contrast",
    name: "High contrast",
    description: "Solid background and a thick outline, for bright scenes and low-vision use.",
    patch: {
      fontSize: 5.2,
      fontWeight: 700,
      outline: { width: 0.12, color: "#000000" },
      shadow: { blur: 0 },
      background: { opacity: 0.75, padding: 0.35, radius: 0.2 },
    },
  },
  {
    id: "minimal",
    name: "Minimal",
    description: "No outline, a soft shadow, and a lighter weight.",
    patch: {
      fontSize: 4.2,
      fontWeight: 400,
      outline: { width: 0 },
      shadow: { offsetX: 0, offsetY: 0.03, blur: 0.12, color: "rgba(0, 0, 0, 0.9)" },
    },
  },
];

export function findSubtitleStylePreset(
  id: SubtitleStylePresetId,
): SubtitleStylePreset | undefined {
  return SUBTITLE_STYLE_PRESETS.find((preset) => preset.id === id);
}

/** Expand a preset id into a full style. Unknown ids yield the default style. */
export function presetStyle(id: SubtitleStylePresetId | undefined): SubtitleStyle {
  if (!id) return DEFAULT_PRIMARY_STYLE;
  const preset = findSubtitleStylePreset(id);
  if (!preset) return DEFAULT_PRIMARY_STYLE;
  return mergeSubtitleStyle(DEFAULT_PRIMARY_STYLE, preset.patch);
}

/**
 * Merge patches onto a base style, later arguments winning.
 *
 * Grouped sub-styles merge field by field; every scalar replaces outright (a
 * patch of `0` is a deliberate zero, not an absence, so `??` is the only
 * coalescing allowed here).
 */
export function mergeSubtitleStyle(
  base: SubtitleStyle,
  ...patches: readonly (SubtitleStylePatch | undefined)[]
): SubtitleStyle {
  let result = base;
  for (const patch of patches) {
    if (!patch) continue;
    result = {
      fontFamily: patch.fontFamily ?? result.fontFamily,
      fontSize: patch.fontSize ?? result.fontSize,
      fontWeight: patch.fontWeight ?? result.fontWeight,
      italic: patch.italic ?? result.italic,
      underline: patch.underline ?? result.underline,
      strikeout: patch.strikeout ?? result.strikeout,
      color: patch.color ?? result.color,
      opacity: patch.opacity ?? result.opacity,
      outline: { ...result.outline, ...patch.outline },
      shadow: { ...result.shadow, ...patch.shadow },
      background: { ...result.background, ...patch.background },
      position: { ...result.position, ...patch.position },
      lineHeight: patch.lineHeight ?? result.lineHeight,
      letterSpacing: patch.letterSpacing ?? result.letterSpacing,
      maxWidth: patch.maxWidth ?? result.maxWidth,
      textTransform: patch.textTransform ?? result.textTransform,
    };
  }
  return result;
}

export interface ResolveSubtitleStyleInput {
  /** Starting point. Defaults to the classic primary style. */
  readonly base?: SubtitleStyle;
  /** Preset chosen by the user; applied on top of `base`. */
  readonly preset?: SubtitleStylePresetId;
  /** Style derived from the subtitle document (an ASS `Style:` line). */
  readonly document?: SubtitleStylePatch;
  /** Style attached to the individual cue. */
  readonly cue?: SubtitleStylePatch;
  /** The user's per-track overrides, which win over everything a file claims. */
  readonly overrides?: SubtitleStyleOverrides;
}

/**
 * Resolve the style a cue is rendered with.
 *
 * Precedence, lowest first: defaults → preset → document style → cue style →
 * user overrides. The user coming last is deliberate: someone who picked
 * "Large" wants large text even when the file's typesetting says otherwise.
 */
export function resolveSubtitleStyle(input: ResolveSubtitleStyleInput = {}): SubtitleStyle {
  const base = input.base ?? DEFAULT_PRIMARY_STYLE;
  const withPreset = input.preset ? mergeSubtitleStyle(base, presetPatch(input.preset)) : base;
  // A preset named by the overrides is part of the user's own choice, so it is
  // applied *with* them, after the file's style rather than before it: the whole
  // point of picking "Large" is that it survives a script that typesets small.
  // Explicit fields in the overrides still come after it and still win.
  const overridePreset = input.overrides?.preset ? presetPatch(input.overrides.preset) : undefined;
  return mergeSubtitleStyle(withPreset, input.document, input.cue, overridePreset, input.overrides);
}

function presetPatch(id: SubtitleStylePresetId): SubtitleStylePatch {
  return findSubtitleStylePreset(id)?.patch ?? {};
}

// --- Format-specific alignment ---------------------------------------------

/** ASS `\an` and the `Alignment` style field: a straight numpad 1-9. */
export function alignmentFromAssNumpad(value: number): SubtitleAlignment {
  const index = Math.round(value);
  if (!Number.isFinite(index) || index < 1 || index > 9) return "bottom-center";
  // The numpad and the alignment list share a direction: both number the bottom
  // row first and increase to the right, so 1 is bottom-left and 7 is top-left.
  const aligned = SUBTITLE_ALIGNMENTS[index - 1];
  return aligned ?? "bottom-center";
}

/**
 * SSA `\a` / the `[V4 Styles]` `Alignment` field, which predates the numpad and
 * uses 1-3 bottom, 5-7 top, 9-11 middle. Files still carry these values, and
 * reading `9` as "top-right" instead of "middle-left" is a visible bug.
 */
export function alignmentFromSsa(value: number): SubtitleAlignment {
  const index = Math.round(value);
  switch (index) {
    case 1:
      return "bottom-left";
    case 2:
      return "bottom-center";
    case 3:
      return "bottom-right";
    case 5:
      return "top-left";
    case 6:
      return "top-center";
    case 7:
      return "top-right";
    case 9:
      return "middle-left";
    case 10:
      return "middle-center";
    case 11:
      return "middle-right";
    default:
      return "bottom-center";
  }
}

/** SSA `\a` values expressed in the ASS numpad scheme, for a single cue model. */
export function ssaAlignmentToNumpad(value: number): number {
  const index = SUBTITLE_ALIGNMENTS.indexOf(alignmentFromSsa(value));
  return index === -1 ? 2 : index + 1;
}

/**
 * WebVTT cue settings (`align:` plus an optional `line:` percentage) mapped onto
 * the same nine positions. `start`/`end` are direction-relative; LTR is assumed
 * here because the cue's own direction is a rendering concern the UI layer
 * already knows from the text.
 */
export function alignmentFromVttCue(
  align: string | undefined,
  linePercent: number | undefined,
): SubtitleAlignment {
  const horizontal = vttHorizontal(align);
  const vertical = vttVertical(linePercent);
  return `${vertical}-${horizontal}` as SubtitleAlignment;
}

function vttHorizontal(align: string | undefined): "left" | "center" | "right" {
  switch ((align ?? "center").toLowerCase()) {
    case "left":
    case "start":
      return "left";
    case "right":
    case "end":
      return "right";
    default:
      return "center";
  }
}

function vttVertical(linePercent: number | undefined): "top" | "middle" | "bottom" {
  if (linePercent === undefined) return "bottom";
  if (linePercent < 34) return "top";
  if (linePercent < 67) return "middle";
  return "bottom";
}

// --- Document style conversion ---------------------------------------------

/**
 * Convert a document style into a render patch.
 *
 * ASS font sizes and margins are in PlayRes units, so they only mean anything
 * relative to the play resolution: a 20-unit font is 5% of a 400-unit script
 * and 1.4% of a 1440-unit one. Without the resolution this cannot be converted,
 * and the fields are left untouched rather than guessed.
 */
export function stylePatchFromDefinition(
  definition: SubtitleStyleDefinition,
  resolution?: { readonly width: number; readonly height: number },
): SubtitleStylePatch {
  const playHeight = resolution?.height;
  const scalable = playHeight !== undefined && playHeight > 0;

  // Outline thickness is a PlayRes measurement, and the outline is drawn in
  // `em`, so it converts against the *font size*, not against the play
  // resolution: a 2-unit outline on a 48-unit font is 0.042em whether the
  // script is authored at 720p or 1080p. Converting against the height instead
  // makes every outline round away to nothing at real-world ratios.
  const outline: Partial<SubtitleOutlineStyle> = {
    ...(definition.outlineColor === undefined ? {} : { color: definition.outlineColor }),
    ...(definition.outlineWidth === undefined || !scalable || !definition.fontSize
      ? {}
      : {
          width: round(
            Math.min(0.5, Math.max(0, definition.outlineWidth / Math.max(1, definition.fontSize))),
          ),
        }),
  };

  const clampedFontSize =
    definition.fontSize !== undefined && scalable
      ? round(Math.min(18, Math.max(1.5, (definition.fontSize / playHeight) * 100)))
      : undefined;

  return {
    ...(definition.fontFamily !== undefined ? { fontFamily: definition.fontFamily } : {}),
    ...(clampedFontSize !== undefined ? { fontSize: clampedFontSize } : {}),
    ...(definition.fontWeight !== undefined ? { fontWeight: definition.fontWeight } : {}),
    ...(definition.italic !== undefined ? { italic: definition.italic } : {}),
    ...(definition.underline !== undefined ? { underline: definition.underline } : {}),
    ...(definition.strikeout !== undefined ? { strikeout: definition.strikeout } : {}),
    ...(definition.primaryColor !== undefined ? { color: definition.primaryColor } : {}),
    ...(definition.alignment !== undefined
      ? { position: { alignment: definition.alignment } }
      : {}),
    ...(Object.keys(outline).length > 0 ? { outline } : {}),
  };
}

// --- CSS custom properties -------------------------------------------------

export const SUBTITLE_CSS_VARIABLE_PREFIX = "--luma-subtitle-";

/**
 * The outline is drawn as a ring of text-shadows rather than
 * `-webkit-text-stroke`, which eats into the glyph and makes small text
 * illegible. Four diagonals at the outline width is what subtitle renderers
 * have used for decades and it composites predictably over video.
 */
export function outlineTextShadow(
  width: number,
  color: string,
  shadow: SubtitleShadowStyle,
): string {
  const parts: string[] = [];
  if (width > 0) {
    for (const [x, y] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      parts.push(`${round(x * width)}em ${round(y * width)}em 0 ${color}`);
    }
  }
  if (shadow.blur > 0 || shadow.offsetX !== 0 || shadow.offsetY !== 0) {
    parts.push(
      `${round(shadow.offsetX)}em ${round(shadow.offsetY)}em ${round(shadow.blur)}em ${shadow.color}`,
    );
  }
  return parts.join(", ");
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function backgroundWithOpacity(color: string, opacity: number): string {
  if (opacity >= 1) return color;
  if (opacity <= 0) return "transparent";
  const rgb = hexToRgb(color);
  if (!rgb) {
    // Not a hex colour (a named colour, most likely): pair it with a separate
    // opacity variable instead of pretending to know its channels.
    return color;
  }
  return `rgba(${rgb.red}, ${rgb.green}, ${rgb.blue}, ${round(opacity)})`;
}

function hexToRgb(value: string): { red: number; green: number; blue: number } | undefined {
  const hex = value.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
  return {
    red: Number.parseInt(hex.slice(0, 2), 16),
    green: Number.parseInt(hex.slice(2, 4), 16),
    blue: Number.parseInt(hex.slice(4, 6), 16),
  };
}

/**
 * Convert a style into CSS custom properties.
 *
 * A `Record<string, string | number>` (not `CSSProperties`) deliberately: this
 * package stays React-free, and the React layer spreads this onto the container
 * element. The container must set `container-type: size` for `cqh` to resolve
 * against the video box rather than the viewport.
 */
export function toCssVariables(
  style: SubtitleStyle,
  options: { readonly prefix?: string } = {},
): Record<string, string | number> {
  const prefix = options.prefix ?? SUBTITLE_CSS_VARIABLE_PREFIX;
  const background = backgroundWithOpacity(style.background.color, style.background.opacity);
  const alignment = style.position.alignment;
  const verticalIsTop = alignment.startsWith("top");

  return {
    [`${prefix}font-family`]: style.fontFamily,
    [`${prefix}font-size`]: `${round(style.fontSize)}cqh`,
    [`${prefix}font-weight`]: style.fontWeight,
    [`${prefix}font-style`]: style.italic ? "italic" : "normal",
    [`${prefix}text-decoration`]: textDecorationFor(style),
    [`${prefix}color`]: style.color,
    [`${prefix}opacity`]: style.opacity,
    [`${prefix}outline-width`]: `${round(style.outline.width)}em`,
    [`${prefix}outline-color`]: style.outline.color,
    [`${prefix}shadow-offset-x`]: `${round(style.shadow.offsetX)}em`,
    [`${prefix}shadow-offset-y`]: `${round(style.shadow.offsetY)}em`,
    [`${prefix}shadow-blur`]: `${round(style.shadow.blur)}em`,
    [`${prefix}shadow-color`]: style.shadow.color,
    [`${prefix}text-shadow`]: outlineTextShadow(
      style.outline.width,
      style.outline.color,
      style.shadow,
    ),
    [`${prefix}background-color`]: background,
    [`${prefix}background-opacity`]: round(style.background.opacity),
    [`${prefix}background-padding`]: `${round(style.background.padding)}em`,
    [`${prefix}background-radius`]: `${round(style.background.radius)}em`,
    [`${prefix}line-height`]: style.lineHeight,
    [`${prefix}letter-spacing`]: `${round(style.letterSpacing)}em`,
    [`${prefix}max-width`]: `${round(style.maxWidth)}%`,
    [`${prefix}text-transform`]: style.textTransform,
    [`${prefix}text-align`]: horizontalFor(alignment),
    [`${prefix}vertical-offset`]: `${round(style.position.verticalOffset)}%`,
    // Top-aligned cues measure from the top edge, so the renderer needs to know
    // which edge the offset is relative to rather than deriving it from the text.
    [`${prefix}vertical-anchor`]: verticalIsTop ? "top" : "bottom",
  };
}

function textDecorationFor(style: SubtitleStyle): string {
  const parts: string[] = [];
  if (style.underline) parts.push("underline");
  if (style.strikeout) parts.push("line-through");
  return parts.length === 0 ? "none" : parts.join(" ");
}

function horizontalFor(alignment: SubtitleAlignment): string {
  if (alignment.endsWith("left")) return "left";
  if (alignment.endsWith("right")) return "right";
  return "center";
}
