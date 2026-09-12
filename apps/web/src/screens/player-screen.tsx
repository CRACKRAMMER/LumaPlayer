/**
 * The player: one `PlayerRoot`, one subtitle overlay, and the two slots.
 *
 * Everything visual below the header comes from `@luma/media-ui` — the viewport
 * that adopts the app's media element, the transport, the timeline, the
 * keyboard shortcuts, the auto-hiding. What this file adds is the two things a
 * component library cannot do for itself:
 *
 *  1. It owns the *subtitle documents*. `PlayerRoot`'s `overlay` slot takes
 *     React, and the cues have to come from somewhere; loading and parsing them
 *     is an application concern, because only the application has a file dialog.
 *  2. It owns the *surface* — the `<video>` the engine was built over, which
 *     lives on the session and outlives this screen.
 *
 * ## Why the overlay is a slot and not props
 *
 * Any player worth using has a second subtitle slot with its own size, position
 * and style (§ the brief's "dual subtitles with independent size/position/style
 * — not two strings concatenated"), and that is a component with its own state,
 * not two more props on the root. `SubtitleOverlay` takes both cue lists and
 * renders two independently-styled layers; this screen decides which documents
 * go in them and nothing else.
 *
 * ## What is deliberately absent
 *
 * No menus for audio, quality or chapters yet. The controls bar exposes what the
 * controller can honestly answer for — play, seek, volume, rate, fullscreen,
 * picture-in-picture, screenshot — and the rest waits for the screens that give
 * them somewhere to live. A quality menu over a plain file would list nothing,
 * and an empty menu is worse than no menu.
 *
 * No queue *list* either. A multi-file drop is queued on the controller, which
 * is what plays them in order, but nothing renders the queue yet: the data is
 * there and the UI for it is not.
 */

import { useCallback, useEffect, useState } from "react";

import { MediaError, type MediaSource } from "@luma/media-core";
import {
  DEFAULT_SUBTITLE_LAYER_SETTINGS,
  PlayerRoot,
  SubtitleOverlay,
  useCurrentTime,
} from "@luma/media-ui";
import type { SubtitleCueSource } from "@luma/media-ui";
import type { PickedSubtitle } from "@luma/platform";
import type { QueueEntry } from "@luma/player-core";
import { parseSubtitle } from "@luma/subtitles";
import type { Cue } from "@luma/subtitles";
import { Button } from "@luma/ui";

import type { LumaSession } from "../lib/session";

export interface PlayerScreenProps {
  readonly session: LumaSession;
  readonly source: MediaSource;
  readonly title: string;
  /**
   * Files to queue behind this one, from a multi-file drop.
   *
   * Stable for as long as the screen lives: the app builds it once, when it
   * decides to open, and never rebuilds it. That is what makes it safe in the
   * open effect's dependencies.
   */
  readonly upNext?: readonly QueueEntry[];
  /** Subtitles a drop carried, waiting to be put in a slot. */
  readonly dropped?: DroppedSubtitles;
  readonly onClose: () => void;
}

/**
 * A batch of dropped subtitle files, and which drop it was.
 *
 * The token is not decoration. Without it a subtitle-only drop would have no
 * way to say "this is a new event": the files would be compared by identity or
 * by content, and dragging the same `.srt` in twice — the common case, when the
 * first attempt was the wrong track — would be indistinguishable from the
 * render that followed it.
 */
export interface DroppedSubtitles {
  /** Changes on every drop. The value means nothing; only the change does. */
  readonly token: number;
  readonly files: readonly PickedSubtitle[];
}

/** Which slot a subtitle file was opened into. */
type Slot = "primary" | "secondary";

interface LoadedSubtitle {
  readonly name: string;
  readonly cues: readonly Cue[];
}

/**
 * Where a subtitle that was *dropped* goes.
 *
 * The first free slot, and the secondary when neither is free. The fallback is
 * a choice rather than an accident — something has to give when two tracks are
 * already loaded and a third arrives — and it is the secondary because that is
 * the track the user added second and the one they are most likely to be
 * swapping for a better copy of the same translation. A user who wanted the
 * other one replaced can open a file into it explicitly; the buttons above the
 * player do exactly that.
 */
function freeSlot(current: Partial<Record<Slot, LoadedSubtitle>>): Slot {
  return current.primary === undefined ? "primary" : "secondary";
}

/**
 * Parse a batch of subtitle files, keeping the first failure.
 *
 * `parseSubtitle` is the whole safety story for subtitles (§ 68): it decodes,
 * bounds, parses and sanitises, and what comes back is `Cue` objects with
 * structured runs — never markup to be injected. The overlay renders those runs
 * as elements; nothing in this file ever touches `innerHTML`.
 */
function parseAll(files: readonly PickedSubtitle[]): {
  readonly loaded: readonly { readonly name: string; readonly cues: readonly Cue[] }[];
  readonly error?: string;
} {
  const loaded: { name: string; cues: readonly Cue[] }[] = [];
  let error: string | undefined;

  for (const file of files) {
    const parsed = parseSubtitle(file.text, { filename: file.name });
    if (parsed.ok) {
      loaded.push({ name: file.name, cues: parsed.value.document.cues });
    } else {
      // First failure wins. A drop of four files where two are broken should say
      // something rather than nothing, and the first message is the one the user
      // is most likely to act on; the files that parsed still loaded.
      error ??= parsed.error.message;
    }
  }

  return { loaded, ...(error === undefined ? {} : { error }) };
}

