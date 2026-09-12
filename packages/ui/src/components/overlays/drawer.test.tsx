import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { Button } from "../button/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from "./drawer";

function FiltersDrawer({ side }: { side?: "left" | "right" }) {
  return (
    <Drawer>
      <DrawerTrigger asChild>
        <Button>Filters</Button>
      </DrawerTrigger>
      <DrawerContent side={side}>
        <DrawerTitle>Filters</DrawerTitle>
        <DrawerDescription>Narrow the library down.</DrawerDescription>
      </DrawerContent>
    </Drawer>
  );
}

describe("Drawer", () => {
  it("is a dialog on the right edge by default", async () => {
    render(<FiltersDrawer />);
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    expect(screen.getByRole("dialog", { name: "Filters" })).toHaveAttribute(
      "data-presentation",
      "right",
    );
    expect(screen.getByRole("dialog")).toHaveAttribute("data-slot", "drawer-content");
  });

  it("moves to the other edge when asked, and looks different there", async () => {
    const { unmount } = render(<FiltersDrawer side="left" />);
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    const left = screen.getByRole("dialog").className;
    expect(screen.getByRole("dialog")).toHaveAttribute("data-presentation", "left");
    unmount();

    render(<FiltersDrawer side="right" />);
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    const right = screen.getByRole("dialog").className;

    // Asserting that the two differ rather than that either contains a
    // particular class: which edge a drawer is on is the contract, and how that
    // edge is spelled in Tailwind is not.
    expect(left).not.toBe(right);
  });

  it("traps focus and gives it back, because it is the dialog primitive", async () => {
    render(<FiltersDrawer />);
    const trigger = screen.getByRole("button", { name: "Filters" });
    await userEvent.click(trigger);

    const panel = screen.getByRole("dialog");
    for (let step = 0; step < 3; step += 1) {
      await userEvent.tab();
      expect(panel).toContainElement(document.activeElement as HTMLElement);
    }

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("hides the page behind it from assistive technology", async () => {
    render(<FiltersDrawer />);
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    // The trigger is still in the DOM and still clickable; it is out of the
    // accessibility tree. That is the whole difference between a drawer and a
    // panel, and it arrives from Radix's modal dialog rather than from anything
    // this file does — which is the point of the drawer being a dialog.
    expect(screen.queryByRole("button", { name: "Filters" })).not.toBeInTheDocument();
  });

  it("is dismissed from the corner button", async () => {
    render(<FiltersDrawer />);
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    await userEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("uses the same scrim as a dialog", async () => {
    render(<FiltersDrawer />);
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeInTheDocument();
  });
});
