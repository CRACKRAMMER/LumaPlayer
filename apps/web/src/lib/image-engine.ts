import {
  EMPTY_TRACKS,
  MediaError,
  isMediaError,
  isRetryable,
  resolveTarget,
  type MediaSource,
  type MediaTracks,
} from "@luma/media-core";
import {
  DEFAULT_RATE_RANGE,
  IDLE_PLAYBACK,
  PLAYER_EVENT_NAMES,
  captureDiagnostics,
  destroyedError,
  reducePlayback,
  type BufferedRange,
  type CaptureDiagnostics,
  type EngineCapabilities,
  type EngineLoadOptions,
  type EngineQuality,
  type LocalSourceResolver,
  type PlaybackEngine,
  type PlaybackEvent,
  type PlaybackListener,
  type PlaybackState,
  type PlayerEvent,
  type PlayerEvents,
} from "@luma/player-core";
import { Emitter } from "@luma/shared";

import { imageFormatLabel } from "./playback-plan-runner";

export const IMAGE_ENGINE_ID = "image";

export interface ImageEngineOptions {
  readonly element: HTMLImageElement;
  readonly resolveLocalSource?: LocalSourceResolver;
}

export function createImageEngine(options: ImageEngineOptions): ImagePlaybackEngine {
  return new ImagePlaybackEngine(options);
}

/**
 * Native raster image playback engine implementing `PlaybackEngine` over an
 * `HTMLImageElement`.
 *
 * Uses a finite synthetic duration (`1`) in the playback state machine so
 * `isLive(state)` is always `false` and the shared `PlayerController` never
 * treats a still image as an infinite live broadcast.
 */
export class ImagePlaybackEngine implements PlaybackEngine {
  private readonly element: HTMLImageElement;
  private readonly resolveLocalSource: LocalSourceResolver | undefined;
  private readonly emitter = new Emitter<PlayerEvents>();
  private readonly subscribers = new Set<PlaybackListener>();

  private state: PlaybackState = IDLE_PLAYBACK;
  private destroyed = false;
  private loadGeneration = 0;
  private source: MediaSource | undefined;
  private objectUrl: string | undefined;
  private dimensions: { readonly width: number; readonly height: number } | undefined;
  private captureFailure: CaptureDiagnostics | undefined;
  private detachActiveListeners: (() => void) | undefined;

  constructor(options: ImageEngineOptions) {
    this.element = options.element;
    this.resolveLocalSource = options.resolveLocalSource;

    this.emitter.onAny(PLAYER_EVENT_NAMES, (type, payload) => {
      for (const listener of [...this.subscribers]) {
        try {
          listener({ type, payload } as PlayerEvent);
        } catch {
          // Subscriber errors must not break engine lifecycle.
        }
      }
    });
  }

  getCapabilities(): EngineCapabilities {
    return {
      id: IMAGE_ENGINE_ID,
      frameStep: "unsupported",
      frameAccurate: "unsupported",
      screenshot: typeof document !== "undefined" ? "supported" : "unsupported",
      pictureInPicture: "unsupported",
      fullscreen:
        typeof this.element.requestFullscreen === "function" ? "supported" : "unsupported",
      audioTrackSelection: "unsupported",
      subtitleTrackSelection: "unsupported",
      qualitySelection: "unsupported",
      rateRange: DEFAULT_RATE_RANGE,
      localFileAccess: "supported",
    };
  }

  getState(): PlaybackState {
    return this.state;
  }

  getTracks(): MediaTracks {
    if (this.destroyed || this.source === undefined || this.dimensions === undefined) {
      return EMPTY_TRACKS;
    }
    return {
      video: [
        {
          id: "image:0",
          type: "video",
          index: 0,
          codec: imageFormatLabel(this.source),
          width: this.dimensions.width,
          height: this.dimensions.height,
          dynamicRange: "sdr",
          isDefault: true,
          isForced: false,
          isAttachedPicture: false,
        },
      ],
      audio: [],
      subtitle: [],
      chapters: [],
    };
  }

  getBuffered(): readonly BufferedRange[] {
    return [];
  }

  getQualities(): readonly EngineQuality[] {
    return [];
  }

  describeCaptureFailure(): CaptureDiagnostics | undefined {
    return this.captureFailure;
  }

