import { describe, expect, it } from "vitest";
import {
  AMBIGUOUS_EXTENSIONS,
  classifyBytes,
  containerFromPath,
  isAudioOnlyContainer,
  isBrowserFriendlyContainer,
  isRemuxableContainer,
  mediaKindFromMimeType,
  mediaKindFromPath,
  normaliseCodecId,
  remuxTarget,
} from "./container";

/** Build a byte prefix from a list of byte values or an ASCII string. */
function bytes(spec: string | readonly number[]): Uint8Array {
  if (typeof spec === "string") {
    const out = new Uint8Array(spec.length + 64);
    for (let i = 0; i < spec.length; i += 1) out[i] = spec.charCodeAt(i);
    return out;
  }
  const out = new Uint8Array(Math.max(spec.length, 64));
  out.set(spec);
  return out;
}

describe("extension classification", () => {
  it("maps containers from paths and bare extensions", () => {
    expect(containerFromPath("/media/film.mkv")).toBe("matroska");
    expect(containerFromPath("C:\\Media\\Film.MP4")).toBe("mp4");
    expect(containerFromPath("/media/titleback_03.wmv")).toBe("asf");
    expect(containerFromPath("/media/track.wma")).toBe("asf");
    expect(containerFromPath("song.flac")).toBe("flac");
    expect(containerFromPath("no-extension")).toBe("unknown");
  });

  it("sniffs ASF/WMV header GUID bytes and distinguishes video vs wma audio", () => {
    const asfHeader = [
      0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce,
      0x6c,
    ];
    expect(classifyBytes(bytes(asfHeader), "wmv")).toMatchObject({
      container: "asf",
      kind: "video",
      sniffed: true,
    });
    expect(classifyBytes(bytes(asfHeader), "wma")).toMatchObject({
      container: "asf",
      kind: "audio",
      sniffed: true,
    });
    expect(normaliseCodecId("wmv3")).toBe("wmv");
    expect(normaliseCodecId("wmav2")).toBe("wma");
  });

  it("classifies media kinds", () => {
    expect(mediaKindFromPath("a.mp4")).toBe("video");
    expect(mediaKindFromPath("a.mp3")).toBe("audio");
    expect(mediaKindFromPath("a.jpg")).toBe("image");
    expect(mediaKindFromPath("a.srt")).toBe("subtitle");
    expect(mediaKindFromPath("a.m3u")).toBe("playlist");
    expect(mediaKindFromPath("a.xyz")).toBe("unknown");
  });

  it("records that .m3u8 is genuinely ambiguous", () => {
    // It is both an HLS manifest and a UTF-8 M3U playlist, which is why the
    // planner never decides from the extension alone.
    expect(AMBIGUOUS_EXTENSIONS.has("m3u8")).toBe(true);
    expect(AMBIGUOUS_EXTENSIONS.has("m3u")).toBe(true);
  });

  it("maps MIME types", () => {
    expect(mediaKindFromMimeType("video/mp4")).toBe("video");
    expect(mediaKindFromMimeType("audio/mpeg")).toBe("audio");
    expect(mediaKindFromMimeType("image/png")).toBe("image");
    expect(mediaKindFromMimeType("application/vnd.apple.mpegurl")).toBe("playlist");
    expect(mediaKindFromMimeType("application/octet-stream")).toBeUndefined();
    expect(mediaKindFromMimeType(undefined)).toBeUndefined();
  });
});

