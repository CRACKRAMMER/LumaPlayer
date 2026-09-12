import { describe, expect, it } from "vitest";
import {
  ALLOWED_URL_SCHEMES,
  groupEntries,
  hasPathTraversal,
  MAX_PLAYLIST_BYTES,
  parseAttributes,
  parsePlaylist,
  playlistByteLength,
  playlistDuration,
  resolveLocation,
  schemeOf,
  serialisePlaylist,
  streamEntries,
  type Playlist,
} from "./playlist";

const M3U = `#EXTM3U
#PLAYLIST:Road trip
#EXTINF:213,First Song
music/01 first.mp3
#EXTINF:184,Second Song
music/02 second.mp3
`;

describe("parsePlaylist — extended M3U", () => {
  it("reads the header, title and entries", () => {
    const { playlist } = parsePlaylist(M3U);

    expect(playlist.kind).toBe("m3u");
    expect(playlist.title).toBe("Road trip");
    expect(playlist.entries).toHaveLength(2);
    expect(playlist.truncated).toBe(false);
    expect(playlist.warnings).toEqual([]);
  });

  it("keeps the duration and title from #EXTINF", () => {
    const { playlist } = parsePlaylist(M3U);
    const first = playlist.entries[0];

    expect(first?.title).toBe("First Song");
    expect(first?.duration).toBe(213);
    expect(first?.location).toBe("music/01 first.mp3");
    expect(first?.isUrl).toBe(false);
    expect(first?.isStream).toBe(false);
  });

  it("derives a title from the filename when #EXTINF has none", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n#EXTINF:10,\nsome/dir/Track.flac\n");

    expect(playlist.entries[0]?.title).toBe("Track.flac");
  });

  it("strips the query string before deriving a title from a URL", () => {
    // A signed CDN URL's basename is otherwise a wall of parameters.
    const { playlist } = parsePlaylist(
      "#EXTM3U\n#EXTINF:10,\nhttps://cdn.example/song.mp3?token=abc&expires=123\n",
    );

    expect(playlist.entries[0]?.title).toBe("song.mp3");
  });

  it("treats #EXTINF:-1 as a stream with no duration", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n#EXTINF:-1,Radio\nhttps://example/stream\n");
    const entry = playlist.entries[0];

    expect(entry?.isStream).toBe(true);
    expect(entry?.duration).toBeUndefined();
  });

  it("reads #EXTGRP and #EXTIMG", () => {
    const { playlist } = parsePlaylist(
      "#EXTM3U\n#EXTINF:-1,News\n#EXTGRP:Docs\n#EXTIMG:https://example/logo.png\nhttps://example/n\n",
    );
    const entry = playlist.entries[0];

    expect(entry?.group).toBe("Docs");
    expect(entry?.artworkUrl).toBe("https://example/logo.png");
  });

  it("accepts a UTF-8 BOM before the header", () => {
    const { playlist } = parsePlaylist(`\uFEFF#EXTM3U\n#EXTINF:1,A\nb.mp3\n`);

    expect(playlist.warnings).toEqual([]);
    expect(playlist.entries).toHaveLength(1);
  });

  it("warns rather than failing when the header is missing", () => {
    const { playlist } = parsePlaylist("#EXTINF:1,A\nb.mp3\n");

    expect(playlist.entries).toHaveLength(1);
    expect(playlist.warnings.join(" ")).toContain("#EXTM3U");
  });

  it("handles CRLF and bare CR line endings", () => {
    expect(parsePlaylist("#EXTM3U\r\n#EXTINF:1,A\r\nb.mp3\r\n").playlist.entries).toHaveLength(1);
    expect(parsePlaylist("#EXTM3U\r#EXTINF:1,A\rb.mp3\r").playlist.entries).toHaveLength(1);
  });

  it("keeps commas that appear after the duration", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n#EXTINF:120,Hello, World, Again\nx.mp3\n");

    expect(playlist.entries[0]?.title).toBe("Hello, World, Again");
  });

  it("skips comment lines and blank lines", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n\n# just a comment\n#EXTINF:1,A\nb.mp3\n");

    expect(playlist.entries).toHaveLength(1);
  });
});

