import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  PLAYER_SPLIT_DEFAULT,
  PLAYER_SPLIT_MAX,
  PLAYER_SPLIT_MIN,
  PlayerLayout,
} from "./player-layout";

describe("PlayerLayout", () => {
  it("keeps the playing surface mounted when toggling the side panel or page fullscreen", () => {
    const media = <video data-testid="playing-surface" />;
    const { rerender } = render(
      <PlayerLayout media={media} metadata={<h2>Track</h2>} secondary={<div>Side</div>} />,
    );
    const surface = screen.getByTestId("playing-surface");

    rerender(<PlayerLayout media={media} metadata={<h2>Track</h2>} pageFullscreen />);
    expect(screen.getByTestId("playing-surface")).toBe(surface);
    expect(document.querySelector('[data-slot="player-layout"]')).toHaveAttribute(
      "data-page-fullscreen",
      "true",
    );
  });

  it("exposes an accessible vertical separator supporting keyboard steps and double-click reset", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();

    render(
      <PlayerLayout
        media={<div />}
        secondary={<div>Queue</div>}
        mediaWidth={72}
        onMediaWidthChange={onChange}
        onMediaWidthCommit={onCommit}
      />,
    );

    const handle = screen.getByRole("separator", { name: "Resize player and side panel" });
    expect(handle).toHaveAttribute("aria-orientation", "vertical");
    expect(handle).toHaveAttribute("aria-valuenow", "72");
    expect(handle).toHaveAttribute("aria-valuemin", String(PLAYER_SPLIT_MIN));
    expect(handle).toHaveAttribute("aria-valuemax", String(PLAYER_SPLIT_MAX));

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(70);
    expect(onCommit).toHaveBeenLastCalledWith(70);

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(74);

    fireEvent.keyDown(handle, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(PLAYER_SPLIT_MIN);

    fireEvent.keyDown(handle, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(PLAYER_SPLIT_MAX);

    fireEvent.doubleClick(handle);
    expect(onChange).toHaveBeenLastCalledWith(PLAYER_SPLIT_DEFAULT);
    expect(onCommit).toHaveBeenLastCalledWith(PLAYER_SPLIT_DEFAULT);
  });

  it("resizes via pointer drag and collapses the side panel when dragged past 89%", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    const onCollapse = vi.fn();

    render(
      <PlayerLayout
        media={<div />}
        secondary={<div>Lyrics</div>}
        mediaWidth={72}
        onMediaWidthChange={onChange}
        onMediaWidthCommit={onCommit}
        onCollapseSecondary={onCollapse}
      />,
    );

    const layout = document.querySelector<HTMLElement>('[data-slot="player-layout"]')!;
    layout.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 1000,
        height: 600,
        right: 1000,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;

    const handle = screen.getByRole("separator");
    fireEvent.pointerDown(handle, { button: 0, clientX: 720, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 600, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(60);

    fireEvent.pointerUp(handle, { clientX: 600, pointerId: 1 });
    expect(onCommit).toHaveBeenLastCalledWith(60);
    expect(onCollapse).not.toHaveBeenCalled();

    fireEvent.pointerDown(handle, { button: 0, clientX: 600, pointerId: 2 });
    fireEvent.pointerMove(handle, { clientX: 930, pointerId: 2 });
    fireEvent.pointerUp(handle, { clientX: 930, pointerId: 2 });
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });
});
