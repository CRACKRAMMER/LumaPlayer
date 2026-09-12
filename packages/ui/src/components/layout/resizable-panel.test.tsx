import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import { ResizablePanel } from "./resizable-panel";

/**
 * Tests for the pixel-sized panel.
 *
 * The value under test is pixels, so the assertions are in pixels — the
 * divider's `aria-valuenow` is the size the panel is claiming and the same
 * number a screen reader announces, which makes it the honest thing to assert
 * rather than the inline style that happens to implement it.
 *
 * The collapse gets the most attention because it is the behaviour that only
 * exists here: a panel that goes below its own minimum is *shut*, with `inert`
 * on content that is off screen, and coming back out has to pass the minimum
 * again rather than flickering in and out at the threshold.
 */

const Sidebar = (props: Partial<ComponentProps<typeof ResizablePanel>> = {}) => (
  <ResizablePanel panel={<p>Playlist</p>} dividerLabel="Resize playlist" {...props}>
    <p>Library</p>
  </ResizablePanel>
);

const divider = () => screen.getByRole("separator", { name: "Resize playlist" });
const panel = () => screen.getByText("Playlist").parentElement;

describe("ResizablePanel", () => {
  it("renders the panel, the content, and a separator between them", () => {
    const { container } = render(<Sidebar />);

    // In the DOM as they are on screen: no `order`, which would put the panel in
    // the wrong place in the tab sequence and in the reading order — noticed
    // exactly when the sidebar is moved to the other side.
    const slots = [...(container.firstElementChild?.children ?? [])].map((child) =>
      child.getAttribute("data-slot"),
    );
    expect(slots).toEqual([
      "resizable-panel-panel",
      "resizable-panel-divider",
      "resizable-panel-content",
    ]);
    expect(divider()).toHaveAttribute("aria-orientation", "vertical");
  });

  it("puts the panel on the far side of the divider when asked to", () => {
    const { container } = render(<Sidebar panelSide="end" />);

    const slots = [...(container.firstElementChild?.children ?? [])].map((child) =>
      child.getAttribute("data-slot"),
    );
    expect(slots).toEqual([
      "resizable-panel-content",
      "resizable-panel-divider",
      "resizable-panel-panel",
    ]);
    expect(container.firstElementChild).toHaveAttribute("data-panel-side", "end");
  });

  it("announces its size in pixels, which is the unit the caller keeps", () => {
    render(<Sidebar defaultValue={320} />);

    expect(divider()).toHaveAttribute("aria-valuenow", "320");
  });

  it("moves by whole pixels from the keyboard", async () => {
    render(<Sidebar defaultValue={320} step={24} />);

    await userEvent.tab();
    expect(divider()).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(divider()).toHaveAttribute("aria-valuenow", "344");

    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(divider()).toHaveAttribute("aria-valuenow", "296");
  });

  it("reverses the arrows when the panel is on the trailing side", async () => {
    render(<Sidebar panelSide="end" defaultValue={320} step={24} />);

    await userEvent.tab();
    // The divider is on the panel's left edge now, so moving it left is what
    // makes the panel wider. `growSign` in the shared key map is the only
    // difference.
    await userEvent.keyboard("{ArrowLeft}");
    expect(divider()).toHaveAttribute("aria-valuenow", "344");

    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(divider()).toHaveAttribute("aria-valuenow", "296");
  });

  it("goes to its bounds and back to the default with Home, End and Enter", async () => {
    render(<Sidebar defaultValue={320} minSize={200} maxSize={480} />);

    await userEvent.tab();
    await userEvent.keyboard("{End}");
    expect(divider()).toHaveAttribute("aria-valuenow", "480");

    await userEvent.keyboard("{Home}");
    expect(divider()).toHaveAttribute("aria-valuenow", "200");

    await userEvent.keyboard("{Enter}");
    expect(divider()).toHaveAttribute("aria-valuenow", "320");
  });

  it("stops at its minimum when it cannot collapse", async () => {
    render(<Sidebar defaultValue={320} minSize={240} />);

    await userEvent.tab();
    // Six presses of 16 is 96px, 16 past the 240px floor — the divider stops
    // there rather than continuing, and the panel stays open.
    await userEvent.keyboard("{ArrowLeft>6}");
    expect(divider()).toHaveAttribute("aria-valuenow", "240");
    expect(panel()).toHaveAttribute("data-state", "expanded");
  });

  it("snaps shut when dragged below its minimum and can collapse", async () => {
    const user = userEvent.setup();
    render(<Sidebar defaultValue={320} minSize={240} collapsible />);

    // A pixel drag needs no container measurement, so the whole path is real
    // here: 320px dragged 100px to the left is 220, which is past the floor.
    await user.pointer([
      { keys: "[MouseLeft>]", target: divider(), coords: { x: 320, y: 0 } },
      { target: divider(), coords: { x: 220, y: 0 } },
    ]);

    expect(divider()).toHaveAttribute("aria-valuenow", "0");
    expect(panel()).toHaveAttribute("data-state", "collapsed");
  });

  it("takes a collapsed panel's content out of the tab order", async () => {
    const user = userEvent.setup();
    render(
      <ResizablePanel
        panel={
          <>
            <p>Playlist</p>
            <button type="button">Play all</button>
          </>
        }
        dividerLabel="Resize playlist"
        collapsible
        defaultValue={320}
        minSize={240}
      >
        <p>Library</p>
      </ResizablePanel>,
    );

    expect(panel()).toHaveAttribute("data-state", "expanded");
    expect(panel()).not.toHaveAttribute("inert");

    await user.pointer([
      { keys: "[MouseLeft>]", target: divider(), coords: { x: 320, y: 0 } },
      { target: divider(), coords: { x: 220, y: 0 } },
      { keys: "[/MouseLeft]", target: divider(), coords: { x: 220, y: 0 } },
    ]);

    // At zero width the button is invisible but still a Tab away. `inert` is
    // what takes the subtree out of the tab order and the accessibility tree
    // both, which is the only correct thing to do with content that is not on
    // screen.
    expect(panel()).toHaveAttribute("data-state", "collapsed");
    expect(panel()).toHaveAttribute("inert");
  });

  it("collapses from the keyboard, so the floor is reachable without a pointer", async () => {
    render(<Sidebar defaultValue={320} minSize={240} collapsible />);

    await userEvent.tab();
    await userEvent.keyboard("{Home}");

    // Home means "as small as this panel goes", and for a collapsible panel that
    // is shut: a floor the keyboard cannot reach is a floor half the users
    // cannot reach.
    expect(divider()).toHaveAttribute("aria-valuenow", "0");
    expect(panel()).toHaveAttribute("data-state", "collapsed");
  });

  it("reports the size a caller would persist, once per drag", async () => {
    const user = userEvent.setup();
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();
    render(<Sidebar defaultValue={320} onResize={onResize} onResizeEnd={onResizeEnd} />);

    await user.pointer([
      { keys: "[MouseLeft>]", target: divider(), coords: { x: 320, y: 0 } },
      { target: divider(), coords: { x: 360, y: 0 } },
      { target: divider(), coords: { x: 400, y: 0 } },
      { keys: "[/MouseLeft]", target: divider(), coords: { x: 400, y: 0 } },
    ]);

    expect(onResize).toHaveBeenCalledWith(360);
    expect(onResize).toHaveBeenCalledWith(400);
    // One write per drag rather than one per pointer move: this is the value
    // that goes into storage, and a hundred writes a second is not a thing to
    // hand a caller by default.
    expect(onResizeEnd).toHaveBeenCalledTimes(1);
    expect(onResizeEnd).toHaveBeenCalledWith(400);
  });

  it("returns to the default on a double click", async () => {
    const user = userEvent.setup();
    render(<Sidebar defaultValue={320} />);

    await user.pointer([
      { keys: "[MouseLeft>]", target: divider(), coords: { x: 320, y: 0 } },
      { target: divider(), coords: { x: 400, y: 0 } },
      { keys: "[/MouseLeft]", target: divider(), coords: { x: 400, y: 0 } },
    ]);
    expect(divider()).toHaveAttribute("aria-valuenow", "400");

    await user.tripleClick(divider());
    expect(divider()).toHaveAttribute("aria-valuenow", "320");
  });

  it("renders the size a controlled caller gives it and reports the change", async () => {
    const onResize = vi.fn();
    const { rerender } = render(<Sidebar size={300} onResize={onResize} />);

    expect(divider()).toHaveAttribute("aria-valuenow", "300");

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");
    expect(onResize).toHaveBeenCalledWith(316);
    // The caller is the truth: the panel does not move until the prop does.
    expect(divider()).toHaveAttribute("aria-valuenow", "300");

    rerender(<Sidebar size={420} onResize={onResize} />);
    expect(divider()).toHaveAttribute("aria-valuenow", "420");
  });

  it("bounds the panel by the space the content needs", async () => {
    const { container } = render(
      <Sidebar maxSize={Number.POSITIVE_INFINITY} contentMinSize={400} />,
    );

    // The container's size is only knowable outside render — the panel is a flex
    // item and no parent has been laid out at render time — so it is given a
    // width here, and the ceiling is what the content leaves behind.
    const root = container.firstElementChild;
    if (root === null) throw new Error("the panel did not render");
    Object.defineProperty(root, "clientWidth", { value: 1000, configurable: true });

    await userEvent.tab();
    await userEvent.keyboard("{End}");
    expect(divider()).toHaveAttribute("aria-valuenow", "600");
  });

  it("marks the direction it stacks in", () => {
    const { container } = render(<Sidebar direction="vertical" />);

    expect(container.firstElementChild).toHaveAttribute("data-direction", "vertical");
    expect(divider()).toHaveAttribute("aria-orientation", "horizontal");
    // The panel spans the cross axis when stacked, or it would be a column
    // squeezed into its own width.
    expect(panel()?.className).toContain("w-full");
  });
});
