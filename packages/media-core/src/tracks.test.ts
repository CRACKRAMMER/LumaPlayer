import { describe, expect, it } from "vitest";
import {
  type AudioTrack,
  type MediaTracks,
  type SubtitleTrack,
  type VideoTrack,
  EMPTY_TRACKS,
  codecDisplayName,
  deriveDynamicRange,
  findAudioTrack,
  findSubtitleTrack,
  findTrack,
  hasVideo,
  isAudioOnly,
  isBitmapSubtitleFormat,
  languageMatches,
  makeTrackId,
  preferredAudioTrack,
  preferredSubtitleTrack,
  primaryAudioTrack,
  primaryVideoTrack,
  subtitleFormatFromCodec,
  totalBitrate,
} from "./tracks";

function video(overrides: Partial<VideoTrack> = {}): VideoTrack {
  return {
    id: makeTrackId("video", 0, "h264"),
    type: "video",
    index: 0,
    isDefault: true,
    isForced: false,
    codecId: "h264",
    dynamicRange: "sdr",
    ...overrides,
  };
}

function audio(overrides: Partial<AudioTrack> = {}): AudioTrack {
  return {
    id: makeTrackId("audio", 0, "aac"),
    type: "audio",
    index: 0,
    isDefault: true,
    isForced: false,
    codecId: "aac",
    ...overrides,
  };
}

function subtitle(overrides: Partial<SubtitleTrack> = {}): SubtitleTrack {
  return {
    id: makeTrackId("subtitle", 0, "srt"),
    type: "subtitle",
    index: 0,
    isDefault: false,
    isForced: false,
    codecId: "subrip",
    format: "srt",
    delivery: "embedded",
    isBitmap: false,
    isNative: false,
    ...overrides,
  };
}

function tracksOf(overrides: Partial<MediaTracks> = {}): MediaTracks {
  return { ...EMPTY_TRACKS, ...overrides };
}

describe("primary track selection", () => {
  it("prefers the default track and falls back to the first", () => {
    const second = video({ id: "v2", index: 1, isDefault: true });
    const first = video({ id: "v1", index: 0, isDefault: false });

    expect(primaryVideoTrack(tracksOf({ video: [first, second] }))).toBe(second);
    expect(primaryVideoTrack(tracksOf({ video: [first] }))).toBe(first);
  });

  it("returns undefined when there is no track of that kind", () => {
    expect(primaryVideoTrack(EMPTY_TRACKS)).toBeUndefined();
    expect(primaryAudioTrack(EMPTY_TRACKS)).toBeUndefined();
  });

  it("finds a track by id across all three kinds", () => {
    const tracks = tracksOf({
      video: [video({ id: "v1" })],
      audio: [audio({ id: "a1" })],
      subtitle: [subtitle({ id: "s1" })],
    });

    expect(findTrack(tracks, "v1")?.type).toBe("video");
    expect(findTrack(tracks, "a1")?.type).toBe("audio");
    expect(findTrack(tracks, "s1")?.type).toBe("subtitle");
    expect(findTrack(tracks, "nope")).toBeUndefined();
  });

  it("does not return a video track from the subtitle or audio lookups", () => {
    const tracks = tracksOf({ video: [video({ id: "shared" })] });

    expect(findAudioTrack(tracks, "shared")).toBeUndefined();
    expect(findSubtitleTrack(tracks, "shared")).toBeUndefined();
  });
});

describe("languageMatches", () => {
  it("matches exact tags case-insensitively", () => {
    expect(languageMatches("en", "en")).toBe(true);
    expect(languageMatches("EN", "en")).toBe(true);
  });

  it("matches on the base subtag", () => {
    expect(languageMatches("en-GB", "en")).toBe(true);
    expect(languageMatches("pt-BR", "pt")).toBe(true);
  });

  it("equates ISO 639-1 and 639-2 codes", () => {
    // Containers use both spellings for the same language, sometimes in the
    // same file, so comparing the raw strings would miss half of them.
    expect(languageMatches("ja", "jpn")).toBe(true);
    expect(languageMatches("jpn", "ja")).toBe(true);
    expect(languageMatches("zh", "chi")).toBe(true);
    expect(languageMatches("de", "ger")).toBe(true);
    expect(languageMatches("fr", "fre")).toBe(true);
  });

  it("does not match different languages", () => {
    expect(languageMatches("ja", "en")).toBe(false);
    expect(languageMatches("jpn", "eng")).toBe(false);
  });

  it("matches nothing against a missing tag", () => {
    expect(languageMatches(undefined, "en")).toBe(false);
    expect(languageMatches("", "en")).toBe(false);
  });
});

