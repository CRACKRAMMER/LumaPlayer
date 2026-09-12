/**
 * The memory backend's drag and drop: a payload you hand it, delivered to the
 * app's subscribers.
 *
 * There is no classification here, and that is the point. The *web* backend's job
 * is to decide what a dropped thing is from bytes it did not author
 * (`web/drag-drop.ts`); a fake has no bytes to inspect, so it takes the finished
 * `DropPayload` — which also makes it the way a test drives the app's drop
 * handling without a DOM, a `DataTransfer` or a synthetic event.
 *
 * `dropPayload()` fills in the empty collections, because a test that cares about
 * one subtitle should not have to write four arrays to say so.
 */

import type { DragDropContract, DropPayload, DropTargetKind } from "../contracts/drag-drop";
import type { PickedPlaylist, PickedFile, PickedSubtitle } from "../contracts/dialogs";
import { Subscribers } from "../internal/subscribers";

export interface DropPayloadInit {
  readonly target?: DropTargetKind;
  readonly media?: readonly PickedFile[];
  readonly subtitles?: readonly PickedSubtitle[];
  readonly playlists?: readonly PickedPlaylist[];
  readonly rejected?: DropPayload["rejected"];
  readonly text?: string;
}

/** A complete payload from a partial one. */
export function dropPayload(init: DropPayloadInit = {}): DropPayload {
  return {
    target: init.target ?? "window",
    media: init.media ?? [],
    subtitles: init.subtitles ?? [],
    playlists: init.playlists ?? [],
    rejected: init.rejected ?? [],
    ...(init.text === undefined ? {} : { text: init.text }),
  };
}

export class MemoryDragDropAdapter implements DragDropContract {
  // The same subscriber set the web adapter uses, so a test that passes against
  // the fake is testing the delivery rules the browser actually applies —
  // idempotent unsubscribe and one throwing subscriber not stopping the others.
  private readonly subscribers = new Subscribers<DropPayload>();

  subscribe(handler: (payload: DropPayload) => void): () => void {
    return this.subscribers.add(handler);
  }

  /** How many subscribers are attached. A test asserting a cleanup wants this. */
  get subscriberCount(): number {
    return this.subscribers.size;
  }

  /** Deliver a payload, exactly as a real drop would. */
  emit(payload: DropPayload): void {
    this.subscribers.emit(payload);
  }

  /** Build and deliver in one call, for the common case. */
  drop(init: DropPayloadInit = {}): void {
    this.emit(dropPayload(init));
  }

  dispose(): void {
    this.subscribers.clear();
  }
}
