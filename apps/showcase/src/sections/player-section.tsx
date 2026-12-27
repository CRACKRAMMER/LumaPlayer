/**
 * The player, every state it has, and no media whatsoever.
 *
 * This is the section that makes the whole workbench worth having. `PlayerRoot`
 * and everything under it talk to a `PlayerController`; the controller talks to
 * an `Engine`; `FakeEngine` is an engine. So the chrome — the transport, the
 * timeline, the menus, the failure panel, the keyboard, the idle hiding — can be
 * put in front of a person in every state it is capable of, on demand, without a
 * file, a codec, a decoder or a platform.
 *
 * ## What is not being demonstrated, stated plainly
 *
 * There is no `<video>` here, because `FakeEngine` does not own an element: it
 * reports what an element would, and the viewport draws its overlays over an
 * empty box. That means this section proves the *controller-to-UI* half of the
 * player and nothing about decoding. The picture you see when a real file plays
 * comes from `WebPlaybackEngine`, which is exercised by the player's own tests
 * and by running the app. A workbench that pretended otherwise would be the most
 * expensive kind of lie: one that looks like a passing test.
 *
 * ## Why the readout is here at all
 *
 * Because the interesting part of most of these states is invisible. "Buffering"
 * and "seeking" look nearly identical on screen — a spinner and a timeline that
 * is not moving — and the difference between them is the difference between
 * waiting and having asked for something. The table underneath the player prints
 * the state machine's own vocabulary, so a person clicking the buttons below can
 * see which of the two they are in.
 */

import { useEffect, useState } from "react";

import type { SupportLevel } from "@luma/media-core";
import type { PlayerSnapshot } from "@luma/player-core";
import {
  AudioTrackMenu,
  ChapterMenu,
  PlaybackRateMenu,
  PlayerRoot,
  QualityMenu,
  playbackRateOptions,
  useCurrentTime,
} from "@luma/media-ui";
import { Button } from "@luma/ui";

import { Section, Specimen } from "../components/specimen";
import { DEMO, demoPlayer } from "../lib/demo-player";

/**
 * The workbench's player, built once at module scope.
 *
 * Not in a hook and not in an effect: the reasoning is in `lib/demo-player.ts`,
 * and it comes down to `StrictMode` mounting an effect twice. The section reads
 * this the way an application would read a controller it had built — by holding
 * it.
 */
const player = demoPlayer();

/**
 * The rate ladder, asked of the package rather than written out here.
 *
 * `playbackRateOptions` is exported so that an application which stores a chosen
 * rate can label it the way the menu does — which is also why this section reads
 * it instead of retyping the list. A hand-copied ladder is a ladder that drifts.
 */
const RATES = playbackRateOptions();

export function PlayerSection() {
  const snapshot = useDemoSnapshot();

  return (
    <Section
      title="Player"
      summary="The real player chrome, driven by a fake engine. Every state the state machine has — buffering, seeking, ended, retrying, the two kinds of failure — is one button away, and none of them requires a file that decodes."
    >
      <Specimen
        label="The player"
        note="The same PlayerRoot the applications render. Give it focus and the keyboard works: space, the arrows, J/K/L, M, F. It declines any key pressed in a text field."
        block
      >
        <PlayerRoot
          className="aspect-video w-full rounded-lg"
          controller={player.controller}
          chapters={DEMO.chapters}
          label="Showcase player"
          showVolume
          onRetry={() => {
            void player.reload().catch(() => {});
          }}
          overlay={<ChapterCard />}
        />
      </Specimen>

      <Specimen
        label="Drive the engine"
        note="Each button pushes one event into the same FakeEngine the player above is reading. Nothing here is a screenshot: the state is real, and it is the state machine's."
        block
      >
        <div className="flex flex-wrap gap-2">
          {player.actions.map((action) => (
            <Button
              key={action.label}
              variant="secondary"
              size="sm"
              title={action.effect}
              onClick={() => {
                action.run();
              }}
            >
              {action.label}
            </Button>
          ))}
          <Button
            size="sm"
            onClick={() => {
              void player.reload().catch(() => {});
            }}
          >
            Reload
          </Button>
        </div>
        <ul className="flex w-full flex-col gap-1 text-xs text-text-muted">
          {player.actions.map((action) => (
            <li key={action.label}>
              <span className="font-mono text-text">{action.label}</span> → {action.effect}
            </li>
          ))}
        </ul>
      </Specimen>

      <div className="grid gap-4 lg:grid-cols-2">
        <Specimen
          label="What the controller says"
          note="The state machine's own fields, not the DOM's. A component that needs one of these reads it through a hook; this table is the whole snapshot, printed."
          block
        >
          <Readout snapshot={snapshot} />
        </Specimen>

        <Specimen
          label="Menus"
          note="Four menus that are pure functions of props — they read no context, so they can be placed anywhere, including outside a player. Selecting here goes through the controller, which is why the readout beside them moves."
          block
        >
          <div className="flex w-full flex-wrap items-start gap-3">
            <AudioTrackMenu
              tracks={snapshot.tracks}
              value={snapshot.audioTrackId}
              onValueChange={(id) => {
                void player.controller.selectAudioTrack(id).catch(() => {});
              }}
            />
            <QualityMenu
              qualities={snapshot.qualities}
              value={null}
              onValueChange={(id) => {
                void player.controller.selectQuality(id).catch(() => {});
              }}
            />
            <PlaybackRateMenu
              rate={snapshot.rate}
              onRateChange={(rate) => {
                void player.controller.setRate(rate).catch(() => {});
              }}
            />
            <ChapterMenu
              chapters={DEMO.chapters}
              position={positionOf(snapshot)}
              onSeek={(seconds) => {
                void player.controller.seek(seconds).catch(() => {});
              }}
            />
          </div>
          <p className="w-full text-xs text-text-muted">
            {String(RATES.length)} rates, from {RATES[0]?.label ?? "—"} to{" "}
            {RATES.at(-1)?.label ?? "—"}, against the engine&apos;s own range of{" "}
            {String(snapshot.capabilities.rateRange.min)}×–
            {String(snapshot.capabilities.rateRange.max)}×. A rate outside the ladder is still
            applied — the engine clamps it — it simply has no row of its own.
          </p>
        </Specimen>
      </div>
    </Section>
  );
}

