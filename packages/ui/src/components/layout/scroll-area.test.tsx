import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ScrollArea } from "./scroll-area";

/**
 * Tests for the scroll container.
 *
 * Radix renders the scrollbar as a plain `div` with no role — deliberately, since
 * a scrollbar that is not the native one is decoration over a real scrolling
 * element — so the bars are queried by `data-slot` rather than by role. That is
 * the one place in this package where a structural query is the honest one, and
 * the assertions around it stay behavioural: which bars are mounted, and whether
 * the caller's ref lands on the element that actually scrolls.
 *
 * The bars are tested with `type="always"`. Under the default of `type="hover"`
 * Radix mounts a bar only when it has *measured* that the viewport overflows,
 * and jsdom measures every element as 0×0 — so the default's markup cannot be
 * observed here without faking the layout engine. `always` is the same markup
 * through the same code path, minus the measurement.
 *
 * Two parts of that markup are not asserted at all, for the same reason: the
 * thumb mounts only once the viewport has been measured as overflowing, and the
 * corner only once both bars have registered themselves. In jsdom both are
 * absent, and a query for either would be a test that passes only in a browser.
 * What is left — which bars exist for an orientation, and that the caller's
 * content lands in the element that scrolls — is the part this file decides.
 */
describe("ScrollArea", () => {
  it("renders its content in the scroll viewport", () => {
    let viewport: HTMLDivElement | null = null;
    render(
      <ScrollArea
        aria-label="Queue"
        className="h-40"
        viewportRef={(node) => {
          viewport = node;
        }}
      >
        <p>Track 1</p>
        <p>Track 2</p>
      </ScrollArea>,
    );

    expect(screen.getByLabelText("Queue")).toBeInTheDocument();
    if (viewport === null) throw new Error("viewportRef was never called");
    // The content is inside the element the ref points at — which is the
    // element whose `scrollTop` a virtualised list or a caller's "scroll to top"
    // needs, and the reason `viewportRef` exists at all.
    expect(within(viewport).getByText("Track 1")).toBeInTheDocument();
    expect(within(viewport).getByText("Track 2")).toBeInTheDocument();
  });

  it("mounts a vertical bar by default and no horizontal one", () => {
    const { container } = render(
      <ScrollArea aria-label="Queue" type="always">
        <p>Track 1</p>
      </ScrollArea>,
    );

    // The default is a statement: a horizontal bar under a list of rows is
    // almost never wanted, and mounting one "just in case" draws it the moment
    // the content is one pixel too wide.
    const bars = container.querySelectorAll('[data-slot="scroll-area-scrollbar"]');
    expect(bars).toHaveLength(1);
    expect(bars[0]).toHaveAttribute("data-orientation", "vertical");
  });

  it("mounts both bars for an area that scrolls both ways", () => {
    const { container } = render(
      <ScrollArea aria-label="Artwork grid" orientation="both" type="always">
        <p>Artwork</p>
      </ScrollArea>,
    );

    const orientations = [...container.querySelectorAll('[data-slot="scroll-area-scrollbar"]')].map(
      (bar) => bar.getAttribute("data-orientation"),
    );
    expect(orientations).toEqual(["vertical", "horizontal"]);
  });

  it("mounts only the bar it was asked for", () => {
    const { container } = render(
      <ScrollArea aria-label="Timeline" orientation="horizontal" type="always">
        <p>Clip</p>
      </ScrollArea>,
    );

    const orientations = [...container.querySelectorAll('[data-slot="scroll-area-scrollbar"]')].map(
      (bar) => bar.getAttribute("data-orientation"),
    );
    expect(orientations).toEqual(["horizontal"]);
  });

  it("lets a caller override the root's own sizing", () => {
    render(
      <ScrollArea aria-label="Queue" className="h-40 rounded-panel">
        <p>Track 1</p>
      </ScrollArea>,
    );

    // The height is the caller's business — the root cannot grow to its content
    // or there would be nothing to scroll — so the merge has to survive.
    const root = screen.getByLabelText("Queue");
    expect(root.className).toContain("h-40");
    expect(root.className).toContain("rounded-panel");
    expect(root).toHaveAttribute("data-slot", "scroll-area");
  });

  it("passes unknown props to the root", () => {
    render(
      <ScrollArea aria-label="Queue" data-queue-length="12">
        <p>Track 1</p>
      </ScrollArea>,
    );

    expect(screen.getByLabelText("Queue")).toHaveAttribute("data-queue-length", "12");
  });
});
