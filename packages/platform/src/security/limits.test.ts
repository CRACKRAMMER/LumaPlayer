/**
 * The size guards (§ 66 "oversized files").
 *
 * The interesting test here is the one about the *lying* source. Both checks are
 * applied — the reported `size`, and a cap on the slice — and the second one only
 * earns its place if a source can report one size and hand over something else.
 * It can: `ByteSource.size` is a number a synthetic `Blob` reports, and a
 * compromised renderer reports whatever it likes. So the test builds exactly that
 * source and asserts the read is still bounded, rather than asserting the
 * friendlier case that only the `size` check already covers.
 */

import { describe, expect, it } from "vitest";
import { MAX_PLAYLIST_BYTES } from "@luma/media-core";
import { isSecurityRefusal } from "./refusal";
import {
  MAX_PLAYLIST_BYTES as REEXPORTED_PLAYLIST_BYTES,
  MAX_SUBTITLE_BYTES,
  SNIFF_BYTES,
  readBytesCapped,
  readTextCapped,
} from "./limits";

describe("the constants", () => {
  it("re-exports media-core's playlist limit rather than deciding a second one", () => {
    // Two numbers called "the playlist limit" is how the reader and the parser
    // start disagreeing about which file is too big.
    expect(REEXPORTED_PLAYLIST_BYTES).toBe(MAX_PLAYLIST_BYTES);
    expect(MAX_SUBTITLE_BYTES).toBeGreaterThan(MAX_PLAYLIST_BYTES);
  });

  it("sniffs exactly what media-core documents it needs", () => {
    // `classifyBytes` reads "at most the first 2 KiB" — the read is bounded by
    // the consumer's own requirement, not by a number invented here.
    expect(SNIFF_BYTES).toBe(2 * 1024);
  });
});

describe("readBytesCapped", () => {
  it("reads a source within the limit", async () => {
    const bytes = await readBytesCapped(new Blob(["hello"]), 1024, "That file");
    expect(new TextDecoder().decode(bytes)).toBe("hello");
  });

  it("refuses a source that reports more than the limit, before reading it", async () => {
    try {
      await readBytesCapped(new Blob(["x".repeat(64)]), 16, "That file");
      throw new Error("The test expected an oversize refusal.");
    } catch (error) {
      if (!isSecurityRefusal(error)) throw error;
      expect(error.reason).toBe("oversize");
      // The subject and the limit are in the message; the name is redacted.
      expect(error.message).toContain("That file");
      expect(error.message).toContain("16");
    }
  });

  it("caps the read even when the source under-reports its size", async () => {
    const behind = new Blob([new Uint8Array(4096).fill(7)]);
    // The lie the slice cap exists for: `size` says 4, and there are 4 KiB behind
    // it. Without `slice(0, maxBytes)` the whole 4 KiB would come back and only
    // the *reported* number would have been checked.
    const liar = { name: "a.mkv", size: 4, slice: (start?: number, end?: number) => behind.slice(start, end) };

    const bytes = await readBytesCapped(liar, 16, "That file");
    expect(bytes.byteLength).toBe(16);
    // What the reported size would have claimed, for contrast.
    expect(behind.size).toBe(4096);
  });

  it("refuses everything at a zero cap, because the size check runs first", async () => {
    // The order of the two checks is deliberate and this pins it: a cap of zero
    // refuses a three-byte file rather than handing back an empty buffer, so a
    // caller that made the limit zero by mistake gets a refusal it can see.
    await expect(readBytesCapped(new Blob(["abc"]), 0, "That file")).rejects.toMatchObject({
      reason: "oversize",
    });
  });
});

describe("readTextCapped", () => {
  it("returns text within the limit", async () => {
    expect(await readTextCapped(new Blob(["1\n00:00:01,000 --> 00:00:02,000\nHi\n"]), 1024, "x")).toContain(
      "00:00:01",
    );
  });

  it("refuses an oversized subtitle rather than truncating it", async () => {
    // A truncated subtitle file is a *wrong* subtitle file, and a silent
    // truncation in a field a parser then trusts is how the parse succeeds with
    // the wrong timing data.
    const oversized = new Blob(["x".repeat(256)]);
    await expect(readTextCapped(oversized, 16, "That subtitle file")).rejects.toMatchObject({
      name: "SecurityRefusal",
      reason: "oversize",
    });
  });

  it("caps the read for a source that lies about its size", async () => {
    const behind = new Blob(["y".repeat(4096)]);
    const liar = { size: 1, slice: (start?: number, end?: number) => behind.slice(start, end) } as const;
    const text = await readTextCapped(liar, 32, "That playlist");
    expect(text.length).toBe(32);
  });
});
