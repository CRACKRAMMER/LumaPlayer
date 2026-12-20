import { PlaybackControls } from "../components/playback-controls";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MediaError, resolveTarget, type MediaSource } from "@luma/media-core";
import {
  AudioTrackMenu,
  ChapterMenu,
  PlayerLayout,
  PlaybackRateMenu,
  PlayerControllerProvider,
  PlayerRoot,
  QualityMenu,
  SubtitleLayerControls,
  SubtitleOverlay,
  subtitleTrackOptions,
  useCurrentTime,
  usePlayerAbRepeat,
  usePlayerState,
  usePlayerQueue,
  usePlayerTracks,
  useTransportState,
  type PlayerLayoutPreset,
} from "@luma/media-ui";
import type { EngineQuality } from "@luma/player-core";
import type { SubtitleSession } from "../lib/use-subtitle-session";
import type { SleepTimer } from "../lib/use-sleep-timer";
import { TimeNavigation } from "../components/time-navigation";
import { currentEntry, orderedEntries, playbackPosition } from "@luma/player-core";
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
  ClockIcon,
  QueueIcon,
  RepeatIcon,
  SubtitlesIcon,
  TrashIcon,
} from "../components/icons";
import { MediaInspectorDrawer } from "../components/media-inspector-drawer";
import { useI18n } from "../lib/i18n";
import {
  inspectAndPlan,
  isLikelyAudioSource,
  type InspectionReport,
} from "../lib/playback-plan-runner";
import type { LumaSession } from "../lib/session";