/**
 * The whole snapshot, on every event the controller emits.
 *
 * The widest subscription there is, and deliberately so: a product component
 * that did this would re-render on every `timeupdate` and should use one of the
 * narrow hooks instead. A workbench wants the opposite property — it is the
 * place where "what does the controller say right now" should always be true,
 * and no field of the snapshot should be a render behind.
 *
 * A snapshot object is built fresh by `getSnapshot`, so this cannot be a
 * `useSyncExternalStore` over that method: the store would compare two different
 * objects, see a change, and re-render forever. Holding it in state is the
 * version of this that terminates.
 */
function useDemoSnapshot(): PlayerSnapshot {
  const controller = player.controller;
  const [snapshot, setSnapshot] = useState(() => controller.getSnapshot());

  useEffect(
    () => controller.subscribe(() => setSnapshot(controller.getSnapshot())),
    [controller],
  );

  return snapshot;
}

/** Where the playhead is, or `0` before there is one. */
function positionOf(snapshot: PlayerSnapshot): number {
  return "position" in snapshot.state ? snapshot.state.position : 0;
}

/** Length in seconds, or `undefined` when nothing is loaded. */
function durationOf(snapshot: PlayerSnapshot): number | undefined {
  return "duration" in snapshot.state ? snapshot.state.duration : undefined;
}

const formatClock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return `${String(minutes)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * The current chapter, as a card over the picture.
 *
 * Handed to `PlayerRoot` through its `overlay` prop to make one point that is
 * easy to miss in the API: the overlay is a slot, not a subtitle layer. Whatever
 * an application wants above the picture — a title card, a menu, a debug HUD —
 * goes there, and the viewport does not have an opinion about it.
 */
function ChapterCard() {
  const position = useCurrentTime(player.controller);
  const chapter = DEMO.chapters.find(
    (candidate) => position >= candidate.startTime && position < candidate.endTime,
  );

  if (chapter === undefined) return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-16 flex justify-center p-4">
      <span className="rounded-full bg-black/70 px-3 py-1 text-xs text-white">
        {String(chapter.index + 1)}. {chapter.title}
      </span>
    </div>
  );
}

function Readout({ snapshot }: { readonly snapshot: PlayerSnapshot }) {
  const position = positionOf(snapshot);
  const duration = durationOf(snapshot);
  const buffered = snapshot.buffered.at(-1);

  const rows: readonly (readonly [string, string])[] = [
    ["state", snapshot.state.status],
    ["position", `${position.toFixed(2)}s (${formatClock(position)})`],
    [
      "duration",
      duration === undefined ? "—" : `${duration.toFixed(0)}s (${formatClock(duration)})`,
    ],
    ["rate", `${String(snapshot.rate)}×`],
    ["volume", `${String(Math.round(snapshot.volume * 100))}%${snapshot.muted ? ", muted" : ""}`],
    ["audio track", snapshot.audioTrackId ?? "engine's choice"],
    [
      "subtitles",
      `primary ${snapshot.subtitles.primary ?? "off"} · secondary ${snapshot.subtitles.secondary ?? "off"}`,
    ],
    ["qualities", snapshot.qualities.map((quality) => quality.label ?? quality.id).join(", ") || "—"],
    [
      "buffered",
      buffered === undefined
        ? "—"
        : `${buffered.start.toFixed(1)}–${buffered.end.toFixed(1)}s of ${String(snapshot.buffered.length)} range(s)`,
    ],
    ["queue", `${String(snapshot.queue.entries.length)} entry(s), at ${String(snapshot.index)}`],
    ["capabilities", capabilitySummary(snapshot)],
  ];

  return (
    <dl className="grid w-full grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
      {rows.map(([term, description]) => (
        <div key={term} className="col-span-2 grid grid-cols-subgrid">
          <dt className="text-text-muted">{term}</dt>
          <dd className="font-mono break-all">{description}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * What the engine claims it can do, as one line.
 *
 * Worth a row of its own because it is the reason a control is *absent* rather
 * than disabled: a capability the engine does not have is not an affordance that
 * failed, it is an affordance that does not exist, and the chrome is built by
 * asking rather than by assuming. `"unknown"` is printed as-is because it is a
 * real answer — a browser does not say whether its decoder can step frames
 * accurately, and a UI that flattened that to `false` would be inventing a fact.
 */
function capabilitySummary(snapshot: PlayerSnapshot): string {
  const { capabilities } = snapshot;
  const levels: readonly (readonly [string, SupportLevel])[] = [
    ["frameStep", capabilities.frameStep],
    ["frameAccurate", capabilities.frameAccurate],
    ["screenshot", capabilities.screenshot],
    ["fullscreen", capabilities.fullscreen],
    ["pip", capabilities.pictureInPicture],
    ["audio", capabilities.audioTrackSelection],
    ["subtitles", capabilities.subtitleTrackSelection],
    ["quality", capabilities.qualitySelection],
    ["localFile", capabilities.localFileAccess],
  ];
  return `${capabilities.id} · ${levels.map(([name, level]) => `${name}:${level}`).join(" · ")}`;
}
