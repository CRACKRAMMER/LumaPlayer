import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./context-menu";

function TrackRow({ onAdd }: { onAdd?: () => void }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger>
        <span>Nightfall — 4:32</span>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel>This track</ContextMenuLabel>
        <ContextMenuItem onSelect={onAdd}>Add to queue</ContextMenuItem>
        <ContextMenuItem disabled>Shuffle</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem>Show in folder</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * The right button, without a click.
 *
 * `userEvent.click` is left-only, and a right-click is not a click that happens
 * to use another button — the platform fires `contextmenu` and no `click` at
 * all. So the pointer is driven directly, and the assertion that it produces no
 * `click` is part of what is being tested.
 */
async function rightClick(element: Element) {
  await userEvent.pointer({ keys: "[MouseRight]", target: element });
}

describe("ContextMenu", () => {
  it("stays closed for a left click", async () => {
    render(<TrackRow />);

    await userEvent.click(screen.getByText("Nightfall — 4:32"));

    // The row's ordinary click is its ordinary click. A context menu that opened
    // on both buttons would make selecting a row impossible.
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("opens on a right click with its items", async () => {
    render(<TrackRow />);

    await rightClick(screen.getByText("Nightfall — 4:32"));

    expect(screen.getByRole("menu")).toHaveAttribute("data-slot", "context-menu-content");
    expect(screen.getByRole("menuitem", { name: "Add to queue" })).toBeInTheDocument();
  });

  it("is the same menu as a dropdown, navigated the same way", async () => {
    render(<TrackRow />);
    await rightClick(screen.getByText("Nightfall — 4:32"));

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Add to queue" })).toHaveFocus();

    // Over the disabled item, not onto it.
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Show in folder" })).toHaveFocus();

    await userEvent.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Add to queue" })).toHaveFocus();
  });

  it("chooses the focused item with Enter and closes", async () => {
    const onAdd = vi.fn();
    render(<TrackRow onAdd={onAdd} />);
    await rightClick(screen.getByText("Nightfall — 4:32"));

    await userEvent.keyboard("{ArrowDown}{Enter}");

    expect(onAdd).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("closes on Escape without choosing anything", async () => {
    const onAdd = vi.fn();
    render(<TrackRow onAdd={onAdd} />);
    await rightClick(screen.getByText("Nightfall — 4:32"));

    await userEvent.keyboard("{Escape}");

    expect(onAdd).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});
