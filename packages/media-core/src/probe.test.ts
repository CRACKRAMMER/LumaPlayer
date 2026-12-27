import { describe, expect, it } from "vitest";
import { MAX_CHAPTERS } from "./chapters";
import {
  type FfprobeOutput,
  MAX_STREAMS,
  containerFromFfprobeFormat,
  mergeProbeResults,
  parseFrameRate,
  parseVariantCodecs,
  partialResult,
  pickHighestVariant,
  probeFromBrowser,
  probeFromFfprobe,
  probeFromStream,
  subtitleFileId,
  subtitleFormatFromFilename,
  withGeneratedChapters,
} from "./probe";
import type { MediaRendition, StreamVariant } from "./playlist";
import { EMPTY_TRACKS } from "./tracks";

/** A minimal but realistic ffprobe document for an MKV with one of everything. */
function ffprobeOutput(overrides: Partial<FfprobeOutput> = {}): FfprobeOutput {
  return {
    streams: [
      {
        index: 0,
        codec_name: "h264",
        codec_type: "video",
        profile: "High",
        width: 1920,
        height: 1080,
        pix_fmt: "yuv420p",
        r_frame_rate: "24000/1001",
        color_transfer: "bt709",
        disposition: { default: 1 },
      },
      {
        index: 1,
        codec_name: "aac",
        codec_type: "audio",
        channels: 2,
        sample_rate: "48000",
        disposition: { default: 1 },
        tags: { language: "eng", title: "Stereo" },
      },
      {
        index: 2,
        codec_name: "subrip",
        codec_type: "subtitle",
        tags: { language: "eng" },
        disposition: { default: 0, forced: 0 },
      },
    ],
    format: {
      format_name: "matroska,webm",
      format_long_name: "Matroska / WebM",
      duration: "3600.000000",
      size: "4000000000",
      bit_rate: "8888888",
      tags: { title: "A Film", artist: "Someone", date: "1999-03-31" },
    },
    ...overrides,
  };
}

/** Build variants from the fields a test cares about, filling in the rest. */
function streamVariants(variants: readonly Partial<StreamVariant>[]): readonly StreamVariant[] {
  return variants.map((variant, index) => ({
    id: `v${index}`,
    uri: `v${index}.m3u8`,
    ...variant,
  }));
}

function rendition(
  overrides: Partial<MediaRendition> & Pick<MediaRendition, "id" | "type">,
): MediaRendition {
  return { isDefault: false, isForced: false, isAutoselect: true, ...overrides };
}

describe("parseFrameRate", () => {
  it("reads ffprobe's rational form without rounding it to 30", () => {
    expect(parseFrameRate("24000/1001")).toBeCloseTo(23.976, 3);
    expect(parseFrameRate("30000/1001")).toBeCloseTo(29.97, 2);
    expect(parseFrameRate("25/1")).toBe(25);
  });

  it("accepts a bare number", () => {
    expect(parseFrameRate("30")).toBe(30);
  });

  it("rejects a value that is not a frame rate", () => {
    // Above 240 fps the container is reporting nonsense; showing it would put
    // a meaningless number in the Inspector.
    expect(parseFrameRate("90000/1")).toBeUndefined();
    expect(parseFrameRate("0/0")).toBeUndefined();
    expect(parseFrameRate("0/1")).toBeUndefined();
    expect(parseFrameRate("abc")).toBeUndefined();
    expect(parseFrameRate(undefined)).toBeUndefined();
    expect(parseFrameRate("")).toBeUndefined();
  });
});

