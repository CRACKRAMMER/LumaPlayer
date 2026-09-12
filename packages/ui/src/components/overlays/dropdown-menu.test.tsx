import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "../button/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./dropdown-menu";

/**
 * A menu with the parts a real one has: an item, an item that cannot be chosen,
 * a rule, and a submenu of exclusive choices. The disabled item is load-bearing
 * — the most common way a menu is broken is that the arrow keys walk onto
 * something that cannot be picked.
 */
function TrackMenu({
  onPlay,
  onSpeedChange,
  speed = "normal",
}: {
  onPlay?: () => void;
  onSpeedChange?: (speed: string) => void;
  speed?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>Track menu</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>This track</DropdownMenuLabel>
        <DropdownMenuItem onSelect={onPlay}>Play now</DropdownMenuItem>
        <DropdownMenuItem disabled>Shuffle</DropdownMenuItem>
        <DropdownMenuItem>Add to queue</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Speed</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup value={speed} onValueChange={onSpeedChange}>
              <DropdownMenuRadioItem value="normal">Normal</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="fast">1.5x</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Open the menu the way a mouse would, which is the case with no initial highlight. */
async function openMenu() {
  await userEvent.click(screen.getByRole("button", { name: "Track menu" }));
  return screen.getByRole("menu");
}

describe("DropdownMenu", () => {
  it("renders no menu until the trigger is pressed", () => {
    render(<TrackMenu />);

    const trigger = screen.getByRole("button", { name: "Track menu" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // `aria-haspopup` is what tells a screen reader that this button opens
    // something, and which kind of thing.
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("opens on the trigger with its items and its label", async () => {
    render(<TrackMenu />);
    const trigger = screen.getByRole("button", { name: "Track menu" });
    await userEvent.click(trigger);

    const menu = screen.getByRole("menu");
    expect(menu).toHaveAttribute("data-state", "open");
    expect(menu).toHaveAttribute("data-slot", "dropdown-menu-content");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: "Play now" })).toBeInTheDocument();

    // A menu is modal while it is open, so the page behind it leaves the
    // accessibility tree: arrowing down the menu must not also be arrowing down
    // whatever the menu covers. The element is still there — it is only hidden
    // from the roles query, which is what a screen reader sees.
    expect(screen.queryByRole("button", { name: "Track menu" })).not.toBeInTheDocument();
    expect(trigger).toBeInTheDocument();
  });

  it("is navigated with the arrow keys, and skips what cannot be chosen", async () => {
    render(<TrackMenu />);
    await openMenu();

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Play now" })).toHaveFocus();

    // Past the disabled item, not onto it. A highlight that lands on "Shuffle"
    // and does nothing when Enter is pressed is the failure this catches, and it
    // is invisible to anyone who only ever clicks.
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Add to queue" })).toHaveFocus();

    await userEvent.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Play now" })).toHaveFocus();
  });

  it("chooses the focused item with Enter and closes", async () => {
    const onPlay = vi.fn();
    render(<TrackMenu onPlay={onPlay} />);
    const trigger = screen.getByRole("button", { name: "Track menu" });
    await openMenu();

    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Enter}");

    expect(onPlay).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    // Focus goes back to the button the menu came from, so the keyboard user is
    // where they left off rather than at the top of the page.
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("closes on Escape without choosing anything", async () => {
    const onPlay = vi.fn();
    render(<TrackMenu onPlay={onPlay} />);
    const trigger = screen.getByRole("button", { name: "Track menu" });
    await openMenu();

    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Escape}");

    expect(onPlay).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("opens a submenu with the right arrow key", async () => {
    render(<TrackMenu />);
    await openMenu();

    // Two items, then the submenu's own trigger — which is an item as far as the
    // arrow keys are concerned.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Speed" })).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");

    // A second menu, not a replacement: the parent stays open so the user can
    // see where they came from.
    await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(2));
    expect(screen.getByRole("menuitemradio", { name: "Normal" })).toBeInTheDocument();
  });

  it("reports which of an exclusive set is chosen", async () => {
    const onSpeedChange = vi.fn();
    render(<TrackMenu speed="normal" onSpeedChange={onSpeedChange} />);
    await openMenu();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(2));

    // The choice is announced as a choice and as the current one, which is the
    // entire reason a radio item is not a plain item with a tick next to it.
    expect(screen.getByRole("menuitemradio", { name: "Normal" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "1.5x" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onSpeedChange).toHaveBeenCalledWith("fast");
  });

  it("lets a controlled caller keep it closed", async () => {
    const onOpenChange = vi.fn();
    render(
      <DropdownMenu open={false} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button>Track menu</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Play now</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Track menu" }));

    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
