import { describe, expect, it } from "vitest";

import {
  decodeSubtitleBytes,
  detectByteOrderMark,
  detectSubtitleFormat,
  formatFromFilename,
  isSubtitleFilename,
  parseSubtitle,
  parseSubtitleBytes,
} from "./format";

const SRT = "1\n00:00:01,000 --> 00:00:02,000\nHello\n";
const VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n";
const ASS = [
  "[Script Info]",
  "ScriptType: v4.00+",
  "",
  "[Events]",
  "Format: Layer, Start, End, Style, Text",
  "Dialogue: 0,0:00:01.00,0:00:02.00,Default,Hello",
  "",
].join("\n");
const LRC = "[ti:Song]\n[00:01.00]Hello\n";

function bytes(...values: readonly number[]): Uint8Array {
  return Uint8Array.from(values);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("detectSubtitleFormat", () => {
  it("decides from the content when the content says something", () => {
    expect(detectSubtitleFormat(SRT)).toBe("srt");
    expect(detectSubtitleFormat(VTT)).toBe("vtt");
    expect(detectSubtitleFormat(ASS)).toBe("ass");
    expect(detectSubtitleFormat(LRC)).toBe("lrc");
  });

  it("reads a text file that is really SRT, whatever it is named", () => {
    // The standard disguise: a forum would not accept the upload otherwise.
    expect(detectSubtitleFormat(SRT, "subtitles.txt")).toBe("srt");
    // And the reverse: a release group's `.srt` that is really a styled script.
    expect(detectSubtitleFormat(ASS, "episode.srt")).toBe("ass");
    expect(detectSubtitleFormat(SRT, "episode.vtt")).toBe("srt");
  });

  it("falls back to the extension only when the content is inconclusive", () => {
    expect(detectSubtitleFormat("just some prose, no timing at all", "notes.srt")).toBe("srt");
    expect(detectSubtitleFormat("just some prose, no timing at all", "notes.vtt")).toBe("vtt");
    expect(detectSubtitleFormat("just some prose", "episode.sub")).toBe("subrip");
    expect(detectSubtitleFormat("just some prose", "film.idx")).toBe("vobsub");
    expect(detectSubtitleFormat("just some prose", "film.sup")).toBe("pgs");
    expect(detectSubtitleFormat("just some prose")).toBe("unknown");
    expect(detectSubtitleFormat("just some prose", "notes.txt")).toBe("unknown");
    expect(detectSubtitleFormat("just some prose", "video.mp4")).toBe("unknown");
  });

  it("needs the WebVTT header on the first line, not anywhere in the file", () => {
    expect(detectSubtitleFormat("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi")).toBe("vtt");
    expect(detectSubtitleFormat("WEBVTT - Some title\n")).toBe("vtt");
    expect(detectSubtitleFormat("\uFEFFWEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi")).toBe("vtt");
    // A file that merely mentions WEBVTT further down still carries timing, so
    // it is read as SubRip rather than refused.
    expect(detectSubtitleFormat("intro\nWEBVTT\n\n00:00:01,000 --> 00:00:02,000\nhi")).toBe("srt");
  });

  it("tells ASS from SSA by ScriptType, and by the section when it is absent", () => {
    expect(detectSubtitleFormat("[Script Info]\nScriptType: v4.00+\n")).toBe("ass");
    expect(detectSubtitleFormat("[Script Info]\nScriptType: v4.00\n")).toBe("ssa");
    expect(detectSubtitleFormat("[Script Info]\nTitle: no script type\n\n[V4+ Styles]\n")).toBe(
      "ass",
    );
    expect(detectSubtitleFormat("[Script Info]\nTitle: no script type\n\n[V4 Styles]\n")).toBe(
      "ssa",
    );
  });

  it("recognises an ASS event list even with no section header", () => {
    expect(
      detectSubtitleFormat("Style: Default,Arial\nDialogue: 0,0:00:01.00,0:00:02.00,D,hi"),
    ).toBe("ass");
    // A lone `Style:` line with no dialogue is not enough to call it ASS.
    expect(detectSubtitleFormat("Style: some prose about style")).toBe("unknown");
  });

  it("recognises LRC by its tags as well as by its timestamps", () => {
    expect(detectSubtitleFormat("[ar:Artist]\n[al:Album]\n")).toBe("lrc");
    expect(detectSubtitleFormat("[offset:+500]\nplain lyrics with no timing")).toBe("lrc");
    expect(detectSubtitleFormat("[00:12.34]a line\n[00:15]another")).toBe("lrc");
    expect(detectSubtitleFormat("[00:12.345]three decimals")).toBe("lrc");
  });
});

describe("formatFromFilename", () => {
  it("maps the extensions Luma knows", () => {
    expect(formatFromFilename("episode.srt")).toBe("srt");
    expect(formatFromFilename("episode.SRT")).toBe("srt");
    expect(formatFromFilename("episode.webvtt")).toBe("vtt");
    expect(formatFromFilename("episode.ass")).toBe("ass");
    expect(formatFromFilename("episode.ssa")).toBe("ssa");
    expect(formatFromFilename("song.lrc")).toBe("lrc");
    expect(formatFromFilename("/media/TV/S01E01.en.srt")).toBe("srt");
    expect(formatFromFilename("C:\\media\\S01E01.en.srt")).toBe("srt");
  });

  it("says nothing useful about everything else", () => {
    expect(formatFromFilename("notes.txt")).toBe("unknown");
    expect(formatFromFilename("video.mkv")).toBe("unknown");
    expect(formatFromFilename("no-extension")).toBe("unknown");
    expect(formatFromFilename("trailing.")).toBe("unknown");
    expect(formatFromFilename("")).toBe("unknown");
    expect(formatFromFilename(undefined)).toBe("unknown");
  });
});

describe("isSubtitleFilename", () => {
  it("accepts the text formats and the bitmap ones worth reporting", () => {
    expect(isSubtitleFilename("episode.srt")).toBe(true);
    expect(isSubtitleFilename("episode.lrc")).toBe(true);
    // `.sub` is genuinely ambiguous, and `.sup`/`.idx` are bitmap: all three are
    // worth getting as far as the parser so it can report what they are.
    expect(isSubtitleFilename("episode.sub")).toBe(true);
    expect(isSubtitleFilename("episode.sup")).toBe(true);
    expect(isSubtitleFilename("episode.idx")).toBe(true);
  });

  it("rejects a file that is not subtitles at all", () => {
    expect(isSubtitleFilename("episode.mkv")).toBe(false);
    expect(isSubtitleFilename("episode.txt")).toBe(false);
    expect(isSubtitleFilename("episode")).toBe(false);
  });
});

describe("detectByteOrderMark", () => {
  it("recognises the three marks subtitles are written with", () => {
    expect(detectByteOrderMark(bytes(0xef, 0xbb, 0xbf, 0x61))).toEqual({
      encoding: "utf-8-bom",
      length: 3,
    });
    expect(detectByteOrderMark(bytes(0xff, 0xfe, 0x61, 0x00))).toEqual({
      encoding: "utf-16le",
      length: 2,
    });
    expect(detectByteOrderMark(bytes(0xfe, 0xff, 0x00, 0x61))).toEqual({
      encoding: "utf-16be",
      length: 2,
    });
  });

  it("reports no mark on plain text, or on bytes too short to hold one", () => {
    expect(detectByteOrderMark(utf8("WEBVTT"))).toBeUndefined();
    expect(detectByteOrderMark(new Uint8Array(0))).toBeUndefined();
    expect(detectByteOrderMark(bytes(0xef))).toBeUndefined();
    expect(detectByteOrderMark(bytes(0xef, 0xbb))).toBeUndefined();
    // A Latin-1 `ÿþ`, which is what a bad guess would look like.
    expect(detectByteOrderMark(bytes(0xff, 0xfe))).toEqual({ encoding: "utf-16le", length: 2 });
  });
});

describe("decodeSubtitleBytes", () => {
  it("decodes plain UTF-8", () => {
    const decoded = decodeSubtitleBytes(utf8("café — naïve"));

    expect(decoded.text).toBe("café — naïve");
    expect(decoded.encoding).toBe("utf-8");
    expect(decoded.warnings).toEqual([]);
  });

  it("strips the byte-order mark it found, in every encoding", () => {
    const utf8Bom = decodeSubtitleBytes(bytes(0xef, 0xbb, 0xbf, ...utf8("WEBVTT")));
    const utf16le = decodeSubtitleBytes(bytes(0xff, 0xfe, 0x57, 0x00, 0x45, 0x00));
    const utf16be = decodeSubtitleBytes(bytes(0xfe, 0xff, 0x00, 0x57, 0x00, 0x45));

    expect(utf8Bom.text).toBe("WEBVTT");
    expect(utf8Bom.encoding).toBe("utf-8-bom");
    // The mark itself must not survive as U+FEFF, or the first line of the file
    // stops matching `WEBVTT` and the cue number becomes unmatchable.
    expect(utf8Bom.text.charCodeAt(0)).toBe("W".charCodeAt(0));
    expect(utf16le.text).toBe("WE");
    expect(utf16le.encoding).toBe("utf-16le");
    expect(utf16be.text).toBe("WE");
    expect(utf16be.encoding).toBe("utf-16be");
  });

  it("falls back to latin1 for bytes that are not valid UTF-8, and says so", () => {
    // "café" in windows-1252: the last byte is a lone 0xE9.
    const decoded = decodeSubtitleBytes(bytes(0x63, 0x61, 0x66, 0xe9), "lyrics.srt");

    expect(decoded.encoding).toBe("latin1");
    expect(decoded.text).toBe("café");
    expect(decoded.warnings).toHaveLength(1);
    expect(decoded.warnings[0]?.code).toBe("legacy-encoding");
    // The warning names the limitation rather than implying the text is right.
    expect(decoded.warnings[0]?.message).toContain("latin1");
    expect(decoded.warnings[0]?.message).toContain("UTF-8");
    expect(decoded.warnings[0]?.detail).toContain("lyrics.srt");
  });

  it("treats a replacement character in the input as evidence of a failed decode", () => {
    // U+FFFD is indistinguishable from a decode failure after the fact, and the
    // failure is the case that matters: a file that genuinely contains the
    // replacement character is already broken text. Retrying as latin1 is
    // reported rather than silent, so a wrong guess is visible.
    const decoded = decodeSubtitleBytes(utf8("a\uFFFDb"));

    expect(decoded.encoding).toBe("latin1");
    expect(decoded.text).toBe("aï¿½b");
    expect(decoded.warnings.map((warning) => warning.code)).toEqual(["legacy-encoding"]);
  });

  it("takes an explicit encoding instead of sniffing", () => {
    // A GBK file the user has told us about; the escape hatch for the known
    // limitation documented at the top of format.ts.
    const decoded = decodeSubtitleBytes(bytes(0x61, 0x62, 0xff), undefined, { encoding: "latin1" });

    expect(decoded.encoding).toBe("latin1");
    expect(decoded.text).toBe("abÿ");
    expect(decoded.warnings).toEqual([]);
    expect(
      decodeSubtitleBytes(bytes(0xff, 0xfe, 0x61, 0x00), undefined, { encoding: "utf-8" }).encoding,
    ).toBe("utf-8");
  });
});

describe("parseSubtitle", () => {
  it("parses each text format and reports which one it used", () => {
    const srt = parseSubtitle(SRT);
    const vtt = parseSubtitle(VTT);
    const ass = parseSubtitle(ASS);
    const lrc = parseSubtitle(LRC, { language: "en", title: "Song" });

    expect(srt.ok).toBe(true);
    if (srt.ok) {
      expect(srt.value.format).toBe("srt");
      expect(srt.value.document.cues[0]?.text).toBe("Hello");
    }
    expect(vtt.ok && vtt.value.format).toBe("vtt");
    expect(ass.ok && ass.value.format).toBe("ass");
    if (lrc.ok) {
      expect(lrc.value.format).toBe("lrc");
      expect(lrc.value.document.title).toBe("Song");
      expect(lrc.value.document.language).toBe("en");
      expect(lrc.value.document.cues[0]?.text).toBe("Hello");
    }
  });

  it("does not report an encoding for text it did not decode", () => {
    const parsed = parseSubtitle(SRT);

    // The caller may have decoded it themselves, or the text may never have
    // been bytes at all; claiming UTF-8 here would be a guess.
    expect(parsed.ok && parsed.value.encoding).toBeUndefined();
  });

  it("honours an explicit format instead of detecting one", () => {
    const asAss = parseSubtitle(SRT, { format: "ass" });
    const asSubrip = parseSubtitle(SRT, { format: "subrip" });

    expect(asAss.ok && asAss.value.document.cues).toEqual([]);
    expect(asAss.ok && asAss.value.format).toBe("ass");
    expect(asSubrip.ok && asSubrip.value.document.cues).toHaveLength(1);
  });

  it("fails on input that cannot produce a document", () => {
    const empty = parseSubtitle("   \n\n ");
    const unknown = parseSubtitle("this is not a subtitle file", { filename: "readme.md" });

    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.kind).toBe("subtitle-parse");
      expect(empty.error.message).toBe("The subtitle file is empty");
      expect(empty.error.details["filename"]).toBeNull();
    }
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.message).toBe("This file does not look like a subtitle file");
      expect(unknown.error.details["filename"]).toBe("readme.md");
    }
  });

  it("fails on a bitmap format with a message that says why", () => {
    const pgs = parseSubtitle("binary-ish", { format: "pgs", filename: "film.sup" });
    const vobsub = parseSubtitle("binary-ish", { format: "vobsub" });

    expect(pgs.ok).toBe(false);
    if (!pgs.ok) {
      expect(pgs.error.kind).toBe("unsupported-format");
      expect(pgs.error.message).toBe("PGS subtitles are images and cannot be rendered as text");
    }
    expect(vobsub.ok).toBe(false);
    if (!vobsub.ok) expect(vobsub.error.message).toContain("VobSub");
  });

  it("succeeds with warnings for a file that parses but shows nothing", () => {
    const parsed = parseSubtitle("WEBVTT\n\nNOTE just a note\n");

    // A document carrying notes is still worth having, and the UI can say
    // something more useful than "parse failed".
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.document.cues).toEqual([]);
      expect(parsed.value.document.notes.map((note) => note.text)).toEqual(["just a note"]);
      expect(parsed.value.document.warnings.map((warning) => warning.code)).toContain("no-cues");
    }
  });

  it("passes the parse options through to the parser", () => {
    const parsed = parseSubtitle(SRT, { limits: { maxCues: 0 } });

    expect(parsed.ok && parsed.value.document.cues).toEqual([]);
    expect(parsed.ok && parsed.value.document.warnings.map((warning) => warning.code)).toContain(
      "truncated-cues",
    );
  });
});

