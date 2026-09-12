/**
 * Drag and drop (§ 三十七).
 *
 * ## The platform says what was dropped; the app decides what it means
 *
 * § 三十七's example — dropping a `.srt` onto a playing video adds it as a
 * subtitle rather than replacing the video — is a *decision*, and it depends on
 * state the platform layer must not hold (is something playing? is a subtitle
 * track already there? did the user drag one file or twelve?). So the drop is
 * classified by what the bytes *are*, not by what should happen next: media,
 * subtitle text, a playlist document, or refused. The categories are on the
 * payload and the caller composes the behaviour.
 *
 * ## Refusals travel with the payload
 *
 * A dropped object can be refused for four reasons that the user must be told
 * about: an unsupported file type, a file over a size limit (§ 66), a URL whose
 * scheme Luma does not open (§ 67), or a read that failed. `rejected` carries
 * them instead of throwing, because a drop handler runs inside a DOM event and
 * an exception there is a silent no-op from the user's point of view — a file
 * that simply does nothing when dropped. Every entry names the file and the
 * reason so the app can say so.
 *
 * ## Cancellation
 *
 * There is none. A drop is instantaneous; the payload is complete when the
 * handler runs. `payload.reading` does not exist for the same reason — the
 * contract deliberately hands over finished values, and a backend that needs
 * time (fetching a dropped URL's headers, say) does that above this seam where
 * a progress indicator can be rendered.
 */

import type { Unsubscribe } from "@luma/shared";
import type { PickedFile, PickedPlaylist, PickedSubtitle } from "./dialogs";

/**
 * Where the drop landed.
 *
 * `player` means an element that is currently showing media; `window` means
 * anywhere else. It is reported rather than interpreted: the app is what knows
 * that a subtitle dropped on the player attaches to the current title.
 */
export type DropTargetKind = "window" | "player";

export const DROP_REJECTION_REASONS = [
  /** The runtime classified it as neither media, subtitle nor playlist. */
  "unsupported-type",
  /** Over a size limit. See `security/limits.ts`. */
  "oversize",
  /** A URL whose scheme Luma will not open. § 67. */
  "blocked-scheme",
  /** The runtime refused to hand over the bytes — permissions, a revoked handle. */
  "unreadable",
] as const;

export type DropRejectionReason = (typeof DROP_REJECTION_REASONS)[number];

export interface RejectedDrop {
  /**
   * Display name, or a redacted stand-in when the runtime gave none.
   *
   * This is a *name*, not a path: it is what the app shows the user in "Luma
   * could not open X". Local paths never appear here (§ 88).
   */
  readonly name: string;
  readonly reason: DropRejectionReason;
  /** A short, user-safe explanation. Never contains a full path. */
  readonly detail?: string;
}

export interface DropPayload {
  readonly target: DropTargetKind;
  readonly media: readonly PickedFile[];
  readonly subtitles: readonly PickedSubtitle[];
  readonly playlists: readonly PickedPlaylist[];
  readonly rejected: readonly RejectedDrop[];
  /**
   * The drop's plain text, already size-bounded.
   *
   * Dragging a link out of a browser's address bar produces `text/uri-list`
   * (parsed above) and `text/plain`, and dragging a file out of some file
   * managers produces paths in `text/plain`. It is passed through for the app
   * to interpret rather than guessed at here.
   */
  readonly text?: string;
}

export interface DragDropContract {
  /**
   * Called once per drop.
   *
   * A subscriber that throws must not break the others or the DOM event, so
   * backends isolate the call — see the web implementation's note.
   */
  subscribe(handler: (payload: DropPayload) => void): Unsubscribe;
}
