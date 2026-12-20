import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { urlSource } from "@luma/media-core";
import { createMemoryPlatformAdapter } from "@luma/platform/memory";
import { I18nProvider } from "../lib/i18n";
import { createSession } from "../lib/session";
import { parseSeekTime, TimeNavigation } from "./time-navigation";

const first = urlSource("https://example.test/one.mp4", { origin: "url" });
const second = urlSource("https://example.test/two.mp4", { origin: "url" });

function setup(duration = 300) {
  const session = createSession({ platform: createMemoryPlatformAdapter() });
  const controller = session.player.controller;
  vi.spyOn(controller, "getState").mockReturnValue({ status: "paused", duration, position: 75.5 });
  const seek = vi.spyOn(controller, "seek").mockResolvedValue();
  const view = (source = first) => <TimeNavigation session={session} source={source} />;
  return { session, seek, view };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("time navigation", () => {
  it.each([
    [" 75 ", 75],
    ["1:02", 62],
    ["72:30", 4350],
    ["01:02:03", 3723],
    ["0：19.5", 19.5],
  ] as const)("parses %s", (input, seconds) => {
    expect(parseSeekTime(input)).toBe(seconds);
  });

  it.each(["", "-1", "1e3", "1:60", "1:65:00", "1::05", "1:00:00:00", "Infinity"])(
    "rejects %s",
    (input) => {
      expect(parseSeekTime(input)).toBeUndefined();
    },
  );

  it("validates the duration and closes only after a successful seek", async () => {
    const { seek, view } = setup();
    render(view());
    fireEvent.keyDown(document, { key: "t", ctrlKey: true });
    const input = screen.getByLabelText("Go to time");
    const submit = (value: string) => {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Go" }));
    };
    submit("5:01");
    expect(screen.getByRole("alert")).toHaveTextContent(/5:00/);
    expect(seek).not.toHaveBeenCalled();
    seek.mockRejectedValueOnce(new Error("test"));
    submit("1:00");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not seek");
    submit("1:23");
    expect(seek).toHaveBeenLastCalledWith(83);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps sorted timestamps for the current session and media, with seek and removal", async () => {
    const { view, seek } = setup();
    const { rerender } = render(view());
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Time & bookmarks" }));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Bookmark current time" }));
    expect(screen.getByRole("button", { name: "Bookmark current time" })).toBeDisabled();
    rerender(setup().view());
    open();
    expect(screen.queryByRole("button", { name: "1:15" })).toBeNull();
    rerender(view(second));
    open();
    expect(screen.queryByRole("button", { name: "1:15" })).toBeNull();
    rerender(view());
    open();
    fireEvent.click(screen.getByRole("button", { name: "1:15" }));
    expect(seek).toHaveBeenCalledWith(75);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    open();
    fireEvent.click(screen.getByRole("button", { name: "Delete bookmark 1:15" }));
    expect(screen.queryByRole("button", { name: "1:15" })).toBeNull();
  });

  it("does not steal the shortcut from text fields or another modal", () => {
    const { view } = setup();
    const { rerender } = render(
      <>
        <input aria-label="Search" />
        {view()}
      </>,
    );
    expect(fireEvent.keyDown(screen.getByLabelText("Search"), { key: "t", ctrlKey: true })).toBe(
      true,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(
      <>
        <div role="dialog" />
        {view()}
      </>,
    );
    expect(fireEvent.keyDown(document, { key: "t", ctrlKey: true })).toBe(true);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("disables navigation and its shortcut for live media", () => {
    const { view } = setup(Infinity);
    render(<I18nProvider initialLocale="zh-CN">{view()}</I18nProvider>);
    expect(screen.getByRole("button", { name: "时间与书签" })).toBeDisabled();
    expect(fireEvent.keyDown(document, { key: "t", ctrlKey: true })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
