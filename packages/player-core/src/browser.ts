import { blobSource, urlSource } from "@luma/media-core";
import { PlayerController } from "./controller";
import { mediaControls } from "./controller/media-controls";
import { createWebEngine } from "./engines/web";

export interface BrowserPlayback {
  readonly surface: HTMLMediaElement;
  readonly controller: {
    getSnapshot(): {
      position: number;
      duration: number;
      playing: boolean;
      volume: number;
      muted: boolean;
      rate: number;
      canPlay: boolean;
      canSeek: boolean;
      busy: boolean;
      ended: boolean;
      buffered: number;
      error: string | undefined;
      sourceId: string | undefined;
    };
    subscribe(listener: () => void): () => void;
    play(): Promise<void>;
    pause(): Promise<void>;
    stop(): Promise<void>;
    seek(seconds: number): Promise<void>;
    setRate(value: number): Promise<void>;
    setVolume(value: number): Promise<void>;
    setMuted(value: boolean): Promise<void>;
  };
  open(src: string | Blob, autoplay?: boolean): Promise<void>;
  destroy(): Promise<void>;
}

/** One explicitly typed progressive session. The host owns its lifetime. */
export function createBrowserPlayback(kind: "audio" | "video"): BrowserPlayback {
  const surface = document.createElement(kind);
  if (surface instanceof HTMLVideoElement) surface.playsInline = true;
  const player = new PlayerController({
    engine: createWebEngine({ element: surface }),
    autoplay: false,
  });
  return {
    surface,
    controller: mediaControls(player),
    open: (src, autoplay = false) =>
      player.openSource(
        typeof src === "string"
          ? urlSource(src, { origin: "url" })
          : blobSource(src, { origin: "picker" }),
        { autoplay },
      ),
    destroy: () => player.destroy(),
  };
}
