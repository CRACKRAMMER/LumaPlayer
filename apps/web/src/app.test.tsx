import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryPlatformAdapter } from "@luma/platform/memory";

import { App } from "./app";
import { LOCALE_STORAGE_KEY } from "./lib/i18n";
import { createSession, type LumaSession } from "./lib/session";

// The first render loads lazy screens and builds accessible names for the
// whole shell. Keep the longer budget local to these integration tests.
describe("App shell", { timeout: 15_000 }, () => {
  let session: LumaSession;

  beforeEach(() => {
    localStorage.clear();
    window.location.hash = "";
    session = createSession({ platform: createMemoryPlatformAdapter() });
  });

  afterEach(async () => {
    window.location.hash = "";
    await session.dispose();
  });

  it("offers the picker for an expired history file instead of attempting a broken replay", async () => {
    const picker = vi.spyOn(session.platform.dialogs, "openFiles").mockResolvedValue([]);
    await session.library.recordPlay({
      mediaId: "handle:expired",
      title: "Moved.mp4",
      sourceRef: { kind: "handle", location: "handle:expired" },
    });
    render(<App session={session} />);
    const sidebar = screen.getByRole("navigation", { name: "Toggle navigation" });
    fireEvent.click(within(sidebar).getByRole("button", { name: "History" }));
    const row = (await screen.findByText("Moved.mp4")).closest("li")!;
    expect(within(row).queryByRole("button", { name: "Play" })).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Open file" }));
    expect(picker).toHaveBeenCalledOnce();
    expect(session.player.controller.getQueue().entries).toHaveLength(0);
  });

  it("navigates across sidebar screens and switches EN <-> zh-CN at runtime", async () => {
    render(<App session={session} />);

    expect(screen.getByRole("heading", { level: 2, name: "Library" })).toBeInTheDocument();
    expect(await screen.findByText("No library folders yet")).toBeInTheDocument();

    const sidebar = screen.getByRole("navigation", { name: "Toggle navigation" });
    fireEvent.click(sidebar.querySelector('button[aria-label="Playlists"]')!);
    expect(await screen.findByRole("heading", { level: 2, name: "Playlists" })).toBeInTheDocument();

    fireEvent.click(sidebar.querySelector('button[aria-label="History"]')!);
    expect(await screen.findByRole("heading", { level: 2, name: "History" })).toBeInTheDocument();

    fireEvent.click(sidebar.querySelector('button[aria-label="Settings & Diagnostics"]')!);
    expect(
      await screen.findByRole("heading", { level: 2, name: "Settings & Diagnostics" }),
    ).toBeInTheDocument();

    const langBtn = document.querySelector('[data-slot="language-toggle"]') as HTMLButtonElement;
    expect(langBtn).toBeTruthy();
    fireEvent.click(langBtn);

    expect(
      await screen.findByRole("heading", { level: 2, name: "设置与诊断" }),
    ).toBeInTheDocument();
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-CN");

    fireEvent.click(langBtn);
    expect(
      await screen.findByRole("heading", { level: 2, name: "Settings & Diagnostics" }),
    ).toBeInTheDocument();
  });

  it("validates URL schemes in Open URL dialog and allows valid https URLs", async () => {
    render(<App session={session} />);

    fireEvent.click(await screen.findByRole("button", { name: "Open URL" }));
    const dialog = await screen.findByRole("dialog");

    const input = dialog.querySelector("#luma-open-url-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.submit(input.form!);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter a valid http:// or https:// media URL.",
    );

    fireEvent.change(input, { target: { value: "https://example.com/demo.mp4" } });
    fireEvent.submit(input.form!);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByRole("button", { name: "Back to library" }, { timeout: 5_000 }),
    ).toBeInTheDocument();
  });

  it("opens Command Palette on Ctrl+K and executes commands", async () => {
    render(<App session={session} />);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    const paletteDialog = await screen.findByRole("dialog");
    expect(paletteDialog).toBeInTheDocument();

    const input = paletteDialog.querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "History" } });
    const historyOption = await screen.findByRole("option", { name: /History/i });
    fireEvent.click(historyOption);

    expect(await screen.findByRole("heading", { level: 2, name: "History" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/history");
  });

  it("initialises from URL hash routes and renders a skip-to-main landmark link", async () => {
    window.location.hash = "#/settings";
    render(<App session={session} />);

    expect(
      await screen.findByRole("heading", { level: 2, name: "Settings & Diagnostics" }),
    ).toBeInTheDocument();
    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(skip).toHaveAttribute("href", "#luma-main");
    expect(document.getElementById("luma-main")).toBeTruthy();
  });
});