describe("preferredSubtitleTrack", () => {
  it("shows a forced track, which exists precisely to be shown", () => {
    const forced = subtitle({ id: "forced", isForced: true, language: "en" });
    const other = subtitle({ id: "main", language: "en" });

    expect(preferredSubtitleTrack(tracksOf({ subtitle: [other, forced] }))).toBe(forced);
  });

  it("matches a configured preferred language", () => {
    const english = subtitle({ id: "en", language: "en" });
    const japanese = subtitle({ id: "ja", language: "ja" });

    expect(preferredSubtitleTrack(tracksOf({ subtitle: [english, japanese] }), ["ja"])).toBe(
      japanese,
    );
  });

  it("respects the order of the language preferences", () => {
    const french = subtitle({ id: "fr", language: "fr" });
    const japanese = subtitle({ id: "ja", language: "ja" });

    expect(preferredSubtitleTrack(tracksOf({ subtitle: [japanese, french] }), ["fr", "ja"])).toBe(
      french,
    );
  });

  it("turns nothing on when no language is preferred", () => {
    // Auto-enabling the first English subtitle on a Japanese film is a common
    // player annoyance, so the absence of a preference means absence of subs.
    const english = subtitle({ id: "en", language: "en" });

    expect(preferredSubtitleTrack(tracksOf({ subtitle: [english] }))).toBeUndefined();
  });

  it("honours an external subtitle the user loaded", () => {
    const external = subtitle({ id: "ext", delivery: "external", isDefault: true });

    expect(preferredSubtitleTrack(tracksOf({ subtitle: [external] }))).toBe(external);
  });

  it("skips bitmap subtitles, which need OCR and cannot be rendered", () => {
    const pgs = subtitle({ id: "pgs", isForced: true, isBitmap: true, format: "pgs" });
    const text = subtitle({ id: "text", language: "en" });

    // The forced PGS track is skipped, and the text track is only selected
    // because a language preference names it.
    expect(preferredSubtitleTrack(tracksOf({ subtitle: [pgs, text] }), ["en"])).toBe(text);
  });
});

describe("preferredAudioTrack", () => {
  it("picks a matching language ahead of the default track", () => {
    const englishDefault = audio({ id: "en", language: "en", isDefault: true });
    const japanese = audio({ id: "ja", language: "ja", isDefault: false, index: 1 });

    expect(preferredAudioTrack(tracksOf({ audio: [englishDefault, japanese] }), ["ja"])).toBe(
      japanese,
    );
  });

  it("falls back to the default track when no preference matches", () => {
    const english = audio({ id: "en", language: "en", isDefault: true });
    const japanese = audio({ id: "ja", language: "ja", isDefault: false });

    expect(preferredAudioTrack(tracksOf({ audio: [english, japanese] }), ["de"])).toBe(english);
  });

  it("falls back to the default track with no preferences at all", () => {
    expect(preferredAudioTrack(tracksOf({ audio: [audio({ id: "a" })] }))?.id).toBe("a");
  });
});

describe("audio-only classification", () => {
  it("treats a file with no video track as audio", () => {
    expect(isAudioOnly(tracksOf({ audio: [audio()] }))).toBe(true);
    expect(hasVideo(tracksOf({ audio: [audio()] }))).toBe(false);
  });

  it("treats attached cover art as audio, not video", () => {
    // A FLAC or M4A with embedded art has a video stream that is not video;
    // rendering it as video gives a black rectangle instead of a record.
    const coverArt = video({ id: "art", codecId: "mjpeg", isAttachedPicture: true });
    const tracks = tracksOf({ video: [coverArt], audio: [audio()] });

    expect(isAudioOnly(tracks)).toBe(true);
    expect(hasVideo(tracks)).toBe(false);
  });

  it("treats a file with a real video track as video", () => {
    expect(hasVideo(tracksOf({ video: [video()], audio: [audio()] }))).toBe(true);
    expect(isAudioOnly(tracksOf({ video: [video()] }))).toBe(false);
  });

  it("treats a file with nothing at all as audio-only", () => {
    // Nothing to draw, so Music Mode is the honest presentation.
    expect(isAudioOnly(EMPTY_TRACKS)).toBe(true);
  });
});

