import { MediaError } from "@luma/media-core";
import { describe, expect, it } from "vitest";
import {
  type PlaybackEvent,
  type PlaybackState,
  type PlaybackStatus,
  IDLE_PLAYBACK,
  LIVE_DURATION,
  PLAYBACK_STATUSES,
  canSeek,
  describePlayback,
  isActive,
  isLive,
  isLoaded,
  isPlaying,
  playbackDuration,
  playbackPosition,
  playbackFraction,
  reducePlayback,
} from ".";

const source = {
  kind: "url",
  id: "s1",
  name: "film.mp4",
  origin: "url",
  url: "https://example.com/f.mp4",
  scheme: "https",
} as never;

/** Drive the machine through a list of events, returning the final transition. */
function run(
  start: PlaybackState,
  ...events: readonly PlaybackEvent[]
): ReturnType<typeof reducePlayback> {
  let transition = { state: start, outcome: "ignored", reason: "initial" } as ReturnType<
    typeof reducePlayback
  >;
  for (const event of events) {
    transition = reducePlayback(transition.state, event);
    // A rejected event in a test almost always means the fixture is wrong, and
    // silently carrying on would assert against a state we never reached.
    if (transition.outcome === "rejected") {
      throw new Error(`unexpected rejection: ${event.type} → ${transition.reason}`);
    }
  }
  return transition;
}

/** A loaded, playing player at 10s of a 100s file. */
const playing: PlaybackState = { status: "playing", duration: 100, position: 10 };
const paused: PlaybackState = { status: "paused", duration: 100, position: 10 };
const ready: PlaybackState = { status: "ready", duration: 100, position: 0 };

describe("shape of the state union", () => {
  it("names exactly the nine states the brief specifies", () => {
    expect([...PLAYBACK_STATUSES].sort()).toEqual(
      [
        "buffering",
        "ended",
        "error",
        "idle",
        "loading",
        "paused",
        "playing",
        "ready",
        "seeking",
      ].sort(),
    );
  });

  it("gives idle no duration at all, rather than a zero", () => {
    // A `duration: 0` on idle is what lets a UI draw "0:00 / 0:00" before
    // anything is loaded, and what makes `position / duration` a NaN.
    expect(IDLE_PLAYBACK).not.toHaveProperty("duration");
    expect(playbackDuration(IDLE_PLAYBACK)).toBeUndefined();
    expect(playbackFraction(IDLE_PLAYBACK)).toBeUndefined();
  });

  it("has no state in which an error and a position coexist", () => {
    // The error state deliberately drops position: keeping it would mean the
    // timeline could keep drawing a position for media that failed to open.
    const failed = reducePlayback(playing, {
      type: "error",
      error: new MediaError("decode", "bad"),
    });

    expect(failed.state.status).toBe("error");
    expect(failed.state).not.toHaveProperty("position");
  });
});

