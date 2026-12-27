import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { MAX_PLAYLIST_ITEMS, type PlaylistItemInit } from "@luma/library-core";
import {
  MediaError,
  isRemoteSource,
  resolveTarget,
  type Chapter,
  type MediaSource,
} from "@luma/media-core";
import {
  FullscreenButton,
  NextButton,
  PageFullscreenButton,
  PlayerControllerProvider,
  PlayerLayout,
  PlayerRoot,
  PreviousButton,
  QueueView,
  ScreenshotButton,
  SubtitleLayerControls,
  SubtitleOverlay,
  subtitleTrackOptions,
  useCurrentTime,
  usePlayerAbRepeat,
  usePlayerQueue,
  usePlayerStatus,
  usePlayerTracks,
  usePlayerVolume,
  useTransportState,
  type PlayerControlsRenderContext,
  type QueueEntryView,
} from "@luma/media-ui";
import type { TranscodePreset } from "@luma/platform";
import {
  currentEntry,
  orderedEntries,
  playbackPosition,
  type EngineQuality,
  type PlayerController,
  type RepeatMode,
} from "@luma/player-core";
import type { Cue } from "@luma/subtitles";
import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  EmptyState,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from "@luma/ui";

import { ConfirmDialog } from "../components/confirm-dialog";
import {
  ChaptersIcon,
  CheckIcon,
  ChevronLeftIcon,
  ClockIcon,
  EyeOffIcon,
  FileVideoIcon,
  FolderPlusIcon,
  InfoIcon,
  LinkIcon,
  MusicIcon,
  PanelRightIcon,
  PinIcon,
  PlusIcon,
  RepeatIcon,
  RotateIcon,
  ShuffleIcon,
  SlidersIcon,
  SubtitlesIcon,
  TrashIcon,
  VolumeIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "../components/icons";
import { MediaInspectorDrawer } from "../components/media-inspector-drawer";
import { PortraitControls, usePortraitPlayer } from "../components/portrait-controls";
import { PlaybackControls } from "../components/playback-controls";
import { TimeNavigation } from "../components/time-navigation";
import { readAutoConvertPreference } from "../lib/desktop-preferences";
import { useI18n } from "../lib/i18n";
import { recoverMobileVideoLayout } from "../lib/mobile-video-layout";
import { parseMpvTrackNumericId } from "../lib/mpv-engine";
import {
  imageFormatLabel,
  inspectAndPlan,
  isLikelyAudioSource,
  isLikelyImageSource,
  toMediaToolSourceInput,
  type InspectionReport,
} from "../lib/playback-plan-runner";
import type { LumaSession } from "../lib/session";
import { useSleepTimerState } from "../lib/use-sleep-timer";
import type { SubtitleSession } from "../lib/use-subtitle-session";
import { isFolderPermissionPromptError } from "../lib/web-local-source";

export interface PlayerScreenProps {
  readonly session: LumaSession;
  readonly activeTitle: string;
  readonly source: MediaSource | undefined;
  readonly splitRatio: number;
  readonly onSplitRatioChange: (ratio: number) => void;
  readonly onSplitRatioCommit: (ratio: number) => void;
  readonly pageFullscreen: boolean;
  readonly onTogglePageFullscreen: () => void;
  readonly showSidePanel?: boolean;
  readonly onShowSidePanelChange?: (show: boolean) => void;
  readonly alwaysOnTop?: boolean;
  readonly pinDisabled?: boolean;
  readonly onTogglePin?: () => void;
  readonly loadError?: string;
  readonly loadErrorPermissionLocation?: string;
  readonly loadErrorHandleId?: string;
  readonly subtitlesOpen?: boolean;
  readonly onSubtitlesOpenChange?: (open: boolean) => void;
  readonly inspectorOpen?: boolean;
  readonly onInspectorOpenChange?: (open: boolean) => void;
  readonly subtitleSession: SubtitleSession;
  readonly onPlaylistSaved?: () => void;
  readonly onBack: () => void;
  readonly onRetryOpen?: () => void;
  readonly onOpenFile: () => void;
  readonly onOpenUrl: () => void;
  readonly onBrowseLibrary: () => void;
}

const BLACK_VIDEO_CHECK_DELAY_MS = 1200;
const RATE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
const SLEEP_PRESETS = [15, 30, 45, 60, 90] as const;
const REPEAT_CYCLE: readonly RepeatMode[] = ["off", "all", "one"];
const VIDEO_FIT_MODES = ["contain", "cover", "fill"] as const;
const MIN_IMAGE_ZOOM = 0.25;
const MAX_IMAGE_ZOOM = 5;

function clampImageZoom(value: number): number {
  return Math.max(MIN_IMAGE_ZOOM, Math.min(MAX_IMAGE_ZOOM, Math.round(value * 100) / 100));
}

function blurOnPointerClick(event: ReactMouseEvent<HTMLElement>): void {
  if (event.detail > 0) {
    event.currentTarget.blur();
  }
}

type HudPopoverId = "speed" | "subtitles" | "tracks" | "tools" | null;
type CompanionTab = "queue" | "lyrics" | "chapters";

function nextRepeat(current: RepeatMode): RepeatMode {
  const index = REPEAT_CYCLE.indexOf(current);
  return REPEAT_CYCLE[(index + 1) % REPEAT_CYCLE.length] ?? "off";
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const rounded = Math.floor(seconds);
  const hours = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Binary search for the active cue in a start-sorted cue list: O(log n). */
function findActiveCueIndex(cues: readonly Cue[], time: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const cue = cues[mid];
    if (cue === undefined) break;
    if (cue.start <= time) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // Walk backwards briefly if overlapping cues exist.
  for (let i = candidate; i >= 0 && i >= candidate - 8; i -= 1) {
    const cue = cues[i];
    if (cue !== undefined && time >= cue.start && time < cue.end) {
      return i;
    }
  }
  return -1;
}

/** Binary search for the active chapter index at `time`. */
function findActiveChapterIndex(chapters: readonly Chapter[], time: number): number {
  let lo = 0;
  let hi = chapters.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const ch = chapters[mid];
    if (ch === undefined) break;
    if (ch.startTime <= time) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return candidate;
}

const HUD_BTN_CLASS =
  "h-8 gap-1 rounded-lg px-2 text-xs font-medium text-white/95 hover:bg-white/15 hover:text-white active:bg-white/20";
const HUD_POPOVER_CLASS =
  "border-white/15 bg-zinc-950/95 text-white shadow-2xl backdrop-blur-xl [color-scheme:dark]";

export function PlayerScreen({
  session,
  activeTitle,
  source,
  splitRatio,
  onSplitRatioChange,
  onSplitRatioCommit,
  pageFullscreen,
  onTogglePageFullscreen,
  showSidePanel,
  onShowSidePanelChange,
  alwaysOnTop = false,
  pinDisabled = false,
  onTogglePin,
  loadError,
  loadErrorPermissionLocation,
  loadErrorHandleId,
  subtitlesOpen: controlledSubtitlesOpen,
  onSubtitlesOpenChange,
  inspectorOpen: controlledInspectorOpen,
  onInspectorOpenChange,
  subtitleSession,
  onPlaylistSaved,
  onBack,
  onRetryOpen,
  onOpenFile,
  onOpenUrl,
  onBrowseLibrary,
}: PlayerScreenProps) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const { toast } = useToast();
  const { controller } = session.player;

  // Lightweight subscriptions only — NO top-level `useCurrentTime` or `usePlayerState`!
  const tracks = usePlayerTracks(controller);
  const status = usePlayerStatus(controller);
  const transport = useTransportState(controller);
  const volume = usePlayerVolume(controller);
  const abRepeat = usePlayerAbRepeat(controller);

  const conversion = useSyncExternalStore(
    session.conversion.subscribe,
    session.conversion.getState,
    session.conversion.getState,
  );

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
    sync();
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

  const [uncontrolledSubtitlesOpen, setUncontrolledSubtitlesOpen] = useState(false);
  const [uncontrolledInspectorOpen, setUncontrolledInspectorOpen] = useState(false);
  const [timeNavOpen, setTimeNavOpen] = useState(false);
  const [activePopover, setActivePopover] = useState<HudPopoverId>(null);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const hudControlsRef = useRef<
    Pick<PlayerControlsRenderContext, "reveal" | "conceal" | "toggle"> | undefined
  >(undefined);
  const handleHudControlsReady = useCallback(
    (controls: Pick<PlayerControlsRenderContext, "reveal" | "conceal" | "toggle">) => {
      hudControlsRef.current = controls;
    },
    [],
  );

  const subtitlesOpen = controlledSubtitlesOpen ?? uncontrolledSubtitlesOpen;
  const setSubtitlesOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === "function" ? next(subtitlesOpen) : next;
      if (onSubtitlesOpenChange !== undefined) onSubtitlesOpenChange(resolved);
      else setUncontrolledSubtitlesOpen(resolved);
    },
    [onSubtitlesOpenChange, subtitlesOpen],
  );
  const inspectorOpen = controlledInspectorOpen ?? uncontrolledInspectorOpen;
  const setInspectorOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === "function" ? next(inspectorOpen) : next;
      if (onInspectorOpenChange !== undefined) onInspectorOpenChange(resolved);
      else setUncontrolledInspectorOpen(resolved);
    },
    [onInspectorOpenChange, inspectorOpen],
  );

  // Portal container pointing at `[data-slot="player-layout"]` so HUD popovers &
  // drawers remain visible inside System Fullscreen!
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const stageShellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const syncPortal = (): void => {
      const fs = typeof document !== "undefined" ? document.fullscreenElement : null;
      if (fs instanceof HTMLElement) {
        setPortalContainer(fs);
      } else {
        setPortalContainer(stageShellRef.current);
      }
    };
    syncPortal();
    document.addEventListener("fullscreenchange", syncPortal);
    return () => document.removeEventListener("fullscreenchange", syncPortal);
  }, [source?.id]);

  const [report, setReport] = useState<InspectionReport | undefined>(undefined);
  const [artworkUrl, setArtworkUrl] = useState<string | undefined>(undefined);
  const [waveformUrl, setWaveformUrl] = useState<string | undefined>(undefined);
  const [companionTab, setCompanionTab] = useState<CompanionTab | null>(null);
  const [osd, setOsd] = useState<string | null>(null);
  const osdTimerRef = useRef<number | undefined>(undefined);

  const showOsd = useCallback((message: string) => {
    setOsd(message);
    if (osdTimerRef.current !== undefined) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => {
      osdTimerRef.current = undefined;
      setOsd(null);
    }, 900);
  }, []);

  useEffect(() => {
    return () => {
      if (osdTimerRef.current !== undefined) window.clearTimeout(osdTimerRef.current);
    };
  }, []);

  const [fit, setFit] = useState<(typeof VIDEO_FIT_MODES)[number]>("contain");
  const [rotation, setRotation] = useState(0);
  const [imageZoom, setImageZoom] = useState(1);
  const [imagePan, setImagePan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [imageDragging, setImageDragging] = useState(false);
  const [blackVideoDetected, setBlackVideoDetected] = useState(false);
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const nativeFullscreenRef = useRef(false);
  const enteredPageFsForSystemFsRef = useRef(false);
  const autoConvertedSourceRef = useRef<string | undefined>(undefined);
  const isImage = source !== undefined && isLikelyImageSource(source);
  const isRemote = source !== undefined && isRemoteSource(source);
  const isNativeMpv = session.player.engineKind() === "mpv";
  const portrait = usePortraitPlayer() && !isImage && !pageFullscreen && !nativeFullscreen;
  const audioOnly =
    !isImage && (report?.isAudioOnly ?? (source !== undefined && isLikelyAudioSource(source)));
  const showNativeVideoCutout =
    source !== undefined &&
    isNativeMpv &&
    !audioOnly &&
    !isImage &&
    session.platform.mpv !== undefined;

  useEffect(() => {
    nativeFullscreenRef.current = nativeFullscreen;
  }, [nativeFullscreen]);

  const mobileWindow = session.platform.mobileWindow;
  const videoSurface = session.player.element;
  useEffect(() => {
    if (!mobileWindow || !(videoSurface instanceof HTMLVideoElement)) return;
    const repair = () => recoverMobileVideoLayout(videoSurface);
    const frame = requestAnimationFrame(repair);
    window.addEventListener("resize", repair);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", repair);
    };
  }, [mobileWindow, pageFullscreen, videoSurface]);

  const backLabel = pageFullscreen
    ? (mobileWindow ? t.mediaUi.controls.exitFullscreen : undefined) ?? t.player.exitPageFullscreen
    : t.player.backToLibrary;
  const hostFullscreen = isNativeMpv || mobileWindow !== undefined;
  const hostFullscreenActive = mobileWindow ? pageFullscreen : nativeFullscreen;
  const handleToggleNativeFullscreen = useCallback(() => {
    if (mobileWindow) {
      onTogglePageFullscreen();
      return;
    }
    const mpv = session.platform.mpv;
    if (mpv === undefined) return;
    const next = !nativeFullscreenRef.current;
    void mpv
      .setWindowFullscreen(next)
      .then(() => {
        setNativeFullscreen(next);
        if (next) {
          if (!pageFullscreen) {
            enteredPageFsForSystemFsRef.current = true;
            onTogglePageFullscreen();
          } else {
            enteredPageFsForSystemFsRef.current = false;
          }
        } else if (enteredPageFsForSystemFsRef.current) {
          enteredPageFsForSystemFsRef.current = false;
          if (pageFullscreen) onTogglePageFullscreen();
        }
      })
      .catch(() => {});
  }, [mobileWindow, onTogglePageFullscreen, pageFullscreen, session.platform.mpv]);

  // The page back button and W can also leave the fullscreen layout.
  // Never strand a maximized native surface after changing engines.
  useEffect(() => {
    if (!nativeFullscreen || (pageFullscreen && isNativeMpv)) return;
    const mpv = session.platform.mpv;
    if (!mpv) return;
    enteredPageFsForSystemFsRef.current = false;
    nativeFullscreenRef.current = false;
    void mpv.setWindowFullscreen(false).catch(() => {}).finally(() => setNativeFullscreen(false));
  }, [isNativeMpv, nativeFullscreen, pageFullscreen, session.platform.mpv]);

  // Always exit native OS fullscreen cleanly when unmounting or leaving native mpv mode.
  useEffect(() => {
    const mpv = session.platform.mpv;
    if (mpv === undefined) return;
    return () => {
      if (nativeFullscreenRef.current) {
        nativeFullscreenRef.current = false;
        void mpv.setWindowFullscreen(false).catch(() => {});
      }
    };
  }, [session.platform.mpv]);

  const scheduleViewportSyncRef = useRef<(() => void) | undefined>(undefined);

  // Synchronize GtkGLArea cutout geometry and WebView transparency for native libmpv video.
  // Intentionally keyed ONLY on cutout activation & mpv handle so split-panel dragging or
  // fullscreen toggles smoothly reposition via rAF + ResizeObserver without tearing down
  // WebView transparency or flickering `visible: false`.
  useEffect(() => {
    const mpv = session.platform.mpv;
    if (mpv === undefined) return;
    const readBgHex = (): string =>
      document.documentElement.dataset["theme"] === "light" ? "#ffffff" : "#09090b";

    if (!showNativeVideoCutout) {
      scheduleViewportSyncRef.current = undefined;
      delete document.documentElement.dataset["nativeVideo"];
      void mpv
        .setViewport({ x: 0, y: 0, width: 1, height: 1, visible: false, bgHex: readBgHex() })
        .catch(() => {});
      return;
    }

    document.documentElement.dataset["nativeVideo"] = "true";
    const shell = stageShellRef.current;
    const viewport = shell?.querySelector<HTMLElement>('[data-slot="player-viewport"]') ?? null;
    if (viewport === null) return;

    let rafId = 0;
    let lastSentKey = "";
    const pushViewport = (): void => {
      rafId = 0;
      const rect = viewport.getBoundingClientRect();
      const x = Math.max(0, Math.round(rect.left));
      const y = Math.max(0, Math.round(rect.top));
      const width = Math.max(0, Math.round(rect.width));
      const height = Math.max(0, Math.round(rect.height));
      const visible = width > 0 && height > 0;
      const bgHex = readBgHex();
      const key = `${x},${y},${width},${height},${visible ? 1 : 0},${bgHex}`;
      if (key === lastSentKey) return;
      lastSentKey = key;
      void mpv.setViewport({ x, y, width, height, visible, bgHex }).catch(() => {});
    };
    const schedule = (): void => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(pushViewport);
    };
    scheduleViewportSyncRef.current = schedule;

    pushViewport();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : undefined;
    ro?.observe(viewport);
    if (shell !== null) ro?.observe(shell);

    const mo =
      typeof MutationObserver === "function" ? new MutationObserver(schedule) : undefined;
    mo?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      scheduleViewportSyncRef.current = undefined;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      delete document.documentElement.dataset["nativeVideo"];
      void mpv
        .setViewport({ x: 0, y: 0, width: 1, height: 1, visible: false, bgHex: readBgHex() })
        .catch(() => {});
    };
  }, [showNativeVideoCutout, session.platform.mpv]);

  // Nudge viewport coordinates cleanly when layout switches move the stage without tearing down.
  useEffect(() => {
    if (!showNativeVideoCutout) return;
    scheduleViewportSyncRef.current?.();
  }, [showNativeVideoCutout, splitRatio, pageFullscreen, nativeFullscreen, showSidePanel]);

  // Forward video fit & rotation transforms directly to libmpv when native video is active.
  useEffect(() => {
    if (!showNativeVideoCutout || session.platform.mpv === undefined) return;
    void session.platform.mpv.setVideoTransform(fit, rotation).catch(() => {});
  }, [showNativeVideoCutout, fit, rotation, session.platform.mpv]);

  // Disable mpv's built-in primary subtitle track when an external React primary subtitle is active
  // so embedded ASS/PGS and external Dual Subtitle Studio never overlap.
  useEffect(() => {
    if (!isNativeMpv || !subtitles.primary || !subtitleSettings.primary.enabled) return;
    if (snapshotSync.primarySubId !== null) {
      void controller.selectSubtitleTrack(null, "primary").catch(() => {});
    }
  }, [
    controller,
    isNativeMpv,
    snapshotSync.primarySubId,
    subtitleSettings.primary.enabled,
    subtitles.primary,
  ]);

  // Default companion panel: collapsed for video & image (cinema focus), expanded for audio.
  const [uncontrolledSidePanel, setUncontrolledSidePanel] = useState<boolean | undefined>(undefined);
  const effectiveSidePanelOpen = showSidePanel ?? uncontrolledSidePanel ?? (audioOnly && !portrait);
  const setSidePanelOpen = useCallback(
    (next: boolean) => {
      if (onShowSidePanelChange !== undefined) onShowSidePanelChange(next);
      else setUncontrolledSidePanel(next);
    },
    [onShowSidePanelChange],
  );

  useEffect(() => {
    if (!portrait || !effectiveSidePanelOpen) return;
    const shell = stageShellRef.current;
    const panel = shell?.querySelector<HTMLElement>('[data-slot="player-companion-panel"]');
    if (shell === null || panel == null) return;
    // Only scroll this player, not the entire WebView or the active tab.
    const bottom = panel.getBoundingClientRect().bottom - shell.getBoundingClientRect().bottom;
    if (bottom > 0) shell.scrollTop += bottom;
  }, [portrait, effectiveSidePanelOpen]);

  const [trackedSourceId, setTrackedSourceId] = useState<string | undefined>(source?.id);
  if (source?.id !== trackedSourceId) {
    setTrackedSourceId(source?.id);
    setFit("contain");
    setRotation(0);
    setImageZoom(1);
    setImagePan({ x: 0, y: 0 });
    setImageDragging(false);
    setReport(undefined);
    setArtworkUrl(undefined);
    setWaveformUrl(undefined);
    setCompanionTab(null);
    setBlackVideoDetected(false);
    setRecoveryDismissed(false);
    setActivePopover(null);
    setSnapshotSync((prev) => ({ ...prev, qualityId: null }));
  }

  const updateImageZoom = useCallback(
    (nextZoom: number) => {
      const clamped = clampImageZoom(nextZoom);
      setImageZoom(clamped);
      if (clamped <= 1) {
        setImagePan({ x: 0, y: 0 });
      }
      showOsd(`${Math.round(clamped * 100)}%`);
    },
    [showOsd],
  );

  const resetImageView = useCallback(() => {
    setImageZoom(1);
    setImagePan({ x: 0, y: 0 });
    setRotation(0);
    setFit("contain");
    showOsd(t.player.zoomFit);
  }, [showOsd, t.player.zoomFit]);

  const toggleImageZoom = useCallback(() => {
    setImageZoom((prev) => {
      const next = prev > 1.05 ? 1 : 2;
      if (next <= 1) setImagePan({ x: 0, y: 0 });
      showOsd(next === 1 ? t.player.zoomFit : `${Math.round(next * 100)}%`);
      return next;
    });
  }, [showOsd, t.player.zoomFit]);

  // Interactive scroll-wheel zoom and drag-to-pan for native raster image viewing.
  useEffect(() => {
    if (!isImage) return;
    const shell = stageShellRef.current;
    if (shell === null) return;
    const viewport = shell.querySelector<HTMLElement>('[data-slot="player-viewport"]');
    if (viewport === null) return;

    const interactiveSelector =
      "button, a, input, select, [role='slider'], [role='dialog'], [role='menu'], [data-slot='popover-content'], [data-slot='player-controls'], [data-slot='player-top-overlay']";

    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0) return;
      if (event.target instanceof Element && event.target.closest(interactiveSelector)) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      setImageZoom((prev) => {
        const next = clampImageZoom(prev * factor);
        if (next <= 1) setImagePan({ x: 0, y: 0 });
        showOsd(`${Math.round(next * 100)}%`);
        return next;
      });
    };

    let dragState: { pointerId: number; startX: number; startY: number; origX: number; origY: number } | null = null;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || imageZoom <= 1) return;
      if (event.target instanceof Element && event.target.closest(interactiveSelector)) return;
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origX: imagePan.x,
        origY: imagePan.y,
      };
      setImageDragging(true);
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (dragState === null || event.pointerId !== dragState.pointerId) return;
      setImagePan({
        x: dragState.origX + (event.clientX - dragState.startX),
        y: dragState.origY + (event.clientY - dragState.startY),
      });
    };
    const endDrag = (event: PointerEvent): void => {
      if (dragState === null || event.pointerId !== dragState.pointerId) return;
      dragState = null;
      setImageDragging(false);
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    viewport.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    };
  }, [isImage, imageZoom, imagePan.x, imagePan.y, showOsd, source?.id]);

  const conversionForCurrent =
    source !== undefined && conversion.sourceId === source.id ? conversion : undefined;
  const isConvertedCurrent =
    conversionForCurrent?.status === "completed" ||
    (source !== undefined && session.conversion.hasConverted(source.id));
  const isConvertingCurrent =
    conversionForCurrent?.status === "running" || conversionForCurrent?.status === "switching";

  // Detect audio-playing-with-black-video (e.g. WMV/HEVC video stream unreadable by WebView).
  useEffect(() => {
    if (source === undefined || isImage || audioOnly || isConvertedCurrent || isNativeMpv) return;
    const el = session.player.element;
    if (!(el instanceof HTMLVideoElement)) return;

    let timerId: number | undefined;
    const clearTimer = (): void => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        timerId = undefined;
      }
    };

    const inspect = (fromEvent: boolean): void => {
      if (el.videoWidth > 0) {
        clearTimer();
        if (fromEvent) setBlackVideoDetected(false);
        return;
      }
      const activePlayback = status === "playing" || status === "paused" || status === "buffering";
      if (activePlayback && el.readyState >= 2) {
        if (timerId === undefined) {
          timerId = window.setTimeout(() => {
            timerId = undefined;
            if (el.readyState >= 2 && el.videoWidth === 0) {
              setBlackVideoDetected(true);
            }
          }, BLACK_VIDEO_CHECK_DELAY_MS);
        }
      } else {
        clearTimer();
      }
    };

    const onMediaEvent = (): void => inspect(true);
    inspect(false);
    el.addEventListener("loadedmetadata", onMediaEvent);
    el.addEventListener("loadeddata", onMediaEvent);
    el.addEventListener("playing", onMediaEvent);
    el.addEventListener("resize", onMediaEvent);
    el.addEventListener("timeupdate", onMediaEvent);
    el.addEventListener("emptied", clearTimer);

    return () => {
      clearTimer();
      el.removeEventListener("loadedmetadata", onMediaEvent);
      el.removeEventListener("loadeddata", onMediaEvent);
      el.removeEventListener("playing", onMediaEvent);
      el.removeEventListener("resize", onMediaEvent);
      el.removeEventListener("timeupdate", onMediaEvent);
      el.removeEventListener("emptied", clearTimer);
    };
  }, [source, isImage, audioOnly, isConvertedCurrent, isNativeMpv, status, session.player.element]);

  // Run container/codec compatibility inspection keyed on source ID + audio/video track count
  // so subtitle selection never re-triggers ffprobe / artwork / waveform thrash.
  const tracksRef = useRef(tracks);
  useEffect(() => {
    tracksRef.current = tracks;
  });
  const avTrackSignature = `${tracks.video.length}:${tracks.audio.length}`;

  useEffect(() => {
    if (source === undefined) return;
    let cancelled = false;
    void inspectAndPlan(source, session.platform, tracksRef.current, undefined, {
      nativeMpvActive: isNativeMpv,
    }).then((nextReport) => {
      if (!cancelled) setReport(nextReport);
    });
    return () => {
      cancelled = true;
    };
  }, [source, session.platform, avTrackSignature, isNativeMpv]);

  // Lazily fetch artwork and waveform for audio files when desktop ffmpeg is present.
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
        // Give the browser/WebView plenty of time to consume the blob download.
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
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

  const getFullscreenTarget = useCallback(
    () => stageShellRef.current?.querySelector<HTMLElement>('[data-slot="player-layout"]') ?? stageShellRef.current,
    [],
  );

  const tools = session.platform.mediaTools;
  const mediaToolInput = report?.mediaToolInput;
  const durationSeconds = report?.probe?.info.file.duration;
  const canConvert =
    source !== undefined &&
    mediaToolInput?.path !== undefined &&
    mediaToolInput.path === toMediaToolSourceInput(source)?.path &&
    tools.available.includes("ffmpeg") &&
    (tools.startRemux !== undefined || tools.startTranscode !== undefined);

  const startConversion = useCallback(
    async (mode: "mp4" | TranscodePreset): Promise<void> => {
      if (
        !canConvert ||
        mediaToolInput === undefined ||
        source === undefined ||
        isConvertingCurrent
      ) {
        return;
      }
      const outcome = await session.conversion.start({
        source,
        input: mediaToolInput,
        mode,
        ...(durationSeconds === undefined ? {} : { durationSeconds }),
        onConverted: handleConverted,
      });
      if (outcome.status === "completed") {
        toast({ title: t.inspector.jobCompleteNotice, variant: "success" });
      } else if (outcome.status === "failed") {
        toast({ title: t.inspector.jobFailedNotice(outcome.reason), variant: "danger" });
      }
    },
    [
      canConvert,
      durationSeconds,
      handleConverted,
      isConvertingCurrent,
      mediaToolInput,
      session.conversion,
      source,
      t.inspector,
      toast,
    ],
  );

  const activeBlackVideo = !isImage && !audioOnly && !isConvertedCurrent && blackVideoDetected;

  // Optional desktop auto-convert for incompatible local videos when enabled in Settings.
  useEffect(() => {
    if (
      source === undefined ||
      isImage ||
      isNativeMpv ||
      !canConvert ||
      isConvertingCurrent ||
      isConvertedCurrent ||
      session.conversion.hasConverted(source.id) ||
      autoConvertedSourceRef.current === source.id ||
      !readAutoConvertPreference()
    ) {
      return;
    }
    const needsConversion =
      report?.plan.strategy === "remux" ||
      report?.plan.strategy === "transcode" ||
      activeBlackVideo ||
      status === "error";
    if (!needsConversion) return;
    autoConvertedSourceRef.current = source.id;
    const mode: "mp4" | TranscodePreset =
      report?.plan.strategy === "remux" && tools.startRemux !== undefined
        ? "mp4"
        : "h264-balanced";
    void startConversion(mode);
  }, [
    activeBlackVideo,
    canConvert,
    isConvertedCurrent,
    isConvertingCurrent,
    isImage,
    isNativeMpv,
    report?.plan.strategy,
    session.conversion,
    source,
    startConversion,
    status,
    tools.startRemux,
  ]);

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

  const lyricSlot = subtitles.primary && subtitleSettings.primary.enabled ? "primary" : "secondary";
  const lyricSource = subtitleSettings[lyricSlot].enabled ? subtitles[lyricSlot] : undefined;
  const lyricsCues = useMemo(
    () => (lyricSource?.cues ?? []).filter((cue) => cue.source !== "comment"),
    [lyricSource],
  );
  const lyricDelaySeconds = subtitleSettings[lyricSlot].delayMs / 1000;

  const activeCompanionTab: CompanionTab =
    companionTab ??
    (lyricsCues.length > 0 ? "lyrics" : mergedChapters.length > 0 && !audioOnly ? "chapters" : "queue");

  // Keyboard shortcuts scoped to PlayerScreen.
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
      const failed = () =>
        toast({
          title: zh ? "当前媒体无法执行此操作" : "Action unavailable for this media",
          variant: "danger",
        });
      const run = (fn: () => Promise<unknown>, osdMessage?: string) => {
        event.preventDefault();
        if (osdMessage !== undefined) showOsd(osdMessage);
        void fn().catch(failed);
      };

      if (isImage) {
        switch (key) {
          case "+":
          case "=":
            event.preventDefault();
            updateImageZoom(imageZoom * 1.25);
            return;
          case "-":
            event.preventDefault();
            updateImageZoom(imageZoom / 1.25);
            return;
          case "0":
            event.preventDefault();
            resetImageView();
            return;
          case "r": {
            event.preventDefault();
            const next = (rotation + 90) % 360;
            setRotation(next);
            showOsd(`${t.player.rotateLabel} ${next}°`);
            return;
          }
          case "w":
            event.preventDefault();
            onTogglePageFullscreen();
            return;
          case "f": {
            event.preventDefault();
            if (mobileWindow) {
              onTogglePageFullscreen();
              return;
            }
            const target = getFullscreenTarget();
            if (document.fullscreenElement) {
              void document.exitFullscreen().catch(() => {});
            } else {
              void target?.requestFullscreen?.().catch(() => {});
            }
            return;
          }
          case "arrowleft":
          case "p":
            if (key === "p" || imageZoom <= 1) {
              run(() => session.player.previousEntry(), t.mediaUi.controls.previous ?? "Previous");
            }
            return;
          case "arrowright":
          case "n":
            if (key === "n" || imageZoom <= 1) {
              run(() => session.player.nextEntry(), t.mediaUi.controls.next ?? "Next");
            }
            return;
          case "s":
            run(async () => {
              const image = await controller.captureFrame();
              if (image) handleCapture(image);
              else toast({ title: t.player.captureFailedNotice, variant: "danger" });
            });
            return;
        }
        return;
      }

      switch (key) {
        case "j":
        case "l":
          run(() => controller.seekBy(key === "j" ? -10 : 10), key === "j" ? "-10s" : "+10s");
          break;
        case "n":
          run(() => session.player.nextEntry(), t.mediaUi.controls.next ?? "Next");
          break;
        case "p":
          run(() => session.player.previousEntry(), t.mediaUi.controls.previous ?? "Previous");
          break;
        case "[":
        case "]": {
          const nextRate = Math.max(
            0.25,
            Math.min(4, Math.round((controller.getRate() + (key === "[" ? -0.25 : 0.25)) * 100) / 100),
          );
          run(() => controller.setRate(nextRate), `${nextRate}×`);
          break;
        }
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
            const nextEnabled = !subtitleSettings.primary.enabled;
            setSubtitleSettings((prev) => ({
              ...prev,
              primary: { ...prev.primary, enabled: nextEnabled },
            }));
            showOsd(nextEnabled ? t.player.subtitlesOnOsd : t.player.subtitlesOffOsd);
          } else if (tracks.subtitle.length) {
            const turningOn = !controller.getSnapshot().subtitles.primary;
            run(
              () =>
                controller.selectSubtitleTrack(
                  turningOn ? (tracks.subtitle[0]?.id ?? null) : null,
                  "primary",
                ),
              turningOn ? t.player.subtitlesOnOsd : t.player.subtitlesOffOsd,
            );
          } else {
            setSubtitlesOpen(true);
          }
          break;
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [
    audioOnly,
    controller,
    getFullscreenTarget,
    mobileWindow,
    handleCapture,
    imageZoom,
    isImage,
    onTogglePageFullscreen,
    resetImageView,
    rotation,
    session.player,
    setSubtitleSettings,
    setSubtitlesOpen,
    showOsd,
    source,
    subtitleSettings.primary.enabled,
    subtitles.primary,
    t.mediaUi.controls.next,
    t.mediaUi.controls.previous,
    t.player.captureFailedNotice,
    t.player.rotateLabel,
    t.player.subtitlesOffOsd,
    t.player.subtitlesOnOsd,
    toast,
    tracks.subtitle,
    updateImageZoom,
    zh,
  ]);

  // Idle player route before any media has been opened.
  if (source === undefined) {
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="flex flex-1 flex-col gap-4 p-1">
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
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <ContextMenuItem onSelect={onOpenFile}>{t.actions.openFile}</ContextMenuItem>
          <ContextMenuItem onSelect={onOpenUrl}>{t.actions.openUrl}</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onBrowseLibrary}>{t.player.backToLibrary}</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
  }

  const probeMeta = report?.probe?.info.metadata;
  const resolvedTitle = probeMeta?.title ?? activeTitle;
  const videoTrack =
    report?.probe?.tracks.video.find((track) => !track.isAttachedPicture) ??
    tracks.video.find((track) => !track.isAttachedPicture);
  const mediaBadge = isImage
    ? [
        imageFormatLabel(source).toUpperCase(),
        videoTrack?.width !== undefined && videoTrack.height !== undefined
          ? `${videoTrack.width}×${videoTrack.height}`
          : undefined,
      ]
        .filter((item): item is string => item !== undefined)
        .join(" · ")
    : [
        report?.containerName && report.containerName !== "Unknown"
          ? report.containerName.toUpperCase()
          : undefined,
        videoTrack?.codec ? videoTrack.codec.toUpperCase() : undefined,
        videoTrack?.height ? `${videoTrack.height}p` : undefined,
      ]
        .filter((item): item is string => item !== undefined)
        .slice(0, 3)
        .join(" · ");

  const hasStrategyWarning =
    report !== undefined && report.plan.strategy !== "direct" && !isConvertedCurrent;
  const isErrorState = status === "error" || loadError !== undefined;
  const showRecoveryCard =
    isErrorState ||
    (activeBlackVideo && !recoveryDismissed) ||
    (isConvertingCurrent && !recoveryDismissed);

  const hasConversionDuration =
    durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0;
  const jobPercent = isConvertingCurrent ? (conversionForCurrent?.percent ?? null) : null;
  const conversionProgress =
    conversionForCurrent?.hasDuration || hasConversionDuration || jobPercent === 100
      ? jobPercent
      : null;
  const conversionProgressLabel =
    conversionProgress === null
      ? t.player.convertingPill(null)
      : t.inspector.jobProgress(conversionProgress);

  const cancelConversion = (): void => {
    if (session.conversion.cancel()) {
      toast({ title: t.inspector.jobCancelledNotice, variant: "info" });
    }
  };

  const engineError = transport.error;
  const enginePermissionLocation =
    status === "error" && engineError !== undefined && isFolderPermissionPromptError(engineError)
      ? typeof engineError.details?.["location"] === "string"
        ? engineError.details["location"]
        : source.kind === "file"
          ? source.path
          : undefined
      : undefined;
  const engineHandleId =
    status === "error" && engineError !== undefined && isFolderPermissionPromptError(engineError)
      ? typeof engineError.details?.["handleId"] === "string"
        ? engineError.details["handleId"]
        : undefined
      : undefined;

  const permissionLocation = enginePermissionLocation ?? loadErrorPermissionLocation;
  const permissionHandleId = engineHandleId ?? loadErrorHandleId;

  const handleRetry = (): void => {
    if (onRetryOpen !== undefined) {
      onRetryOpen();
      return;
    }
    void session.player.open(source, { autoplay: true, title: resolvedTitle }).catch(() => {});
  };

  const handleGrantFolderAccess = async (): Promise<void> => {
    const folders = session.platform.localFolders;
    if (folders === undefined) return;
    try {
      let granted = false;
      if (permissionHandleId !== undefined && folders.requestFileHandleAccess !== undefined) {
        granted = await folders.requestFileHandleAccess(permissionHandleId);
      } else if (permissionLocation !== undefined) {
        granted = await folders.requestAccess(permissionLocation);
      }
      if (granted) {
        toast({ title: t.player.folderAccessGranted, variant: "success" });
        handleRetry();
      } else {
        toast({ title: t.player.folderAccessDenied, variant: "warning" });
      }
    } catch {
      toast({ title: t.player.folderAccessDenied, variant: "danger" });
    }
  };

  const permissionErrorAction =
    (permissionLocation !== undefined || permissionHandleId !== undefined) &&
    session.platform.localFolders !== undefined ? (
      <Button
        type="button"
        variant="primary"
        size="sm"
        onClick={() => {
          void handleGrantFolderAccess();
        }}
      >
        {t.player.grantFolderAccess}
      </Button>
    ) : undefined;

  const cycleAbRepeat = (): void => {
    if (abRepeat.a === undefined) controller.markAbStart();
    else if (abRepeat.b === undefined) controller.markAbEnd();
    else controller.clearAbRepeat();
  };

  const recoveryTitle = isConvertingCurrent
    ? t.player.recoveryAutoStarting
    : isImage
      ? t.player.imageErrorTitle
      : activeBlackVideo && !isErrorState
        ? t.player.blackScreenTitle
        : t.player.playbackErrorTitle;

  const recoveryDescription =
    engineError !== undefined
      ? engineError.message
      : loadError !== undefined
        ? loadError
        : isImage
          ? t.player.imageErrorDescription
          : activeBlackVideo
            ? t.player.blackScreenDescription
            : t.player.playbackErrorDescription;

  const recoveryBlockerLabel =
    report?.plan.blocker?.codec ??
    (report?.containerName && report.containerName !== "Unknown" ? report.containerName : undefined);

  const hasSubtitlesActive =
    (subtitles.primary !== undefined && subtitleSettings.primary.enabled) ||
    snapshotSync.primarySubId !== null ||
    (subtitles.secondary !== undefined && subtitleSettings.secondary.enabled) ||
    snapshotSync.secondarySubId !== null;

  const hasMultipleAudioOrQuality = tracks.audio.length > 1 || snapshotSync.qualities.length > 0;

  const togglePopover = (id: Exclude<HudPopoverId, null>) => (open: boolean) => {
    setActivePopover(open ? id : (prev) => (prev === id ? null : prev));
  };

  const hudActions = (
    <div className="flex items-center gap-0.5">
      {/* 1. Speed Popover */}
      <Popover open={activePopover === "speed"} onOpenChange={togglePopover("speed")}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-slot="hud-speed-trigger"
            aria-label={t.mediaUi.rateMenu.triggerAria?.(`${snapshotSync.rate}×`) ?? `${snapshotSync.rate}×`}
            className={cn(
              HUD_BTN_CLASS,
              "tabular-nums",
              snapshotSync.rate !== 1 && "text-(--player-control-active)",
            )}
          >
            {snapshotSync.rate === 1 ? "1×" : `${snapshotSync.rate}×`}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          side="top"
          container={portalContainer}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className={cn("w-44 p-1.5", HUD_POPOVER_CLASS)}
        >
          <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-white/60">
            {t.mediaUi.rateMenu.heading ?? (zh ? "播放倍速" : "Speed")}
          </div>
          <div className="grid grid-cols-1 gap-0.5">
            {RATE_PRESETS.map((rate) => {
              const active = Math.abs(snapshotSync.rate - rate) < 0.01;
              return (
                <button
                  key={rate}
                  type="button"
                  onClick={() => {
                    void controller.setRate(rate).catch(() => {});
                    showOsd(`${rate}×`);
                    setActivePopover(null);
                  }}
                  className={cn(
                    "flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium tabular-nums transition-colors duration-(--motion-fast)",
                    active
                      ? "bg-accent-solid/30 text-white"
                      : "text-white/80 hover:bg-white/10 hover:text-white",
                  )}
                >
                  <span>{rate === 1 ? (zh ? "1× 正常" : "1× Normal") : `${rate}×`}</span>
                  {active ? <CheckIcon className="size-3.5 text-(--player-control-active)" /> : null}
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>

      {/* 2. Subtitles Popover */}
      <Popover open={activePopover === "subtitles"} onOpenChange={togglePopover("subtitles")}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            data-slot="hud-subtitles-trigger"
            aria-label={t.player.subtitlesButton}
            title={t.player.subtitlesButton}
            className={cn(
              "text-(--player-control-foreground) hover:bg-white/15 hover:text-white",
              hasSubtitlesActive && "text-(--player-control-active)",
            )}
          >
            <SubtitlesIcon className="size-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          side="top"
          container={portalContainer}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className={cn("w-64 space-y-2 p-2.5", HUD_POPOVER_CLASS)}
        >
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-white/60">
              {t.player.subtitlesButton}
            </span>
            <button
              type="button"
              onClick={() => {
                setActivePopover(null);
                setSubtitlesOpen(true);
              }}
              className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-(--player-control-active) hover:bg-white/10"
            >
              {t.subtitles.drawerTitle}
            </button>
          </div>
          <div className="max-h-48 space-y-0.5 overflow-y-auto">
            <button
              type="button"
              onClick={() => {
                setSubtitleSettings((prev) => ({
                  ...prev,
                  primary: { ...prev.primary, enabled: false },
                }));
                void controller.selectSubtitleTrack(null, "primary").catch(() => {});
                setActivePopover(null);
              }}
              className={cn(
                "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors duration-(--motion-fast)",
                !hasSubtitlesActive
                  ? "bg-accent-solid/30 font-medium text-white"
                  : "text-white/80 hover:bg-white/10 hover:text-white",
              )}
            >
              <span>{t.mediaUi.subtitleLayer.off ?? (zh ? "关闭" : "Off")}</span>
              {!hasSubtitlesActive ? (
                <CheckIcon className="size-3.5 text-(--player-control-active)" />
              ) : null}
            </button>
            {subtitleOptions.map((opt) => {
              const selected =
                (subtitles.primary?.id === opt.id && subtitleSettings.primary.enabled) ||
                snapshotSync.primarySubId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    if (subtitles.primary?.id === opt.id) {
                      setSubtitleSettings((prev) => ({
                        ...prev,
                        primary: { ...prev.primary, enabled: true },
                      }));
                    } else {
                      void controller.selectSubtitleTrack(opt.id, "primary").catch(() => {});
                    }
                    setActivePopover(null);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-xs transition-colors duration-(--motion-fast)",
                    selected
                      ? "bg-accent-solid/30 font-medium text-white"
                      : "text-white/80 hover:bg-white/10 hover:text-white",
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                  {selected ? (
                    <CheckIcon className="size-3.5 shrink-0 text-(--player-control-active)" />
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="border-t border-white/10 pt-2">
            <button
              type="button"
              onClick={() => {
                setActivePopover(null);
                void openSubtitle("primary");
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-white/15"
            >
              <PlusIcon className="size-3.5" />
              <span>{t.subtitles.loadFile}</span>
            </button>
          </div>
        </PopoverContent>
      </Popover>

      {/* 3. Audio Track & Quality Popover (only when tracks or qualities exist) */}
      {hasMultipleAudioOrQuality ? (
        <Popover open={activePopover === "tracks"} onOpenChange={togglePopover("tracks")}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              data-slot="hud-tracks-trigger"
              aria-label={t.player.audioQualityButton}
              title={t.player.audioQualityButton}
              className="text-(--player-control-foreground) hover:bg-white/15 hover:text-white"
            >
              <VolumeIcon className="size-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            side="top"
            container={portalContainer}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className={cn("w-60 space-y-3 p-2.5", HUD_POPOVER_CLASS)}
          >
            {tracks.audio.length > 1 ? (
              <div className="space-y-1">
                <div className="px-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/60">
                  {t.mediaUi.audioTrackMenu.heading ?? (zh ? "音轨" : "Audio track")}
                </div>
                {tracks.audio.map((track) => {
                  const selected = snapshotSync.audioTrackId === track.id;
                  return (
                    <button
                      key={track.id}
                      type="button"
                      onClick={() => {
                        void controller.selectAudioTrack(track.id).catch(() => {});
                        setActivePopover(null);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-xs",
                        selected
                          ? "bg-accent-solid/30 font-medium text-white"
                          : "text-white/80 hover:bg-white/10 hover:text-white",
                      )}
                    >
                      <span className="truncate">
                        {track.label || track.language || `#${track.index + 1}`}
                      </span>
                      {selected ? (
                        <CheckIcon className="size-3.5 shrink-0 text-(--player-control-active)" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {snapshotSync.qualities.length > 0 ? (
              <div className="space-y-1">
                <div className="px-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/60">
                  {t.mediaUi.qualityMenu.heading ?? (zh ? "清晰度" : "Quality")}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSnapshotSync((prev) => ({ ...prev, qualityId: null }));
                    void controller.selectQuality(null).catch(() => {});
                    setActivePopover(null);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs",
                    snapshotSync.qualityId === null
                      ? "bg-accent-solid/30 font-medium text-white"
                      : "text-white/80 hover:bg-white/10 hover:text-white",
                  )}
                >
                  <span>{t.mediaUi.qualityMenu.auto ?? "Auto"}</span>
                  {snapshotSync.qualityId === null ? (
                    <CheckIcon className="size-3.5 text-(--player-control-active)" />
                  ) : null}
                </button>
                {snapshotSync.qualities.map((q) => {
                  const selected = snapshotSync.qualityId === q.id;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        setSnapshotSync((prev) => ({ ...prev, qualityId: q.id }));
                        void controller.selectQuality(q.id).catch(() => {});
                        setActivePopover(null);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs",
                        selected
                          ? "bg-accent-solid/30 font-medium text-white"
                          : "text-white/80 hover:bg-white/10 hover:text-white",
                      )}
                    >
                      <span>{q.label}</span>
                      {selected ? (
                        <CheckIcon className="size-3.5 text-(--player-control-active)" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </PopoverContent>
        </Popover>
      ) : null}

      {/* 4. Display & Tools Popover (Fit, Rotate, A-B Loop, Bookmarks, Sleep Timer) */}
      <Popover open={activePopover === "tools"} onOpenChange={togglePopover("tools")}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            data-slot="hud-tools-trigger"
            aria-label={t.player.displayToolsButton}
            title={t.player.displayToolsButton}
            className={cn(
              "text-(--player-control-foreground) hover:bg-white/15 hover:text-white",
              (fit !== "contain" || rotation !== 0 || abRepeat.a !== undefined) &&
                "text-(--player-control-active)",
            )}
          >
            <SlidersIcon className="size-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          side="top"
          container={portalContainer}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className={cn("w-72 space-y-3 p-3", HUD_POPOVER_CLASS)}
        >
          {!audioOnly ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-white/60">
                <span>{t.player.videoFitLabel}</span>
                <button
                  type="button"
                  aria-label={`${t.player.rotateLabel} ${rotation}°`}
                  title={t.player.rotateLabel}
                  onClick={() => {
                    const next = (rotation + 90) % 360;
                    setRotation(next);
                    showOsd(`${t.player.rotateLabel} ${next}°`);
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium normal-case text-white/85 hover:bg-white/10"
                >
                  <RotateIcon className="size-3" />
                  <span>{rotation}°</span>
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-white/5 p-1">
                {VIDEO_FIT_MODES.map((mode) => {
                  const active = fit === mode;
                  const label =
                    mode === "contain"
                      ? t.player.fitContain
                      : mode === "cover"
                        ? t.player.fitCover
                        : t.player.fitFill;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setFit(mode);
                        showOsd(label);
                      }}
                      className={cn(
                        "rounded-md py-1 text-xs font-medium transition-colors duration-(--motion-fast)",
                        active
                          ? "bg-accent-solid text-white"
                          : "text-white/75 hover:bg-white/10 hover:text-white",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* A-B Loop + Time & Bookmarks */}
          <div className="grid grid-cols-2 gap-1.5 border-t border-white/10 pt-2.5">
            <button
              type="button"
              onClick={cycleAbRepeat}
              className={cn(
                "inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors duration-(--motion-fast)",
                abRepeat.a !== undefined
                  ? "bg-accent-solid/35 text-white"
                  : "bg-white/10 text-white/85 hover:bg-white/15",
              )}
            >
              <RepeatIcon className="size-3.5" />
              <span className="truncate">{t.player.abLabel(abRepeat.a, abRepeat.b)}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActivePopover(null);
                setTimeNavOpen(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white/85 transition-colors duration-(--motion-fast) hover:bg-white/15"
            >
              <ClockIcon className="size-3.5" />
              <span className="truncate">{zh ? "时间与书签" : "Bookmarks"}</span>
            </button>
          </div>

          {/* Sleep timer quick presets */}
          <div className="space-y-1.5 border-t border-white/10 pt-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-white/60">
              {t.player.sleepTimerLabel}
            </div>
            <SleepTimerPresetGrid session={session} onChosen={() => setActivePopover(null)} />
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );

  const imageStyleVars: CSSProperties | undefined = isImage
    ? ({
        "--luma-img-tx": `${imagePan.x}px`,
        "--luma-img-ty": `${imagePan.y}px`,
        "--luma-img-scale": String(imageZoom),
        "--luma-img-rot": `${rotation}deg`,
      } as CSSProperties)
    : undefined;

  const cycleFitMode = (): void => {
    const idx = VIDEO_FIT_MODES.indexOf(fit);
    const next = VIDEO_FIT_MODES[(idx + 1) % VIDEO_FIT_MODES.length] ?? "contain";
    setFit(next);
    const label =
      next === "contain"
        ? t.player.fitContain
        : next === "cover"
          ? t.player.fitCover
          : t.player.fitFill;
    showOsd(label);
  };

  const fitModeLabel =
    fit === "contain"
      ? t.player.fitContain
      : fit === "cover"
        ? t.player.fitCover
        : t.player.fitFill;

  return (
    <div
      ref={stageShellRef}
      data-slot="player-screen"
      data-portrait={portrait}
      data-fit={fit}
      data-rotation={rotation}
      data-image-mode={isImage ? "true" : "false"}
      data-image-zoomed={isImage && imageZoom > 1 ? "true" : "false"}
      data-image-dragging={imageDragging ? "true" : "false"}
      data-page-fullscreen={pageFullscreen ? "true" : "false"}
      style={imageStyleVars}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        pageFullscreen ? "gap-0" : "gap-2",
      )}
    >
      {subtitleError !== undefined && !pageFullscreen ? (
        <div
          role="alert"
          className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning"
        >
          {subtitleError}
        </div>
      ) : null}

      <PlayerControllerProvider controller={controller}>
        <PlayerLayout
          audioOnly={audioOnly}
          mediaWidth={splitRatio}
          onMediaWidthChange={onSplitRatioChange}
          onMediaWidthCommit={onSplitRatioCommit}
          onCollapseSecondary={() => setSidePanelOpen(false)}
          pageFullscreen={pageFullscreen}
          resizeLabel={t.player.resizeHandleLabel}
          resizeHint={t.player.resizeHandleHint}
          className={cn("min-h-0 flex-1", pageFullscreen ? "" : "gap-2.5")}
          metadata={portrait ? (
            <PortraitControls
              title={resolvedTitle}
              detail={[probeMeta?.artist, probeMeta?.album].filter(Boolean).join(" · ") || mediaBadge}
              chapters={mergedChapters}
              actions={hudActions}
              allowLiveMark={isRemote}
              panelOpen={effectiveSidePanelOpen}
              onTogglePanel={() => setSidePanelOpen(!effectiveSidePanelOpen)}
              nextRepeat={nextRepeat}
              fullscreenTarget={getFullscreenTarget}
              {...(hostFullscreen ? { onNativeFullscreen: handleToggleNativeFullscreen } : {})}
            />
          ) : undefined}
          media={
            <ContextMenu onOpenChange={setContextMenuOpen}>
              <ContextMenuTrigger asChild>
                <div className="h-full w-full min-w-0">
                  <PlayerRoot
                    controller={controller}
                    surface={session.player.element}
                    chapters={mergedChapters}
                    label={resolvedTitle}
                    fullscreenTarget={hostFullscreen ? undefined : getFullscreenTarget}
                    {...(hostFullscreen
                      ? {
                          fullscreenActive: hostFullscreenActive,
                          onToggleFullscreen: handleToggleNativeFullscreen,
                        }
                      : {})}
                    pageFullscreen={pageFullscreen}
                    onTogglePageFullscreen={onTogglePageFullscreen}
                    overlayControls={true}
                    hideDefaultErrorBanner={showRecoveryCard}
                    showReplay={showNativeVideoCutout && !showRecoveryCard}
                    gestures={true}
                    shortcuts={true}
                    mediaShortcuts={!isImage}
                    wheelVolume={!isImage}
                    formatVolumeOsd={t.player.volumeOsd}
                    {...(isImage
                      ? {
                          onSurfaceClick: ({ toggle }) => toggle(),
                          onSurfaceDoubleClick: () => toggleImageZoom(),
                        }
                      : {})}
                    onHudControlsReady={handleHudControlsReady}
                    holdOpen={activePopover !== null || contextMenuOpen}
              osd={osd}
              viewportLabels={t.mediaUi.viewport}
              controlLabels={t.mediaUi.controls}
              onCapture={handleCapture}
              errorAction={permissionErrorAction}
              {...(transport.retryable && isErrorState ? { onRetry: handleRetry } : {})}
              topOverlay={({ visible, isFullscreen, conceal }) => (
                <div
                  data-slot="player-top-overlay"
                  data-visible={visible}
                  inert={!visible}
                  className={cn(
                    "pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-2 pb-6 pt-1.5 text-white transition-opacity duration-(--motion-normal) sm:px-3 sm:pb-10 sm:pt-3",
                    visible ? "opacity-100" : "opacity-0",
                  )}
                >
                  <div
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2",
                      visible && "pointer-events-auto",
                    )}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={(event) => {
                        blurOnPointerClick(event);
                        if (pageFullscreen) onTogglePageFullscreen();
                        else onBack();
                      }}
                      aria-label={backLabel}
                      className={cn(HUD_BTN_CLASS, "shrink-0")}
                    >
                      <ChevronLeftIcon className="size-4" />
                      <span className="hidden sm:inline">
                        {backLabel}
                      </span>
                    </Button>

                    <div className={cn("min-w-0 flex-1", portrait && "invisible")} aria-hidden={portrait}>
                      <div className="flex min-w-0 items-center gap-2">
                        <h2
                          title={resolvedTitle}
                          className="truncate text-sm font-semibold text-white/95"
                        >
                          {resolvedTitle}
                        </h2>
                        {mediaBadge !== "" ? (
                          <span className="hidden shrink-0 rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/80 md:inline">
                            {mediaBadge}
                          </span>
                        ) : null}
                      </div>
                      {probeMeta?.artist !== undefined ? (
                        <p className="truncate text-xs text-white/70">
                          {probeMeta.artist}
                          {probeMeta.album === undefined ? "" : ` · ${probeMeta.album}`}
                        </p>
                      ) : null}
                    </div>

                    <LiveSleepTimerPill session={session} />

                    {abRepeat.a !== undefined ? (
                      <div className="inline-flex shrink-0 items-center rounded-lg border border-white/20 bg-black/50 p-0.5 text-(--player-control-active) backdrop-blur-sm">
                        <button
                          type="button"
                          onClick={cycleAbRepeat}
                          className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium tabular-nums hover:bg-white/10"
                        >
                          <RepeatIcon className="size-3" />
                          <span>
                            {abRepeat.b !== undefined
                              ? `${formatClock(abRepeat.a)}-${formatClock(abRepeat.b)}`
                              : `A ${formatClock(abRepeat.a)}`}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={t.player.abClear}
                          onClick={() => controller.clearAbRepeat()}
                          className="inline-flex size-6 items-center justify-center rounded-md hover:bg-white/10"
                        >
                          <TrashIcon className="size-3" />
                        </button>
                      </div>
                    ) : null}

                    {isConvertingCurrent ? (
                      <button
                        type="button"
                        onClick={() => setInspectorOpen(true)}
                        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-pill border border-white/20 bg-black/60 px-2.5 text-xs font-medium text-(--player-control-active) backdrop-blur-sm"
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 animate-pulse rounded-full bg-(--player-control-active) motion-reduce:animate-none"
                        />
                        <span className="tabular-nums">
                          {t.player.convertingPill(conversionForCurrent?.percent ?? null)}
                        </span>
                      </button>
                    ) : null}
                  </div>

                  <div
                    className={cn(
                      "flex shrink-0 items-center gap-1",
                      visible && "pointer-events-auto",
                    )}
                  >
                    {session.platform.capabilities.alwaysOnTop && onTogglePin !== undefined ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={pinDisabled}
                        aria-pressed={alwaysOnTop}
                        aria-label={t.actions.alwaysOnTop}
                        title={t.actions.alwaysOnTop}
                        onClick={(event) => {
                          blurOnPointerClick(event);
                          onTogglePin();
                        }}
                        className={cn(
                          "text-white/90 hover:bg-white/15 hover:text-white",
                          alwaysOnTop && "bg-white/15 text-(--player-control-active)",
                        )}
                      >
                        <PinIcon className="size-4" />
                      </Button>
                    ) : null}

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t.player.inspectorButton}
                      title={t.player.inspectorButton}
                      onClick={(event) => {
                        blurOnPointerClick(event);
                        setInspectorOpen(true);
                      }}
                      className="relative text-white/90 hover:bg-white/15 hover:text-white"
                    >
                      <InfoIcon className="size-4" />
                      {hasStrategyWarning ? (
                        <span
                          aria-hidden="true"
                          className="absolute right-1 top-1 size-2 rounded-full bg-warning"
                        />
                      ) : null}
                    </Button>

                    {!portrait && !pageFullscreen && !isFullscreen ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-pressed={effectiveSidePanelOpen}
                        aria-label={t.player.sidePanel}
                        title={t.player.sidePanel}
                        onClick={(event) => {
                          blurOnPointerClick(event);
                          setSidePanelOpen(!effectiveSidePanelOpen);
                        }}
                        className={cn(
                          "text-white/90 hover:bg-white/15 hover:text-white",
                          effectiveSidePanelOpen && "bg-white/15 text-(--player-control-active)",
                        )}
                      >
                        <PanelRightIcon className="size-4" />
                      </Button>
                    ) : null}

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      data-slot="hud-hide-button"
                      aria-label={t.player.hideControls}
                      title={t.player.hideControls}
                      onClick={(event) => {
                        blurOnPointerClick(event);
                        conceal();
                      }}
                      className="text-white/90 hover:bg-white/15 hover:text-white"
                    >
                      <EyeOffIcon className="size-4" />
                    </Button>
                  </div>
                </div>
              )}
              controls={({ visible }) =>
                isImage ? (
                  <div
                    data-slot="player-controls"
                    data-image-controls="true"
                    data-visible={visible}
                    data-overlay="true"
                    role="group"
                    aria-label={t.mediaUi.controls.region ?? "Image controls"}
                    inert={!visible}
                    className={cn(
                      "pointer-events-none absolute inset-x-0 bottom-0 z-10 shrink-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-2 pb-2 pt-8 text-(--player-control-foreground) transition-opacity duration-(--motion-normal) sm:px-4 sm:pb-3 sm:pt-12",
                      visible ? "opacity-100" : "opacity-0",
                    )}
                  >
                    <div
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2",
                        visible && "pointer-events-auto",
                      )}
                    >
                      <div className="flex shrink-0 items-center gap-0.5">
                        <PreviousButton
                          onVideo={true}
                          {...(t.mediaUi.controls.previous
                            ? { label: t.mediaUi.controls.previous }
                            : {})}
                        />
                        <NextButton
                          onVideo={true}
                          {...(t.mediaUi.controls.next ? { label: t.mediaUi.controls.next } : {})}
                        />
                      </div>

                      <div className="flex items-center gap-1 rounded-xl border border-white/15 bg-black/55 px-1.5 py-0.5 backdrop-blur-md">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          data-slot="image-zoom-out"
                          aria-label={t.player.zoomOut}
                          title={t.player.zoomOut}
                          disabled={imageZoom <= MIN_IMAGE_ZOOM}
                          onClick={(event) => {
                            blurOnPointerClick(event);
                            updateImageZoom(imageZoom / 1.25);
                          }}
                          className="text-white/90 hover:bg-white/15 hover:text-white"
                        >
                          <ZoomOutIcon className="size-4" />
                        </Button>

                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-slot="image-zoom-reset"
                          aria-label={t.player.zoomReset}
                          title={t.player.zoomReset}
                          onClick={(event) => {
                            blurOnPointerClick(event);
                            resetImageView();
                          }}
                          className="h-7 min-w-13 px-2 font-mono text-xs font-medium tabular-nums text-white/95 hover:bg-white/15 hover:text-white"
                        >
                          {Math.abs(imageZoom - 1) < 0.01 && rotation === 0 && fit === "contain"
                            ? t.player.zoomFit
                            : `${Math.round(imageZoom * 100)}%`}
                        </Button>

                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          data-slot="image-zoom-in"
                          aria-label={t.player.zoomIn}
                          title={t.player.zoomIn}
                          disabled={imageZoom >= MAX_IMAGE_ZOOM}
                          onClick={(event) => {
                            blurOnPointerClick(event);
                            updateImageZoom(imageZoom * 1.25);
                          }}
                          className="text-white/90 hover:bg-white/15 hover:text-white"
                        >
                          <ZoomInIcon className="size-4" />
                        </Button>

                        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-white/15" />

                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          data-slot="image-rotate"
                          aria-label={`${t.player.rotateLabel} ${rotation}°`}
                          title={t.player.rotateLabel}
                          onClick={(event) => {
                            blurOnPointerClick(event);
                            const next = (rotation + 90) % 360;
                            setRotation(next);
                            showOsd(`${t.player.rotateLabel} ${next}°`);
                          }}
                          className={cn(
                            "text-white/90 hover:bg-white/15 hover:text-white",
                            rotation !== 0 && "text-(--player-control-active)",
                          )}
                        >
                          <RotateIcon className="size-4" />
                        </Button>

                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-slot="image-fit-mode"
                          aria-label={`${t.player.videoFitLabel}: ${fitModeLabel}`}
                          title={t.player.videoFitLabel}
                          onClick={(event) => {
                            blurOnPointerClick(event);
                            cycleFitMode();
                          }}
                          className={cn(
                            "hidden h-7 px-2 text-xs font-medium text-white/90 hover:bg-white/15 hover:text-white sm:inline-flex",
                            fit !== "contain" && "text-(--player-control-active)",
                          )}
                        >
                          {fitModeLabel}
                        </Button>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <ScreenshotButton
                          onCapture={handleCapture}
                          onVideo={true}
                          label={t.player.saveImage}
                          {...(t.mediaUi.controls.screenshotFailed
                            ? { failedMessage: t.mediaUi.controls.screenshotFailed }
                            : {})}
                          className="luma-extra-control"
                        />
                        {!mobileWindow ? (
                          <PageFullscreenButton
                            active={pageFullscreen}
                            onToggle={onTogglePageFullscreen}
                            onVideo={true}
                            {...(t.mediaUi.controls.enterPageFullscreen
                              ? { enterLabel: t.mediaUi.controls.enterPageFullscreen }
                              : {})}
                            {...(t.mediaUi.controls.exitPageFullscreen
                              ? { exitLabel: t.mediaUi.controls.exitPageFullscreen }
                              : {})}
                            className="luma-extra-control"
                          />
                        ) : null}
                        <FullscreenButton
                          onVideo={true}
                          fullscreenTarget={getFullscreenTarget}
                          {...(mobileWindow ? {
                            fullscreenActive: pageFullscreen,
                            onToggleFullscreen: onTogglePageFullscreen,
                          } : {})}
                          {...(t.mediaUi.controls.enterFullscreen
                            ? { enterLabel: t.mediaUi.controls.enterFullscreen }
                            : {})}
                          {...(t.mediaUi.controls.exitFullscreen
                            ? { exitLabel: t.mediaUi.controls.exitFullscreen }
                            : {})}
                        />
                      </div>
                    </div>
                  </div>
                ) : portrait ? null : (
                  <PlaybackControls
                    visible={visible}
                    audioOnly={audioOnly}
                    allowLiveMark={isRemote}
                    pageFullscreen={pageFullscreen}
                    {...(mobileWindow ? {} : { onTogglePageFullscreen })}
                    fullscreenTarget={hostFullscreen ? undefined : getFullscreenTarget}
                    {...(hostFullscreen
                      ? {
                          fullscreenActive: hostFullscreenActive,
                          onToggleFullscreen: handleToggleNativeFullscreen,
                        }
                      : {})}
                    frame={session.player}
                    chapters={mergedChapters}
                    onCapture={handleCapture}
                    actions={hudActions}
                  />
                )
              }
              overlay={
                <>
                  {audioOnly ? (
                    <div className={cn("pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-5 bg-gradient-to-br from-accent/20 via-zinc-950 to-black p-6", !portrait && "pb-24")}>
                      {artworkUrl === undefined ? (
                        <div className="flex size-32 items-center justify-center rounded-2xl border border-white/10 bg-white/5 shadow-2xl backdrop-blur-sm">
                          <MusicIcon className="size-14 text-(--player-control-active)" />
                        </div>
                      ) : (
                        <img
                          src={artworkUrl}
                          alt=""
                          className={cn("rounded-2xl object-contain shadow-2xl", portrait ? "min-h-0 max-w-full" : "max-h-[55%] max-w-[65%]")}
                        />
                      )}
                      {waveformUrl !== undefined ? (
                        <img
                          src={waveformUrl}
                          alt=""
                          className="h-14 w-full max-w-md object-contain opacity-85"
                        />
                      ) : null}
                    </div>
                  ) : isImage ? null : (
                    <LiveSubtitleOverlay
                      controller={controller}
                      subtitles={subtitles}
                      settings={subtitleSettings}
                    />
                  )}

                  {showRecoveryCard ? (
                    <div
                      data-slot="playback-recovery"
                      role={isErrorState || activeBlackVideo ? "alert" : "status"}
                      className="pointer-events-auto absolute inset-0 z-20 flex items-center justify-center bg-black/75 p-4 pb-24 backdrop-blur-sm"
                    >
                      <div className="w-full max-w-md space-y-3 rounded-2xl border border-border bg-surface-elevated/95 p-5 text-text shadow-2xl">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <h3 className="text-base font-semibold text-text">{recoveryTitle}</h3>
                            <p className="text-sm leading-relaxed text-text-muted">
                              {recoveryDescription}
                            </p>
                          </div>
                          {recoveryBlockerLabel !== undefined ? (
                            <span className="shrink-0 rounded-pill border border-warning/35 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning">
                              {recoveryBlockerLabel}
                            </span>
                          ) : null}
                        </div>

                        {isConvertingCurrent ? (
                          <div className="space-y-2 pt-1">
                            <div className="flex items-center justify-between text-xs text-text-muted">
                              <span className="tabular-nums">{conversionProgressLabel}</span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={
                                  conversionForCurrent?.status === "switching" ||
                                  jobPercent === 100
                                }
                                onClick={cancelConversion}
                              >
                                {t.inspector.cancelJob}
                              </Button>
                            </div>
                            <Progress
                              label={conversionProgressLabel}
                              value={conversionProgress}
                              max={100}
                            />
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {permissionErrorAction}

                            {canConvert &&
                            report?.plan.strategy === "remux" &&
                            tools.startRemux !== undefined ? (
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                onClick={() => void startConversion("mp4")}
                              >
                                {t.inspector.remuxToMp4}
                              </Button>
                            ) : null}

                            {canConvert && tools.startTranscode !== undefined ? (
                              <Button
                                type="button"
                                variant={
                                  report?.plan.strategy === "remux" &&
                                  tools.startRemux !== undefined
                                    ? "secondary"
                                    : "primary"
                                }
                                size="sm"
                                onClick={() => void startConversion("h264-balanced")}
                              >
                                {t.inspector.transcodeH264}
                              </Button>
                            ) : null}

                            {canConvert &&
                            report?.plan.strategy !== "remux" &&
                            tools.startRemux !== undefined ? (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => void startConversion("mp4")}
                              >
                                {t.inspector.remuxToMp4}
                              </Button>
                            ) : null}

                            {(transport.retryable || isImage) && isErrorState ? (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={handleRetry}
                              >
                                {t.mediaUi.viewport.retry ?? "Try again"}
                              </Button>
                            ) : null}

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setInspectorOpen(true)}
                            >
                              {t.player.openInspectorAction}
                            </Button>

                            {!isErrorState ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setRecoveryDismissed(true)}
                              >
                                {t.player.dismissRecovery}
                              </Button>
                            ) : null}
                          </div>
                        )}

                        {!isImage &&
                        !canConvert &&
                        !isConvertingCurrent &&
                        permissionErrorAction === undefined ? (
                          <p className="text-xs text-text-muted">{t.player.desktopFfmpegHint}</p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </>
              }
              className={cn(
                "luma-player-stage h-full",
                pageFullscreen ? "rounded-none" : "rounded-2xl border border-border shadow-xl",
              )}
            />
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent
                container={portalContainer}
                onCloseAutoFocus={(event) => event.preventDefault()}
                className="w-56"
              >
                {isImage ? (
                  <>
                    <ContextMenuItem
                      disabled={imageZoom >= MAX_IMAGE_ZOOM}
                      onSelect={() => updateImageZoom(imageZoom * 1.25)}
                    >
                      {t.player.zoomIn}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={imageZoom <= MIN_IMAGE_ZOOM}
                      onSelect={() => updateImageZoom(imageZoom / 1.25)}
                    >
                      {t.player.zoomOut}
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={resetImageView}>
                      {t.player.zoomReset}
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => {
                        const next = (rotation + 90) % 360;
                        setRotation(next);
                        showOsd(`${t.player.rotateLabel} ${next}°`);
                      }}
                    >
                      {t.contextMenu.rotate90}
                    </ContextMenuItem>
                    <ContextMenuSub>
                      <ContextMenuSubTrigger>{t.player.videoFitLabel}</ContextMenuSubTrigger>
                      <ContextMenuSubContent container={portalContainer} className="w-40">
                        <ContextMenuRadioGroup
                          value={fit}
                          onValueChange={(value) => {
                            const next = value as (typeof VIDEO_FIT_MODES)[number];
                            setFit(next);
                            showOsd(
                              next === "contain"
                                ? t.player.fitContain
                                : next === "cover"
                                  ? t.player.fitCover
                                  : t.player.fitFill,
                            );
                          }}
                        >
                          <ContextMenuRadioItem value="contain">
                            {t.player.fitContain}
                          </ContextMenuRadioItem>
                          <ContextMenuRadioItem value="cover">
                            {t.player.fitCover}
                          </ContextMenuRadioItem>
                          <ContextMenuRadioItem value="fill">
                            {t.player.fitFill}
                          </ContextMenuRadioItem>
                        </ContextMenuRadioGroup>
                      </ContextMenuSubContent>
                    </ContextMenuSub>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      disabled={controller.getQueue().entries.length <= 1}
                      onSelect={() => {
                        void session.player.previousEntry().catch(() => {});
                      }}
                    >
                      {t.mediaUi.controls.previous ?? "Previous"}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={controller.getQueue().entries.length <= 1}
                      onSelect={() => {
                        void session.player.nextEntry().catch(() => {});
                      }}
                    >
                      {t.mediaUi.controls.next ?? "Next"}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      onSelect={() => {
                        void controller
                          .captureFrame()
                          .then((image) => {
                            if (image) handleCapture(image);
                            else toast({ title: t.player.captureFailedNotice, variant: "danger" });
                          })
                          .catch(() => {
                            toast({ title: t.player.captureFailedNotice, variant: "danger" });
                          });
                      }}
                    >
                      {t.player.saveImage}
                    </ContextMenuItem>
                  </>
                ) : (
                  <>
                    <ContextMenuItem
                      onSelect={() => {
                        void controller.togglePlay().catch(() => {});
                      }}
                    >
                      {status === "playing"
                        ? (t.mediaUi.controls.pause ?? "Pause")
                        : (t.mediaUi.controls.play ?? "Play")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={controller.getQueue().entries.length <= 1}
                      onSelect={() => {
                        void session.player.previousEntry().catch(() => {});
                      }}
                    >
                      {t.mediaUi.controls.previous ?? "Previous"}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={controller.getQueue().entries.length <= 1}
                      onSelect={() => {
                        void session.player.nextEntry().catch(() => {});
                      }}
                    >
                      {t.mediaUi.controls.next ?? "Next"}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      onSelect={() => {
                        void controller.seekBy(-10).catch(() => {});
                        showOsd("-10s");
                      }}
                    >
                      {t.contextMenu.seekBack10}
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => {
                        void controller.seekBy(10).catch(() => {});
                        showOsd("+10s");
                      }}
                    >
                      {t.contextMenu.seekForward10}
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => {
                        void controller.toggleMute().catch(() => {});
                      }}
                    >
                      {volume.muted
                        ? (t.mediaUi.controls.unmute ?? "Unmute")
                        : (t.mediaUi.controls.mute ?? "Mute")}
                    </ContextMenuItem>
                    <ContextMenuSub>
                      <ContextMenuSubTrigger>{t.contextMenu.playbackSpeed}</ContextMenuSubTrigger>
                      <ContextMenuSubContent container={portalContainer} className="w-36">
                        <ContextMenuRadioGroup
                          value={String(snapshotSync.rate)}
                          onValueChange={(value) => {
                            const rate = Number(value);
                            if (!Number.isFinite(rate)) return;
                            void controller.setRate(rate).catch(() => {});
                            showOsd(`${rate}×`);
                          }}
                        >
                          {RATE_PRESETS.map((rate) => (
                            <ContextMenuRadioItem key={rate} value={String(rate)}>
                              {rate === 1 ? (zh ? "1× 正常" : "1× Normal") : `${rate}×`}
                            </ContextMenuRadioItem>
                          ))}
                        </ContextMenuRadioGroup>
                      </ContextMenuSubContent>
                    </ContextMenuSub>
                    {!audioOnly ? (
                      <ContextMenuSub>
                        <ContextMenuSubTrigger>
                          {t.contextMenu.displayAndRotate}
                        </ContextMenuSubTrigger>
                        <ContextMenuSubContent container={portalContainer} className="w-44">
                          <ContextMenuRadioGroup
                            value={fit}
                            onValueChange={(value) => {
                              const next = value as (typeof VIDEO_FIT_MODES)[number];
                              setFit(next);
                              showOsd(
                                next === "contain"
                                  ? t.player.fitContain
                                  : next === "cover"
                                    ? t.player.fitCover
                                    : t.player.fitFill,
                              );
                            }}
                          >
                            <ContextMenuRadioItem value="contain">
                              {t.player.fitContain}
                            </ContextMenuRadioItem>
                            <ContextMenuRadioItem value="cover">
                              {t.player.fitCover}
                            </ContextMenuRadioItem>
                            <ContextMenuRadioItem value="fill">
                              {t.player.fitFill}
                            </ContextMenuRadioItem>
                          </ContextMenuRadioGroup>
                          <ContextMenuSeparator />
                          <ContextMenuItem
                            onSelect={() => {
                              const next = (rotation + 90) % 360;
                              setRotation(next);
                              showOsd(`${t.player.rotateLabel} ${next}°`);
                            }}
                          >
                            {t.contextMenu.rotate90}
                          </ContextMenuItem>
                        </ContextMenuSubContent>
                      </ContextMenuSub>
                    ) : null}
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => setSubtitlesOpen(true)}>
                      {t.subtitles.drawerTitle}
                    </ContextMenuItem>
                    {!audioOnly ? (
                      <ContextMenuItem
                        onSelect={() => {
                          void controller
                            .captureFrame()
                            .then((image) => {
                              if (image) handleCapture(image);
                              else toast({ title: t.player.captureFailedNotice, variant: "danger" });
                            })
                            .catch(() => {
                              toast({ title: t.player.captureFailedNotice, variant: "danger" });
                            });
                        }}
                      >
                        {t.mediaUi.controls.screenshot ?? (zh ? "截图" : "Screenshot")}
                      </ContextMenuItem>
                    ) : null}
                  </>
                )}
                <ContextMenuItem onSelect={() => setInspectorOpen(true)}>
                  {t.player.inspectorButton}
                </ContextMenuItem>
                {!pageFullscreen ? (
                  <ContextMenuItem onSelect={() => setSidePanelOpen(!effectiveSidePanelOpen)}>
                    {t.player.sidePanel}
                  </ContextMenuItem>
                ) : null}
                <ContextMenuSeparator />
                <ContextMenuItem
                  onSelect={() => {
                    hudControlsRef.current?.toggle();
                  }}
                >
                  {t.contextMenu.toggleHud}
                </ContextMenuItem>
                {!mobileWindow ? (
                  <ContextMenuItem onSelect={onTogglePageFullscreen}>
                    {pageFullscreen ? t.player.exitPageFullscreen : t.player.enterPageFullscreen}
                  </ContextMenuItem>
                ) : null}
                <ContextMenuItem
                  onSelect={() => {
                    if (hostFullscreen) {
                      handleToggleNativeFullscreen();
                      return;
                    }
                    const target = getFullscreenTarget();
                    if (document.fullscreenElement) {
                      void document.exitFullscreen().catch(() => {});
                    } else if (target !== null && typeof target.requestFullscreen === "function") {
                      void target.requestFullscreen().catch(() => {});
                    } else {
                      void controller.toggleFullscreen(false).catch(() => {});
                    }
                  }}
                >
                  {(hostFullscreen
                    ? hostFullscreenActive
                    : typeof document !== "undefined" && Boolean(document.fullscreenElement))
                    ? (t.mediaUi.controls.exitFullscreen ?? "Exit fullscreen")
                    : (t.mediaUi.controls.enterFullscreen ?? "Fullscreen")}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={onBack}>{t.player.backToLibrary}</ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          }
          secondary={
            effectiveSidePanelOpen && !pageFullscreen ? (
              <CompanionPanel
                session={session}
                activeTab={activeCompanionTab}
                onTabChange={setCompanionTab}
                lyricsCues={lyricsCues}
                lyricDelaySeconds={lyricDelaySeconds}
                chapters={mergedChapters}
                onOpenSubtitle={() => void openSubtitle("primary")}
                onOpenFile={onOpenFile}
                onPlaylistSaved={onPlaylistSaved}
              />
            ) : undefined
          }
        />
      </PlayerControllerProvider>

      {/* Hidden-trigger Time & Bookmarks dialog keeps G / Ctrl+T active in every view */}
      <TimeNavigation
        session={session}
        source={source}
        open={timeNavOpen}
        onOpenChange={setTimeNavOpen}
        hideTrigger
        portalContainer={portalContainer}
      />

      {/* Dual Subtitle Studio Drawer (portaled into fullscreen container when active) */}
      <Drawer open={subtitlesOpen} onOpenChange={setSubtitlesOpen}>
        <DrawerContent
          side="right"
          closeLabel={t.actions.close}
          portalContainer={portalContainer}
          className="flex w-full max-w-md flex-col gap-4 overflow-y-auto"
        >
          <div className="min-w-0 space-y-1 pe-8">
            <DrawerTitle className="flex items-center gap-2 text-base font-semibold">
              <SubtitlesIcon className="shrink-0 text-accent" />
              <span>{t.subtitles.drawerTitle}</span>
            </DrawerTitle>
            <DrawerDescription className="text-xs text-text-muted">
              {t.subtitles.drawerSubtitle}
            </DrawerDescription>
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
                      labels={t.mediaUi.subtitleLayer}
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
                          if (isNativeMpv && slot === "secondary") {
                            void session.platform.mpv
                              ?.command({
                                action: "select-subtitle-track",
                                id: null,
                                secondary: true,
                              })
                              .catch(() => {});
                          }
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
                        if (isNativeMpv && slot === "secondary") {
                          const numericId = parseMpvTrackNumericId(nextId);
                          void session.platform.mpv
                            ?.command({
                              action: "select-subtitle-track",
                              id: numericId,
                              secondary: true,
                            })
                            .then(() => {
                              setSubtitles((prev) => {
                                if (!loaded || prev[slot] !== loaded) return prev;
                                const next = { ...prev };
                                delete next[slot];
                                return next;
                              });
                            })
                            .catch(() =>
                              toast({ title: t.subtitles.parseError, variant: "danger" }),
                            );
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
        portalContainer={portalContainer}
      />
    </div>
  );
}

// --- Isolated leaf components so 4Hz timeupdate & 1Hz sleep ticks never re-render PlayerScreen ---

function LiveSubtitleOverlay({
  controller,
  subtitles,
  settings,
}: {
  readonly controller: PlayerController;
  readonly subtitles: SubtitleSession["subtitles"];
  readonly settings: SubtitleSession["subtitleSettings"];
}) {
  const currentTime = useCurrentTime(controller);
  const cues = useMemo(
    () => ({
      primary: subtitles.primary?.cues ?? [],
      secondary: subtitles.secondary?.cues ?? [],
    }),
    [subtitles.primary?.cues, subtitles.secondary?.cues],
  );
  return (
    <SubtitleOverlay
      cues={cues}
      settings={settings}
      currentTime={currentTime}
      {...(subtitles.primary?.documentStyle === undefined
        ? {}
        : { primaryDocumentStyle: subtitles.primary.documentStyle })}
      {...(subtitles.secondary?.documentStyle === undefined
        ? {}
        : { secondaryDocumentStyle: subtitles.secondary.documentStyle })}
      announce={subtitles.primary !== undefined}
    />
  );
}

function LiveSleepTimerPill({ session }: { readonly session: LumaSession }) {
  const { t } = useI18n();
  const { deadline, remaining } = useSleepTimerState(session);
  if (deadline === null) return null;
  return (
    <button
      type="button"
      aria-label={t.player.sleepTimerCancel}
      onClick={() => session.sleepTimer.start(0)}
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-pill border border-white/20 bg-black/55 px-2.5 text-xs font-medium tabular-nums text-white hover:bg-black/75"
    >
      <ClockIcon className="size-3.5 text-(--player-control-active)" />
      <span>{formatClock(remaining)} ×</span>
    </button>
  );
}

function SleepTimerPresetGrid({
  session,
  onChosen,
}: {
  readonly session: LumaSession;
  readonly onChosen: () => void;
}) {
  const { t } = useI18n();
  const { deadline, remaining } = useSleepTimerState(session);
  return (
    <div className="space-y-1.5">
      {deadline !== null ? (
        <div className="flex items-center justify-between rounded-lg bg-accent-solid/25 px-2.5 py-1.5 text-xs text-white">
          <span className="tabular-nums">{formatClock(remaining)}</span>
          <button
            type="button"
            onClick={() => {
              session.sleepTimer.start(0);
              onChosen();
            }}
            className="font-medium text-(--player-control-active) hover:underline"
          >
            {t.player.sleepTimerOff}
          </button>
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-1">
        {SLEEP_PRESETS.map((mins) => (
          <button
            key={mins}
            type="button"
            onClick={() => {
              session.sleepTimer.start(mins);
              onChosen();
            }}
            className="rounded-lg bg-white/10 py-1.5 text-xs font-medium text-white/85 transition-colors duration-(--motion-fast) hover:bg-white/20 hover:text-white"
          >
            {t.player.sleepTimerMinutes(mins)}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            session.sleepTimer.start(0);
            onChosen();
          }}
          className="rounded-lg bg-white/5 py-1.5 text-xs font-medium text-white/65 transition-colors duration-(--motion-fast) hover:bg-white/15 hover:text-white"
        >
          {t.player.sleepTimerOff}
        </button>
      </div>
    </div>
  );
}

interface CompanionPanelProps {
  readonly session: LumaSession;
  readonly activeTab: CompanionTab;
  readonly onTabChange: (tab: CompanionTab) => void;
  readonly lyricsCues: readonly Cue[];
  readonly lyricDelaySeconds: number;
  readonly chapters: readonly Chapter[];
  readonly onOpenSubtitle: () => void;
  readonly onOpenFile: () => void;
  readonly onPlaylistSaved?: () => void;
}

function CompanionPanel({
  session,
  activeTab,
  onTabChange,
  lyricsCues,
  lyricDelaySeconds,
  chapters,
  onOpenSubtitle,
  onOpenFile,
  onPlaylistSaved,
}: CompanionPanelProps) {
  const { t } = useI18n();
  return (
    <div
      data-slot="player-companion-panel"
      className="flex h-full min-h-0 flex-col rounded-2xl border border-border bg-surface p-3.5"
    >
      <Tabs
        value={activeTab}
        onValueChange={(value) => onTabChange(value as CompanionTab)}
        className="flex min-h-0 flex-1 flex-col gap-3"
      >
        <TabsList className="grid w-full shrink-0 grid-cols-3">
          <TabsTrigger value="queue">{t.player.sidePanelQueue}</TabsTrigger>
          <TabsTrigger value="lyrics">{t.player.sidePanelLyrics}</TabsTrigger>
          <TabsTrigger value="chapters">{t.player.sidePanelChapters}</TabsTrigger>
        </TabsList>

        <TabsContent value="queue" className="mt-0 flex min-h-0 flex-1 flex-col gap-2.5">
          <CompanionQueueTab
            session={session}
            onOpenFile={onOpenFile}
            onPlaylistSaved={onPlaylistSaved}
          />
        </TabsContent>

        <TabsContent value="lyrics" className="mt-0 flex min-h-0 flex-1 flex-col">
          <LiveLyricsPanel
            controller={session.player.controller}
            cues={lyricsCues}
            delaySeconds={lyricDelaySeconds}
            onOpenSubtitle={onOpenSubtitle}
          />
        </TabsContent>

        <TabsContent value="chapters" className="mt-0 flex min-h-0 flex-1 flex-col">
          <LiveChaptersPanel controller={session.player.controller} chapters={chapters} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function CompanionQueueTab({
  session,
  onOpenFile,
  onPlaylistSaved,
}: {
  readonly session: LumaSession;
  readonly onOpenFile: () => void;
  readonly onPlaylistSaved?: () => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const { toast } = useToast();
  const { controller } = session.player;
  const queue = usePlayerQueue(controller);
  const [saving, setSaving] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const ordered = useMemo(() => orderedEntries(queue), [queue]);
  const currentId = queue.currentId;

  const { views, items } = useMemo(() => {
    const playlistItems: PlaylistItemInit[] = [];
    const entryViews: QueueEntryView[] = ordered.map((entry) => {
      const artist = entry.source.kind === "playlist-entry" ? entry.source.artist : undefined;
      const resolved = resolveTarget(entry.source);
      const title = entry.title ?? resolved.displayName;
      if (resolved.kind === "file" || resolved.kind === "url") {
        playlistItems.push({
          title,
          location: resolved.kind === "file" ? resolved.path : resolved.url,
          ...(artist === undefined ? {} : { artist }),
          ...(entry.duration === undefined ? {} : { durationSeconds: entry.duration }),
          ...(resolved.kind === "url" && resolved.stream ? { isStream: true } : {}),
        });
      }
      return {
        id: entry.id,
        title,
        ...(entry.duration === undefined ? {} : { duration: entry.duration }),
        ...(artist === undefined ? {} : { subtitle: artist }),
      };
    });
    return { views: entryViews, items: playlistItems };
  }, [ordered]);

  const repeatLabel =
    queue.repeat === "all"
      ? t.queue.repeatAll
      : queue.repeat === "one"
        ? t.queue.repeatOne
        : t.queue.repeatOff;

  const canSave = !saving && items.length > 0 && items.length <= MAX_PLAYLIST_ITEMS;

  const handleSaveAsPlaylist = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    const timestamp = new Date().toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
    const name = (zh ? "播放队列 " : "Queue ") + timestamp;
    try {
      await session.library.createPlaylist({ name, items });
      onPlaylistSaved?.();
      toast({ title: t.queue.savedPlaylistNotice(name), variant: "success" });
    } catch {
      toast({ title: zh ? "播放列表保存失败" : "Could not save playlist", variant: "danger" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={queue.shuffle.enabled ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={queue.shuffle.enabled}
            disabled={ordered.length < 2 && !queue.shuffle.enabled}
            onClick={() => controller.setShuffle(!queue.shuffle.enabled)}
            className="h-7 gap-1 px-2 text-xs"
          >
            <ShuffleIcon className="size-3.5" />
            <span>{t.queue.shuffle}</span>
          </Button>
          <Button
            type="button"
            variant={queue.repeat !== "off" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => controller.setRepeat(nextRepeat(queue.repeat))}
            className="h-7 gap-1 px-2 text-xs"
          >
            <RepeatIcon className="size-3.5" />
            <span>{repeatLabel}</span>
          </Button>
        </div>
        <span className="rounded-pill bg-background px-2 py-0.5 text-xs font-medium tabular-nums text-text-muted">
          {ordered.length}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-background/50">
        <QueueView
          entries={views}
          currentId={currentId}
          height="fill"
          {...(zh
            ? {
                labels: {
                  untitled: "未命名曲目",
                  playing: "当前播放",
                  moveUp: (title: string) => `上移「${title}」`,
                  moveDown: (title: string) => `下移「${title}」`,
                  remove: (title: string) => `从队列移除「${title}」`,
                },
              }
            : {})}
          label={t.queue.title}
          onSelect={(id) => {
            void session.player.jumpToEntry(id).catch(() => {
              toast({
                title: zh ? "无法切换到此项目" : "Could not jump to this item",
                variant: "danger",
              });
            });
          }}
          onRemove={(id) => {
            try {
              controller.removeFromQueue(id);
            } catch {
              toast({
                title: zh ? "无法移除队列项目" : "Could not remove queue item",
                variant: "danger",
              });
            }
          }}
          onMove={(id, toIndex) => {
            controller.moveInQueue(id, toIndex);
          }}
          emptyState={
            <EmptyState
              title={t.queue.emptyTitle}
              description={t.queue.emptyBody}
              action={
                <Button type="button" size="sm" variant="secondary" onClick={onOpenFile}>
                  {t.player.idleOpenFile}
                </Button>
              }
              className="py-10"
            />
          }
        />
      </div>

      {ordered.length > 0 ? (
        <div className="flex shrink-0 items-center justify-between gap-2 pt-0.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!canSave}
            onClick={() => void handleSaveAsPlaylist()}
            className="h-7 gap-1 px-2 text-xs"
          >
            <PlusIcon className="size-3.5" />
            <span>{t.queue.saveAsPlaylist}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setConfirmClearOpen(true)}
            className="h-7 gap-1 px-2 text-xs text-danger"
          >
            <TrashIcon className="size-3.5" />
            <span>{t.queue.clear}</span>
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmClearOpen}
        onOpenChange={setConfirmClearOpen}
        title={t.queue.clear}
        description={t.queue.clearConfirm}
        confirmLabel={t.queue.clear}
        destructive
        onConfirm={() => {
          controller.clearQueue();
        }}
      />
    </>
  );
}

function LiveLyricsPanel({
  controller,
  cues,
  delaySeconds,
  onOpenSubtitle,
}: {
  readonly controller: PlayerController;
  readonly cues: readonly Cue[];
  readonly delaySeconds: number;
  readonly onOpenSubtitle: () => void;
}) {
  const { t } = useI18n();
  const currentTime = useCurrentTime(controller);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);
  const userScrollingUntilRef = useRef<number>(0);

  const activeIndex = useMemo(
    () => findActiveCueIndex(cues, currentTime - delaySeconds),
    [cues, currentTime, delaySeconds],
  );

  useEffect(() => {
    if (Date.now() < userScrollingUntilRef.current) return;
    const line = activeLyricRef.current;
    const list = line?.parentElement;
    if (!line || !list) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const delta = line.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTo?.({
      top: list.scrollTop + delta - (list.clientHeight - line.clientHeight) / 2,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [activeIndex]);

  if (cues.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-6 text-center">
        <p className="text-sm font-medium text-text">{t.player.noAudioSubtitles}</p>
        <p className="text-xs leading-relaxed text-text-muted">{t.player.noLyricsHint}</p>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="gap-1.5"
          onClick={onOpenSubtitle}
        >
          <SubtitlesIcon className="size-4" />
          <span>{t.player.loadSubtitleShortcut}</span>
        </Button>
      </div>
    );
  }

  const pauseAutoScroll = (): void => {
    userScrollingUntilRef.current = Date.now() + 4000;
  };

  return (
    <div
      onWheel={pauseAutoScroll}
      onTouchMove={pauseAutoScroll}
      className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain pe-1"
    >
      {cues.map((cue, index) => {
        const active = index === activeIndex;
        return (
          <button
            key={cue.id}
            ref={active ? activeLyricRef : null}
            type="button"
            aria-current={active ? "true" : undefined}
            onClick={() => {
              userScrollingUntilRef.current = 0;
              void controller.seek(Math.max(0, cue.start + delaySeconds)).catch(() => {});
            }}
            className={cn(
              "block w-full rounded-lg px-3 py-2 text-start text-sm leading-relaxed transition-colors duration-(--motion-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
              active
                ? "bg-accent/15 font-semibold text-accent"
                : "text-text-muted hover:bg-surface-hover hover:text-text",
            )}
          >
            <span className="me-2.5 font-mono text-xs opacity-65">{formatClock(cue.start)}</span>
            <span>{cue.text}</span>
          </button>
        );
      })}
    </div>
  );
}

function LiveChaptersPanel({
  controller,
  chapters,
}: {
  readonly controller: PlayerController;
  readonly chapters: readonly Chapter[];
}) {
  const { t } = useI18n();
  const currentTime = useCurrentTime(controller);
  const activeIndex = useMemo(
    () => findActiveChapterIndex(chapters, currentTime),
    [chapters, currentTime],
  );

  if (chapters.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center">
        <ChaptersIcon className="size-8 text-text-subtle" />
        <p className="text-xs leading-relaxed text-text-muted">{t.player.noChaptersHint}</p>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain pe-1">
      {chapters.map((chapter, index) => {
        const active = index === activeIndex;
        return (
          <button
            key={chapter.id}
            type="button"
            aria-current={active ? "true" : undefined}
            onClick={() => {
              void controller.seek(chapter.startTime).catch(() => {});
            }}
            className={cn(
              "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-start text-sm transition-colors duration-(--motion-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
              active
                ? "bg-accent/15 font-semibold text-accent"
                : "text-text-muted hover:bg-surface-hover hover:text-text",
            )}
          >
            <span className="min-w-0 truncate">{chapter.title}</span>
            <span className="shrink-0 font-mono text-xs tabular-nums opacity-75">
              {formatClock(chapter.startTime)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