describe("classifyBytes", () => {
  it("falls back to the extension when there is no prefix", () => {
    const result = classifyBytes(undefined, "mkv");

    expect(result.kind).toBe("video");
    expect(result.container).toBe("matroska");
    expect(result.sniffed).toBe(false);
  });

  it("recognises a Matroska/EBML signature", () => {
    const result = classifyBytes(
      bytes([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
      "bin",
    );

    expect(result.container).toBe("matroska");
    expect(result.sniffed).toBe(true);
  });

  it("distinguishes WebM from Matroska by the DocType element", () => {
    // Both share the EBML signature, so the DocType is the only difference —
    // and it decides whether direct play is attempted.
    const webm = new Uint8Array(64);
    webm.set([0x1a, 0x45, 0xdf, 0xa3], 0);
    webm.set([0x42, 0x82, 0x84], 20); // DocType, length 4
    webm.set(
      [..."webm"].map((c) => c.charCodeAt(0)),
      23,
    );

    expect(classifyBytes(webm, "webm").container).toBe("webm");
    expect(classifyBytes(bytes([0x1a, 0x45, 0xdf, 0xa3]), "mkv").container).toBe("matroska");
  });

  it("recognises an ISO base media file and reads its brand", () => {
    const mp4 = new Uint8Array(64);
    mp4.set(
      [..."....ftypisom"].map((c) => c.charCodeAt(0)),
      0,
    );

    expect(classifyBytes(mp4, "bin").container).toBe("mp4");
  });

  it("recognises Ogg without claiming to know whether it holds audio or video", () => {
    // Ogg carries Theora video as well as Opus/FLAC audio, so the kind has to
    // come from the extension rather than being assumed to be audio.
    const ogg = new Uint8Array(64);
    ogg.set(
      [..."OggS"].map((c) => c.charCodeAt(0)),
      0,
    );

    expect(classifyBytes(ogg, "bin").container).toBe("ogg");
    expect(classifyBytes(ogg, "bin").kind).toBe("unknown");
    expect(classifyBytes(ogg, "ogg").kind).toBe("audio");
  });

  it("recognises FLAC and ID3-tagged files", () => {
    expect(classifyBytes(bytes([..."fLaC"].map((c) => c.charCodeAt(0))), "bin").container).toBe(
      "flac",
    );

    const id3 = new Uint8Array(64);
    id3.set(
      [..."ID3"].map((c) => c.charCodeAt(0)),
      0,
    );
    expect(classifyBytes(id3, "mp3").container).toBe("mp3");
  });

  it("distinguishes WAVE from AVI inside a RIFF container", () => {
    const wav = new Uint8Array(64);
    wav.set(
      [..."RIFF"].map((c) => c.charCodeAt(0)),
      0,
    );
    wav.set(
      [..."WAVE"].map((c) => c.charCodeAt(0)),
      8,
    );

    const avi = new Uint8Array(64);
    avi.set(
      [..."RIFF"].map((c) => c.charCodeAt(0)),
      0,
    );
    avi.set(
      [..."AVI "].map((c) => c.charCodeAt(0)),
      8,
    );

    expect(classifyBytes(wav, "bin").container).toBe("wav");
    expect(classifyBytes(avi, "bin").container).toBe("avi");
  });

  it("detects an MPEG-TS stream from three sync bytes at 188-byte intervals", () => {
    const ts = new Uint8Array(600);
    ts[0] = 0x47;
    ts[188] = 0x47;
    ts[376] = 0x47;

    expect(classifyBytes(ts, "bin").container).toBe("mpeg-ts");
  });

  it("requires #EXTM3U and an #EXT-X- tag to call something an HLS manifest", () => {
    // A plain playlist of files is not a manifest, and the extension is the
    // same, so the tags are the only evidence.
    const manifest = classifyBytes(bytes("#EXTM3U\n#EXT-X-VERSION:3\n"), "m3u8");
    const files = classifyBytes(bytes("#EXTM3U\n#EXTINF:10,Song\nsong.mp3\n"), "m3u8");

    expect(manifest.isHlsManifest).toBe(true);
    expect(manifest.container).toBe("hls");
    expect(files.isHlsManifest).toBe(false);
  });

  it("recognises a WebVTT header", () => {
    expect(classifyBytes(bytes("WEBVTT\n\n00:00.000 --> 00:02.000\n"), "vtt").kind).toBe(
      "subtitle",
    );
  });

  it("returns a usable answer for a very short prefix", () => {
    const result = classifyBytes(new Uint8Array(4), "mkv");

    expect(result.sniffed).toBe(false);
    expect(result.container).toBe("matroska");
  });

  it("does not throw on arbitrary bytes", () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const prefix = new Uint8Array(64).map((_, i) => (i * seed * 31) % 256);
      expect(() => classifyBytes(prefix, "mp4")).not.toThrow();
    }
  });
});

