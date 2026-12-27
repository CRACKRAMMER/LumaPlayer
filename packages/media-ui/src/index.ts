/**
 * `@luma/media-ui` — media-aware components, and the models behind them.
 *
 * Everything here knows what a timeline is, what a subtitle layer is and what a
 * playback state is. None of it knows what Luma is: no storage, no routes, no
 * library database, and above all no Tauri. `@luma/ui` is the design system and
 * is liftable into an unrelated project; this package is the layer above it,
 * which is why the architecture tests let it see `@luma/player-core` and
 * `@luma/media-core` and refuse it `@luma/platform` or `react-router-dom`.
 *
 * ## Using it
 *
 * ```ts
 * import "@luma/media-ui/styles.css";        // once, in the app entry
 * import { PlayerRoot, MediaTimeline } from "@luma/media-ui";
 * ```
 *
 * The stylesheet is not optional and no component imports its own, for the same
 * reason as `@luma/ui`: a component that imported its own CSS would make styles
 * arrive in whatever order the bundler walked the module graph.
 *
 * ## Why subpaths exist alongside this barrel
 *
 * Every family is reachable from its own subpath — `@luma/media-ui/player/root`,
 * `@luma/media-ui/timeline`, `@luma/media-ui/subtitles/overlay` — and the barrel
 * re-exports the whole set. The subpaths are the *supported* entry points for an
 * application that cares about its bundle: a player surface is the heaviest
 * thing in this package, and an app that renders only a library grid should not
 * pull the player's module graph into its initial chunk. The barrel is for
 * tests, the showcase, and consumers who do not care.
 *
 * ## The two layers, and why the barrel carries both
 *
 * The `*-model` modules — `menu-model`, `library-model`, `subtitle-menu-model`,
 * `subtitle-layers`, `subtitle-safety`, `transport`, `scrub`, `keyboard` — are
 * pure functions over `player-core` state: no React, no DOM, no JSX. They are
 * exported because they are the *reason* the components are small, and a
 * consumer with a different visual design should be able to reuse the decision
 * (which quality option is selected, where a subtitle layer sits, whether a
 * transport state can advance) without reusing the markup. A component and its
 * model are two things, and hiding the model would make this package a set of
 * pictures rather than a toolkit.
 *
 * ## What is not here
 *
 * `src/testing/fake-engine.ts` — `FakeEngine`, `testSource`, `DEFAULT_CAPABILITIES`
 * — is deliberately absent from the barrel and reachable only as
 * `@luma/media-ui/testing`. It is a real, supported entry point: the showcase
 * needs a player it can demonstrate without a file on disk, and an app's
 * component tests need an engine that is not a real codec. But a barrel that
 * re-exported it would put a test double in the production module graph of every
 * consumer, and a `FakeEngine` in a shipped bundle is a bug that is very hard to
 * see.
 *
 * The React harness beside it — `createTestPlayer`, `renderInPlayer` — is *not*
 * exported anywhere, and the reason is in `package.json` rather than in taste:
 * it renders with `@testing-library/react`, which this package lists as a
 * devDependency. An entry point that needs a devDependency is one that breaks the
 * moment it is installed rather than developed against, so the harness stays
 * internal and an app that wants it writes its own six lines of `render`.
 */

// --- the controller, and the state read out of it ---
//
// `PlayerControllerProvider` is how a component gets a controller without prop
// drilling, and the `usePlayer*` hooks are how it reads one. Each hook subscribes
// to the slice it names rather than to the whole snapshot, which is what keeps a
// position tick from re-rendering the volume slider.
export { PlayerControllerContext, PlayerControllerProvider, usePlayerController, usePlayerControllerMaybe } from "./hooks/use-player-controller";
export type { PlayerControllerProviderProps } from "./hooks/use-player-controller";
export {
  usePlayerAbRepeat,
  usePlayerBuffered,
  usePlayerCapabilities,
  usePlayerQueue,
  usePlayerState,
  usePlayerStatus,
  usePlayerTracks,
  usePlayerVolume,
  useTransportState,
} from "./hooks/use-player-values";
export type { AbRepeat, PlayerVolume, TransportState } from "./hooks/use-player-values";
export { useCurrentTime } from "./hooks/use-current-time";
export { useStableValue, signatureOf } from "./hooks/use-stable-value";