describe("parseSubtitleBytes", () => {
  it("decodes and parses in one step, reporting the encoding it used", () => {
    const parsed = parseSubtitleBytes(bytes(0xef, 0xbb, 0xbf, ...utf8(SRT)), { filename: "a.srt" });

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.encoding).toBe("utf-8-bom");
      expect(parsed.value.format).toBe("srt");
      expect(parsed.value.document.cues).toHaveLength(1);
      expect(parsed.value.document.warnings).toEqual([]);
    }
  });

  it("keeps the decode warning on the document, not only on the decode", () => {
    const parsed = parseSubtitleBytes(bytes(0x31, 0x0a, 0x63, 0x61, 0x66, 0xe9), {
      filename: "lyrics.srt",
    });

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.encoding).toBe("latin1");
      expect(parsed.value.document.warnings.map((warning) => warning.code)).toContain(
        "legacy-encoding",
      );
    }
  });

  it("propagates the parse failure rather than inventing a document", () => {
    const empty = parseSubtitleBytes(new Uint8Array(0));
    const bitmap = parseSubtitleBytes(utf8("x"), { format: "pgs" });

    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.kind).toBe("subtitle-parse");
    expect(bitmap.ok).toBe(false);
    if (!bitmap.ok) expect(bitmap.error.kind).toBe("unsupported-format");
  });

  it("accepts an encoding override for the legacy files it cannot detect", () => {
    const utf16 = Uint8Array.from([0xff, 0xfe, ...[...utf8(SRT)].flatMap((value) => [value, 0])]);
    const parsed = parseSubtitleBytes(utf16, {
      encoding: "utf-16le",
      filename: "a.srt",
    });

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.encoding).toBe("utf-16le");
      expect(parsed.value.document.cues).toHaveLength(1);
    }
  });
});
