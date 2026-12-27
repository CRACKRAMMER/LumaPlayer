/**
 * Native desktop playback engine driving `libmpv` over `@luma/platform`'s `MpvContract`.
 *
 * Implements the exact same `PlaybackEngine` contract as `WebPlaybackEngine` and
 * `ImagePlaybackEngine`, so the shared `PlayerController`, queue, resume store,
 * dual subtitles, keyboard shortcuts, and HUD work seamlessly with zero
 * duplication across WebView and native `libmpv` playback.
 */

import {
  EMPTY_TRACKS,
  MediaError,
  isMediaError,
  isRetryable,
  resolveTarget,
  type AudioTrack,
  type Chapter,
  type MediaSource,
  type MediaTracks,
  type SubtitleTrack,
  type VideoTrack,
} from "@luma/media-core";
import type { MpvChapter, MpvContract, MpvEvent, MpvLoadSource, MpvTrack } from "@luma/platform";
import {
  IDLE_PLAYBACK,
  LIVE_DURATION,
  PLAYER_EVENT_NAMES,
  captureDiagnostics,
  clampRate,
  clampVolume,
  destroyedError,
  reducePlayback,
  type BufferedRange,
  type CaptureDiagnostics,
  type EngineCapabilities,
  type EngineLoadOptions,
  type EngineQuality,
  type PlaybackEngine,
  type PlaybackEvent,
  type PlaybackListener,
  type PlaybackState,
  type PlayerEvent,
  type PlayerEvents,
} from "@luma/player-core";
import { Emitter, type Unsubscribe } from "@luma/shared";

import { readHwdecPreference } from "./desktop-preferences";

export const MPV_ENGINE_ID = "mpv";
export const MPV_RATE_RANGE = { min: 0.25, max: 4 } as const;

const BITMAP_SUB_CODECS = new Set([
  "hdmv_pgs_subtitle",
  "pgssub",
  "dvd_subtitle",
  "dvdsub",
  "dvb_subtitle",
  "dvbsub",
  "xsub",
]);

export interface MpvEngineOptions {
  readonly mpv: MpvContract;
}

export function createMpvEngine(options: MpvEngineOptions): MpvPlaybackEngine {
  return new MpvPlaybackEngine(options);
}

