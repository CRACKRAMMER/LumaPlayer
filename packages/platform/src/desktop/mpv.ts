/**
 * Tauri IPC implementation of `MpvContract` backed by Rust's `commands::mpv`.
 */

import type { Unsubscribe } from "@luma/shared";

import type {
  MpvAvailability,
  MpvCommand,
  MpvContract,
  MpvEvent,
  MpvLoadSource,
  MpvSnapshot,
  MpvViewport,
} from "../contracts/mpv";
import type { Bridge } from "./bridge";

const MPV_EVENT = "luma://mpv-event";

const UNAVAILABLE: MpvAvailability = {
  available: false,
  hwdecSupported: false,
  renderReady: false,
};

function normaliseAvailability(raw: unknown): MpvAvailability {
  if (typeof raw !== "object" || raw === null) return UNAVAILABLE;
  const r = raw as Record<string, unknown>;
  return {
    available: r["available"] === true,
    ...(typeof r["version"] === "string" && r["version"] !== "" ? { version: r["version"] } : {}),
    ...(typeof r["apiVersion"] === "string" && r["apiVersion"] !== ""
      ? { apiVersion: r["apiVersion"] }
      : {}),
    ...(typeof r["libraryPath"] === "string" && r["libraryPath"] !== ""
      ? { libraryPath: r["libraryPath"] }
      : {}),
    hwdecSupported: r["hwdecSupported"] === true,
    renderReady: r["renderReady"] === true,
  };
}

export class DesktopMpvAdapter implements MpvContract {
  private readonly bridge: Bridge;
  private cachedAvailability: MpvAvailability;
  private requestId = 0;

  private constructor(bridge: Bridge, initial: MpvAvailability) {
    this.bridge = bridge;
    this.cachedAvailability = initial;
  }

  static async create(bridge: Bridge): Promise<DesktopMpvAdapter> {
    try {
      const raw = await bridge.call<unknown>("mpv_status", undefined, "unknown");
      return new DesktopMpvAdapter(bridge, normaliseAvailability(raw));
    } catch {
      return new DesktopMpvAdapter(bridge, UNAVAILABLE);
    }
  }

  get availability(): MpvAvailability {
    return this.cachedAvailability;
  }

  async status(): Promise<MpvAvailability> {
    try {
      const raw = await this.bridge.call<unknown>("mpv_status", undefined, "unknown");
      const next = normaliseAvailability(raw);
      this.cachedAvailability = next;
      return next;
    } catch {
      this.cachedAvailability = UNAVAILABLE;
      return UNAVAILABLE;
    }
  }

  async snapshot(): Promise<MpvSnapshot> {
    return this.bridge.call<MpvSnapshot>("mpv_snapshot", undefined, "decode");
  }

  async load(source: MpvLoadSource, autoplay = true): Promise<MpvSnapshot> {
    return this.bridge.call<MpvSnapshot>(
      "mpv_load",
      { request: { source, autoplay, requestId: ++this.requestId } },
      "decode",
    );
  }

  async command(cmd: MpvCommand): Promise<void> {
    if (cmd.action === "stop") this.requestId += 1;
    await this.bridge.call<void>("mpv_command", { request: cmd }, "decode");
  }

  async setViewport(viewport: MpvViewport): Promise<void> {
    await this.bridge.call<void>(
      "mpv_set_viewport",
      {
        request: {
          x: Math.round(viewport.x),
          y: Math.round(viewport.y),
          width: Math.max(0, Math.round(viewport.width)),
          height: Math.max(0, Math.round(viewport.height)),
          visible: viewport.visible,
          ...(viewport.bgHex === undefined ? {} : { bgHex: viewport.bgHex }),
        },
      },
      "unknown",
    );
  }

  async setVideoTransform(fit: "contain" | "cover" | "fill", rotation: number): Promise<void> {
    await this.bridge.call<void>(
      "mpv_set_video_transform",
      { request: { fit, rotation } },
      "unknown",
    );
  }

  async setOptions(options: { readonly hwdec?: boolean }): Promise<void> {
    await this.bridge.call<void>("mpv_set_options", { request: options }, "unknown");
  }

  async captureFrame(): Promise<Uint8Array> {
    const raw = await this.bridge.call<ArrayBuffer | Uint8Array | readonly number[]>(
      "mpv_capture_frame",
      undefined,
      "decode",
    );
    if (raw instanceof Uint8Array) return raw;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    return Uint8Array.from(raw);
  }

  onEvent(handler: (event: MpvEvent) => void): Promise<Unsubscribe> {
    return this.bridge.listen<MpvEvent & { requestId: number }>(MPV_EVENT, (event) => {
      if (event.requestId === this.requestId) handler(event);
    });
  }

  async isWindowFullscreen(): Promise<boolean> {
    return this.bridge.call<boolean>("is_window_fullscreen", undefined, "unknown");
  }

  async setWindowFullscreen(fullscreen: boolean): Promise<void> {
    await this.bridge.call<void>("set_window_fullscreen", { fullscreen }, "unknown");
  }
}