// --- the player chrome ---
export { PlayerRoot } from "./player/player-root";
export type { PlayerControlsRenderContext, PlayerRootProps } from "./player/player-root";
export { PlayerViewport } from "./player/player-viewport";
export type { PlayerViewportLabels, PlayerViewportProps } from "./player/player-viewport";
export { PlayerControls } from "./player/player-controls";
export type { PlayerControlLabels, PlayerControlsProps } from "./player/player-controls";
export {
  CAPTURE_FAILED_MESSAGE,
  FullscreenButton,
  MuteButton,
  NextButton,
  PageFullscreenButton,
  PictureInPictureButton,
  PlayPauseButton,
  PreviousButton,
  ScreenshotButton,
  SeekButton,
  Spinner,
  StopButton,
  TransportButton,
} from "./player/buttons";
export type {
  FullscreenButtonProps,
  LabeledTransportButtonProps,
  MuteButtonProps,
  PageFullscreenButtonProps,
  PictureInPictureButtonProps,
  PlayPauseButtonProps,
  ScreenshotButtonProps,
  SeekButtonProps,
  TransportButtonProps,
} from "./player/buttons";
export { VOLUME_SLIDER_STEP, VolumeControl } from "./player/volume-control";
export type { VolumeControlProps } from "./player/volume-control";

// --- fullscreen, picture-in-picture, idle hiding and the keyboard ---
//
// These are hooks rather than props because each one owns an *external* state the
// DOM does not tell React about: whether the element is fullscreen, whether the
// OS took a PiP window, whether the pointer has been still for three seconds.
export { useFullscreen } from "./hooks/use-fullscreen";
export type { FullscreenController } from "./hooks/use-fullscreen";
export { usePictureInPicture } from "./hooks/use-picture-in-picture";
export type { PictureInPictureController } from "./hooks/use-picture-in-picture";
export { IDLE_HIDE_DELAY_MS, useIdleVisibility } from "./hooks/use-idle-visibility";
export type { IdleVisibility, IdleVisibilityOptions } from "./hooks/use-idle-visibility";
export { usePlayerKeyboard } from "./hooks/use-player-keyboard";
export type { PlayerKeyboardOptions } from "./hooks/use-player-keyboard";

// --- the timeline ---
export { MediaTimeline } from "./timeline/media-timeline";
export type { MediaTimelineProps, TimelineTimeMode } from "./timeline/media-timeline";
export { TimelineTrack } from "./timeline/timeline-track";
export type { TimelineTrackProps } from "./timeline/timeline-track";
export { TimelineScrubber } from "./timeline/timeline-scrubber";
export type { TimelineScrubberProps } from "./timeline/timeline-scrubber";
export { TimeDisplay } from "./timeline/time-display";
export type { TimeDisplayProps } from "./timeline/time-display";
export { useTimelineScrub } from "./hooks/use-timeline-scrub";
export type { TimelineScrubController } from "./hooks/use-timeline-scrub";