describe("totalBitrate", () => {
  it("sums the reported track bitrates", () => {
    const tracks = tracksOf({
      video: [video({ bitrate: 4_000_000 })],
      audio: [
        audio({ bitrate: 128_000, index: 0 }),
        audio({ id: "a2", index: 1, bitrate: 128_000 }),
      ],
    });

    expect(totalBitrate(tracks)).toBe(4_256_000);
  });

  it("ignores absent and nonsensical values", () => {
    const tracks = tracksOf({
      video: [video({ bitrate: 4_000_000 }), video({ id: "v2", index: 1, bitrate: 0 })],
      audio: [audio({ bitrate: undefined })],
    });

    expect(totalBitrate(tracks)).toBe(4_000_000);
  });

  it("returns undefined when nothing was reported", () => {
    expect(totalBitrate(EMPTY_TRACKS)).toBeUndefined();
  });
});

describe("deriveDynamicRange", () => {
  it("reads PQ as HDR10 and HLG as HLG", () => {
    expect(deriveDynamicRange("smpte2084")).toBe("hdr10");
    expect(deriveDynamicRange("SMPTE-ST-2084")).toBe("hdr10");
    expect(deriveDynamicRange("arib-std-b67")).toBe("hlg");
  });

  it("reports Dolby Vision only when told about it", () => {
    // The colour tags alone cannot distinguish DV from HDR10; it needs the
    // side-data block the caller inspects.
    expect(deriveDynamicRange("smpte2084", true)).toBe("dolby-vision");
    expect(deriveDynamicRange("smpte2084", false)).toBe("hdr10");
  });

  it("distinguishes SDR from not knowing", () => {
    expect(deriveDynamicRange("bt709")).toBe("sdr");
    expect(deriveDynamicRange(undefined)).toBe("unknown");
  });
});

describe("codecDisplayName", () => {
  it("maps known codecs to friendly names", () => {
    expect(codecDisplayName("h264")).toBe("H.264");
    expect(codecDisplayName("avc1")).toBe("H.264");
    expect(codecDisplayName("pcm_s24le")).toBe("PCM 24-bit");
    expect(codecDisplayName("hdmv_pgs_subtitle")).toBe("PGS");
  });

  it("uppercases an unrecognised codec rather than hiding it", () => {
    // Showing the raw identifier is more useful than showing nothing.
    expect(codecDisplayName("weirdcodec")).toBe("WEIRDCODEC");
  });

  it("returns undefined for a missing codec", () => {
    expect(codecDisplayName(undefined)).toBeUndefined();
    expect(codecDisplayName("")).toBeUndefined();
  });
});

describe("subtitleFormatFromCodec", () => {
  it("maps the text formats", () => {
    expect(subtitleFormatFromCodec("subrip")).toBe("srt");
    expect(subtitleFormatFromCodec("ass")).toBe("ass");
    expect(subtitleFormatFromCodec("ssa")).toBe("ssa");
    expect(subtitleFormatFromCodec("webvtt")).toBe("vtt");
    expect(subtitleFormatFromCodec("mov_text")).toBe("vtt");
  });

  it("maps the bitmap formats", () => {
    expect(subtitleFormatFromCodec("hdmv_pgs_subtitle")).toBe("pgs");
    expect(subtitleFormatFromCodec("dvd_subtitle")).toBe("vobsub");
  });

  it("reports unknown rather than guessing", () => {
    expect(subtitleFormatFromCodec("mystery")).toBe("unknown");
    expect(subtitleFormatFromCodec(undefined)).toBe("unknown");
  });

  it("separates the formats that need OCR", () => {
    expect(isBitmapSubtitleFormat("pgs")).toBe(true);
    expect(isBitmapSubtitleFormat("vobsub")).toBe(true);
    expect(isBitmapSubtitleFormat("ass")).toBe(false);
    expect(isBitmapSubtitleFormat("unknown")).toBe(false);
  });
});

describe("makeTrackId", () => {
  it("is stable for the same inputs and distinct across kinds", () => {
    expect(makeTrackId("video", 0, "h264")).toBe(makeTrackId("video", 0, "h264"));
    expect(makeTrackId("video", 0, "h264")).not.toBe(makeTrackId("audio", 0, "h264"));
    expect(makeTrackId("video", 0, "h264")).not.toBe(makeTrackId("video", 1, "h264"));
  });
});
