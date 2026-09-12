import { describe, expect, it } from "vitest";

import * as root from "./index";
import * as abRepeatModule from "./controller/ab-repeat";
import * as historyModule from "./controller/history";
import * as resumeModule from "./controller/resume";
import * as stateModule from "./state";

/**
 * The public surface, asserted rather than assumed.
 *
 * A package barrel fails quietly. Deleting a `export *` line, or adding a member
 * that collides with an existing one, breaks consumers at *their* build time —
 * often in a different repository — and nothing in this package's own suite
 * notices, because every other test imports the module directly. These are the
 * cheap assertions that make the barrel itself testable.
 */
describe("the public surface", () => {
  it("exposes the shapes a player is made of", () => {
    expect(typeof root.PlayerController).toBe("function");
    expect(typeof root.reducePlayback).toBe("function");
    expect(typeof root.createQueue).toBe("function");
    expect(typeof root.playerCapabilities).toBe("function");
    expect(typeof root.WebPlaybackEngine).toBe("function");
    expect(root.LIVE_DURATION).toBe(Number.POSITIVE_INFINITY);
    expect(root.PLAYER_EVENT_NAMES.length).toBeGreaterThan(0);
  });

  it("re-exports the same objects the module paths do", () => {
    // Identity, not shape: two module instances of one package is a real
    // failure — a state machine compared against states from the other copy
    // stops matching, and the bug looks like a logic error.
    expect(root.reducePlayback).toBe(stateModule.reducePlayback);
    expect(root.IDLE_PLAYBACK).toBe(stateModule.IDLE_PLAYBACK);
  });

  it("keeps the controller's rule modules in their own namespaces", () => {
    // Flattened, `advance`, `clear`, `remove` and `decideResume` would sit in
    // the root namespace as bare verbs.
    expect(root.abRepeat.MIN_AB_GAP_SECONDS).toBe(abRepeatModule.MIN_AB_GAP_SECONDS);
    expect(root.history.DEFAULT_HISTORY_CAPACITY).toBe(historyModule.DEFAULT_HISTORY_CAPACITY);
    expect(root.resume.MIN_RESUME_SECONDS).toBe(resumeModule.MIN_RESUME_SECONDS);
  });

  it("does not leak the controller's internals into the root", () => {
    expect("decideResume" in root).toBe(false);
    expect("pushHistory" in root).toBe(false);
    expect("abLoopTarget" in root).toBe(false);
  });
});