describe("loading", () => {
  it("loads from idle and reports ready with the duration", () => {
    const loading = reducePlayback(IDLE_PLAYBACK, { type: "load", source });
    expect(loading.state).toMatchObject({ status: "loading", position: 0 });

    const loaded = reducePlayback(loading.state, { type: "loaded", duration: 100 });
    expect(loaded.state).toMatchObject({ status: "ready", duration: 100, position: 0 });
  });

  it("allows loading a new source over an existing one", () => {
    // Opening something else is the most natural response to a failure, and
    // the queue does it on every track change.
    const next = reducePlayback(playing, { type: "load", source });
    expect(next.outcome).toBe("applied");
    expect(next.state.status).toBe("loading");
  });

  it("rejects a load report that never started", () => {
    const result = reducePlayback(playing, { type: "loaded", duration: 100 });
    expect(result.outcome).toBe("rejected");
    expect(result.reason).toBe("loaded-without-load");
    expect(result.state).toBe(playing);
  });

  it("treats an unknown duration as live, not as zero", () => {
    // A live stream reports Infinity, and a stream still opening reports NaN or
    // 0. All three mean "no end to seek towards"; none means "empty file".
    for (const reported of [Number.POSITIVE_INFINITY, Number.NaN, 0, -1]) {
      const state = run(
        IDLE_PLAYBACK,
        { type: "load", source },
        { type: "loaded", duration: reported },
      ).state;
      expect(state).toMatchObject({ status: "ready", duration: LIVE_DURATION });
      expect(isLive(state)).toBe(true);
    }
  });
  it("updates duration from live/unknown to finite and clamps position and target", () => {
    const unknownDur = run(
      IDLE_PLAYBACK,
      { type: "load", source },
      { type: "loaded", duration: 0 },
    ).state;
    expect(isLive(unknownDur)).toBe(true);
    expect(canSeek(unknownDur)).toBe(false);

    const resolved = reducePlayback(unknownDur, { type: "duration", duration: 180 });
    expect(resolved.outcome).toBe("applied");
    expect(resolved.state).toMatchObject({ status: "ready", duration: 180, position: 0 });
    expect(isLive(resolved.state)).toBe(false);
    expect(canSeek(resolved.state)).toBe(true);

    const seeking = reducePlayback(
      { status: "seeking", duration: 200, position: 150, target: 190, resumeTo: "playing" },
      { type: "duration", duration: 120 },
    );
    expect(seeking.state).toMatchObject({
      status: "seeking",
      duration: 120,
      position: 120,
      target: 120,
    });
  });

  it("respects resumeTo for isActive during seeking and buffering", () => {
    expect(isActive({ status: "seeking", duration: 100, position: 10, target: 50, resumeTo: "playing" })).toBe(true);
    expect(isActive({ status: "seeking", duration: 100, position: 10, target: 50, resumeTo: "paused" })).toBe(false);
    expect(isActive({ status: "buffering", duration: 100, position: 10, resumeTo: "playing" })).toBe(true);
    expect(isActive({ status: "buffering", duration: 100, position: 10, resumeTo: "paused" })).toBe(false);
  });
});

describe("play and pause", () => {
  it("refuses to play with nothing loaded", () => {
    const result = reducePlayback(IDLE_PLAYBACK, { type: "play" });
    expect(result.outcome).toBe("rejected");
    expect(result.reason).toBe("play-without-source");
  });

  it("refuses to play while still loading", () => {
    const loading = reducePlayback(IDLE_PLAYBACK, { type: "load", source }).state;
    expect(reducePlayback(loading, { type: "play" }).reason).toBe("play-while-loading");
  });

  it("treats play while already playing as a no-op, not an error", () => {
    // Double-clicking play is not a bug in the caller.
    const result = reducePlayback(playing, { type: "play" });
    expect(result.outcome).toBe("ignored");
    expect(result.reason).toBe("already-playing");
    expect(result.state).toBe(playing);
  });

  it("restarts from the beginning when play follows the end", () => {
    // The universal behaviour of every transport control.
    const ended = run(playing, { type: "ended" }).state;
    const replayed = reducePlayback(ended, { type: "play" });

    expect(replayed.state).toMatchObject({ status: "playing", position: 0 });
  });

  it("accepts a paused report from the engine while we believe we are playing", () => {
    // An autoplay refusal arrives exactly this way, and the engine is right.
    const result = reducePlayback(playing, { type: "paused" });
    expect(result.outcome).toBe("applied");
    expect(result.state.status).toBe("paused");
  });

  it("moves ready to playing without waiting for the engine to confirm", () => {
    const result = reducePlayback(ready, { type: "play" });
    expect(result.state.status).toBe("playing");
  });

  it("refuses to pause once the media has failed", () => {
    const failed = run(playing, { type: "error", error: new MediaError("network", "x") }).state;
    expect(reducePlayback(failed, { type: "pause" }).reason).toBe("pause-after-error");
  });
});