describe("parsePlaylist — security", () => {
  it("refuses javascript: locations", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n#EXTINF:1,Bad\njavascript:alert(1)\n");

    expect(playlist.entries).toHaveLength(0);
    expect(playlist.warnings.join(" ")).toContain("javascript:");
  });

  it("refuses data: locations", () => {
    const { playlist } = parsePlaylist(
      "#EXTM3U\n#EXTINF:1,Bad\ndata:text/html,<script>x</script>\n",
    );

    expect(playlist.entries).toHaveLength(0);
    expect(playlist.warnings.join(" ")).toContain("data:");
  });

  it("refuses file: locations", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n#EXTINF:1,Bad\nfile:///etc/passwd\n");

    expect(playlist.entries).toHaveLength(0);
  });

  it("refuses unknown schemes rather than passing them through", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n#EXTINF:1,Odd\nftp://example/x.mp3\n");

    expect(playlist.entries).toHaveLength(0);
    expect(playlist.warnings.join(" ")).toContain("ftp:");
  });

  it("refuses locations containing control characters", () => {
    const { playlist } = parsePlaylist("#EXTM3U\n#EXTINF:1,Bad\nhttps://ok.example/\u0000evil\n");

    expect(playlist.entries).toHaveLength(0);
    expect(playlist.warnings.join(" ")).toContain("control characters");
  });

  it("keeps a local path only when local paths are allowed", () => {
    const text = "#EXTM3U\n#EXTINF:1,Local\n/var/media/film.mkv\n";

    expect(parsePlaylist(text, { allowLocalPaths: true }).playlist.entries).toHaveLength(1);
    expect(parsePlaylist(text, { allowLocalPaths: false }).playlist.entries).toHaveLength(0);
  });

  it("refuses a document larger than maxBytes instead of truncating it", () => {
    const body = "#EXTM3U\n" + "#EXTINF:1,A\nb.mp3\n".repeat(200);
    const { playlist } = parsePlaylist(body, { maxBytes: 64 });

    expect(playlist.rejected).toBe("too-large");
    expect(playlist.entries).toHaveLength(0);
    // Rejected is distinct from truncated: a truncated playlist is usable.
    expect(playlist.truncated).toBe(false);
  });

  it("accepts a document exactly at the limit", () => {
    const body = "#EXTM3U\n#EXTINF:1,A\nhttps://example/x.mp3\n";
    const exact = playlistByteLength(body);

    expect(parsePlaylist(body, { maxBytes: exact }).playlist.rejected).toBeUndefined();
    expect(parsePlaylist(body, { maxBytes: exact - 1 }).playlist.rejected).toBe("too-large");
  });

  it("bounds the number of entries and says so", () => {
    const body = "#EXTM3U\n" + "#EXTINF:1,A\nb.mp3\n".repeat(50);
    const { playlist } = parsePlaylist(body, { maxEntries: 10 });

    expect(playlist.entries).toHaveLength(10);
    expect(playlist.truncated).toBe(true);
    expect(playlist.warnings.join(" ")).toContain("more than 10 entries");
  });

  it("skips over-long lines", () => {
    const { playlist } = parsePlaylist(`#EXTM3U\n${"x".repeat(9_000)}\n`);

    expect(playlist.entries).toHaveLength(0);
    expect(playlist.warnings.join(" ")).toContain("character line");
  });

  it("caps title length", () => {
    const { playlist } = parsePlaylist(`#EXTM3U\n#EXTINF:1,${"T".repeat(2_000)}\nb.mp3\n`);

    expect(playlist.entries[0]?.title.length).toBeLessThanOrEqual(512);
  });

  it("never throws on malformed input", () => {
    const inputs = [
      "",
      "\u0000\u0001\u0002",
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=abc\n",
      "#EXTINF:notanumber,\nx",
      "#EXT-X-MEDIA:TYPE=NONSENSE\n",
      "#EXTINF:1,A\n" + "../".repeat(500) + "x.mp3\n",
    ];

    for (const input of inputs) {
      expect(() => parsePlaylist(input)).not.toThrow();
    }
  });
});

