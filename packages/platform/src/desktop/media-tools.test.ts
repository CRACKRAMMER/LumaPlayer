import { MediaError } from "@luma/media-core";
import { describe, expect, it, vi } from "vitest";
import type { MediaJobEvent } from "../contracts/media-tools";
import { createBridge } from "./bridge";
import { DesktopMediaTools } from "./media-tools";

describe("DesktopMediaTools", () => {
  it("probes media via probe_media and normalises with probeFromFfprobe", async () => {
    const bridge = createBridge({
      invoke: async (command) => {
        if (command === "media_tools") {
          return { probeEngine: "ffprobe", available: ["ffprobe", "ffmpeg", "thumbnail", "waveform"] } as never;
        }
        if (command === "probe_media") {
          return {
            format: { format_name: "matroska", duration: "12.5" },
            streams: [
              { index: 0, codec_type: "video", codec_name: "h264", width: 1280, height: 720 },
              { index: 1, codec_type: "audio", codec_name: "aac", channels: 2 },
            ],
          } as never;
        }
        throw new Error(`unexpected command ${command}`);
      },
    });

    const tools = await DesktopMediaTools.create(bridge);
    const result = await tools.probe({ path: "/movies/clip.mkv" }, "clip.mkv");
    expect(result.info.file.container).toBe("matroska");
    expect(result.tracks.video[0]?.codecId).toBe("h264");
    expect(result.tracks.audio[0]?.codecId).toBe("aac");
  });

  it("turns thumbnail and waveform IPC responses into Uint8Array", async () => {
    const bridge = createBridge({
      invoke: async (command) => {
        if (command === "media_tools") {
          return { probeEngine: "ffprobe", available: ["ffmpeg", "thumbnail", "waveform"] } as never;
        }
        if (command === "generate_thumbnail") return new Uint8Array([0xff, 0xd8, 0xff]) as never;
        if (command === "generate_waveform") return [0x89, 0x50, 0x4e, 0x47] as never;
        throw new Error(`unexpected command ${command}`);
      },
    });

    const tools = await DesktopMediaTools.create(bridge);
    expect(await tools.thumbnail({ path: "/movies/a.mp4" })).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    expect(await tools.waveform({ path: "/music/a.flac" })).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });

  it("tracks remux progress and resolves luma://media/<id> on done", async () => {
    let emitJob: ((event: { readonly payload: MediaJobEvent }) => void) | undefined;
    const cancelSpy = vi.fn(async () => true);

    const bridge = createBridge({
      invoke: async (command) => {
        if (command === "media_tools") {
          return { probeEngine: "ffprobe", available: ["ffprobe", "ffmpeg"] } as never;
        }
        if (command === "start_remux") return { jobId: "job-1" } as never;
        if (command === "cancel_job") return (await cancelSpy()) as never;
        throw new Error(`unexpected command ${command}`);
      },
      listen: async (_event, handler) => {
        emitJob = handler as typeof emitJob;
        return () => {
          emitJob = undefined;
        };
      },
    });

    const tools = await DesktopMediaTools.create(bridge);
    const seenProgress: number[] = [];
    const job = await tools.startRemux({ path: "/movies/a.mkv" }, "mp4", (sec) =>
      seenProgress.push(sec),
    );

    expect(job.jobId).toBe("job-1");
    emitJob?.({ payload: { type: "progress", jobId: "job-1", seconds: 4.5 } });
    emitJob?.({
      payload: { type: "done", jobId: "job-1", mediaId: "mabc123", subject: "a.mp4" },
    });

    const output = await job.done;
    expect(seenProgress).toEqual([4.5]);
    expect(output).toEqual({
      mediaId: "mabc123",
      streamUrl: "luma://media/mabc123",
      subject: "a.mp4",
    });

    expect(await job.cancel()).toBe(true);
    expect(cancelSpy).toHaveBeenCalledOnce();
  });

  it("maps failed conversion events to a MediaError", async () => {
    let emitJob: ((event: { readonly payload: MediaJobEvent }) => void) | undefined;

    const bridge = createBridge({
      invoke: async (command) => {
        if (command === "media_tools") {
          return { probeEngine: "ffprobe", available: ["ffmpeg"] } as never;
        }
        if (command === "start_transcode") return { jobId: "job-2" } as never;
        throw new Error(`unexpected command ${command}`);
      },
      listen: async (_event, handler) => {
        emitJob = handler as typeof emitJob;
        return () => undefined;
      },
    });

    const tools = await DesktopMediaTools.create(bridge);
    const job = await tools.startTranscode({ path: "/movies/a.mkv" }, { preset: "h264-balanced" });
    emitJob?.({
      payload: {
        type: "failed",
        jobId: "job-2",
        error: { kind: "tool", message: "ffmpeg exited with status 1." },
      },
    });

    await expect(job.done).rejects.toBeInstanceOf(MediaError);
  });
});
