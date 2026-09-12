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
import { parseSubtitle } from "@luma/subtitles";
import type { Cue } from "@luma/subtitles";
import { Button } from "@luma/ui";

import type { LumaSession } from "../lib/session";

export interface PlayerScreenProps {
  readonly session: LumaSession;
  readonly source: MediaSource;
  readonly title: string;
  readonly onClose: () => void;
}

/** Which slot a subtitle file was opened into. */
type Slot = "primary" | "secondary";

interface LoadedSubtitle {
  readonly name: string;
  readonly cues: readonly Cue[];
}

export function PlayerScreen({ session, source, title, onClose }: PlayerScreenProps) {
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
        await session.player.open(source, { autoplay: true });
        if (!cancelled) setPlaybackError(undefined);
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
  }, [session.player, source]);

  const openSubtitle = useCallback(
    async (slot: Slot): Promise<void> => {
      const picked = await session.platform.dialogs.openSubtitle();
      if (picked === undefined) return;

      // `parseSubtitle` is the whole safety story for subtitles (§ 68): it
      // decodes, bounds, parses and sanitises, and what comes back is `Cue`
      // objects with structured runs — never markup to be injected. The overlay
      // renders those runs as elements; nothing here ever touches `innerHTML`.
      const parsed = parseSubtitle(picked.text, { filename: picked.name });
      if (!parsed.ok) {
        setSubtitleError(parsed.error.message);
        return;
      }

      setSubtitleError(undefined);
      setSubtitles((current) => ({
        ...current,
        [slot]: { name: picked.name, cues: parsed.value.document.cues },
      }));
    },
    [session.platform.dialogs],
  );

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
