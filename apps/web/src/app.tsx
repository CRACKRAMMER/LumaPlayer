/**
 * Unified Luma application shell shared by `apps/web` and `apps/desktop`.
 *
 * Receives the composition-root `LumaSession` over props so every runtime
 * difference (Web File System vs. Desktop Tauri IPC / `ffprobe` / `ffmpeg` / OS
 * launch intents) stays encapsulated behind `@luma/platform`.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import type { LibraryItem } from "@luma/library-core";
import {
  filePathSource,
  isAllowedMediaUrl,
  resolveTarget,
  urlSource,
  type MediaSource,
} from "@luma/media-core";
import { usePlayerQueue, type LibraryItemView } from "@luma/media-ui";
import type { LaunchLocation } from "@luma/platform";
import { currentEntry, type QueueEntry } from "@luma/player-core";
import {
  Button,
  cn,
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerDescription,
  DrawerClose,
  useToast,
  ToastProvider,
  TooltipProvider,
  useTheme,
} from "@luma/ui";

import { AppCommandPalette, type AppCommandEntry } from "./components/app-command-palette";
import {
  ClockIcon,
  FileVideoIcon,
  GlobeIcon,
  HeartIcon,
  HistoryIcon,
  KeyboardIcon,
  LibraryIcon,
  LinkIcon,
  ListMusicIcon,
  PinIcon,
  PlayCircleIcon,
  QueueIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
} from "./components/icons";
import { MiniPlayerBar } from "./components/mini-player-bar";
import { OpenUrlDialog } from "./components/open-url-dialog";
import { QueueDrawer } from "./components/queue-drawer";
import { ShortcutsDialog } from "./components/shortcuts-dialog";
import { ThemePicker } from "./components/theme-picker";
import { I18nProvider, useI18n } from "./lib/i18n";
import type { LumaSession } from "./lib/session";
import { themeStore } from "./lib/theme-store";
import { useDrops, type DropNotice, type DropOutcome } from "./lib/use-drops";
import { HistoryScreen } from "./screens/history-screen";
import { LibraryScreen } from "./screens/library-screen";
import { PlayerScreen } from "./screens/player-screen";
import { useSubtitleSession, type DroppedSubtitles } from "./lib/use-subtitle-session";
import { useSleepTimer } from "./lib/use-sleep-timer";
import { PlaylistsScreen } from "./screens/playlists-screen";
import { SettingsScreen } from "./screens/settings-screen";

type ScreenId =
  "library" | "continue" | "favourites" | "playlists" | "history" | "player" | "settings";

interface Playing {
  readonly token: number;
  readonly source: MediaSource;
  readonly title: string;
  readonly loadError?: string;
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
): { source: MediaSource; title: string; upNext: readonly QueueEntry[] } | undefined {
  const [first, ...rest] = entries;
  if (first === undefined) return undefined;
  return {
    source: first.source,
    title: first.title ?? resolveTarget(first.source).displayName,
    upNext: rest.map((entry) => ({
      id: entry.source.id,
      source: entry.source,
      title: entry.title ?? resolveTarget(entry.source).displayName,
    })),
  };
}

export function App({ session }: AppProps) {
  return (
    <I18nProvider>
      <TooltipProvider>
        <ToastProvider>
          <AppShell session={session} />
        </ToastProvider>
      </TooltipProvider>
    </I18nProvider>
  );
}

interface NavItemConfig {
  readonly id: ScreenId;
  readonly label: string;
  readonly section: "library" | "workspace";
  readonly icon: ReactNode;
  readonly badge?: number;
  readonly activeDot?: boolean;
}

function AppShell({ session }: AppProps) {
  const { t, locale, setLocale } = useI18n();
  const { toast } = useToast();
  const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore });
  const queue = usePlayerQueue(session.player.controller);

  const [screen, setScreen] = useState<ScreenId>("library");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [playing, setPlaying] = useState<Playing | undefined>(undefined);
  const [playerLayout, setPlayerLayout] = useState<"listening" | "theater">(() => {
    try {
      return localStorage.getItem("luma.player.layout") === "theater" ? "theater" : "listening";
    } catch {
      return "listening";
    }
  });
  const [playerMediaWidth, setPlayerMediaWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("luma.player.mediaWidth"));
      return saved >= 40 && saved <= 75 ? saved : 58;
    } catch {
      return 58;
    }
  });
  const [showPlayerLyrics, setShowPlayerLyrics] = useState(() => {
    try {
      return localStorage.getItem("luma.player.showLyrics") !== "false";
    } catch {
      return true;
    }
  });
  const [dropped, setDropped] = useState<DroppedSubtitles | undefined>(undefined);
  const subtitleSession = useSubtitleSession(session, playing?.source, dropped);
  const timer = useSleepTimer(session, playing !== undefined);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [playlistRevision, setPlaylistRevision] = useState(0);
  const [queueOpen, setQueueOpen] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [pinPending, setPinPending] = useState(false);
  const [pinLoaded, setPinLoaded] = useState(false);
  const [dismissedDrops, setDismissedDrops] = useState<readonly DropNotice[]>([]);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [screen]);

  const nextToken = useRef(0);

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
      // The controller owns the queue and releases file objects as entries
      // are removed. Keep only the current item in the shell.
      const opening = upNext.length
        ? session.player.openQueue([{ id: source.id, source, title }, ...upNext])
        : session.player.open(source);
      void opening.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        setPlaying((current) =>
          current?.token === token && current.source === source
            ? { ...current, loadError: message }
            : current,
        );
      });
    },
    [mintToken, session.player],
  );

  // Keep recording independent of React's scheduling of state updaters.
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
      setPlaying((current) => {
        if (!current) return current;
        if (current.source === source && !current.loadError) return current;
        return { ...current, source, title, loadError: undefined };
      });
    });
  }, [session]);

  const recorded = useRef<{ token: number; source: MediaSource } | undefined>(undefined);
  useEffect(() => {
    if (!playing) {
      recorded.current = undefined;
      return;
    }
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
      const spec = sourcesToPlaying(sources.map((source) => ({ source })));
      if (spec === undefined) return;
      setDropped(undefined);
      begin(spec);
    },
    [begin],
  );

  // Consume OS launch arguments / double-clicked files and subscribe to live arrivals.
  useEffect(() => {
    let active = true;
    let receivedLive = false;
    const launch = session.platform.system.launch;
    const unsubscribe = launch.subscribe((locations) => {
      if (!active || locations.length === 0) return;
      receivedLive = true;
      openLaunchLocations(locations);
    });
    // StrictMode immediately disposes the first subscription. Only the
    // surviving mount may consume the shell's one-shot startup arguments.
    queueMicrotask(() => {
      if (!active) return;
      void launch
        .initialLocations()
        .then((locations) => {
          if (active && !receivedLive && locations.length) openLaunchLocations(locations);
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [session.platform.system.launch, openLaunchLocations]);

  const openFromLibrary = useCallback(
    async (card: LibraryItemView): Promise<void> => {
      const item = await session.library.item(card.id);
      if (item === undefined) return;
      setDropped(undefined);
      begin({ source: item.source, title: card.title, upNext: [] });
    },
    [begin, session.library],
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
    );
    if (spec === undefined) return;
    setDropped(undefined);
    begin(spec);
  }, [begin, session.platform.dialogs, locale, toast]);

  const enqueueList = useCallback(
    (
      entries: ReadonlyArray<{ readonly source: MediaSource; readonly title: string }>,
      playNextOnly = false,
    ): void => {
      const queueEntries: QueueEntry[] = entries.map((entry) => ({
        id: entry.source.id,
        source: entry.source,
        title: entry.title,
      }));
      if (queueEntries.length === 0) return;

      if (playing === undefined) {
        const spec = sourcesToPlaying(entries);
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
    [begin, playing, session.player.controller],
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

      if (outcome.open !== undefined) {
        begin({
          source: outcome.open.source,
          title: outcome.open.name,
          upNext: outcome.queue.map((file) => ({
            id: file.source.id,
            source: file.source,
            title: file.name,
          })),
        });
        return;
      }

      if (outcome.playlists.length > 0) {
        void (async () => {
          let firstPlayable:
            { source: MediaSource; title: string; upNext: readonly QueueEntry[] } | undefined;
          for (const playlist of outcome.playlists) {
            const imported = await session.library.importPlaylist(playlist.text, {
              importedFrom: playlist.name,
            });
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
              );
            }
          }
          if (firstPlayable !== undefined) {
            begin(firstPlayable);
          } else {
            setScreen("playlists");
          }
        })().catch(() =>
          toast({
            title: locale === "zh-CN" ? "播放列表导入失败" : "Playlist import failed",
            variant: "danger",
          }),
        );
      }
    },
    [begin, mintToken, session.library, locale, toast],
  );

  const drops = useDrops(session, {
    playing: playing !== undefined,
    allowPlaylists: session.platform.kind !== "web",
    onDrop,
  });

  const handleBackFromPlayer = useCallback(() => {
    const status = session.player.controller.getState().status;
    if (status === "error" || playing?.loadError !== undefined) {
      setPlaying(undefined);
    }
    setScreen("library");
  }, [playing?.loadError, session.player.controller]);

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

  const navItems: readonly NavItemConfig[] = useMemo(
    () => [
      {
        id: "library",
        label: t.nav.library,
        section: "library",
        icon: <LibraryIcon className="size-4 shrink-0" />,
      },
      {
        id: "continue",
        label: t.nav.continueWatching,
        section: "library",
        icon: <ClockIcon className="size-4 shrink-0" />,
      },
      {
        id: "favourites",
        label: t.nav.favourites,
        section: "library",
        icon: <HeartIcon className="size-4 shrink-0" />,
      },
      {
        id: "playlists",
        label: t.nav.playlists,
        section: "library",
        icon: <ListMusicIcon className="size-4 shrink-0" />,
      },
      {
        id: "history",
        label: t.nav.history,
        section: "library",
        icon: <HistoryIcon className="size-4 shrink-0" />,
      },
      {
        id: "player",
        label: t.nav.nowPlaying,
        section: "workspace",
        icon: <PlayCircleIcon className="size-4 shrink-0" />,
        activeDot: playing !== undefined,
      },
      {
        id: "settings",
        label: t.nav.settings,
        section: "workspace",
        icon: <SettingsIcon className="size-4 shrink-0" />,
      },
    ],
    [t.nav, playing],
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
      {
        item: {
          id: "media:open-url",
          label: t.actions.openUrl,
          group: t.commandPalette.groupMedia,
        },
        run: () => setUrlOpen(true),
      },
      {
        item: {
          id: "media:queue",
          label: t.actions.queue,
          group: t.commandPalette.groupMedia,
        },
        run: () => setQueueOpen(true),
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
          void session.player.controller.togglePlay();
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
          void session.player.nextEntry();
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
          void session.player.previousEntry();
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
          void session.player.controller.toggleMute();
        },
      },
      {
        item: {
          id: "playback:mode",
          label: t.commandPalette.toggleMode,
          group: t.commandPalette.groupPlayback,
          disabled: playing === undefined,
        },
        run: () => {
          setPlayerLayout((prev) => {
            const next = prev === "theater" ? "listening" : "theater";
            try {
              localStorage.setItem("luma.player.layout", next);
            } catch {
              /* storage unavailable */
            }
            return next;
          });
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
        run: () => setShortcutsOpen(true),
      },
    ],
    [t, playing, locale, setLocale, setMode, openFilePicker, session.player],
  );

  const renderSidebarSection = (
    section: "library" | "workspace",
    heading: string,
    compact = sidebarCollapsed,
  ): ReactElement => (
    <div className="space-y-1">
      {!compact ? (
        <div className="px-2.5 pt-2 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
          {heading}
        </div>
      ) : null}
      <div className="space-y-0.5">
        {navItems
          .filter((item) => item.section === section)
          .map((item) => {
            const active = screen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                aria-label={item.label}
                title={item.label}
                onClick={() => {
                  setNavigationOpen(false);
                  setScreen(item.id);
                }}
                className={cn(
                  "flex w-full min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  active
                    ? "bg-accent/15 font-medium text-accent"
                    : "text-text-muted hover:bg-surface-elevated hover:text-text",
                  compact && "justify-center px-2",
                )}
              >
                {item.icon}
                {!compact ? (
                  <>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.activeDot ? (
                      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" />
                    ) : null}
                  </>
                ) : null}
              </button>
            );
          })}
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] text-text">
      <header className="flex shrink-0 items-center justify-between gap-1 border-b border-border bg-surface/90 px-2 py-2 sm:px-4 lg:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={sidebarCollapsed ? t.nav.expandSidebar : t.nav.collapseSidebar}
            onClick={() => setSidebarCollapsed((prev) => !prev)}
            className="hidden lg:inline-flex"
          >
            <SidebarIcon className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-10 lg:hidden"
            aria-label={t.nav.menuToggle}
            onClick={() => setNavigationOpen(true)}
          >
            <SidebarIcon className="size-5" />
          </Button>
          <svg aria-hidden="true" viewBox="0 0 32 32" className="size-8 shrink-0 text-accent">
            <rect width="32" height="32" rx="10" fill="currentColor" />
            <path
              d="M10 13v6m5-12v18m5-14v10m5-7v4"
              stroke="var(--color-accent-foreground)"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </svg>
          <h1 className="text-xl font-semibold tracking-tight text-text max-[365px]:sr-only">
            {t.brand.name}
          </h1>
          <span className="sr-only" data-slot="platform">
            {/android/i.test(navigator.userAgent) ? "Android" : session.platform.kind}
          </span>
        </div>

        <div className="flex items-center gap-0.5 lg:gap-2 max-sm:[&>button]:min-h-10 max-sm:[&>button]:min-w-10">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            title={t.actions.commandPalette}
            aria-label={t.actions.commandPalette}
            onClick={() => setPaletteOpen(true)}
            className="gap-1.5"
          >
            <SearchIcon className="size-3.5" />
            <span className="hidden xl:inline">{t.actions.commandPalette}</span>
            <kbd className="hidden rounded border border-border bg-surface px-1 text-[10px] font-mono text-text-muted lg:inline">
              Ctrl+K
            </kbd>
          </Button>

          <Button
            type="button"
            variant="primary"
            title={t.actions.openFile}
            aria-label={t.actions.openFile}
            size="sm"
            onClick={() => {
              void openFilePicker();
            }}
            className="gap-1.5 rounded-full px-2.5"
          >
            <FileVideoIcon className="size-4" />
            <span className="hidden lg:inline">{t.actions.openFile}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t.actions.openUrl}
            title={t.actions.openUrl}
            onClick={() => setUrlOpen(true)}
            className="gap-1.5 rounded-full px-2.5"
          >
            <LinkIcon className="size-4" />
            <span className="hidden xl:inline">{t.actions.openUrl}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            title={t.actions.queue}
            aria-label={t.actions.queue}
            onClick={() => setQueueOpen(true)}
            className="gap-1.5 rounded-full px-2.5"
          >
            <QueueIcon className="size-4" />
            <span className="hidden xl:inline">{t.actions.queue}</span>
            {queue.entries.length > 0 ? (
              <span className="rounded-pill bg-accent/15 px-1.5 text-[11px] font-semibold text-accent">
                {queue.entries.length}
              </span>
            ) : null}
          </Button>

          {session.platform.capabilities.alwaysOnTop ? (
            <Button
              type="button"
              variant={alwaysOnTop ? "secondary" : "ghost"}
              size="icon-sm"
              disabled={!pinLoaded || pinPending}
              title={t.actions.alwaysOnTop}
              aria-pressed={alwaysOnTop}
              aria-label={t.actions.alwaysOnTop}
              onClick={() => {
                void toggleAlwaysOnTop();
              }}
            >
              <PinIcon className={cn("size-4", alwaysOnTop && "text-accent")} />
            </Button>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t.actions.language}
            data-slot="language-toggle"
            onClick={() => setLocale(locale === "en" ? "zh-CN" : "en")}
            className="hidden gap-1.5 px-2.5 sm:inline-flex"
          >
            <GlobeIcon className="size-4" />
            <span className="text-xs font-medium">{locale === "en" ? "EN" : "中文"}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t.actions.shortcuts}
            className="hidden sm:inline-flex"
            onClick={() => setShortcutsOpen(true)}
          >
            <KeyboardIcon className="size-4" />
          </Button>

          <div className="hidden md:block">
            <ThemePicker mode={mode} resolvedTheme={resolvedTheme} onModeChange={setMode} />
          </div>
        </div>
      </header>

      <Drawer open={navigationOpen} onOpenChange={setNavigationOpen}>
        <DrawerContent
          side="left"
          className="w-72 overflow-y-auto pt-[max(1.25rem,env(safe-area-inset-top))]"
        >
          <div className="flex items-center justify-between">
            <DrawerTitle>{t.brand.name}</DrawerTitle>
            <DrawerClose asChild>
              <Button size="sm" variant="ghost">
                {t.actions.close}
              </Button>
            </DrawerClose>
          </div>
          <DrawerDescription className="sr-only">{t.nav.mobileNavigation}</DrawerDescription>
          {renderSidebarSection("library", t.nav.sectionLibrary, false)}
          {renderSidebarSection("workspace", t.nav.sectionWorkspace, false)}
        </DrawerContent>
      </Drawer>
      {drops !== dismissedDrops && drops.length > 0 ? (
        <DropNotices notices={drops} onDismiss={() => setDismissedDrops(drops)} />
      ) : null}

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={t.nav.menuToggle}
          data-slot="sidebar"
          className={cn(
            "hidden shrink-0 flex-col gap-4 overflow-y-auto border-r border-border bg-surface/60 p-2.5 transition-all lg:flex",
            sidebarCollapsed ? "w-14" : "w-56",
          )}
        >
          {renderSidebarSection("library", t.nav.sectionLibrary)}
          {renderSidebarSection("workspace", t.nav.sectionWorkspace)}
        </nav>

        <main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-5">
          <div
            className={cn("mx-auto w-full", screen === "player" ? "max-w-[100rem]" : "max-w-6xl")}
          >
            {screen === "library" || screen === "continue" || screen === "favourites" ? (
              <LibraryScreen
                session={session}
                mode={
                  screen === "continue"
                    ? "continue"
                    : screen === "favourites"
                      ? "favourites"
                      : "all"
                }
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
            ) : screen === "playlists" ? (
              <PlaylistsScreen
                key={playlistRevision}
                session={session}
                onPlayEntries={(entries) => {
                  const spec = sourcesToPlaying(entries);
                  if (spec === undefined) return;
                  setDropped(undefined);
                  begin(spec);
                }}
                onEnqueueEntries={(entries) => enqueueList(entries, false)}
              />
            ) : screen === "history" ? (
              <HistoryScreen
                session={session}
                onPlaySource={(src, title) => {
                  setDropped(undefined);
                  begin({ source: src, title, upNext: [] });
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
              />
            ) : (
              <PlayerScreen
                session={session}
                activeTitle={playing?.title ?? t.brand.name}
                source={playing?.source}
                layout={playerLayout}
                onLayoutChange={(next) => {
                  setPlayerLayout(next);
                  try {
                    localStorage.setItem("luma.player.layout", next);
                  } catch {
                    /* storage unavailable */
                  }
                }}
                mediaWidth={playerMediaWidth}
                onMediaWidthChange={(next) => {
                  setPlayerMediaWidth(next);
                  try {
                    localStorage.setItem("luma.player.mediaWidth", String(next));
                  } catch {
                    /* storage unavailable */
                  }
                }}
                showLyrics={showPlayerLyrics}
                onShowLyricsChange={(next) => {
                  setShowPlayerLyrics(next);
                  try {
                    localStorage.setItem("luma.player.showLyrics", String(next));
                  } catch {
                    /* storage unavailable */
                  }
                }}
                {...(playing?.loadError === undefined ? {} : { loadError: playing.loadError })}
                subtitleSession={subtitleSession}
                timer={timer}
                onBack={handleBackFromPlayer}
                onRetryOpen={playing === undefined ? undefined : handleRetryOpen}
                onOpenFile={() => {
                  void openFilePicker();
                }}
                onOpenUrl={() => setUrlOpen(true)}
                onBrowseLibrary={() => setScreen("library")}
                onOpenQueue={() => setQueueOpen(true)}
              />
            )}
          </div>
        </main>
      </div>

      <MiniPlayerBar
        session={session}
        activeTitle={playing?.title ?? t.brand.name}
        hasActiveMedia={playing !== undefined}
        isPlayerScreen={screen === "player"}
        onExpandPlayer={() => setScreen("player")}
        onOpenQueue={() => setQueueOpen(true)}
      />

      <nav
        aria-label={t.nav.mobileNavigation}
        className="flex shrink-0 justify-around border-t border-border bg-surface px-1 pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        {navItems
          .filter((item) => ["library", "player", "playlists", "settings"].includes(item.id))
          .map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              aria-current={screen === item.id ? "page" : undefined}
              onClick={() => setScreen(item.id)}
              className={cn(
                "flex min-h-14 min-w-14 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-[10px]",
                screen === item.id ? "text-accent" : "text-text-muted",
              )}
            >
              {item.icon}
              <span className="max-w-18 truncate">{item.label}</span>
            </button>
          ))}
      </nav>

      <QueueDrawer
        onPlaylistSaved={() => setPlaylistRevision((value) => value + 1)}
        open={queueOpen}
        onOpenChange={setQueueOpen}
        session={session}
      />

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

      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

      <AppCommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onToggleHelp={() => setShortcutsOpen((prev) => !prev)}
        entries={commandEntries}
      />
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