describe("seeking", () => {
  it("records a target and remembers to resume playing", () => {
    const seeking = reducePlayback(playing, { type: "seek", to: 50 });

    expect(seeking.state).toMatchObject({
      status: "seeking",
      target: 50,
      position: 10,
      resumeTo: "playing",
    });
  });

  it("resumes to paused when the seek began while paused", () => {
    const seeking = reducePlayback(paused, { type: "seek", to: 50 });
    expect(seeking.state).toMatchObject({ status: "seeking", resumeTo: "paused" });

    const done = reducePlayback(seeking.state, { type: "seeked", at: 50 });
    expect(done.state).toMatchObject({ status: "paused", position: 50 });
  });

  it("lets a later seek win while one is already in flight", () => {
    // Dragging a scrubber generates dozens of these; the last one is the answer.
    const state = run(
      playing,
      { type: "seek", to: 30 },
      { type: "seek", to: 70 },
      { type: "seek", to: 55 },
    ).state;

    expect(state).toMatchObject({ status: "seeking", target: 55 });
  });

  it("clamps a target past the end rather than overshooting", () => {
    expect(reducePlayback(playing, { type: "seek", to: 500 }).state).toMatchObject({ target: 100 });
    expect(reducePlayback(playing, { type: "seek", to: -5 }).state).toMatchObject({ target: 0 });
  });

  it("refuses to seek a live stream", () => {
    const live = { status: "playing", duration: LIVE_DURATION, position: 30 } as const;
    expect(reducePlayback(live, { type: "seek", to: 10 }).reason).toBe("seek-on-live");
    expect(canSeek(live)).toBe(false);
  });

  it("refuses to seek before anything is loaded", () => {
    expect(reducePlayback(IDLE_PLAYBACK, { type: "seek", to: 10 }).reason).toBe(
      "seek-without-source",
    );
  });

  it("resumes playback when seeking backwards out of the ended state", () => {
    // Dragging the scrubber back from the end unambiguously means "play here".
    const ended = run(playing, { type: "ended" }).state;
    const result = reducePlayback(ended, { type: "seek", to: 20 });

    expect(result.state).toMatchObject({ status: "playing", position: 20 });
  });

  it("does not snap back to the pre-seek position when the engine reports playing", () => {
    // The element keeps reporting the old currentTime until a seek lands.
    // Accepting it would look like the seek was cancelled.
    const seeking = reducePlayback(playing, { type: "seek", to: 80 }).state;
    const reported = reducePlayback(seeking, { type: "playing" });

    expect(reported.state).toMatchObject({ status: "playing", position: 80 });
  });

  it("keeps showing the target when paused mid-seek", () => {
    const seeking = reducePlayback(playing, { type: "seek", to: 80 }).state;
    const stopped = reducePlayback(seeking, { type: "pause" });

    expect(stopped.state).toMatchObject({ status: "seeking", resumeTo: "paused", position: 80 });
  });

  it("ignores time updates while a seek is in flight", () => {
    // These are the stale pre-seek positions the element emits during the seek.
    const seeking = reducePlayback(playing, { type: "seek", to: 80 }).state;
    const result = reducePlayback(seeking, { type: "time", position: 12 });

    expect(result.outcome).toBe("ignored");
    expect(result.state).toBe(seeking);
  });

  it("applies an unrequested seeked rather than rejecting it", () => {
    const result = reducePlayback(playing, { type: "seeked", at: 42 });

    expect(result.outcome).toBe("applied");
    expect(result.state).toMatchObject({ status: "playing", position: 42 });
  });

  it("falls back to the seek target when the element reports a NaN position", () => {
    const seeking = reducePlayback(playing, { type: "seek", to: 80 }).state;
    const settled = reducePlayback(seeking, { type: "seeked", at: Number.NaN });

    expect(settled.state).toMatchObject({ status: "playing", position: 80 });
  });
});

