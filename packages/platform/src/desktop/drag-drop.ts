/**
 * The desktop `DragDropContract` (§ 三十七).
 *
 * ## The files never touch the WebView's own drag events
 *
 * Tauri intercepts an OS file drag before the WebView sees it and hands the
 * paths to Rust, which registers them and emits
 * [`luma://opened`](crate::commands::library::OPENED_EVENT) with ids. So the
 * browser's `drop` event never fires for a file, and this adapter does not
 * listen for one — the whole classification happens on this side of the seam,
 * over an event payload.
 *
 * A consequence worth stating plainly: **`target` is always `"window"`.** The
 * shell's event says which files arrived and not where they landed, and the
 * player element cannot report a hit-test it never performed. Reporting
 * `"player"` from a guess would be worse than reporting the truth, because the
 * contract's whole point is that the app decides what a drop means and it can
 * only decide from what it was told.
 *
 * ## Classification is by *kind*, and reading is a second step
 *
 * `mediaKindFromPath` decides which of the three lists a file belongs in. That
 * is a decision this adapter may make, because it is a fact about the file. What
 * it may not do is decide that a dropped `.srt` attaches to the current title —
 * that is § 三十七's *behaviour*, and it depends on whether something is playing
 * above this seam.
 *
 * A subtitle or playlist therefore has to be *read*, and read asynchronously:
 * `read_text_source` takes the id Rust minted and returns the text. The contract
 * anticipates this — "a backend that needs time does that above this seam where
 * a progress indicator can be rendered" — so the payload is emitted once it is
 * complete rather than partially filled, and the handler always receives a
 * finished `DropPayload`.
 *
 * ## What is refused, and how
 *
 * A file `mediaKindFromPath` does not recognise is `unsupported-type`. A read
 * that fails is `unreadable`, carrying Rust's own message — which is written to
 * be safe to show and to name no path. Neither throws: a drop handler runs
 * inside an event callback and a throw there is a silent no-op from the user's
 * point of view, which is exactly the failure `rejected` exists to prevent.
 */

import { createLogger, type Unsubscribe } from "@luma/shared";
import { filePathSource, mediaKindFromPath } from "@luma/media-core";
import type {
  DragDropContract,
  DropPayload,
  DropTargetKind,
  RejectedDrop,
} from "../contracts/drag-drop";
import type { PickedFile, PickedPlaylist, PickedSubtitle } from "../contracts/dialogs";
import { Subscribers } from "../internal/subscribers";
import { MAX_PLAYLIST_BYTES, MAX_SUBTITLE_BYTES } from "../security/limits";
import type { Bridge } from "./bridge";

const logger = createLogger("luma:platform:desktop");

/** The event `commands::library::open_paths` emits. Must match `OPENED_EVENT`. */
const OPENED_EVENT = "luma://opened";

/** One entry of Rust's `OpenedMedia`. */
interface OpenedMedia {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly size: number;
}

/** What `read_text_source` returns. */
interface PickedText {
  readonly name: string;
  readonly text: string;
}

/**
 * How long a dropped document's read may take before the drop is abandoned.
 *
 * The read is a local file access inside Rust, so this is not a network budget —
 * it is a guard against a drop whose promise never settles, which would leave
 * the payload undelivered and the user with a drop that visibly did nothing.
 * It matches the shape of `PROBE_TIMEOUT_SECS` rather than a UI animation: a
 * subtitle on a slow network mount is still expected to arrive.
 */
const READ_TIMEOUT_MS = 30_000;

export interface DesktopDragDropOptions {
  readonly bridge: Bridge;
}

export class DesktopDragDropAdapter implements DragDropContract {
  private readonly bridge: Bridge;
  private readonly subscribers = new Subscribers<DropPayload>();
  private detach: Unsubscribe | undefined;
  private generation = 0;
  private disposed = false;

  constructor(options: DesktopDragDropOptions) {
    this.bridge = options.bridge;
  }

