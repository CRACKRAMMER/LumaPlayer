import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { Button } from "../button/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

/**
 * `delayDuration={0}` throughout.
 *
 * The delay is a product decision, not a behaviour: with the default 400ms every
 * test here would be a race between the assertion and a timer, and the one that
 * flaked would be reported as a broken tooltip. What is worth asserting is that
 * hover and focus both open it, which the delay does not change.
 */
function PlayTooltip({ delayDuration = 0 }: { delayDuration?: number }) {
  return (
    <TooltipProvider delayDuration={delayDuration}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button>Play</Button>
        </TooltipTrigger>
        <TooltipContent>Play the current item</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

describe("Tooltip", () => {
  it("is not rendered until the trigger is hovered", () => {
    render(<PlayTooltip />);

    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("appears on hover", async () => {
    render(<PlayTooltip />);

    await userEvent.hover(screen.getByRole("button", { name: "Play" }));

    expect(await screen.findByRole("tooltip")).toHaveTextContent("Play the current item");
  });

  it("appears on keyboard focus, not only on hover", async () => {
    // The reason this test exists: a tooltip that is hover-only is invisible to
    // anyone using a keyboard, and the label it carries — which is often the
    // only label an icon button has — is then simply unavailable to them. Tab
    // is the whole of the interaction; no pointer is involved anywhere.
    render(<PlayTooltip />);

    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Play" })).toHaveFocus();

    expect(await screen.findByRole("tooltip")).toHaveTextContent("Play the current item");
  });

  it("is announced as the trigger's description", async () => {
    render(<PlayTooltip />);
    const trigger = screen.getByRole("button", { name: "Play" });

    await userEvent.hover(trigger);
    await screen.findByRole("tooltip");

    // The name stays "Play" and the tooltip is a *description*: a tooltip that
    // replaced the name would make `getByRole("button", { name: "Play" })` — and
    // a screen reader's "Play, button" — stop working the moment it opened.
    expect(trigger).toHaveAccessibleName("Play");
    expect(trigger).toHaveAccessibleDescription("Play the current item");
  });

  it("is dismissed with Escape without moving focus", async () => {
    render(<PlayTooltip />);
    await userEvent.tab();
    const trigger = screen.getByRole("button", { name: "Play" });
    await screen.findByRole("tooltip");

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
    // A tooltip is not a thing to be in. Dismissing one must leave the keyboard
    // user exactly where they were, on the control they were about to press.
    expect(trigger).toHaveFocus();
  });

  it("says how it was opened, and where it was placed", async () => {
    render(<PlayTooltip />);
    const trigger = screen.getByRole("button", { name: "Play" });

    await userEvent.hover(trigger);
    // `delayed-open` for the pointer, `instant-open` for the keyboard: Radix
    // distinguishes the two so that a tooltip can animate differently when the
    // user waited for it than when they asked for it. The pointer test and the
    // focus test above both assert the tooltip; this asserts that the component
    // knows which of them happened.
    expect(await screen.findByRole("tooltip")).toHaveAttribute("data-state", "delayed-open");

    // `data-side` is the only honest way to assert placement in jsdom: the
    // element has no geometry, so "is it below the trigger" is a question about
    // a layout engine that is not running.
    expect(screen.getByRole("tooltip")).toHaveAttribute("data-side");
  });

  it("works with no provider above it", async () => {
    // Radix throws when a tooltip has no provider, and the throw is invisible
    // from the call site. A lone tooltip renders a provider of its own instead;
    // an app that wraps one at the root is still the one in charge, and its
    // shared delay budget is not shadowed.
    render(
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <Button>Play</Button>
        </TooltipTrigger>
        <TooltipContent>Play the current item</TooltipContent>
      </Tooltip>,
    );

    await userEvent.hover(screen.getByRole("button", { name: "Play" }));

    expect(await screen.findByRole("tooltip")).toBeInTheDocument();
  });
});
