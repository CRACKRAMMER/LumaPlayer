/*
 * The subtitle overlay: two independent render layers over the video box.
 *
 * ## The shape of the thing
 *
 * § 21 requires two subtitle tracks shown at once with independent size,
 * position and styling, and says it is not a matter of joining two strings.
 * The structure here is the answer to that: `primary` and `secondary` are two
 * separate `SubtitleLayer` render roots, each with its own cue set, its own
 * delay, its own resolved style and its own place in the box. Nothing is
 * shared between them except the container they are positioned in, so changing
 * one layer's font size cannot move the other's text — the failure mode a
 * "concatenate the strings and style the result" implementation has and cannot
 * fix.
 *
 * The layering itself is not reimplemented: `DualSubtitleTimeline` from
 * `@luma/subtitles` owns the two cue timelines, the per-side delays and the
 * style resolution, and this component renders what it reports. The one thing
 * this file decides is *where* each layer sits and which DOM subtree paints it.
 *
 * ## What is trusted, and what is not
 *
 * Cue text is untrusted and never becomes markup — see
 * `src/subtitles/subtitle-text.tsx` for the renderer and
 * `src/lib/subtitle-safety.ts` for the threat model and the reasoning behind
 * each guard.
 *
 * The style this file applies is not a string from the file either. Every value
 * comes from one of three places, all of them structured:
 *   - a custom property `@luma/subtitles` computed from a validated
 *     `SubtitleStyle` (`toCssVariables`),
 *   - a flex direction chosen from a closed set by `subtitlePlacementStyle`,
 *   - a literal in this file.
 * Nothing a subtitle file wrote is interpolated into a `style` attribute, a
 * class name, an element name, a URL or an event handler.
 *
 * ## Re-rendering, and why a memo boundary is here
 *
 * § 70 forbids re-rendering the world at display rate, and a subtitle overlay
 * is the component most tempted to do it: it is handed a new `currentTime`
 * sixty times a second while nothing about the picture changes. Both layers are
 * memoised on a comparison of what they actually paint — the cue identities and
 * the custom properties — so a playhead moving *within* one cue costs a
 * comparator call and no reconciliation at all. That comparison lives in
 * `sameLayer`, and it is the only reason this component does not repaint a line
 * of text 60 times a second for three seconds.
 */

import { memo, useMemo } from "react";

import { DualSubtitleTimeline } from "@luma/subtitles";

import { cn } from "@luma/ui";

import { signatureOf } from "../hooks/use-stable-value";
import {
  DEFAULT_SUBTITLE_LAYER_SETTINGS,
  subtitleLayerOverrides,
  type DualSubtitleSettings,
} from "../lib/subtitle-layers";
import { subtitlePlacement, subtitlePlacementStyle } from "../lib/subtitle-safety";
import { SubtitleText } from "./subtitle-text";

import type { ComponentProps } from "react";
import type { Cue, SubtitleStylePatch, SubtitleLine, SubtitleStyle } from "@luma/subtitles";
import type { SubtitleLayerId } from "../lib/subtitle-layers";

/** Which cues each slot has loaded. An absent slot is an empty one. */
export interface SubtitleCueSource {
  readonly primary: readonly Cue[];
  readonly secondary?: readonly Cue[];
}

/** Shared instance: an empty cue list must not allocate per render. */
const EMPTY_CUES: readonly Cue[] = Object.freeze([]);

export interface SubtitleOverlayProps extends Omit<ComponentProps<"div">, "children"> {
  /** The cues each slot shows. Empty arrays are fine and render nothing. */
  readonly cues: SubtitleCueSource;
  /**
   * The user's per-layer settings. Omitted uses the defaults: primary on,
   * secondary off, no delay, and no style overrides — which leaves a file's own
   * typesetting intact.
   */
  readonly settings?: DualSubtitleSettings;
  /**
   * The playhead in seconds.
   *
   * A number rather than a context or a controller, so the overlay is a pure
   * function of what it is showing — renderable in a test, in a story, or next
   * to a `<video>` that is not a Luma player at all. The caller decides how
   * often this changes; the coalesced `time-update` event is the intended
   * source (§ 70), not a raw animation-frame loop.
   */
  readonly currentTime: number;
  /** Document-level style fallback from the subtitle file, e.g. an ASS `Style:` line. */
  readonly documentStyle?: SubtitleStylePatch;
  /** Document-level style scoped specifically to the primary subtitle track. */
  readonly primaryDocumentStyle?: SubtitleStylePatch;
  /** Document-level style scoped specifically to the secondary subtitle track. */
  readonly secondaryDocumentStyle?: SubtitleStylePatch;
  /**
   * Whether to show ASS/SSA `Comment:` lines. Off by default: they are part of
   * what the file says, but they are not dialogue.
   */
  readonly includeComments?: boolean;
  /**
   * Whether the overlay is the only source of cue text for assistive
   * technology.
   *
   * Defaults to `false`, which marks the overlay `aria-hidden`. That is right
   * for the common case: the primary track is also handed to the engine as a
   * native text track, so a screen reader that read this too would read every
   * line of dialogue twice, out of order, over the top of the audio. Set it to
   * `true` when the engine cannot render the track (an external file the
   * platform will not take), and the primary layer becomes a polite live
   * region — the standard pattern for captions, because it announces each line
   * once as it appears rather than re-reading the whole block.
   */
  readonly announce?: boolean;
}

