#!/usr/bin/env node
/**
 * Generate the media fixtures the end-to-end tests play.
 *
 * ## Why generated rather than committed
 *
 * A committed `.mp4` is a binary nobody can review, that says nothing about how
 * it was made, and that slowly becomes unexplainable — the encoder settings are
 * whatever they were the day someone ran the command. Generating them from this
 * file means the fixtures are *described*, and that the description is the
 * source of truth: `pnpm fixtures` reproduces them byte for byte on any machine
 * with a recent ffmpeg. `.gitignore` keeps them out of the repository for the
 * same reason.
 *
 * ## What each one is for
 *
 * The set is small on purpose. Every file here is load-bearing for a specific
 * assertion, and a fixture nothing tests is a file that will be regenerated
 * wrongly one day without anyone noticing:
 *
 *  - `direct-play.mp4` — H.264 + AAC in MP4, which every target can play
 *    directly. This is the subject of the playback tests, so it is the one that
 *    has to be long enough to seek inside and short enough to be instant.
 *  - `alternate.webm` — VP9 + Opus in WebM. A second genuinely playable file,
 *    so a multi-file drop has something real to queue behind the first.
 *  - `undecodable.mkv` — MPEG-2 in Matroska. Chromium ships no MPEG-2 decoder
 *    and does not open Matroska, so this is the file that exercises the
 *    *failure* path: Luma must report that it cannot play this, with a retry
 *    button only if the reason is one worth retrying (§ 54).
 *  - the three subtitle files — a plain WebVTT, an SRT, and an ASS carrying a
 *    `Comment:` cue and a typesetting tag. These are the untrusted input of
 *    § 68, and the ASS one is deliberately styled so the overlay's "not two
 *    strings concatenated" claim has something to prove it with.
 *  - `playlist.m3u` — a playlist whose entries are local paths, so the web
 *    build's refusal has a real document to refuse.
 *  - `notes.txt` — not media of any kind, for the drop path that has to say so.
 *
 * ## The manifest
 *
 * `manifest.json` is written alongside the media and is what the tests read.
 * Names and durations live there rather than in the test file so that changing
 * a fixture cannot leave a test asserting yesterday's duration — the two are
 * generated together or not at all.
 *
 * ## Determinism
 *
 * Every encoder is given a fixed seed and no timestamp metadata, so two runs
 * produce identical bytes. `-fflags +bitexact` and `-map_metadata -1` strip the
 * encoder version string and the creation time, which are the two things that
 * would otherwise make every run differ.
 */

import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "fixtures", "generated");
const SUBS = join(OUT, "subtitles");

/**
 * FFmpeg's own chatter is not the point, and it prints a great deal of it.
 *
 * Failures still surface: `execFile` rejects with the captured stderr attached,
 * and the catch below prints it.
 */
const QUIET = ["-hide_banner", "-loglevel", "error", "-nostdin"];

/**
 * Flags that make the output reproducible.
 *
 * `-fflags +bitexact` stops the muxer writing its own version into the
 * container, and `-map_metadata -1` drops the creation timestamp. Without both,
 * two runs of this script produce files that differ in the header and a
 * checksum comparison between machines is meaningless.
 */
const REPRO = ["-fflags", "+bitexact", "-map_metadata", "-1"];

/**
 * One thread, because more than one is not reproducible.
 *
 * Both encoders here are multithreaded, and both partition the frame across
 * threads in a way that depends on how many threads there are and how the work
 * happened to divide. The result is the same *quality* and not the same
 * *bytes* — so a checksum comparison between two machines would fail while
 * looking, from every other angle, like it should have passed.
 */
const SINGLE_THREAD = ["-threads", "1"];

