import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { filePathSource, urlSource, type MediaSource } from "@luma/media-core";
import type { MediaJobHandle, MediaToolsContract } from "@luma/platform";
import { createMemoryPlatformAdapter } from "@luma/platform/memory";
import { createDeferred } from "@luma/shared";
import { ToastProvider } from "@luma/ui";

import { inspectAndPlan } from "../lib/playback-plan-runner";
import { createSession } from "../lib/session";
import { MediaInspectorDrawer } from "./media-inspector-drawer";

const source = filePathSource("/movies/first.mkv", { origin: "picker" });
const next = filePathSource("/movies/next.mkv", { origin: "picker" });
const output = { mediaId: "out", streamUrl: "media://local/out", subject: "first" };

async function setup() {
  const started = createDeferred<MediaJobHandle>();
  const done = createDeferred<Awaited<MediaJobHandle["done"]>>();
  const cancel = vi.fn(async () => true);
  const handle = { jobId: "1", cancel, done: done.promise };
  const mediaTools: MediaToolsContract = {
    available: ["ffmpeg"],
    probeEngine: "none",
    versions: async () => ({}),
    startRemux() {
      expect(this).toBe(mediaTools);
      return started.promise;
    },
    startTranscode() {
      expect(this).toBe(mediaTools);
      return started.promise;
    },
  };
  const platform = { ...createMemoryPlatformAdapter(), kind: "desktop" as const, mediaTools };
  const session = createSession({ platform });
  const report = await inspectAndPlan(source, platform);
  const onConverted = vi.fn(async (_source: MediaSource, _streamUrl: string) => {});
  const view = (current: MediaSource) => (
    <ToastProvider>
      <MediaInspectorDrawer
        open
        onOpenChange={() => {}}
        session={session}
        source={current}
        report={report}
        onConverted={onConverted}
      />
    </ToastProvider>
  );
  const { rerender, unmount } = render(view(source));
  const change = (current: MediaSource) => rerender(view(current));
  const remux = () => fireEvent.click(screen.getByText(/Remux to MP4/));
  const start = () => act(async () => started.resolve(handle));
  return { session, change, unmount, done, cancel, onConverted, remux, start };
}

describe("media conversion jobs", () => {
  it("does not expose conversions for a remote source or a mismatched report", async () => {
    const { change } = await setup();
    change(urlSource("https://example.com/movie.mkv", { origin: "url" }));
    expect(screen.queryByText(/Remux to MP4/)).toBeNull();
    change(next);
    expect(screen.queryByText(/Transcode to H.264/)).toBeNull();
  });

  it("cancels a late handle and consumes cancellation and completion failures", async () => {
    const { remux, start, cancel, done, onConverted } = await setup();
    remux();
    expect(screen.getByRole("progressbar", { name: "Converting…" })).not.toHaveAttribute(
      "aria-valuenow",
    );
    fireEvent.click(screen.getByText("Cancel job"));
    cancel.mockRejectedValueOnce(new Error("already stopped"));
    await start();
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => done.reject(new Error("cancelled")));
    expect(onConverted).not.toHaveBeenCalled();
    expect(screen.getByText("Conversion cancelled.")).toBeInTheDocument();
    expect(screen.queryByText(/Conversion failed/)).toBeNull();
  });

  it("keeps an active conversion running when the drawer unmounts and cancels it on session dispose", async () => {
    const { session, remux, start, unmount, cancel, done, onConverted } = await setup();
    remux();
    await start();
    unmount();
    // Closing the inspector drawer must not silently cancel background FFmpeg work.
    expect(cancel).not.toHaveBeenCalled();

    await act(async () => {
      await session.dispose();
    });
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => done.resolve(output));
    expect(onConverted).not.toHaveBeenCalled();
  });

  it("discards a job when the source changes before start returns", async () => {
    const { remux, start, change, cancel, done, onConverted } = await setup();
    remux();
    change(next);
    await start();
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => done.resolve(output));
    expect(onConverted).not.toHaveBeenCalled();
    expect(screen.queryByText(/Media conversion finished/)).toBeNull();
  });

  it("announces success only after the player switches to the output", async () => {
    const { start, done, onConverted } = await setup();
    const opened = createDeferred<void>();
    onConverted.mockReturnValueOnce(opened.promise);
    fireEvent.click(screen.getByText(/Transcode to H.264/));
    await start();
    await act(async () => done.resolve(output));
    expect(onConverted).toHaveBeenCalledWith(source, output.streamUrl);
    expect(screen.queryByText(/Media conversion finished/)).toBeNull();
    expect(screen.getByText("Cancel job")).toBeDisabled();
    await act(async () => opened.resolve());
    expect(screen.getByText(/Media conversion finished/)).toBeInTheDocument();
    expect(screen.getByText("Converted & Playing")).toBeInTheDocument();
  });

  it("reports a playback switch failure and allows retry", async () => {
    const { remux, start, done, onConverted } = await setup();
    onConverted.mockRejectedValueOnce(new Error("cannot open output"));
    remux();
    await start();
    await act(async () => done.resolve(output));
    expect(screen.queryByText(/Media conversion finished/)).toBeNull();
    expect(screen.getByText(/Conversion failed: cannot open output/)).toBeInTheDocument();
    expect(screen.getByText(/Remux to MP4/)).toBeEnabled();
  });
});
