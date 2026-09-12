import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  SplitPane,
  clampSplitFraction,
  dividerKeyAction,
  separatorOrientation,
  splitFractionFromDrag,
} from "./split-pane";

/**
 * Tests for the two-pane split.
 *
 * The divider's arithmetic is tested as plain functions first, because that is
 * where the mistakes are and they are not visible from the DOM: a separator
 * whose orientation is the layout's rather than its own is wrong in every
 * direction at once and looks perfect, and a clamp that reads the wrong pane's
 * minimum is one pixel of difference in a screenshot.
 *
 * The component tests then cover what only the component can get wrong — the
 * keyboard walking the divider, the drag lifecycle, and the value a caller
 * persisting the layout receives — using the fact that the divider's value is
 * announced in `aria-valuenow`, which is the same number a screen reader says
 * out loud.
 */

describe("separatorOrientation", () => {
  it("is the opposite of the layout's own axis", () => {
    // ARIA describes the separator, not the layout it divides: panes side by
    // side are separated by a *vertical* line, and its arrow keys are Left and
    // Right. Getting this backwards is silent — everything still works, in the
    // wrong direction.
    expect(separatorOrientation("horizontal")).toBe("vertical");
    expect(separatorOrientation("vertical")).toBe("horizontal");
  });
});

describe("dividerKeyAction", () => {
  const options = { step: 0.05, orientation: "vertical", growSign: 1 } as const;

  it.each([
    ["Home", { kind: "min" }],
    ["End", { kind: "max" }],
    ["Enter", { kind: "reset" }],
    [" ", { kind: "reset" }],
    ["ArrowRight", { kind: "move", delta: 0.05 }],
    ["ArrowLeft", { kind: "move", delta: -0.05 }],
  ] as const)("maps %s", (key, expected) => {
    expect(dividerKeyAction(key, options)).toEqual(expected);
  });

  it("takes the arrows of the separator's own orientation", () => {
    // A vertical separator takes Left/Right and ignores Up/Down; a horizontal
    // one is the other way round. Both are asserted because the bug is a swap.
    expect(dividerKeyAction("ArrowDown", options)).toBeNull();
    expect(dividerKeyAction("ArrowUp", options)).toBeNull();

    const horizontal = { ...options, orientation: "horizontal" } as const;
    expect(dividerKeyAction("ArrowDown", horizontal)).toEqual({ kind: "move", delta: 0.05 });
    expect(dividerKeyAction("ArrowRight", horizontal)).toBeNull();
  });

  it("reverses the pointer direction when the layout is mirrored", () => {
    // `growSign` is the only thing `ResizablePanel` changes to put its panel on
    // the other side: the pointer moving right makes the value smaller.
    const mirrored = { ...options, growSign: -1 } as const;
    expect(dividerKeyAction("ArrowRight", mirrored)).toEqual({ kind: "move", delta: -0.05 });
    expect(dividerKeyAction("ArrowLeft", mirrored)).toEqual({ kind: "move", delta: 0.05 });
    // The direct commands are not directional, so they are unaffected.
    expect(dividerKeyAction("Home", mirrored)).toEqual({ kind: "min" });
  });

  it("has nothing to say about any other key", () => {
    expect(dividerKeyAction("a", options)).toBeNull();
    expect(dividerKeyAction("Tab", options)).toBeNull();
  });
});

describe("clampSplitFraction", () => {
  it("keeps the fraction inside 0..1 when the container cannot be measured", () => {
    expect(clampSplitFraction(1.4, 0, 200, 200)).toBe(1);
    expect(clampSplitFraction(-0.4, 0, 200, 200)).toBe(0);
    expect(clampSplitFraction(0.3, 0, 200, 200)).toBe(0.3);
  });

  it("turns pixel minimums into the range the share may occupy", () => {
    // 200 of 1000 is the first pane's floor; the second pane's 300 leaves the
    // first one no more than 700.
    expect(clampSplitFraction(0.1, 1000, 200, 300)).toBeCloseTo(0.2);
    expect(clampSplitFraction(0.9, 1000, 200, 300)).toBeCloseTo(0.7);
    expect(clampSplitFraction(0.5, 1000, 200, 300)).toBe(0.5);
  });

  it("lets the divider move when the two minimums cannot both fit", () => {
    // A window narrower than both panes' minimums has no correct answer. Pinning
    // the divider in the middle of it is worse than letting it move and letting
    // the content overflow, which at least shows the window is too small.
    expect(clampSplitFraction(0.9, 400, 300, 300)).toBe(0.9);
    expect(clampSplitFraction(0.9, 0, 300, 300)).toBe(0.9);
  });
});

