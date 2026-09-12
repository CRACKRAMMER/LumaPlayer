/**
 * What this install of Luma can run (§ 十三).
 *
 * `web/capabilities.ts` answers the same question for a browser with a constant:
 * nothing. Here the answer comes from Rust, because it depends on whether
 * ffprobe and ffmpeg are present *on this machine*, and only the process that
 * looked for them knows. See `commands/media.rs`'s `media_tools` for why that is
 * a command and not a search performed per call.
 *
 * ## Why the answer is read once, at adapter construction
 *
 * `PlatformCapabilities.probeEngine` is part of a record the UI branches on
 * during its first render, and it is synchronous by contract. Discovering it
 * late would mean rendering a player that cannot probe and then correcting it —
 * a "Convert" button that appears and fails, or a control that never appears on
 * a machine that could have run it. So `createDesktopPlatformAdapter` is async:
 * it asks once, before anything is rendered, and every field of the capability
 * record is a fact rather than an assumption.
 *
 * `versions()` is a separate call because it costs two process spawns. See
 * `media_tool_versions`.
 */

import type { MediaToolName, MediaToolsContract, ProbeEngine } from "../contracts/media-tools";
import { MEDIA_TOOLS } from "../contracts/media-tools";
import type { Bridge } from "./bridge";

/** The shape `media_tools` returns. */
interface MediaToolReport {
  readonly probeEngine: string;
  readonly available: readonly string[];
}

export class DesktopMediaTools implements MediaToolsContract {
  private readonly bridge: Bridge;
  /** Resolved once; see the header. */
  readonly probeEngine: ProbeEngine;
  readonly available: readonly MediaToolName[];

  private constructor(bridge: Bridge, report: MediaToolReport) {
    this.bridge = bridge;
    this.probeEngine = readProbeEngine(report.probeEngine);
    // Filtered against the contract's own list rather than cast. The Rust side
    // sends the strings the contract defines, and a build that sent a tenth one
    // would be a mismatch between two files — which is exactly the kind of thing
    // that should show up as a missing feature rather than as a `never` cast
    // that type-checks and lies.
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
      // Diagnostics is a read-only report: a failure here is not a media
      // failure, and the caller renders "not reported" for a missing entry
      // either way.
      "unknown",
    );
    const versions: Partial<Record<MediaToolName, string>> = {};
    for (const [name, version] of Object.entries(found)) {
      if (isMediaToolName(name) && typeof version === "string") versions[name] = version;
    }
    return versions;
  }
}

/**
 * Read the engine name, refusing to trust one the contract does not define.
 *
 * `"none"` is the fallback rather than a throw: a shell reporting an engine
 * Luma does not know about is a version mismatch, and answering "no media tools"
 * is a working app with a hidden feature rather than one that will not start.
 */
function readProbeEngine(value: string): ProbeEngine {
  return value === "ffprobe" || value === "browser" ? value : "none";
}

function isMediaToolName(value: string): value is MediaToolName {
  return (MEDIA_TOOLS as readonly string[]).includes(value);
}