// --- subtitles, dual-layer ---
//
// The two layers are independent by construction: each has its own size,
// alignment, vertical offset and delay, and `subtitle-layers.ts` holds the pair
// as two settings objects rather than as a style and an override. § the brief's
// rule that the two must not be one concatenated string is why every function
// here takes a `SubtitleLayerId` and why `resolveLayerStyle` exists instead of a
// `style` prop.
export { SubtitleOverlay, sameSubtitleLayer } from "./subtitles/subtitle-overlay";
export type { SubtitleCueSource, SubtitleOverlayProps } from "./subtitles/subtitle-overlay";
export { SubtitleText } from "./subtitles/subtitle-text";
export type { SubtitleTextProps } from "./subtitles/subtitle-text";
export { SubtitleMenu } from "./subtitles/subtitle-menu";
export type { SubtitleMenuProps, SubtitleSelection } from "./subtitles/subtitle-menu";
export { SUBTITLE_OFF_VALUE, SubtitleLayerControls } from "./subtitles/subtitle-layer-controls";
export type {
  SubtitleColorLabels,
  SubtitleLayerControlsLabels,
  SubtitleLayerControlsProps,
} from "./subtitles/subtitle-layer-controls";
export {
  DEFAULT_SUBTITLE_LAYER_SETTINGS,
  SUBTITLE_DELAY_RANGE_MS,
  SUBTITLE_DELAY_STEP_MS,
  SUBTITLE_LAYER_IDS,
  SUBTITLE_LAYER_LIMITS,
  applyLayerPreset,
  clampSubtitleDelay,
  nudgeSubtitleDelay,
  patchLayerSettings,
  resetLayerSettings,
  resolveLayerStyle,
  setLayerAlignment,
  setLayerDelay,
  setLayerVerticalOffset,
  subtitleLayerBase,
  subtitleLayerLabel,
  subtitleLayerOverrides,
} from "./lib/subtitle-layers";
export type {
  DualSubtitleSettings,
  SubtitleLayerId,
  SubtitleLayerSettings,
} from "./lib/subtitle-layers";
export {
  BITMAP_TRACK_REASON,
  canShowSecondarySubtitles,
  describeSubtitleSelection,
  formatSubtitleDelay,
  subtitlePresetOptions,
  subtitleTrackOption,
  subtitleTrackOptions,
} from "./lib/subtitle-menu-model";
export type { SubtitlePresetOption, SubtitleTrackOption } from "./lib/subtitle-menu-model";
export {
  SUBTITLE_VERTICAL_OFFSET_MAX,
  SUBTITLE_VERTICAL_OFFSET_MIN,
  safeSubtitleColor,
  safeSubtitleFontFamily,
  safeSubtitleLanguage,
  subtitlePlacement,
  subtitlePlacementStyle,
} from "./lib/subtitle-safety";
export type {
  SubtitleHorizontal,
  SubtitlePlacement,
  SubtitlePlacementStyle,
  SubtitleVertical,
} from "./lib/subtitle-safety";

// --- the track and quality menus ---
export {
  AUDIO_DEFAULT_VALUE,
  AudioTrackMenu,
} from "./menus/audio-track-menu";
export type { AudioTrackMenuLabels, AudioTrackMenuProps } from "./menus/audio-track-menu";
export { ChapterMenu, OUTSIDE_CHAPTERS_LABEL } from "./menus/chapter-menu";
export type { ChapterMenuLabels, ChapterMenuProps } from "./menus/chapter-menu";
export { PlaybackRateMenu } from "./menus/playback-rate-menu";
export type { PlaybackRateMenuLabels, PlaybackRateMenuProps } from "./menus/playback-rate-menu";
export { NO_QUALITY_OPTIONS_LABEL, QualityMenu } from "./menus/quality-menu";
export type { QualityMenuLabels, QualityMenuProps } from "./menus/quality-menu";
export {
  audioTrackOptions,
  chapterOptions,
  currentChapterIndex,
  formatChapterRange,
  formatRate,
  nearestPlaybackRate,
  playbackRateOptions,
  qualityOptions,
} from "./lib/menu-model";
export type {
  AudioTrackOption,
  ChapterOption,
  PlaybackRateOption,
  QualityOption,
} from "./lib/menu-model";

