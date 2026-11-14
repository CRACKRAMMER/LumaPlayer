/**
 * What a dropped file means, and what Luma does about it (§ 三十七).
 *
 * The platform layer already classifies a drop — `@luma/platform`'s
 * `DragDropContract` reads the bytes, bounds them, and reports what each object
 * *is*. What it deliberately does not do is decide what should happen next,
 * because that depends on state the platform must not hold: is something
 * playing, is there a queue, is there a second subtitle slot free. That decision
 * is this file.
 *
 * ## Why the decision is a pure function
 *
 * `interpretDrop` takes a payload and returns what to do; `useDrops` is a
 * subscription and two React setters around it. The split is the same one the
 * platform makes and for the same reason: the classification can be *wrong* and
 * the lifecycle can *leak*, and a test that has to mount a component and
 * dispatch a real `DragEvent` to check the first one will not be written for
 * the awkward cases — a drop of nothing but `.m3u` files, a drop while the
 * library is empty, a drop of a subtitle with nothing playing.
 *
 * ## The rules, and why they are these rules
 *
 *  - **Media plays.** The first file opens; the rest follow it in the queue.
 *    One rule rather than two, so a drop behaves the same whether or not
 *    something was already playing, and it is the rule § 四十八 states for the
 *    command line: `luma movie.mkv` plays, several files become a queue.
 *  - **Subtitles attach.** § 三十七's own example — a `.srt` dropped onto a
 *    playing video becomes a subtitle rather than replacing the video. It needs
 *    something playing to attach *to*, so a subtitle dropped onto an empty
 *    library is reported rather than silently held. A subtitle dropped in the
 *    same gesture as media is not that case: the media beside it is what it
 *    attaches to.
 *  - **Playlists are refused with a reason.** A dropped `.m3u` is a list of
 *    filesystem paths, and the web build cannot open a path: there is no shell
 *    and no granted root, which is the same fact that makes `file:` sources
 *    unplayable in the browser. Saying so is better than a queue of items that
 *    each fail when reached. The desktop build is where a playlist path is
 *    meaningful.
 *  - **Everything refused is reported.** A drop that does nothing is
 *    indistinguishable from a broken app, and the payload already carries a
 *    user-safe reason for each object. Nothing here is swallowed.
 *
 * ## Names, never paths
 *
 * The notices below carry the display names the platform gave, which are names
 * and not paths — the same rule the error taxonomy follows (§ 88). Nothing in
 * this file reads or forwards a local path, and the strings it produces are
 * rendered, not logged or sent anywhere.
 */

import { useEffect, useState } from "react";

import type {
  DropPayload,
  DropRejectionReason,
  PickedFile,
  PickedPlaylist,
  PickedSubtitle,
  RejectedDrop,
} from "@luma/platform";

import type { LumaSession } from "./session";

/** One thing a drop carried that Luma did not act on, and why. */
export interface DropNotice {
  readonly name: string;
  /** A sentence for the user. Never contains a path. */
  readonly detail: string;
}

/** What a drop asks the application to do. */
export interface DropOutcome {
  /** The file to open now: the first of the drop, when there is one. */
  readonly open?: PickedFile;
  /** The rest of the dropped media, to follow it in the queue. */
  readonly queue: readonly PickedFile[];
  /** Subtitle files to load, in the order they were dropped. */
  readonly subtitles: readonly PickedSubtitle[];
  /** Local playlists included in the drop when accepted by the platform. */
  readonly playlists: readonly PickedPlaylist[];
  /** What Luma could not act on. Shown, never swallowed. */
  readonly notices: readonly DropNotice[];
}

/** A refusal, in the user's terms. The platform's `detail` wins when it has one. */
const REJECTION_TEXT: Record<DropRejectionReason, string> = {
  "unsupported-type": "Luma does not play this kind of file.",
  oversize: "This file is larger than Luma will open.",
  "blocked-scheme": "Luma only opens http and https links.",
  unreadable: "The file could not be read.",
};

