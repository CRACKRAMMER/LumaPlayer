/**
 * What the player can do *right now*.
 *
 * Two other modules answer similar-sounding questions, and neither of them
 * answers this one:
 *
 *  - `media-core`'s `detectCapabilities` asks the *runtime* what codecs and
 *    containers it can decode. It is about formats, and it is a property of the
 *    browser or WebView.
 *  - `EngineCapabilities` (in `./engine`) states what an *engine* supports,
 *    constant for that engine's lifetime. `frameStep: "supported"` means the
 *    engine can step frames — for some media, eventually.
 *
 * This module is the third question: given that engine and the media actually
 * loaded, is this control usable? The difference is not pedantic. An engine
 * that steps frames cannot step a live stream. An engine that selects audio
 * tracks has nothing to select until a source with more than one is loaded. A
 * UI that reads `getCapabilities()` directly and enables its buttons gets all of
 * those cases wrong, and every component that does the derivation itself gets
 * them wrong *differently*.
 *
 * ## Why the three-valued levels are collapsed here and nowhere else
 *
 * `SupportLevel` is deliberately three-valued because "unknown" is a real
 * answer that must not become "no" — refusing to attempt a format the runtime
 * was vague about is the false negative the brief names. But a `disabled`
 * attribute is two-valued, so *someone* has to decide, and the decision is a
 * policy: **unknown means try it.** Attempting and failing produces an error
 * message; refusing to attempt produces a feature the user cannot reach with no
 * way to find out why. That policy lives in `supports()` below, so it is made
 * once and tested, rather than re-derived as `=== "supported"` at each call
 * site — which is what silently turns "unknown" into "no".
 */

import type { MediaTracks, SupportLevel } from "@luma/media-core";

import type { EngineCapabilities } from "./engine";
import { canSeek, isLive, type PlaybackState } from "./state";
import type { AbRepeat } from "./controller/ab-repeat";
import type { PlaybackQueue } from "./queue";

/**
 * Whether a feature should be offered, given what the engine said.
 *
 * `"unknown"` counts as available. See the module note: the cost of attempting
 * and failing is an error the user can read, and the cost of refusing is a
 * control that appears permanently broken on a runtime that would have coped.
 */
export function supports(level: SupportLevel): boolean {
  return level !== "unsupported";
}

/** Whether a feature is definitely offered, with no benefit of the doubt. */
export function definitelySupports(level: SupportLevel): boolean {
  return level === "supported";
}

/**
 * The controls a player should present for the current state.
 *
 * A record of independent flags rather than a state machine, and that is not a
 * contradiction of the rule in `./state`: the objection there is to describing
 * *one* condition — what playback is doing — with five flags that can disagree.
 * These describe five *different* questions, each with its own answer, and no
 * combination of them is incoherent.
 */
export interface PlayerCapabilities {
  /** For diagnostics: which engine answered. */
  readonly engineId: string;

  readonly canPlay: boolean;
  readonly canPause: boolean;
  /** Seeking, scrubbing and skipping are all gated on this. */
  readonly canSeek: boolean;
  /** Whether the item has an end, and so whether a timeline is meaningful. */
  readonly isLive: boolean;

  readonly canStepFrames: boolean;
  /** Whether stepping is frame-accurate, or a small time nudge. */
  readonly frameAccurate: SupportLevel;

  readonly canSelectAudioTrack: boolean;
  readonly canSelectSubtitleTrack: boolean;
  readonly canSelectQuality: boolean;
  readonly canCaptureFrame: boolean;

  readonly canEnterFullscreen: boolean;
  readonly canEnterPictureInPicture: boolean;

  /**
   * Whether a playback rate can be changed.
   *
   * A live stream cannot: the rate is set by the broadcaster, and the element
   * ignores it. Offering the control there is a menu that does nothing.
   */
  readonly canChangeRate: boolean;
  /** The range to offer, already narrowed to what the engine accepts. */
  readonly rateRange: { readonly min: number; readonly max: number };

  /** Whether there is anything to advance to or go back to. */
  readonly canGoNext: boolean;
  readonly canGoPrevious: boolean;

