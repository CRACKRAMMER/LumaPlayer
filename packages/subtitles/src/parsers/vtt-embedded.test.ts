import { describe, expect, it } from "vitest";

import type { TextTrackCueLike } from "./vtt-embedded";
import {
  cueFromTextTrackCue,
  documentFromTextTrack,
  documentFromTextTrackCues,
  isEmptyTextTrackCue,
} from "./vtt-embedded";

describe("cueFromTextTrackCue", () => {
  it("carries the cue's own times and identifier", () => {
    const cue = cueFromTextTrackCue(
      { id: "c1", startTime: 12.5, endTime: 15, text: "<b>Hello</b>" },
      0,
    );

    expect(cue.id).toBe("tt:0");
    expect(cue.identifier).toBe("c1");
    expect(cue.start).toBe(12.5);
    expect(cue.end).toBe(15);
    expect(cue.source).toBe("dialogue");
    expect(cue.segments).toEqual([{ type: "bold", children: [{ type: "text", value: "Hello" }] }]);
  });

  it("keeps a cue whose times are unusable rather than dropping it mid-film", () => {
    const cue = cueFromTextTrackCue({ startTime: Number.NaN, endTime: 4, text: "text" }, 0);

    expect(cue.start).toBe(0);
    expect(cue.end).toBe(4);
  });

  it("never lets the end precede the start", () => {
    const cue = cueFromTextTrackCue({ startTime: 5, endTime: 2, text: "text" }, 0);

    expect(cue.end).toBe(5);
  });

  it("maps the alignments engines actually report", () => {
    expect(
      cueFromTextTrackCue({ startTime: 0, endTime: 1, text: "x", align: "middle" }, 0).alignment,
    ).toBe("bottom-center");
    expect(
      cueFromTextTrackCue({ startTime: 0, endTime: 1, text: "x", align: "start" }, 0).alignment,
    ).toBe("bottom-left");
    expect(
      cueFromTextTrackCue({ startTime: 0, endTime: 1, text: "x", align: "end", line: "20%" }, 0)
        .alignment,
    ).toBe("top-right");
  });

  it("ignores a line that is an index rather than a percentage", () => {
    // A negative line index counts up from the bottom, which is where subtitles
    // land anyway, so it says nothing about vertical placement.
    expect(
      cueFromTextTrackCue({ startTime: 0, endTime: 1, text: "x", line: -2 }, 0).alignment,
    ).toBe("bottom-center");
    expect(
      cueFromTextTrackCue({ startTime: 0, endTime: 1, text: "x", line: "auto" }, 0).alignment,
    ).toBe("bottom-center");
  });

  it("sanitises the payload, which is untrusted however it was delivered", () => {
    const cue = cueFromTextTrackCue(
      { startTime: 0, endTime: 1, text: "<b>ok</b><script>alert(1)</script>" },
      0,
    );

    expect(cue.text).toBe("ok");
  });
});

describe("documentFromTextTrackCues", () => {
  const cues: readonly TextTrackCueLike[] = [
    { startTime: 10, endTime: 12, text: "second" },
    { startTime: 2, endTime: 4, text: "first" },
    { startTime: 5, endTime: 6, text: "   " },
    { startTime: Number.NaN, endTime: 8, text: "unusable" },
    { startTime: 20, endTime: 21, text: "" },
  ];

  it("drops empty and unusable cues and sorts the rest", () => {
    const document = documentFromTextTrackCues(cues);

    expect(document.format).toBe("vtt");
    expect(document.cues.map((cue) => cue.text)).toEqual(["first", "second"]);
    expect(document.cues.map((cue) => cue.index)).toEqual([0, 1]);
    expect(document.warnings.map((warning) => warning.code)).toEqual(["invalid-timestamp"]);
  });

  it("takes the track's language and label, or the caller's", () => {
    const fromTrack = documentFromTextTrack({
      kind: "subtitles",
      label: "English",
      language: "en",
      cues: [{ startTime: 0, endTime: 1, text: "hi" }],
    });
    const overridden = documentFromTextTrack(
      { language: "en", label: "English", cues: [{ startTime: 0, endTime: 1, text: "hi" }] },
      { language: "fr", title: "French" },
    );

    expect(fromTrack.language).toBe("en");
    expect(fromTrack.title).toBe("English");
    expect(overridden.language).toBe("fr");
    expect(overridden.title).toBe("French");
  });

  it("says so when the track has not been loaded yet", () => {
    // A `null` cue list means the track is still in `disabled` mode, which is
    // a different situation from a track that is genuinely empty.
    const unloaded = documentFromTextTrack({ language: "en", cues: null });
    const empty = documentFromTextTrack({ language: "en", cues: [] });

    expect(unloaded.cues).toEqual([]);
    expect(unloaded.warnings.map((warning) => warning.code)).toEqual(["no-cues", "no-cues"]);
    expect(unloaded.warnings[1]?.message).toContain("not loaded");
    // An empty list is a loaded track with nothing in it: one warning, and not
    // the "go and enable the track" advice.
    expect(empty.warnings.map((warning) => warning.code)).toEqual(["no-cues"]);
    expect(empty.warnings[0]?.message).not.toContain("not loaded");
  });

  it("reports a track that reported no cues at all", () => {
    expect(documentFromTextTrackCues([]).warnings.map((warning) => warning.code)).toEqual([
      "no-cues",
    ]);
    // A list made only of empty cues is a live stream clearing the display, not
    // a broken track, so it is not reported the same way.
    expect(documentFromTextTrackCues([{ startTime: 0, endTime: 1, text: "" }]).warnings).toEqual(
      [],
    );
  });
});

describe("isEmptyTextTrackCue", () => {
  it("looks through markup before deciding a cue is empty", () => {
    expect(isEmptyTextTrackCue({ startTime: 0, endTime: 1, text: "<b></b>" })).toBe(true);
    expect(isEmptyTextTrackCue({ startTime: 0, endTime: 1, text: "  " })).toBe(true);
    expect(isEmptyTextTrackCue({ startTime: 0, endTime: 1, text: "<b>x</b>" })).toBe(false);
    expect(isEmptyTextTrackCue({ startTime: 0, endTime: 1 })).toBe(true);
  });
});