  /**
   * Subscribe to drops, attaching the shell listener on the first subscriber.
   *
   * Attached lazily and detached with the last subscriber, for the reason
   * `DesktopLaunch` gives: an IPC listener that outlives the app holds the whole
   * store alive through its closure, and a player that unmounts is a normal
   * event rather than a shutdown.
   */
  subscribe(handler: (payload: DropPayload) => void): Unsubscribe {
    if (this.disposed) {
      // A subscriber arriving after `dispose()` gets a working unsubscribe
      // rather than an attachment that would leak past the teardown that just
      // ran. Silence is correct here: there is no drop to miss, because the
      // adapter is gone.
      return () => {};
    }

    if (this.subscribers.size === 0) void this.attach(this.generation);
    const remove = this.subscribers.add(handler);

    return () => {
      remove();
      if (this.subscribers.size === 0) this.detachNow();
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachNow();
    this.subscribers.clear();
  }

  private async attach(generation: number): Promise<void> {
    let remove: Unsubscribe;
    try {
      remove = await this.bridge.listen<OpenedMedia[]>(OPENED_EVENT, (opened) => {
        void this.deliver(opened);
      });
    } catch (error) {
      logger.warn("Files dropped on the window will not reach the app.", {
        reason: error instanceof Error ? error.name : "unknown",
      });
      return;
    }

    // The subscription may have been torn down while `listen` was in flight —
    // see `DesktopLaunch.generation` for the sequence that produces this.
    if (this.disposed || this.generation !== generation) {
      remove();
      return;
    }
    this.detach = remove;
  }

  private detachNow(): void {
    this.generation += 1;
    this.detach?.();
    this.detach = undefined;
  }

  /**
   * Classify a drop, read whatever has to be read, and hand over the payload.
   *
   * Sequential rather than concurrent: a drop is a handful of files, each read
   * is a local one, and the ordering of `rejected` matters to a message that
   * lists them.
   */
  private async deliver(opened: readonly OpenedMedia[]): Promise<void> {
    const media: PickedFile[] = [];
    const subtitles: PickedSubtitle[] = [];
    const playlists: PickedPlaylist[] = [];
    const rejected: RejectedDrop[] = [];

    for (const file of opened) {
      const kind = mediaKindFromPath(file.name);
      switch (kind) {
        case "video":
        case "audio":
        case "image":
          media.push({
            source: filePathSource(file.path, {
              origin: "drop",
              displayName: file.name,
              size: file.size,
            }),
            name: file.name,
            size: file.size,
          });
          break;

        case "subtitle":
        case "playlist": {
          const text = await this.readDocument(file, rejected);
          if (text === undefined) break;
          if (kind === "subtitle") subtitles.push(text);
          else playlists.push(text);
          break;
        }

        default:
          // `undefined` and `"unknown"` alike. A `.txt` a user dragged in by
          // accident is not an error to log — it is a drop the app declines, and
          // the payload says which file and why.
          rejected.push({
            name: file.name,
            reason: "unsupported-type",
            detail: "Luma does not open this kind of file.",
          });
      }
    }

    this.subscribers.emit({
      target: WINDOW_TARGET,
      media,
      subtitles,
      playlists,
      rejected,
      // No `text`. The shell's event carries paths and a position, not the
      // clipboard flavours a browser's `DataTransfer` would — and inventing an
      // empty string would make "no text was dropped" indistinguishable from
      // "text was dropped and it was empty".
    });
  }

  /**
   * Read a dropped document, or record why it could not be read.
   *
   * Returns `undefined` after pushing to `rejected`, so the caller has one thing
   * to check rather than two.
   */
  private async readDocument(
    file: OpenedMedia,
    rejected: RejectedDrop[],
  ): Promise<PickedText | undefined> {
    const isSubtitle = mediaKindFromPath(file.name) === "subtitle";
    const limit = isSubtitle ? MAX_SUBTITLE_BYTES : MAX_PLAYLIST_BYTES;
    try {
      return await withTimeout(
        this.bridge.call<PickedText>(
          "read_text_source",
          { request: { source: { id: file.id }, maxBytes: limit } },
          isSubtitle ? "subtitle-parse" : "unknown",
        ),
        READ_TIMEOUT_MS,
      );
    } catch (error) {
      // The message is Rust's and is safe to show: it names the rule, never the
      // path (`MediaError::with_subject` takes an already-redacted value).
      rejected.push({
        name: file.name,
        reason: "unreadable",
        detail: error instanceof Error ? error.message : "That file could not be read.",
      });
      return undefined;
    }
  }
}

/**
 * Every desktop drop lands on the window.
 *
 * A named constant rather than a literal at the one call site, because the
 * reasoning above is the answer to "why is this not `'player'` some of the
 * time?" and a reader who greps for `"player"` should find this explanation.
 */
const WINDOW_TARGET: DropTargetKind = "window";

/**
 * Race a promise against a deadline, rejecting with a plain `Error`.
 *
 * The timer is cleared on both paths: an unsettled `Promise.race` keeps the
 * losing branch's timer alive, and a drop that resolves in 20 ms would otherwise
 * hold a 30-second timer for the rest of the session.
 */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("That file took too long to read.")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
