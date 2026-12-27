import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blobSource, urlSource } from "@luma/media-core";
import { createMemoryPlatformAdapter } from "@luma/platform/memory";
import { ToastProvider } from "@luma/ui";
import { I18nProvider } from "../lib/i18n";
import { createSession, type LumaSession } from "../lib/session";
import { QueueDrawer } from "./queue-drawer";

describe("QueueDrawer", () => {
  let session: LumaSession;
  const temporary = {
    id: "a",
    source: blobSource(new Blob(["track"]), { origin: "picker", displayName: "临时" }),
  };
  const stream = {
    id: "b",
    source: urlSource("https://example.org/song.mp3", { origin: "url", displayName: "歌曲" }),
  };

  beforeEach(() => {
    session = createSession({ platform: createMemoryPlatformAdapter() });
  });
  afterEach(async () => {
    await session.dispose();
  });
  function show() {
    const saved = vi.fn();
    render(
      <I18nProvider initialLocale="zh-CN">
        <ToastProvider>
          <QueueDrawer session={session} open onOpenChange={() => {}} onPlaylistSaved={saved} />
        </ToastProvider>
      </I18nProvider>,
    );
    return saved;
  }
  it("has no destructive actions or duplicate close control on an empty queue", () => {
    show();
    expect(screen.queryByRole("button", { name: "清空队列" })).toBeNull();
    expect(screen.queryByRole("button", { name: "保存为列表" })).toBeNull();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });
  it("explains temporary files and disables saving when none can be persisted", () => {
    session.player.controller.enqueue(temporary);
    show();
    expect(screen.getByRole("button", { name: "保存为列表" })).toBeDisabled();
    expect(screen.getByText(/1 项临时文件/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "随机播放" })).toBeDisabled();
  });
  it("offers explicit partial saving and translated accessible controls for mixed queues", async () => {
    session.player.controller.enqueue([temporary, stream]);
    const saved = show();
    expect(screen.getByRole("button", { name: "上移「临时」" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "从队列移除「歌曲」" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "仅保存 1 项" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    const [list] = await session.library.playlistSummaries();
    expect(list?.entryCount).toBe(1);
  });

  it("asks for confirmation in an accessible alertdialog before clearing the queue", async () => {
    session.player.controller.enqueue([temporary, stream]);
    show();

    fireEvent.click(screen.getByRole("button", { name: "清空队列" }));
    const confirmDialog = await screen.findByRole("alertdialog");
    expect(confirmDialog).toBeInTheDocument();

    // Queue remains intact if the user cancels.
    const cancelBtn = screen.getByRole("button", { name: "取消" });
    expect(document.activeElement).toBe(cancelBtn);
    fireEvent.click(cancelBtn);
    expect(session.player.controller.getQueue().entries).toHaveLength(2);

    // Reopen and confirm deletion.
    fireEvent.click(screen.getByRole("button", { name: "清空队列" }));
    const confirmDialogAgain = await screen.findByRole("alertdialog");
    const confirmBtns = Array.from(confirmDialogAgain.querySelectorAll("button")).filter(
      (btn) => btn.textContent?.trim() === "清空队列",
    );
    expect(confirmBtns).toHaveLength(1);
    fireEvent.click(confirmBtns[0]!);
    expect(session.player.controller.getQueue().entries).toHaveLength(0);
  });
});