describe("codec normalisation", () => {
  it("maps aliases and ffmpeg's parameterised PCM names", () => {
    expect(normaliseCodecId("avc1")).toBe("h264");
    expect(normaliseCodecId("H265")).toBe("hevc");
    expect(normaliseCodecId("pcm_s24le")).toBe("pcm");
    expect(normaliseCodecId("mp4a")).toBe("aac");
  });

  it("returns unknown rather than guessing", () => {
    expect(normaliseCodecId("somecodec")).toBe("unknown");
    expect(normaliseCodecId(undefined)).toBe("unknown");
    expect(normaliseCodecId("")).toBe("unknown");
  });
});

describe("container capability predicates", () => {
  it("marks only what browsers actually demux as browser friendly", () => {
    expect(isBrowserFriendlyContainer("mp4")).toBe(true);
    expect(isBrowserFriendlyContainer("webm")).toBe(true);
    expect(isBrowserFriendlyContainer("matroska")).toBe(false);
    expect(isBrowserFriendlyContainer("avi")).toBe(false);
    expect(isBrowserFriendlyContainer("flv")).toBe(false);
  });

  it("counts the audio-only containers as playable, because <audio> plays them", () => {
    // Excluding these made every MP3 a "container browsers cannot demux".
    expect(isBrowserFriendlyContainer("mp3")).toBe(true);
    expect(isBrowserFriendlyContainer("flac")).toBe(true);
    expect(isBrowserFriendlyContainer("wav")).toBe(true);
    expect(isBrowserFriendlyContainer("ogg-audio")).toBe(true);
    // `ogg` is the Theora container as well, so it is not in the list.
    expect(isBrowserFriendlyContainer("ogg")).toBe(false);
  });

  it("marks the containers ffmpeg can repackage", () => {
    expect(isRemuxableContainer("matroska")).toBe(true);
    expect(isRemuxableContainer("mpeg-ts")).toBe(true);
    expect(isRemuxableContainer("avi")).toBe(true);
    expect(isRemuxableContainer("mp4")).toBe(false);
  });

  it("knows which containers are audio by construction", () => {
    expect(isAudioOnlyContainer("flac")).toBe(true);
    expect(isAudioOnlyContainer("mp3")).toBe(true);
    expect(isAudioOnlyContainer("matroska")).toBe(false);
  });
});

describe("remuxTarget", () => {
  it("sends H.264 and HEVC to MP4", () => {
    expect(remuxTarget("matroska", "h264", "aac")).toBe("mp4");
    expect(remuxTarget("mpeg-ts", "hevc", "ac3")).toBe("mp4");
  });

  it("sends VP9 and AV1 to WebM", () => {
    expect(remuxTarget("matroska", "vp9", "opus")).toBe("webm");
    expect(remuxTarget("matroska", "av1", "vorbis")).toBe("webm");
  });

  it("refuses a WebM target for codecs WebM cannot carry", () => {
    // VP9 in WebM is legal, but VP9 with AAC is not — the answer is that
    // remuxing alone cannot help, not a broken WebM.
    expect(remuxTarget("matroska", "vp9", "aac")).toBeUndefined();
  });

  it("refuses everything for a container that needs no remuxing", () => {
    expect(remuxTarget("mp4", "h264", "aac")).toBeUndefined();
    expect(remuxTarget("webm", "vp9", "opus")).toBeUndefined();
  });

  it("picks an audio-only target by codec family", () => {
    expect(remuxTarget("ogg", undefined, "vorbis")).toBe("webm");
    expect(remuxTarget("flac", undefined, "flac")).toBeUndefined();
  });

  it("gives up on a codec it cannot place", () => {
    expect(remuxTarget("matroska", "mpeg2video", "mp3")).toBeUndefined();
  });
});