// --- the library surface ---
//
// `library-model.ts` is where the decisions live — what a poster's subtitle
// reads, whether an item offers a resume affordance, how a flat item list becomes
// rows — and the four components are the rendering of them. They take a
// `LibraryItemView`, not a database row, which is what keeps this half free of
// `@luma/library-core`.
export { LibraryView } from "./library/library-view";
export type { LibraryViewProps } from "./library/library-view";
export { DEFAULT_GRID_ROW_HEIGHT, LibraryGrid } from "./library/library-grid";
export type { LibraryGridProps } from "./library/library-grid";
export { LIBRARY_ROW_HEIGHT, LibraryListRow } from "./library/list-row";
export type { LibraryListRowProps } from "./library/list-row";
export { ArtworkPlaceholder, ItemActionShell, PosterCard } from "./library/poster-card";
export type { ItemActionShellProps, PosterCardProps } from "./library/poster-card";
export { LibraryDetailHeader } from "./library/detail-header";
export type { LibraryDetailHeaderProps } from "./library/detail-header";
export {
  DEFAULT_GRID_COLUMNS,
  containerLabel,
  itemMetaLabel,
  itemSubtitle,
  libraryItemView,
  libraryState,
  resumeLabel,
  rowsOf,
} from "./lib/library-model";
export type {
  LibraryFactsInput,
  LibraryItemInput,
  LibraryItemKindView,
  LibraryItemView,
  LibraryLoadState,
  LibraryPresentation,
  LibraryRow,
  ResumeAffordance,
} from "./lib/library-model";

// --- music mode ---
export { AlbumArt, safeArtworkUrl } from "./music/album-art";
export {
  PLAYER_SPLIT_COLLAPSE_THRESHOLD,
  PLAYER_SPLIT_DEFAULT,
  PLAYER_SPLIT_MAX,
  PLAYER_SPLIT_MIN,
  PlayerLayout,
} from "./player/player-layout";
export type { PlayerLayoutProps } from "./player/player-layout";
export type { AlbumArtProps, AlbumArtSize } from "./music/album-art";
export { NowPlaying, UNTITLED_TRACK, describeTrack } from "./music/now-playing";
export type { NowPlayingProps, TrackDescription } from "./music/now-playing";
export { QueueView } from "./music/queue-view";
export type { QueueEntryView, QueueViewProps } from "./music/queue-view";
export { AudioPlayerBar } from "./audio/audio-player-bar";
export type { AudioPlayerBarProps } from "./audio/audio-player-bar";

// --- pure helpers over player-core's state ---
export {
  canAdvance,
  canRetreat,
  canStop,
  canTogglePlay,
  isBusy,
  isErrorRetryable,
  isPlayIntent,
  playbackError,
} from "./lib/transport";
export {
  NO_SCRUB,
  SEEK_SETTLE_TOLERANCE_SECONDS,
  commitPosition,
  displayedPosition,
  isActive,
  isScrubbing,
  isSettling,
  previewPosition,
  settleScrub,
} from "./lib/scrub";
export type { TimelineScrub } from "./lib/scrub";
export {
  SEEK_STEP_LARGE_SECONDS,
  SEEK_STEP_SECONDS,
  VOLUME_STEP,
  allowsKeyRepeat,
  isTextEntry,
  ownsKeyHandling,
  resolvePlayerCommand,
} from "./lib/keyboard";
export type { PlayerCommand, PlayerKeyInput } from "./lib/keyboard";
export {
  clamp01,
  fractionFromPointer,
  rangeStyle,
  timelineFraction,
  timelinePosition,
  timelineStep,
  toPercent,
} from "./lib/timeline-metrics";
export type { RangeStyle } from "./lib/timeline-metrics";
export {
  formatPositionLabel,
  formatTimeRangeLabel,
  formatTimelineTime,
} from "./lib/time";
export type { TimeDisplayMode } from "./lib/time";

// --- glyphs, and the one place a command's failure is caught ---
export {
  CameraIcon,
  ChapterMarkIcon,
  ExitFullscreenIcon,
  ExitPageFullscreenIcon,
  FullscreenIcon,
  NextIcon,
  PageFullscreenIcon,
  PauseIcon,
  PictureInPictureIcon,
  PlayIcon,
  PreviousIcon,
  SeekBackIcon,
  SeekForwardIcon,
  StopIcon,
  VolumeIcon,
  VolumeLowIcon,
  VolumeMutedIcon,
} from "./lib/icons";
export type { GlyphProps } from "./lib/icons";
export { invoke } from "./lib/invoke";
