/**
 * What this install of Luma can run (§ 十三) and the structured IPC wrappers
 * over Rust's ffprobe/ffmpeg commands (`probe_media`, `generate_thumbnail`,
 * `generate_waveform`, `start_remux`, `start_transcode`, `cancel_job`).
 *
 * `web/capabilities.ts` answers the same question for a browser with a constant:
 * nothing. Here the answer comes from Rust, because it depends on whether
 * ffprobe and ffmpeg are present *on this machine*, and only the process that
 * looked for them knows.
 */

import { MediaError, probeFromFfprobe, type ProbeResult } from "@luma/media-core";
import { titleFromFilename } from "@luma/shared";
import {
  MEDIA_TOOLS,
  type MediaJobEvent,
  type MediaJobHandle,
  type MediaToolName,
  type MediaToolSourceInput,
  type MediaToolsContract,
  type ProbeEngine,
  type RemuxContainer,
  type TranscodePreset,
} from "../contracts/media-tools";
import { toDesktopError, type Bridge } from "./bridge";
import { resolveMediaStreamUrl } from "./media-url";

const JOB_EVENT_NAME = "luma://job";

/** The shape `media_tools` returns. */
interface MediaToolReport {
  readonly probeEngine: string;
  readonly available: readonly string[];
}

interface StartedJobResponse {
  readonly jobId: string;
}

export class DesktopMediaTools implements MediaToolsContract {
  private readonly bridge: Bridge;
  /** Resolved once; see the header. */
  readonly probeEngine: ProbeEngine;
  readonly available: readonly MediaToolName[];

  private constructor(bridge: Bridge, report: MediaToolReport) {
    this.bridge = bridge;
    this.probeEngine = readProbeEngine(report.probeEngine);
    this.available = report.available.filter(isMediaToolName);
  }

  /** Ask the shell what it found. Throws only if the command itself fails. */
  static async create(bridge: Bridge): Promise<DesktopMediaTools> {
    const report = await bridge.call<MediaToolReport>("media_tools", undefined, "unknown");
    return new DesktopMediaTools(bridge, report);
  }

  async versions(): Promise<Partial<Record<MediaToolName, string>>> {
    const found = await this.bridge.call<Record<string, string>>(
      "media_tool_versions",
      undefined,
      "unknown",
    );
    const versions: Partial<Record<MediaToolName, string>> = {};
    for (const [name, version] of Object.entries(found)) {
      if (isMediaToolName(name) && typeof version === "string") versions[name] = version;
    }
    return versions;
  }

  async probe(source: MediaToolSourceInput, displayName: string): Promise<ProbeResult> {
    const raw = await this.bridge.call<unknown>(
      "probe_media",
      { request: { source: sanitizeSourceInput(source) } },
      "metadata",
    );
    return probeFromFfprobe(raw, displayName, {
      fallbackTitle: titleFromFilename(displayName),
      preserveRaw: true,
    });
  }

  async thumbnail(
    source: MediaToolSourceInput,
    options: { readonly atSeconds?: number; readonly width?: number } = {},
  ): Promise<Uint8Array> {
    const raw = await this.bridge.call<unknown>(
      "generate_thumbnail",
      {
        request: {
          source: sanitizeSourceInput(source),
          atSeconds: options.atSeconds ?? 5,
          width: options.width ?? 320,
        },
      },
      "transcode",
    );
    return toByteArray(raw);
  }

  async waveform(
    source: MediaToolSourceInput,
    options: { readonly width?: number; readonly height?: number } = {},
  ): Promise<Uint8Array> {
    const raw = await this.bridge.call<unknown>(
      "generate_waveform",
      {
        request: {
          source: sanitizeSourceInput(source),
          width: options.width ?? 800,
          height: options.height ?? 140,
        },
      },
      "transcode",
    );
    return toByteArray(raw);
  }

  async startRemux(
    source: MediaToolSourceInput,
    container: RemuxContainer,
    onProgress?: (seconds: number) => void,
  ): Promise<MediaJobHandle> {
    return this.runConversionJob(
      "start_remux",
      { request: { source: sanitizeSourceInput(source), container } },
      onProgress,
    );
  }

