/**
 * Unified Luma application shell shared by `apps/web` and `apps/desktop`.
 *
 * Receives the composition-root `LumaSession` over props so every runtime
 * difference (Web File System vs. Desktop Tauri IPC / `ffprobe` / `ffmpeg` / OS
 * launch intents) stays encapsulated behind `@luma/platform`.
 */

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import type { LibraryFolder, LibraryItem } from "@luma/library-core";
import { itemTitle } from "@luma/library-core";
import {
  filePathSource,
  isAllowedMediaUrl,
  resolveTarget,
  urlSource,
  type MediaSource,
} from "@luma/media-core";
import type { LibraryItemView } from "@luma/media-ui";
import type { FolderAccessState, LaunchLocation } from "@luma/platform";
import { currentEntry, type QueueEntry } from "@luma/player-core";
import type { ThemeMode } from "@luma/tokens";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ToastProvider,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useTheme,
  useToast,
} from "@luma/ui";

import { AppCommandPalette, type AppCommandEntry } from "./components/app-command-palette";
import { ConfirmDialog } from "./components/confirm-dialog";
import { DropOverlay } from "./components/drop-overlay";
import {
  FileVideoIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  HistoryIcon,
  KeyboardIcon,
  LibraryIcon,
  LinkIcon,
  ListMusicIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
  SunIcon,
  TrashIcon,
} from "./components/icons";
import { MiniPlayerBar } from "./components/mini-player-bar";
import { ThemePicker } from "./components/theme-picker";
import { readSplitRatio, writeSplitRatio } from "./lib/desktop-preferences";
import { I18nProvider, useI18n } from "./lib/i18n";
import type { LumaSession } from "./lib/session";
import { themeStore } from "./lib/theme-store";
import { useDrops, type DropNotice, type DropOutcome } from "./lib/use-drops";
import { useHashRoute, type ScreenId } from "./lib/use-hash-route";
import { scanLibraryFolders } from "./lib/use-library";
import { useSleepTimerController } from "./lib/use-sleep-timer";
import { useSubtitleSession, type DroppedSubtitles } from "./lib/use-subtitle-session";
import { isFolderPermissionPromptError } from "./lib/web-local-source";
import {
  defaultLibraryPreferences,
  LibraryScreen,
  type LibraryViewPreferences,
} from "./screens/library-screen";

// Code-split secondary screens & dialogs out of the initial entry bundle.
const PlayerScreen = lazy(() =>
  import("./screens/player-screen").then((mod) => ({ default: mod.PlayerScreen })),
);
const PlaylistsScreen = lazy(() =>
  import("./screens/playlists-screen").then((mod) => ({ default: mod.PlaylistsScreen })),
);
const HistoryScreen = lazy(() =>
  import("./screens/history-screen").then((mod) => ({ default: mod.HistoryScreen })),
);
const SettingsScreen = lazy(() =>
  import("./screens/settings-screen").then((mod) => ({ default: mod.SettingsScreen })),
);
const QueueDrawer = lazy(() =>
  import("./components/queue-drawer").then((mod) => ({ default: mod.QueueDrawer })),
);
const OpenUrlDialog = lazy(() =>
  import("./components/open-url-dialog").then((mod) => ({ default: mod.OpenUrlDialog })),
);
const ShortcutsDialog = lazy(() =>
  import("./components/shortcuts-dialog").then((mod) => ({ default: mod.ShortcutsDialog })),
);

interface Playing {
  readonly token: number;
  readonly source: MediaSource;
  readonly title: string;
  readonly restoredPaused?: boolean;
  readonly loadError?: string;
  readonly loadErrorPermissionLocation?: string;
  readonly loadErrorHandleId?: string;
}

export interface AppProps {
  /** The composition root, built by whichever entry point is running. */
  readonly session: LumaSession;
}

function sourceFromLaunchLocation(loc: LaunchLocation): MediaSource | undefined {
  if (loc.kind === "path") {
    return filePathSource(loc.location, { origin: "external" });
  }
  if (loc.kind === "url" && isAllowedMediaUrl(loc.location)) {
    return urlSource(loc.location, { origin: "external" });
  }
  return undefined;
}

function sourcesToPlaying(
  entries: ReadonlyArray<{ readonly source: MediaSource; readonly title?: string }>,
  nextEntryId: (sourceId: string) => string,
): { source: MediaSource; title: string; upNext: readonly QueueEntry[] } | undefined {
  const [first, ...rest] = entries;
  if (first === undefined) return undefined;
  return {
    source: first.source,
    title: first.title ?? resolveTarget(first.source).displayName,
    upNext: rest.map((entry) => ({
      id: nextEntryId(entry.source.id),
      source: entry.source,
      title: entry.title ?? resolveTarget(entry.source).displayName,
    })),
  };
}

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

const THEME_CYCLE: readonly ThemeMode[] = ["dark", "light", "system"];
function nextThemeMode(current: ThemeMode): ThemeMode {
  const idx = THEME_CYCLE.indexOf(current);
  return THEME_CYCLE[(idx + 1) % THEME_CYCLE.length] ?? "dark";
}

function shouldAllowNativeContextMenu(target: EventTarget | null): boolean {
  if (
    target instanceof Element &&
    target.closest("input, textarea, [contenteditable='true']") !== null
  ) {
    return true;
  }
  const selection = typeof window !== "undefined" ? window.getSelection()?.toString().trim() : "";
  return selection !== undefined && selection.length > 0;
}

function ScreenFallback() {
  return (
    <div
      role="status"
      aria-busy="true"
      className="flex min-h-48 flex-1 items-center justify-center p-8"
    >
      <div className="h-7 w-7 animate-spin rounded-pill border-2 border-accent border-t-transparent motion-reduce:animate-none" />
    </div>
  );
}

export function App({ session }: AppProps) {
  return (
    <I18nProvider>
      <TooltipProvider>
        <AppWithToast session={session} />
      </TooltipProvider>
    </I18nProvider>
  );
}

function AppWithToast({ session }: AppProps) {
  const { t } = useI18n();
  const [miniPlayerVisible, setMiniPlayerVisible] = useState(false);

  return (
    <ToastProvider
      dismissLabel={t.actions.dismiss}
      viewportClassName={
        miniPlayerVisible
          ? "bottom-[calc(8rem+env(safe-area-inset-bottom))] lg:bottom-[5rem]"
          : "bottom-[calc(3.75rem+env(safe-area-inset-bottom))] lg:bottom-0"
      }
    >
      <AppShell session={session} onMiniPlayerVisibleChange={setMiniPlayerVisible} />
    </ToastProvider>
  );
}

interface NavItemConfig {
  readonly id: ScreenId;
  readonly label: string;
  readonly shortLabel?: string;
  readonly icon: ReactNode;
}

interface AppShellProps extends AppProps {
  readonly onMiniPlayerVisibleChange: (visible: boolean) => void;
}

