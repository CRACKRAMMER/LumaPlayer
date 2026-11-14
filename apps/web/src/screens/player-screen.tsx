import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { MediaSource } from "@luma/media-core";
import {
  AudioTrackMenu,
  ChapterMenu,
  DEFAULT_SUBTITLE_LAYER_SETTINGS,
  MediaTimeline,
  NextButton,
  NowPlaying,
  PlaybackRateMenu,
  PlayPauseButton,
  PlayerControllerProvider,
  PlayerRoot,
  PreviousButton,
  QualityMenu,
  StopButton,
  SubtitleLayerControls,
  SubtitleOverlay,
  subtitleTrackOptions,
  useCurrentTime,
  usePlayerAbRepeat,
  usePlayerState,
  usePlayerTracks,
  useTransportState,
  VolumeControl,
  type DualSubtitleSettings,
} from "@luma/media-ui";
import type { EngineQuality } from "@luma/player-core";
import {
  parseSubtitle,
  styleFor,
  stylePatchFromDefinition,
  type Cue,
  type SubtitleStylePatch,
} from "@luma/subtitles";
import type { PickedSubtitle } from "@luma/platform";
import {
  Button,
  cn,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  EmptyState,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from "@luma/ui";

import {
  ChevronLeftIcon,
  FileVideoIcon,
  FilmIcon,
  FolderPlusIcon,
  InfoIcon,
  LinkIcon,
  MusicIcon,
  PlusIcon,
  QueueIcon,
  RepeatIcon,
  SubtitlesIcon,
  TrashIcon,
} from "../components/icons";
import { MediaInspectorDrawer } from "../components/media-inspector-drawer";
import { useI18n } from "../lib/i18n";
import { inspectAndPlan, type InspectionReport } from "../lib/playback-plan-runner";
import type { LumaSession } from "../lib/session";

export interface DroppedSubtitles {
  readonly token: number;
  readonly files: readonly PickedSubtitle[];
}

export interface PlayerScreenProps {
  readonly session: LumaSession;
  readonly activeTitle: string;
  readonly source: MediaSource | undefined;
  readonly viewMode: "video" | "music";
  readonly onViewModeChange: (mode: "video" | "music") => void;
  readonly loadError?: string;
  readonly dropped?: DroppedSubtitles;
  readonly onBack: () => void;
  readonly onRetryOpen?: () => void;
  readonly onOpenFile: () => void;
  readonly onOpenUrl: () => void;
  readonly onBrowseLibrary: () => void;
  readonly onOpenQueue: () => void;
}

type Slot = "primary" | "secondary";

interface LoadedSubtitle {
  readonly id: string;
  readonly filename: string;
  readonly cues: readonly Cue[];
  readonly documentStyle?: SubtitleStylePatch;
}

function parseAll(files: readonly PickedSubtitle[]): {
  loaded: LoadedSubtitle[];
  error?: string;
} {
  const loaded: LoadedSubtitle[] = [];
  let error: string | undefined;

  for (const file of files) {
    try {
      const parsed = parseSubtitle(file.text, { filename: file.name });
      if (!parsed.ok) {
        error = parsed.error.message || file.name;
        continue;
      }
      const defaultDef =
        styleFor(parsed.value.document, "default") ??
        parsed.value.document.styles.values().next().value;
      const documentStyle =
        defaultDef === undefined
          ? undefined
          : stylePatchFromDefinition(defaultDef, parsed.value.document.resolution);
      loaded.push({
        id: `external:${file.name}`,
        filename: file.name,
        cues: parsed.value.document.cues,
        ...(documentStyle === undefined ? {} : { documentStyle }),
      });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : file.name;
    }
  }

  return error === undefined ? { loaded } : { loaded, error };
}

function freeSlot(current: { primary?: LoadedSubtitle; secondary?: LoadedSubtitle }): Slot {
  return current.primary === undefined ? "primary" : "secondary";
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const rounded = Math.floor(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function PlayerScreen({
  session,
  activeTitle,
  source,
  viewMode,
  onViewModeChange,
  loadError,
  dropped,
  onBack,
  onRetryOpen,
  onOpenFile,
  onOpenUrl,
  onBrowseLibrary,
  onOpenQueue,
}: PlayerScreenProps) {
  const { t } = useI18n();
  const { toast } = useToast();
  const { controller } = session.player;

  const tracks = usePlayerTracks(controller);
  const currentTime = useCurrentTime(controller);
  const playbackState = usePlayerState(controller);
  const transport = useTransportState(controller);
  const abRepeat = usePlayerAbRepeat(controller);

  const [snapshotSync, setSnapshotSync] = useState<{
    rate: number;
    audioTrackId: string | null;
    primarySubId: string | null;
    secondarySubId: string | null;
    qualities: readonly EngineQuality[];
    qualityId: string | null;
  }>(() => {
    const snapshot = controller.getSnapshot();
    return {
      rate: snapshot.rate,
      audioTrackId: snapshot.audioTrackId,
      primarySubId: snapshot.subtitles.primary,
      secondarySubId: snapshot.subtitles.secondary,
      qualities: snapshot.qualities,
      qualityId: null,
    };
  });

  useEffect(() => {
    const sync = (): void => {
      const snapshot = controller.getSnapshot();
      setSnapshotSync((prev) => ({
        rate: snapshot.rate,
        audioTrackId: snapshot.audioTrackId,
        primarySubId: snapshot.subtitles.primary,
        secondarySubId: snapshot.subtitles.secondary,
        qualities: snapshot.qualities,
        qualityId: prev.qualityId,
      }));
    };
    const offRate = controller.on("rate-changed", sync);
    const offTracks = controller.on("track-changed", sync);
    const offLoaded = controller.on("media-loaded", sync);
    return () => {
      offRate();
      offTracks();
      offLoaded();
    };
  }, [controller]);

  const [subtitles, setSubtitles] = useState<{
    primary?: LoadedSubtitle;
    secondary?: LoadedSubtitle;
  }>({});
  const [subtitleSettings, setSubtitleSettings] = useState<DualSubtitleSettings>(
    DEFAULT_SUBTITLE_LAYER_SETTINGS,
  );
  const [subtitleError, setSubtitleError] = useState<string | undefined>(undefined);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [report, setReport] = useState<InspectionReport | undefined>(undefined);
  const [artworkUrl, setArtworkUrl] = useState<string | undefined>(undefined);
  const [waveformUrl, setWaveformUrl] = useState<string | undefined>(undefined);

  // Reset per-source external subtitle state and inspector report when media changes.
  const [trackedSourceId, setTrackedSourceId] = useState<string | undefined>(source?.id);
  if (source?.id !== trackedSourceId) {
    setTrackedSourceId(source?.id);
    setSubtitles({});
    setSubtitleError(undefined);
    setReport(undefined);
    setArtworkUrl(undefined);
    setWaveformUrl(undefined);
  }

  // Absorb dropped subtitle files without mounting extra sliders or flashing stale state.
  const [appliedDrop, setAppliedDrop] = useState<number | undefined>(undefined);
  if (dropped !== undefined && dropped.token !== appliedDrop) {
    setAppliedDrop(dropped.token);
    const { loaded, error } = parseAll(dropped.files);
    setSubtitleError(error);
    if (loaded.length > 0) {
      const next = { ...subtitles };
      let enabledPrimary = false;
      let enabledSecondary = false;
      for (const file of loaded) {
        const slot = freeSlot(next);
        next[slot] = file;
        if (slot === "primary") enabledPrimary = true;
        else enabledSecondary = true;
      }
      setSubtitles(next);
      if (enabledPrimary || enabledSecondary) {
        setSubtitleSettings((prev) => ({
          primary: enabledPrimary ? { ...prev.primary, enabled: true } : prev.primary,
          secondary: enabledSecondary ? { ...prev.secondary, enabled: true } : prev.secondary,
        }));
      }
    }
  }

  // Run container/codec compatibility inspection when source or probed engine tracks update.
  useEffect(() => {
    if (source === undefined) return;
    let cancelled = false;
    void inspectAndPlan(source, session.platform, tracks).then((nextReport) => {
      if (!cancelled) setReport(nextReport);
    });
    return () => {
      cancelled = true;
    };
  }, [source, session.platform, tracks]);

  // Lazily fetch thumbnail/waveform art in Music Mode when Desktop tools exist.
  useEffect(() => {
    if (viewMode !== "music" || source === undefined || report?.mediaToolInput === undefined) {
      return;
    }
    const input = report.mediaToolInput;
    const thumbnailFn = session.platform.mediaTools.thumbnail;
    const waveformFn = session.platform.mediaTools.waveform;
    let cancelled = false;
    const created: string[] = [];

    if (thumbnailFn !== undefined && !report.isAudioOnly) {
      void thumbnailFn(input, { atSeconds: 5, width: 480 })
        .then((bytes) => {
          if (cancelled || bytes.byteLength === 0) return;
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const url = URL.createObjectURL(new Blob([copy.buffer], { type: "image/jpeg" }));
          created.push(url);
          setArtworkUrl(url);
        })
        .catch(() => {});
    }

    if (waveformFn !== undefined) {
      void waveformFn(input, { width: 720, height: 112 })
        .then((bytes) => {
          if (cancelled || bytes.byteLength === 0) return;
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const url = URL.createObjectURL(new Blob([copy.buffer], { type: "image/png" }));
          created.push(url);
          setWaveformUrl(url);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      for (const url of created) URL.revokeObjectURL(url);
      setArtworkUrl(undefined);
      setWaveformUrl(undefined);
    };
  }, [viewMode, source, report?.mediaToolInput, report?.isAudioOnly, session.platform.mediaTools.thumbnail, session.platform.mediaTools.waveform]);

  const openSubtitle = useCallback(
    async (slot: Slot): Promise<void> => {
      const picked = await session.platform.dialogs.openSubtitle();
      if (picked === undefined) return;
      const { loaded, error } = parseAll([picked]);
      setSubtitleError(error === undefined ? undefined : t.subtitles.parseError);
      const file = loaded[0];
      if (file !== undefined) {
        setSubtitles((current) => ({ ...current, [slot]: file }));
        if (!subtitleSettings[slot].enabled) {
          setSubtitleSettings((prev) => ({
            ...prev,
            [slot]: { ...prev[slot], enabled: true },
          }));
        }
      }
    },
    [session.platform.dialogs, subtitleSettings, t.subtitles.parseError],
  );

  const clearSubtitleSlot = useCallback(
    (slot: Slot): void => {
      setSubtitles((current) => {
        const next = { ...current };
        delete next[slot];
        return next;
      });
      void controller.selectSubtitleTrack(null, slot);
    },
    [controller],
  );

  const handleCapture = useCallback(
    (image: Blob): void => {
      try {
        const url = URL.createObjectURL(image);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `luma-frame-${Date.now()}.png`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast({ title: t.player.capturedNotice, variant: "success" });
      } catch {
        toast({ title: t.player.captureFailedNotice, variant: "danger" });
      }
    },
    [toast, t.player.capturedNotice, t.player.captureFailedNotice],
  );

  const handleConverted = useCallback(
    async (convertedSource: MediaSource, streamUrl: string): Promise<void> => {
      const resumeAt = currentTime;
      session.player.registerStreamOverride(convertedSource.id, streamUrl);
      if (convertedSource.kind === "file") {
        session.player.registerStreamOverride(convertedSource.path, streamUrl);
      }
      await session.player.open(convertedSource, { autoplay: true });
      if (Number.isFinite(resumeAt) && resumeAt > 1) {
        await controller.seek(resumeAt);
      }
    },
    [controller, currentTime, session.player],
  );

  const mergedChapters = useMemo(() => {
    if (tracks.chapters.length > 0) return tracks.chapters;
    return report?.probe?.tracks.chapters ?? [];
  }, [tracks.chapters, report?.probe?.tracks.chapters]);

  const mergedTracks = useMemo(() => {
    const subtitleList = [...tracks.subtitle];
    if (subtitles.primary !== undefined) {
      subtitleList.push({
        id: subtitles.primary.id,
        type: "subtitle",
        index: subtitleList.length,
        label: subtitles.primary.filename,
        delivery: "external",
        isDefault: false,
        isForced: false,
        isBitmap: false,
        isNative: false,
      });
    }
    if (subtitles.secondary !== undefined && subtitles.secondary.id !== subtitles.primary?.id) {
      subtitleList.push({
        id: subtitles.secondary.id,
        type: "subtitle",
        index: subtitleList.length,
        label: subtitles.secondary.filename,
        delivery: "external",
        isDefault: false,
        isForced: false,
        isBitmap: false,
        isNative: false,
      });
    }
    return {
      ...tracks,
      subtitle: subtitleList,
    };
  }, [tracks, subtitles]);

  const subtitleOptions = useMemo(() => subtitleTrackOptions(mergedTracks), [mergedTracks]);

  const activeLyricRef = useRef<HTMLButtonElement | null>(null);
  const lyricsCues = useMemo(
    () => subtitles.primary?.cues ?? subtitles.secondary?.cues ?? [],
    [subtitles.primary?.cues, subtitles.secondary?.cues],
  );
  const primaryDelaySeconds = subtitleSettings.primary.delayMs / 1000;
  const activeLyricIndex = useMemo(() => {
    const adjusted = currentTime - primaryDelaySeconds;
    return lyricsCues.findIndex((cue) => adjusted >= cue.start && adjusted < cue.end);
  }, [lyricsCues, currentTime, primaryDelaySeconds]);

  useEffect(() => {
    activeLyricRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeLyricIndex]);

  // Idle player route before any media has been opened: render clean onboarding state
  // without mounting the `<video>` element into the DOM.
  if (source === undefined) {
    return (
      <div className="flex flex-1 flex-col gap-4">
        <div className="flex items-center gap-3">
          <Button type="button" variant="ghost" size="sm" onClick={onBack} className="gap-1.5">
            <ChevronLeftIcon className="size-4" />
            <span>{t.player.backToLibrary}</span>
          </Button>
          <h2 className="text-lg font-semibold text-text">{t.nav.nowPlaying}</h2>
        </div>

        <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-border bg-surface/50 p-6">
          <div className="max-w-lg text-center">
            <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl border border-border bg-surface-elevated text-accent">
              <FileVideoIcon />
            </div>
            <EmptyState
              title={t.player.idleTitle}
              description={t.player.idleBody}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button type="button" variant="primary" size="sm" onClick={onOpenFile} className="gap-1.5">
                    <FileVideoIcon className="size-4" />
                    <span>{t.player.idleOpenFile}</span>
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={onOpenUrl} className="gap-1.5">
                    <LinkIcon className="size-4" />
                    <span>{t.player.idleOpenUrl}</span>
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={onBrowseLibrary} className="gap-1.5">
                    <FolderPlusIcon className="size-4" />
                    <span>{t.player.idleBrowseLibrary}</span>
                  </Button>
                </div>
              }
            />
          </div>
        </div>
      </div>
    );
  }

  const probeMeta = report?.probe?.info.metadata;
  const resolvedTitle = probeMeta?.title ?? activeTitle;
  const abActive = abRepeat.a !== undefined && abRepeat.b !== undefined;
  const hasStrategyWarning = report !== undefined && report.plan.strategy !== "direct";
  const isErrorState = playbackState.status === "error" || loadError !== undefined;

  const handleRetry = (): void => {
    if (onRetryOpen !== undefined) {
      onRetryOpen();
      return;
    }
    void session.player.open(source, { autoplay: true });
  };

  return (
    <div data-slot="player-screen" className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface/80 px-3 py-2 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onBack} className="shrink-0 gap-1">
            <ChevronLeftIcon className="size-4" />
            <span>{t.player.backToLibrary}</span>
          </Button>
          <span className="min-w-0 truncate text-sm font-medium text-text">{resolvedTitle}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label={t.commandPalette.toggleMode}
            className="inline-flex items-center rounded-lg border border-border bg-background p-0.5"
          >
            <Button
              type="button"
              variant={viewMode === "video" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={viewMode === "video"}
              onClick={() => onViewModeChange("video")}
              className="h-7 gap-1 px-2 text-xs"
            >
              <FilmIcon className="size-3.5" />
              <span>{t.player.videoMode}</span>
            </Button>
            <Button
              type="button"
              variant={viewMode === "music" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={viewMode === "music"}
              onClick={() => onViewModeChange("music")}
              className="h-7 gap-1 px-2 text-xs"
            >
              <MusicIcon className="size-3.5" />
              <span>{t.player.musicMode}</span>
            </Button>
          </div>

          <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
            <Button
              type="button"
              variant={abActive ? "secondary" : "ghost"}
              size="sm"
              onClick={() => {
                if (abRepeat.a === undefined) controller.markAbStart();
                else if (abRepeat.b === undefined) controller.markAbEnd();
                else controller.clearAbRepeat();
              }}
              className="h-7 gap-1 px-2 text-xs"
            >
              <RepeatIcon className="size-3.5" />
              <span>
                {abRepeat.a !== undefined && abRepeat.b !== undefined
                  ? `${formatClock(abRepeat.a)}-${formatClock(abRepeat.b)}`
                  : t.player.abLabel(abRepeat.a, abRepeat.b)}
              </span>
            </Button>
            {abRepeat.a !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t.player.abClear}
                onClick={() => controller.clearAbRepeat()}
                className="h-7 px-1.5 text-xs text-text-muted"
              >
                <TrashIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>

          {mergedChapters.length > 0 ? (
            <ChapterMenu
              chapters={mergedChapters}
              position={currentTime}
              onSeek={(seconds) => {
                void controller.seek(seconds);
              }}
            />
          ) : null}

          {snapshotSync.qualities.length > 0 ? (
            <QualityMenu
              qualities={snapshotSync.qualities}
              value={snapshotSync.qualityId}
              onValueChange={(id) => {
                setSnapshotSync((prev) => ({ ...prev, qualityId: id }));
                void controller.selectQuality(id);
              }}
            />
          ) : null}

          {tracks.audio.length > 1 ? (
            <AudioTrackMenu
              tracks={tracks}
              value={snapshotSync.audioTrackId}
              onValueChange={(id) => {
                void controller.selectAudioTrack(id);
              }}
            />
          ) : null}

          <PlaybackRateMenu
            rate={snapshotSync.rate}
            onRateChange={(next) => {
              void controller.setRate(next);
            }}
          />

          <Button
            type="button"
            variant={subtitlesOpen ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setSubtitlesOpen(true)}
            className="gap-1.5"
          >
            <SubtitlesIcon className="size-4" />
            <span>{t.player.subtitlesButton}</span>
          </Button>

          <Button
            type="button"
            variant={inspectorOpen ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setInspectorOpen(true)}
            className="relative gap-1.5"
          >
            <InfoIcon className="size-4" />
            <span>{t.player.inspectorButton}</span>
            {hasStrategyWarning ? (
              <span
                aria-hidden="true"
                className="size-2 rounded-full bg-warning"
              />
            ) : null}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenQueue}
            className="gap-1.5"
          >
            <QueueIcon className="size-4" />
            <span>{t.player.queueButton}</span>
          </Button>
        </div>
      </div>

      {loadError !== undefined && playbackState.status !== "error" ? (
        <div
          role="alert"
          className="rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger"
        >
          {loadError}
        </div>
      ) : null}

      {subtitleError !== undefined ? (
        <div
          role="alert"
          className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning"
        >
          {subtitleError}
        </div>
      ) : null}

      {viewMode === "video" ? (
        <PlayerRoot
          controller={controller}
          surface={session.player.element}
          chapters={mergedChapters}
          onCapture={handleCapture}
          {...(transport.retryable && isErrorState ? { onRetry: handleRetry } : {})}
          overlay={
            <SubtitleOverlay
              cues={{
                primary: subtitles.primary?.cues ?? [],
                secondary: subtitles.secondary?.cues ?? [],
              }}
              settings={subtitleSettings}
              currentTime={currentTime}
              {...(subtitles.primary?.documentStyle === undefined
                ? {}
                : { documentStyle: subtitles.primary.documentStyle })}
              announce={subtitles.primary !== undefined}
            />
          }
          className="min-h-80 flex-1 rounded-2xl border border-border"
        />
      ) : (
        <PlayerControllerProvider controller={controller}>
          <section
            data-slot="music-mode-workbench"
            className="flex min-h-0 flex-1 flex-col justify-between gap-4 rounded-2xl border border-border bg-surface p-5"
          >
            <div className="grid min-h-0 flex-1 gap-6 lg:grid-cols-2">
              <div className="flex min-w-0 flex-col justify-between gap-4">
                <NowPlaying
                  title={resolvedTitle}
                  {...(probeMeta?.artist === undefined ? {} : { artist: probeMeta.artist })}
                  {...(probeMeta?.album === undefined ? {} : { album: probeMeta.album })}
                  {...(probeMeta?.year === undefined ? {} : { year: probeMeta.year })}
                  {...(artworkUrl === undefined ? {} : { artworkSrc: artworkUrl })}
                  titleAs="h2"
                  actions={
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void openSubtitle("primary")}
                        className="gap-1.5"
                      >
                        <SubtitlesIcon className="size-4" />
                        <span>{t.player.loadSubtitleShortcut}</span>
                      </Button>
                    </div>
                  }
                />

                {waveformUrl !== undefined ? (
                  <div className="overflow-hidden rounded-xl border border-border bg-background/60 p-3">
                    <img
                      src={waveformUrl}
                      alt={resolvedTitle}
                      className="h-24 w-full object-contain"
                    />
                  </div>
                ) : null}
              </div>

              <div className="flex min-h-0 flex-col rounded-xl border border-border bg-background/60 p-4">
                <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {t.player.lyricsHeading}
                </h3>
                {lyricsCues.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-sm text-text-muted">
                    <p>{t.player.noLyricsHint}</p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void openSubtitle("primary")}
                      className="gap-1.5"
                    >
                      <PlusIcon className="size-4" />
                      <span>{t.subtitles.loadFile}</span>
                    </Button>
                  </div>
                ) : (
                  <div className="flex-1 space-y-1.5 overflow-y-auto overscroll-contain pe-1">
                    {lyricsCues.map((cue, index) => {
                      const active = index === activeLyricIndex;
                      return (
                        <button
                          key={cue.id}
                          ref={active ? activeLyricRef : null}
                          type="button"
                          onClick={() => {
                            void controller.seek(cue.start);
                          }}
                          className={cn(
                            "block w-full rounded-lg px-3 py-2 text-start text-sm transition-colors",
                            "focus-visible:outline-2 focus-visible:outline-accent",
                            active
                              ? "bg-accent/15 font-semibold text-accent"
                              : "text-text-muted hover:bg-surface hover:text-text",
                          )}
                        >
                          <span className="me-3 font-mono text-xs opacity-65">
                            {formatClock(cue.start)}
                          </span>
                          <span>{cue.text}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-3 border-t border-border pt-4">
              <MediaTimeline chapters={mergedChapters} />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1">
                  <PreviousButton />
                  <PlayPauseButton />
                  <NextButton />
                  <StopButton />
                </div>
                <VolumeControl />
              </div>
            </div>
          </section>
        </PlayerControllerProvider>
      )}

      <Drawer open={subtitlesOpen} onOpenChange={setSubtitlesOpen}>
        <DrawerContent side="right" className="flex w-full max-w-md flex-col gap-4 overflow-y-auto">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <DrawerTitle className="flex items-center gap-2 text-base font-semibold">
                <SubtitlesIcon className="shrink-0 text-accent" />
                <span>{t.subtitles.drawerTitle}</span>
              </DrawerTitle>
              <DrawerDescription className="text-xs text-text-muted">
                {t.subtitles.drawerSubtitle}
              </DrawerDescription>
            </div>
            <DrawerClose asChild>
              <Button type="button" variant="ghost" size="sm">
                {t.actions.close}
              </Button>
            </DrawerClose>
          </div>

          {subtitlesOpen ? (
            <Tabs defaultValue="primary" className="space-y-4">
              <TabsList>
                <TabsTrigger value="primary">{t.subtitles.primaryTab}</TabsTrigger>
                <TabsTrigger value="secondary">{t.subtitles.secondaryTab}</TabsTrigger>
              </TabsList>

              {(["primary", "secondary"] as const).map((slot) => {
                const loaded = subtitles[slot];
                const trackId =
                  slot === "primary"
                    ? (loaded?.id ?? snapshotSync.primarySubId)
                    : (loaded?.id ?? snapshotSync.secondarySubId);
                return (
                  <TabsContent key={slot} value={slot} className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-3">
                      <div className="min-w-0 text-xs text-text-muted">
                        {loaded ? (
                          <span className="block truncate font-medium text-text">
                            {t.subtitles.loadedFile(loaded.filename, loaded.cues.length)}
                          </span>
                        ) : (
                          <span>{t.subtitles.engineTrackHint}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => void openSubtitle(slot)}
                        >
                          {t.subtitles.loadFile}
                        </Button>
                        {loaded !== undefined ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => clearSubtitleSlot(slot)}
                          >
                            {t.subtitles.clearLayer}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    <SubtitleLayerControls
                      side={slot}
                      idPrefix={`luma-sub-${slot}`}
                      settings={subtitleSettings[slot]}
                      onChange={(nextLayer) => {
                        setSubtitleSettings((prev) => ({
                          ...prev,
                          [slot]: nextLayer,
                        }));
                      }}
                      tracks={subtitleOptions}
                      trackId={trackId}
                      onSelectTrack={(nextId) => {
                        if (nextId === null) {
                          clearSubtitleSlot(slot);
                          return;
                        }
                        if (!nextId.startsWith("external:")) {
                          void controller.selectSubtitleTrack(nextId, slot);
                        }
                      }}
                    />
                  </TabsContent>
                );
              })}
            </Tabs>
          ) : null}
        </DrawerContent>
      </Drawer>

      <MediaInspectorDrawer
        open={inspectorOpen}
        onOpenChange={setInspectorOpen}
        session={session}
        source={source}
        report={report}
        onConverted={handleConverted}
      />
    </div>
  );
}
