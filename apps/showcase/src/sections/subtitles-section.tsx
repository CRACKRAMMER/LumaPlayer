/**
 * The subtitle engine, on its own, and the two layers it feeds.
 *
 * This section renders `SubtitleOverlay` over a plain box — no player, no
 * controller, no media element. The overlay takes `cues` and a `currentTime` and
 * nothing else, which is what makes it renderable in a test, in a workbench, or
 * beside a `<video>` that is not a Luma player at all. A workbench that could
 * only show its subtitle layer inside a playing video would be demonstrating the
 * video.
 *
 * ## What is actually being demonstrated
 *
 * The brief's rule is that the two subtitle tracks cannot be one concatenated
 * string, and the specimen below is the argument: the same two documents are
 * shown with the layers deliberately pulled apart — the primary enlarged and
 * moved up, the secondary pushed down and delayed — and each keeps its own
 * position, size and timing while the other changes. Two strings in one `<p>`
 * cannot do that, and neither can a style with an override layered on top of it.
 *
 * ## The security model, made visible
 *
 * The cues on screen were produced by `parseSubtitle`, which decodes, bounds,
 * parses and *sanitises* — turning markup into a structured run tree. Nothing in
 * this section, and nothing in `@luma/subtitles` or `@luma/media-ui`, hands
 * subtitle text to `innerHTML`. The sample files below carry `<b>`, `<c.class>`,
 * `{\i1}` and an escaped `<click>` precisely so that the rendering can be seen
 * to be a tree of elements rather than a string that was injected.
 */

import { useEffect, useState } from "react";

import type { Cue, SubtitleSegment } from "@luma/subtitles";
import { decodeSubtitleBytes, parseSubtitle } from "@luma/subtitles";
import {
  DEFAULT_SUBTITLE_LAYER_SETTINGS,
  SubtitleLayerControls,
  SubtitleOverlay,
  subtitleTrackOptions,
} from "@luma/media-ui";
import type { DualSubtitleSettings, SubtitleLayerId } from "@luma/media-ui";
import { Button } from "@luma/ui";

import { Section, Specimen } from "../components/specimen";
import { DEMO } from "../lib/demo-player";

/**
 * A WebVTT file with typesetting in it.
 *
 * Deliberately awkward in two ways: a `<b>` and a `<c.class>` that a naive
 * renderer would pass straight to `innerHTML`, and an escaped angle bracket that
 * is *not* markup and has to survive as text.
 */
const SAMPLE_VTT = `WEBVTT
Kind: captions
Language: en

NOTE This is a comment, and it is not dialogue.

1
00:00:01.000 --> 00:00:06.500
The tape was in the <b>basement</b> the whole time.

2
00:00:06.500 --> 00:00:12.000
<c.yellow>Nobody had touched it since 1994.</c>

3
00:00:12.000 --> 00:00:18.000
It still ran. &lt;click&gt; That is the part I cannot explain.

4
00:00:18.000 --> 00:00:24.000
<i>What did you expect?</i>

5
00:00:24.000 --> 00:00:31.000
Something that had the decency to stop.
`;

/**
 * An ASS file with two styles, an override tag and a comment line.
 *
 * `Comment:` lines are part of what the file says but are not dialogue, so
 * whether they appear is the caller's decision (`includeComments`) rather than
 * the parser's — a parser that dropped them would be discarding the file, and
 * one that always showed them would be putting stage directions on screen.
 */
const SAMPLE_ASS = `[Script Info]
Title: Showcase
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Alignment, MarginV
Style: Default,Inter,42,&H00FFFFFF,&H00000000,2,60
Style: Note,Inter,28,&H0080D0FF,&H00000000,8,320

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:02.00,0:00:07.00,Default,,0,0,0,,Subtitle engine, standalone.
Dialogue: 0,0:00:07.00,0:00:12.50,Default,,0,0,0,,{\\i1}Two layers, placed independently.{\\i0}
Dialogue: 0,0:00:12.50,0:00:18.00,Default,,0,0,0,,Size, position and delay are each their own.
Comment: 0,0:00:18.00,0:00:24.00,Note,,0,0,0,,This line is a comment, not dialogue.
Dialogue: 0,0:00:24.00,0:00:31.00,Default,,0,0,0,,Which is why one string cannot hold them.
`;