  async load(source: MediaSource, _options: EngineLoadOptions = {}): Promise<void> {
    this.assertAlive();

    const generation = ++this.loadGeneration;
    this.clearListeners();
    this.source = source;
    this.dimensions = undefined;
    this.captureFailure = undefined;

    this.emit("source-changed", { source });
    this.drive({ type: "load", source });

    let createdObjectUrl: string | undefined;
    try {
      const resolved = await this.resolveUrl(source);
      this.assertAlive();
      if (generation !== this.loadGeneration) return;

      let url: string;
      if (typeof resolved === "string") {
        this.revokeObjectUrl();
        url = resolved;
      } else {
        url = this.createObjectUrl(resolved);
        createdObjectUrl = url;
      }

      const target = resolveTarget(source);
      this.element.alt = target.displayName;
      this.element.decoding = "async";

      let settled = false;
      const onLoad = (): void => {
        if (settled || this.destroyed || generation !== this.loadGeneration) return;
        settled = true;
        this.clearListeners();
        const width = this.element.naturalWidth;
        const height = this.element.naturalHeight;
        if (width > 0 && height > 0) {
          this.dimensions = { width, height };
        }
        this.drive({ type: "loaded", duration: 1 });
        this.emit("media-loaded", {
          source,
          duration: 1,
          tracks: this.getTracks(),
        });
      };

      const onError = (): void => {
        if (settled || this.destroyed || generation !== this.loadGeneration) return;
        settled = true;
        this.clearListeners();
        const mediaError = new MediaError(
          "decode",
          `Could not decode image "${target.displayName}".`,
          { details: { engine: IMAGE_ENGINE_ID } },
        );
        this.drive({ type: "load-failed", error: mediaError });
        this.emit("error", { error: mediaError, retryable: isRetryable(mediaError) });
      };

      this.element.addEventListener("load", onLoad);
      this.element.addEventListener("error", onError);
      this.detachActiveListeners = () => {
        this.element.removeEventListener("load", onLoad);
        this.element.removeEventListener("error", onError);
      };

      this.element.src = url;
      if (this.element.complete && this.element.naturalWidth > 0) {
        queueMicrotask(onLoad);
      }
    } catch (error) {
      if (createdObjectUrl !== undefined && this.objectUrl === createdObjectUrl) {
        this.revokeObjectUrl();
      }
      if (generation !== this.loadGeneration) return;
      this.revokeObjectUrl();
      const mediaError = isMediaError(error)
        ? error
        : new MediaError(
            "unknown",
            error instanceof Error ? error.message : "This image could not be opened.",
            { cause: error, details: { engine: IMAGE_ENGINE_ID } },
          );
      this.drive({ type: "load-failed", error: mediaError });
      this.emit("error", { error: mediaError, retryable: isRetryable(mediaError) });
      throw mediaError;
    }
  }

  async play(): Promise<void> {
    this.assertAlive();
  }

  async pause(): Promise<void> {
    this.assertAlive();
  }

  async stop(): Promise<void> {
    this.assertAlive();
    this.drive({ type: "stop" });
  }

  async seek(_time: number): Promise<void> {
    this.assertAlive();
  }

  async stepFrames(_count: number): Promise<void> {
    this.assertAlive();
    throw new MediaError("unsupported-format", "Frame stepping is not available for still images.", {
      details: { engine: IMAGE_ENGINE_ID },
    });
  }

  async setVolume(_volume: number): Promise<void> {
    this.assertAlive();
  }

  async setMuted(_muted: boolean): Promise<void> {
    this.assertAlive();
  }

  async setRate(_rate: number): Promise<void> {
    this.assertAlive();
  }

  async selectAudioTrack(_id: string): Promise<void> {
    this.assertAlive();
  }

  async selectSubtitleTrack(_id: string | null): Promise<void> {
    this.assertAlive();
  }

  async selectQuality(_id: string | null): Promise<void> {
    this.assertAlive();
  }

  async captureFrame(): Promise<Blob | undefined> {
    this.assertAlive();
    if (typeof document === "undefined") {
      this.captureFailure = captureDiagnostics("not-supported");
      return undefined;
    }
    const width = this.element.naturalWidth;
    const height = this.element.naturalHeight;
    if (!(width > 0 && height > 0)) {
      this.captureFailure = captureDiagnostics("not-ready");
      return undefined;
    }
    try {
      return await this.encodeImageToPng(this.element, width, height);
    } catch (error) {
      if (error instanceof DOMException && error.name === "SecurityError") {
        // Desktop loopback / custom-scheme images load without `crossOrigin` to avoid
        // opaque-origin rejections; retry capture by fetching the local media URL directly.
        const src = this.element.currentSrc || this.element.src;
        if (
          src.startsWith("http://127.0.0.1:") ||
          src.startsWith("luma:") ||
          src.startsWith("http://luma.localhost/")
        ) {
          const fallback = await this.captureViaLocalFetch(src);
          if (fallback !== undefined) {
            this.captureFailure = undefined;
            return fallback;
          }
        }
        this.captureFailure = captureDiagnostics("cross-origin");
      } else {
        this.captureFailure = captureDiagnostics("not-supported");
      }
      return undefined;
    }
  }