describe("buffering", () => {
  it("remembers it was playing, and resumes when the buffer fills", () => {
    const stalled = reducePlayback(playing, { type: "buffering" });
    expect(stalled.state).toMatchObject({ status: "buffering", resumeTo: "playing" });

    expect(reducePlayback(stalled.state, { type: "buffered" }).state.status).toBe("playing");
  });

  it("does not start playing again when a paused video stalls and recovers", () => {
    // This is the failure the `resumeTo` field exists to prevent: a stall must
    // never be the thing that starts playback the user did not ask for.
    const stalled = reducePlayback(paused, { type: "buffering" });
    expect(stalled.state).toMatchObject({ status: "buffering", resumeTo: "paused" });

    expect(reducePlayback(stalled.state, { type: "buffered" }).state.status).toBe("paused");
  });

  it("keeps the user's pause when they pause while stalled", () => {
    const stalled = reducePlayback(playing, { type: "buffering" }).state;
    const stopped = reducePlayback(stalled, { type: "pause" });

    expect(stopped.state.status).toBe("paused");
    // And filling the buffer afterwards must not resurrect playback.
    const filled = reducePlayback(stopped.state, { type: "buffered" });
    expect(filled.state.status).toBe("paused");
    expect(filled.outcome).toBe("ignored");
  });

  it("refuses to enter buffering while seeking", () => {
    // The seek is still what the user is waiting for, and `seeking` is what
    // holds the target. Folding this into `buffering` would lose it.
    const seeking = reducePlayback(playing, { type: "seek", to: 80 }).state;
    const result = reducePlayback(seeking, { type: "buffering" });

    expect(result.outcome).toBe("ignored");
    expect(result.reason).toBe("buffering-during-seek");
    expect(result.state).toBe(seeking);
  });

  it("refuses to enter buffering from a state that is not playing or paused", () => {
    expect(reducePlayback(ready, { type: "buffering" }).reason).toBe("buffering-not-playing");
    expect(reducePlayback(IDLE_PLAYBACK, { type: "buffering" }).reason).toBe(
      "buffering-without-source",
    );
  });

  it("counts as active, because the transport button should still read pause", () => {
    const stalled = reducePlayback(playing, { type: "buffering" }).state;

    expect(isActive(stalled)).toBe(true);
    expect(isPlaying(stalled)).toBe(false);
  });
});

describe("time updates", () => {
  it("moves the position", () => {
    const result = reducePlayback(playing, { type: "time", position: 25 });
    expect(result.state).toMatchObject({ position: 25 });
  });

  it("reports an unchanged position as ignored rather than applied", () => {
    // `timeupdate` fires about four times a second whether or not the clock
    // moved, and an "applied" that changed nothing would churn every subscriber.
    const result = reducePlayback(playing, { type: "time", position: 10 });

    expect(result.outcome).toBe("ignored");
    expect(result.state).toBe(playing);
  });

  it("never lets a NaN or negative position into the state", () => {
    // NaN spreads: every later comparison is false, so the scrubber stops
    // moving and a `position >= duration` completion check never fires.
    expect(reducePlayback(playing, { type: "time", position: Number.NaN }).state).toMatchObject({
      position: 10,
    });
    expect(reducePlayback(playing, { type: "time", position: -20 }).state).toMatchObject({
      position: 10,
    });
  });

  it("clamps a position reported past the end", () => {
    expect(reducePlayback(playing, { type: "time", position: 1e9 }).state).toMatchObject({
      position: 100,
    });
  });

  it("refuses time updates with nothing loaded", () => {
    expect(reducePlayback(IDLE_PLAYBACK, { type: "time", position: 5 }).reason).toBe(
      "time-without-source",
    );
  });
});

describe("ending", () => {
  it("lands on the duration, not where the clock happened to stop", () => {
    // `ended` fires after the last frame, which is routinely a fraction of a
    // second before the reported duration.
    const at = { status: "playing", duration: 100, position: 99.7 } as const;
    const result = reducePlayback(at, { type: "ended" });

    expect(result.state).toMatchObject({ status: "ended", position: 100 });
  });

  it("is a no-op when already ended", () => {
    const ended = run(playing, { type: "ended" }).state;
    expect(reducePlayback(ended, { type: "ended" }).outcome).toBe("ignored");
  });

  it("refuses to end with nothing loaded", () => {
    expect(reducePlayback(IDLE_PLAYBACK, { type: "ended" }).reason).toBe("ended-without-source");
  });
});