interface Loaded {
  readonly cues: readonly Cue[];
  readonly format: string;
  readonly warnings: number;
  readonly notes: number;
}

function parse(text: string, filename: string): Loaded {
  // Bytes rather than a string, because a file *is* bytes: the decoder is where
  // a legacy encoding is sniffed, and skipping it here would make this specimen
  // easier than the path an application actually takes.
  const decoded = decodeSubtitleBytes(new TextEncoder().encode(text), filename);
  const result = parseSubtitle(decoded.text, { filename });
  if (!result.ok) throw new Error(`${filename}: ${result.error.message}`);

  const document = result.value.document;
  return {
    cues: document.cues,
    format: result.value.format,
    warnings: document.warnings.length,
    notes: document.notes.length,
  };
}

/**
 * Parsed once, at module scope.
 *
 * Both files are constants and both parsers are pure, so doing this per render
 * would re-parse sixty lines of text several times a second while the playhead
 * moves — and the result would look like a slow workbench rather than a
 * misplaced call.
 */
const PRIMARY = parse(SAMPLE_VTT, "english.vtt");
const SECONDARY = parse(SAMPLE_ASS, "japanese.ass");

/** The tracks the demo engine reports, as menu rows. */
const TRACK_OPTIONS = subtitleTrackOptions(DEMO.tracks);

/** Where the playhead is when the section first renders: inside cue 1. */
const START_SECONDS = 3;
const END_SECONDS = 31;
const TICK_SECONDS = 0.25;

