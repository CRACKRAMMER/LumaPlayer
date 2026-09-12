/*
 * The data a subtitle picker renders: track options, preset options, and the
 * labels that describe a selection.
 *
 * Kept out of the component for one reason that matters: every rule here is
 * testable without a DOM, and the rules are where the bugs are. "Which tracks
 * can be selected", "what does this track call itself", "what does −1.20s read
 * as" are questions with right answers, and a component that answered them
 * inline would need a render to test each one.
 *
 * The media metadata these labels are built from is untrusted (§ 66): a track's
 * `label` comes from a container a stranger produced. Nothing here does
 * anything with it except pass it to React as a string, which escapes it. The
 * `language` code gets one extra check, because it also becomes an attribute.
 */

import { languageName, truncate } from "@luma/shared";
import { SUBTITLE_STYLE_PRESETS } from "@luma/subtitles";

import type { MediaTracks, SubtitleTrack } from "@luma/media-core";
import type { SubtitleStylePreset } from "@luma/subtitles";

/**
 * Longest track label the menu will render.
 *
 * A container can carry a label of any length, and one muxing tool's habit of
 * writing an entire release name into it would otherwise push the rest of every
 * menu row off screen. Truncation happens here rather than with CSS so the
 * accessible name is the same string a sighted user sees.
 */
const MAX_TRACK_LABEL_LENGTH = 80;

/** A subtitle track, as a menu row. */
export interface SubtitleTrackOption {
  readonly id: string;
  /** Ready to render. Never empty. */
  readonly label: string;
  /** Extra context, e.g. why the row cannot be selected. */
  readonly description?: string;
  /** Normalised language name, when the track declared a code we recognise. */
  readonly language?: string;
  readonly isForced: boolean;
  readonly isExternal: boolean;
  readonly isNative: boolean;
  readonly isDefault: boolean;
  /** True for image-based formats (PGS, VobSub), which need OCR to render. */
  readonly isBitmap: boolean;
  /**
   * Whether the row can be chosen.
   *
   * False for bitmap tracks. They are listed rather than hidden because an
   * empty subtitle menu is the worst possible answer to "why are there no
   * subtitles" — the user needs to see that the track exists and that this
   * player cannot draw it, which is exactly what `description` says. Dimming a
   * row with a visible reason is the honest version of not supporting it.
   */
  readonly selectable: boolean;
}

/**
 * Every subtitle track in a media item, as menu rows.
 *
 * The order is the container's own (by `index`), because that is the order the
 * user sees in every other tool and re-sorting by language would make the same
 * file's menu differ between players.
 */
export function subtitleTrackOptions(tracks: MediaTracks): readonly SubtitleTrackOption[] {
  return [...tracks.subtitle]
    .sort((a, b) => a.index - b.index)
    .map((track) => subtitleTrackOption(track));
}

/** One track as a menu row. */
export function subtitleTrackOption(track: SubtitleTrack): SubtitleTrackOption {
  const language = languageName(track.language);
  return {
    id: track.id,
    label: trackLabel(track, language),
    ...(track.isBitmap ? { description: BITMAP_TRACK_REASON } : {}),
    ...(language === undefined ? {} : { language }),
    isForced: track.isForced,
    isExternal: track.delivery === "external",
    isNative: track.delivery === "native",
    isDefault: track.isDefault,
    isBitmap: track.isBitmap,
    selectable: !track.isBitmap,
  };
}

/**
 * Why a bitmap track cannot be shown.
 *
 * The same wording exists in the subtitle and OCR settings, so a user who
 * looks for the feature finds it explained the same way in both places.
 */
export const BITMAP_TRACK_REASON =
  "Image-based subtitles (PGS, VobSub) have to be converted with OCR before they can be shown. They are listed here so you know the track exists.";

/**
 * What a track calls itself.
 *
 * Three sources, in the order of how much the user can act on them: the
 * container's own label (a muxer's "Signs & Songs" is more useful than
 * "English"), then the language code expanded to a name, then the position. The
 * fallback is positional rather than empty because an unnamed track still has
 * to be distinguishable from the other unnamed tracks next to it.
 */
function trackLabel(track: SubtitleTrack, language: string | undefined): string {
  const raw = track.label?.trim();
  if (raw !== undefined && raw !== "") return truncate(raw, MAX_TRACK_LABEL_LENGTH);
  if (language !== undefined) return language;
  return `Subtitle track ${track.index + 1}`;
}

/**
 * The label for a selection: the chosen track, or "Off".
 *
 * Takes the *option list* rather than the raw tracks so the trigger and the
 * menu can never disagree about what a track is called — a trigger reading
 * "English" over a body reading "English (SDH)" is the kind of inconsistency
 * that comes from formatting the same thing in two places.
 */
export function describeSubtitleSelection(
  options: readonly SubtitleTrackOption[],
  id: string | null,
): string {
  if (id === null) return "Off";
  return options.find((option) => option.id === id)?.label ?? "Unavailable";
}

/** A subtitle style preset, as a menu row. */
export interface SubtitlePresetOption {
  readonly id: SubtitleStylePreset["id"];
  readonly name: string;
  readonly description: string;
}

/**
 * The presets a layer's style menu offers.
 *
 * Returned as a fresh array of the fields the UI needs rather than the raw
 * `SUBTITLE_STYLE_PRESETS`, so the menu cannot accidentally render a preset's
 * internal `patch` and so the list has one shape to test against.
 */
export function subtitlePresetOptions(): readonly SubtitlePresetOption[] {
  return SUBTITLE_STYLE_PRESETS.map((preset) => ({
    id: preset.id,
    name: preset.name,
    description: preset.description,
  }));
}

/**
 * A delay, as the sync control prints it.
 *
 * Signed and unit-bearing: an unsigned "0.4" next to a subtitle offset is
 * ambiguous about both direction and unit, and getting the direction wrong
 * sends the user two steps the wrong way before they notice. Values under a
 * second stay in milliseconds because that is the granularity the control
 * moves in; above that, seconds read better.
 */
export function formatSubtitleDelay(milliseconds: number): string {
  const rounded = Math.round(milliseconds);
  if (rounded === 0) return "No delay";
  // U+2212 MINUS SIGN, not a hyphen: it aligns with the digits at the same
  // height, which matters in a control the user reads while watching video.
  const sign = rounded < 0 ? "−" : "+";
  const magnitude = Math.abs(rounded);
  if (magnitude < 1000) return `${sign}${magnitude} ms`;
  return `${sign}${(magnitude / 1000).toFixed(2)} s`;
}

/**
 * Whether a media item offers anything for the secondary slot to show.
 *
 * A dual-subtitle UI hides the second language's controls when the file has
 * one subtitle track: offering to show a second language that does not exist
 * produces a menu the user can only make empty choices in.
 */
export function canShowSecondarySubtitles(tracks: MediaTracks): boolean {
  return tracks.subtitle.filter((track) => !track.isBitmap).length >= 2;
}
