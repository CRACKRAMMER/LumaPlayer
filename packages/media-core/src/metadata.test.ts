import { describe, expect, it } from "vitest";
import {
  type MediaMetadata,
  UNKNOWN_TITLE,
  albumSummary,
  emptyMetadata,
  hasRichMetadata,
  mergeMetadata,
  metadataSummary,
  normaliseMetadata,
  parseNumberPair,
  parseNumericTag,
  parseYear,
} from "./metadata";

describe("parseNumberPair", () => {
  it("splits the `3/12` form ID3 and Vorbis use", () => {
    expect(parseNumberPair("3/12")).toEqual({ number: 3, total: 12 });
  });

  it("accepts a bare number and a bare total", () => {
    expect(parseNumberPair("7")).toEqual({ number: 7 });
    expect(parseNumberPair("7/")).toEqual({ number: 7 });
  });

  it("tolerates the whitespace taggers leave behind", () => {
    expect(parseNumberPair(" 3 / 12 ")).toEqual({ number: 3, total: 12 });
  });

  it("drops a zero or non-numeric component", () => {
    // Track 0 is not a track, and `"A/B"` is a disc-side marker, not a number.
    expect(parseNumberPair("0/12")).toEqual({ total: 12 });
    expect(parseNumberPair("A/B")).toEqual({});
  });

  it("returns nothing for a missing or non-string value", () => {
    expect(parseNumberPair(undefined)).toEqual({});
    expect(parseNumberPair(null)).toEqual({});
    expect(parseNumberPair({})).toEqual({});
  });

  it("takes a numeric tag at face value", () => {
    expect(parseNumberPair(5)).toEqual({ number: 5 });
    expect(parseNumberPair(-1)).toEqual({});
  });
});

describe("parseYear", () => {
  it("extracts a year from every shape a date tag takes", () => {
    expect(parseYear("1999")).toBe(1999);
    expect(parseYear("1999-03-31")).toBe(1999);
    expect(parseYear("1999/03/31")).toBe(1999);
    expect(parseYear("31 March 1999")).toBe(1999);
    expect(parseYear(1999)).toBe(1999);
  });

  it("refuses to guess when there is no plausible year", () => {
    expect(parseYear("unknown")).toBeUndefined();
    expect(parseYear("99")).toBeUndefined();
    expect(parseYear(undefined)).toBeUndefined();
    expect(parseYear(42)).toBeUndefined();
  });
});

describe("parseNumericTag", () => {
  it("parses a number or a numeric string", () => {
    expect(parseNumericTag(1.5)).toBe(1.5);
    expect(parseNumericTag(" 1.5 ")).toBe(1.5);
  });

  it("returns undefined rather than NaN", () => {
    expect(parseNumericTag("loud")).toBeUndefined();
    expect(parseNumericTag(Number.NaN)).toBeUndefined();
    expect(parseNumericTag(undefined)).toBeUndefined();
  });
});

