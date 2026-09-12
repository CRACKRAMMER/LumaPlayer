/**
 * The pieces every test in this package needs: a controller wired to a fake
 * engine, a media source, and a provider to render a component inside.
 *
 * Kept out of the test files themselves so that "what a loaded player is" is
 * stated once. A suite where each file builds its own controller ends up with
 * six slightly different players, and then a failing test is a question about
 * the fixture rather than about the component.
 */

import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

import { PlayerController } from "@luma/player-core";

import { PlayerControllerProvider } from "../hooks/use-player-controller";
import { FakeEngine, testSource, type FakeEngineOptions } from "./fake-engine";

/** The default media length. Long enough for the step ladder to pick 0.5 s. */
export const TEST_DURATION = 300;

export interface TestPlayer {
  readonly engine: FakeEngine;
  readonly controller: PlayerController;
}

/**
 * A controller over a fake engine.
 *
 * Autoplay is off, deliberately: a test that wants playback asks for it, and a
 * test that does not want it discovers it immediately rather than after a
 * mystery about why the state machine was in `playing`.
 */
export function createTestPlayer(options: FakeEngineOptions = {}): TestPlayer {
  const engine = new FakeEngine(options);
  const controller = new PlayerController({ engine, autoplay: false });
  return { engine, controller };
}

/**
 * Open a fixture source and let the engine walk it to a loaded state.
 *
 * `autoplay` starts playback, which is what most tests about the transport want;
 * the default is a player that is loaded and paused, which is what most tests
 * about the timeline want.
 *
 * Call it inside `act` when the component under test is already mounted — the
 * engine's events reach React through the controller, and an update from outside
 * React's event system is the one case where testing-library cannot wrap it for
 * you.
 */
export async function openMedia(
  player: TestPlayer,
  options: { duration?: number; autoplay?: boolean } = {},
): Promise<void> {
  const { duration = TEST_DURATION, autoplay = false } = options;
  player.engine.loadDuration = duration;
  await player.controller.openSource(testSource(), { autoplay });
}

/** Render a component with a controller in context. */
export function renderInPlayer(ui: ReactNode, controller: PlayerController) {
  return render(
    <PlayerControllerProvider controller={controller}>{ui}</PlayerControllerProvider> as ReactElement,
  );
}
