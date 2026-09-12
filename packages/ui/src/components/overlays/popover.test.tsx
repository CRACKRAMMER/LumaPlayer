import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "../button/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "./popover";

function SpeedPopover({
  open,
  onOpenChange,
  onSeek,
}: {
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  onSeek?: () => void;
}) {
  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button>Playback speed</Button>
        </PopoverTrigger>
        <PopoverContent>
          <p>1.0x</p>
          <PopoverClose asChild>
            <Button>Done</Button>
          </PopoverClose>
        </PopoverContent>
      </Popover>
      <Button onClick={onSeek}>Seek to end</Button>
    </>
  );
}

describe("Popover", () => {
  it("renders nothing until the trigger is pressed", () => {
    render(<SpeedPopover />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Playback speed" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("opens on click and points its trigger at itself", async () => {
    render(<SpeedPopover />);
    const trigger = screen.getByRole("button", { name: "Playback speed" });

    await userEvent.click(trigger);

    const panel = screen.getByRole("dialog");
    expect(panel).toHaveAttribute("data-state", "open");
    expect(panel).toHaveAttribute("data-slot", "popover-content");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    // `aria-controls` is only useful if it resolves. Asserting the attribute
    // exists would pass for an id pointing at nothing.
    expect(document.getElementById(trigger.getAttribute("aria-controls") ?? "")).toBe(panel);
  });

  it("closes on Escape and gives focus back to the trigger", async () => {
    render(<SpeedPopover />);
    const trigger = screen.getByRole("button", { name: "Playback speed" });
    await userEvent.click(trigger);

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("closes when the press lands somewhere else on the page", async () => {
    render(<SpeedPopover />);
    await userEvent.click(screen.getByRole("button", { name: "Playback speed" }));

    await userEvent.click(document.body);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes from a close button the caller placed", async () => {
    render(<SpeedPopover />);
    await userEvent.click(screen.getByRole("button", { name: "Playback speed" }));

    await userEvent.click(screen.getByRole("button", { name: "Done" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("leaves the page behind it usable, unlike a dialog", async () => {
    const onSeek = vi.fn();
    render(<SpeedPopover onSeek={onSeek} />);
    const trigger = screen.getByRole("button", { name: "Playback speed" });
    await userEvent.click(trigger);

    // The distinction the component exists to draw: a popover is not modal. The
    // trigger is still in the accessibility tree, where `Dialog` takes the whole
    // page out of it — asking for a speed is not the same as silencing the
    // screen behind the question.
    expect(trigger).toBeInTheDocument();

    // And the page really is live, not merely legible: the press reaches the
    // control it landed on, and the popover gets out of the way without being
    // asked to. A dialog would have closed *instead of* passing it on.
    await userEvent.click(screen.getByRole("button", { name: "Seek to end" }));

    expect(onSeek).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("lets a controlled caller keep it closed", async () => {
    const onOpenChange = vi.fn();
    render(<SpeedPopover open={false} onOpenChange={onOpenChange} />);

    await userEvent.click(screen.getByRole("button", { name: "Playback speed" }));

    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
