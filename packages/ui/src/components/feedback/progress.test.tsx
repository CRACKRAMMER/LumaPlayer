import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { Progress } from "./progress";

/**
 * `Progress` is a read-only display, so its contract is almost entirely ARIA —
 * `role="progressbar"`, the `aria-value*` attributes, and which of them are
 * *absent*. Absence is the hard part: `aria-valuenow="0"` on a job that has not
 * reported anything is well-formed, renders an empty bar, and is wrong.
 *
 * The fill's width is asserted directly. That is not a class string: it is the
 * number the component paints, and a bar whose reported value and drawn fill can
 * disagree is exactly the bug worth a test.
 */
function indicators(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="progress-indicator"]')];
}

function onlyIndicator(): HTMLElement {
  const [element] = indicators();
  if (!element) throw new Error("Progress rendered no indicator element");
  return element;
}

describe("Progress", () => {
  it("exposes the value it was given on the range it was given", () => {
    render(<Progress value={30} max={120} label="Importing" />);

    const bar = screen.getByRole("progressbar", { name: "Importing" });
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "120");
    expect(bar).toHaveAttribute("aria-valuenow", "30");
    expect(bar).toHaveAttribute("data-state", "determinate");
  });

  it("draws the fill as the fraction of the range the value is", () => {
    render(<Progress value={30} max={120} />);
    expect(onlyIndicator().style.width).toBe("25%");
  });

  it("leaves aria-valuenow off when the value is unknown", () => {
    // Three spellings of the same idea, and each one arrives from a different
    // place: a queue that has not started, an optional prop with nothing in it,
    // and `elapsed / total` where the total was never read.
    render(
      <>
        <Progress label="omitted" />
        <Progress label="null" value={null} />
        <Progress label="not a number" value={Number.NaN} />
      </>,
    );

    for (const label of ["omitted", "null", "not a number"]) {
      const bar = screen.getByRole("progressbar", { name: label });
      // Absent, not zero — this is how ARIA spells "indeterminate".
      expect(bar).not.toHaveAttribute("aria-valuenow");
      expect(bar).toHaveAttribute("data-state", "indeterminate");
    }
  });

  it("keeps reporting when the value moves backwards", () => {
    // A seek backwards, or a job that restarted. A bar that clamps to its
    // highest value so far is a bar that stops telling the truth the first time
    // the user rewinds.
    const { rerender } = render(<Progress value={0.8} label="Importing" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0.8");
    expect(onlyIndicator().style.width).toBe("80%");

    rerender(<Progress value={0.2} label="Importing" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0.2");
    expect(onlyIndicator().style.width).toBe("20%");
  });

  it("goes back to indeterminate when the value becomes unknown again", () => {
    // The other direction of the same problem: a stream whose duration was
    // replaced by "live" mid-playback.
    const { rerender } = render(<Progress value={0.4} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0.4");

    rerender(<Progress value={null} />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(onlyIndicator().style.width).toBe("");
  });

  it("clamps a value that ran past either end, in the number and in the fill", () => {
    // Stale data does not get to overflow the track, and it does not get to
    // report an `aria-valuenow` outside `[aria-valuemin, aria-valuemax]` —
    // which is invalid ARIA, and which a screen reader reads as a range it
    // cannot describe.
    render(
      <>
        <Progress label="over" value={1.4} />
        <Progress label="under" value={-3} />
      </>,
    );

    const over = screen.getByRole("progressbar", { name: "over" });
    expect(over).toHaveAttribute("aria-valuenow", "1");
    const under = screen.getByRole("progressbar", { name: "under" });
    expect(under).toHaveAttribute("aria-valuenow", "0");

    const [overFill, underFill] = indicators();
    expect(overFill?.style.width).toBe("100%");
    expect(underFill?.style.width).toBe("0%");
  });

  it("treats a range it cannot divide by as unknown rather than painting NaN", () => {
    // A live stream: `max` is the duration, and the duration is not a number
    // that means anything yet. `(0 - 0) / 0` is `NaN`, and `width: NaN%` is a
    // bar that renders as nothing while claiming to be determinate.
    render(
      <>
        <Progress label="live" value={0} max={0} />
        <Progress label="open ended" value={12} max={Number.POSITIVE_INFINITY} />
      </>,
    );

    expect(screen.getByRole("progressbar", { name: "live" })).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByRole("progressbar", { name: "open ended" })).not.toHaveAttribute(
      "aria-valuenow",
    );
    for (const fill of indicators()) expect(fill.style.width).toBe("");
  });

  it("says what the number means instead of what it is", () => {
    render(<Progress value={0.39} valueText="42:18 of 1:48:00" label="Position" />);
    expect(screen.getByRole("progressbar", { name: "Position" })).toHaveAttribute(
      "aria-valuetext",
      "42:18 of 1:48:00",
    );
  });

  it("does not announce a value text for a value it does not have", () => {
    // `aria-valuetext` without `aria-valuenow` describes a value that is not
    // being reported — "42:18 of 1:48:00" attached to an indeterminate bar.
    render(<Progress valueText="42:18 of 1:48:00" label="Position" />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuetext");
  });

  it("keeps the indicator's tone on the indicator", () => {
    // `className` lands on the track, so the fill's colour is only reachable
    // through the variant — the reason it exists.
    render(
      <>
        <Progress label="default" value={0.5} />
        <Progress label="failed" value={0.5} variant="danger" />
      </>,
    );

    expect(screen.getByRole("progressbar", { name: "default" })).toHaveAttribute(
      "data-variant",
      "accent",
    );
    expect(screen.getByRole("progressbar", { name: "failed" })).toHaveAttribute(
      "data-variant",
      "danger",
    );

    const [accent, danger] = indicators();
    expect(danger?.className).not.toBe(accent?.className);
  });

  it("lets a caller override the track and forwards a ref to it", () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <Progress ref={ref} value={0.5} label="Track" className="h-4" aria-describedby="hint" />,
    );

    const bar = screen.getByRole("progressbar", { name: "Track" });
    expect(bar.className).toContain("h-4");
    expect(bar.className).not.toContain("h-1.5");
    expect(bar).toHaveAttribute("aria-describedby", "hint");

    expect(ref.current).toBe(bar);
  });
});