function AppShell({ session, onMiniPlayerVisibleChange }: AppShellProps) {
  const { t, locale, setLocale } = useI18n();
  const { toast } = useToast();
  const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore, defaultMode: "dark" });
  const { route, navigate } = useHashRoute();
  const screen = route.screen;

  const [pageFullscreen, setPageFullscreen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem("luma.sidebar.collapsed") === "true";
    } catch {
      return false;
    }
  });
  // Auto-collapse sidebar into Cinema Focus mode when entering PlayerScreen unless user expands it.
  const [playerSidebarExpanded, setPlayerSidebarExpanded] = useState(false);
  const effectiveSidebarCollapsed =
    screen === "player" ? !playerSidebarExpanded : sidebarCollapsed;

  const toggleSidebarCollapsed = useCallback(() => {
    if (screen === "player") {
      setPlayerSidebarExpanded((prev) => !prev);
      return;
    }
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("luma.sidebar.collapsed", String(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, [screen]);

  const [playing, setPlaying] = useState<Playing | undefined>(undefined);
  const [playerSplitRatio, setPlayerSplitRatio] = useState<number>(() => readSplitRatio());
  const [showPlayerSidePanel, setShowPlayerSidePanel] = useState<boolean | undefined>(undefined);
  const isPageFullscreen = pageFullscreen && screen === "player" && playing !== undefined;

  useEffect(() => {
    const host = session.platform.mobileWindow;
    if (!host) return;
    host.syncAppearance(resolvedTheme === "dark", isPageFullscreen);
  }, [session.platform.mobileWindow, isPageFullscreen, resolvedTheme]);

  useEffect(() => {
    const host = session.platform.mobileWindow;
    if (!host) return;
    const exit = () => setPageFullscreen(false);
    window.addEventListener("luma-exit-immersive", exit);
    return () => window.removeEventListener("luma-exit-immersive", exit);
  }, [session.platform.mobileWindow]);

  const togglePageFullscreen = useCallback(() => {
    setPageFullscreen((prev) => !prev);
  }, []);

  const [libraryPrefs, setLibraryPrefs] = useState<
    Record<"all" | "continue" | "favourites", LibraryViewPreferences>
  >(() => ({
    all: defaultLibraryPreferences("all"),
    continue: defaultLibraryPreferences("continue"),
    favourites: defaultLibraryPreferences("favourites"),
  }));

  const [dropped, setDropped] = useState<DroppedSubtitles | undefined>(undefined);
  const subtitleSession = useSubtitleSession(session, playing?.source, dropped);
  // Zero 1Hz re-renders on AppShell: only wires active state & expiration toast.
  useSleepTimerController(session, playing !== undefined);

  const [navigationOpen, setNavigationOpen] = useState(false);
  const [playlistRevision, setPlaylistRevision] = useState(0);
  const [foldersRevision, setFoldersRevision] = useState(0);
  const [sidebarFolders, setSidebarFolders] = useState<readonly LibraryFolder[]>([]);
  const [sidebarFolderAccess, setSidebarFolderAccess] = useState<
    ReadonlyMap<string, FolderAccessState>
  >(() => new Map());
  const [sidebarFolderToRemove, setSidebarFolderToRemove] = useState<LibraryFolder | undefined>(
    undefined,
  );
  const [queueOpen, setQueueOpen] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [subtitlesDrawerOpen, setSubtitlesDrawerOpen] = useState(false);
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [pinPending, setPinPending] = useState(false);
  const [pinLoaded, setPinLoaded] = useState(false);
  const [dismissedDrops, setDismissedDrops] = useState<readonly DropNotice[]>([]);

  const mainRef = useRef<HTMLElement>(null);
  const scrollPositionsRef = useRef<Partial<Record<ScreenId, number>>>({});

  // Save current scroll position BEFORE switching routes so restoration is exact.
  const setScreen = useCallback(
    (next: ScreenId) => {
      if (mainRef.current !== null && next !== screen) {
        scrollPositionsRef.current[screen] = mainRef.current.scrollTop;
      }
      if (next !== "player") {
        setPageFullscreen(false);
        setPlayerSidebarExpanded(false);
      }
      navigate(next);
    },
    [navigate, screen],
  );

  // Restore saved scroll position after route change commits.
  useEffect(() => {
    const main = mainRef.current;
    if (main === null) return;
    main.scrollTop = scrollPositionsRef.current[screen] ?? 0;
  }, [screen]);

  // Load & sync watched folders for the first-class Sidebar Folders section.
  const refreshSidebarFolders = useCallback(async (): Promise<void> => {
    try {
      const nextFolders = await session.library.folders();
      const accessEntries =
        session.platform.localFolders !== undefined && nextFolders.length > 0
          ? await Promise.all(
              nextFolders.map(
                async (folder) =>
                  [folder.id, await session.platform.localFolders!.accessState(folder.path)] as const,
              ),
            )
          : [];
      setSidebarFolders(nextFolders);
      setSidebarFolderAccess(new Map(accessEntries));
    } catch {
      // Ignore sidebar refresh errors; library screen shows full error diagnostics.
    }
  }, [session.library, session.platform.localFolders]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- awaits repository read
    void refreshSidebarFolders();
  }, [refreshSidebarFolders, foldersRevision]);

  const bumpFoldersRevision = useCallback(() => {
    setFoldersRevision((value) => value + 1);
  }, []);

  const miniPlayerVisible = playing !== undefined && screen !== "player";
  useEffect(() => {
    onMiniPlayerVisibleChange(miniPlayerVisible);
  }, [miniPlayerVisible, onMiniPlayerVisibleChange]);

  // Keep document.title reflective of the active route or media.
  useEffect(() => {
    const labelByScreen: Record<ScreenId, string> = {
      library: t.nav.library,
      continue: t.nav.continueWatching,
      favourites: t.nav.favourites,
      playlists: t.nav.playlists,
      history: t.nav.history,
      player: playing?.title ?? t.nav.nowPlaying,
      settings: t.nav.settings,
    };
    document.title = `${labelByScreen[screen]} — ${t.brand.name}`;
  }, [screen, playing?.title, t.nav, t.brand.name]);

  const nextToken = useRef(0);
  const libraryOpenRequestRef = useRef(0);
  const restoringStartupRef = useRef(false);

  const mintToken = useCallback((): number => {
    nextToken.current += 1;
    return nextToken.current;
  }, []);

  const begin = useCallback(
    (next: {
      readonly source: MediaSource;
      readonly title: string;
      readonly upNext: readonly QueueEntry[];
      readonly navigate?: boolean;
    }) => {
      const token = mintToken();
      const { source, title, upNext } = next;
      setPlaying({ token, source, title });
      if (next.navigate !== false) setScreen("player");
      const opening = upNext.length
        ? session.player.openQueue([
            { id: session.player.nextEntryId(source.id), source, title },
            ...upNext,
          ])
        : session.player.open(source, { title });
      void opening.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const isPrompt = isFolderPermissionPromptError(error);
        const permissionLocation = isPrompt
          ? typeof error.details?.["location"] === "string"
            ? error.details["location"]
            : source.kind === "file"
              ? source.path
              : undefined
          : undefined;
        const handleId =
          isPrompt && typeof error.details?.["handleId"] === "string"
            ? error.details["handleId"]
            : undefined;
        setPlaying((current) =>
          current?.token === token && current.source === source
            ? {
                ...current,
                loadError: message,
                ...(permissionLocation === undefined
                  ? {}
                  : { loadErrorPermissionLocation: permissionLocation }),
                ...(handleId === undefined ? {} : { loadErrorHandleId: handleId }),
              }
            : current,
        );
      });
    },
    [mintToken, session.player, setScreen],
  );

  // Sync shell state with controller source changes, including programmatic opens & startup restore.
  useEffect(() => {
    const { controller } = session.player;
    return controller.on("source-changed", ({ source }) => {
      if (!source) {
        setPlaying(undefined);
        setDropped(undefined);
        return;
      }
      const entry = currentEntry(controller.getQueue());
      const title =
        (entry?.source.id === source.id ? entry.title : undefined) ??
        resolveTarget(source).displayName;
      const isRestoring = restoringStartupRef.current;
      setPlaying((current) => {
        if (!current) {
          return {
            token: mintToken(),
            source,
            title,
            ...(isRestoring ? { restoredPaused: true } : {}),
          };
        }
        if (current.source === source && !current.loadError) return current;
        return {
          token: current.token,
          source,
          title,
          ...(isRestoring ? { restoredPaused: true } : {}),
        };
      });
    });
  }, [mintToken, session]);

  const recorded = useRef<{ token: number; source: MediaSource } | undefined>(undefined);
  useEffect(() => {
    if (!playing) {
      recorded.current = undefined;
      return;
    }
    // Do not write duplicate history rows when passively parking the previous
    // session paused in MiniPlayerBar on app startup.
    if (playing.restoredPaused) return;
    if (recorded.current?.token === playing.token && recorded.current.source === playing.source)
      return;
    recorded.current = { token: playing.token, source: playing.source };
    void session.recordOpened(playing.source, playing.title);
  }, [playing, session]);

  // Query initial desktop Always-on-Top state once.
  useEffect(() => {
    if (!session.platform.capabilities.alwaysOnTop) return;
    let cancelled = false;
    void session.platform.system.window
      .isAlwaysOnTop()
      .then((value) => {
        if (!cancelled) setAlwaysOnTop(value);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setPinLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [session.platform]);

  const openLaunchLocations = useCallback(
    (locations: readonly LaunchLocation[]): void => {
      const sources = locations
        .map(sourceFromLaunchLocation)
        .filter((item): item is MediaSource => item !== undefined);
      const spec = sourcesToPlaying(
        sources.map((source) => ({ source })),
        session.player.nextEntryId,
      );
      if (spec === undefined) return;
      setDropped(undefined);
      begin(spec);
    },
    [begin, session.player.nextEntryId],
  );

  // Consume OS launch arguments / double-clicked files; if none arrived, restore
  // the last active session paused in MiniPlayerBar for one-click resume.
  useEffect(() => {
    let active = true;
    let receivedLive = false;
    const launch = session.platform.system.launch;
    const unsubscribe = launch.subscribe((locations) => {
      if (!active || locations.length === 0) return;
      receivedLive = true;
      openLaunchLocations(locations);
    });
    queueMicrotask(() => {
      if (!active) return;
      void launch
        .initialLocations()
        .then(async (locations) => {
          if (!active || receivedLive) return;
          if (locations.length > 0) {
            openLaunchLocations(locations);
            return;
          }
          restoringStartupRef.current = true;
          try {
            await session.restoreLastSession();
          } finally {
            restoringStartupRef.current = false;
          }
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [session, openLaunchLocations]);

  const openFromLibrary = useCallback(
    async (card: LibraryItemView): Promise<void> => {
      const req = ++libraryOpenRequestRef.current;
      const item = await session.library.item(card.id);
      if (req !== libraryOpenRequestRef.current || item === undefined) return;
      setDropped(undefined);
      begin({ source: item.source, title: card.title, upNext: [] });
    },
    [begin, session.library],
  );

  const openRawLibraryItem = useCallback(
    (item: LibraryItem): void => {
      setDropped(undefined);
      begin({ source: item.source, title: itemTitle(item), upNext: [] });
    },
    [begin],
  );

  const openFilePicker = useCallback(async (): Promise<void> => {
    const picked = await session.platform.dialogs.openFiles({ multiple: true }).catch(() => {
      toast({
        title:
          locale === "zh-CN"
            ? "无法打开文件选择器，请检查系统文件访问权限。"
            : "Could not open the file picker. Check file access permissions.",
        variant: "danger",
      });
      return [];
    });
    const spec = sourcesToPlaying(
      picked.map((file) => ({ source: file.source, title: file.name })),
      session.player.nextEntryId,
    );
    if (spec === undefined) return;
    setDropped(undefined);
    begin(spec);
  }, [begin, session.platform.dialogs, session.player.nextEntryId, locale, toast]);

  const handleAddFolderFromShell = useCallback(async (): Promise<void> => {
    try {
      const picked = await session.platform.dialogs.pickDirectory({ title: t.library.addFolder });
      if (!picked) return;
      const folder = await session.library.addFolder(picked.root, {
        name: picked.name,
        caseInsensitive: picked.caseInsensitive,
      });
      if (!folder) return;
      bumpFoldersRevision();
      setScreen("library");
      setLibraryPrefs((prev) => ({
        ...prev,
        all: { ...prev.all, folderId: folder.id, offset: 0 },
      }));
      await scanLibraryFolders(session, folder.id);
      bumpFoldersRevision();
    } catch (cause) {
      toast({
        title: cause instanceof Error ? cause.message : t.library.addFolder,
        variant: "danger",
      });
    }
  }, [bumpFoldersRevision, session, setScreen, t.library.addFolder, toast]);

  const enqueueList = useCallback(
    (
      entries: ReadonlyArray<{ readonly source: MediaSource; readonly title: string }>,
      playNextOnly = false,
    ): void => {
      const queueEntries: QueueEntry[] = entries.map((entry) => ({
        id: session.player.nextEntryId(entry.source.id),
        source: entry.source,
        title: entry.title,
      }));
      if (queueEntries.length === 0) return;

      if (playing === undefined) {
        const spec = sourcesToPlaying(entries, session.player.nextEntryId);
        if (spec === undefined) return;
        setDropped(undefined);
        begin({ ...spec, navigate: false });
        return;
      }

      if (playNextOnly) {
        session.player.controller.enqueueNext(queueEntries);
      } else {
        session.player.controller.enqueue(queueEntries);
      }
    },
    [begin, playing, session.player],
  );

  const enqueueLibraryItem = useCallback(
    (item: LibraryItem, playNextOnly = false): void => {
      enqueueList([{ source: item.source, title: item.metadata.title }], playNextOnly);
    },
    [enqueueList],
  );

  const onDrop = useCallback(
    (outcome: DropOutcome): void => {
      setDropped(
        outcome.subtitles.length === 0
          ? undefined
          : { token: mintToken(), files: outcome.subtitles },
      );

      const openedDirectMedia = outcome.open !== undefined;
      if (outcome.open !== undefined) {
        begin({
          source: outcome.open.source,
          title: outcome.open.name,
          upNext: outcome.queue.map((file) => ({
            id: session.player.nextEntryId(file.source.id),
            source: file.source,
            title: file.name,
          })),
        });
      }

      if (outcome.playlists.length > 0) {
        const importGuardToken = nextToken.current;
        const allowLocalPaths = session.platform.kind !== "web";
        void (async () => {
          let firstPlayable:
            | { source: MediaSource; title: string; upNext: readonly QueueEntry[] }
            | undefined;
          let importedCount = 0;
          let skippedCount = 0;
          let rejectedCount = 0;
          let lastImportedId: string | undefined;

          for (const playlist of outcome.playlists) {
            const imported = await session.library.importPlaylist(playlist.text, {
              importedFrom: playlist.name,
              allowLocalPaths,
            });
            if (imported.rejected) {
              rejectedCount += 1;
              continue;
            }
            importedCount += imported.document.entries.length;
            skippedCount += imported.warnings.length;
            lastImportedId = imported.document.id;
            if (firstPlayable === undefined && imported.document.entries.length > 0) {
              firstPlayable = sourcesToPlaying(
                imported.document.entries.map((entry) => ({
                  source: entry.isUrl
                    ? urlSource(entry.location, { origin: "playlist", displayName: entry.title })
                    : filePathSource(entry.location, {
                        origin: "playlist",
                        displayName: entry.title,
                      }),
                  title: entry.title,
                })),
                session.player.nextEntryId,
              );
            }
          }

          setPlaylistRevision((value) => value + 1);

          if (rejectedCount > 0 && importedCount === 0) {
            toast({ title: t.playlists.importRejectedNotice, variant: "warning" });
          } else if (importedCount > 0 || skippedCount > 0) {
            toast({
              title: t.playlists.importedNotice(importedCount, skippedCount),
              variant: skippedCount > 0 ? "info" : "success",
            });
          }

          if (openedDirectMedia) return;
          if (importGuardToken !== nextToken.current) return;

          if (firstPlayable !== undefined) {
            begin(firstPlayable);
          } else {
            navigate("playlists", { playlistId: lastImportedId });
          }
        })().catch(() =>
          toast({
            title: locale === "zh-CN" ? "播放列表导入失败" : "Playlist import failed",
            variant: "danger",
          }),
        );
      }
    },
    [
      begin,
      locale,
      mintToken,
      navigate,
      session.library,
      session.platform.kind,
      session.player,
      t.playlists,
      toast,
    ],
  );

  const drops = useDrops(session, {
    playing: playing !== undefined,
    allowPlaylists: session.platform.kind !== "web",
    messages: t.drop,
    onDrop,
  });

  const handleBackFromPlayer = useCallback(() => {
    setPageFullscreen(false);
    const status = session.player.controller.getState().status;
    if (status === "error" || playing?.loadError !== undefined) {
      session.player.controller.clearQueue();
      setPlaying(undefined);
    }
    setScreen("library");
  }, [playing?.loadError, session.player.controller, setScreen]);

  const handleStopAndCloseMiniPlayer = useCallback(() => {
    setPageFullscreen(false);
    session.player.controller.clearQueue();
    session.clearPersistedSession();
    void session.player.controller.stop().catch(() => {});
    setPlaying(undefined);
    setDropped(undefined);
  }, [session]);

  const handleRetryOpen = useCallback(() => {
    if (playing === undefined) return;
    begin({
      source: playing.source,
      title: playing.title,
      upNext: [],
      navigate: true,
    });
  }, [begin, playing]);

  const toggleAlwaysOnTop = async () => {
    if (!pinLoaded || pinPending) return;
    setPinPending(true);
    try {
      await session.platform.system.window.setAlwaysOnTop(!alwaysOnTop);
      setAlwaysOnTop(!alwaysOnTop);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法更改窗口置顶状态" : "Could not change window pinning",
        variant: "danger",
      });
    } finally {
      setPinPending(false);
    }
  };

  // Streamlined primary navigation: Library, Playlists, History (Continue Watching &
  // Favourites live inside Library quick filters + Command Palette; active media lives
  // in MiniPlayerBar so there is no dead-end Now Playing nav link).
  const primaryNavItems: readonly NavItemConfig[] = useMemo(
    () => [
      {
        id: "library",
        label: t.nav.library,
        icon: <LibraryIcon className="size-4 shrink-0" />,
      },
      {
        id: "playlists",
        label: t.nav.playlists,
        icon: <ListMusicIcon className="size-4 shrink-0" />,
      },
      {
        id: "history",
        label: t.nav.history,
        icon: <HistoryIcon className="size-4 shrink-0" />,
      },
    ],
    [t.nav],
  );

  const commandEntries: readonly AppCommandEntry[] = useMemo(
    () => [
      {
        item: { id: "nav:library", label: t.nav.library, group: t.commandPalette.groupNavigation },
        run: () => setScreen("library"),
      },
      {
        item: {
          id: "nav:continue",
          label: t.nav.continueWatching,
          group: t.commandPalette.groupNavigation,
        },
        run: () => setScreen("continue"),
      },
      {
        item: {
          id: "nav:favourites",
          label: t.nav.favourites,
          group: t.commandPalette.groupNavigation,
        },
        run: () => setScreen("favourites"),
      },
      {
        item: {
          id: "nav:playlists",
          label: t.nav.playlists,
          group: t.commandPalette.groupNavigation,
        },
        run: () => setScreen("playlists"),
      },
      {
        item: { id: "nav:history", label: t.nav.history, group: t.commandPalette.groupNavigation },
        run: () => setScreen("history"),
      },
      {
        item: {
          id: "nav:player",
          label: t.nav.nowPlaying,
          group: t.commandPalette.groupNavigation,
        },
        run: () => setScreen("player"),
      },
      {
        item: {
          id: "nav:settings",
          label: t.nav.settings,
          group: t.commandPalette.groupNavigation,
        },
        run: () => setScreen("settings"),
      },
      {
        item: {
          id: "media:open-file",
          label: t.actions.openFile,
          group: t.commandPalette.groupMedia,
        },
        run: () => {
          void openFilePicker();
        },
      },
      ...(session.platform.capabilities.directoryScanning
        ? [
            {
              item: {
                id: "media:add-folder",
                label: t.library.addFolder,
                group: t.commandPalette.groupMedia,
              },
              run: () => {
                void handleAddFolderFromShell();
              },
            },
          ]
        : []),
      {
        item: {
          id: "media:open-url",
          label: t.actions.openUrl,
          group: t.commandPalette.groupMedia,
        },
        run: () => {
          window.setTimeout(() => setUrlOpen(true), 0);
        },
      },
      {
        item: {
          id: "media:queue",
          label: t.actions.queue,
          group: t.commandPalette.groupMedia,
        },
        run: () => {
          window.setTimeout(() => setQueueOpen(true), 0);
        },
      },
      {
        item: {
          id: "playback:toggle",
          label: t.commandPalette.togglePlay,
          group: t.commandPalette.groupPlayback,
          shortcut: "Space",
          disabled: playing === undefined,
        },
        run: () => {
          void session.player.controller.togglePlay().catch(() => {});
        },
      },
      {
        item: {
          id: "playback:next",
          label: t.commandPalette.nextTrack,
          group: t.commandPalette.groupPlayback,
          shortcut: "N",
          disabled: playing === undefined,
        },
        run: () => {
          void session.player.nextEntry().catch(() => {});
        },
      },
      {
        item: {
          id: "playback:previous",
          label: t.commandPalette.previousTrack,
          group: t.commandPalette.groupPlayback,
          shortcut: "P",
          disabled: playing === undefined,
        },
        run: () => {
          void session.player.previousEntry().catch(() => {});
        },
      },
      {
        item: {
          id: "playback:mute",
          label: t.commandPalette.toggleMute,
          group: t.commandPalette.groupPlayback,
          shortcut: "M",
          disabled: playing === undefined,
        },
        run: () => {
          void session.player.controller.toggleMute().catch(() => {});
        },
      },
      {
        item: {
          id: "playback:page-fullscreen",
          label: t.commandPalette.togglePageFullscreen,
          group: t.commandPalette.groupPlayback,
          shortcut: "W",
          disabled: playing === undefined,
        },
        run: () => {
          setScreen("player");
          setPageFullscreen((prev) => !prev);
        },
      },
      {
        item: {
          id: "playback:subtitles",
          label: t.commandPalette.openSubtitles,
          group: t.commandPalette.groupPlayback,
          disabled: playing === undefined,
        },
        run: () => {
          setScreen("player");
          window.setTimeout(() => setSubtitlesDrawerOpen(true), 0);
        },
      },
      {
        item: {
          id: "playback:inspector",
          label: t.commandPalette.openInspector,
          group: t.commandPalette.groupPlayback,
          disabled: playing === undefined,
        },
        run: () => {
          setScreen("player");
          window.setTimeout(() => setInspectorDrawerOpen(true), 0);
        },
      },
      {
        item: {
          id: "playback:ab-repeat",
          label: t.commandPalette.toggleAbRepeat,
          group: t.commandPalette.groupPlayback,
          disabled: playing === undefined,
        },
        run: () => {
          const ab = session.player.controller.getAbRepeat();
          if (ab.a === undefined) session.player.controller.markAbStart();
          else if (ab.b === undefined) session.player.controller.markAbEnd();
          else session.player.controller.clearAbRepeat();
        },
      },
      {
        item: {
          id: "app:language",
          label: t.commandPalette.switchLanguage,
          group: t.commandPalette.groupAppearance,
        },
        run: () => setLocale(locale === "en" ? "zh-CN" : "en"),
      },
      {
        item: {
          id: "app:theme-light",
          label: `${t.settings.themeLabel} · ${t.theme.light}`,
          group: t.commandPalette.groupAppearance,
        },
        run: () => setMode("light"),
      },
      {
        item: {
          id: "app:theme-dark",
          label: `${t.settings.themeLabel} · ${t.theme.dark}`,
          group: t.commandPalette.groupAppearance,
        },
        run: () => setMode("dark"),
      },
      {
        item: {
          id: "app:theme-system",
          label: `${t.settings.themeLabel} · ${t.theme.system}`,
          group: t.commandPalette.groupAppearance,
        },
        run: () => setMode("system"),
      },
      {
        item: {
          id: "app:shortcuts",
          label: t.commandPalette.showShortcuts,
          group: t.commandPalette.groupAppearance,
          shortcut: "?",
        },
        run: () => {
          window.setTimeout(() => setShortcutsOpen(true), 0);
        },
      },
    ],
    [
      handleAddFolderFromShell,
      locale,
      openFilePicker,
      playing,
      session.platform.capabilities.directoryScanning,
      session.player,
      setLocale,
      setMode,
      setScreen,
      t,
    ],
  );

  const shortcutHint = useMemo(() => (isApplePlatform() ? "⌘K" : "Ctrl+K"), []);
  const libraryMode: "all" | "continue" | "favourites" =
    screen === "continue" ? "continue" : screen === "favourites" ? "favourites" : "all";
  const activeFolderId = screen === "library" ? libraryPrefs.all.folderId : "all";

  const selectFolderInSidebar = (folderId: string): void => {
    setNavigationOpen(false);
    setLibraryPrefs((prev) => ({
      ...prev,
      all: { ...prev.all, folderId, offset: 0 },
    }));
    if (screen !== "library") setScreen("library");
  };

  const renderOpenMenu = (compact: boolean): ReactElement => (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <Button
            type="button"
            variant="primary"
            size="icon-md"
            aria-label={t.nav.openMenu}
            title={t.nav.openMenu}
            className="w-full"
          >
            <PlusIcon className="size-4" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="sm"
            aria-label={t.nav.openMenu}
            className="w-full justify-center gap-1.5"
          >
            <PlusIcon className="size-4" />
            <span>{t.nav.openMenu}</span>
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side={compact ? "right" : "bottom"} className="w-48">
        <DropdownMenuItem onSelect={() => void openFilePicker()}>
          <FileVideoIcon className="size-4 text-text-muted" />
          <span>{t.actions.openFile}</span>
        </DropdownMenuItem>
        {session.platform.capabilities.directoryScanning ? (
          <DropdownMenuItem onSelect={() => void handleAddFolderFromShell()}>
            <FolderPlusIcon className="size-4 text-text-muted" />
            <span>{t.library.addFolder}</span>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => setUrlOpen(true)}>
          <LinkIcon className="size-4 text-text-muted" />
          <span>{t.actions.openUrl}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const renderSidebarBody = (compact: boolean): ReactElement => (
    <>
      {/* Brand + Collapse */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-2 pb-2",
          compact ? "flex-col justify-center" : "justify-between px-1",
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <svg
            aria-hidden="true"
            viewBox="0 0 32 32"
            className="size-7 shrink-0 text-accent-solid"
          >
            <rect width="32" height="32" rx="9" fill="currentColor" />
            <path
              d="M10 13v6m5-12v18m5-14v10m5-7v4"
              stroke="var(--color-accent-solid-foreground)"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </svg>
          {!compact ? (
            <h1 className="truncate text-base font-semibold tracking-tight text-text">
              {t.brand.name}
            </h1>
          ) : null}
          <span className="sr-only" data-slot="platform">
            {/android/i.test(navigator.userAgent) ? "Android" : session.platform.kind}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={compact ? t.nav.expandSidebar : t.nav.collapseSidebar}
          title={compact ? t.nav.expandSidebar : t.nav.collapseSidebar}
          onClick={toggleSidebarCollapsed}
          className="hidden text-text-muted hover:text-text lg:inline-flex"
        >
          <SidebarIcon className="size-4" />
        </Button>
      </div>

      {/* Quick Search & + Open */}
      <div className="flex shrink-0 flex-col gap-1.5 pb-2">
        {compact ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                size="icon-md"
                aria-label={t.actions.commandPalette}
                onClick={() => setPaletteOpen(true)}
                className="w-full"
              >
                <SearchIcon className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              {t.actions.commandPalette} ({shortcutHint})
            </TooltipContent>
          </Tooltip>
        ) : (
          <button
            type="button"
            aria-label={t.actions.commandPalette}
            onClick={() => setPaletteOpen(true)}
            className="flex h-(--control-height-sm) w-full items-center justify-between gap-2 rounded-control border border-border bg-background/70 px-2.5 text-xs text-text-muted transition-colors duration-(--motion-fast) hover:border-border-strong hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <span className="flex items-center gap-2 truncate">
              <SearchIcon className="size-3.5 shrink-0" />
              <span className="truncate">{t.nav.searchPlaceholder}</span>
            </span>
            <kbd className="shrink-0 rounded border border-border bg-surface px-1 font-mono text-[10px] text-text-subtle">
              {shortcutHint}
            </kbd>
          </button>
        )}
        {renderOpenMenu(compact)}
      </div>

      {/* Scrollable Navigation + First-Class Folders */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain py-1">
        <div className="space-y-0.5">
          {primaryNavItems.map((item) => {
            const active =
              item.id === "library"
                ? (screen === "library" || screen === "continue" || screen === "favourites") &&
                  activeFolderId === "all"
                : screen === item.id;
            const button = (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                aria-label={item.label}
                title={compact ? undefined : item.label}
                onClick={() => {
                  setNavigationOpen(false);
                  if (item.id === "library") {
                    setLibraryPrefs((prev) => ({
                      ...prev,
                      all: { ...prev.all, folderId: "all", offset: 0 },
                    }));
                  }
                  setScreen(item.id);
                }}
                className={cn(
                  "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-sm transition-colors duration-(--motion-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                  active
                    ? "bg-accent/15 font-medium text-accent"
                    : "text-text-muted hover:bg-surface-hover hover:text-text",
                  compact && "justify-center px-2",
                )}
              >
                {item.icon}
                {!compact ? <span className="min-w-0 flex-1 truncate">{item.label}</span> : null}
              </button>
            );
            if (!compact) return button;
            return (
              <Tooltip key={item.id}>
                <TooltipTrigger asChild>{button}</TooltipTrigger>
                <TooltipContent side="right">{item.label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>

        {/* First-Class Folders Section */}
        {session.platform.capabilities.directoryScanning || sidebarFolders.length > 0 ? (
          <div className="space-y-1 border-t border-border/70 pt-3">
            {!compact ? (
              <div className="flex items-center justify-between px-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-subtle">
                  {t.nav.sectionFolders}
                </span>
                {session.platform.capabilities.directoryScanning ? (
                  <button
                    type="button"
                    aria-label={t.library.addFolder}
                    title={t.library.addFolder}
                    onClick={() => void handleAddFolderFromShell()}
                    className="inline-flex size-6 items-center justify-center rounded-md text-text-muted transition-colors duration-(--motion-fast) hover:bg-surface-hover hover:text-text"
                  >
                    <PlusIcon className="size-3.5" />
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-0.5">
              {sidebarFolders.map((folder) => {
                const active = screen === "library" && activeFolderId === folder.id;
                const access = sidebarFolderAccess.get(folder.id) ?? "granted";
                const statusDotClass =
                  access === "granted"
                    ? "bg-success"
                    : access === "prompt"
                      ? "bg-warning"
                      : "bg-danger";

                const folderContextItems = (
                  <ContextMenuContent className="w-48">
                    <ContextMenuItem onSelect={() => selectFolderInSidebar(folder.id)}>
                      {t.contextMenu.openFolder}
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => {
                        void scanLibraryFolders(session, folder.id)
                          .then(() => bumpFoldersRevision())
                          .catch(() => {});
                      }}
                    >
                      {t.library.rescanAll}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      className="text-danger focus:text-danger"
                      onSelect={() => setSidebarFolderToRemove(folder)}
                    >
                      {t.library.removeFolder}
                    </ContextMenuItem>
                  </ContextMenuContent>
                );

                if (compact) {
                  return (
                    <ContextMenu key={folder.id}>
                      <ContextMenuTrigger asChild>
                        <div className="w-full">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                aria-label={folder.name}
                                aria-current={active ? "page" : undefined}
                                onClick={() => selectFolderInSidebar(folder.id)}
                                className={cn(
                                  "relative flex w-full items-center justify-center rounded-lg p-2 transition-colors duration-(--motion-fast)",
                                  active
                                    ? "bg-accent/15 text-accent"
                                    : "text-text-muted hover:bg-surface-hover hover:text-text",
                                )}
                              >
                                <FolderIcon className="size-4" />
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "absolute right-1.5 top-1.5 size-1.5 rounded-full",
                                    statusDotClass,
                                  )}
                                />
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="right">{folder.name}</TooltipContent>
                          </Tooltip>
                        </div>
                      </ContextMenuTrigger>
                      {folderContextItems}
                    </ContextMenu>
                  );
                }

                return (
                  <ContextMenu key={folder.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        className={cn(
                          "group flex items-center gap-1 rounded-lg pe-1 transition-colors duration-(--motion-fast)",
                          active
                            ? "bg-accent/15 text-accent"
                            : "text-text-muted hover:bg-surface-hover hover:text-text",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => selectFolderInSidebar(folder.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-start text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                        >
                          <FolderIcon className="size-4 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                          <span
                            aria-hidden="true"
                            className={cn("size-1.5 shrink-0 rounded-full", statusDotClass)}
                          />
                        </button>
                        <div className="flex shrink-0 items-center opacity-0 transition-opacity duration-(--motion-fast) focus-within:opacity-100 group-hover:opacity-100">
                          <button
                            type="button"
                            aria-label={`${t.library.rescanAll}: ${folder.name}`}
                            title={t.library.rescanAll}
                            onClick={() => {
                              void scanLibraryFolders(session, folder.id)
                                .then(() => bumpFoldersRevision())
                                .catch(() => {});
                            }}
                            className="inline-flex size-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-elevated hover:text-text"
                          >
                            <RefreshIcon className="size-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`${t.library.removeFolder}: ${folder.name}`}
                            title={t.library.removeFolder}
                            onClick={() => setSidebarFolderToRemove(folder)}
                            className="inline-flex size-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-elevated hover:text-danger"
                          >
                            <TrashIcon className="size-3" />
                          </button>
                        </div>
                      </div>
                    </ContextMenuTrigger>
                    {folderContextItems}
                  </ContextMenu>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* Compact Sidebar Footer: Settings + Theme / Language / Shortcuts */}
      <div className="shrink-0 space-y-1.5 border-t border-border/70 pt-2.5">
        {(() => {
          const active = screen === "settings";
          const btn = (
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              aria-label={t.nav.settings}
              onClick={() => {
                setNavigationOpen(false);
                setScreen("settings");
              }}
              className={cn(
                "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-sm transition-colors duration-(--motion-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                active
                  ? "bg-accent/15 font-medium text-accent"
                  : "text-text-muted hover:bg-surface-hover hover:text-text",
                compact && "justify-center px-2",
              )}
            >
              <SettingsIcon className="size-4 shrink-0" />
              {!compact ? <span className="truncate">{t.nav.settingsShort}</span> : null}
            </button>
          );
          if (!compact) return btn;
          return (
            <Tooltip>
              <TooltipTrigger asChild>{btn}</TooltipTrigger>
              <TooltipContent side="right">{t.nav.settings}</TooltipContent>
            </Tooltip>
          );
        })()}

        <div
          className={cn(
            "flex items-center gap-1",
            compact ? "flex-col" : "justify-between px-1",
          )}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${t.theme.groupLabel}: ${mode === "dark" ? t.theme.dark : mode === "light" ? t.theme.light : t.theme.system}`}
            title={t.theme.groupLabel}
            onClick={() => setMode(nextThemeMode(mode))}
          >
            {mode === "dark" ? (
              <MoonIcon className="size-4" />
            ) : mode === "light" ? (
              <SunIcon className="size-4" />
            ) : (
              <MonitorIcon className="size-4" />
            )}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t.actions.language}
            title={t.actions.language}
            data-slot="language-toggle"
            onClick={() => setLocale(locale === "en" ? "zh-CN" : "en")}
            className={cn("h-7 gap-1 px-2 text-xs text-text-muted hover:text-text", compact && "px-1.5")}
          >
            <GlobeIcon className="size-3.5 shrink-0" />
            {!compact ? <span>{locale === "en" ? "EN" : "中文"}</span> : null}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t.actions.shortcuts}
            title={`${t.actions.shortcuts} (?)`}
            onClick={() => setShortcutsOpen(true)}
          >
            <KeyboardIcon className="size-4" />
          </Button>
        </div>
      </div>
    </>
  );

  return (
    <div
      data-slot="app-shell"
      data-page-fullscreen={isPageFullscreen ? "true" : "false"}
      onContextMenuCapture={(event) => {
        if (shouldAllowNativeContextMenu(event.target)) {
          event.stopPropagation();
        }
      }}
      onContextMenu={(event) => {
        if (!shouldAllowNativeContextMenu(event.target)) {
          event.preventDefault();
        }
      }}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] text-text lg:flex-row"
    >
      <a
        href="#luma-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-lg focus:bg-accent-solid focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-solid-foreground focus:outline-none focus:ring-2 focus:ring-focus-ring"
      >
        {t.nav.skipToMain}
      </a>

      {/* Desktop Full-Height Collapsible Sidebar (spans 100% window height) */}
      {!isPageFullscreen ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <nav
              aria-label={t.nav.menuToggle}
              data-slot="sidebar"
              data-collapsed={effectiveSidebarCollapsed ? "true" : "false"}
              className={cn(
                "hidden h-full shrink-0 flex-col border-r border-border bg-surface/80 p-2.5 transition-[width] duration-(--motion-normal) lg:flex",
                effectiveSidebarCollapsed ? "w-[60px]" : "w-[248px]",
              )}
            >
              {renderSidebarBody(effectiveSidebarCollapsed)}
            </nav>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-52">
            <ContextMenuItem onSelect={() => void openFilePicker()}>
              {t.actions.openFile}
            </ContextMenuItem>
            {session.platform.capabilities.directoryScanning ? (
              <ContextMenuItem onSelect={() => void handleAddFolderFromShell()}>
                {t.library.addFolder}
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem onSelect={() => setUrlOpen(true)}>
              {t.actions.openUrl}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={toggleSidebarCollapsed}>
              {effectiveSidebarCollapsed ? t.nav.expandSidebar : t.nav.collapseSidebar}
            </ContextMenuItem>
            <ContextMenuSub>
              <ContextMenuSubTrigger>{t.contextMenu.toggleTheme}</ContextMenuSubTrigger>
              <ContextMenuSubContent className="w-40">
                <ContextMenuRadioGroup
                  value={mode}
                  onValueChange={(value) => setMode(value as ThemeMode)}
                >
                  <ContextMenuRadioItem value="dark">{t.theme.dark}</ContextMenuRadioItem>
                  <ContextMenuRadioItem value="light">{t.theme.light}</ContextMenuRadioItem>
                  <ContextMenuRadioItem value="system">{t.theme.system}</ContextMenuRadioItem>
                </ContextMenuRadioGroup>
              </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuItem onSelect={() => setLocale(locale === "en" ? "zh-CN" : "en")}>
              {t.commandPalette.switchLanguage}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => setShortcutsOpen(true)}>
              {t.actions.shortcuts}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : null}

      {/* Mobile Drawer Navigation */}
      <Drawer open={navigationOpen} onOpenChange={setNavigationOpen}>
        <DrawerContent
          side="left"
          closeLabel={t.actions.close}
          className="flex w-72 flex-col justify-between overflow-y-auto pt-[max(1.25rem,env(safe-area-inset-top))]"
        >
          <DrawerTitle className="sr-only">{t.brand.name}</DrawerTitle>
          <DrawerDescription className="sr-only">{t.nav.mobileNavigation}</DrawerDescription>
          <div className="flex min-h-0 flex-1 flex-col">{renderSidebarBody(false)}</div>
          <div className="mt-4 border-t border-border pt-3">
            <ThemePicker mode={mode} resolvedTheme={resolvedTheme} onModeChange={setMode} />
          </div>
        </DrawerContent>
      </Drawer>

      {/* Main Content Pane (stacks header, content, and main-aligned MiniPlayerBar) */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Compact Mobile Header (< lg only) */}
        {!isPageFullscreen ? (
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/95 px-2.5 py-2 lg:hidden">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-10"
                aria-label={t.nav.menuToggle}
                onClick={() => setNavigationOpen(true)}
              >
                <SidebarIcon className="size-5" />
              </Button>
              <svg
                aria-hidden="true"
                viewBox="0 0 32 32"
                className="size-7 shrink-0 text-accent-solid"
              >
                <rect width="32" height="32" rx="9" fill="currentColor" />
                <path
                  d="M10 13v6m5-12v18m5-14v10m5-7v4"
                  stroke="var(--color-accent-solid-foreground)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </svg>
              <span className="truncate text-base font-semibold tracking-tight text-text">
                {t.brand.name}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-md"
                aria-label={t.actions.commandPalette}
                onClick={() => setPaletteOpen(true)}
              >
                <SearchIcon className="size-4" />
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => void openFilePicker()}
                className="gap-1.5 rounded-full px-3"
              >
                <FileVideoIcon className="size-4" />
                <span>{t.actions.openFile}</span>
              </Button>
            </div>
          </header>
        ) : null}

        {drops !== dismissedDrops && drops.length > 0 ? (
          <DropNotices notices={drops} onDismiss={() => setDismissedDrops(drops)} />
        ) : null}

        <main
          id="luma-main"
          ref={mainRef}
          tabIndex={-1}
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col focus:outline-none",
            isPageFullscreen
              ? "overflow-hidden p-0"
              : screen === "player"
                ? "overflow-hidden p-2.5 sm:p-3.5"
                : "overflow-y-auto overscroll-contain px-4 py-4 [scrollbar-gutter:stable] sm:px-6 sm:py-6",
          )}
        >
          <div
            className={cn(
              "flex w-full flex-col",
              isPageFullscreen
                ? "h-full min-h-0"
                : screen === "player"
                  ? "min-h-0 flex-1"
                  : "mx-auto min-h-full max-w-6xl flex-1",
            )}
          >
            {screen === "library" || screen === "continue" || screen === "favourites" ? (
              <LibraryScreen
                session={session}
                mode={libraryMode}
                preferences={libraryPrefs[libraryMode]}
                foldersRevision={foldersRevision}
                onFoldersChanged={bumpFoldersRevision}
                onPreferencesChange={(next) => {
                  setLibraryPrefs((prev) => ({
                    ...prev,
                    [libraryMode]: next,
                  }));
                }}
                onOpen={(item) => {
                  void openFromLibrary(item);
                }}
                onPlayNext={(item) => enqueueLibraryItem(item, true)}
                onEnqueue={(item) => enqueueLibraryItem(item, false)}
                onOpenFile={() => {
                  void openFilePicker();
                }}
                onOpenUrl={() => setUrlOpen(true)}
              />
            ) : (
              <Suspense fallback={<ScreenFallback />}>
                {screen === "playlists" ? (
                  <PlaylistsScreen
                    key={playlistRevision}
                    session={session}
                    selectedPlaylistId={route.playlistId}
                    onSelectPlaylistId={(playlistId) => {
                      navigate("playlists", { playlistId, replace: true });
                    }}
                    onPlayEntries={(entries) => {
                      const spec = sourcesToPlaying(entries, session.player.nextEntryId);
                      if (spec === undefined) return;
                      setDropped(undefined);
                      begin(spec);
                    }}
                    onEnqueueEntries={(entries) => enqueueList(entries, false)}
                    onOpenFile={() => {
                      void openFilePicker();
                    }}
                  />
                ) : screen === "history" ? (
                  <HistoryScreen
                    session={session}
                    onPlaySource={(src, title) => {
                      setDropped(undefined);
                      begin({ source: src, title, upNext: [] });
                    }}
                    onEnqueueSource={(src, title) => enqueueList([{ source: src, title }], false)}
                    onOpenFile={() => {
                      void openFilePicker();
                    }}
                  />
                ) : screen === "settings" ? (
                  <SettingsScreen
                    session={session}
                    alwaysOnTop={alwaysOnTop}
                    pinDisabled={!pinLoaded || pinPending}
                    onTogglePin={toggleAlwaysOnTop}
                    themeMode={mode}
                    resolvedTheme={resolvedTheme}
                    onThemeModeChange={setMode}
                    onFoldersChanged={bumpFoldersRevision}
                    onShowShortcuts={() => setShortcutsOpen(true)}
                    onBackToLibrary={() => setScreen("library")}
                  />
                ) : (
                  <PlayerScreen
                    session={session}
                    activeTitle={playing?.title ?? t.brand.name}
                    source={playing?.source}
                    splitRatio={playerSplitRatio}
                    onSplitRatioChange={setPlayerSplitRatio}
                    onSplitRatioCommit={(next) => {
                      setPlayerSplitRatio(next);
                      writeSplitRatio(next);
                    }}
                    pageFullscreen={isPageFullscreen}
                    onTogglePageFullscreen={togglePageFullscreen}
                    {...(showPlayerSidePanel === undefined
                      ? {}
                      : { showSidePanel: showPlayerSidePanel })}
                    onShowSidePanelChange={setShowPlayerSidePanel}
                    alwaysOnTop={alwaysOnTop}
                    pinDisabled={!pinLoaded || pinPending}
                    onTogglePin={() => {
                      void toggleAlwaysOnTop();
                    }}
                    {...(playing?.loadError === undefined ? {} : { loadError: playing.loadError })}
                    {...(playing?.loadErrorPermissionLocation === undefined
                      ? {}
                      : { loadErrorPermissionLocation: playing.loadErrorPermissionLocation })}
                    {...(playing?.loadErrorHandleId === undefined
                      ? {}
                      : { loadErrorHandleId: playing.loadErrorHandleId })}
                    subtitlesOpen={subtitlesDrawerOpen}
                    onSubtitlesOpenChange={setSubtitlesDrawerOpen}
                    inspectorOpen={inspectorDrawerOpen}
                    onInspectorOpenChange={setInspectorDrawerOpen}
                    subtitleSession={subtitleSession}
                    onPlaylistSaved={() => setPlaylistRevision((value) => value + 1)}
                    onBack={handleBackFromPlayer}
                    onRetryOpen={playing === undefined ? undefined : handleRetryOpen}
                    onOpenFile={() => {
                      void openFilePicker();
                    }}
                    onOpenUrl={() => setUrlOpen(true)}
                    onBrowseLibrary={() => setScreen("library")}
                  />
                )}
              </Suspense>
            )}
          </div>
        </main>

        <MiniPlayerBar
          session={session}
          activeTitle={playing?.title ?? t.brand.name}
          hasActiveMedia={playing !== undefined}
          isPlayerScreen={screen === "player"}
          onExpandPlayer={() => setScreen("player")}
          onOpenQueue={() => setQueueOpen(true)}
          onStopAndClose={handleStopAndCloseMiniPlayer}
        />

        {/* Mobile Bottom Navigation */}
        {!isPageFullscreen ? (
          <nav
            aria-label={t.nav.mobileNavigation}
            className="flex shrink-0 justify-around border-t border-border bg-surface px-1 pb-[env(safe-area-inset-bottom)] lg:hidden"
          >
            {[
              ...primaryNavItems,
              {
                id: "settings" as const,
                label: t.nav.settings,
                shortLabel: t.nav.settingsShort,
                icon: <SettingsIcon className="size-4 shrink-0" />,
              },
            ].map((item) => {
              const visibleLabel = item.shortLabel ?? item.label;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-label={item.label}
                  aria-current={screen === item.id ? "page" : undefined}
                  onClick={() => setScreen(item.id)}
                  className={cn(
                    "relative flex min-h-14 min-w-14 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[11px]",
                    screen === item.id ? "font-medium text-accent" : "text-text-muted",
                  )}
                >
                  {item.icon}
                  <span className="max-w-18 truncate">{visibleLabel}</span>
                </button>
              );
            })}
          </nav>
        ) : null}
      </div>

      <DropOverlay activeMedia={playing !== undefined} />

      <Suspense fallback={null}>
        {queueOpen ? (
          <QueueDrawer
            onPlaylistSaved={() => setPlaylistRevision((value) => value + 1)}
            open={queueOpen}
            onOpenChange={setQueueOpen}
            session={session}
          />
        ) : null}

        {urlOpen ? (
          <OpenUrlDialog
            open={urlOpen}
            onOpenChange={setUrlOpen}
            onPlay={(urlSrc) => {
              setDropped(undefined);
              begin({ source: urlSrc, title: urlSrc.displayName, upNext: [] });
            }}
            onEnqueue={(urlSrc) => {
              enqueueList([{ source: urlSrc, title: urlSrc.displayName }], false);
            }}
          />
        ) : null}

        {shortcutsOpen ? (
          <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        ) : null}
      </Suspense>

      <AppCommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onToggleHelp={() => setShortcutsOpen((prev) => !prev)}
        entries={commandEntries}
        session={session}
        onOpenLibraryItem={openRawLibraryItem}
        onOpenPlaylist={(playlistId) => navigate("playlists", { playlistId })}
      />

      {sidebarFolderToRemove !== undefined ? (
        <ConfirmDialog
          open={sidebarFolderToRemove !== undefined}
          onOpenChange={(open) => {
            if (!open) setSidebarFolderToRemove(undefined);
          }}
          title={t.library.removeFolder}
          description={t.library.removeFolderConfirm(sidebarFolderToRemove.name)}
          confirmLabel={t.actions.remove}
          destructive
          onConfirm={async () => {
            const target = sidebarFolderToRemove;
            setSidebarFolderToRemove(undefined);
            try {
              await session.platform.localFolders?.forget(target.path);
              await session.library.detachFolder(target.id);
            } catch {
              toast({
                title: locale === "zh-CN" ? "移除文件夹失败" : "Could not remove folder",
                variant: "danger",
              });
              return;
            }
            if (libraryPrefs.all.folderId === target.id) {
              setLibraryPrefs((prev) => ({
                ...prev,
                all: { ...prev.all, folderId: "all", offset: 0 },
              }));
            }
            bumpFoldersRevision();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Renders user-safe refusal notices for dropped items that could not be opened.
 */
function DropNotices({
  notices,
  onDismiss,
}: {
  readonly notices: readonly DropNotice[];
  onDismiss: () => void;
}): ReactElement {
  const { t } = useI18n();
  return (
    <div
      role="status"
      data-slot="drop-notices"
      className="flex max-h-32 shrink-0 items-start gap-2 overflow-auto border-b border-border bg-surface px-4 py-2 text-sm sm:px-6"
    >
      <ul className="mx-auto flex w-full max-w-6xl flex-col gap-0.5">
        {notices.map((notice, index) => (
          <li key={`${String(index)}:${notice.name}`} className="text-text-muted">
            <span className="font-mono text-text">{notice.name}</span> — {notice.detail}
          </li>
        ))}
      </ul>
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        {t.actions.dismiss}
      </Button>
    </div>
  );
}
