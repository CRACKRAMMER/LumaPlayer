import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Skeleton } from "./skeleton";

/**
 * There is no role to query here, and that is the point: the component's one
 * accessibility decision is that it has *no* accessible surface, so the tests
 * assert its absence rather than inventing a query for it.
 */
function onlySkeleton(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-slot="skeleton"]');
  if (!element) throw new Error("Skeleton rendered no element");
  return element;
}

describe("Skeleton", () => {
  it("is hidden from assistive technology", () => {
    render(<Skeleton />);
    expect(onlySkeleton()).toHaveAttribute("aria-hidden", "true");
  });

  it("lets a caller who has a reason put it back in the tree", () => {
    // `aria-hidden` is set before the spread, so the decision is still the
    // caller's when the placeholder really is the content.
    render(<Skeleton aria-hidden={false} />);
    expect(onlySkeleton()).toHaveAttribute("aria-hidden", "false");
  });

  it("adds no wrapper element of its own", () => {
    // A library grid of ninety placeholders should not be ninety extra divs.
    const { container } = render(<Skeleton />);
    expect(container.childElementCount).toBe(1);
    expect(container.firstElementChild).toBe(onlySkeleton());
  });

  it("says which shape it is rendering, defaulting to a line of text", () => {
    render(
      <>
        <Skeleton />
        <Skeleton shape="circle" />
      </>,
    );

    const [text, circle] = [...document.querySelectorAll<HTMLElement>('[data-slot="skeleton"]')];
    expect(text).toHaveAttribute("data-shape", "text");
    expect(circle).toHaveAttribute("data-shape", "circle");
    expect(circle?.className).not.toBe(text?.className);
  });

  it("gives every shape dimensions a caller would otherwise have to guess", () => {
    render(
      <>
        <Skeleton shape="text" />
        <Skeleton shape="block" />
        <Skeleton shape="circle" />
      </>,
    );

    const shapes = [...document.querySelectorAll<HTMLElement>('[data-slot="skeleton"]')];
    const classes = shapes.map((shape) => shape.className);
    expect(new Set(classes).size).toBe(3);
    // A circle that is not square, or a block with no height, is the failure
    // this catches — either one collapses the layout the skeleton exists to
    // hold open.
    for (const shape of shapes) expect(shape.className).toMatch(/(h-|size-)/);
  });

  it("lets a caller size it without fighting the shape's defaults", () => {
    const { container } = render(<Skeleton className="h-3 w-2/3" title="Loading title" />);
    const skeleton = container.firstElementChild;
    expect(skeleton?.className).toContain("w-2/3");
    expect(skeleton?.className).not.toContain("w-full");
    expect(skeleton).toHaveAttribute("title", "Loading title");
  });
});
