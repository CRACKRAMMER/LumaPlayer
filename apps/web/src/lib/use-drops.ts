import { useEffect, useRef, useState } from "react";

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

export interface DropNoticeMessages {
  readonly unsupportedType: string;
  readonly oversize: string;
  readonly blockedScheme: string;
  readonly unreadable: string;
  readonly playlistDesktopOnly: string;
  readonly subtitleNeedsMedia: string;
}

const DEFAULT_DROP_MESSAGES: DropNoticeMessages = {
  unsupportedType: "Luma does not play this kind of file.",
  oversize: "This file is larger than Luma will open.",
  blockedScheme: "Luma only opens http and https links.",
  unreadable: "The file could not be read.",
  playlistDesktopOnly:
    "A playlist of local files needs the desktop build — a browser cannot open a path.",
  subtitleNeedsMedia: "Open something first — a subtitle attaches to what is playing.",
};

function reasonText(reason: DropRejectionReason, messages: DropNoticeMessages): string {
  switch (reason) {
    case "unsupported-type":
      return messages.unsupportedType;
    case "oversize":
      return messages.oversize;
    case "blocked-scheme":
      return messages.blockedScheme;
    case "unreadable":
      return messages.unreadable;
  }
}

export function interpretDrop(
  payload: DropPayload,
  options: {
    readonly playing: boolean;
    readonly allowPlaylists?: boolean;
    readonly messages?: DropNoticeMessages;
  },
): DropOutcome {
  const [first, ...rest] = payload.media;
  const allowPlaylists = options.allowPlaylists ?? false;
  const messages = options.messages ?? DEFAULT_DROP_MESSAGES;

  const notices: DropNotice[] = payload.rejected.map((rejected) => noticeFor(rejected, messages));
  const playlists: PickedPlaylist[] = [];

  for (const playlist of payload.playlists) {
    if (allowPlaylists) {
      playlists.push(playlist);
    } else {
      notices.push({ name: playlist.name, detail: messages.playlistDesktopOnly });
    }
  }

  const attaches = options.playing || first !== undefined;
  const subtitles = attaches ? payload.subtitles : [];

  if (!attaches) {
    for (const subtitle of payload.subtitles) {
      notices.push({
        name: subtitle.name,
        detail: messages.subtitleNeedsMedia,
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

function noticeFor(rejected: RejectedDrop, messages: DropNoticeMessages): DropNotice {
  return {
    name: rejected.name,
    detail: rejected.detail ?? reasonText(rejected.reason, messages),
  };
}

export interface UseDropsOptions {
  /** Whether anything is playing, for the subtitle rule above. */
  readonly playing: boolean;
  /** Whether playlist files (.m3u / .m3u8) can be resolved by this runtime. */
  readonly allowPlaylists?: boolean;
  /** Localized drop refusal copy. */
  readonly messages?: DropNoticeMessages;
  readonly onDrop: (outcome: DropOutcome) => void;
}

export function useDrops(session: LumaSession, options: UseDropsOptions): readonly DropNotice[] {
  const [notices, setNotices] = useState<readonly DropNotice[]>([]);
  const { platform } = session;
  const latestOptions = useRef(options);
  useEffect(() => {
    latestOptions.current = options;
  });

  // Subscribe once per platform instance so desktop drop / open-with listeners
  // never experience a resubscribe gap when playback state or locale changes.
  useEffect(
    () =>
      platform.dragDrop.subscribe((payload) => {
        const current = latestOptions.current;
        const outcome = interpretDrop(payload, {
          playing: current.playing,
          allowPlaylists: current.allowPlaylists ?? false,
          ...(current.messages === undefined ? {} : { messages: current.messages }),
        });
        current.onDrop(outcome);
        setNotices(outcome.notices);
      }),
    [platform],
  );

  return notices;
}
