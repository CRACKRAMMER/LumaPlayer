import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "../button/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

/**
 * A dialog shaped like the ones the app will have, so that each test below says
 * what it is about by overriding one thing rather than by pasting its own
 * fixture. A trigger that is a `Button` on purpose: `asChild` is how every
 * caller will write it, and it is the path where props and refs have to survive
 * a merge.
 */
function RenameDialog({
  onOpenChange,
  open,
}: {
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>Rename</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Rename playlist</DialogTitle>
        <DialogDescription>The files stay where they are; only the name changes.</DialogDescription>
        <Button>Save</Button>
      </DialogContent>
    </Dialog>
  );
}

describe("Dialog", () => {
  it("renders nothing until the trigger is pressed", () => {
    render(<RenameDialog />);

    // Not "hidden": a dialog that is merely invisible still traps focus and
    // still holds a trigger's `aria-controls` pointing at a live element.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rename" })).toHaveAttribute(
      "aria-haspopup",
      "dialog",
    );
  });

  it("opens with its title as the accessible name", async () => {
    render(<RenameDialog />);
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));

    // Named by the title rather than by a description or nothing at all — this
    // is what a screen reader announces on arrival, and it is why `DialogTitle`
    // is not optional in practice.
    expect(screen.getByRole("dialog", { name: "Rename playlist" })).toHaveAttribute(
      "data-state",
      "open",
    );
  });

  it("describes itself with the description", async () => {
    render(<RenameDialog />);
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));

    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
      "The files stay where they are; only the name changes.",
    );
  });

  it("moves focus into the dialog when it opens", async () => {
    render(<RenameDialog />);
    const trigger = screen.getByRole("button", { name: "Rename" });
    trigger.focus();

    await userEvent.click(trigger);

    const dialog = screen.getByRole("dialog");
    // Focus lands on the first thing inside that can take it, not on the
    // dialog's own container and not left behind on the trigger. A dialog whose
    // focus stays on the page behind it lets a keyboard user type into a form
    // they cannot see.
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    render(<RenameDialog />);
    const trigger = screen.getByRole("button", { name: "Rename" });
    await userEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The restore matters as much as the close: without it, focus falls to the
    // document and the tab order restarts from the top of the page, which is a
    // keyboard user losing their place in a list of 400 tracks.
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("keeps focus inside while it is open", async () => {
    render(<RenameDialog />);
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog");

    // Round the focusable elements more than once: the failure this catches is
    // the tab that leaves the dialog and lands on the page underneath, which
    // only happens at the edges.
    for (let step = 0; step < 4; step += 1) {
      await userEvent.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
  });

  it("closes from the dismiss button in the corner", async () => {
    render(<RenameDialog />);
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));

    // The corner button has no text, so its name is the only thing identifying
    // it — and it is the one string this package writes itself.
    await userEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes from a close button the caller placed", async () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog defaultOpen onOpenChange={onOpenChange}>
        <DialogContent showClose={false}>
          <DialogTitle>Discard changes?</DialogTitle>
          <DialogDescription>This cannot be undone.</DialogDescription>
          <DialogClose asChild>
            <Button>Cancel</Button>
          </DialogClose>
        </DialogContent>
      </Dialog>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("omits the dismiss button when asked to", () => {
    render(
      <Dialog defaultOpen>
        <DialogContent showClose={false}>
          <DialogTitle>Discard changes?</DialogTitle>
          <DialogDescription>This cannot be undone.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  });

  it("closes when the scrim is clicked", async () => {
    render(<RenameDialog />);
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));

    const scrim = document.querySelector('[data-slot="dialog-overlay"]');
    expect(scrim).toBeInTheDocument();

    // `pointerEventsCheck: 0` because the check is about CSS and this is about
    // behaviour: while a modal dialog is open Radix sets `pointer-events: none`
    // on the page, so a real browser delivers this click to the element *under*
    // the scrim. Radix's listener is on the document either way, and jsdom has
    // no hit-testing to reproduce that, so user-event's guard is turned off for
    // this one call rather than the assertion being dropped.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(scrim as HTMLElement);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("reports where it is presented", async () => {
    render(<RenameDialog />);
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));

    // The presentation is the only thing `Dialog`, `Drawer` and `BottomSheet`
    // disagree about, so it is the thing worth stating in the DOM.
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-presentation", "center");
    expect(dialog).toHaveAttribute("data-slot", "dialog-content");
  });

  it("lets a controlled caller keep it closed", async () => {
    const onOpenChange = vi.fn();
    render(<RenameDialog open={false} onOpenChange={onOpenChange} />);

    await userEvent.click(screen.getByRole("button", { name: "Rename" }));

    // The click is reported and nothing else happens, because the prop is the
    // truth. A dialog that opened anyway would be a component fighting its
    // caller over who owns the state.
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
