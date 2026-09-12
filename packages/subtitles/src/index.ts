/**
 * `@luma/subtitles` — subtitle parsing, sanitisation, styling and timeline
 * lookup.
 *
 * The package is headless (no React, no DOM) and never produces HTML: cue text
 * is tokenised into a segment tree that the renderer walks. That is the whole
 * security model — there is no code path in this package through which markup
 * from a subtitle file can reach `innerHTML`.
 *
 * Reach for a subpath when only one concern is needed; the barrel exists for
 * callers that want the model and the entry point together:
 *
 *   `@luma/subtitles/format`         detection, decoding, `parseSubtitle`
 *   `@luma/subtitles/sanitize`       the tokeniser and the segment model
 *   `@luma/subtitles/cue`            the cue/document model and queries
 *   `@luma/subtitles/timeline`       per-frame lookup and dual subtitles
 *   `@luma/subtitles/style`          styles, presets, CSS custom properties
 *   `@luma/subtitles/parsers/*`      the individual parsers
 */

// The model: cue, document, and the segment tree they carry.
export {
  createCue,
  createDocument,
  cueAtTime,
  cueDuration,
  cueIsActiveAt,
  cueOverlapsRange,
  cuesInRange,
  documentDuration,
  hasRenderableCues,
  isBlankLine,
  renderableCues,
  splitSourceLines,
  styleFor,
  DEFAULT_SUBTITLE_LIMITS,
} from "./cue";
export type {
  Cue,
  CueInit,
  CuePosition,
  CueSource,
  KaraokeSyllable,
  SubtitleCueStyleSheet,
  SubtitleDocument,
  SubtitleLimits,
  SubtitleNote,
  SubtitleParseOptions,
  SubtitleParseWarning,
  SubtitleParseWarningCode,
  SubtitleRegion,
  SubtitleResolution,
  SubtitleSegment,
  SubtitleWarning,
} from "./cue";

// Sanitisation. Exported by name rather than wholesale because several helper
// names here (`isSafeColorValue`, `parseAssColor`) are implementation detail
// that only the parsers need.
export {
  collectKaraoke,
  decodeCharacterReferences,
  isSafeColorValue,
  parseAssColor,
  sanitizeSubtitleText,
  segmentsToPlainText,
  SEGMENT_TYPE_NAMES,
} from "./sanitize";
export type {
  SanitizeOptions,
  SanitizeWarning,
  SanitizeWarningCode,
  SanitizedSubtitleText,
  SubtitleDialect,
  SubtitleDirective,
} from "./sanitize";

// Parser modules are re-exported wholesale: they are leaf modules whose every
// export is meant to be reachable (`parseSrt`, `splitAssFields`, the timestamp
// readers), and their names are already prefixed by format so nothing collides.
export * from "./parsers/srt";
export * from "./parsers/vtt";
export * from "./parsers/ass";
export * from "./parsers/lrc";
export * from "./parsers/vtt-embedded";

// The entry point and detection.
export {
  decodeSubtitleBytes,
  detectByteOrderMark,
  detectSubtitleFormat,
  formatFromFilename,
  isSubtitleFilename,
  parseSubtitle,
  parseSubtitleBytes,
} from "./format";
export type {
  BomInfo,
  DecodeOptions,
  DecodeSubtitleResult,
  DecodedSubtitleText,
  ParsedSubtitle,
  ParseSubtitleOptions,
  SubtitleEncoding,
} from "./format";

// Timeline lookup.
export { CueTimeline, DualSubtitleTimeline } from "./timeline";
export type {
  CueTimelineChange,
  CueTimelineEvents,
  CueTimelineOptions,
  DualSubtitleEvents,
  DualSubtitleOptions,
  DualSubtitleState,
  DualSubtitleStateWithChange,
  SubtitleLine,
  SubtitleLineRole,
} from "./timeline";

// Styling.
export {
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
export type {
  ResolveSubtitleStyleInput,
  SubtitleAlignment,
  SubtitleBackgroundStyle,
  SubtitleOutlineStyle,
  SubtitlePositionStyle,
  SubtitleShadowStyle,
  SubtitleStyle,
  SubtitleStyleDefinition,
  SubtitleStyleOverrides,
  SubtitleStylePatch,
  SubtitleStylePreset,
  SubtitleStylePresetId,
  SubtitleTextTransform,
} from "./style";