describe("stop", () => {
  it("keeps the source loaded and returns to the start", () => {
    // Unloading is a separate act. Conflating them means a `stop()` in a queue
    // forces a full reload before the next track can start.
    const result = reducePlayback(playing, { type: "stop" });

    expect(result.state).toMatchObject({ status: "ready", duration: 100, position: 0 });
  });

  it("unloads entirely when stopped mid-load, since there is no position to hold", () => {
    const loading = reducePlayback(IDLE_PLAYBACK, { type: "load", source }).state;
    expect(reducePlayback(loading, { type: "stop" }).state).toEqual(IDLE_PLAYBACK);
  });

  it("is a no-op when already idle", () => {
    expect(reducePlayback(IDLE_PLAYBACK, { type: "stop" }).outcome).toBe("ignored");
  });
});

describe("errors", () => {
  it("marks a permanent failure as not retryable", () => {
    // The brief is explicit that an unsupported codec must never be retried.
    const error = new MediaError("unsupported-format", "Cannot play HEVC");
    const result = reducePlayback(playing, { type: "error", error });

    expect(result.state).toMatchObject({ status: "error", retryable: false });
  });

  it("marks a transient failure as retryable", () => {
    const error = new MediaError("network", "Connection reset");
    expect(reducePlayback(playing, { type: "error", error }).state).toMatchObject({
      retryable: true,
    });
  });

  it("keeps the source so the UI can offer to retry the same thing", () => {
    const loading = reducePlayback(IDLE_PLAYBACK, { type: "load", source }).state;
    const failed = reducePlayback(loading, {
      type: "load-failed",
      error: new MediaError("network", "404"),
    });

    expect(failed.state).toMatchObject({ status: "error", source });
  });

  it("refuses an error while idle, where there is nothing to have failed", () => {
    const result = reducePlayback(IDLE_PLAYBACK, {
      type: "error",
      error: new MediaError("network", "x"),
    });

    expect(result.outcome).toBe("rejected");
    expect(result.reason).toBe("error-while-idle");
  });

  it("refuses a load failure that did not come from a load", () => {
    expect(
      reducePlayback(playing, { type: "load-failed", error: new MediaError("network", "x") })
        .reason,
    ).toBe("load-failed-without-load");
  });

  it("refuses to play after an error, because retrying is a separate act", () => {
    const failed = run(playing, { type: "error", error: new MediaError("decode", "x") }).state;
    expect(reducePlayback(failed, { type: "play" }).reason).toBe("play-after-error");
  });
});

describe("derived queries", () => {
  it("reports progress only when there is a denominator", () => {
    expect(playbackFraction({ status: "playing", duration: 100, position: 25 })).toBe(0.25);
    expect(
      playbackFraction({ status: "playing", duration: LIVE_DURATION, position: 25 }),
    ).toBeUndefined();
  });

  it("never reports progress outside 0..1", () => {
    expect(playbackFraction({ status: "playing", duration: 100, position: 500 })).toBe(1);
    expect(playbackFraction({ status: "playing", duration: 100, position: -5 })).toBe(0);
  });

  it("distinguishes a live stream from an unloaded one", () => {
    expect(isLive(IDLE_PLAYBACK)).toBe(false);
    expect(isLive({ status: "playing", duration: LIVE_DURATION, position: 1 })).toBe(true);
  });

  it("reports no duration for an unloaded player rather than zero", () => {
    expect(playbackDuration(IDLE_PLAYBACK)).toBeUndefined();
    expect(playbackPosition(IDLE_PLAYBACK)).toBe(0);
  });

  it("narrows loaded states", () => {
    expect(isLoaded(playing)).toBe(true);
    expect(isLoaded(IDLE_PLAYBACK)).toBe(false);
    expect(isLoaded({ status: "loading", source, position: 0 })).toBe(false);
  });

  it("describes every status in words", () => {
    const states: readonly PlaybackState[] = [
      IDLE_PLAYBACK,
      { status: "loading", source, position: 0 },
      ready,
      playing,
      paused,
      { status: "buffering", duration: 100, position: 1, resumeTo: "playing" },
      { status: "seeking", duration: 100, position: 1, target: 5, resumeTo: "paused" },
      { status: "ended", duration: 100, position: 100 },
      { status: "error", error: new MediaError("decode", "Broken frame"), retryable: false },
    ];

    const described = states.map(describePlayback);
    expect(described.every((text) => text.length > 0)).toBe(true);
    expect(new Set(described).size).toBe(states.length);
  });
});