async function ffmpeg(args) {
  try {
    await run("ffmpeg", [...QUIET, "-y", ...args], { maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    process.stderr.write(`\nffmpeg ${args.join(" ")}\n\n${error.stderr ?? error.message}\n`);
    throw error;
  }
}

/** A test pattern plus a tone: visibly moving, audibly playing, cheap to encode. */
function source({ seconds, size, rate = 30 }) {
  return [
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
  ];
}

/**
 * The fixtures, in the order they are built.
 *
 * Each entry is a function rather than a table of arguments, because the three
 * containers need genuinely different flag sets — WebM has no `-movflags`, MP4
 * wants `faststart` — and a table that tried to hold all three would be a table
 * of exceptions with the exceptions being the interesting part.
 */
const FIXTURES = [
  {
    name: "direct-play.mp4",
    what: "H.264 + AAC in MP4 — direct play on every target",
    seconds: 6,
    async build(path) {
      await ffmpeg([
        ...source({ seconds: 6, size: "320x180" }),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-profile:v",
        "baseline",
        "-level",
        "3.0",
        "-g",
        "30",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-ac",
        "2",
        ...SINGLE_THREAD,
        ...REPRO,
        // `faststart` moves the index to the front of the file, which is what
        // lets a browser start playing before it has the whole thing. Without
        // it the fixture would not behave like a real web video.
        "-movflags",
        "+faststart",
        path,
      ]);
    },
  },
  {
    name: "alternate.webm",
    what: "VP9 + Opus in WebM — a second playable file, for the queue",
    seconds: 4,
    async build(path) {
      await ffmpeg([
        ...source({ seconds: 4, size: "240x136" }),
        "-c:v",
        "libvpx-vp9",
        "-deadline",
        "realtime",
        "-cpu-used",
        "8",
        "-crf",
        "40",
        "-b:v",
        "0",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "30",
        "-c:a",
        "libopus",
        "-b:a",
        "48k",
        "-ac",
        "2",
        // VP9's own threading divides each frame into rows claimed by whichever
        // thread gets there first, so `-threads 1` is not enough on its own.
        "-row-mt",
        "0",
        ...SINGLE_THREAD,
        ...REPRO,
        path,
      ]);
    },
  },
  {
    name: "undecodable.mkv",
    what: "MPEG-2 in Matroska — no target plays this directly",
    seconds: 2,
    async build(path) {
      await ffmpeg([
        ...source({ seconds: 2, size: "160x90", rate: 15 }),
        "-c:v",
        "mpeg2video",
        "-b:v",
        "300k",
        "-c:a",
        "mp2",
        "-b:a",
        "64k",
        ...REPRO,
        path,
      ]);
    },
  },
];

// --- Subtitles ------------------------------------------------------------
//
// Written rather than transcribed, because their *content* is the test. Each
// one carries something that has to survive or be removed on the way to the
// screen, and the comments beside each say which.

/**
 * A plain document, with one cue far enough in that it is not on screen at 0.
 *
 * The second cue's timing is load-bearing: a test that seeks to 4 s and finds
 * no subtitle is testing the scheduler as much as a test that finds one.
 */
const SAMPLE_VTT = `WEBVTT

00:00.500 --> 00:02.500
The first line.

00:03.500 --> 00:06.000
The second line, which is the one a seek lands on.
`;

/**
 * SRT, carrying inline markup that must arrive as *runs and not markup* (§ 68).
 *
 * `<i>` is legitimate emphasis the overlay should render as emphasis. The
 * `<script>` on the second cue is the hostile case: whatever the parser does
 * with it, the result must never be an element that executes, which is why the
 * assertion is on the rendered text rather than on the absence of a string.
 */
const SAMPLE_SRT = `1
00:00:00,500 --> 00:00:02,500
An <i>italic</i> word.

2
00:00:03,500 --> 00:00:06,000
<script>alert("xss")</script>plain text after
`;

/**
 * ASS, with styling and a comment cue.
 *
 * `Comment:` is the reason this file exists. In ASS, a `Comment:` line is a
 * cue the author wrote and explicitly did *not* want shown — a note to
 * themselves. An engine that renders it is wrong in a way no other fixture
 * would reveal, and it sits inside the window of a cue that *should* show so
 * the two are distinguishable in one screenshot.
 *
 * `{\\i1}` and `{\\c&H0000FF&}` are ASS override tags. They are typesetting,
 * not text, and must not reach the screen as literal characters.
 */
const SAMPLE_ASS = `[Script Info]
ScriptType: v4.00+
PlayResX: 384
PlayResY: 216
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.50,0:00:02.50,Default,,0,0,0,,{\\i1}Styled text{\\i0} in the primary layer.
Comment: 0,0:00:03.50,0:00:06.00,Default,,0,0,0,,This line is a comment and must never be drawn.
Dialogue: 0,0:00:03.50,0:00:06.00,Default,,0,0,0,,{\\c&H0000FF&}Coloured, and the tags are not text.
`;

/**
 * A playlist of local paths.
 *
 * Entries are absolute paths on a filesystem the browser was never granted, so
 * this is the document the web build's refusal is about. `#EXTINF` durations are
 * deliberately not round numbers — a parser that ignores them looks identical
 * to one that reads them otherwise.
 */
const PLAYLIST = `#EXTM3U
#EXTINF:6.0,Direct Play
/videos/direct-play.mp4
#EXTINF:4.0,Alternate
/videos/alternate.webm
`;

const NOT_MEDIA = `Luma fixtures
=============

This file exists so the drop path has something that is plainly not media.
It is text, its extension is .txt, and nothing in the application should
ever try to play it. If a test finds a player over this file, that is the
bug.
`;

const SUBTITLE_FILES = [
  { name: "sample.vtt", text: SAMPLE_VTT },
  { name: "sample.srt", text: SAMPLE_SRT },
  { name: "styled.ass", text: SAMPLE_ASS },
];

// --- Entry point ----------------------------------------------------------

async function main() {
  // Removed first, so a fixture that is dropped from the list above does not
  // survive in the directory for the tests to keep finding.
  await rm(OUT, { recursive: true, force: true });
  await mkdir(SUBS, { recursive: true });

  process.stdout.write(`fixtures → ${OUT}\n`);

  for (const fixture of FIXTURES) {
    const path = join(OUT, fixture.name);
    await fixture.build(path);
    process.stdout.write(`  ${fixture.name.padEnd(20)} ${fixture.what}\n`);
  }

  for (const file of SUBTITLE_FILES) {
    await writeFile(join(SUBS, file.name), file.text, "utf8");
  }
  await writeFile(join(OUT, "playlist.m3u"), PLAYLIST, "utf8");
  await writeFile(join(OUT, "notes.txt"), NOT_MEDIA, "utf8");
  process.stdout.write(`  ${"subtitles/".padEnd(20)} 3 subtitle files, 2 of them hostile\n`);

  const manifest = {
    /** Bumped when a fixture changes in a way a test would have to notice. */
    version: 1,
    media: FIXTURES.map((fixture) => ({
      name: fixture.name,
      what: fixture.what,
      seconds: fixture.seconds,
      /** Relative to the fixture root, always with forward slashes. */
      path: fixture.name,
    })),
    subtitles: SUBTITLE_FILES.map((file) => ({
      name: file.name,
      path: `subtitles/${file.name}`,
      /**
       * Cue text the tests assert on, quoted here so the assertions and the
       * documents cannot drift apart. These are the strings a person would look
       * for; `styled.ass`'s comment cue is listed separately under `absent`
       * because the assertion about it is that it never appears.
       */
      present: PRESENT[file.name] ?? [],
      absent: ABSENT[file.name] ?? [],
    })),
    playlist: { name: "playlist.m3u", path: "playlist.m3u" },
    notMedia: { name: "notes.txt", path: "notes.txt" },
  };

  await writeFile(join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  process.stdout.write(`  manifest.json\n`);
}

/**
 * Which strings each subtitle document should and should not put on screen.
 *
 * Held here rather than in the test so that a fixture and the claims made about
 * it are edited in one place. A test that hard-codes "The second line" is a test
 * that silently stops testing anything the day the fixture is reworded.
 */
const PRESENT = {
  "sample.vtt": ["The first line.", "The second line, which is the one a seek lands on."],
  "sample.srt": ["An", "italic", "word.", 'alert("xss")', "plain text after"],
  "styled.ass": ["Styled text", "in the primary layer.", "Coloured, and the tags are not text."],
};

const ABSENT = {
  // The whole reason `styled.ass` exists: an author's note that must not be
  // drawn, and override tags that are typesetting rather than dialogue.
  "styled.ass": ["This line is a comment", "{\\", "\\i1", "\\c&H0000FF&"],
  // The markup itself must not survive as markup. The *text* inside the script
  // tag does — it is inert once parsed into runs — but the tag must not.
  "sample.srt": ["<script>", "</script>", "<i>"],
  "sample.vtt": [],
};

await main();