  /** Whether an A-B section is complete enough to loop. */
  readonly hasAbRepeatSection: boolean;
  /** Whether frame stepping makes sense at all, given the media. */
  readonly hasVideo: boolean;
}

export interface CapabilityInputs {
  readonly engine: EngineCapabilities;
  readonly state: PlaybackState;
  readonly tracks: MediaTracks;
  readonly queue: PlaybackQueue;
  readonly abRepeat: AbRepeat;
}

/**
 * Derive the controls for the current moment.
 *
 * Pure, so it is testable without an engine, and so a UI can compute it during
 * render without subscribing to anything.
 */
export function playerCapabilities(inputs: CapabilityInputs): PlayerCapabilities {
  const { engine, state, tracks, queue, abRepeat } = inputs;
  const loaded = state.status !== "idle" && state.status !== "error";
  const live = isLive(state);
  const hasVideo = tracks.video.length > 0;

  return {
    engineId: engine.id,

    // Play is offered whenever something is loaded, including after it ended —
    // pressing play on a finished item restarts it, which is what every
    // transport control does. It is not offered in `error`, where the action
    // that helps is "try again", a different button with different semantics.
    canPlay: loaded && state.status !== "playing",
    canPause: state.status === "playing" || state.status === "buffering",
    canSeek: canSeek(state),
    isLive: live,

    // A live stream has no frames to step through in a meaningful sense: there
    // is no paused position to advance from.
    canStepFrames: supports(engine.frameStep) && loaded && hasVideo && !live,
    frameAccurate: engine.frameAccurate,

    // Nothing to choose between until the tracks are actually known. A menu
    // built from an empty list is a menu that opens onto nothing.
    canSelectAudioTrack: supports(engine.audioTrackSelection) && tracks.audio.length > 0,
    canSelectSubtitleTrack: supports(engine.subtitleTrackSelection) && tracks.subtitle.length > 0,
    canSelectQuality: supports(engine.qualitySelection) && loaded,
    // A screenshot of a source still loading is a black frame; the engine
    // reports `not-ready`, and offering the button only to have it explain
    // itself is worse than not offering it.
    canCaptureFrame: supports(engine.screenshot) && hasVideo && isPastLoading(state),

    canEnterFullscreen: supports(engine.fullscreen) && hasVideo,
    canEnterPictureInPicture: supports(engine.pictureInPicture) && hasVideo,

    canChangeRate: loaded && !live,
    rateRange: engine.rateRange,

    canGoNext: queue.entries.length > 1,
    canGoPrevious: queue.entries.length > 1,

    hasAbRepeatSection: abRepeat.a !== undefined && abRepeat.b !== undefined,
    hasVideo,
  };
}

/**
 * Whether the picture is up.
 *
 * `loading` is the one state where media is chosen but nothing is decodable
 * yet, which is exactly the window in which a capture would produce black.
 */
function isPastLoading(state: PlaybackState): boolean {
  return state.status !== "loading" && state.status !== "idle" && state.status !== "error";
}

/**
 * A human-readable summary of what this engine cannot do.
 *
 * For the Diagnostics panel, and for the "why is this button missing?" question
 * a user asks exactly once per platform. Returns an empty list for an engine
 * with no gaps, so the caller renders nothing rather than an empty section.
 */
export function describeCapabilityGaps(engine: EngineCapabilities): readonly string[] {
  const gaps: string[] = [];
  if (!supports(engine.frameStep)) gaps.push("frame-by-frame stepping");
  if (!supports(engine.screenshot)) gaps.push("screenshots");
  if (!supports(engine.fullscreen)) gaps.push("fullscreen");
  if (!supports(engine.pictureInPicture)) gaps.push("picture-in-picture");
  if (!supports(engine.audioTrackSelection)) gaps.push("audio track selection");
  if (!supports(engine.subtitleTrackSelection)) gaps.push("subtitle track selection");
  if (!supports(engine.qualitySelection)) gaps.push("quality selection");
  if (!supports(engine.localFileAccess)) gaps.push("playing local files without a server");
  return gaps;
}
