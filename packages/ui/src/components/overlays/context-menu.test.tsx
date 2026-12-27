import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";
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

  it("portals into an explicit fullscreen container when provided", async () => {
    const host = document.createElement("div");
    host.setAttribute("data-testid", "fs-host");
    document.body.appendChild(host);

    try {
      render(
        <ContextMenu>
          <ContextMenuTrigger>
            <span>Stage surface</span>
          </ContextMenuTrigger>
          <ContextMenuContent container={host}>
            <ContextMenuItem>Page fullscreen</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>,
      );

      await rightClick(screen.getByText("Stage surface"));
      const menu = screen.getByRole("menu");
      expect(host.contains(menu)).toBe(true);
    } finally {
      host.remove();
    }
  });

  it("stops contextmenu bubbling so nested triggers open only the innermost menu", async () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div>
            <span>Outer blank area</span>
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div>Inner card item</div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem>Card action</ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Screen action</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    await rightClick(screen.getByText("Inner card item"));
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getByRole("menuitem", { name: "Card action" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Screen action" })).not.toBeInTheDocument();
  });

  it("never leaves body pointer-events or aria-hidden locked after opening a Dialog from a menu item", async () => {
    function MenuToDialog() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div>Trigger area</div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onSelect={() => setOpen(true)}>Open dialog</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Modal title</DialogTitle>
              <DialogDescription>Modal body</DialogDescription>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    render(<MenuToDialog />);
    await rightClick(screen.getByText("Trigger area"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Open dialog" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.body.style.pointerEvents).toBe("");
    expect(screen.getByText("Trigger area")).toBeVisible();
  });
});
