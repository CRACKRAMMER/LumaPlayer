/**
 * The Luma token schema: the single source of truth for every design token.
 *
 * A token is declared once, here, and everything else is derived from it — the
 * stylesheet (`css.ts` renders `tokens.css` from this file), the typed map a
 * consumer reads at runtime (`themeTokenValues`), and the contrast assertions in
 * `contrast.test.ts`. Adding a token is one edit. The alternative — a hand-written
 * stylesheet plus a parallel TypeScript list — is the arrangement that drifts, and
 * a drifted token is worse than a missing one: it keeps rendering, so nothing
 * fails until someone notices the two themes disagree.
 *
 * Keys are the CSS custom property names themselves rather than camelCase
 * aliases, so `TOKENS["--color-background"]` cannot disagree with the
 * `var(--color-background)` a component writes, and a `TokenName` can be
 * interpolated straight into a `var()`.
 *
 * Values come in two kinds. A `themed` token has one value per theme, because it
 * is a colour the two themes must differ on. A `static` token has a single value:
 * radii, control heights and durations are identical in both themes, and so is the
 * `--player-*` group, which is dark-on-video in both (see that group). Writing a
 * static value twice, once per theme, is exactly the duplication this file exists
 * to prevent.
 *
 * Values are Tailwind's zinc/violet/red/amber/green steps wherever a step satisfies
 * the ratio the token needs, and a bespoke hex where none does — each such case
 * says so, and says what the neighbouring step measures, in its rationale.
 * `contrast.test.ts` measures every pairing from these values, so a colour that
 * reads well in a screenshot but fails AA fails the build instead.
 */

import type { ResolvedTheme } from "./theme";

/**
 * The groups tokens are organised into — the order is the emission order of the
 * stylesheet and the table of contents of the showcase, so it runs from the
 * biggest thing (a page) to the smallest (a transition).
 */
export const TOKEN_GROUPS = [
  "surface",
  "text",
  "status",
  "border",
  "player",
  "radius",
  "control",
  "motion",
] as const;

export type TokenGroup = (typeof TOKEN_GROUPS)[number];

/** What each group is for. Consumed by the showcase; kept here so it cannot rot. */
export const TOKEN_GROUP_META: Record<
  TokenGroup,
  { readonly title: string; readonly summary: string }
> = {
  surface: {
    title: "Surfaces",
    summary:
      "The layers a screen is built from: the page, the panels on it, and the scrim behind a dialog. Their relative lightness is the elevation signal — it carries the whole hierarchy, in both themes, without borders.",
  },
  text: {
    title: "Text",
    summary:
      "Three weights of foreground. The hierarchy between them is contrast margin inside the AA band — 16:1, 7:1 and 5.2:1 against light's page, 19:1, 13.5:1 and 7.8:1 against dark's — never a step below it: dimmed-until-illegible is the usual way this goes wrong.",
  },
  status: {
    title: "Status",
    summary:
      "The accent and the three semantic states. Each is picked to work as both a fill and a foreground, and each carries a `-foreground` for the text drawn on top when it is used as a fill.",
  },
  border: {
    title: "Borders",
    summary:
      "Two borders with different jobs: a decorative divider, and a boundary that is the only thing identifying a control (WCAG 1.4.11 asks 3:1 of the latter). Plus the focus ring.",
  },
  player: {
    title: "Player chrome",
    summary:
      "Overlay, control surface and control state for the video player. Static values: the player sits on video, so its chrome is dark in both themes rather than flipping with the app.",
  },
  radius: {
    title: "Radius",
    summary:
      "Corner radii, anchored to the 4px scale so a panel reads as a bigger object than the controls inside it.",
  },
  control: {
    title: "Control heights",
    summary:
      "Three control heights, each anchored to the icon it must contain (16/20/24px) and to the 4px scale. Density is chosen by picking a height, not by overriding padding.",
  },
  motion: {
    title: "Motion",
    summary:
      "Two durations for transitions. Both are overridden under `prefers-reduced-motion` — to 1ms, not 0s, because a zero-length transition never fires `transitionend`.",
  },
};

interface TokenBase {
  readonly group: TokenGroup;
  /** What the token is for, in the words someone choosing between tokens is thinking in. */
  readonly description: string;
  /**
   * Why the value is what it is: the ratio, scale or physical constraint it is
   * anchored to. A magic number without one of these is a bug report waiting to
   * be filed against the wrong package.
   */
  readonly rationale: string;
}

