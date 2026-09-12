import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHAPTER_INTERVAL_SECONDS,
  MAX_CHAPTERS,
  chapterAt,
  chapterLabel,
  generateChapters,
  nextChapter,
  normaliseChapters,
  parseChapterString,
  previousChapter,
} from "./chapters";

describe("normaliseChapters", () => {
  it("sorts chapters that arrive out of order", () => {
    const chapters = normaliseChapters(
      [
        { title: "B", startTime: 60 },
        { title: "A", startTime: 0 },
      ],
      120,
    );

    expect(chapters.map((chapter) => chapter.title)).toEqual(["A", "B"]);
  });

  it("derives a missing end time from the next chapter's start", () => {
    const chapters = normaliseChapters([
      { title: "One", startTime: 0 },
      { title: "Two", startTime: 60 },
    ]);

    expect(chapters[0]?.endTime).toBe(60);
  });

  it("gives the last chapter the media duration when one is known", () => {
    const chapters = normaliseChapters([{ title: "Only", startTime: 10 }], 600);

    expect(chapters[0]?.endTime).toBe(600);
  });

  it("leaves the last chapter where it started when the duration is unknown", () => {
    // Live streams and some probes have no duration; the chapter is then a
    // point rather than a span, and is dropped as unnavigable.
    expect(normaliseChapters([{ title: "Only", startTime: 10 }])).toHaveLength(0);
  });

  it("treats an end that does not advance as a missing one", () => {
    // Containers emit `end == start` for a chapter whose real end they did not
    // record. Reading that as a zero-length chapter would lose it entirely, so
    // it is treated as absent and filled from the next start.
    const chapters = normaliseChapters([
      { title: "Unfinished", startTime: 10, endTime: 10 },
      { title: "Fine", startTime: 20, endTime: 30 },
    ]);

    expect(chapters.map((chapter) => chapter.title)).toEqual(["Unfinished", "Fine"]);
    expect(chapters[0]?.endTime).toBe(20);
  });

  it("drops a final chapter whose end cannot be derived at all", () => {
    // No next chapter and no duration: the chapter is a point, not a span.
    const chapters = normaliseChapters([
      { title: "Known", startTime: 0, endTime: 10 },
      { title: "Point", startTime: 20, endTime: 20 },
    ]);

    expect(chapters.map((chapter) => chapter.title)).toEqual(["Known"]);
  });

  it("numbers untitled chapters positionally, after filtering", () => {
    // Indices are assigned after the invalid chapter is dropped, so the first
    // survivor is "Chapter 1" rather than "Chapter 2" with nothing above it.
    const chapters = normaliseChapters(
      [
        { startTime: -1 },
        { startTime: 0 },
        { startTime: 60 },
      ],
      120,
    );

    expect(chapters.map((chapter) => chapter.title)).toEqual(["Chapter 1", "Chapter 2"]);
    expect(chapters.map((chapter) => chapter.index)).toEqual([0, 1]);
  });

  it("agrees between id and index, so the two never disagree in a menu", () => {
    const chapters = normaliseChapters([
      { startTime: 0, endTime: 10 },
      { startTime: 20, endTime: 30 },
    ]);

    expect(new Set(chapters.map((chapter) => chapter.id)).size).toBe(2);
    expect(chapters.map((chapter) => chapter.index)).toEqual([0, 1]);
  });

  it("trims a whitespace-only title down to a positional one", () => {
    const chapters = normaliseChapters([{ title: "   ", startTime: 0, endTime: 10 }]);

    expect(chapters[0]?.title).toBe("Chapter 1");
  });

  it("drops chapters with a non-finite or negative start", () => {
    const chapters = normaliseChapters([
      { title: "Bad", startTime: Number.NaN, endTime: 10 },
      { title: "Negative", startTime: -5, endTime: 10 },
      { title: "Good", startTime: 0, endTime: 10 },
    ]);

    expect(chapters.map((chapter) => chapter.title)).toEqual(["Good"]);
  });

  it("bounds the number of chapters a hostile file can declare", () => {
    const many = Array.from({ length: MAX_CHAPTERS + 500 }, (_, index) => ({
      startTime: index,
      endTime: index + 1,
    }));

    expect(normaliseChapters(many)).toHaveLength(MAX_CHAPTERS);
  });

  it("returns nothing for an empty list", () => {
    expect(normaliseChapters([])).toEqual([]);
  });

  it("carries a language and url through when present", () => {
    const chapters = normaliseChapters([
      { title: "Intro", startTime: 0, endTime: 10, language: "en", url: "https://example/c" },
    ]);

    expect(chapters[0]?.language).toBe("en");
    expect(chapters[0]?.url).toBe("https://example/c");
  });
});