describe("no reachable state carries a NaN", () => {
  it("survives a hostile sequence of events", () => {
    // The element is an external process from the state machine's point of
    // view, and it is allowed to report nonsense. Nothing that reaches the
    // state may be unrenderable.
    const hostile: readonly PlaybackEvent[] = [
      { type: "time", position: Number.NaN },
      { type: "seeked", at: Number.NaN },
      { type: "seek", to: Number.NaN },
      { type: "loaded", duration: Number.NaN },
      { type: "time", position: Number.POSITIVE_INFINITY },
      { type: "seek", to: Number.NEGATIVE_INFINITY },
      { type: "playing" },
      { type: "buffering" },
      { type: "buffered" },
      { type: "pause" },
    ];

    let state: PlaybackState = run(
      IDLE_PLAYBACK,
      { type: "load", source },
      { type: "loaded", duration: 100 },
    ).state;
    for (const event of hostile) {
      state = reducePlayback(state, event).state;

      if (isLoaded(state)) {
        expect(Number.isNaN(state.position), `NaN position after ${event.type}`).toBe(false);
        expect(state.position).toBeGreaterThanOrEqual(0);
        if (state.status === "seeking") {
          expect(Number.isNaN(state.target), `NaN target after ${event.type}`).toBe(false);
        }
      }
    }
  });
});

describe("the transition table is total", () => {
  it("answers every event from every state without throwing", () => {
    // The machine is pure and total by contract: a caller never has to guard a
    // dispatch, and an unexpected event is data, not an exception.
    const states: readonly PlaybackState[] = [
      IDLE_PLAYBACK,
      { status: "loading", source, position: 0 },
      ready,
      playing,
      paused,
      { status: "buffering", duration: 100, position: 1, resumeTo: "playing" },
      { status: "seeking", duration: 100, position: 1, target: 5, resumeTo: "paused" },
      { status: "ended", duration: 100, position: 100 },
      { status: "error", error: new MediaError("decode", "x"), retryable: false },
    ];

    const events: readonly PlaybackEvent[] = [
      { type: "load", source },
      { type: "loaded", duration: 100 },
      { type: "load-failed", error: new MediaError("network", "x") },
      { type: "play" },
      { type: "playing" },
      { type: "pause" },
      { type: "paused" },
      { type: "seek", to: 50 },
      { type: "seeked", at: 50 },
      { type: "buffering" },
      { type: "buffered" },
      { type: "time", position: 50 },
      { type: "ended" },
      { type: "stop" },
      { type: "error", error: new MediaError("decode", "x") },
    ];

    for (const state of states) {
      for (const event of events) {
        const result = reducePlayback(state, event);
        expect(["applied", "ignored", "rejected"]).toContain(result.outcome);
        expect(
          result.reason.length,
          `${state.status} + ${event.type} has no reason`,
        ).toBeGreaterThan(0);

        // A rejected or ignored transition must not invent a new state object:
        // identity equality is what lets subscribers skip a re-render.
        if (result.outcome !== "applied") {
          expect(result.state, `${state.status} + ${event.type} mutated on ${result.outcome}`).toBe(
            state,
          );
        }
      }
    }
  });

  it("only ever produces a status from the nine", () => {
    const statuses = new Set<PlaybackStatus>();
    const states: readonly PlaybackState[] = [IDLE_PLAYBACK, ready, playing, paused];

    for (const state of states) {
      for (const event of [
        { type: "play" },
        { type: "pause" },
        { type: "stop" },
        { type: "ended" },
      ] as const) {
        statuses.add(reducePlayback(state, event).state.status);
      }
    }

    for (const status of statuses) expect(PLAYBACK_STATUSES).toContain(status);
  });
});