/** A token the two themes must differ on. */
export interface ThemedToken extends TokenBase {
  readonly kind: "themed";
  readonly light: string;
  readonly dark: string;
}

/**
 * A token with one value in both themes.
 *
 * Not a shortcut for "I did not want to write two": `--color-*` must be themed or
 * one theme inherits the other's colours, and `schema.test.ts` refuses a themed
 * colour that takes the same value twice, or a static one.
 */
export interface StaticToken extends TokenBase {
  readonly kind: "static";
  readonly value: string;
}

export type TokenDefinition = ThemedToken | StaticToken;

/**
 * Every Luma token.
 *
 * The brief's list (§ Design Tokens) is the floor, not the ceiling: the tokens
 * below it are ones a component cannot be written without — `-foreground` pairs
 * for the fills, a hover fill, a border that satisfies 1.4.11, a radius for round
 * controls — and each names the thing that forced it in its rationale.
 */
export const TOKENS = {
  "--color-background": {
    kind: "themed",
    group: "surface",
    description:
      "The page itself: what a library grid, a settings screen and an idle player page are filled with.",
    rationale:
      "The floor of the elevation ladder. Near-black in dark (zinc-950) so artwork and video carry the colour; zinc-100 rather than white in light, so `surface` and `surface-elevated` can be lighter than the page without needing a shadow to separate them.",
    light: "#f4f4f5",
    dark: "#09090b",
  },
  "--color-surface": {
    kind: "themed",
    group: "surface",
    description: "Panels on the page: cards, the sidebar, list rows, text fields.",
    rationale:
      "One step up the ladder from `--color-background` (zinc-50 in light, deep obsidian #121216 in dark): enough that a panel is visible without a heavy border, small enough that a screen full of panels still reads as one cohesive surface.",
    light: "#fafafa",
    dark: "#121216",
  },
  "--color-surface-elevated": {
    kind: "themed",
    group: "surface",
    description: "Things that float above the page: dialogs, menus, popovers, toasts.",
    rationale:
      "The top of the ladder (white in light, obsidian #1c1c21 in dark). A dialog is also separated by `--color-overlay`; the extra lightness is what makes it read as *above* rather than *beside* the page, while keeping enough headroom for vibrant solid accent fills to clear 3:1 contrast.",
    light: "#ffffff",
    dark: "#1c1c21",
  },
  "--color-surface-hover": {
    kind: "themed",
    group: "surface",
    description:
      "The hover fill for a row, a menu item or a ghost button — the things that show they are under the cursor with a fill rather than a border.",
    rationale:
      "Translucent (5% white in dark, 4% black in light) rather than an opaque grey, so it composites over whichever surface it lands on and stays correct on all three. Those alphas are also as far as the fill can go: the contrast test holds `--color-text-subtle` at 4.5:1 *through* the composited hover, and it measures 5.0:1 / 4.8:1 there — a heavier fill spends the margin the dimmest text needs.",
    light: "rgb(24 24 27 / 0.04)",
    dark: "rgb(255 255 255 / 0.05)",
  },
  "--color-overlay": {
    kind: "themed",
    group: "surface",
    description: "The scrim behind a modal dialog, drawer or bottom sheet.",
    rationale:
      "Translucent black (68% / 45%) so the page stays visible behind the panel and the dimming itself says 'blocked'. Nothing is drawn on the scrim — the panel carries the text — so it is checked for opacity and for actually dimming what it covers, not for text contrast.",
    light: "rgb(24 24 27 / 0.45)",
    dark: "rgb(0 0 0 / 0.68)",
  },

  "--color-text": {
    kind: "themed",
    group: "text",
    description: "Body copy, titles, button labels — anything that is the point of the screen.",
    rationale:
      "zinc-50 / zinc-900: the highest contrast available on every surface (19:1 on dark's page, 16:1 on light's), which is what leaves the two dimmer steps room to exist below it.",
    light: "#18181b",
    dark: "#fafafa",
  },
  "--color-text-muted": {
    kind: "themed",
    group: "text",
    description:
      "Supporting text: secondary labels, a file's sibling metadata, a duration beside a title.",
    rationale:
      "zinc-300 / zinc-600. Dark clears 7:1 on every surface (13.5:1 on the page, 8.7:1 at its worst, on a hovered panel); light is 7.0:1 on the page and 6.5:1 at its worst, on a hovered one. That single AAA lost to the hover fill is the price of a hover that is visible at all, and it still leaves half a step of AA in hand. This is where most of an interface's words live, so it is not the place to spend contrast on decoration.",
    light: "#52525b",
    dark: "#d4d4d8",
  },
  "--color-text-subtle": {
    kind: "themed",
    group: "text",
    description:
      "The least important text: timestamps, placeholders, keyboard hints, a disabled label.",
    rationale:
      "zinc-400 / #66666f. Deliberately the *last* step that clears 4.5:1 everywhere this text can land, hovered panel included: 5.0:1 in dark and 4.8:1 in light at their worst, against 5.8:1 and 5.7:1 on the lightest surface. The light value is not a Tailwind step because zinc-500 is the one this token would otherwise take, and it measures 4.4:1 on the page background — a fail, which is a bug rather than a darker shade of subtle.",
    light: "#66666f",
    dark: "#a1a1aa",
  },

  "--color-accent": {
    kind: "themed",
    group: "status",
    description:
      "The one brand colour: primary buttons, the current selection, sliders, links, the active nav item.",
    rationale:
      "violet-400 in dark, violet-600 in light. The accent has to serve as a *fill* and as a *foreground on a surface*, and no single violet does both — so each theme takes the step that can: dark violet-400 reads at 5.5:1 on the lightest surface (4.7:1 on a hovered one), light violet-600 at 5.2:1 on the page (4.8:1 hovered). violet-500 is the trap: it looks like the obvious middle and measures 4.2:1 on dark's `--color-surface`.",
    light: "#7c3aed",
    dark: "#a78bfa",
  },
  "--color-accent-foreground": {
    kind: "themed",
    group: "status",
    description: "Text and icons drawn on top of `--color-accent`.",
    rationale:
      "The accent's own counterpart: near-black on dark's violet-400 (6.5:1), white on light's violet-600 (5.7:1). Without it every filled button hardcodes its own white and gets it wrong in one theme — which is how a design system ends up with four different whites.",
    light: "#ffffff",
    dark: "#18181b",
  },
  "--color-accent-solid": {
    kind: "themed",
    group: "status",
    description:
      "Rich solid brand fill for primary call-to-action buttons and emphasized pills.",
    rationale:
      "Separates rich primary button fills from text/icon `--color-accent` so dark mode keeps a saturated violet (#864bf5) with crisp white foreground (4.7:1) while clearing 3.0:1 against every dark surface including hovered `--color-surface-elevated`. Light mode pairs violet-700 (#6d28d9) with pure white (8.3:1).",
    light: "#6d28d9",
    dark: "#864bf5",
  },
  "--color-accent-solid-foreground": {
    kind: "themed",
    group: "status",
    description: "Text and icons drawn on top of `--color-accent-solid`.",
    rationale:
      "Pure white (#ffffff) on light's violet-700 and crisp near-white (#fcfcfd) on dark's #864bf5 — both clear 4.5:1 AA on their fill so primary CTAs read as luminous white-on-violet in every theme.",
    light: "#ffffff",
    dark: "#fcfcfd",
  },
  "--color-danger": {
    kind: "themed",
    group: "status",
    description: "Destructive actions, failed items, the error half of a status pair.",
    rationale:
      "red-400 / red-700. Red is the easiest status colour to make illegible: red-600 in light mode measures 4.39:1 on the page background and misses AA, so light takes red-700 (5.9:1) and dark takes red-400 (7.2:1).",
    light: "#b91c1c",
    dark: "#f87171",
  },
  "--color-danger-foreground": {
    kind: "themed",
    group: "status",
    description: "Text on a `--color-danger` fill — the label on a delete button.",
    rationale:
      "The counterpart that makes red usable as a fill: white on red-700 (6.5:1), near-black on red-400 (6.4:1).",
    light: "#ffffff",
    dark: "#18181b",
  },
  "--color-warning": {
    kind: "themed",
    group: "status",
    description:
      "Warnings and degraded states: an unsupported codec, a missing subtitle track, a full disk.",
    rationale:
      "amber-400 / amber-800 (11.9:1 on dark's page, 6.5:1 on light's). Light skips amber-700, which passes at 4.6:1 but leaves no room for a badge glyph on top of it — and a warning that has to be squinted at is not a warning.",
    light: "#92400e",
    dark: "#fbbf24",
  },
  "--color-warning-foreground": {
    kind: "themed",
    group: "status",
    description: "Text on a `--color-warning` fill.",
    rationale:
      "White on amber-800 (7.1:1), near-black on amber-400 (10.6:1) — the widest margin of the four fills, because amber is the one status that is regularly read as a filled badge.",
    light: "#ffffff",
    dark: "#18181b",
  },
  "--color-success": {
    kind: "themed",
    group: "status",
    description:
      "Confirmed states: playback resumed from where you left off, a file that probed cleanly, a synced library.",
    rationale:
      "green-400 / green-800 (11.4:1 on dark's page, 6.5:1 on light's). Same reasoning as the other statuses: the deep step in light, the bright step in dark, so the token works as text and as a fill.",
    light: "#166534",
    dark: "#4ade80",
  },
  "--color-success-foreground": {
    kind: "themed",
    group: "status",
    description: "Text on a `--color-success` fill.",
    rationale: "White on green-800 (7.1:1), near-black on green-400 (10.2:1).",
    light: "#ffffff",
    dark: "#18181b",
  },

  "--color-border": {
    kind: "themed",
    group: "border",
    description:
      "Decorative separators: the line under a header, a divider between list rows, a card outline.",
    rationale:
      "Soft obsidian #2a2a32 in dark / zinc-200 in light — deliberately low contrast: well under 3:1 across every surface so dividers whisper rather than drawing a visible grid over every screen. Anything whose border is the *only* thing identifying it uses `--color-border-strong`.",
    light: "#e4e4e7",
    dark: "#2a2a32",
  },
  "--color-border-strong": {
    kind: "themed",
    group: "border",
    description:
      "The boundary of a control: a text input's edge, a checkbox, a selected chip, an unselected tab.",
    rationale:
      "The grey that clears 1.4.11's 3:1 against every surface with margin — zinc-500 in light (4.4:1 against the darkest surface, 4.1:1 on a hovered one), #8b8b95 in dark (4.4:1 against the lightest, 3.8:1 on a hovered one). The dark value is bespoke because zinc-500 measures 3.08:1 on `--color-surface-elevated`: a pass with 3% to spare is not a margin to build a system on.",
    light: "#71717a",
    dark: "#8b8b95",
  },
  "--color-focus-ring": {
    kind: "themed",
    group: "border",
    description:
      "The focus indicator: a 2px outline drawn with a 2px offset from the control it marks.",
    rationale:
      "The accent hue (violet-600 / violet-400), ≥4.7:1 against every surface it can be drawn on — hovered panels included, where both themes give up the most (5.7:1 on light's lightest, 7.3:1 on dark's page). Reusing the accent keeps focus inside the palette instead of adding a fifth hue, and the *offset* is what makes it safe: a ring drawn flush against an accent-filled button would be the same colour as the thing it is marking.",
    light: "#7c3aed",
    dark: "#a78bfa",
  },

  "--player-overlay": {
    kind: "static",
    group: "player",
    description: "The scrim the player's control bar and title sit on, drawn over the video.",
    rationale:
      "55% black, in both themes. 55% is the round number at which white glyphs still clear 4.5:1 over a blown-out white frame (4.76:1; 50% measures 3.95:1 and fails) — video has no colour to test against, so the worst case is the one the value is chosen for. A light-theme scrim would fail outright in a bright scene.",
    value: "rgb(0 0 0 / 0.55)",
  },
  "--player-control-background": {
    kind: "static",
    group: "player",
    description:
      "The fill of a player control that sits on the scrim: play, skip, volume, captions, fullscreen.",
    rationale:
      "55% black, matching the scrim, so the two stack over a bright frame to #343434 and a glyph stays readable even when a control overlaps a highlight. Static for the same reason as the scrim.",
    value: "rgb(0 0 0 / 0.55)",
  },
  "--player-control-foreground": {
    kind: "static",
    group: "player",
    description: "Icons and labels on the player's controls.",
    rationale:
      "White, static — explicitly *not* `--color-text`, which is near-black in light theme and would be invisible on a dark scrim. Measured at 4.76:1 on the scrim alone over a white frame, 12.5:1 on a control's own background. The player chrome is one of the few places where a token is allowed to ignore the theme.",
    value: "#ffffff",
  },
  "--player-control-active": {
    kind: "static",
    group: "player",
    description: "A control that is on: subtitles enabled, loop enabled, a non-default speed.",
    rationale:
      "violet-300, static, 6.8:1 on a control's background over a white frame. The state is carried by the glyph colour rather than by tinting the button, because a fill change is exactly the signal that disappears against a white video frame.",
    value: "#c4b5fd",
  },

  "--radius-control": {
    kind: "static",
    group: "radius",
    description: "Buttons, inputs, chips, small tiles.",
    rationale:
      "8px — two 4px steps. At `--control-height-md` that is 22% of the height: unambiguously a rounded rectangle rather than a pill, which is what a square-ish control should read as.",
    value: "8px",
  },
  "--radius-panel": {
    kind: "static",
    group: "radius",
    description: "Cards, dialogs, menus, popovers, the player's own bar.",
    rationale:
      "12px — three 4px steps. Larger than a control's radius so a panel reads as the bigger object, and still on the same scale so the two corners look like one system.",
    value: "12px",
  },
  "--radius-pill": {
    kind: "static",
    group: "radius",
    description: "Round things: an icon-only button, an avatar, a status chip, a slider thumb.",
    rationale:
      "A large number rather than 50%, because 50% on a box that is not square produces an ellipse, and on a 44px-tall / 36px-wide control that is a visible bug. The maximum value is a pill at any size.",
    value: "9999px",
  },

  "--control-height-sm": {
    kind: "static",
    group: "control",
    description: "Dense chrome: toolbar icons, the player's own buttons, chips in a row.",
    rationale: "28px = 7 × 4px, holding a 16px icon with 6px above and below it.",
    value: "28px",
  },
  "--control-height-md": {
    kind: "static",
    group: "control",
    description: "The default control height: buttons, inputs, selects, menu rows.",
    rationale:
      "36px = 9 × 4px, holding a 20px icon with 8px above and below. It is the height the rest of the system is reasoned from — `--radius-control` and the padding scale are chosen against it.",
    value: "36px",
  },
  "--control-height-lg": {
    kind: "static",
    group: "control",
    description:
      "Touch-sized controls: the primary action on a library page, anything in a bottom sheet.",
    rationale:
      "44px = 11 × 4px, holding a 24px icon with 10px above and below. 44px is the minimum touch target WCAG 2.5.5 and every mobile platform guideline agree on, and it is the reason this is a token rather than a padding override.",
    value: "44px",
  },

  "--motion-fast": {
    kind: "static",
    group: "motion",
    description:
      "Hover, focus and press feedback — a colour or a 1px change that should feel immediate.",
    rationale:
      "100ms — about six frames at 60Hz. Below roughly 100ms a transition stops being read as motion and looks like a jump, so this is the floor of the perceptible range rather than a taste preference.",
    value: "100ms",
  },
  "--motion-normal": {
    kind: "static",
    group: "motion",
    description: "A panel, menu or dialog arriving or leaving, and a theme cross-fade.",
    rationale:
      "200ms — about twelve frames. Long enough for the eye to follow a 200–300px travel, short enough that an interface used hundreds of times a day does not feel like it is waiting for itself.",
    value: "200ms",
  },
} as const satisfies Record<string, TokenDefinition>;