describe("splitFractionFromDrag", () => {
  it("converts a pointer delta into a share of the container", () => {
    expect(
      splitFractionFromDrag({
        startFraction: 0.5,
        pointerDelta: 100,
        containerSize: 1000,
        minSize: 0,
        endMinSize: 0,
      }),
    ).toBeCloseTo(0.6);
  });

  it("holds still when the container has no measurable size", () => {
    // A delta in pixels has no meaning as a share of an unmeasured container, so
    // the divider stays where it is rather than jumping by a number that is
    // wrong. This is the state of a component rendered in a hidden panel.
    expect(
      splitFractionFromDrag({
        startFraction: 0.5,
        pointerDelta: 100,
        containerSize: 0,
        minSize: 0,
        endMinSize: 0,
      }),
    ).toBe(0.5);
  });

  it("clamps the result to the panes' minimums", () => {
    expect(
      splitFractionFromDrag({
        startFraction: 0.5,
        pointerDelta: -500,
        containerSize: 1000,
        minSize: 300,
        endMinSize: 0,
      }),
    ).toBeCloseTo(0.3);
  });
});

describe("SplitPane", () => {
  const Pane = () => (
    <SplitPane dividerLabel="Resize preview">
      <p>Video</p>
      <p>Preview</p>
    </SplitPane>
  );

  const divider = () => screen.getByRole("separator", { name: "Resize preview" });

  it("renders two panes with a separator between them", () => {
    render(<Pane />);

    expect(screen.getByText("Video")).toBeInTheDocument();
    expect(screen.getByText("Preview")).toBeInTheDocument();

    // The separator is the layout's, not the layout's own axis: side-by-side
    // panes are divided by a vertical line.
    expect(divider()).toHaveAttribute("aria-orientation", "vertical");
    expect(divider()).toHaveAttribute("aria-valuenow", "50");
    expect(divider()).toHaveAttribute("data-slot", "split-pane-divider");
  });

  it("is a keyboard stop that moves the divider with the arrows", async () => {
    render(<Pane />);

    // A divider that can only be dragged is unreachable without a pointer, which
    // is the whole reason it carries a separator role and a tabindex.
    await userEvent.tab();
    expect(divider()).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(divider()).toHaveAttribute("aria-valuenow", "52");

    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(divider()).toHaveAttribute("aria-valuenow", "48");
  });

  it("jumps to the ends and back to the middle from the keyboard", async () => {
    render(<Pane />);

    await userEvent.tab();
    await userEvent.keyboard("{End}");
    expect(divider()).toHaveAttribute("aria-valuenow", "100");

    await userEvent.keyboard("{Home}");
    expect(divider()).toHaveAttribute("aria-valuenow", "0");

    // Enter is the way back to the default without dragging to a remembered
    // position, and Space is the same command for a keyboard user who expects a
    // button's behaviour from a focusable control.
    await userEvent.keyboard("{Enter}");
    expect(divider()).toHaveAttribute("aria-valuenow", "50");

    await userEvent.keyboard("{End}");
    await userEvent.keyboard(" ");
    expect(divider()).toHaveAttribute("aria-valuenow", "50");
  });

  it("reports each move as it happens", async () => {
    const onResize = vi.fn();
    render(
      <SplitPane onResize={onResize} dividerLabel="Resize preview">
        <p>Video</p>
        <p>Preview</p>
      </SplitPane>,
    );

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");

    // The share, in 0..1 — the same unit the `size` prop takes.
    expect(onResize).toHaveBeenCalledWith(0.52);
  });

  it("reports the settled value once, when a drag ends", async () => {
    const user = userEvent.setup();
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();

    const { container } = render(
      <SplitPane onResize={onResize} onResizeEnd={onResizeEnd} dividerLabel="Resize preview">
        <p>Video</p>
        <p>Preview</p>
      </SplitPane>,
    );

    // jsdom has no layout, so the container is given a width: everything else
    // about the drag is the real pointer path, and the pixel-to-share arithmetic
    // is what is being exercised. Without it the divider correctly refuses to
    // move (see `splitFractionFromDrag`), which is also worth knowing.
    const root = container.querySelector('[data-slot="split-pane"]');
    if (root === null) throw new Error("the split pane did not render");
    Object.defineProperty(root, "clientWidth", { value: 1000, configurable: true });

    await user.pointer([
      { keys: "[MouseLeft>]", target: divider(), coords: { x: 500, y: 100 } },
      { target: divider(), coords: { x: 600, y: 100 } },
      { target: divider(), coords: { x: 650, y: 100 } },
    ]);

    expect(divider()).toHaveAttribute("data-dragging", "");
    expect(divider()).toHaveAttribute("aria-valuenow", "65");

    await user.pointer([{ keys: "[/MouseLeft]", target: divider(), coords: { x: 650, y: 100 } }]);

    expect(divider()).not.toHaveAttribute("data-dragging");
    // The value a caller persists: one call, at the end, and the same number the
    // divider is announcing — not the second-to-last move, which is what reading
    // React state during the pointerup handler would give.
    expect(onResizeEnd).toHaveBeenCalledTimes(1);
    expect(onResizeEnd).toHaveBeenCalledWith(0.65);
    expect(divider()).toHaveAttribute("aria-valuenow", "65");
  });

  it("ignores a drag that starts on another mouse button", async () => {
    const user = userEvent.setup();
    render(<Pane />);

    // A right-click opens a menu; it must not start a resize that then has no
    // way to end.
    await user.pointer([{ keys: "[MouseRight>]", target: divider(), coords: { x: 0, y: 0 } }]);
    expect(divider()).not.toHaveAttribute("data-dragging");
  });

  it("returns to the default on a double click", async () => {
    const user = userEvent.setup();
    render(<Pane />);

    await user.tripleClick(divider());
    expect(divider()).toHaveAttribute("aria-valuenow", "50");
  });

  it("renders what a controlled caller gives it", async () => {
    const onResize = vi.fn();
    const { rerender } = render(
      <SplitPane size={0.25} onResize={onResize} dividerLabel="Resize preview">
        <p>Video</p>
        <p>Preview</p>
      </SplitPane>,
    );

    expect(divider()).toHaveAttribute("aria-valuenow", "25");

    // The caller is the truth: a controlled pane renders what it was given, and
    // reports the move it could not apply itself.
    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");
    expect(onResize).toHaveBeenCalledWith(0.27);
    expect(divider()).toHaveAttribute("aria-valuenow", "25");

    rerender(
      <SplitPane size={0.75} onResize={onResize} dividerLabel="Resize preview">
        <p>Video</p>
        <p>Preview</p>
      </SplitPane>,
    );
    expect(divider()).toHaveAttribute("aria-valuenow", "75");
  });

  it("marks the direction and the panes, so a consumer can style them", () => {
    const { container } = render(
      <SplitPane direction="vertical" dividerLabel="Resize preview">
        <p>Video</p>
        <p>Preview</p>
      </SplitPane>,
    );

    const root = container.querySelector('[data-slot="split-pane"]');
    expect(root).toHaveAttribute("data-direction", "vertical");
    // A stacked layout is divided by a horizontal line, and takes Up and Down.
    expect(divider()).toHaveAttribute("aria-orientation", "horizontal");

    const panes = [...container.querySelectorAll('[data-slot="split-pane-pane"]')];
    expect(panes.map((pane) => pane.getAttribute("data-pane"))).toEqual(["first", "second"]);
  });
});