describe("parsePlaylist — HLS", () => {
  const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",LANGUAGE="en",FORCED=NO,URI="subs.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=23.976
high.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.42e00a,mp4a.40.2"
low.m3u8
`;

  it("recognises a master playlist and its variants", () => {
    const { playlist, variants } = parsePlaylist(master);

    expect(playlist.kind).toBe("hls");
    expect(variants).toHaveLength(2);
  });

  it("reads variant attributes, including the quoted CODECS list", () => {
    const { variants } = parsePlaylist(master);
    const high = variants.find((variant) => variant.bandwidth === 5_000_000);

    // The comma inside CODECS must not split the attribute list.
    expect(high?.codecs).toBe("avc1.640028,mp4a.40.2");
    expect(high?.width).toBe(1920);
    expect(high?.height).toBe(1080);
    expect(high?.frameRate).toBeCloseTo(23.976);
    expect(high?.uri).toBe("high.m3u8");
  });

  it("pairs each variant with the URI on the following line", () => {
    const { variants } = parsePlaylist(master);

    // A variant pushed at tag time would have no URI and appear twice.
    expect(variants.map((variant) => variant.uri)).toEqual(["high.m3u8", "low.m3u8"]);
  });

  it("reads renditions", () => {
    const { renditions } = parsePlaylist(master);
    const audio = renditions.find((rendition) => rendition.type === "audio");
    const subs = renditions.find((rendition) => rendition.type === "subtitles");

    expect(audio?.language).toBe("en");
    expect(audio?.isDefault).toBe(true);
    expect(audio?.uri).toBe("en.m3u8");
    expect(subs?.isForced).toBe(false);
  });

  it("classifies a media playlist with no variants as HLS", () => {
    const media = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:9.9,\nseg1.ts\n";
    const { playlist, variants } = parsePlaylist(media);

    expect(playlist.kind).toBe("hls");
    expect(variants).toHaveLength(0);
    expect(playlist.entries).toHaveLength(1);
  });

  it("distinguishes an .m3u8 playlist of files from an HLS manifest", () => {
    // The extension is identical; only the tags differ.
    const files = "#EXTM3U\n#EXTINF:100,Song\nsong.mp3\n";

    expect(parsePlaylist(files).playlist.kind).toBe("m3u");
    expect(parsePlaylist(master).playlist.kind).toBe("hls");
  });

  it("warns about a malformed stream-inf tag", () => {
    const { playlist, variants } = parsePlaylist("#EXTM3U\n#EXT-X-STREAM-INF:NOEQUALS\nx.m3u8\n");

    expect(variants).toHaveLength(0);
    expect(playlist.warnings.join(" ")).toContain("malformed tag");
  });
});

describe("parseAttributes", () => {
  it("splits on commas outside quotes", () => {
    const parsed = parseAttributes('BANDWIDTH=100,CODECS="a,b,c",NAME=Low');

    expect(parsed).toEqual({ BANDWIDTH: "100", CODECS: "a,b,c", NAME: "Low" });
  });

  it("uppercases keys and tolerates whitespace", () => {
    expect(parseAttributes(" bandwidth = 5 , name = Hi ")).toEqual({ BANDWIDTH: "5", NAME: "Hi" });
  });

  it("returns undefined for input with no key/value pair", () => {
    expect(parseAttributes("NOEQUALS")).toBeUndefined();
  });

  it("returns undefined for an unterminated quoted value", () => {
    expect(parseAttributes('NAME="unterminated')).toBeUndefined();
  });

  it("bounds the number of attributes", () => {
    const many = Array.from({ length: 200 }, (_, i) => `K${i}=v`).join(",");
    const parsed = parseAttributes(many);

    expect(Object.keys(parsed ?? {}).length).toBeLessThanOrEqual(64);
  });
});

describe("location classification", () => {
  it("reads a scheme without mistaking a Windows drive letter for one", () => {
    expect(schemeOf("https://example/x")).toBe("https:");
    expect(schemeOf("C:\\Media\\film.mkv")).toBeUndefined();
    expect(schemeOf("d:/media/film.mkv")).toBeUndefined();
    expect(schemeOf("media/film.mkv")).toBeUndefined();
  });

  it("lowercases and keeps multi-character schemes intact", () => {
    expect(schemeOf("HTTPS://example/x")).toBe("https:");
    expect(schemeOf("javascript:alert(1)")).toBe("javascript:");
  });

  it("exposes only http and https as allowed", () => {
    expect(ALLOWED_URL_SCHEMES).toEqual(["http:", "https:"]);
  });

  it("warns once per refused location", () => {
    const warnings: string[] = [];
    expect(resolveLocation("javascript:alert(1)", true, warnings)).toBeUndefined();
    expect(warnings).toHaveLength(1);
  });
});

describe("hasPathTraversal", () => {
  it("detects a path that escapes its own directory", () => {
    expect(hasPathTraversal("../outside.mkv")).toBe(true);
    expect(hasPathTraversal("a/../../outside.mkv")).toBe(true);
    expect(hasPathTraversal("..\\..\\windows.mkv")).toBe(true);
  });

  it("allows a path that descends and comes back", () => {
    expect(hasPathTraversal("sub/../film.mkv")).toBe(false);
    expect(hasPathTraversal("sub/dir/film.mkv")).toBe(false);
    expect(hasPathTraversal("./film.mkv")).toBe(false);
  });
});

describe("playlist queries", () => {
  const playlist: Playlist = parsePlaylist(
    "#EXTM3U\n#EXTINF:100,A\n#EXTGRP:One\na.mp3\n#EXTINF:50,B\n#EXTGRP:One\nb.mp3\n#EXTINF:0,C\n#EXTGRP:Two\nc.mp3\n",
  ).playlist;

  it("filters to stream entries", () => {
    const streams = parsePlaylist("#EXTM3U\n#EXTINF:-1,S\na\n#EXTINF:10,F\nb\n").playlist;
    expect(streamEntries(streams).map((entry) => entry.title)).toEqual(["S"]);
  });

  it("groups entries preserving first-seen order", () => {
    const groups = groupEntries(playlist);

    expect(groups.map((group) => group.group)).toEqual(["One", "Two"]);
    expect(groups[0]?.entries).toHaveLength(2);
  });

  it("sums durations", () => {
    expect(playlistDuration(playlist)).toBe(150);
  });
});

describe("serialisePlaylist", () => {
  it("round-trips through a parse", () => {
    const original = parsePlaylist(M3U).playlist;
    const reparsed = parsePlaylist(serialisePlaylist(original)).playlist;

    expect(reparsed.title).toBe("Road trip");
    expect(reparsed.entries.map((entry) => entry.title)).toEqual(
      original.entries.map((entry) => entry.title),
    );
    expect(reparsed.entries.map((entry) => entry.location)).toEqual(
      original.entries.map((entry) => entry.location),
    );
  });

  it("does not launder a blocked scheme back into a file", () => {
    const hostile: Playlist = {
      kind: "m3u",
      truncated: false,
      warnings: [],
      entries: [
        {
          id: "1",
          title: "Bad",
          location: "javascript:alert(1)",
          isUrl: false,
          isStream: false,
        },
      ],
    };

    const text = serialisePlaylist(hostile);

    expect(text).not.toContain("javascript:");
    expect(text.trim().split("\n").at(-1)).toBe("#EXTM3U");
  });
});
