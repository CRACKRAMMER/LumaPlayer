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
 *
 * ## Why the key is a counter and not the source id
 *
 * `PlayerScreen` mounts per *open*, not per source. Keying on `source.id` looks
 * equivalent and is not: clicking the same card twice would not change the key,
 * so the second click would remount nothing and the player would carry on from
 * wherever the first one had got to — a card that visibly does nothing when you
 * click it a second time. The counter changes on every open because that is
 * what it counts.
 *
 * ## Why the drop handler lives here
 *
 * A drop can change what is playing, and this is where that state is. It can
 * also change what is playing *and* add a subtitle in one gesture, which is why
 * the two are set as one — see `useDrops` for what a drop is taken to mean and
 * why the queue is applied by the player screen rather than here.
 */

import { useCallback, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { MediaSource } from "@luma/media-core";
import type { LibraryItemView } from "@luma/media-ui";
import type { QueueEntry } from "@luma/player-core";
import { useTheme } from "@luma/ui/theme";

import { ThemePicker } from "./components/theme-picker";
import { themeStore } from "./lib/theme-store";
import { useDrops } from "./lib/use-drops";
import type { DropNotice, DropOutcome } from "./lib/use-drops";
import { LibraryScreen } from "./screens/library-screen";
import { PlayerScreen } from "./screens/player-screen";
import type { DroppedSubtitles } from "./screens/player-screen";
import type { LumaSession } from "./lib/session";

/** What is playing, what to call it, and what follows it. */
interface Playing {
  readonly source: MediaSource;
  readonly title: string;
  /**
   * Which open this is.
   *
   * The player screen is keyed on it, so opening *anything* mounts a fresh one —
   * including opening the same file twice, which would otherwise be a no-op
   * because the key would not change. Counting is the whole mechanism: the
   * number means nothing, and nothing reads it.
   */
  readonly token: number;
  /** Files that follow this one. Empty for a single item. */
  readonly upNext: readonly QueueEntry[];
}

export interface AppProps {
  /** The composition root, built by whichever entry point is running. */
  readonly session: LumaSession;
}

export function App({ session }: AppProps) {
  const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore });
  const [playing, setPlaying] = useState<Playing | undefined>(undefined);
  const [dropped, setDropped] = useState<DroppedSubtitles | undefined>(undefined);

  // One counter for both, because both are asking the same question — "is this
  // the same event as the one I already handled?" — and neither ever compares
  // its number against the other's. Two counters would be two things to keep
  // straight for no gain.
  const nextToken = useRef(0);
  const token = useCallback((): number => {
    nextToken.current += 1;
    return nextToken.current;
  }, []);

  const begin = useCallback(
    (next: Omit<Playing, "token">) => {
      setPlaying({ ...next, token: token() });
    },
    [token],
  );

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
      begin({ source: item.source, title: card.title, upNext: [] });
    },
    [begin, session.library],
  );

  const onDrop = useCallback(
    (outcome: DropOutcome): void => {
      // Recorded before the open, because the open remounts the player screen
      // and the fresh screen reads this on its first render. A drop can carry
      // both — a video and its `.srt` dragged out of a folder together — and
      // the branch below must not cost the subtitle.
      //
      // A drop with no subtitles sets this to `undefined` rather than leaving
      // the last one in place. That is not about the screen currently showing —
      // it has already applied its own drop and would ignore the value — but
      // about the *next* one: a screen mounted by a later click or a later drop
      // would find a pending batch belonging to neither, and attach a subtitle
      // to the wrong film.
      setDropped(
        outcome.subtitles.length === 0
          ? undefined
          : { token: token(), files: outcome.subtitles },
      );

      if (outcome.open === undefined) return;

      begin({
        source: outcome.open.source,
        title: outcome.open.name,
        // Carried, not queued. The queue is applied by the player screen, which
        // goes through `PlayerFrame.openQueue` — opening first and enqueueing
        // second does not work, and neither does the reverse. See that method
        // for why the ordering is not the problem.
        upNext: outcome.queue.map((file) => ({
          id: file.source.id,
          source: file.source,
          title: file.name,
        })),
      });
    },
    [begin, token],
  );

  const drops = useDrops(session, { playing: playing !== undefined, onDrop });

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

      {drops.length > 0 ? <DropNotices notices={drops} /> : null}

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
              // The screen is per open: mounting a new one is what resets the
              // subtitle slots and the error banners, in one step, rather than
              // three effects that each have to notice the change. The engine
              // and the media element are not affected — they live on the
              // session — so nothing is torn down that was not meant to be.
              key={String(playing.token)}
              session={session}
              source={playing.source}
              title={playing.title}
              upNext={playing.upNext}
              dropped={dropped}
              onClose={close}
            />
          )}
        </div>
      </main>
    </div>
  );
}

/**
 * What a drop could not be used for.
 *
 * Rendered rather than logged, and above the fold rather than beside the file
 * that caused it, because the drop could have been made anywhere on the page: a
 * message next to the grid would be a message the user never sees if they
 * dropped onto the header. It is a `status` and not an `alert` — nothing here
 * interrupts, and a refused file is not an emergency.
 *
 * No dismiss button. The list is replaced by the next drop, which is the only
 * thing that can make it stale.
 */
function DropNotices({ notices }: { readonly notices: readonly DropNotice[] }): ReactElement {
  return (
    <div
      role="status"
      data-slot="drop-notices"
      className="border-b border-border bg-surface px-4 py-2 text-sm sm:px-6"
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