export function SubtitleOverlay({
  cues,
  settings = DEFAULT_SUBTITLE_LAYER_SETTINGS,
  currentTime,
  documentStyle,
  primaryDocumentStyle,
  secondaryDocumentStyle,
  includeComments = false,
  announce = false,
  className,
  ...rest
}: SubtitleOverlayProps) {
  const { primary, secondary } = settings;

  const primaryCues = primary.enabled ? cues.primary : EMPTY_CUES;
  const secondaryCues = secondary.enabled ? (cues.secondary ?? EMPTY_CUES) : EMPTY_CUES;
  const resolvedPrimaryDoc = primaryDocumentStyle ?? documentStyle;
  const resolvedSecondaryDoc = secondaryDocumentStyle ?? (primaryDocumentStyle === undefined ? documentStyle : undefined);

  const primaryOverrides = useMemo(() => subtitleLayerOverrides(primary), [primary]);
  const secondaryOverrides = useMemo(() => subtitleLayerOverrides(secondary), [secondary]);

  // Serialize only the small style objects, never the cue arrays (which can hold
  // thousands of cues and are already passed as stable array references).
  const styleSignature = signatureOf(
    primaryOverrides,
    secondaryOverrides,
    resolvedPrimaryDoc ?? null,
    resolvedSecondaryDoc ?? null,
  );

  const timeline = useMemo(
    () =>
      new DualSubtitleTimeline({
        primary: primaryCues,
        secondary: secondaryCues,
        primaryDelay: primary.delayMs,
        secondaryDelay: secondary.delayMs,
        primaryStyle: primaryOverrides,
        secondaryStyle: secondaryOverrides,
        ...(resolvedPrimaryDoc === undefined ? {} : { primaryDocumentStyle: resolvedPrimaryDoc }),
        ...(resolvedSecondaryDoc === undefined ? {} : { secondaryDocumentStyle: resolvedSecondaryDoc }),
        includeComments,
      }),
    // `styleSignature` tracks deep equality of style overrides & document styles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [primaryCues, secondaryCues, primary.delayMs, secondary.delayMs, styleSignature, includeComments],
  );

  // `at()` and not `update()`: `at` answers without dispatching, which is what
  // a value computed during render must do. `update` would emit on the
  // timeline's emitter from inside the render phase, and a React render that
  // React later discards would have told every listener about a change that
  // never reached the screen.
  const state = useMemo(() => timeline.at(currentTime), [timeline, currentTime]);

  if (!primary.enabled && !secondary.enabled) return null;

  return (
    <div
      {...rest}
      data-slot="subtitle-overlay"
      aria-hidden={announce ? undefined : true}
      // `container-type: size` is load-bearing, not decoration. Subtitle font
      // sizes are emitted by `@luma/subtitles` in `cqh` — a percentage of this
      // box's height — so that a 480p window and a 4K fullscreen show the same
      // composition. Without a size container the `cqh` unit resolves against
      // the viewport, and every subtitle comes out the wrong size by whatever
      // the ratio between the video box and the window happens to be.
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden [container-type:size]",
        className,
      )}
    >
      {primary.enabled && (
        <SubtitleLayer id="primary" line={state.primary} announce={announce} keyPrefix="p" />
      )}
      {secondary.enabled && (
        <SubtitleLayer id="secondary" line={state.secondary} announce={false} keyPrefix="s" />
      )}
    </div>
  );
}

interface SubtitleLayerProps {
  readonly id: SubtitleLayerId;
  readonly line: SubtitleLine;
  readonly announce: boolean;
  readonly keyPrefix: string;
}