describe("parseChapterString", () => {
  it("pairs CHAPTERnn with CHAPTERnnNAME", () => {
    const parsed = parseChapterString({
      CHAPTER01: "00:00:00.000000000",
      CHAPTER01NAME: "Intro",
      CHAPTER02: "00:05:00.000000000",
      CHAPTER02NAME: "Main",
    });

    expect(parsed).toEqual([
      { title: "Intro", startTime: 0 },
      { title: "Main", startTime: 300 },
    ]);
  });

  it("matches tag keys case-insensitively", () => {
    // The casing differs between muxers, which is why the tag bag cannot be
    // read by exact key.
    const parsed = parseChapterString({ chapter01: "10", Chapter01Name: "Intro" });

    expect(parsed).toEqual([{ title: "Intro", startTime: 10 }]);
  });

  it("reads a bare timestamp in seconds", () => {
    expect(parseChapterString({ CHAPTER01: "12.5" })).toEqual([{ startTime: 12.5 }]);
  });

  it("reads an explicit start and end", () => {
    const parsed = parseChapterString({
      CHAPTER01START: "00:00:10.000",
      CHAPTER01END: "00:00:20.000",
    });

    expect(parsed).toEqual([{ startTime: 10, endTime: 20 }]);
  });

  it("ignores unrelated tags", () => {
    expect(parseChapterString({ TITLE: "A film", ARTIST: "Someone" })).toEqual([]);
  });

  it("skips a chapter with no start time", () => {
    expect(parseChapterString({ CHAPTER01NAME: "Nameless" })).toEqual([]);
  });

  it("ignores an unparseable timestamp rather than yielding NaN", () => {
    expect(parseChapterString({ CHAPTER01: "not-a-time" })).toEqual([]);
  });

  it("returns chapters in index order regardless of key order", () => {
    const parsed = parseChapterString({
      CHAPTER02: "20",
      CHAPTER01: "10",
      CHAPTER03: "30",
    });

    expect(parsed.map((chapter) => chapter.startTime)).toEqual([10, 20, 30]);
  });

  it("ignores an index beyond the bound", () => {
    expect(parseChapterString({ [`CHAPTER${MAX_CHAPTERS + 1}`]: "10" })).toEqual([]);
  });

  it("never throws on arbitrary tags", () => {
    const tags = {
      "": "x",
      CHAPTER: "10",
      CHAPTERXX: "10",
      "CHAPTER01NAME": 42,
      "__proto__": "polluted",
    };

    expect(() => parseChapterString(tags)).not.toThrow();
  });
});

describe("generateChapters", () => {
  it("spaces chapters evenly across the duration", () => {
    const chapters = generateChapters(1800, 600);

    expect(chapters.map((chapter) => chapter.startTime)).toEqual([0, 600, 1200]);
    expect(chapters[0]?.endTime).toBe(600);
    expect(chapters[2]?.endTime).toBe(1800);
  });

  it("marks generated chapters as generated", () => {
    // They must never be presented as if the container provided them.
    expect(generateChapters(1800, 600).every((chapter) => chapter.isGenerated === true)).toBe(true);
  });

  it("declines to generate a single chapter, which is not navigation", () => {
    expect(generateChapters(300, DEFAULT_CHAPTER_INTERVAL_SECONDS)).toEqual([]);
  });

  it("refuses a duration or interval that cannot be divided", () => {
    expect(generateChapters(0, 600)).toEqual([]);
    expect(generateChapters(Number.POSITIVE_INFINITY, 600)).toEqual([]);
    expect(generateChapters(1800, 0)).toEqual([]);
    expect(generateChapters(1800, -600)).toEqual([]);
  });

  it("labels generated chapters with a timestamp", () => {
    const chapters = generateChapters(7200, 3600);

    expect(chapters[0]?.title).toBe("0:00");
    expect(chapters[1]?.title).toBe("1:00:00");
  });
});

describe("chapter navigation", () => {
  const chapters = normaliseChapters([
    { title: "One", startTime: 0 },
    { title: "Two", startTime: 100 },
    { title: "Three", startTime: 200 },
  ], 300);

  it("finds the chapter containing a time", () => {
    expect(chapterAt(chapters, 0)?.title).toBe("One");
    expect(chapterAt(chapters, 150)?.title).toBe("Two");
    expect(chapterAt(chapters, 299)?.title).toBe("Three");
  });

  it("treats a chapter boundary as belonging to the later chapter", () => {
    expect(chapterAt(chapters, 100)?.title).toBe("Two");
  });

  it("keeps the last chapter for a time past its end but inside the media", () => {
    // Containers routinely report an end time slightly short of the duration.
    const shortEnd = normaliseChapters([{ title: "Only", startTime: 0, endTime: 100 }], 120);

    expect(chapterAt(shortEnd, 110)?.title).toBe("Only");
  });

  it("finds nothing before the first chapter starts", () => {
    const late = normaliseChapters([{ title: "Late", startTime: 60, endTime: 120 }]);

    expect(chapterAt(late, 10)).toBeUndefined();
    expect(chapterAt([], 10)).toBeUndefined();
  });

  it("steps to the next chapter", () => {
    expect(nextChapter(chapters, 10)?.title).toBe("Two");
    expect(nextChapter(chapters, 150)?.title).toBe("Three");
    expect(nextChapter(chapters, 250)).toBeUndefined();
  });

  it("steps to the previous chapter when near the start of the current one", () => {
    // A few seconds in, "previous" means the chapter before this one.
    expect(previousChapter(chapters, 102)?.title).toBe("One");
  });

  it("returns the current chapter when further in, so the caller restarts it", () => {
    // The convention every media player follows: mid-chapter, "previous" seeks
    // back to the start of the chapter you are already in. The returned chapter
    // is what to seek to, not what to skip to.
    expect(previousChapter(chapters, 150)?.title).toBe("Two");
    expect(previousChapter(chapters, 150)?.startTime).toBe(100);
  });

  it("honours a custom restart threshold", () => {
    expect(previousChapter(chapters, 150, 60)?.title).toBe("One");
  });

  it("labels a position with its chapter title", () => {
    expect(chapterLabel(chapters, 150)).toBe("Two");
  });

  it("keeps the last chapter for any position past its start", () => {
    // `chapterAt` has no duration to bound against, and the only caller is the
    // seek bar, which asks about positions inside the media. Containers also
    // routinely report an end time slightly short of the real duration.
    expect(chapterLabel(chapters, 299)).toBe("Three");
  });

  it("finds no chapter before the first one starts", () => {
    const late = normaliseChapters([{ title: "Late", startTime: 60, endTime: 120 }]);

    expect(chapterLabel(late, 10)).toBeUndefined();
  });
});
