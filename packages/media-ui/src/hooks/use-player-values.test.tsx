/**
 * What these hooks cost to use.
 *
 * The hooks exist to answer one question — "how does a mute button know the
 * volume without re-rendering sixty times a second" — and the answer is a
 * property of the subscription, not of the render. So the tests here count the
 * renders a component's *children* go through while the player's position moves.
 *
 * Children rather than the component itself, deliberately: React documents that
 * a `useState` set to an identical value "may still need to render that specific
 * component before bailing out", so a self-counter would measure React's bailout
 * rather than this hook's subscription. React will not look any further into the
 * tree, which is exactly the guarantee the transport buttons depend on.
 */

import { act } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MediaError } from "@luma/media-core";
import type { PlayerController } from "@luma/player-core";

import { createTestPlayer, openMedia, renderInPlayer, type TestPlayer } from "../testing/harness";
import {
  usePlayerBuffered,
  usePlayerState,
  usePlayerStatus,
  usePlayerVolume,
  useTransportState,
} from "./use-player-values";

let renders = 0;
let controller: PlayerController;

/**
 * Renders its children and reports the call, so a test can count the renders.
 *
 * The count is handed up through a prop rather than incremented here on a
 * module binding. Both are side effects during render, and the linter is right to
 * refuse the second: a component that reassigns something outside itself while
 * rendering can behave differently depending on when React happens to re-render
 * it. A callback the test owns is the same measurement with the side effect on
 * the test's side of the line, which is where a counter belongs.
 */
function Counted({
  onRender,
  children,
}: {
  readonly onRender: () => void;
  readonly children: React.ReactNode;
}) {
  onRender();
  return <div>{children}</div>;
}

/**
 * A component that calls the hook under test and shows what it returned.
 *
 * The hook is passed in rather than imported, so each test measures one hook
 * exactly the way a component would call it.
 */
function Probe({
  read,
  onRender,
}: {
  readonly read: (controller: PlayerController) => unknown;
  readonly onRender: () => void;
}) {
  const value = read(controller);
  return (
    <Counted onRender={onRender}>
      <span data-testid="value">{JSON.stringify(value)}</span>
    </Counted>
  );
}

function mount(player: TestPlayer, read: (controller: PlayerController) => unknown) {
  controller = player.controller;
  renders = 0;
  const view = renderInPlayer(
    <Probe
      read={read}
      onRender={() => {
        renders += 1;
      }}
    />,
    player.controller,
  );
  expect(renders).toBe(1);
  return view;
}

function shownValue(): string {
  return document.querySelector('[data-testid="value"]')?.textContent ?? "";
}

describe("usePlayerStatus", () => {
  it("does not re-render its tree while the position moves", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, usePlayerStatus);

    act(() => {
      player.engine.tick(1);
      player.engine.tick(2);
      player.engine.tick(3);
    });

    // Three `state-changed` events — the controller forwards one per
    // `timeupdate` — and not one render, because the status string is identical
    // and React bails out of the update.
    expect(renders).toBe(1);
  });

  it("does re-render when the status changes", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, usePlayerStatus);

    await act(async () => {
      await player.controller.pause();
    });

    expect(shownValue()).toBe('"paused"');
    expect(renders).toBe(2);
  });
});

describe("useTransportState", () => {
  it("does not re-render its tree while the position moves", async () => {
    // This is the one that would fail with a naive subscription: the value is an
    // object rebuilt on every event, and without the field-wise comparison it
    // would be a different object every `timeupdate`.
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, useTransportState);

    act(() => {
      player.engine.tick(1);
      player.engine.tick(2);
      player.engine.tick(3);
    });

    expect(renders).toBe(1);
  });

  it("does re-render when something the transport draws changes", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, useTransportState);

    await act(async () => {
      await player.controller.pause();
    });

    expect(shownValue()).toContain('"playing":false');
    expect(renders).toBe(2);
  });

  it("carries the failure and whether retrying could help", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, useTransportState);

    act(() => {
      player.engine.failWith(permanentFailure);
    });

    const value = JSON.parse(shownValue()) as { retryable: boolean; error: { message: string } };
    expect(value.retryable).toBe(false);
    expect(value.error.message).toBe("This file's video codec is not supported.");
  });
});

describe("usePlayerState", () => {
  it("re-renders on every position report, because that is what the timeline is for", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, usePlayerState);

    // One `act` per report, because React batches the state updates inside one
    // `act` into a single render. Given a report apiece, the renders follow.
    act(() => {
      player.engine.tick(1);
    });
    expect(renders).toBe(2);

    act(() => {
      player.engine.tick(2);
    });
    expect(renders).toBe(3);

    act(() => {
      player.engine.tick(3);
    });
    expect(shownValue()).toContain('"position":3');
    expect(renders).toBe(4);
  });
});

describe("usePlayerVolume", () => {
  it("follows what the engine reports, not what was asked for", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, usePlayerVolume);

    await act(async () => {
      await player.controller.setVolume(0.4);
    });
    expect(shownValue()).toContain('"volume":0.4');

    await act(async () => {
      // A device change, or the engine clamping: the UI shows what came back
      // rather than what it asked for.
      await player.engine.setVolume(0.8);
    });
    expect(shownValue()).toContain('"volume":0.8');
    expect(renders).toBe(3);
  });
});

describe("usePlayerBuffered", () => {
  it("follows progress events rather than the playback clock", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    mount(player, usePlayerBuffered);

    expect(shownValue()).toBe("[]");

    // Awaited, because the controller forwards `progress` *coalesced*: the event
    // is delivered on a microtask so that a burst of range updates becomes one
    // render rather than one per range.
    await act(async () => {
      player.engine.setBuffered([{ start: 0, end: 60 }]);
    });

    expect(shownValue()).toContain('"end":60');
    expect(renders).toBe(2);

    act(() => {
      // A `timeupdate` must not rebuild the buffered bar.
      player.engine.tick(5);
    });
    expect(renders).toBe(2);
  });

  it("syncs transitions that occurred between render and effect subscription", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    let failedOnce = false;
    const realOn = player.controller.on.bind(player.controller);
    const spyOn: typeof player.controller.on = ((event, listener) => {
      if (!failedOnce) {
        failedOnce = true;
        // Simulate an error arriving just before the effect attaches its listener.
        player.engine.failWith(permanentFailure);
      }
      return realOn(event, listener);
    }) as typeof player.controller.on;
    player.controller.on = spyOn;

    controller = player.controller;
    renders = 0;
    renderInPlayer(
      <Probe
        read={usePlayerStatus}
        onRender={() => {
          renders += 1;
        }}
      />,
      player.controller,
    );
    expect(shownValue()).toBe('"error"');
  });
});

/** Re-exported by `@luma/media-core`; spelled out so the failure is readable. */
const permanentFailure = new MediaError("decode", "This file's video codec is not supported.");