describe("containerFromFfprobeFormat", () => {
  it("lets webm win over matroska in the demuxer list", () => {
    // ffprobe returns every demuxer that could open the file, and this
    // distinction decides whether direct play is attempted.
    expect(containerFromFfprobeFormat("matroska,webm")).toBe("webm");
    expect(containerFromFfprobeFormat("matroska")).toBe("matroska");
  });

  it("maps the common format names", () => {
    expect(containerFromFfprobeFormat("mpegts")).toBe("mpeg-ts");
    expect(containerFromFfprobeFormat("flac")).toBe("flac");
    expect(containerFromFfprobeFormat("mp3")).toBe("mp3");
  });

  it("calls the ISO base media family MPEG-4, not QuickTime", () => {
    // ffprobe lists seven aliases of one demuxer for every .mp4, .m4a and
    // .mov alike, so taking the first named the whole library QuickTime.
    expect(containerFromFfprobeFormat("mov,mp4,m4a,3gp,3g2,mj2")).toBe("mp4");
  });

  it("uses the extension to separate an MP4 from a QuickTime file", () => {
    // The demuxer cannot tell them apart; the extension can.
    const iso = {
      streams: [{ index: 0, codec_name: "h264", codec_type: "video" }],
      format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    };

    expect(probeFromFfprobe(iso, "film.mov").info.file.container).toBe("mov");
    expect(probeFromFfprobe(iso, "film.mp4").info.file.container).toBe("mp4");
    expect(probeFromFfprobe(iso, "song.m4a").info.file.container).toBe("mp4");
  });

  it("still answers for an ISO file with no usable extension", () => {
    const iso = { streams: [], format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2" } };

    expect(probeFromFfprobe(iso, "no-extension").info.file.container).toBe("mp4");
  });

  it("returns undefined rather than guessing for an unknown demuxer", () => {
    expect(containerFromFfprobeFormat("somethingelse")).toBeUndefined();
    expect(containerFromFfprobeFormat(undefined)).toBeUndefined();
    expect(containerFromFfprobeFormat("")).toBeUndefined();
  });
});

describe("probeFromFfprobe", () => {
  it("reads the streams, format and tags", () => {
    const result = probeFromFfprobe(ffprobeOutput(), "film.mkv");

    expect(result.info.file.container).toBe("matroska");
    expect(probeFromFfprobe(ffprobeOutput(), "clip.webm").info.file.container).toBe("webm");
    expect(result.info.file.duration).toBe(3600);
    expect(result.info.file.size).toBe(4_000_000_000);
    expect(result.info.metadata.title).toBe("A Film");
    expect(result.info.metadata.year).toBe(1999);
    expect(result.tracks.video).toHaveLength(1);
    expect(result.tracks.audio).toHaveLength(1);
    expect(result.tracks.subtitle).toHaveLength(1);
  });

  it("keeps the profile and the exact frame rate on the video track", () => {
    const track = probeFromFfprobe(ffprobeOutput(), "film.mkv").tracks.video[0];

    expect(track?.codecId).toBe("h264");
    // The display name carries the profile, which is what the Inspector shows.
    expect(track?.codec).toBe("H.264 High");
    expect(track?.frameRate).toBeCloseTo(23.976, 3);
    expect(track?.width).toBe(1920);
    expect(track?.dynamicRange).toBe("sdr");
  });

  it("carries the language and title through to the audio track", () => {
    const track = probeFromFfprobe(ffprobeOutput(), "film.mkv").tracks.audio[0];

    expect(track?.language).toBe("eng");
    expect(track?.label).toBe("Stereo");
    expect(track?.channels).toBe(2);
  });

  it("marks the track the container marks default", () => {
    const output = ffprobeOutput();
    const result = probeFromFfprobe(
      {
        ...output,
        streams: [
          { index: 0, codec_name: "aac", codec_type: "audio", disposition: { default: 0 } },
        ],
      },
      "audio.mka",
    );

    expect(result.tracks.audio[0]?.isDefault).toBe(false);
  });

  it("treats attached cover art as a picture, not as video", () => {
    // The disposition is the reliable signal; the absence of a frame rate is
    // the fallback for muxers that omit it.
    const result = probeFromFfprobe(
      {
        streams: [
          { index: 0, codec_name: "flac", codec_type: "audio" },
          { index: 1, codec_name: "mjpeg", codec_type: "video", disposition: { attached_pic: 1 } },
        ],
        format: { format_name: "flac" },
      },
      "album.flac",
    );

    expect(result.tracks.video[0]?.isAttachedPicture).toBe(true);
    expect(result.tracks.video[0]?.isDefault).toBe(false);
  });

  it("ignores attachment and data streams instead of showing unplayable rows", () => {
    const result = probeFromFfprobe(
      {
        streams: [
          { index: 0, codec_name: "h264", codec_type: "video" },
          { index: 1, codec_name: "ttf", codec_type: "attachment" },
          { index: 2, codec_name: "bin_data", codec_type: "data" },
        ],
        format: { format_name: "matroska" },
      },
      "film.mkv",
    );

    expect(result.tracks.video).toHaveLength(1);
    expect(result.tracks.audio).toHaveLength(0);
    expect(result.tracks.subtitle).toHaveLength(0);
  });

  it("bounds the number of streams a malformed file can declare", () => {
    const streams = Array.from({ length: MAX_STREAMS + 100 }, (_, index) => ({
      index,
      codec_name: "aac",
      codec_type: "audio",
    }));
    const result = probeFromFfprobe({ streams }, "hostile.mkv");

    expect(result.tracks.audio).toHaveLength(MAX_STREAMS);
    expect(result.info.warnings.join(" ")).toContain(String(MAX_STREAMS));
  });

  it("returns a usable partial result when ffprobe returned nothing", () => {
    const result = probeFromFfprobe(null, "film.mkv", { fallbackTitle: "A Film" });

    expect(result.info.partial).toBe(true);
    expect(result.info.metadata.title).toBe("A Film");
    expect(result.info.warnings.length).toBeGreaterThan(0);
  });

  it("derives the container from the filename when the format reports none", () => {
    const result = probeFromFfprobe({ streams: [] }, "film.mkv");

    expect(result.info.file.container).toBe("matroska");
  });

  it("prefers an explicit container hint over ffprobe's own answer", () => {
    const result = probeFromFfprobe(ffprobeOutput(), "film.mkv", { containerHint: "mp4" });

    expect(result.info.file.container).toBe("mp4");
  });

  it("reads chapters from the chapter list and from format tags", () => {
    const fromList = probeFromFfprobe(
      {
        streams: [{ index: 0, codec_name: "h264", codec_type: "video" }],
        format: { format_name: "matroska", duration: "300" },
        chapters: [
          { start_time: "0", end_time: "60", tags: { title: "Intro" } },
          { start_time: "60", end_time: "300", tags: { title: "Main" } },
        ],
      },
      "film.mkv",
    );
    expect(fromList.tracks.chapters.map((chapter) => chapter.title)).toEqual(["Intro", "Main"]);

    const fromTags = probeFromFfprobe(
      {
        streams: [{ index: 0, codec_name: "h264", codec_type: "video" }],
        format: {
          format_name: "matroska",
          duration: "300",
          tags: { CHAPTER01: "00:00:00.000", CHAPTER01NAME: "Intro", CHAPTER02: "00:02:00.000" },
        },
      },
      "film.mkv",
    );
    expect(fromTags.tracks.chapters.map((chapter) => chapter.title)).toEqual([
      "Intro",
      "Chapter 2",
    ]);
  });

  it("never throws on a hostile document", () => {
    const hostile = [
      undefined,
      null,
      42,
      "a string",
      [],
      { streams: "not an array" },
      { streams: [null, 42, "x"] },
      { streams: [{ index: "zero", codec_type: "video" }], format: { duration: {} } },
      { streams: [], format: { tags: "not an object" } },
    ];

    for (const input of hostile) {
      expect(() => probeFromFfprobe(input, "x.mkv"), JSON.stringify(input)).not.toThrow();
    }
  });

  it("never emits NaN into a numeric field", () => {
    // A NaN duration renders as "NaN" in the Inspector and poisons arithmetic.
    const result = probeFromFfprobe(
      {
        streams: [],
        format: { format_name: "matroska", duration: "not-a-number", size: "also-not" },
      },
      "film.mkv",
    );

    for (const value of Object.values(result.info.file)) {
      if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
    }
  });
});

describe("probeFromBrowser", () => {
  it("reports what the element actually knows and marks the result partial", () => {
    // The browser genuinely cannot report codecs; marking it partial is what
    // makes the UI offer "Analyse in detail" rather than a half-empty panel.
    const result = probeFromBrowser(
      { duration: 120, videoWidth: 1920, videoHeight: 1080 },
      "clip.mp4",
    );

    expect(result.info.partial).toBe(true);
    expect(result.info.file.duration).toBe(120);
    expect(result.tracks.video[0]?.width).toBe(1920);
  });

  it("produces no video track for an audio element", () => {
    const result = probeFromBrowser({ duration: 200 }, "song.mp3");

    // No audio track either: an `<audio>` element reports nothing about the
    // stream inside it, and inventing a codec-less track would put a blank row
    // in the audio menu. The container is known from the filename, and
    // `isAudioOnly` reads the absence of video correctly, so Music Mode still
    // opens — which is why "no tracks" is the right answer rather than a gap.
    expect(result.tracks.video).toHaveLength(0);
    expect(result.tracks.audio).toHaveLength(0);
    expect(result.info.file.container).toBe("mp3");
  });

  it("builds audio tracks from the engine's own audioTrackList where it has one", () => {
    const result = probeFromBrowser(
      {
        duration: 200,
        audioTracks: [
          { id: "a1", label: "English", language: "EN", enabled: true },
          { id: "a2", label: "Commentary", language: "en" },
        ],
      },
      "film.mkv",
    );

    expect(result.tracks.audio).toHaveLength(2);
    expect(result.tracks.audio[0]?.isDefault).toBe(true);
    expect(result.tracks.audio[1]?.isDefault).toBe(false);
    // Tags arrive in whatever case the container used.
    expect(result.tracks.audio[0]?.language).toBe("en");
  });

  it("turns the element's text tracks into subtitle tracks", () => {
    const result = probeFromBrowser(
      {
        duration: 120,
        videoWidth: 640,
        textTracks: [
          { id: "t1", kind: "subtitles", label: "English", language: "en" },
          { id: "t2", kind: "captions", label: "English (CC)", language: "en" },
          { kind: "metadata" },
        ],
      },
      "clip.mp4",
    );

    // The metadata track is not a subtitle and must not appear in the menu.
    expect(result.tracks.subtitle).toHaveLength(2);
    expect(result.tracks.subtitle.map((track) => track.delivery)).toEqual(["native", "native"]);
  });

  it("gives each track a distinct id", () => {
    const result = probeFromBrowser(
      {
        duration: 120,
        textTracks: [
          { id: "a", label: "One" },
          { id: "b", label: "Two" },
        ],
      },
      "clip.mp4",
    );

    expect(new Set(result.tracks.subtitle.map((track) => track.id)).size).toBe(2);
  });

  it("records a live stream as having no duration", () => {
    const result = probeFromBrowser(
      { isLive: true, videoWidth: 1280, videoHeight: 720 },
      "live.m3u8",
    );

    expect(result.info.file.duration).toBeUndefined();
  });

  it("survives an element that reports nonsense", () => {
    const result = probeFromBrowser(
      { duration: Number.NaN, videoWidth: -1, videoHeight: Number.POSITIVE_INFINITY },
      "x.mp4",
    );

    expect(result.info.file.duration).toBeUndefined();
    expect(result.tracks.video).toHaveLength(0);
  });
});

describe("parseVariantCodecs", () => {
  it("splits the video and audio halves of an RFC 6381 codec list", () => {
    expect(parseVariantCodecs("avc1.640028,mp4a.40.2")).toEqual({ video: "h264", audio: "aac" });
    expect(parseVariantCodecs("hvc1.1.6.L93.B0,ec-3")).toEqual({ video: "hevc", audio: "eac3" });
    expect(parseVariantCodecs("av01.0.05M.08,opus")).toEqual({ video: "av1", audio: "opus" });
    expect(parseVariantCodecs("vp09.00.10.08,vorbis")).toEqual({ video: "vp9", audio: "vorbis" });
  });

  it("takes the first of each family and ignores the rest", () => {
    expect(parseVariantCodecs("avc1.4d401e,avc1.640028,mp4a.40.2,ac-3")).toEqual({
      video: "h264",
      audio: "aac",
    });
  });

  it("tolerates an absent or unparseable list", () => {
    expect(parseVariantCodecs(undefined)).toEqual({});
    expect(parseVariantCodecs("")).toEqual({});
    expect(parseVariantCodecs("mystery.1")).toEqual({});
  });
});

describe("pickHighestVariant", () => {
  it("picks the variant with the most bandwidth", () => {
    const variants = streamVariants([
      { bandwidth: 800_000 },
      { bandwidth: 5_000_000 },
      { bandwidth: 2_000_000 },
    ]);

    expect(pickHighestVariant(variants)?.bandwidth).toBe(5_000_000);
  });

  it("falls back to the average bandwidth when the peak is absent", () => {
    const variants = streamVariants([{ averageBandwidth: 100 }, { averageBandwidth: 900 }]);

    expect(pickHighestVariant(variants)?.averageBandwidth).toBe(900);
  });

  it("returns the only variant and nothing for an empty list", () => {
    expect(pickHighestVariant(streamVariants([{ bandwidth: 1 }]))?.bandwidth).toBe(1);
    expect(pickHighestVariant([])).toBeUndefined();
  });
});

describe("probeFromStream", () => {
  it("describes the stream from its variants and renditions", () => {
    const result = probeFromStream(
      {
        isLive: false,
        duration: 3600,
        variants: streamVariants([
          { bandwidth: 5_000_000, width: 1920, height: 1080, codecs: "avc1.640028,mp4a.40.2" },
        ]),
        renditions: [
          rendition({
            id: "r1",
            type: "audio",
            name: "English",
            language: "en",
            isDefault: true,
            groupId: "aud",
          }),
        ],
      },
      "master.m3u8",
    );

    expect(result.tracks.video[0]?.width).toBe(1920);
    expect(result.tracks.audio.length).toBeGreaterThan(0);
    expect(result.info.file.duration).toBe(3600);
  });

  it("gives the manifest's renditions native delivery", () => {
    // hls.js and the engine's own HLS support expose renditions through the
    // element's track lists, not through anything Luma renders.
    const result = probeFromStream(
      {
        isLive: false,
        renditions: [
          rendition({
            id: "s1",
            type: "subtitles",
            name: "English",
            language: "en",
            groupId: "sub",
          }),
        ],
      },
      "master.m3u8",
    );

    expect(result.tracks.subtitle[0]?.delivery).toBe("native");
  });

  it("handles a manifest with nothing in it", () => {
    const result = probeFromStream({ isLive: true }, "master.m3u8");

    expect(result.info.file.duration).toBeUndefined();
    expect(result.tracks.video).toHaveLength(0);
  });
});

describe("mergeProbeResults", () => {
  it("prefers the detailed probe's tracks", () => {
    const preliminary = probeFromBrowser(
      { duration: 100, videoWidth: 640, videoHeight: 480 },
      "clip.mp4",
    );
    const detailed = probeFromFfprobe(ffprobeOutput(), "clip.mp4");
    const merged = mergeProbeResults(preliminary, detailed);

    expect(merged.tracks.video[0]?.width).toBe(1920);
    expect(merged.info.metadata.title).toBe("A Film");
  });

  it("keeps the preliminary tracks when the detailed probe found none", () => {
    const preliminary = probeFromBrowser(
      { duration: 100, videoWidth: 640, videoHeight: 480 },
      "clip.mp4",
    );
    const merged = mergeProbeResults(preliminary, partialResult("clip.mp4"));

    expect(merged.tracks.video[0]?.width).toBe(640);
  });

  it("upgrades a partial preliminary probe to complete when the detailed probe is complete", () => {
    const browser = probeFromBrowser({ duration: 100 }, "clip.mp4");
    const detailed = probeFromFfprobe(ffprobeOutput(), "clip.mp4");

    expect(mergeProbeResults(browser, detailed).info.partial).toBe(false);
    expect(mergeProbeResults(detailed, partialResult("x")).info.partial).toBe(true);
  });

  it("adds the two probes' subtitle tracks rather than choosing between them", () => {
    // The element's native tracks and the container's embedded ones are
    // genuinely different tracks.
    const preliminary = probeFromBrowser(
      { duration: 100, textTracks: [{ id: "native", label: "English", language: "en" }] },
      "clip.mkv",
    );
    const detailed = probeFromFfprobe(ffprobeOutput(), "clip.mkv");
    const merged = mergeProbeResults(preliminary, detailed);

    expect(merged.tracks.subtitle.length).toBeGreaterThanOrEqual(1);
  });

  it("de-duplicates the same subtitle arriving from both probes", () => {
    const detailed = probeFromFfprobe(ffprobeOutput(), "clip.mkv");
    const withSame = probeFromBrowser(
      { duration: 100, textTracks: [{ id: "x", label: "", language: "eng" }] },
      "clip.mkv",
    );
    const merged = mergeProbeResults(withSame, detailed);
    const keys = merged.tracks.subtitle.map(
      (track) => `${track.language ?? ""}|${(track.label ?? "").toLowerCase()}`,
    );

    expect(new Set(keys).size).toBe(keys.length);
  });

  it("unions the warnings without repeating them", () => {
    const first = partialResult("a.mkv", {}, ["one", "two"]);
    const second = partialResult("a.mkv", {}, ["two", "three"]);

    expect(mergeProbeResults(first, second).info.warnings).toEqual(["one", "two", "three"]);
  });
});

describe("partialResult", () => {
  it("is always renderable, with a title from the filename", () => {
    const result = partialResult("/media/Blade Runner.mkv");

    expect(result.info.partial).toBe(true);
    expect(result.info.metadata.title).toBe("Blade Runner");
    expect(result.info.file.container).toBe("matroska");
    expect(result.tracks).toEqual(EMPTY_TRACKS);
  });

  it("honours an explicit title and duration hint", () => {
    const result = partialResult("x.mkv", { fallbackTitle: "Given", durationHint: 90 });

    expect(result.info.metadata.title).toBe("Given");
    expect(result.info.file.duration).toBe(90);
  });
});

describe("withGeneratedChapters", () => {
  it("synthesises chapters when the file has none", () => {
    const tracks = withGeneratedChapters(EMPTY_TRACKS, 3600, 600);

    expect(tracks.chapters).toHaveLength(6);
    expect(tracks.chapters.every((chapter) => chapter.isGenerated === true)).toBe(true);
  });

  it("never replaces chapters the container actually provided", () => {
    const real = {
      ...EMPTY_TRACKS,
      chapters: [{ id: "c1", index: 0, title: "Intro", startTime: 0, endTime: 60 }],
    };

    expect(withGeneratedChapters(real, 3600, 600).chapters).toBe(real.chapters);
  });

  it("leaves the tracks alone when no chapters can be generated", () => {
    expect(withGeneratedChapters(EMPTY_TRACKS, 100, 600)).toBe(EMPTY_TRACKS);
  });
});

describe("subtitleFormatFromFilename", () => {
  it("maps the text formats", () => {
    expect(subtitleFormatFromFilename("film.srt")).toBe("srt");
    expect(subtitleFormatFromFilename("film.vtt")).toBe("vtt");
    expect(subtitleFormatFromFilename("film.ass")).toBe("ass");
    expect(subtitleFormatFromFilename("film.ssa")).toBe("ssa");
    expect(subtitleFormatFromFilename("song.lrc")).toBe("lrc");
  });

  it("maps the bitmap formats", () => {
    expect(subtitleFormatFromFilename("film.sup")).toBe("pgs");
    expect(subtitleFormatFromFilename("film.idx")).toBe("vobsub");
  });

  it("refuses to guess for an ambiguous extension", () => {
    // `.sub` is MicroDVD text or VobSub bitmap; guessing wrong means rendering
    // binary as text.
    expect(subtitleFormatFromFilename("film.sub")).toBe("unknown");
    expect(subtitleFormatFromFilename("film.txt")).toBe("unknown");
    expect(subtitleFormatFromFilename("noextension")).toBe("unknown");
  });

  it("is case-insensitive", () => {
    expect(subtitleFormatFromFilename("FILM.SRT")).toBe("srt");
  });
});

describe("subtitleFileId", () => {
  it("is stable for the same file and distinct across files", () => {
    expect(subtitleFileId("a.srt", 10)).toBe(subtitleFileId("a.srt", 10));
    expect(subtitleFileId("a.srt", 10)).not.toBe(subtitleFileId("a.srt", 11));
    expect(subtitleFileId("a.srt", 10)).not.toBe(subtitleFileId("b.srt", 10));
  });

  it("works without a size", () => {
    expect(typeof subtitleFileId("a.srt")).toBe("string");
  });
});

describe("probe bounds", () => {
  it("keeps the chapter bound and the stream bound in the same order of magnitude", () => {
    // Both exist to stop a malformed container making Luma allocate without
    // limit; neither should be so small that a real release trips it.
    expect(MAX_STREAMS).toBeGreaterThanOrEqual(64);
    expect(MAX_CHAPTERS).toBeGreaterThanOrEqual(1_000);
  });
});