  async startTranscode(
    source: MediaToolSourceInput,
    options: {
      readonly preset: TranscodePreset;
      readonly audioTracks?: readonly number[];
      readonly subtitleTracks?: readonly number[];
    },
    onProgress?: (seconds: number) => void,
  ): Promise<MediaJobHandle> {
    return this.runConversionJob(
      "start_transcode",
      {
        request: {
          source: sanitizeSourceInput(source),
          preset: options.preset,
          audioTracks: [...(options.audioTracks ?? [])],
          subtitleTracks: [...(options.subtitleTracks ?? [])],
        },
      },
      onProgress,
    );
  }

  async cancelJob(jobId: string): Promise<boolean> {
    return this.bridge.call<boolean>("cancel_job", { request: { jobId } }, "unknown");
  }

  private async runConversionJob(
    command: "start_remux" | "start_transcode",
    args: Record<string, unknown>,
    onProgress?: (seconds: number) => void,
  ): Promise<MediaJobHandle> {
    const jobState: { jobId?: string; unlisten?: () => void; settled: boolean } = {
      settled: false,
    };
    const bufferedEvents: MediaJobEvent[] = [];

    let resolveDone!: (value: {
      readonly mediaId: string;
      readonly streamUrl: string;
      readonly subject: string;
    }) => void;
    let rejectDone!: (reason: unknown) => void;
    const done = new Promise<{
      readonly mediaId: string;
      readonly streamUrl: string;
      readonly subject: string;
    }>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    // Guard against unhandledRejection if an instant buffered failure rejects
    // `done` before the caller receives the handle and attaches its own catch.
    done.catch(() => undefined);

    const handleEvent = (event: MediaJobEvent): void => {
      if (jobState.jobId === undefined) {
        // An ultra-fast job can emit before `invoke` resolves with `jobId`.
        bufferedEvents.push(event);
        return;
      }
      if (event.jobId !== jobState.jobId || jobState.settled) return;

      switch (event.type) {
        case "progress":
          try {
            onProgress?.(event.seconds);
          } catch {
            // Listener failures must never stop job settlement or leak `unlisten`.
          }
          break;
        case "done":
          jobState.settled = true;
          jobState.unlisten?.();
          try {
            resolveDone({
              mediaId: event.mediaId,
              streamUrl: resolveMediaStreamUrl(event.mediaId, event.streamUrl),
              subject: event.subject,
            });
          } catch (error) {
            rejectDone(error);
          }
          break;
        case "failed":
          jobState.settled = true;
          jobState.unlisten?.();
          rejectDone(toDesktopError(event.error, "transcode"));
          break;
        case "cancelled":
          jobState.settled = true;
          jobState.unlisten?.();
          rejectDone(
            new MediaError("aborted", "The conversion job was cancelled.", { retryable: false }),
          );
          break;
      }
    };

    const unlisten = await this.bridge.listen<MediaJobEvent>(JOB_EVENT_NAME, handleEvent);
    jobState.unlisten = unlisten;

    let started: StartedJobResponse;
    try {
      started = await this.bridge.call<StartedJobResponse>(command, args, "transcode");
    } catch (error) {
      unlisten();
      throw error;
    }

    const jobId = started.jobId;
    jobState.jobId = jobId;
    for (const buffered of bufferedEvents) {
      handleEvent(buffered);
    }
    bufferedEvents.length = 0;

    return {
      jobId,
      cancel: () => this.cancelJob(jobId),
      done,
    };
  }
}

function sanitizeSourceInput(source: MediaToolSourceInput): MediaToolSourceInput {
  if ("id" in source) return { id: source.id };
  if ("url" in source) return { url: source.url };
  return { path: source.path };
}

function toByteArray(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return Uint8Array.from(raw);
  throw new MediaError("unknown", "The shell returned unreadable image bytes.", {
    retryable: false,
  });
}

function readProbeEngine(value: string): ProbeEngine {
  return value === "ffprobe" || value === "browser" ? value : "none";
}

function isMediaToolName(value: string): value is MediaToolName {
  return (MEDIA_TOOLS as readonly string[]).includes(value);
}
