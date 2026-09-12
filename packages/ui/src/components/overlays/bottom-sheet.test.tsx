import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { Button } from "../button/button";
import {
  BottomSheet,
  BottomSheetClose,
  BottomSheetContent,
  BottomSheetDescription,
  BottomSheetTitle,
  BottomSheetTrigger,
} from "./bottom-sheet";

function TrackSheet() {
  return (
    <BottomSheet>
      <BottomSheetTrigger asChild>
        <Button>Track options</Button>
      </BottomSheetTrigger>
      <BottomSheetContent>
        <BottomSheetTitle>Add to playlist</BottomSheetTitle>
        <BottomSheetDescription>Choose where this track goes.</BottomSheetDescription>
        <BottomSheetClose asChild>
          <Button>Cancel</Button>
        </BottomSheetClose>
      </BottomSheetContent>
    </BottomSheet>
  );
}

describe("BottomSheet", () => {
  it("is a dialog on the bottom edge", async () => {
    render(<TrackSheet />);
    await userEvent.click(screen.getByRole("button", { name: "Track options" }));

    expect(screen.getByRole("dialog", { name: "Add to playlist" })).toHaveAttribute(
      "data-presentation",
      "bottom",
    );
    expect(screen.getByRole("dialog")).toHaveAttribute("data-slot", "bottom-sheet-content");
  });

  it("describes itself with the description", async () => {
    render(<TrackSheet />);
    await userEvent.click(screen.getByRole("button", { name: "Track options" }));

    expect(screen.getByRole("dialog")).toHaveAccessibleDescription("Choose where this track goes.");
  });

  it("closes on Escape and gives focus back to the trigger", async () => {
    render(<TrackSheet />);
    const trigger = screen.getByRole("button", { name: "Track options" });
    await userEvent.click(trigger);

    // There is no drag-to-dismiss here, so the keyboard path is not merely an
    // alternative to the pointer one — on a sheet it is the only dismissal that
    // does not need a target the user has to find first.
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("is dismissed by the caller's own close button", async () => {
    render(<TrackSheet />);
    await userEvent.click(screen.getByRole("button", { name: "Track options" }));

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the page behind it out of the accessibility tree", async () => {
    render(<TrackSheet />);
    expect(screen.getByRole("button", { name: "Track options" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Track options" }));

    expect(screen.queryByRole("button", { name: "Track options" })).not.toBeInTheDocument();
  });
});
