import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

/**
 * Tests for the tab set.
 *
 * Radix owns the tab list's keyboard model, so what is worth asserting is the
 * contract this file adds on top of it and the parts a caller's markup decides:
 * that a tab and its panel are named by each other, that the active tab is
 * marked with the same `data-state` a consumer's stylesheet keys off, that a
 * disabled tab cannot be reached, and that all three of those survive a
 * controlled caller driving the value from outside.
 *
 * The roving tabindex gets a test of its own because it is the property that is
 * invisible until it is gone: a tab list where every tab is a Tab stop still
 * works with a mouse and is unusable with a keyboard.
 */

const Library = () => (
  <Tabs defaultValue="tracks">
    <TabsList aria-label="Library sections">
      <TabsTrigger value="tracks">Tracks</TabsTrigger>
      <TabsTrigger value="albums">Albums</TabsTrigger>
      <TabsTrigger value="artists" disabled>
        Artists
      </TabsTrigger>
    </TabsList>
    <TabsContent value="tracks">Track list</TabsContent>
    <TabsContent value="albums">Album grid</TabsContent>
    <TabsContent value="artists">Artist list</TabsContent>
  </Tabs>
);

describe("Tabs", () => {
  it("renders a named tab list whose tabs are reachable by role and name", () => {
    render(<Library />);

    // The list has no name of its own: a screen reader announces a tablist by
    // name, so it is the caller's `aria-label` that makes this one findable.
    expect(screen.getByRole("tablist", { name: "Library sections" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(screen.getByRole("tab", { name: "Tracks" })).toBeInTheDocument();
  });

  it("marks the selected tab and shows only its panel", () => {
    render(<Library />);

    const selected = screen.getByRole("tab", { name: "Tracks" });
    expect(selected).toHaveAttribute("aria-selected", "true");
    // `data-state` is the styling contract a consumer's CSS keys off, and it is
    // the one Radix documents — so the marker is asserted, not a class string.
    expect(selected).toHaveAttribute("data-state", "active");
    expect(screen.getByRole("tab", { name: "Albums" })).toHaveAttribute("data-state", "inactive");

    expect(screen.getByRole("tabpanel")).toHaveTextContent("Track list");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Tracks");
  });

  it("shows the panel of the tab that was clicked", async () => {
    render(<Library />);

    await userEvent.click(screen.getByRole("tab", { name: "Albums" }));

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent("Album grid");
    // The pairing a reader depends on: the panel is named by its tab, and the
    // tab says which panel it controls.
    expect(panel).toHaveAccessibleName("Albums");
    expect(screen.getByRole("tab", { name: "Albums" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("Track list")).not.toBeInTheDocument();
  });

  it("is one tab stop, with the arrow keys moving inside it", async () => {
    render(<Library />);

    await userEvent.tab();
    expect(screen.getByRole("tab", { name: "Tracks" })).toHaveFocus();

    // The roving tabindex: one stop for the whole list, and the arrows move
    // within it. Every tab having `tabIndex={0}` would still pass every mouse
    // test in this file and would be a keyboard user's detour on every tab stop.
    const stops = screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0);
    expect(stops).toHaveLength(1);

    // Activation is automatic by default, so arrowing selects as it goes — which
    // is right for a local view and why `activationMode` is passed through.
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Albums" })).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Album grid");
  });

  it("skips a disabled tab instead of landing on it", async () => {
    render(<Library />);

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.keyboard("{ArrowRight}");

    // A tab the arrow keys can reach but not activate is a dead end: focus is
    // never left on the disabled one, whichever way Radix wraps from here.
    expect(screen.getByRole("tab", { name: "Artists" })).not.toHaveFocus();
    expect(screen.queryByText("Artist list")).not.toBeInTheDocument();
  });

  it("does not activate a disabled tab when it is clicked", async () => {
    render(<Library />);

    await userEvent.click(screen.getByRole("tab", { name: "Artists" }));

    expect(screen.getByRole("tabpanel")).toHaveTextContent("Track list");
    expect(screen.getByRole("tab", { name: "Artists" })).toHaveAttribute("aria-selected", "false");
  });

  it("jumps to the ends of the list with Home and End", async () => {
    render(<Library />);

    await userEvent.tab();
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Album grid");

    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Track list");
  });

  it("reports the new value to a controlled caller, and renders what it is given", async () => {
    const onValueChange = vi.fn();

    function Controlled() {
      const [value, setValue] = useState("tracks");
      return (
        <Tabs
          value={value}
          onValueChange={(next) => {
            setValue(next);
            onValueChange(next);
          }}
        >
          <TabsList aria-label="Library sections">
            <TabsTrigger value="tracks">Tracks</TabsTrigger>
            <TabsTrigger value="albums">Albums</TabsTrigger>
          </TabsList>
          <TabsContent value="tracks">Track list</TabsContent>
          <TabsContent value="albums">Album grid</TabsContent>
        </Tabs>
      );
    }

    const { rerender } = render(<Controlled />);
    await userEvent.click(screen.getByRole("tab", { name: "Albums" }));

    expect(onValueChange).toHaveBeenCalledWith("albums");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Album grid");

    // A controlled caller can also move the selection without a click, which is
    // the case a component that mirrored Radix's value into its own state
    // would get wrong.
    rerender(
      <Tabs value="tracks">
        <TabsList aria-label="Library sections">
          <TabsTrigger value="tracks">Tracks</TabsTrigger>
          <TabsTrigger value="albums">Albums</TabsTrigger>
        </TabsList>
        <TabsContent value="tracks">Track list</TabsContent>
        <TabsContent value="albums">Album grid</TabsContent>
      </Tabs>,
    );
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Track list");
  });

  it("marks its parts, so a consumer can reach them from a stylesheet", () => {
    const { container } = render(<Library />);

    expect(container.querySelector('[data-slot="tabs"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="tabs-list"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="tabs-trigger"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="tabs-content"]')).not.toBeNull();
  });

  it("lets a caller override a default the two would otherwise fight over", () => {
    // The panel's own `mt-4` and the caller's `mt-10` both set one property;
    // `cn` resolves it so the caller's intent survives.
    render(
      <Tabs defaultValue="tracks">
        <TabsList aria-label="Library sections">
          <TabsTrigger value="tracks">Tracks</TabsTrigger>
        </TabsList>
        <TabsContent value="tracks" className="mt-10">
          Track list
        </TabsContent>
      </Tabs>,
    );

    const classes = screen.getByRole("tabpanel").className;
    expect(classes).toContain("mt-10");
    expect(classes).not.toContain("mt-4");
  });
});