function SubtitleLayerView({ id, line, announce, keyPrefix }: SubtitleLayerProps) {
  const style: SubtitleStyle = line.style;
  const placement = subtitlePlacementStyle(
    subtitlePlacement(style.position.alignment),
    style.position.verticalOffset,
  );

  if (line.cues.length === 0) return null;

  return (
    <div
      data-slot="subtitle-layer"
      data-layer={id}
      className="absolute inset-0 flex"
      style={{
        // The custom properties `toCssVariables` produced. React passes keys
        // beginning with `--` straight through to the element's style
        // declaration, which is how the headless package hands styling to the
        // React layer without either one depending on the other.
        ...line.cssVariables,
        justifyContent: placement.justifyContent,
        alignItems: placement.alignItems,
        // The vertical offset is applied here rather than through the
        // `--luma-subtitle-vertical-offset` custom property, for two reasons:
        // which *edge* it measures from (top or bottom) is a flex decision the
        // package's property set does not express, and the value is clamped by
        // `subtitlePlacementStyle` so a hand-edited setting cannot push the
        // subtitle off screen. The property is still emitted and still
        // available to a stylesheet.
        ...(placement.vertical === "top"
          ? { paddingBlockStart: placement.paddingBlockStart }
          : { paddingBlockEnd: placement.paddingBlockEnd }),
      }}
    >
      <div
        data-slot="subtitle-layer-stack"
        className="flex flex-col gap-[0.15em] [max-width:var(--luma-subtitle-max-width)]"
      >
        {line.cues.map((cue) => (
          <p
            key={`${keyPrefix}:${cue.id}`}
            data-slot="subtitle-line"
            data-cue-id={cue.id}
            role={announce ? "status" : undefined}
            aria-live={announce ? "polite" : undefined}
            className={SUBTITLE_LINE_CLASSES}
          >
            <SubtitleText segments={cue.segments} keyPrefix={`${keyPrefix}:${cue.id}`} />
          </p>
        ))}
      </div>
    </div>
  );
}

/**
 * The declarations a subtitle line paints itself with.
 *
 * Arbitrary properties reading the custom properties set on the layer above.
 * Written as `[property:var(--x)]` rather than through a Tailwind namespace
 * shorthand because `--luma-subtitle-*` is not a registered namespace — the
 * design system bridges `--color-*` and `--radius-*` and nothing else — and an
 * arbitrary property needs no registration to compile.
 *
 * The inheritance chain is deliberate: `container-type: size` on the overlay,
 * the custom properties on the layer, the typography on the line. A line
 * therefore inherits from its own layer and from nowhere else, which is what
 * makes the two layers independent.
 */
const SUBTITLE_LINE_CLASSES = cn(
  "m-0 block",
  "[font-family:var(--luma-subtitle-font-family)]",
  "[font-size:var(--luma-subtitle-font-size)]",
  "[font-weight:var(--luma-subtitle-font-weight)]",
  "[font-style:var(--luma-subtitle-font-style)]",
  "[text-decoration:var(--luma-subtitle-text-decoration)]",
  "[line-height:var(--luma-subtitle-line-height)]",
  "[letter-spacing:var(--luma-subtitle-letter-spacing)]",
  "[text-transform:var(--luma-subtitle-text-transform)]",
  "[text-align:var(--luma-subtitle-text-align)]",
  "[text-shadow:var(--luma-subtitle-text-shadow)]",
  "[color:var(--luma-subtitle-color)]",
  "[opacity:var(--luma-subtitle-opacity)]",
  "[background-color:var(--luma-subtitle-background-color)]",
  "[padding:var(--luma-subtitle-background-padding)]",
  "[border-radius:var(--luma-subtitle-background-radius)]",
  // Wrap long dialogue rather than letting it run out of the box, and keep the
  // browser from breaking a word in the middle of a CJK line it does not
  // understand.
  "break-words whitespace-pre-wrap",
);

/**
 * Whether two layers paint the same thing.
 *
 * The comparison is over what the layer *renders*, not over the props: `line`
 * is rebuilt by `DualSubtitleTimeline.at()` on every call, and `cssVariables`
 * with it, so identity comparison would never once be true. Comparing the
 * variables key by key is a couple of dozen string comparisons against a
 * reconciliation of the whole subtree — and, more to the point, against
 * replacing the text node, which is what would otherwise happen 60 times a
 * second while the user watches a line that is not moving.
 */
export function sameSubtitleLayer(previous: SubtitleLayerProps, next: SubtitleLayerProps): boolean {
  return (
    previous.id === next.id &&
    previous.announce === next.announce &&
    previous.keyPrefix === next.keyPrefix &&
    sameCues(previous.line.cues, next.line.cues) &&
    sameVariables(previous.line.cssVariables, next.line.cssVariables)
  );
}

function sameCues(a: readonly Cue[], b: readonly Cue[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function sameVariables(
  a: Readonly<Record<string, string | number>>,
  b: Readonly<Record<string, string | number>>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * The memoised layer.
 *
 * `memo` with this comparator rather than the default shallow one, because
 * every prop `DualSubtitleTimeline.at()` produces is a fresh object: a shallow
 * comparison would find all four unequal on every render and the memo would do
 * nothing but add a function call. `sameLayer` compares what is painted.
 */
const SubtitleLayer = memo(SubtitleLayerView, sameSubtitleLayer);
