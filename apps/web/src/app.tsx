/**
 * Unified Luma application shell shared by `apps/web` and `apps/desktop`.
 *
 * Receives the composition-root `LumaSession` over props so every runtime
 * difference (Web File System vs. Desktop Tauri IPC / `ffprobe` / `ffmpeg` / OS
 * launch intents) stays encapsulated behind `@luma/platform`.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";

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
import type { QueueEntry } from "@luma/player-core";
import { Button, cn, ToastProvider, TooltipProvider, useTheme } from "@luma/ui";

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
import { isLikelyAudioSource } from "./lib/playback-plan-runner";
import type { LumaSession } from "./lib/session";
import { themeStore } from "./lib/theme-store";
import { useDrops, type DropNotice, type DropOutcome } from "./lib/use-drops";
import { HistoryScreen } from "./screens/history-screen";
import { LibraryScreen } from "./screens/library-screen";
import { PlayerScreen, type DroppedSubtitles } from "./screens/player-screen";
import { PlaylistsScreen } from "./screens/playlists-screen";
import { SettingsScreen } from "./screens/settings-screen";

type ScreenId =
  | "library"
  | "continue"
  | "favourites"
  | "playlists"
  | "history"
  | "player"
  | "settings";

interface Playing {
  readonly token: number;
  readonly initialSource: MediaSource;
  readonly source: MediaSource;
  readonly title: string;
  readonly upNext: readonly QueueEntry[];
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
  const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore });
  const queue = usePlayerQueue(session.player.controller);

  const [screen, setScreen] = useState<ScreenId>("library");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [playing, setPlaying] = useState<Playing | undefined>(undefined);
  const [playerViewMode, setPlayerViewMode] = useState<"video" | "music">("video");
  const [dropped, setDropped] = useState<DroppedSubtitles | undefined>(undefined);
  const [queueOpen, setQueueOpen] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);

  const nextToken = useRef(0);
  const openedTokenRef = useRef<number | undefined>(undefined);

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
      const tok = mintToken();
      setPlayerViewMode(isLikelyAudioSource(next.source) ? "music" : "video");
      setPlaying({
        token: tok,
        initialSource: next.source,
        source: next.source,
        title: next.title,
        upNext: next.upNext,
      });
      if (next.navigate !== false) {
        setScreen("player");
      }
    },
    [mintToken],
  );

  // Open new playback requests once per token so navigating between Library and
  // Player never reloads or interrupts active media.
  useEffect(() => {
    if (playing === undefined || openedTokenRef.current === playing.token) return;
    openedTokenRef.current = playing.token;
    const { token, initialSource, title, upNext } = playing;
    let cancelled = false;

    void session.recordOpened(initialSource, title);

    const startPlayback = async (): Promise<void> => {
      if (upNext.length > 0) {
        const firstEntry: QueueEntry = {
          id: initialSource.id,
          source: initialSource,
          title,
        };
        await session.player.openQueue([firstEntry, ...upNext]);
      } else {
        await session.player.open(initialSource);
      }
    };

    void startPlayback().catch((error: unknown) => {
      if (cancelled || openedTokenRef.current !== token) return;
      const message = error instanceof Error ? error.message : String(error);
      setPlaying((current) =>
        current?.token === token ? { ...current, loadError: message } : current,
      );
    });

    return () => {
      cancelled = true;
    };
  }, [playing, session]);

  // Keep active source & title synced when the queue auto-advances or jumps.
  useEffect(() => {
    return session.player.controller.on("source-changed", ({ source: nextSource }) => {
      if (nextSource === undefined) return;
      const fallbackTitle = resolveTarget(nextSource).displayName;
      let changedFromPrevious = false;
      setPlaying((current) => {
        if (current === undefined) return current;
        if (current.source.id === nextSource.id) {
          return current.loadError === undefined ? current : { ...current, loadError: undefined };
        }
        changedFromPrevious = true;
        return {
          ...current,
          source: nextSource,
          title: fallbackTitle,
          loadError: undefined,
        };
      });
      if (changedFromPrevious) {
        void session.recordOpened(nextSource, fallbackTitle);
      }
    });
  }, [session]);

  // Query initial desktop Always-on-Top state once.
  useEffect(() => {
    if (session.platform.kind !== "desktop") return;
    let cancelled = false;
    void session.platform.system.window
      .isAlwaysOnTop()
      .then((value) => {
        if (!cancelled) setAlwaysOnTop(value);
      })
      .catch(() => {});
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
    let cancelled = false;
    void session.platform.system.launch
      .initialLocations()
      .then((locations) => {
        if (!cancelled && locations.length > 0) {
          openLaunchLocations(locations);
        }
      })
      .catch(() => {});
    const unsubscribe = session.platform.system.launch.subscribe((locations) => {
      openLaunchLocations(locations);
    });
    return () => {
      cancelled = true;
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
    const picked = await session.platform.dialogs.openFiles({ multiple: true });
    const spec = sourcesToPlaying(
      picked.map((file) => ({ source: file.source, title: file.name })),
    );
    if (spec === undefined) return;
    setDropped(undefined);
    begin(spec);
  }, [begin, session.platform.dialogs]);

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
            | { source: MediaSource; title: string; upNext: readonly QueueEntry[] }
            | undefined;
          for (const playlist of outcome.playlists) {
            const imported = await session.library.importPlaylist(playlist.text, {
              importedFrom: playlist.name,
            });
            if (firstPlayable === undefined && imported.document.entries.length > 0) {
              firstPlayable = sourcesToPlaying(
                imported.document.entries.map((entry) => ({
                  source: entry.isUrl
                    ? urlSource(entry.location, { origin: "playlist", displayName: entry.title })
                    : filePathSource(entry.location, { origin: "playlist", displayName: entry.title }),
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
        })();
      }
    },
    [begin, mintToken, session.library],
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
      upNext: playing.upNext,
      navigate: true,
    });
  }, [begin, playing]);

  const toggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    await session.platform.system.window.setAlwaysOnTop(next).catch(() => {
      setAlwaysOnTop(!next);
    });
  }, [alwaysOnTop, session.platform.system.window]);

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
          setPlayerViewMode((prev) => (prev === "video" ? "music" : "video"));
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
    [
      t,
      playing,
      locale,
      setLocale,
      setMode,
      openFilePicker,
      session.player,
    ],
  );

  const renderSidebarSection = (section: "library" | "workspace", heading: string): ReactElement => (
    <div className="space-y-1">
      {!sidebarCollapsed ? (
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
                onClick={() => setScreen(item.id)}
                className={cn(
                  "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  active
                    ? "bg-accent/15 font-medium text-accent"
                    : "text-text-muted hover:bg-surface-elevated hover:text-text",
                  sidebarCollapsed && "justify-center px-2",
                )}
              >
                {item.icon}
                {!sidebarCollapsed ? (
                  <>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.activeDot ? (
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full bg-accent"
                      />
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
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-text">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-surface/85 px-4 py-2.5 backdrop-blur-md sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={sidebarCollapsed ? t.nav.expandSidebar : t.nav.collapseSidebar}
            onClick={() => setSidebarCollapsed((prev) => !prev)}
          >
            <SidebarIcon className="size-4" />
          </Button>
          <h1 className="text-lg font-semibold tracking-tight text-text">{t.brand.name}</h1>
          <span
            className="rounded-pill border border-border bg-surface-elevated px-2 py-0.5 text-[11px] font-medium text-text-muted"
            data-slot="platform"
          >
            {session.platform.kind}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label={t.actions.commandPalette}
            onClick={() => setPaletteOpen(true)}
            className="gap-1.5"
          >
            <SearchIcon className="size-3.5" />
            <span className="hidden md:inline">{t.actions.commandPalette}</span>
            <kbd className="hidden rounded border border-border bg-surface px-1 text-[10px] font-mono text-text-muted sm:inline">
              Ctrl+K
            </kbd>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              void openFilePicker();
            }}
            className="gap-1.5"
          >
            <FileVideoIcon className="size-4" />
            <span className="hidden sm:inline">{t.actions.openFile}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setUrlOpen(true)}
            className="gap-1.5"
          >
            <LinkIcon className="size-4" />
            <span className="hidden sm:inline">{t.actions.openUrl}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t.actions.queue}
            onClick={() => setQueueOpen(true)}
            className="gap-1.5"
          >
            <QueueIcon className="size-4" />
            <span className="hidden sm:inline">{t.actions.queue}</span>
            {queue.entries.length > 0 ? (
              <span className="rounded-pill bg-accent/15 px-1.5 text-[11px] font-semibold text-accent">
                {queue.entries.length}
              </span>
            ) : null}
          </Button>

          {session.platform.kind === "desktop" ? (
            <Button
              type="button"
              variant={alwaysOnTop ? "secondary" : "ghost"}
              size="icon-sm"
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
            className="gap-1.5 px-2.5"
          >
            <GlobeIcon className="size-4" />
            <span className="text-xs font-medium">{locale === "en" ? "EN" : "中文"}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t.actions.shortcuts}
            onClick={() => setShortcutsOpen(true)}
          >
            <KeyboardIcon className="size-4" />
          </Button>

          <ThemePicker mode={mode} resolvedTheme={resolvedTheme} onModeChange={setMode} />
        </div>
      </header>

      {drops.length > 0 ? <DropNotices notices={drops} /> : null}

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={t.nav.menuToggle}
          data-slot="sidebar"
          className={cn(
            "flex shrink-0 flex-col gap-3 border-r border-border bg-surface/60 p-2.5 transition-all",
            sidebarCollapsed ? "w-14" : "w-56",
          )}
        >
          {renderSidebarSection("library", t.nav.sectionLibrary)}
          {renderSidebarSection("workspace", t.nav.sectionWorkspace)}
        </nav>

        <main className="min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto w-full max-w-6xl">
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
                themeMode={mode}
                resolvedTheme={resolvedTheme}
                onThemeModeChange={setMode}
              />
            ) : (
              <PlayerScreen
                session={session}
                activeTitle={playing?.title ?? t.brand.name}
                source={playing?.source}
                viewMode={playerViewMode}
                onViewModeChange={setPlayerViewMode}
                {...(playing?.loadError === undefined ? {} : { loadError: playing.loadError })}
                dropped={dropped}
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
        playerViewMode={playerViewMode}
        onExpandPlayer={() => setScreen("player")}
        onOpenQueue={() => setQueueOpen(true)}
      />

      <QueueDrawer open={queueOpen} onOpenChange={setQueueOpen} session={session} />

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
function DropNotices({ notices }: { readonly notices: readonly DropNotice[] }): ReactElement {
  return (
    <div
      role="status"
      data-slot="drop-notices"
      className="shrink-0 border-b border-border bg-surface px-4 py-2 text-sm sm:px-6"
    >
      <ul className="mx-auto flex w-full max-w-6xl flex-col gap-0.5">
        {notices.map((notice, index) => (
          <li key={`${String(index)}:${notice.name}`} className="text-text-muted">
            <span className="font-mono text-text">{notice.name}</span> — {notice.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}
