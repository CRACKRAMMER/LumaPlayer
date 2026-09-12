/**
 * `MemoryDragDropAdapter` — how a test drives the app's drop handling.
 *
 * The classification that decides whether a dropped thing is media, a subtitle or
 * a refusal lives in `web/drag-drop.ts`, where the bytes are. What is left here is
 * *delivery*, and it is the same `Subscribers` set the web adapter uses — so the
 * properties worth asserting are the ones the two share: unsubscribe is
 * idempotent, one throwing subscriber does not stop the others, and `dispose`
 * leaves nothing attached.
 */

import { describe, expect, it } from "vitest";
import { filePathSource } from "@luma/media-core";
import type { DropPayload } from "../contracts/drag-drop";
import { MemoryDragDropAdapter, dropPayload } from "./drag-drop";

function media(name: string) {
  return {
    source: filePathSource(`/home/luma/Videos/${name}`, { origin: "drop" }),
    name,
  };
}

describe("dropPayload", () => {
  it("fills in the empty collections, so a test says only what it means", () => {
    // A test about "a subtitle was dropped on the player" should not have to spell
    // out four empty arrays — and, more importantly, a payload built here is
    // always complete, so nothing downstream has to guard for a missing field.
    expect(dropPayload()).toEqual({
      target: "window",
      media: [],
      subtitles: [],
      playlists: [],
      rejected: [],
    });
  });

  it("keeps what it was given, and adds the text only when there is some", () => {
    const payload = dropPayload({
      target: "player",
      media: [media("Episode 1.mkv")],
      text: "https://example.com/stream.m3u8",
    });
    expect(payload.target).toBe("player");
    expect(payload.media).toHaveLength(1);
    expect(payload.text).toBe("https://example.com/stream.m3u8");
    // `text` is optional rather than `""` by default: an empty string reads as "a
    // drop that carried empty text", which is a different fact about the drop.
    expect("text" in dropPayload()).toBe(false);
  });
});

describe("delivery", () => {
  it("delivers a payload to every subscriber", () => {
    const dragDrop = new MemoryDragDropAdapter();
    const first: DropPayload[] = [];
    const second: DropPayload[] = [];
    dragDrop.subscribe((payload) => first.push(payload));
    dragDrop.subscribe((payload) => second.push(payload));

    dragDrop.drop({ media: [media("Episode 1.mkv")] });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.media[0]?.name).toBe("Episode 1.mkv");
    expect(dragDrop.subscriberCount).toBe(2);
  });

  it("stops delivering after unsubscribe, and unsubscribing twice is fine", () => {
    // The idempotent-unsubscribe rule is the shared `Subscribers`', and it is
    // asserted here because a React effect cleanup can run twice and a fake that
    // threw on the second call would make that a test failure in the app rather
    // than here.
    const dragDrop = new MemoryDragDropAdapter();
    const seen: DropPayload[] = [];
    const unsubscribe = dragDrop.subscribe((payload) => seen.push(payload));

    dragDrop.emit(dropPayload());
    unsubscribe();
    unsubscribe();
    dragDrop.emit(dropPayload());
    expect(seen).toHaveLength(1);
    expect(dragDrop.subscriberCount).toBe(0);
  });

  it("isolates a throwing subscriber, so one bad handler does not eat the drop", () => {
    // The contract asks for this explicitly: a drop handler runs inside a DOM
    // event, where an exception is a silent no-op from the user's point of view —
    // a file that does nothing when dropped.
    const dragDrop = new MemoryDragDropAdapter();
    const seen: DropPayload[] = [];
    dragDrop.subscribe(() => {
      throw new Error("this handler is broken");
    });
    dragDrop.subscribe((payload) => seen.push(payload));

    expect(() => dragDrop.drop()).not.toThrow();
    expect(seen).toHaveLength(1);
  });

  it("detaches every subscriber on dispose", () => {
    const dragDrop = new MemoryDragDropAdapter();
    const seen: DropPayload[] = [];
    dragDrop.subscribe((payload) => seen.push(payload));
    dragDrop.dispose();

    expect(dragDrop.subscriberCount).toBe(0);
    dragDrop.drop();
    expect(seen).toEqual([]);
  });
});

describe("the target", () => {
  it("reports where the drop landed rather than acting on it", () => {
    // § 三十七's example — a `.srt` on the player attaches rather than replaces —
    // is a decision that needs state this layer must not hold. So the payload says
    // `player` and the app decides; the fake's job is to make both cases
    // expressible without a DOM.
    const dragDrop = new MemoryDragDropAdapter();
    const seen: DropPayload[] = [];
    dragDrop.subscribe((payload) => seen.push(payload));

    dragDrop.drop({ target: "player", subtitles: [{ name: "Episode 1.srt", text: "1\n" }] });
    dragDrop.drop({ target: "window", media: [media("Episode 2.mkv")] });
    expect(seen.map((payload) => payload.target)).toEqual(["player", "window"]);
    expect(seen[0]?.subtitles[0]?.name).toBe("Episode 1.srt");
  });

  it("carries refusals with the payload instead of throwing them", () => {
    // A refused drop is a thing the user must be told about, and the drop handler
    // has no way to catch a throw out of a DOM event. The reason vocabulary is the
    // contract's, so a test asserting on it is asserting on what the app branches
    // over.
    const dragDrop = new MemoryDragDropAdapter();
    const seen: DropPayload[] = [];
    dragDrop.subscribe((payload) => seen.push(payload));

    dragDrop.drop({
      rejected: [
        { name: "huge.mkv", reason: "oversize", detail: "Larger than the 64 GB limit." },
        { name: "tracker.torrent", reason: "unsupported-type" },
      ],
    });
    expect(seen[0]?.rejected.map((entry) => entry.reason)).toEqual(["oversize", "unsupported-type"]);
  });
});
