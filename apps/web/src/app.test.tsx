import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMemoryPlatformAdapter } from "@luma/platform/memory";

import { App } from "./app";
import { LOCALE_STORAGE_KEY } from "./lib/i18n";
import { createSession, type LumaSession } from "./lib/session";

describe("App shell", () => {
  let session: LumaSession;

  beforeEach(() => {
    localStorage.clear();
    session = createSession({ platform: createMemoryPlatformAdapter() });
  });

  afterEach(async () => {
    await session.dispose();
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

    fireEvent.click(screen.getByRole("button", { name: "Open URL" }));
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
    expect(await screen.findByRole("button", { name: "Back to library" })).toBeInTheDocument();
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
  });
});
