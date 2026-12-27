/**
 * Optional native `libmpv` playback contract exposed by the desktop adapter.
 *
 * Web and memory platforms leave `PlatformAdapter.mpv` undefined so the
 * browser bundle stays completely free of desktop IPC code.
 */

import type { Unsubscribe } from "@luma/shared";

export interface MpvAvailability {
  readonly available: boolean;
  readonly version?: string;
  readonly apiVersion?: string;
  readonly libraryPath?: string;
  readonly hwdecSupported: boolean;
  readonly renderReady: boolean;
}

export interface MpvTrack {
  readonly id: number;
  readonly trackType: string;
  readonly title?: string | null;
  readonly lang?: string | null;
  readonly codec?: string | null;
  readonly selected: boolean;
  readonly default: boolean;
  readonly forced: boolean;
  readonly external: boolean;
  readonly image: boolean;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly fps?: number | null;
  readonly channels?: number | null;
  readonly sampleRate?: number | null;
}

export interface MpvChapter {
  readonly id: string;
  readonly title: string;
  readonly startTime: number;
  readonly endTime?: number | null;
}

export interface MpvSnapshot {
  readonly status: string;
  readonly position: number;
  readonly duration?: number | null;
  readonly bufferedEnd?: number | null;
  readonly volume: number;
  readonly muted: boolean;
  readonly rate: number;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly videoCodec?: string | null;
  readonly audioCodec?: string | null;
  readonly fileFormat?: string | null;
  readonly activeAudioId?: number | null;
  readonly activeSubId?: number | null;
  readonly activeSecondarySubId?: number | null;
  readonly tracks: readonly MpvTrack[];
  readonly chapters: readonly MpvChapter[];
}

export type MpvEvent =
  | { readonly type: "state-changed"; readonly status: string }
  | {
      readonly type: "time-update";
      readonly position: number;
      readonly duration?: number | null;
      readonly bufferedEnd?: number | null;
    }
  | {
      readonly type: "media-loaded";
      readonly duration?: number | null;
      readonly width?: number | null;
      readonly height?: number | null;
      readonly videoCodec?: string | null;
      readonly audioCodec?: string | null;
      readonly fileFormat?: string | null;
      readonly tracks: readonly MpvTrack[];
      readonly chapters: readonly MpvChapter[];
      readonly activeAudioId?: number | null;
      readonly activeSubId?: number | null;
      readonly activeSecondarySubId?: number | null;
    }
  | {
      readonly type: "tracks-changed";
      readonly tracks: readonly MpvTrack[];
      readonly activeAudioId?: number | null;
      readonly activeSubId?: number | null;
      readonly activeSecondarySubId?: number | null;
    }
  | { readonly type: "volume-changed"; readonly volume: number; readonly muted: boolean }
  | { readonly type: "rate-changed"; readonly rate: number }
  | { readonly type: "ended" }
  | { readonly type: "error"; readonly message: string; readonly code: number };

export type MpvLoadSource =
  | { readonly id: string }
  | { readonly path: string }
  | { readonly url: string };

export type MpvCommand =
  | { readonly action: "play" }
  | { readonly action: "pause" }
  | { readonly action: "stop" }
  | { readonly action: "seek"; readonly seconds: number }
  | { readonly action: "step-frames"; readonly delta: number }
  | { readonly action: "set-volume"; readonly volume: number }
  | { readonly action: "set-muted"; readonly muted: boolean }
  | { readonly action: "set-rate"; readonly rate: number }
  | { readonly action: "select-audio-track"; readonly id: number | null }
  | {
      readonly action: "select-subtitle-track";
      readonly id: number | null;
      readonly secondary?: boolean;
    };

export interface MpvViewport {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
  readonly bgHex?: string;
}

export interface MpvContract {
  /** Snapshot captured at desktop startup (refreshed via `status()`). */
  readonly availability: MpvAvailability;
  status(): Promise<MpvAvailability>;
  snapshot(): Promise<MpvSnapshot>;
  load(source: MpvLoadSource, autoplay?: boolean): Promise<MpvSnapshot>;
  command(cmd: MpvCommand): Promise<void>;
  setViewport(viewport: MpvViewport): Promise<void>;
  setVideoTransform(fit: "contain" | "cover" | "fill", rotation: number): Promise<void>;
  setOptions(options: { readonly hwdec?: boolean }): Promise<void>;
  captureFrame(): Promise<Uint8Array>;
  onEvent(handler: (event: MpvEvent) => void): Promise<Unsubscribe>;
  isWindowFullscreen(): Promise<boolean>;
  setWindowFullscreen(fullscreen: boolean): Promise<void>;
}