/** Every token's name, which is also its CSS custom property name. */
export type TokenName = keyof typeof TOKENS;

/**
 * Every token name, in schema order — grouped the way the stylesheet prints them.
 *
 * `Object.keys` is the one place the key type has to be re-asserted: it returns
 * `string[]`, because the type system cannot know that a runtime enumeration
 * matched the literal keys. Confining that assertion here is what keeps every
 * other call site honest.
 */
export const TOKEN_NAMES = Object.keys(TOKENS) as TokenName[];

/** A complete set of resolved token values — what a theme *is*, as data. */
export type TokenValues = Record<TokenName, string>;

/** The value one token takes under a concrete theme. */
export function tokenValue(token: TokenDefinition, theme: ResolvedTheme): string {
  return token.kind === "static" ? token.value : theme === "dark" ? token.dark : token.light;
}

/**
 * Every token's value under one concrete theme.
 *
 * The reason this exists next to the stylesheet: an SSR pass, a canvas renderer,
 * a `<ThemeScope>` that scopes a subtree, or a test computing contrast all need the
 * values as data, and going through `getComputedStyle` for them would make those
 * consumers depend on a DOM that is not always there. The same values come out
 * either way, because both are derived from `TOKENS`.
 */
export function themeTokenValues(theme: ResolvedTheme): TokenValues {
  return Object.fromEntries(
    TOKEN_NAMES.map((name) => [name, tokenValue(TOKENS[name], theme)]),
  ) as TokenValues;
}