export function parseMpvTrackNumericId(id: string | null): number | null {
  if (id === null) return null;
  const trimmed = id.trim();
  const match = /^(?:mpv-(?:video|audio|sub):)?(\d+)$/.exec(trimmed);
  if (match === null) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function mapMpvTracks(
  tracks: readonly MpvTrack[],
  chapters: readonly MpvChapter[],
  duration?: number,
): MediaTracks {
  const video: VideoTrack[] = [];
  const audio: AudioTrack[] = [];
  const subtitle: SubtitleTrack[] = [];

  for (const track of tracks) {
    const labelParts = [track.title?.trim(), track.lang?.trim()].filter(
      (part): part is string => part !== undefined && part !== "",
    );
    const label = labelParts.length > 0 ? labelParts.join(" · ") : undefined;

    if (track.trackType === "video") {
      video.push({
        id: `mpv-video:${track.id}`,
        type: "video",
        index: video.length,
        ...(label === undefined ? {} : { label }),
        ...(track.lang ? { language: track.lang } : {}),
        ...(track.codec ? { codec: track.codec } : {}),
        ...(track.width != null ? { width: track.width } : {}),
        ...(track.height != null ? { height: track.height } : {}),
        ...(track.fps != null ? { frameRate: track.fps } : {}),
        dynamicRange: "sdr",
        isDefault: track.default,
        isForced: track.forced,
        isAttachedPicture: track.image,
      });
    } else if (track.trackType === "audio") {
      audio.push({
        id: `mpv-audio:${track.id}`,
        type: "audio",
        index: audio.length,
        ...(label === undefined ? {} : { label }),
        ...(track.lang ? { language: track.lang } : {}),
        ...(track.codec ? { codec: track.codec } : {}),
        ...(track.channels != null ? { channels: track.channels } : {}),
        ...(track.sampleRate != null ? { sampleRate: track.sampleRate } : {}),
        isDefault: track.default,
        isForced: track.forced,
      });
    } else if (track.trackType === "sub") {
      const codecLower = track.codec?.toLowerCase() ?? "";
      subtitle.push({
        id: `mpv-sub:${track.id}`,
        type: "subtitle",
        index: subtitle.length,
        ...(label === undefined ? {} : { label }),
        ...(track.lang ? { language: track.lang } : {}),
        ...(track.codec ? { codec: track.codec } : {}),
        delivery: track.external ? "external" : "embedded",
        isDefault: track.default,
        isForced: track.forced,
        isBitmap: BITMAP_SUB_CODECS.has(codecLower),
        isNative: true,
      });
    }
  }

  const mappedChapters: Chapter[] = chapters.map((ch, idx) => {
    const nextStart = chapters[idx + 1]?.startTime;
    const endTime =
      typeof ch.endTime === "number" && Number.isFinite(ch.endTime)
        ? ch.endTime
        : nextStart !== undefined && Number.isFinite(nextStart)
          ? nextStart
          : duration !== undefined && Number.isFinite(duration) && duration >= ch.startTime
            ? duration
            : ch.startTime;
    return {
      id: ch.id,
      index: idx,
      title: ch.title,
      startTime: ch.startTime,
      endTime,
    };
  });

  return { video, audio, subtitle, chapters: mappedChapters };
}

function toMpvLoadSource(source: MediaSource): MpvLoadSource {
  const resolved = resolveTarget(source);
  if (resolved.kind === "file") {
    return { path: resolved.path };
  }
  if (resolved.kind === "url") {
    return { url: resolved.url };
  }
  throw new MediaError(
    "unsupported-format",
    "Native libmpv playback requires a local file path or network stream URL.",
    { details: { engine: MPV_ENGINE_ID, kind: resolved.kind } },
  );
}

export class MpvPlaybackEngine implements PlaybackEngine {
  private readonly mpv: MpvContract;
  private readonly emitter = new Emitter<PlayerEvents>();
  private readonly subscribers = new Set<PlaybackListener>();

  private state: PlaybackState = IDLE_PLAYBACK;
  private tracks: MediaTracks = EMPTY_TRACKS;
  private buffered: readonly BufferedRange[] = [];
  private source: MediaSource | undefined;
  private destroyed = false;
  private loadGeneration = 0;
  private stoppedInMpv = false;
  private acceptingEvents = false;
  private seekGeneration = 0;
  private pendingStartPosition: number | undefined;
  private pendingAutoplay = true;
  private volume = 1;
  private muted = false;
  private rate = 1;
  private captureFailure: CaptureDiagnostics | undefined;
  private unlisten: Unsubscribe | undefined;
  private readonly listeningPromise: Promise<void>;

  constructor(options: MpvEngineOptions) {
    this.mpv = options.mpv;

    this.emitter.onAny(PLAYER_EVENT_NAMES, (type, payload) => {
      for (const listener of [...this.subscribers]) {
        try {
          listener({ type, payload } as PlayerEvent);
        } catch {
          // Subscriber errors must not break engine event dispatch.
        }
      }
    });

    this.listeningPromise = this.mpv
      .onEvent((event) => this.handleMpvEvent(event))
      .then((unsub) => {
        if (this.destroyed) {
          unsub();
          return;
        }
        this.unlisten = unsub;
      })
      .catch(() => {});
  }

  getCapabilities(): EngineCapabilities {
    return {
      id: MPV_ENGINE_ID,
      frameStep: "supported",
      frameAccurate: "supported",
      screenshot: "supported",
      pictureInPicture: "unsupported",
      fullscreen: "supported",
      audioTrackSelection: "supported",
      subtitleTrackSelection: "supported",
      qualitySelection: "unsupported",
      rateRange: MPV_RATE_RANGE,
      localFileAccess: "supported",
    };
  }

  getState(): PlaybackState {
    return this.state;
  }

  getTracks(): MediaTracks {
    return this.destroyed ? EMPTY_TRACKS : this.tracks;
  }

  getBuffered(): readonly BufferedRange[] {
    return this.destroyed ? [] : this.buffered;
  }

  getQualities(): readonly EngineQuality[] {
    return [];
  }

  describeCaptureFailure(): CaptureDiagnostics | undefined {
    return this.captureFailure;
  }

  async load(source: MediaSource, options: EngineLoadOptions = {}): Promise<void> {
    this.assertAlive();
    const generation = ++this.loadGeneration;
    this.acceptingEvents = false;
    this.seekGeneration += 1;
    this.source = source;
    this.tracks = EMPTY_TRACKS;
    this.buffered = [];
    this.stoppedInMpv = false;
    this.captureFailure = undefined;
    this.pendingAutoplay = options.autoplay !== false;
    this.pendingStartPosition =
      options.startPosition !== undefined &&
      Number.isFinite(options.startPosition) &&
      options.startPosition > 0
        ? options.startPosition
        : undefined;

    this.emit("source-changed", { source });
    this.drive({ type: "load", source });

    try {
      const target = toMpvLoadSource(source);
      await this.listeningPromise;
      if (generation !== this.loadGeneration) return;
      if (this.unlisten === undefined) {
        throw new MediaError("decode", "Could not listen for native playback events.");
      }
      await this.mpv.setOptions({ hwdec: readHwdecPreference() }).catch(() => {});
      if (generation !== this.loadGeneration) return;
      if (options.volume !== undefined) {
        this.volume = clampVolume(options.volume);
      }
      if (options.muted !== undefined) {
        this.muted = options.muted;
      }
      if (options.rate !== undefined) {
        this.rate = clampRate(options.rate, MPV_RATE_RANGE);
      }
      await Promise.all([
        this.mpv.command({ action: "set-volume", volume: this.volume }).catch(() => {}),
        this.mpv.command({ action: "set-muted", muted: this.muted }).catch(() => {}),
        this.mpv.command({ action: "set-rate", rate: this.rate }).catch(() => {}),
      ]);

      this.assertAlive();
      if (generation !== this.loadGeneration) return;

      this.acceptingEvents = true;
      await this.mpv.load(target, this.pendingAutoplay);
    } catch (error) {
      if (generation !== this.loadGeneration || this.destroyed) return;
      this.acceptingEvents = false;
      const mediaError = isMediaError(error)
        ? error
        : new MediaError(
            "decode",
            error instanceof Error ? error.message : "Could not load media in native libmpv.",
            { cause: error, details: { engine: MPV_ENGINE_ID } },
          );
      this.drive({ type: "load-failed", error: mediaError });
      this.emit("error", { error: mediaError, retryable: isRetryable(mediaError) });
      throw mediaError;
    }
  }

  async play(): Promise<void> {
    this.assertAlive();
    if (this.stoppedInMpv && this.source !== undefined) {
      await this.load(this.source, {
        autoplay: true,
        volume: this.volume,
        muted: this.muted,
        rate: this.rate,
      });
      return;
    }
    this.pendingAutoplay = true;
    this.drive({ type: "play" });
    await this.mpv.command({ action: "play" });
  }

  async pause(): Promise<void> {
    this.assertAlive();
    this.pendingAutoplay = false;
    this.drive({ type: "pause" });
    await this.mpv.command({ action: "pause" });
  }

  async stop(): Promise<void> {
    this.assertAlive();
    this.loadGeneration += 1;
    this.seekGeneration += 1;
    this.acceptingEvents = false;
    this.pendingStartPosition = undefined;
    this.stoppedInMpv = true;
    this.buffered = [];
    this.drive({ type: "stop" });
    await this.mpv.command({ action: "stop" }).catch(() => {});
  }

  async seek(time: number): Promise<void> {
    this.assertAlive();
    const clamped = Number.isFinite(time) ? Math.max(0, time) : 0;
    if (this.stoppedInMpv && this.source !== undefined) {
      // mpv unloads at EOF. Repeat-one issues seek(0) then play(), which
      // reloads the file. An explicit seek into the file should load paused.
      if (clamped > 0) await this.load(this.source, { autoplay: false, startPosition: clamped });
      return;
    }
    const generation = ++this.seekGeneration;
    const previous = "position" in this.state ? this.state.position : 0;
    this.drive({ type: "seek", to: clamped });
    try {
      await this.mpv.command({ action: "seek", seconds: clamped });
    } catch (error) {
      if (generation !== this.seekGeneration || this.destroyed) return;
      this.drive({ type: "seeked", at: previous });
      throw error;
    }
    if (!this.destroyed && generation === this.seekGeneration && this.state.status === "seeking") {
      this.drive({ type: "seeked", at: clamped });
      this.emit("seeked", { position: clamped });
    }
  }

  async stepFrames(count: number): Promise<void> {
    this.assertAlive();
    if (!Number.isFinite(count) || count === 0) return;
    await this.mpv.command({ action: "step-frames", delta: Math.trunc(count) });
  }

  async setVolume(volume: number): Promise<void> {
    this.assertAlive();
    const clamped = clampVolume(volume);
    this.volume = clamped;
    await this.mpv.command({ action: "set-volume", volume: clamped });
    this.emit("volume-changed", { volume: this.volume, muted: this.muted });
  }

  async setMuted(muted: boolean): Promise<void> {
    this.assertAlive();
    this.muted = muted;
    await this.mpv.command({ action: "set-muted", muted });
    this.emit("volume-changed", { volume: this.volume, muted: this.muted });
  }

  async setRate(rate: number): Promise<void> {
    this.assertAlive();
    const clamped = clampRate(rate, MPV_RATE_RANGE);
    this.rate = clamped;
    await this.mpv.command({ action: "set-rate", rate: clamped });
    this.emit("rate-changed", { rate: clamped });
  }

  async selectAudioTrack(id: string): Promise<void> {
    this.assertAlive();
    const numericId = parseMpvTrackNumericId(id);
    if (numericId === null) return;
    await this.mpv.command({ action: "select-audio-track", id: numericId });
    this.emit("track-changed", { kind: "audio", id: `mpv-audio:${numericId}` });
  }

  async selectSubtitleTrack(id: string | null): Promise<void> {
    this.assertAlive();
    const numericId = parseMpvTrackNumericId(id);
    await this.mpv.command({
      action: "select-subtitle-track",
      id: numericId,
      secondary: false,
    });
    this.emit("track-changed", {
      kind: "subtitle",
      id: numericId === null ? null : `mpv-sub:${numericId}`,
    });
  }

  async selectQuality(_id: string | null): Promise<void> {
    this.assertAlive();
  }

  async captureFrame(): Promise<Blob | undefined> {
    this.assertAlive();
    if (this.tracks.video.filter((t) => !t.isAttachedPicture).length === 0) {
      this.captureFailure = captureDiagnostics("no-video");
      return undefined;
    }
    try {
      const bytes = await this.mpv.captureFrame();
      if (bytes.byteLength === 0) {
        this.captureFailure = captureDiagnostics("not-ready");
        return undefined;
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      this.captureFailure = undefined;
      return new Blob([copy.buffer], { type: "image/png" });
    } catch {
      this.captureFailure = captureDiagnostics("not-ready");
      return undefined;
    }
  }

  async enterFullscreen(): Promise<void> {
    this.assertAlive();
    await this.mpv.setWindowFullscreen(true);
  }

  async exitFullscreen(): Promise<void> {
    this.assertAlive();
    await this.mpv.setWindowFullscreen(false);
  }

  async enterPictureInPicture(): Promise<void> {
    this.assertAlive();
    throw new MediaError(
      "unsupported-format",
      "Picture in picture is not supported by the native libmpv engine.",
      { details: { engine: MPV_ENGINE_ID } },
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
    this.seekGeneration += 1;
    this.unlisten?.();
    this.unlisten = undefined;

    await Promise.all([
      this.mpv.command({ action: "stop" }).catch(() => {}),
      this.mpv
        .setViewport({ x: 0, y: 0, width: 1, height: 1, visible: false })
        .catch(() => {}),
    ]);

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

  private handleMpvEvent(event: MpvEvent): void {
    if (this.destroyed || !this.acceptingEvents) return;

    switch (event.type) {
      case "media-loaded": {
        if (this.source === undefined) return;
        const duration =
          event.duration != null && Number.isFinite(event.duration) && event.duration > 0
            ? event.duration
            : LIVE_DURATION;
        this.tracks = mapMpvTracks(
          event.tracks,
          event.chapters,
          Number.isFinite(duration) ? duration : undefined,
        );

        if (this.state.status === "loading") {
          this.drive({ type: "loaded", duration });
        } else {
          this.drive({ type: "duration", duration });
        }

        if (this.pendingAutoplay) {
          this.drive({ type: "playing" });
        } else {
          this.drive({ type: "paused" });
        }

        this.emit("media-loaded", {
          source: this.source,
          duration,
          tracks: this.tracks,
        });

        if (event.activeAudioId != null) {
          this.emit("track-changed", {
            kind: "audio",
            id: `mpv-audio:${event.activeAudioId}`,
          });
        }
        if (event.activeSubId != null) {
          this.emit("track-changed", {
            kind: "subtitle",
            id: `mpv-sub:${event.activeSubId}`,
          });
        }

        if (
          this.pendingStartPosition !== undefined &&
          Number.isFinite(duration) &&
          this.pendingStartPosition < duration
        ) {
          const seekTo = this.pendingStartPosition;
          this.pendingStartPosition = undefined;
          void this.seek(seekTo).catch(() => {});
        } else {
          this.pendingStartPosition = undefined;
        }
        return;
      }

      case "state-changed": {
        switch (event.status) {
          case "playing":
            if (this.state.status === "buffering") this.drive({ type: "buffered" });
            this.drive({ type: "playing" });
            break;
          case "paused":
            if (this.state.status === "buffering") this.drive({ type: "buffered" });
            this.drive({ type: "paused" });
            break;
          case "buffering":
            this.drive({ type: "buffering" });
            break;
          case "ended":
            this.drive({ type: "ended" });
            break;
        }
        return;
      }

      case "time-update": {
        if (event.duration != null && Number.isFinite(event.duration) && event.duration > 0) {
          this.drive({ type: "duration", duration: event.duration });
        }
        const pos = Number.isFinite(event.position) ? Math.max(0, event.position) : 0;
        if (event.bufferedEnd != null && Number.isFinite(event.bufferedEnd)) {
          const end = Math.max(pos, event.bufferedEnd);
          this.buffered = [{ start: pos, end }];
          this.emit("progress", { buffered: this.buffered });
        }
        if (this.state.status === "seeking") {
          this.drive({ type: "seeked", at: pos });
          this.emit("seeked", { position: pos });
        } else {
          this.drive({ type: "time", position: pos });
        }
        const duration = "duration" in this.state ? this.state.duration : LIVE_DURATION;
        this.emit("time-update", { position: pos, duration });
        return;
      }

      case "tracks-changed": {
        this.tracks = mapMpvTracks(event.tracks, this.tracks.chapters.map((ch) => ({
          id: ch.id,
          title: ch.title,
          startTime: ch.startTime,
          ...(ch.endTime === undefined ? {} : { endTime: ch.endTime }),
        })));
        this.emit("track-changed", {
          kind: "audio",
          id: event.activeAudioId == null ? null : `mpv-audio:${event.activeAudioId}`,
        });
        this.emit("track-changed", {
          kind: "subtitle",
          id: event.activeSubId == null ? null : `mpv-sub:${event.activeSubId}`,
        });
        return;
      }

      case "volume-changed": {
        this.volume = clampVolume(event.volume);
        this.muted = event.muted;
        this.emit("volume-changed", { volume: this.volume, muted: this.muted });
        return;
      }

      case "rate-changed": {
        this.rate = clampRate(event.rate, MPV_RATE_RANGE);
        this.emit("rate-changed", { rate: this.rate });
        return;
      }

      case "ended": {
        this.acceptingEvents = false;
        this.stoppedInMpv = true;
        this.seekGeneration += 1;
        this.drive({ type: "ended" });
        this.emit("ended", { source: this.source });
        return;
      }

      case "error": {
        this.acceptingEvents = false;
        this.stoppedInMpv = true;
        const mediaError = new MediaError("decode", event.message, {
          details: { engine: MPV_ENGINE_ID, mpvCode: event.code },
        });
        if (this.state.status === "loading") {
          this.drive({ type: "load-failed", error: mediaError });
        } else {
          this.drive({ type: "error", error: mediaError });
        }
        this.emit("error", { error: mediaError, retryable: isRetryable(mediaError) });
        return;
      }
    }
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw destroyedError(MPV_ENGINE_ID);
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