/**
 * The playlist refusal.
 *
 * Not a stub and not a promise: this is what the web build can honestly say
 * about a document whose whole content is paths into a filesystem the browser
 * was never granted. The desktop build resolves those paths through `luma://`
 * and does not go through this branch.
 */
const PLAYLIST_TEXT =
  "A playlist of local files needs the desktop build — a browser cannot open a path.";

/**
 * Turn a classified drop into what the application should do.
 *
 * Pure: no session, no state, no clock. `playing` is passed in rather than read,
 * because "is there something to attach a subtitle to" is the one fact the
 * decision needs and the only one this function cannot know.
 */
export function interpretDrop(
  payload: DropPayload,
  options: { readonly playing: boolean; readonly allowPlaylists?: boolean },
): DropOutcome {
  const [first, ...rest] = payload.media;
  const allowPlaylists = options.allowPlaylists ?? false;

  const notices: DropNotice[] = payload.rejected.map((rejected) => noticeFor(rejected));
  const playlists: PickedPlaylist[] = [];

  for (const playlist of payload.playlists) {
    if (allowPlaylists) {
      playlists.push(playlist);
    } else {
      notices.push({ name: playlist.name, detail: PLAYLIST_TEXT });
    }
  }

  // A subtitle in a drop that also carries media is never orphaned: the media
  // in the same payload is what it attaches to. Dragging a film and its `.srt`
  // out of a folder together is one gesture selecting two files, and it should
  // behave like two.
  const attaches = options.playing || first !== undefined;
  const subtitles = attaches ? payload.subtitles : [];

  if (!attaches) {
    for (const subtitle of payload.subtitles) {
      notices.push({
        name: subtitle.name,
        detail: "Open something first — a subtitle attaches to what is playing.",
      });
    }
  }

  return {
    ...(first === undefined ? {} : { open: first }),
    queue: rest,
    subtitles,
    playlists,
    notices,
  };
}

function noticeFor(rejected: RejectedDrop): DropNotice {
  return {
    name: rejected.name,
    // The platform's `detail` is written for the user and is more specific than
    // the reason alone ("the file is 4.2 GB"). Where it has one, it is the
    // better sentence; the table above is the fallback for a backend that
    // reports a reason and nothing else.
    detail: rejected.detail ?? REJECTION_TEXT[rejected.reason],
  };
}

export interface UseDropsOptions {
  /** Whether anything is playing, for the subtitle rule above. */
  readonly playing: boolean;
  /** Whether playlist files (.m3u / .m3u8) can be resolved by this runtime. */
  readonly allowPlaylists?: boolean;
  /**
   * What to do about it. The app decides; this hook only interprets.
   *
   * Pass a stable function — a `useCallback`. It is a dependency of the
   * subscription below, so a fresh arrow on every render tears the subscription
   * down and rebuilds it on every render. That is wasteful rather than wrong:
   * React runs a subscription's cleanup and its replacement inside one commit,
   * so there is no window in which a drop could be missed.
   */
  readonly onDrop: (outcome: DropOutcome) => void;
}

/**
 * Subscribe to the platform's drops for as long as the app is mounted.
 *
 * Returns the notices to render. Acting on the outcome is left to the caller,
 * because the outcome is a description of a change and the caller is what holds
 * the state being changed — nothing here can open a source, queue a file, or
 * put a subtitle in a slot, and a hook that reached for the session to do those
 * things would be a second place the player's lifecycle lives.
 */
export function useDrops(session: LumaSession, options: UseDropsOptions): readonly DropNotice[] {
  const [notices, setNotices] = useState<readonly DropNotice[]>([]);

  const { playing, allowPlaylists = false, onDrop } = options;
  const { platform } = session;

  useEffect(
    () =>
      platform.dragDrop.subscribe((payload) => {
        const outcome = interpretDrop(payload, { playing, allowPlaylists });
        onDrop(outcome);
        // Set unconditionally, so a drop carrying nothing Luma can use clears
        // whatever the previous one said — a stale notice is a claim about the
        // drop the user just made.
        setNotices(outcome.notices);
      }),
    [platform, playing, allowPlaylists, onDrop],
  );

  return notices;
}