export function PlayerScreen({
  session,
  source,
  title,
  upNext = [],
  dropped,
  onClose,
}: PlayerScreenProps) {
  const { controller, element } = session.player;

  const [subtitles, setSubtitles] = useState<Partial<Record<Slot, LoadedSubtitle>>>({});
  const [subtitleError, setSubtitleError] = useState<string | undefined>(undefined);
  const [playbackError, setPlaybackError] = useState<string | undefined>(undefined);

  // Opened here and not by the library screen: the source is a prop, and a
  // screen that opened a source it does not own would have to hand it back
  // through the tree. `autoplay` is on because the user clicked a card, which is
  // an unambiguous request to play it.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        if (upNext.length > 0) {
          // A drop of several files. They go in as one list, through the frame,
          // because the frame is what knows whether the engine has to change
          // first and because `open` followed by `enqueue` does not do what it
          // looks like — see `PlayerFrame.openQueue`.
          await session.player.openQueue(
            [{ id: source.id, source, title }, ...upNext],
            { autoplay: true },
          );
        } else {
          await session.player.open(source, { autoplay: true });
        }
        if (cancelled) return;
        setPlaybackError(undefined);
      } catch (error) {
        // The engine reports failures through the state machine as well, and
        // `PlayerRoot` renders its own panel for those. This catches the rejects
        // that never reach it — a source the app refused before the engine saw
        // it — so nothing is left as an unhandled rejection.
        if (cancelled) return;
        setPlaybackError(
          error instanceof MediaError ? error.message : "This source could not be opened.",
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [session.player, source, title, upNext]);

  const openSubtitle = useCallback(
    async (slot: Slot): Promise<void> => {
      const picked = await session.platform.dialogs.openSubtitle();
      if (picked === undefined) return;

      const { loaded, error } = parseAll([picked]);
      setSubtitleError(error);
      const file = loaded[0];
      if (file !== undefined) setSubtitles((current) => ({ ...current, [slot]: file }));
    },
    [session.platform.dialogs],
  );

  // A drop of subtitles with no media in it: the app opens nothing, so this
  // screen is not remounted and the files arrive as a changed prop instead. The
  // slots are brought up to date *during render* rather than in an effect,
  // which is React's own answer for a prop that has to be folded into state
  // ("adjusting state when a prop changes"): the parse is pure, so the whole
  // adjustment is, and an effect would paint one frame with the old subtitles
  // and then immediately re-render — a flash of the wrong text on screen.
  //
  // The token is what makes a drop an event. Comparing the *files* would make
  // dragging the same `.srt` in twice a no-op, and comparing against `undefined`
  // would make it fire again on every unrelated render.
  const [appliedDrop, setAppliedDrop] = useState<number | undefined>(undefined);
  if (dropped !== undefined && dropped.token !== appliedDrop) {
    setAppliedDrop(dropped.token);

    const { loaded, error } = parseAll(dropped.files);
    setSubtitleError(error);
    if (loaded.length > 0) {
      setSubtitles((current) => {
        const next = { ...current };
        for (const file of loaded) next[freeSlot(next)] = file;
        return next;
      });
    }
  }

  const closeSubtitle = useCallback((slot: Slot): void => {
    setSubtitles((current) => {
      const next = { ...current };
      delete next[slot];
      return next;
    });
  }, []);

  // The overlay is a pure function of the playhead, so the playhead is read
  // here — from the controller's coalesced `time-update`, not from the element's
  // raw `timeupdate`, which fires several times per frame on some browsers.
  const currentTime = useCurrentTime(controller);

  const cues: SubtitleCueSource = {
    primary: subtitles.primary?.cues ?? [],
    secondary: subtitles.secondary?.cues ?? [],
  };

  // The secondary layer starts disabled — it is off until a second file is
  // opened — so the switch is turned on exactly when one is. Nothing else in the
  // settings is overridden, which leaves each file's own typesetting intact.
  const settings = {
    ...DEFAULT_SUBTITLE_LAYER_SETTINGS,
    secondary: {
      ...DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary,
      enabled: subtitles.secondary !== undefined,
    },
  };

  return (
    <section aria-labelledby="player-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="player-heading" className="truncate text-base font-medium" title={title}>
            {title}
          </h2>
          <p className="truncate text-sm text-text-muted" title={source.displayName}>
            {source.displayName}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              void openSubtitle("primary");
            }}
          >
            {subtitles.primary === undefined ? "Add subtitles" : "Replace subtitles"}
          </Button>
          {subtitles.primary === undefined ? null : (
            <Button variant="secondary" onClick={() => closeSubtitle("primary")}>
              Turn off subtitles
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              void openSubtitle("secondary");
            }}
          >
            {subtitles.secondary === undefined ? "Add second subtitles" : "Replace second"}
          </Button>
          {subtitles.secondary === undefined ? null : (
            <Button variant="secondary" onClick={() => closeSubtitle("secondary")}>
              Turn off second
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>

      {subtitleError !== undefined ? (
        <p role="alert" className="rounded-md bg-surface px-3 py-2 text-sm text-text">
          {subtitleError}
        </p>
      ) : null}

      {playbackError !== undefined ? (
        <p role="alert" className="rounded-md bg-surface px-3 py-2 text-sm text-text">
          {playbackError}
        </p>
      ) : null}

      <PlayerRoot
        controller={controller}
        surface={element}
        label={title}
        className="aspect-video w-full overflow-hidden rounded-lg bg-black"
        overlay={
          <SubtitleOverlay
            cues={cues}
            settings={settings}
            currentTime={currentTime}
            // The subtitle files here are external — the engine has no native
            // text track for them — so nothing else will say this text out loud.
            announce={subtitles.primary !== undefined}
          />
        }
        onRetry={() => {
          void session.player.open(source, { autoplay: true });
        }}
      />
    </section>
  );
}