  private async encodeImageToPng(
    img: HTMLImageElement,
    width: number,
    height: number,
  ): Promise<Blob | undefined> {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      this.captureFailure = captureDiagnostics("not-supported");
      return undefined;
    }
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), "image/png");
    });
    if (blob === null) {
      this.captureFailure = captureDiagnostics("not-supported");
      return undefined;
    }
    this.captureFailure = undefined;
    return blob;
  }

  private async captureViaLocalFetch(url: string): Promise<Blob | undefined> {
    try {
      const response = await fetch(url);
      if (!response.ok) return undefined;
      const fetched = await response.blob();
      if (fetched.type === "image/png") return fetched;
      const objectUrl = URL.createObjectURL(fetched);
      try {
        const temp = document.createElement("img");
        await new Promise<void>((resolve, reject) => {
          temp.addEventListener("load", () => resolve(), { once: true });
          temp.addEventListener("error", () => reject(new Error("load failed")), { once: true });
          temp.src = objectUrl;
        });
        if (!(temp.naturalWidth > 0 && temp.naturalHeight > 0)) return undefined;
        return await this.encodeImageToPng(temp, temp.naturalWidth, temp.naturalHeight);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch {
      return undefined;
    }
  }

  async enterFullscreen(): Promise<void> {
    this.assertAlive();
    if (typeof this.element.requestFullscreen === "function") {
      await this.element.requestFullscreen();
    }
  }

  async exitFullscreen(): Promise<void> {
    this.assertAlive();
    if (typeof document !== "undefined" && document.fullscreenElement) {
      await document.exitFullscreen();
    }
  }

  async enterPictureInPicture(): Promise<void> {
    this.assertAlive();
    throw new MediaError(
      "unsupported-format",
      "Picture in picture is not available for still images.",
      { details: { engine: IMAGE_ENGINE_ID } },
    );
  }

  async exitPictureInPicture(): Promise<void> {
    this.assertAlive();
  }

  subscribe(listener: PlaybackListener): () => void {
    if (this.destroyed) return () => {};
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.loadGeneration += 1;
    this.clearListeners();
    this.element.removeAttribute("src");
    this.element.alt = "";
    this.revokeObjectUrl();

    const previous = this.state;
    this.state = IDLE_PLAYBACK;
    if (previous.status !== "idle") {
      this.emitter.emit("state-changed", {
        state: IDLE_PLAYBACK,
        previous,
        reason: "engine-destroyed",
      });
    }

    this.subscribers.clear();
    this.emitter.removeAllListeners();
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw destroyedError(IMAGE_ENGINE_ID);
    }
  }

  private clearListeners(): void {
    this.detachActiveListeners?.();
    this.detachActiveListeners = undefined;
  }

  private createObjectUrl(blob: Blob): string {
    this.revokeObjectUrl();
    const url = URL.createObjectURL(blob);
    this.objectUrl = url;
    return url;
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl !== undefined) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = undefined;
    }
  }

  private async resolveUrl(source: MediaSource): Promise<string | Blob> {
    const resolved = resolveTarget(source);
    switch (resolved.kind) {
      case "url":
        return resolved.url;
      case "blob":
        return resolved.blob;
      case "memory": {
        const raw =
          resolved.data instanceof Uint8Array ? resolved.data : new Uint8Array(resolved.data);
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        return new Blob(
          [copy.buffer],
          resolved.mimeType === undefined ? undefined : { type: resolved.mimeType },
        );
      }
      case "file": {
        if (this.resolveLocalSource === undefined) {
          throw new MediaError(
            "permission",
            "This runtime cannot read a local file path directly.",
            { details: { engine: IMAGE_ENGINE_ID, path: resolved.path } },
          );
        }
        const answer = await this.resolveLocalSource(resolved);
        if (answer === undefined) {
          throw new MediaError("file-not-found", `Could not access "${resolved.displayName}".`, {
            details: { engine: IMAGE_ENGINE_ID },
          });
        }
        return answer;
      }
      case "handle": {
        if (this.resolveLocalSource !== undefined) {
          const answer = await this.resolveLocalSource(resolved);
          if (answer !== undefined) return answer;
        }
        return resolved.handle.getFile();
      }
    }
  }

  private drive(event: PlaybackEvent): void {
    if (this.destroyed) return;
    const transition = reducePlayback(this.state, event);
    if (transition.outcome !== "applied") return;
    const previous = this.state;
    this.state = transition.state;
    this.emit("state-changed", {
      state: transition.state,
      previous,
      reason: event.type,
    });
  }

  private emit<Name extends keyof PlayerEvents>(name: Name, payload: PlayerEvents[Name]): void {
    if (this.destroyed) return;
    this.emitter.emit(name, payload);
  }
}