export interface PlayerScreenProps {
  readonly session: LumaSession;
  readonly activeTitle: string;
  readonly source: MediaSource | undefined;
  readonly layout: PlayerLayoutPreset;
  readonly onLayoutChange: (layout: PlayerLayoutPreset) => void;
  readonly mediaWidth: number;
  readonly onMediaWidthChange: (width: number) => void;
  readonly showLyrics: boolean;
  readonly onShowLyricsChange: (show: boolean) => void;
  readonly loadError?: string;
  readonly subtitleSession: SubtitleSession;
  readonly timer: SleepTimer;
  readonly onBack: () => void;
  readonly onRetryOpen?: () => void;
  readonly onOpenFile: () => void;
  readonly onOpenUrl: () => void;
  readonly onBrowseLibrary: () => void;
  readonly onOpenQueue: () => void;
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
  layout,
  onLayoutChange,
  mediaWidth,
  onMediaWidthChange,
  showLyrics,
  onShowLyricsChange,
  loadError,
  subtitleSession,
  timer,
  onBack,
  onRetryOpen,
  onOpenFile,
  onOpenUrl,
  onBrowseLibrary,
  onOpenQueue,
}: PlayerScreenProps) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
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

  const {
    subtitles,
    setSubtitles,
    subtitleSettings,
    setSubtitleSettings,
    subtitleError,
    openSubtitle,
    clearSubtitleSlot,
  } = subtitleSession;
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [report, setReport] = useState<InspectionReport | undefined>(undefined);
  const [artworkUrl, setArtworkUrl] = useState<string | undefined>(undefined);
  const [waveformUrl, setWaveformUrl] = useState<string | undefined>(undefined);

  const [fit, setFit] = useState("contain");
  const [rotation, setRotation] = useState(0);
  const audioOnly = report?.isAudioOnly ?? (source !== undefined && isLikelyAudioSource(source));
  const queue = usePlayerQueue(controller);
  const ordered = useMemo(() => orderedEntries(queue), [queue]);
  const currentIndex = ordered.findIndex((entry) => entry.id === queue.currentId);
  const visibleQueue = ordered.slice(Math.max(currentIndex, 0), Math.max(currentIndex, 0) + 25);

  const [trackedSourceId, setTrackedSourceId] = useState<string | undefined>(source?.id);
  if (source?.id !== trackedSourceId) {
    setTrackedSourceId(source?.id);
    setFit("contain");
    setRotation(0);
    setReport(undefined);
    setArtworkUrl(undefined);
    setWaveformUrl(undefined);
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

  // Lazily fetch artwork for audio; the same layout can show either audio or video.
  useEffect(() => {
    if (
      !report?.isAudioOnly ||
      source === undefined ||
      report.mediaToolInput === undefined ||
      !session.platform.mediaTools.available.includes("ffmpeg")
    ) {
      return;
    }
    const input = report.mediaToolInput;
    if (!("path" in input)) return;
    const thumbnailFn = session.platform.mediaTools.thumbnail;
    const waveformFn = session.platform.mediaTools.waveform;
    let cancelled = false;
    const created: string[] = [];

    if (thumbnailFn !== undefined) {
      void thumbnailFn
        .call(session.platform.mediaTools, input, { atSeconds: 0, width: 640 })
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
      void waveformFn
        .call(session.platform.mediaTools, input, { width: 720, height: 112 })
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
  }, [source, report?.mediaToolInput, report?.isAudioOnly, session.platform.mediaTools]);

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
      const entry = currentEntry(controller.getQueue());
      const target = resolveTarget(convertedSource);
      if (!entry || entry.source.id !== convertedSource.id || target.kind !== "file") {
        throw new MediaError("aborted", "Source changed");
      }
      const resumeAt = playbackPosition(controller.getState());
      const undo = session.player.registerStreamOverride(target.path, streamUrl);
      try {
        await controller.openEntry(entry, true);
        if (controller.getQueue().currentId !== entry.id)
          throw new MediaError("aborted", "Source changed");
        if (controller.getState().status === "error")
          throw new Error(zh ? "无法播放转换结果" : "Could not play the converted media");
      } catch (error) {
        undo();
        throw error;
      }
      if (Number.isFinite(resumeAt) && resumeAt > 1) {
        await controller.seek(resumeAt);
      }
    },
    [controller, zh, session.player],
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
  const lyricSlot = subtitles.primary && subtitleSettings.primary.enabled ? "primary" : "secondary";
  const lyricSource = subtitleSettings[lyricSlot].enabled ? subtitles[lyricSlot] : undefined;
  const lyricsCues = useMemo(
    () => (lyricSource?.cues ?? []).filter((cue) => cue.source !== "comment"),
    [lyricSource],
  );
  const lyricDelaySeconds = subtitleSettings[lyricSlot].delayMs / 1000;
  const activeLyricIndex = useMemo(() => {
    const adjusted = currentTime - lyricDelaySeconds;
    return lyricsCues.findIndex((cue) => adjusted >= cue.start && adjusted < cue.end);
  }, [lyricsCues, currentTime, lyricDelaySeconds]);

  useEffect(() => {
    const line = activeLyricRef.current;
    const list = line?.parentElement;
    if (!line || !list) return;
    const delta = line.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTo?.({
      top: list.scrollTop + delta - (list.clientHeight - line.clientHeight) / 2,
      behavior: "smooth",
    });
  }, [activeLyricIndex]);

  useEffect(() => {
    if (!source) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.repeat
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'input,textarea,select,[role="textbox"],[role="slider"],[contenteditable="true"]',
        )
      )
        return;
      if (
        document.querySelector(
          'dialog[open],[role="dialog"]:not([data-state="closed"]),[role="alertdialog"],[role="menu"]',
        )
      )
        return;
      const key = event.key.toLowerCase();
      const layoutEl = document.querySelector<HTMLElement>('[data-slot="player-layout"]');
      const failed = () =>
        toast({
          title: zh ? "当前媒体无法执行此操作" : "Action unavailable for this media",
          variant: "danger",
        });
      const run = (fn: () => Promise<unknown>) => {
        event.preventDefault();
        void fn().catch(failed);
      };
      switch (key) {
        case "j":
        case "l":
          run(() => controller.seekBy(key === "j" ? -10 : 10));
          break;
        case "n":
          run(() => session.player.nextEntry());
          break;
        case "p":
          run(() => session.player.previousEntry());
          break;
        case "[":
        case "]":
          run(() =>
            controller.setRate(
              Math.max(
                0.25,
                Math.min(4, controller.getSnapshot().rate + (key === "[" ? -0.25 : 0.25)),
              ),
            ),
          );
          break;
        case "s":
          if (!audioOnly)
            run(async () => {
              const image = await controller.captureFrame();
              if (image) handleCapture(image);
              else toast({ title: t.player.captureFailedNotice, variant: "danger" });
            });
          break;
        case "c":
          event.preventDefault();
          if (subtitles.primary) {
            setSubtitleSettings((prev) => ({
              ...prev,
              primary: { ...prev.primary, enabled: !prev.primary.enabled },
            }));
          } else if (tracks.subtitle.length) {
            run(() =>
              controller.selectSubtitleTrack(
                controller.getSnapshot().subtitles.primary
                  ? null
                  : (tracks.subtitle[0]?.id ?? null),
                "primary",
              ),
            );
          } else setSubtitlesOpen(true);
          break;
        case "f":
          if (document.fullscreenElement) run(() => document.exitFullscreen());
          else if (layoutEl?.requestFullscreen) run(() => layoutEl.requestFullscreen());
          break;
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [
    audioOnly,
    controller,
    handleCapture,
    session.player,
    setSubtitleSettings,
    source,
    subtitles.primary,
    t.player.captureFailedNotice,
    toast,
    tracks.subtitle,
    zh,
  ]);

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
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={onOpenFile}
                    className="gap-1.5"
                  >
                    <FileVideoIcon className="size-4" />
                    <span>{t.player.idleOpenFile}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onOpenUrl}
                    className="gap-1.5"
                  >
                    <LinkIcon className="size-4" />
                    <span>{t.player.idleOpenUrl}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onBrowseLibrary}
                    className="gap-1.5"
                  >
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
    <div
      data-slot="player-screen"
      data-fit={fit}
      data-rotation={rotation}
      className="flex min-w-0 min-h-0 flex-1 flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface/80 px-3 py-2 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onBack}
            className="shrink-0 gap-1"
          >
            <ChevronLeftIcon className="size-4" />
            <span>{t.player.backToLibrary}</span>
          </Button>
          {timer.deadline !== null ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="gap-1 tabular-nums"
              aria-label={zh ? "取消睡眠定时" : "Cancel sleep timer"}
              onClick={() => timer.start(0)}
            >
              <ClockIcon className="size-4" />
              {formatClock(timer.remaining)} ×
            </Button>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label={t.commandPalette.toggleMode}
            className="inline-flex items-center rounded-lg border border-border bg-background p-0.5"
          >
            <Button
              type="button"
              variant={layout === "theater" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={layout === "theater"}
              onClick={() => onLayoutChange("theater")}
              className="h-7 gap-1 px-2 text-xs"
            >
              <FilmIcon className="size-3.5" />
              <span>{t.player.theaterLayout}</span>
            </Button>
            <Button
              type="button"
              variant={layout === "listening" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={layout === "listening"}
              onClick={() => onLayoutChange("listening")}
              className="h-7 gap-1 px-2 text-xs"
            >
              <MusicIcon className="size-3.5" />
              <span>{t.player.listeningLayout}</span>
            </Button>
          </div>

          {layout === "listening" ? (
            <label className="hidden items-center gap-2 px-2 text-xs text-text-muted sm:flex">
              <span className="whitespace-nowrap">{t.player.mediaWidth}</span>
              <input
                type="range"
                min="40"
                max="75"
                step="1"
                value={mediaWidth}
                onChange={(event) => onMediaWidthChange(Number(event.currentTarget.value))}
                className="w-20 accent-accent"
              />
            </label>
          ) : null}

          <Button
            type="button"
            variant={showLyrics ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={showLyrics}
            onClick={() => onShowLyricsChange(!showLyrics)}
            className="h-7 gap-1 px-2 text-xs"
          >
            <SubtitlesIcon className="size-3.5" />
            <span>{lyricsCues.length ? t.player.showLyrics : zh ? "侧栏" : "Side panel"}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((open) => !open)}
            className="h-8 rounded-full px-3 text-xs"
          >
            {t.player.moreOptions}
          </Button>
        </div>
        <div
          className={cn(
            "flex-wrap items-center gap-1.5",
            advancedOpen ? "flex w-full border-t border-border pt-2" : "hidden",
          )}
        >
          {layout === "listening" ? (
            <label className="flex w-full items-center gap-2 px-2 text-xs text-text-muted sm:hidden">
              <span className="whitespace-nowrap">{t.player.mediaWidth}</span>
              <input
                type="range"
                min="40"
                max="75"
                step="1"
                value={mediaWidth}
                onChange={(event) => onMediaWidthChange(Number(event.currentTarget.value))}
                className="min-w-0 flex-1 accent-accent"
              />
            </label>
          ) : null}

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

          <TimeNavigation session={session} source={source} />
          <label className="inline-flex items-center gap-1 rounded-lg bg-surface px-2 py-1 text-xs text-text">
            <ClockIcon className="size-4" />
            {zh ? "睡眠定时" : "Sleep timer"}
            <select
              className="h-7 rounded-md bg-background px-1"
              value={timer.deadline ? "active" : "0"}
              onChange={(event) => timer.start(Number(event.currentTarget.value))}
            >
              <option value="0">{zh ? "关闭" : "Off"}</option>
              {timer.deadline ? (
                <option value="active" disabled>
                  {formatClock(timer.remaining)}
                </option>
              ) : null}
              {[15, 30, 45, 60, 90].map((value) => (
                <option key={value} value={value}>
                  {value}
                  {zh ? " 分钟" : " min"}
                </option>
              ))}
            </select>
          </label>
          {!audioOnly && (
            <>
              <label className="inline-flex items-center gap-2 rounded-lg bg-surface px-2 py-1 text-xs text-text">
                {zh ? "画面" : "Video fit"}
                <select
                  className="h-7 rounded-md bg-background px-1"
                  value={fit}
                  onChange={(event) => setFit(event.currentTarget.value)}
                >
                  <option value="contain">{zh ? "等比适应" : "Fit"}</option>
                  <option value="cover">{zh ? "裁剪填充" : "Crop"}</option>
                  <option value="fill">{zh ? "拉伸" : "Stretch"}</option>
                </select>
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRotation((prev) => (prev + 90) % 360)}
              >
                {zh ? "旋转" : "Rotate"} · {rotation}°
              </Button>
            </>
          )}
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
              <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
            ) : null}
          </Button>

          <Button type="button" variant="ghost" size="sm" onClick={onOpenQueue} className="gap-1.5">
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

      <PlayerControllerProvider controller={controller}>
        <PlayerLayout
          preset={layout}
          mediaWidth={mediaWidth}
          className="rounded-3xl bg-linear-to-br from-accent/10 via-surface to-surface p-3 sm:p-6"
          media={
            <PlayerRoot
              controller={controller}
              surface={session.player.element}
              chapters={mergedChapters}
              onCapture={handleCapture}
              {...(transport.retryable && isErrorState ? { onRetry: handleRetry } : {})}
              controls={
                layout === "listening" ? (
                  <span className="sr-only">{resolvedTitle}</span>
                ) : (
                  <PlaybackControls
                    theater
                    frame={session.player}
                    chapters={mergedChapters}
                    onCapture={handleCapture}
                  />
                )
              }
              overlay={
                audioOnly ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-gradient-to-br from-accent/30 via-background to-surface">
                    {artworkUrl === undefined ? (
                      <MusicIcon className="size-24 text-accent/70" />
                    ) : (
                      <img
                        src={artworkUrl}
                        alt=""
                        className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
                      />
                    )}
                  </div>
                ) : (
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
                )
              }
              className="luma-player-stage h-full rounded-2xl shadow-lg"
            />
          }
          metadata={
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0 max-w-full">
                <h2 className="truncate text-xl font-semibold text-text">{resolvedTitle}</h2>
                {probeMeta?.artist !== undefined ? (
                  <p className="truncate text-sm text-text-muted">
                    {probeMeta.artist}
                    {probeMeta.album === undefined ? "" : ` · ${probeMeta.album}`}
                  </p>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void openSubtitle("primary")}
                className="gap-1.5"
              >
                <SubtitlesIcon className="size-4" />
                <span>{t.player.loadSubtitleShortcut}</span>
              </Button>
            </div>
          }
          transport={
            layout === "listening" ? (
              <PlaybackControls
                frame={session.player}
                chapters={mergedChapters}
                onCapture={handleCapture}
              />
            ) : null
          }
          secondary={
            showLyrics ? (
              <div className="flex h-full min-h-0 flex-col rounded-2xl bg-surface-elevated/70 p-4 sm:p-5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-text">
                    {lyricsCues.length ? t.player.lyricsHeading : t.player.queueButton}
                  </h3>
                  {lyricsCues.length === 0 && (
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={onOpenQueue}
                      className="gap-2 tabular-nums"
                    >
                      <QueueIcon className="size-4" />
                      {currentIndex + 1} / {ordered.length}
                    </Button>
                  )}
                </div>
                {waveformUrl !== undefined && audioOnly ? (
                  <img src={waveformUrl} alt="" className="mb-3 h-16 w-full object-contain" />
                ) : null}
                {lyricsCues.length === 0 ? (
                  <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain">
                    {visibleQueue.map((entry, index) => {
                      const current = entry.id === queue.currentId;
                      const title = entry.title ?? resolveTarget(entry.source).displayName;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          aria-current={current ? "true" : undefined}
                          onClick={() =>
                            void session.player.jumpToEntry(entry.id).catch(() =>
                              toast({
                                title: zh ? "无法播放此项目" : "Could not play this item",
                                variant: "danger",
                              }),
                            )
                          }
                          className={cn(
                            "flex w-full items-center gap-3 rounded-xl p-3 text-start text-sm transition-colors",
                            current ? "bg-accent/15 text-accent" : "text-text hover:bg-surface",
                          )}
                        >
                          <span className="shrink-0 text-xs tabular-nums opacity-70">
                            {String(currentIndex + index + 1).padStart(2, "0")}
                          </span>
                          <span className="min-w-0 flex-1">
                            {current && (
                              <span className="block text-xs font-medium">{t.nav.nowPlaying}</span>
                            )}
                            <span className="block truncate font-medium" title={title}>
                              {title}
                            </span>
                          </span>
                          {entry.duration !== undefined && (
                            <span className="text-xs tabular-nums">
                              {formatClock(entry.duration)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {ordered.length <= 1 ? (
                      <div className="px-3 pt-4">
                        <p className="mb-2 text-xs leading-relaxed text-text-muted">
                          {zh
                            ? "打开多首歌曲或视频可连续播放，也可以在这里显示同步歌词。"
                            : "Open multiple tracks to play in sequence, or load lyrics to follow along here."}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="gap-1.5"
                          onClick={onOpenFile}
                        >
                          <FileVideoIcon className="size-4" />
                          {t.player.idleOpenFile}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain pe-1">
                    {lyricsCues.map((cue, index) => {
                      const active = index === activeLyricIndex;
                      return (
                        <button
                          key={cue.id}
                          ref={active ? activeLyricRef : null}
                          type="button"
                          onClick={() => {
                            void controller.seek(Math.max(0, cue.start + lyricDelaySeconds));
                          }}
                          className={cn(
                            "block w-full rounded-lg px-3 py-2 text-start text-base leading-relaxed transition-colors focus-visible:outline-2 focus-visible:outline-accent",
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
            ) : undefined
          }
        />
      </PlayerControllerProvider>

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
                        const other = slot === "primary" ? "secondary" : "primary";
                        if (nextId === loaded?.id) return;
                        if (nextId === subtitles[other]?.id) {
                          setSubtitles((prev) => {
                            const next = { ...prev };
                            const target = prev[other];
                            if (!target) return prev;
                            next[slot] = target;
                            if (prev[slot]) next[other] = prev[slot];
                            else delete next[other];
                            return next;
                          });
                          setSubtitleSettings((prev) => ({
                            ...prev,
                            [slot]: { ...prev[slot], enabled: true },
                          }));
                          void controller.selectSubtitleTrack(null, slot).catch(() => {});
                          return;
                        }
                        void controller
                          .selectSubtitleTrack(nextId, slot)
                          .then(() => {
                            setSubtitles((prev) => {
                              if (!loaded || prev[slot] !== loaded) return prev;
                              const next = { ...prev };
                              delete next[slot];
                              return next;
                            });
                          })
                          .catch(() => toast({ title: t.subtitles.parseError, variant: "danger" }));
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
