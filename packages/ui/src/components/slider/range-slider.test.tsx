import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { RangeSlider } from "./range-slider";

/**
 * Two thumbs, two sliders in the accessibility tree, and one invariant: the pair
 * never crosses. The invariant is what a caller builds on — `[start, end]` is
 * only useful if start comes first — and it is also the thing a wrapper can
 * break by writing state straight from the callback, so it is asserted after
 * enough key presses to have crossed twice over.
 */
describe("RangeSlider", () => {
  it("is two sliders, named and valued separately", () => {
    render(<RangeSlider defaultValue={[20, 80]} min={0} max={100} />);

    // Radix's own names, which is what a two-thumb slider should say when the
    // caller has nothing better: "Minimum" and "Maximum" are the words a person
    // uses for the ends of a range.
    const minimum = screen.getByRole("slider", { name: "Minimum" });
    const maximum = screen.getByRole("slider", { name: "Maximum" });

    expect(minimum).toHaveAttribute("aria-valuenow", "20");
    expect(maximum).toHaveAttribute("aria-valuenow", "80");
    expect(minimum).toHaveAttribute("aria-valuemin", "0");
    expect(maximum).toHaveAttribute("aria-valuemax", "100");
  });

  it("takes names of its own when the ends have their own names", () => {
    render(<RangeSlider defaultValue={[20, 80]} thumbLabels={["Start", "End"]} />);

    expect(screen.getByRole("slider", { name: "Start" })).toHaveAttribute("aria-valuenow", "20");
    expect(screen.getByRole("slider", { name: "End" })).toHaveAttribute("aria-valuenow", "80");
  });

  it("starts spanning the whole range when nothing else is said", () => {
    render(<RangeSlider min={10} max={90} />);

    // "Everything" is the only sensible starting point for a filter: it hides
    // nothing, so the first thing the user sees is the whole set.
    expect(screen.getByRole("slider", { name: "Minimum" })).toHaveAttribute("aria-valuenow", "10");
    expect(screen.getByRole("slider", { name: "Maximum" })).toHaveAttribute("aria-valuenow", "90");
  });

  it("moves the thumb the keyboard is on", async () => {
    render(<RangeSlider defaultValue={[20, 80]} step={10} />);

    const minimum = screen.getByRole("slider", { name: "Minimum" });
    const maximum = screen.getByRole("slider", { name: "Maximum" });

    await userEvent.tab();
    expect(minimum).toHaveFocus();

    await userEvent.tab();
    expect(maximum).toHaveFocus();

    await userEvent.keyboard("{ArrowLeft}");
    expect(maximum).toHaveAttribute("aria-valuenow", "70");
    expect(minimum).toHaveAttribute("aria-valuenow", "20");
  });

  it("keeps the pair in order however far the keyboard pushes it", async () => {
    render(<RangeSlider defaultValue={[40, 60]} step={10} />);

    const minimum = screen.getByRole("slider", { name: "Minimum" });
    const maximum = screen.getByRole("slider", { name: "Maximum" });

    await userEvent.tab();
    for (let press = 0; press < 5; press += 1) {
      await userEvent.keyboard("{ArrowRight}");
      const low = Number(minimum.getAttribute("aria-valuenow"));
      const high = Number(maximum.getAttribute("aria-valuenow"));
      expect(low).toBeLessThanOrEqual(high);
    }

    // It moved — the assertion above would pass on a slider that ignored the
    // keyboard entirely.
    expect(Number(minimum.getAttribute("aria-valuenow"))).toBeGreaterThan(40);
  });

  it("reports the pair, not the thumb that moved", async () => {
    // The reason `value` is a tuple: a caller told "the minimum is now 30" still
    // has to know where the maximum is, and it is not in the event.
    const onValueChange = vi.fn();
    const onValueCommit = vi.fn();
    render(
      <RangeSlider
        defaultValue={[20, 80]}
        onValueChange={onValueChange}
        onValueCommit={onValueCommit}
      />,
    );

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");

    expect(onValueChange).toHaveBeenLastCalledWith([21, 80]);
    expect(onValueCommit).toHaveBeenLastCalledWith([21, 80]);
  });

  it("says each end the way a person would", async () => {
    render(
      <RangeSlider
        defaultValue={[20, 80]}
        getValueLabel={(value, index) => (index === 0 ? `${value} and up` : `${value} and below`)}
      />,
    );

    const minimum = screen.getByRole("slider", { name: "Minimum" });
    expect(minimum).toHaveAttribute("aria-valuetext", "20 and up");
    expect(screen.getByRole("slider", { name: "Maximum" })).toHaveAttribute(
      "aria-valuetext",
      "80 and below",
    );

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");
    expect(minimum).toHaveAttribute("aria-valuetext", "21 and up");
  });

  it("leaves the pair to the caller once one is passed", async () => {
    const onValueChange = vi.fn();
    render(<RangeSlider value={[20, 80]} onValueChange={onValueChange} />);

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");

    expect(onValueChange).toHaveBeenCalledWith([21, 80]);
    expect(screen.getByRole("slider", { name: "Minimum" })).toHaveAttribute("aria-valuenow", "20");
  });

  it("lets a caller set its length", () => {
    const { container } = render(<RangeSlider defaultValue={[20, 80]} className="w-64" />);

    const classes = (container.firstElementChild?.className ?? "").split(/\s+/);
    expect(classes).toContain("w-64");
    expect(classes).not.toContain("w-full");
  });

  it("forwards a ref to the root element", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<RangeSlider ref={ref} defaultValue={[20, 80]} />);

    expect(ref.current).toContainElement(screen.getByRole("slider", { name: "Minimum" }));
  });
});