export function SubtitlesSection() {
  const [time, setTime] = useState(START_SECONDS);
  const [playing, setPlaying] = useState(false);
  const [includeComments, setIncludeComments] = useState(false);
  const [primaryTrack, setPrimaryTrack] = useState<string | null>("s0");
  const [secondaryTrack, setSecondaryTrack] = useState<string | null>("s1");
  const [settings, setSettings] = useState<DualSubtitleSettings>({
    // The primary is pulled off the file's own typesetting on purpose — a larger
    // size and a nudge upward, both in percent of the picture's height — so the
    // two layers are visibly different objects rather than one document drawn
    // twice. The secondary keeps the defaults, which already sit it higher and
    // smaller, and adds a delay on top.
    primary: {
      ...DEFAULT_SUBTITLE_LAYER_SETTINGS.primary,
      fontSize: 6,
      position: { verticalOffset: 5 },
    },
    secondary: { ...DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary, enabled: true, delayMs: 400 },
  });

  // A playhead of our own: no engine, no controller, no element. The overlay
  // cannot tell the difference, which is the entire claim being made here.
  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setInterval(() => {
      setTime((current) => (current >= END_SECONDS ? START_SECONDS : current + TICK_SECONDS));
    }, TICK_SECONDS * 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [playing]);

  const setLayer = (side: SubtitleLayerId, next: DualSubtitleSettings[SubtitleLayerId]): void => {
    setSettings((current) => ({ ...current, [side]: next }));
  };

  return (
    <Section
      title="Subtitles"
      summary="A standalone engine and two layers that are independent by construction. Parsing, sanitising, styling and timeline lookup live in @luma/subtitles with no React and no DOM; the overlay is a pure function of cues and a clock."
    >
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <Specimen
          label="Two layers, over a box"
          note="The surface is a div. There is no video, no engine and no controller in this specimen — only cues and a number."
          block
        >
          <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
            <SubtitleOverlay
              cues={{ primary: PRIMARY.cues, secondary: SECONDARY.cues }}
              settings={settings}
              currentTime={time}
              includeComments={includeComments}
            />
            <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between p-3 font-mono text-xs text-white/60">
              <span>
                {PRIMARY.format} → primary · {SECONDARY.format} → secondary
              </span>
              <span>{time.toFixed(2)}s</span>
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-3">
            <Button variant="secondary" onClick={() => setPlaying((current) => !current)}>
              {playing ? "Pause" : "Play"}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setPlaying(false);
                setTime(START_SECONDS);
              }}
            >
              Rewind
            </Button>
            <label className="flex items-center gap-2 text-xs text-text-muted">
              <input
                type="range"
                min={0}
                max={END_SECONDS}
                step={0.1}
                value={time}
                onChange={(event) => {
                  setPlaying(false);
                  setTime(Number(event.target.value));
                }}
                className="w-48"
                aria-label="Playhead, in seconds"
              />
              Scrub
            </label>
          </div>
        </Specimen>

        <div className="flex flex-col gap-4">
          <Specimen
            label="Primary layer"
            note="A track, a size and an offset — all of them this layer's alone."
            block
          >
            <SubtitleLayerControls
              side="primary"
              settings={settings.primary}
              onChange={(next) => setLayer("primary", next)}
              tracks={TRACK_OPTIONS}
              trackId={primaryTrack}
              onSelectTrack={setPrimaryTrack}
              idPrefix="showcase-primary"
            />
          </Specimen>

          <Specimen
            label="Secondary layer"
            note="Delayed 400ms and on its own track. Changing anything here leaves the primary untouched — which is the difference between two layers and one concatenated string."
            block
          >
            <SubtitleLayerControls
              side="secondary"
              settings={settings.secondary}
              onChange={(next) => setLayer("secondary", next)}
              tracks={TRACK_OPTIONS}
              trackId={secondaryTrack}
              onSelectTrack={setSecondaryTrack}
              idPrefix="showcase-secondary"
            />
          </Specimen>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Specimen
          label="What the sanitiser did"
          note="Each cue is a tree of runs, not a string. This is the whole defence against a malicious subtitle file: there is no code path through which its markup reaches innerHTML."
          block
        >
          <div className="w-full overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-text-muted">
                <tr>
                  <th className="py-2 pr-4 font-medium">start</th>
                  <th className="py-2 pr-4 font-medium">end</th>
                  <th className="py-2 pr-4 font-medium">runs</th>
                  <th className="py-2 font-medium">rendered as</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {PRIMARY.cues.map((cue) => (
                  <tr key={cue.id} className="border-t border-border align-top">
                    <td className="py-2 pr-4">{cue.start.toFixed(1)}</td>
                    <td className="py-2 pr-4">{cue.end.toFixed(1)}</td>
                    <td className="py-2 pr-4">{describeSegments(cue.segments)}</td>
                    <td className="py-2 text-text-muted">{cue.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Specimen>

        <Specimen label="Parse details" block>
          <div className="flex w-full flex-col gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={includeComments}
                onChange={(event) => setIncludeComments(event.target.checked)}
              />
              Show ASS <code className="font-mono text-xs">Comment:</code> lines
            </label>

            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <dt className="text-text-muted">primary</dt>
              <dd className="font-mono">
                {PRIMARY.format} · {PRIMARY.cues.length} cues · {PRIMARY.notes} notes ·{" "}
                {PRIMARY.warnings} warnings
              </dd>
              <dt className="text-text-muted">secondary</dt>
              <dd className="font-mono">
                {SECONDARY.format} · {SECONDARY.cues.length} cues · {SECONDARY.notes} notes ·{" "}
                {SECONDARY.warnings} warnings
              </dd>
              <dt className="text-text-muted">comment cues</dt>
              <dd className="font-mono">
                {SECONDARY.cues.filter((cue) => cue.isComment).length}
              </dd>
            </dl>

            <div className="flex flex-col gap-1">
              <span className="text-xs text-text-muted">
                The raw file, which nothing ever renders
              </span>
              <pre className="max-h-40 overflow-auto rounded-md border border-border bg-background p-3 font-mono text-[11px] whitespace-pre-wrap">
                {SAMPLE_VTT.split("\n").slice(3, 11).join("\n")}
              </pre>
            </div>
          </div>
        </Specimen>
      </div>
    </Section>
  );
}

/** The run types a cue decomposed into, in order and without duplicates. */
function describeSegments(segments: readonly SubtitleSegment[]): string {
  return [...new Set(segments.map((segment) => segment.type))].join(" › ");
}
