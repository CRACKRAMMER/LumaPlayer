import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Slider } from "./slider";

/**
 * A slider is the component where a styling wrapper does the most damage,
 * because almost none of its behaviour is visible: `role="slider"` and its four
 * `aria-value*` attributes, the arrow keys, Home and End, the ten-step jump, and
 * the difference between a value that is being dragged and one that has been
 * settled on. All of that is Radix's, and all of it is asserted here at the
 * thumb — the element a screen reader and a keyboard both actually touch.
 *
 * What is *not* here is the drag. It needs real geometry (jsdom reports every
 * element as 0×0), and the pointer path is Radix's own; the mock that would make
 * it pass would be asserting that the mock works.
 */
describe("Slider", () => {
  it("is a named slider with its range and value", () => {
    render(<Slider aria-label="Volume" defaultValue={30} min={0} max={100} step={5} />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    expect(slider).toHaveAttribute("aria-valuenow", "30");
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "100");
    expect(slider).toHaveAttribute("aria-orientation", "horizontal");
  });

  it("can be named by a label elsewhere on the page", () => {
    // The reason the two naming props are forwarded to the thumb: a heading
    // naming the root `<span>` would be read by nobody.
    render(
      <>
        <span id="volume-label">Volume</span>
        <Slider aria-labelledby="volume-label" defaultValue={30} />
      </>,
    );

    expect(screen.getByRole("slider", { name: "Volume" })).toBeInTheDocument();
  });

  it("starts at the minimum when nothing else is said", () => {
    render(<Slider aria-label="Volume" min={20} max={80} />);
    expect(screen.getByRole("slider", { name: "Volume" })).toHaveAttribute("aria-valuenow", "20");
  });

  it("is one tab stop, and the tab stop is the thumb", async () => {
    render(
      <>
        <button type="button">Before</button>
        <Slider aria-label="Volume" defaultValue={30} />
        <button type="button">After</button>
      </>,
    );

    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Before" })).toHaveFocus();

    await userEvent.tab();
    expect(screen.getByRole("slider", { name: "Volume" })).toHaveFocus();

    await userEvent.tab();
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
  });

  it("moves a step at a time with the arrow keys", async () => {
    const onValueChange = vi.fn();
    render(<Slider aria-label="Volume" defaultValue={30} step={5} onValueChange={onValueChange} />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    await userEvent.tab();

    await userEvent.keyboard("{ArrowRight}");
    expect(slider).toHaveAttribute("aria-valuenow", "35");

    await userEvent.keyboard("{ArrowUp}");
    expect(slider).toHaveAttribute("aria-valuenow", "40");

    await userEvent.keyboard("{ArrowLeft}");
    expect(slider).toHaveAttribute("aria-valuenow", "35");

    await userEvent.keyboard("{ArrowDown}");
    expect(slider).toHaveAttribute("aria-valuenow", "30");

    expect(onValueChange.mock.calls).toEqual([[35], [40], [35], [30]]);
  });

  it("jumps to the ends with Home and End", async () => {
    render(<Slider aria-label="Volume" defaultValue={30} min={10} max={90} />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    await userEvent.tab();

    await userEvent.keyboard("{End}");
    expect(slider).toHaveAttribute("aria-valuenow", "90");

    await userEvent.keyboard("{Home}");
    expect(slider).toHaveAttribute("aria-valuenow", "10");
  });

  it("skips ten steps at a time with PageUp and PageDown", async () => {
    // The gesture that makes a 0–100 slider usable without forty key presses.
    render(<Slider aria-label="Volume" defaultValue={50} step={2} />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    await userEvent.tab();

    await userEvent.keyboard("{PageUp}");
    expect(slider).toHaveAttribute("aria-valuenow", "70");

    await userEvent.keyboard("{PageDown}");
    expect(slider).toHaveAttribute("aria-valuenow", "50");
  });

  it("stops at the ends rather than running past them", async () => {
    render(<Slider aria-label="Volume" defaultValue={95} min={0} max={100} step={10} />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    await userEvent.tab();

    await userEvent.keyboard("{ArrowRight}");
    await userEvent.keyboard("{ArrowRight}");

    expect(slider).toHaveAttribute("aria-valuenow", "100");
  });

  it("reports the value it is on, and the value it settles on", async () => {
    // Two callbacks because they answer different questions: a player seeks on
    // every step of a drag and issues one request when it ends, and a component
    // with only the first has no way to tell the two apart.
    const onValueChange = vi.fn();
    const onValueCommit = vi.fn();
    render(
      <Slider
        aria-label="Volume"
        defaultValue={30}
        onValueChange={onValueChange}
        onValueCommit={onValueCommit}
      />,
    );

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");

    expect(onValueChange).toHaveBeenCalledWith(31);
    expect(onValueCommit).toHaveBeenCalledWith(31);
  });

  it("says the value the way a person would, when it is told how", async () => {
    // Seconds, not a raw number. The component cannot invent the unit, which is
    // why this is a prop and why leaving it off is not a bug: a slider that
    // counts something is announced as its count.
    render(
      <Slider
        aria-label="Position"
        defaultValue={30}
        getValueLabel={(value) => `${value} seconds`}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Position" });
    expect(slider).toHaveAttribute("aria-valuetext", "30 seconds");

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider).toHaveAttribute("aria-valuetext", "31 seconds");
  });

  it("announces no value text when it has none to give", () => {
    render(<Slider aria-label="Volume" defaultValue={30} />);

    // Absent, not "30": an `aria-valuetext` that repeats `aria-valuenow` makes
    // some screen readers read the value twice.
    expect(screen.getByRole("slider", { name: "Volume" })).not.toHaveAttribute("aria-valuetext");
  });

  it("leaves the value to the caller once one is passed", async () => {
    const onValueChange = vi.fn();
    render(<Slider aria-label="Volume" value={30} onValueChange={onValueChange} />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");

    expect(onValueChange).toHaveBeenCalledWith(31);
    expect(slider).toHaveAttribute("aria-valuenow", "30");
  });

  it("cannot be moved or reached while disabled", async () => {
    const onValueChange = vi.fn();
    render(<Slider aria-label="Volume" defaultValue={30} disabled onValueChange={onValueChange} />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    // No tab stop at all, so a keyboard user walks straight past it — and the
    // arrow keys cannot be pressed at a control they cannot reach.
    expect(slider).not.toHaveAttribute("tabindex");
    expect(slider).toHaveAttribute("data-disabled", "");

    await userEvent.tab();
    expect(slider).not.toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(onValueChange).not.toHaveBeenCalled();
    expect(slider).toHaveAttribute("aria-valuenow", "30");
  });

  it("lets a caller set its length", () => {
    const { container } = render(<Slider aria-label="Volume" className="w-64" />);

    // `w-full` is on the root so a slider fills the row it is in; a caller that
    // wants a fixed length has to be able to say so. Asserted as whole class
    // names, because the root also carries `data-[orientation=vertical]:w-full`
    // — a different property as far as the merge is concerned, and rightly left
    // alone.
    const classes = (container.firstElementChild?.className ?? "").split(/\s+/);
    expect(classes).toContain("w-64");
    expect(classes).not.toContain("w-full");
  });

  it("forwards a ref to the root element", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<Slider ref={ref} aria-label="Volume" />);

    expect(ref.current).toContainElement(screen.getByRole("slider", { name: "Volume" }));
  });
});
