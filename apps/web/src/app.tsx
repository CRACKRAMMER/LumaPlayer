/**
 * The app shell: a header, a theme, and a choice of screen.
 *
 * It takes the session as a prop rather than importing one, which is the whole
 * point of the file. `apps/desktop` renders this same `App` over a different
 * `PlatformAdapter` — the desktop gets a `luma://` resolver for local files and
 * a Tauri-backed dialog, the web gets a file picker and a directory handle — and
 * nothing below this line can tell which one it got. If the shell imported its
 * own session, the two builds would need two shells, and the second one is where
 * they start to disagree.
 *
 * ## Why the routing is a `useState`
 *
 * Two screens, no URLs, no deep links, no back button that needs to restore a
 * scroll position. A router would be a dependency, a bundle, and a second source
 * of truth about which screen is showing; `useState` is none of those. When a
 * screen needs an address — a shareable link to an item, a browser back that
 * returns to the grid — that is the moment to add one, and it will be obvious.
 *
 * The screen state is `{ source, title }` rather than an id: the library screen
 * already holds the `LibraryItemView`, and the player needs the `MediaSource` to
 * open. Passing the id alone would mean the player reloading what the caller was
 * already holding.
 */

import { useCallback, useState } from "react";

import type { MediaSource } from "@luma/media-core";
import type { LibraryItemView } from "@luma/media-ui";
import { useTheme } from "@luma/ui/theme";

import { ThemePicker } from "./components/theme-picker";
import { themeStore } from "./lib/theme-store";
import { LibraryScreen } from "./screens/library-screen";
import { PlayerScreen } from "./screens/player-screen";
import type { LumaSession } from "./lib/session";

/** What is playing, and what to call it. */
interface Playing {
  readonly source: MediaSource;
  readonly title: string;
}

export interface AppProps {
  /** The composition root, built by whichever entry point is running. */
  readonly session: LumaSession;
}

export function App({ session }: AppProps) {
  const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore });
  const [playing, setPlaying] = useState<Playing | undefined>(undefined);

  const open = useCallback(
    async (card: LibraryItemView): Promise<void> => {
      // The card carries only what is rendered — no source — so the row is read
      // back here. That is one read on a click and none on a render, which is
      // the right way round: a grid that loaded sources for every card would
      // hold a `FileSystemFileHandle` per item for as long as the tab is open.
      const item = await session.library.item(card.id);
      // A row can vanish between the grid painting and the click — another tab
      // removed the folder, or a scan found the file gone. Rendering a player
      // over a source that no longer exists would fail somewhere less obvious.
      if (item === undefined) return;

      // `LibraryItem.source` **is** a `MediaSource` and `LibraryItem.id` is the
      // same string as `source.id`, so there is nothing to convert. The player
      // plays what the library indexed because they are the same object.
      setPlaying({ source: item.source, title: card.title });
    },
    [session.library],
  );

  const close = useCallback(() => {
    setPlaying(undefined);
  }, []);

  return (
    <div className="flex min-h-dvh flex-col bg-background text-text">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <h1 className="text-lg font-semibold">Luma</h1>
        <div className="flex items-center gap-2">
          <span className="text-xs text-text-muted" data-slot="platform">
            {session.platform.kind}
          </span>
          <ThemePicker mode={mode} resolvedTheme={resolvedTheme} onModeChange={setMode} />
        </div>
      </header>

      <main className="flex flex-1 flex-col px-4 py-6 sm:px-6">
        <div className="mx-auto w-full max-w-6xl">
          {playing === undefined ? (
            <LibraryScreen
              session={session}
              onOpen={(item) => {
                void open(item);
              }}
            />
          ) : (
            <PlayerScreen
              // The screen is per source: mounting a new one is what resets the
              // subtitle slots and the error banners, in one step, rather than
              // three effects that each have to notice the change. The engine
              // and the media element are not affected — they live on the
              // session — so nothing is torn down that was not meant to be.
              key={playing.source.id}
              session={session}
              source={playing.source}
              title={playing.title}
              onClose={close}
            />
          )}
        </div>
      </main>
    </div>
  );
}