describe("normaliseMetadata", () => {
  it("reads ffprobe's lowercase tag names", () => {
    const metadata = normaliseMetadata({
      title: "Blade Runner",
      artist: "Vangelis",
      album: "Blade Runner",
      date: "1982-06-01",
      track: "3/12",
      genre: "Soundtrack",
    });

    expect(metadata).toMatchObject({
      title: "Blade Runner",
      artist: "Vangelis",
      album: "Blade Runner",
      year: 1982,
      trackNumber: 3,
      trackTotal: 12,
      genre: "Soundtrack",
    });
  });

  it("reads ID3v2 and MP4 atom names for the same fields", () => {
    // Three different spellings of the same tag, which is the whole reason the
    // alias table exists.
    expect(normaliseMetadata({ TIT2: "A", TPE1: "B", TALB: "C" })).toMatchObject({
      title: "A",
      artist: "B",
      album: "C",
    });
    expect(normaliseMetadata({ "©nam": "A", "©ART": "B", "©alb": "C" })).toMatchObject({
      title: "A",
      artist: "B",
      album: "C",
    });
  });

  it("takes the total from a dedicated field when it is not in the track number", () => {
    expect(normaliseMetadata({ track: "3", TRACKTOTAL: "12" })).toMatchObject({
      trackNumber: 3,
      trackTotal: 12,
    });
    expect(normaliseMetadata({ disc: "1", DISCTOTAL: "2" })).toMatchObject({
      discNumber: 1,
      discTotal: 2,
    });
  });

  it("always produces a title, falling back to the supplied one", () => {
    expect(normaliseMetadata({}, { fallbackTitle: "film.mkv" }).title).toBe("film.mkv");
    expect(normaliseMetadata({}).title).toBe(UNKNOWN_TITLE);
  });

  it("treats an empty or whitespace title as absent", () => {
    // An empty string would render as a blank row in every list.
    expect(normaliseMetadata({ title: "   " }, { fallbackTitle: "film.mkv" }).title).toBe(
      "film.mkv",
    );
  });

  it("omits fields that were not present rather than writing undefined", () => {
    const metadata = normaliseMetadata({ title: "A" });

    expect(metadata).not.toHaveProperty("artist");
    expect(metadata).not.toHaveProperty("year");
    expect(Object.values(metadata).every((value) => value !== undefined)).toBe(true);
  });

  it("parses a ReplayGain gain that carries a unit", () => {
    expect(normaliseMetadata({ REPLAYGAIN_TRACK_GAIN: "-7.50 dB" }).replayGainDb).toBe(-7.5);
    expect(normaliseMetadata({ replaygain_track_peak: "0.988" }).replayGainPeak).toBe(0.988);
  });

  it("drops an unparseable gain rather than defaulting it to zero", () => {
    // 0 dB means "no adjustment", so silently applying it to a file that asked
    // for -7.5 dB would be a volume surprise.
    expect(normaliseMetadata({ REPLAYGAIN_TRACK_GAIN: "loud" }).replayGainDb).toBeUndefined();
  });

  it("keeps the raw tags only when asked", () => {
    const tags = { title: "A", CUSTOM: "kept", NESTED: { a: 1 } };

    expect(normaliseMetadata(tags).raw).toBeUndefined();
    expect(normaliseMetadata(tags, { preserveRaw: true }).raw).toEqual({
      title: "A",
      CUSTOM: "kept",
    });
  });

  it("never throws on a hostile tag bag", () => {
    const hostile = {
      __proto__: "polluted",
      title: { toString: () => "boom" },
      // Written as the constant rather than `1e400`: it is the same value, and
      // the literal form loses precision at runtime.
      track: Number.POSITIVE_INFINITY,
      date: "999999999",
      constructor: "x",
    };

    expect(() => normaliseMetadata(hostile)).not.toThrow();
    expect(normaliseMetadata(hostile).title).toBeDefined();
  });
});

describe("derived display values", () => {
  it("summarises as artist and title, or whichever exists", () => {
    expect(metadataSummary({ title: "T", artist: "A" })).toBe("A — T");
    expect(metadataSummary({ title: "T" })).toBe("T");
    expect(metadataSummary({ title: "T", artist: "" })).toBe("T");
  });

  it("summarises an album with its year, dropping whichever half is missing", () => {
    expect(albumSummary({ title: "T", album: "A", year: 1999 })).toBe("A · 1999");
    expect(albumSummary({ title: "T", album: "A" })).toBe("A");
    expect(albumSummary({ title: "T", year: 1999 })).toBe("1999");
    expect(albumSummary({ title: "T" })).toBeUndefined();
  });

  it("counts artist or album as rich enough for Music Mode", () => {
    expect(hasRichMetadata({ title: "T", artist: "A" })).toBe(true);
    expect(hasRichMetadata({ title: "T", album: "A" })).toBe(true);
    expect(hasRichMetadata({ title: "T" })).toBe(false);
  });
});

describe("mergeMetadata", () => {
  const primary: MediaMetadata = { title: "Embedded", artist: "A" };
  const secondary: Partial<MediaMetadata> = {
    title: "From sidecar",
    album: "Sidecar album",
    artist: "B",
  };

  it("prefers the primary source for fields it has", () => {
    const merged = mergeMetadata(primary, secondary);

    expect(merged.title).toBe("Embedded");
    expect(merged.artist).toBe("A");
  });

  it("fills in fields the primary source lacks", () => {
    expect(mergeMetadata(primary, secondary).album).toBe("Sidecar album");
  });

  it("does not let an absent primary field erase a real secondary one", () => {
    // A spread would do exactly that when the primary carries an explicit
    // `undefined`.
    const withHole = { title: "T", album: undefined } as unknown as MediaMetadata;
    const merged = mergeMetadata(withHole, { album: "Sidecar album" });

    expect(merged.album).toBe("Sidecar album");
  });

  it("does not mutate either input", () => {
    mergeMetadata(primary, secondary);

    expect(primary).toEqual({ title: "Embedded", artist: "A" });
    expect(secondary.title).toBe("From sidecar");
  });
});

describe("emptyMetadata", () => {
  it("produces a valid record with just a title", () => {
    expect(emptyMetadata("film.mkv")).toEqual({ title: "film.mkv" });
    expect(metadataSummary(emptyMetadata("film.mkv"))).toBe("film.mkv");
  });
});
