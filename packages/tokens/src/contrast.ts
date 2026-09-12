/**
 * Colour maths behind the contrast tests.
 *
 * Deliberately not exported from `index.ts`: this package's public contract is
 * tokens, not a colour library, and an application that wants to audit its own
 * overrides can copy forty lines. It lives in `src/` rather than inside the test
 * file so that the maths itself is testable — a contrast assertion is only worth
 * as much as the ratio behind it, and the difference between the WCAG formula and
 * the naive one is small enough that a wrong implementation still produces
 * plausible-looking numbers.
 *
 * Supported inputs are the syntaxes the schema actually uses: `#rgb`, `#rrggbb`,
 * `rgb(r g b)`, `rgb(r g b / a)` and the comma-separated forms of those. A value
 * that cannot be parsed throws rather than returning a default — a token whose
 * colour the test cannot read is a token the test must not silently skip, and
 * the legacy four-argument `rgba(r, g, b, a)` is one of them on purpose: the
 * schema does not write it, so supporting it would be a second alpha path no
 * token exercises.
 */

/** A colour, with channels at 0–255 and alpha at 0–1. */
export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function fail(value: string, why: string): never {
  throw new Error(`Cannot read "${value}" as a colour: ${why}`);
}

function parseHex(input: string): Rgba {
  const body = input.slice(1);
  // Expand the three-digit form rather than maintaining a second table of
  // values: `#abc` is defined as `#aabbcc`, so expanding is the same parse.
  const expanded = body.length === 3 ? body.replace(/./g, (digit) => digit + digit) : body;

  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
    a: 1,
  };
}

function parseChannels(part: string, value: string): readonly [number, number, number] {
  // Both `rgb(1 2 3)` and `rgb(1, 2, 3)` split on the same expression once commas
  // are treated as whitespace.
  const channels = part
    .split(/[\s,]+/)
    .filter((entry) => entry.length > 0)
    .map(Number);

  if (channels.length !== 3) fail(value, `expected 3 channels, found ${channels.length}`);

  const [r, g, b] = channels;
  if (r === undefined || g === undefined || b === undefined) fail(value, "expected 3 channels");
  if ([r, g, b].some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 255)) {
    fail(value, "channels must be numbers between 0 and 255");
  }

  return [r, g, b];
}

/** Parse one of the colour syntaxes the schema uses, or throw. */
export function parseColor(value: string): Rgba {
  const input = value.trim();

  if (input.startsWith("#")) {
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(input)) fail(value, "expected #rgb or #rrggbb");
    return parseHex(input);
  }

  if (!/^rgba?\(/i.test(input) || !input.endsWith(")"))
    fail(value, "expected a hex or rgb() colour");

  const inner = input.slice(input.indexOf("(") + 1, -1);
  const [colorPart, alphaPart] = inner.split("/");
  const [r, g, b] = parseChannels(colorPart ?? "", value);

  if (alphaPart === undefined) return { r, g, b, a: 1 };

  const alpha = Number(alphaPart.trim());
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1)
    fail(value, "alpha must be between 0 and 1");

  return { r, g, b, a: alpha };
}

/**
 * Source-over compositing: what the browser does when a translucent fill is drawn
 * on a surface, and the reason a hover state can be one token rather than one per
 * surface.
 */
export function composite(foreground: Rgba, background: Rgba): Rgba {
  const a = foreground.a + background.a * (1 - foreground.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };

  const blend = (front: number, back: number) =>
    (front * foreground.a + back * background.a * (1 - foreground.a)) / a;

  return {
    r: blend(foreground.r, background.r),
    g: blend(foreground.g, background.g),
    b: blend(foreground.b, background.b),
    a,
  };
}

/**
 * WCAG relative luminance.
 *
 * Refuses a translucent colour: luminance is a property of what is actually
 * painted, so the caller has to say what the backdrop is by compositing first
 * rather than leaving this function to assume one.
 */
export function relativeLuminance(color: Rgba): number {
  if (color.a !== 1) {
    throw new Error(
      `relativeLuminance needs an opaque colour, got alpha ${color.a}: composite it over its backdrop first`,
    );
  }

  const linear = (channel: number): number => {
    const s = channel / 255;
    // The sRGB transfer function: linear below the 0.03928 knee, a power curve
    // above it. Skipping this — averaging the sRGB channels — is the common way
    // to build a contrast checker that reports comfortable numbers for
    // unreadable pairs.
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/**
 * The WCAG 2.1 contrast ratio, 1–21.
 *
 * A translucent foreground is composited over the background first, which is the
 * only meaningful reading of "this text colour on that background". A translucent
 * *background* is refused: compositing a scrim over a page colour the caller has
 * not named would make the assertion say whatever the guess said.
 */
export function contrastRatio(foreground: Rgba, background: Rgba): number {
  if (background.a !== 1) {
    throw new Error(`contrastRatio needs an opaque background, got alpha ${background.a}`);
  }

  const front = foreground.a === 1 ? foreground : composite(foreground, background);
  const a = relativeLuminance(front);
  const b = relativeLuminance(background);

  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
