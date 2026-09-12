import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StatusIndicator, type StatusState } from "./status-indicator";

const STATES: StatusState[] = ["ready", "scanning", "error", "offline"];

function indicator(state: StatusState): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-slot="status-indicator"][data-state="${state}"]`,
  );
  if (!element) throw new Error(`StatusIndicator rendered nothing for "${state}"`);
  return element;
}

/**
 * The geometry of each mark, with the `class` attribute removed.
 *
 * The class names the icon — `lucide-circle-check` against
 * `lucide-circle-alert` — and that difference is a fact about the source, not
 * about what the user sees. Stripping it leaves the outline and the path data,
 * which is the channel that has to work when every colour is the same.
 */
function drawings(): string[] {
  return [...document.querySelectorAll('[data-slot="status-indicator"] svg')].map((svg) =>
    svg.innerHTML
      .replace(/class="[^"]*"/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function glyphClass(state: StatusState): string {
  const svg = indicator(state).querySelector("svg");
  if (!svg) throw new Error(`StatusIndicator rendered no glyph for "${state}"`);
  return svg.className.baseVal;
}

describe("StatusIndicator", () => {
  it("says the state in words when there is nothing else to say it about", () => {
    render(<StatusIndicator state="scanning" />);

    expect(screen.getByText("Scanning")).toBeInTheDocument();
    // Visible, not hidden: the common case has to be readable by everyone, and
    // hidden-only text would put the words in front of screen readers alone.
    expect(indicator("scanning").querySelectorAll(".sr-only")).toHaveLength(0);
  });

  it("keeps the state in the name when the caller supplies the label", () => {
    render(<StatusIndicator state="error">Library</StatusIndicator>);

    const root = indicator("error");
    expect(screen.getByText("Library")).toBeInTheDocument();
    expect(root).toHaveTextContent("Error: Library");

    // The state word is hidden rather than dropped, so the label the caller
    // wanted on screen is what is on screen.
    const hidden = root.querySelector(".sr-only");
    if (!hidden) throw new Error("the state word was dropped when a label was supplied");
    expect(hidden).toHaveTextContent("Error:");
  });

  it("draws a different shape for every state", () => {
    // The whole answer to "what does a colour-blind user get": a different
    // drawing. A test that asserted four different background colours would
    // pass on a component that is unusable in greyscale.
    render(
      <>
        {STATES.map((state) => (
          <StatusIndicator key={state} state={state} />
        ))}
      </>,
    );

    const shapes = drawings();
    expect(shapes).toHaveLength(4);
    expect(new Set(shapes).size).toBe(4);
    for (const shape of shapes) expect(shape.length).toBeGreaterThan(0);
  });

  it("keeps the drawing out of the announcement", () => {
    render(<StatusIndicator state="offline" />);

    // "circle slash" is the shape's name, not the state's. The word beside it
    // is what a screen reader should be reading.
    expect(indicator("offline").querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("reports which state it was given, for every state", () => {
    render(
      <>
        {STATES.map((state) => (
          <StatusIndicator key={state} state={state} />
        ))}
      </>,
    );

    const reported = [...document.querySelectorAll<HTMLElement>("[data-slot='status-indicator']")];
    expect(reported.map((element) => element.dataset.state)).toEqual(STATES);
  });

  it("moves only the mark that has not settled, and stops on request", () => {
    // Motion is the third channel and the only one that can be taken away, so
    // it is spent on one state and switched off explicitly: it is Tailwind's
    // animation, not one of the `--motion-*` tokens, and so it gets no help
    // from the global reduced-motion rule.
    render(
      <>
        <StatusIndicator state="scanning" />
        <StatusIndicator state="ready" />
      </>,
    );

    expect(glyphClass("scanning")).toContain("animate-spin");
    expect(glyphClass("scanning")).toContain("motion-reduce:animate-none");
    expect(glyphClass("ready")).not.toContain("animate-spin");
  });

  it("takes a caller's className and passes DOM props through", () => {
    render(
      <StatusIndicator state="ready" className="text-xs" title="Drive is available">
        USB drive
      </StatusIndicator>,
    );

    const root = indicator("ready");
    expect(root.className).toContain("text-xs");
    expect(root.className).not.toContain("text-sm");
    expect(root).toHaveAttribute("title", "Drive is available");
  });
});
