/**
 * `HlsPlaybackEngine` — HLS over `WebPlaybackEngine`, through an injected hls.js.
 *
 * ## Why the library is injected and not imported
 *
 * This package may not depend on hls.js. The dependency belongs to the app that
 * ships the player (apps/web, apps/desktop), which is also the only layer that
 * knows whether it wants the full build or `hls.js/light`, and an `import` here
 * would both duplicate that decision and drag a 400 kB parser into every bundle
 * that touches `@luma/player-core`, including the desktop, where a native
 * adapter may never need it. The architecture guard in the root ESLint config
 * blocks the import outright; the seam below is the intended way through it.
 *
 * ## What the engine gets from the library, and what it does not
 *
 * The element remains the only source of transport truth. hls.js emits a long
 * list of progress events — manifest parsed, level loaded, fragment buffered —
 * and *none* of them drive this engine's state machine, because every one of
 * them has an element event that means the same thing to a user. What the
 * library provides is the two things an element cannot say:
 *
 *  - **Errors that never reach the element at all.** A manifest that could not
 *    be fetched produces no `error` event on a `<video>`: there is nothing to
 *    attach to the element, so the element has nothing to report. That is the
 *    one event subscribed to below.
 *  - **Structure.** The variant ladder, the alternate audio renditions and the
 *    subtitle renditions exist only in the manifest, and they are what the
 *    quality and track menus are built from.
 *
 * ## The native fallback
 *
 * Where the library will not run and the element plays the format itself, this
 * engine degrades to exactly what `WebPlaybackEngine` does — no library
 * instance is created, and nothing above learns which path ran. iOS Safari is
 * the case that matters: it plays HLS natively and has no Media Source
 * Extensions, so an engine that insisted on the library would show "cannot play
 * this" over a stream the browser was perfectly happy to play.
 */

import {
  MediaError,
  classifyNetworkError,
  isRetryable,
  probeFromStream,
  unsupportedFormatError,
  type MediaRendition,
  type MediaSource,
  type MediaTracks,
  type StreamVariant,
} from "@luma/media-core";
import { createLogger } from "@luma/shared";
import type { EngineCapabilities, EngineLoadOptions } from "../../engine";
import { AUTO_QUALITY_ID } from "../../engine";
import type { EngineQuality } from "../../engine";
import { throwIfDestroyed, describeVariant } from "../support";
import { NATIVE_HLS_TYPES, WebPlaybackEngine, type WebEngineOptions } from "../web";
import type { HTMLMediaElementLike } from "../web/element";

// Re-exported rather than re-declared: "auto" is one concept across the
// streaming engines, and a UI that stored the user's choice must find the same
// id after the stream is reopened through the other one.
export { AUTO_QUALITY_ID };

const log = createLogger("luma:player:hls");

/** The identifier `getCapabilities().id` reports, and the name in rejected calls. */
export const HLS_ENGINE_ID = "hls";

/** How many times a load is retried by the library before this engine hears of it. */
export const DEFAULT_HLS_RECOVERY_ATTEMPTS = 2;

/**
 * hls.js's sentinel for "let the ABR controller choose".
 *
 * The same value `currentLevel` reads back while automatic selection is on, so
 * restoring it is a restore rather than a switch. Spelled out because `-1` in
 * the middle of a selection path looks like a bug.
 */
const AUTO_LEVEL = -1;

/** hls.js's "no subtitle track", which is how subtitles are turned off. */
const SUBTITLES_OFF = -1;

/** The event name hls.js has used for failures since v1. See `errorEventName`. */
const HLS_ERROR_EVENT = "hlsError";

/**
 * The retry limits handed to the library, and why they are ours rather than its.
 *
 * hls.js's own defaults are already finite (2 manifest retries, 2 playlist, 6
 * fragment), but six fragment retries behind a backoff that doubles to eight
 * seconds is up to roughly forty seconds of spinner before this engine is told
 * a CDN has gone away — and the brief requires a bounded wait with a visible
 * failure, not an indefinite one. Three fragment retries is a few seconds of
 * backoff: enough to ride out a stall, short enough that the user is told.
 *
 * Every policy is written out in full, timeouts included, and that is not
 * redundancy: `mergeConfig` in hls.js merges the caller's config one level deep,
 * so supplying `fragLoadPolicy` *replaces* the library's whole policy for
 * fragments. A policy missing `maxLoadTimeMs` would leave every fragment request
 * with an `undefined` deadline. The timeout numbers are therefore the library's
 * own (v1.7), restated deliberately.
 *
 * The key and certificate policies are not touched: their defaults are already
 * one retry.
 */
const BOUNDED_LOAD_POLICY = {
  manifestLoadPolicy: loadPolicy(
    { maxTimeToFirstByteMs: Number.POSITIVE_INFINITY, maxLoadTimeMs: 20_000 },
    { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 4_000 },
  ),
  playlistLoadPolicy: loadPolicy(
    { maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 20_000 },
    { maxNumRetry: 2, retryDelayMs: 1_000, maxRetryDelayMs: 4_000 },
  ),
  fragLoadPolicy: loadPolicy(
    { maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 120_000 },
    { maxNumRetry: 3, retryDelayMs: 1_000, maxRetryDelayMs: 4_000 },
  ),
} as const;

/**
 * Failures that mean "these bytes cannot be played", whatever happens next.
 *
 * Split out by hls.js detail slug rather than by error type, because the type is
 * too coarse to decide with: `mediaError` covers both "the browser cannot decode
 * this codec" (permanent) and "the buffer stopped making progress" (transient,
 * and the thing `recoverMediaError` exists for). Retrying the first wastes the
 * user's time and floods the log, which the brief forbids by name.
 */
const PERMANENT_DETAILS: ReadonlySet<string> = new Set([
  "manifestParsingError",
  "manifestIncompatibleCodecsError",
  "levelParsingError",
  "levelEmptyError",
  "fragParsingError",
  "fragDecryptError",
  "remuxAllocError",
  "bufferAddCodecError",
  "bufferIncompatibleCodecsError",
]);

/**
 * What to tell the user, by slug.
 *
 * hls.js's own `Error` is often a bare `Error("manifestLoadError")`, and its
 * HTTP-ish text ("404") is not a sentence. These are the slugs that reach a
 * person in practice; anything unlisted falls back to a message that still names
 * the slug, because a diagnosable error is worth more than a vague one.
 */
const FAILURE_MESSAGES = new Map<string, string>([
  ["manifestLoadError", "This stream's playlist could not be downloaded."],
  ["manifestLoadTimeOut", "This stream's playlist took too long to download."],
  ["manifestParsingError", "This stream's playlist could not be read."],
  ["manifestIncompatibleCodecsError", "This stream uses codecs this browser cannot play."],
  ["levelEmptyError", "This stream has no video in it."],
  ["levelLoadError", "A part of this stream could not be downloaded."],
  ["levelLoadTimeOut", "A part of this stream took too long to download."],
  ["levelParsingError", "A part of this stream could not be read."],
  ["fragLoadError", "A segment of this stream could not be downloaded."],
  ["fragLoadTimeOut", "A segment of this stream took too long to download."],
  ["fragParsingError", "A segment of this stream could not be decoded."],
  ["fragDecryptError", "A segment of this stream could not be decrypted."],
  ["bufferAddCodecError", "This browser cannot decode this stream's video."],
  ["bufferIncompatibleCodecsError", "This browser cannot decode this stream's video."],
]);

/**
 * What to tell the user about a stream the browser may not decrypt.
 *
 * Not in `FAILURE_MESSAGES` because a licence failure is a property of the
 * failure's *family*, not of its slug: hls.js has seven key-system slugs
 * (`keySystemNoKeys`, `keySystemLicenseRequestFailed`, `keySystemNoAccess`, …)
 * and they mean the same thing to the person reading the message — the provider
 * would not let this browser play the stream. Listing the seven would be seven
 * chances to miss the eighth.
 */
const LICENCE_MESSAGE =
  "This stream is protected, and the browser could not obtain a licence to play it.";

// --- The injected library, as this engine uses it ---------------------------

/**
 * The subset of hls.js's API this engine depends on, declared structurally.
 *
 * Deliberately not `import type Hls from "hls.js"`: that would be the same
 * dependency the architecture guard exists to prevent, and it would tie this
 * package to a specific major version of a library the app owns. Declaring the
 * subset means the library can be upgraded, wrapped or replaced by anything that
 * behaves the same way — and it is the compiler, not a comment, that says
 * exactly how much of it this engine stands on.
 */
export interface HlsInstanceLike {
  /**
   * Hand the instance the element whose `MediaSource` it will own.
   *
   * The union is the library's own shape, not this engine's choice: hls.js
   * declares `attachMedia(data: HTMLMediaElement | MediaAttachingData)`, and a
   * seam naming only the element would be *narrower* than the library — the real
   * `Hls` class then fails to satisfy this interface, so the one line every app
   * writes, `createHlsEngine({ hls: Hls, element })`, would need a cast. Verified
   * against the installed `hls.js` types rather than assumed. This engine always
   * passes the element form; the descriptor arm exists so the library fits.
   */
  attachMedia(data: HTMLMediaElementLike | HlsMediaAttachmentLike): void;
  loadSource(url: string): void;
  /** Resume loading. No position means "from where it stopped". */
  startLoad(startPosition?: number): void;
  /** The library's own remedy for a decoder that stopped producing frames. */
  recoverMediaError(): void;
  /** Stop everything: in-flight requests, the `MediaSource`, its own listeners. */
  destroy(): void;
  on(event: string, listener: HlsListenerLike): void;

  /** The variant ladder, in manifest order. */
  readonly levels: readonly HlsLevelLike[];
  /** Index into `levels`, or `AUTO_LEVEL` while automatic. */
  currentLevel: number;
  /** Alternate audio renditions. Empty when the audio is muxed into a variant. */
  readonly audioTracks: readonly HlsRenditionLike[];
  /** Index into `audioTracks`. */
  audioTrack: number;
  /** Subtitle renditions (`#EXT-X-MEDIA:TYPE=SUBTITLES`). */
  readonly subtitleTracks: readonly HlsRenditionLike[];
  /** Index into `subtitleTracks`, or `SUBTITLES_OFF`. */
  subtitleTrack: number;
  /** Whether the selected subtitle track is rendered. */
  subtitleDisplay: boolean;
}

export type HlsListenerLike = (event: string, data: unknown) => void;

/**
 * The descriptor form of `attachMedia`: an element plus a `MediaSource` to own.
 *
 * Only the element is described, because that is all this engine can act on —
 * `mediaSource` is `unknown` because nothing here reads it. See `attachMedia`.
 */
export interface HlsMediaAttachmentLike {
  readonly media: HTMLMediaElementLike;
  readonly mediaSource?: unknown;
}

export interface HlsLevelLike {
  readonly width?: number;
  readonly height?: number;
  /** Declared `BANDWIDTH`, in bits per second. */
  readonly bitrate?: number;
  readonly frameRate?: number;
  readonly name?: string;
  /** The raw `CODECS` attribute, e.g. `"avc1.64001f,mp4a.40.2"`. */
  readonly codecs?: string;
  /** The variant's own playlist URLs. */
  readonly url?: readonly string[];
}

/** An HLS rendition: one alternate audio or subtitle track. */
export interface HlsRenditionLike {
  readonly id?: number;
  readonly name?: string;
  readonly lang?: string;
  readonly default?: boolean;
  readonly forced?: boolean;
  readonly autoselect?: boolean;
  readonly groupId?: string;
  readonly url?: string;
}

/**
 * A failure payload.
 *
 * Every field optional, and every read defensive: the payload comes from a
 * library the *app* supplies, and a version that renames or drops one of these
 * must produce "not fatal" rather than a crash inside an error handler.
 */
export interface HlsErrorDataLike {
  readonly fatal?: boolean;
  /** `"networkError"`, `"mediaError"`, `"keySystemError"`, `"muxError"`, … */
  readonly type?: string;
  /** A stable slug: `"manifestLoadError"`, `"fragParsingError"`, … */
  readonly details?: string;
  /** The HTTP status text, or a parsing reason. */
  readonly reason?: string;
  readonly error?: Error;
}

export interface HlsRetryConfigLike {
  readonly maxNumRetry: number;
  readonly retryDelayMs: number;
  readonly maxRetryDelayMs: number;
}

export interface HlsLoaderConfigLike {
  readonly maxTimeToFirstByteMs: number;
  readonly maxLoadTimeMs: number;
  readonly timeoutRetry: HlsRetryConfigLike | null;
  readonly errorRetry: HlsRetryConfigLike | null;
}

export interface HlsLoadPolicyLike {
  readonly default: HlsLoaderConfigLike;
}

export interface HlsConfigLike {
  /** Where to start the stream: a position in seconds, `-1` for "from the top". */
  readonly startPosition?: number;
  readonly autoStartLoad?: boolean;
  readonly manifestLoadPolicy?: HlsLoadPolicyLike;
  readonly playlistLoadPolicy?: HlsLoadPolicyLike;
  readonly fragLoadPolicy?: HlsLoadPolicyLike;
  /**
   * Every other hls.js setting, passed through untouched.
   *
   * An index signature rather than eighty declared options: the app owns the
   * library, so it owns its configuration, and mirroring the full config here
   * would mean editing this package on every hls.js minor release to say
   * nothing new. The four settings above are declared because this engine sets
   * them itself and a caller needs to see what it is overriding.
   */
  readonly [option: string]: unknown;
}

/** The statics read off the injected class. See `errorEventName`. */
export interface HlsStaticsLike {
  readonly ERROR?: string;
}

/**
 * The injected library.
 *
 * A class rather than an object factory because that is what hls.js exports, and
 * the two statics this engine needs are on it: `isSupported()`, which decides
 * between `MediaSource` playback and the native fallback, and `Events`.
 */
export interface HlsConstructorLike {
  new (config?: HlsConfigLike): HlsInstanceLike;
  /** Whether this runtime has Media Source Extensions and a usable baseline codec. */
  isSupported(): boolean;
  readonly Events?: HlsStaticsLike;
}

export interface HlsEngineOptions extends WebEngineOptions {
  /** The hls.js namespace: `createHlsEngine({ hls: Hls, element })`. */
  readonly hls: HlsConstructorLike;
  /** hls.js configuration, merged over this engine's bounded defaults. */
  readonly config?: HlsConfigLike;
  /** MIME types the native fallback may use. Defaults to `NATIVE_HLS_TYPES`. */
  readonly mimeTypes?: readonly string[];
  /**
   * How many fatal recoveries this engine attempts per load.
   *
   * Zero disables recovery entirely, which is the right setting for a player
   * where a visible failure beats a delayed one.
   */
  readonly recoveryAttempts?: number;
}

/** Build an HLS engine over an injected hls.js. */
export function createHlsEngine(options: HlsEngineOptions): HlsPlaybackEngine {
  return new HlsPlaybackEngine(options);
}

export class HlsPlaybackEngine extends WebPlaybackEngine {
  protected override readonly engineId: string = HLS_ENGINE_ID;

  private readonly hls: HlsConstructorLike;
  private readonly config: HlsConfigLike;
  private readonly mimeTypes: readonly string[];
  private readonly recoveryAttempts: number;
  private readonly errorEvent: string;
  /**
   * Whether the library will run here.
   *
   * A fact about the runtime, not about the media, so it is read once and
   * `getCapabilities()` can stay constant for the engine's lifetime as its
   * contract requires — even though the branch it drives is taken per load.
   */
  private readonly librarySupported: boolean;

  /** The live hls.js instance, or `undefined` in the native fallback (and before a load). */
  private instance: HlsInstanceLike | undefined;
  private recoveries = 0;
  /** The current load's start position and generation token. See `load`. */
  private startPosition: number | undefined;
  private hlsLoadGeneration = 0;

  constructor(options: HlsEngineOptions) {
    if (typeof options.hls?.isSupported !== "function") {
      // A wiring mistake fails where it is made. Deferring it to `load()` would
      // surface as "this stream could not be opened", which sends the reader
      // looking at the stream instead of at the factory that built this engine.
      throw new TypeError(
        "createHlsEngine needs the hls.js namespace: createHlsEngine({ hls: Hls, element })",
      );
    }

    super(options);
    this.hls = options.hls;
    this.config = options.config ?? {};
    this.mimeTypes = options.mimeTypes ?? NATIVE_HLS_TYPES;
    this.recoveryAttempts = Math.max(
      0,
      Math.trunc(options.recoveryAttempts ?? DEFAULT_HLS_RECOVERY_ATTEMPTS),
    );
    this.errorEvent = errorEventName(options.hls);
    this.librarySupported = libraryRuns(options.hls);
  }

  // --- Queries -------------------------------------------------------------

  override getCapabilities(): EngineCapabilities {
    const base = super.getCapabilities();
    return {
      ...base,
      // Tracks and variants are selected *through the library*, so the answer no
      // longer depends on whether the element exposes track lists at all — which
      // in Chromium it never does. In the native fallback the library is absent
      // and the element's own lists are all there is, so the base's answer
      // stands.
      audioTrackSelection: this.librarySupported ? "supported" : base.audioTrackSelection,
      subtitleTrackSelection: this.librarySupported ? "supported" : base.subtitleTrackSelection,
      qualitySelection: this.librarySupported ? "supported" : "unsupported",
    };
  }

  /**
   * The variant ladder, with the automatic entry first.
   *
   * Not part of the engine interface — `selectQuality` takes an id but nothing
   * enumerates them — so, like `catch` on a promise, the read has to exist
   * somewhere. See `EngineQuality`.
   */
  override getQualities(): readonly EngineQuality[] {
    const instance = this.instance;
    if (instance === undefined || instance.levels.length === 0) return [];

    const variants = instance.levels.map((level, index) => ({
      // The level's position, which is what `currentLevel` takes. A manifest that
      // renumbers its variants between refreshes would invalidate an id stored
      // across sessions, which is why the UI re-reads this list after a load
      // rather than persisting an id.
      id: String(index),
      label: describeVariant({
        width: level.width,
        height: level.height,
        bitrate: level.bitrate,
        name: level.name,
      }),
      ...(level.width === undefined ? {} : { width: level.width }),
      ...(level.height === undefined ? {} : { height: level.height }),
      ...(level.bitrate === undefined ? {} : { bitrate: level.bitrate }),
    }));

    // First, because automatic is the state a fresh load is in (`autoLevelEnabled`),
    // and a menu whose first row is not the current choice reads as if nothing
    // were selected.
    return [{ id: AUTO_QUALITY_ID, label: "Auto", isAuto: true }, ...variants];
  }

  // --- Transport -----------------------------------------------------------

  override async load(source: MediaSource, options: EngineLoadOptions = {}): Promise<void> {
    // A fresh load is a fresh intent: carrying a spent recovery budget across it
    // would make the user's second attempt fail without being tried.
    const gen = ++this.hlsLoadGeneration;
    this.recoveries = 0;
    this.startPosition = options.startPosition;
    try {
      await super.load(
        source,
        // The library positions the `MediaSource` itself when it is given a start
        // position, so the same number must not also be handed to the element: a
        // seek on a `MediaSource` that has had no data appended is refused by
        // some browsers and, where it is honoured, fights the library's own
        // positioning. In the native fallback there is no library to fight, and
        // the element is the only thing that can seek.
        this.librarySupported ? { ...options, startPosition: undefined } : options,
      );
    } finally {
      if (this.hlsLoadGeneration === gen) this.startPosition = undefined;
    }
  }

  override async selectQuality(id: string | null): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const instance = this.instance;
    // The native fallback has no ladder to select from, and the capabilities say
    // so. A no-op rather than a rejection, as the interface specifies.
    if (instance === undefined) return;

    if (id === null || id === AUTO_QUALITY_ID) {
      instance.currentLevel = AUTO_LEVEL;
      return;
    }

    const index = levelIndex(id);
    // An unknown id is ignored, not thrown: a caller replaying a stored
    // preference must not fail on an id this manifest does not have.
    if (index === undefined || index >= instance.levels.length) return;
    instance.currentLevel = index;
  }

  override async selectAudioTrack(id: string): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    if (this.instance === undefined) {
      // The native fallback plays the audio the stream carries and exposes no
      // list to choose from; the element's own tracks are what the base selects.
      await super.selectAudioTrack(id);
      return;
    }

    const index = this.renditionIndex("audio", id);
    if (index === undefined) return;
    this.instance.audioTrack = index;
    this.emit("track-changed", { kind: "audio", id });
  }

  override async selectSubtitleTrack(id: string | null): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const instance = this.instance;
    if (instance === undefined) {
      await super.selectSubtitleTrack(id);
      return;
    }

    if (id === null) {
      instance.subtitleTrack = SUBTITLES_OFF;
      instance.subtitleDisplay = false;
      this.emit("track-changed", { kind: "subtitle", id: null });
      return;
    }

    const index = this.renditionIndex("subtitle", id);
    if (index === undefined) return;
    // Track, then display. `subtitleDisplay` only has an effect while a track is
    // selected — the library ignores it while `subtitleTrack` is off — so the
    // other order would leave the subtitles hidden with the menu showing them on.
    instance.subtitleTrack = index;
    instance.subtitleDisplay = true;
    this.emit("track-changed", { kind: "subtitle", id });
  }

  // --- Teardown ------------------------------------------------------------

  override async destroy(): Promise<void> {
    // The base first, so the engine's own listeners are off before the library
    // starts tearing down: hls.js fires events during `destroy()`, and although
    // `drive` refuses anything once the destroyed flag is set, not subscribing
    // is cheaper than refusing. Then the library, which still owns the element
    // until it has released it.
    await super.destroy();
    this.detachLibrary();
  }

  // --- Hooks for the base --------------------------------------------------

  /**
   * Hand the URL to the library, or fall back to the element playing it itself.
   *
   * The two paths are decided here rather than in `load` because this is where
   * the resolved URL arrives — a blob or an in-memory source has become an
   * object URL by now, and hls.js can fetch a manifest from one of those just as
   * well as from `https`.
   */
  protected override applySource(url: string): void {
    if (!this.librarySupported) {
      this.applyNativeFallback(url);
      return;
    }
    this.attachLibrary(url);
  }

  /**
   * Tracks as the manifest describes them, falling back to the element.
   *
   * Per list, not as a whole: a manifest that declares subtitle renditions but
   * no ladder — or the window before the manifest has parsed at all — would
   * otherwise hide tracks the element can already see.
   */
  protected override collectTracks(): MediaTracks {
    // A probe that ran over the actual bytes outranks a manifest, which only
    // describes what *should* be there. Same rule the base applies to the
    // browser's own probe, and the reason `setTracks` exists.
    if (this.trackOverride !== undefined) return this.trackOverride;

    const browser = this.probeBrowser().tracks;
    const instance = this.instance;
    if (instance === undefined) return browser;

    const manifest = this.probeManifest(instance);
    return {
      video: manifest.video.length > 0 ? manifest.video : browser.video,
      audio: manifest.audio.length > 0 ? manifest.audio : browser.audio,
      subtitle: manifest.subtitle.length > 0 ? manifest.subtitle : browser.subtitle,
      chapters: browser.chapters,
    };
  }

  // --- The library path ----------------------------------------------------

  private attachLibrary(url: string): void {
    // One instance per element, always: two clients attached to the same element
    // both try to own its `MediaSource`, the second one wins at random, and the
    // result is a stream that plays the wrong variant or dies mid-fragment.
    this.detachLibrary();

    const instance = new this.hls(this.libraryConfig());
    this.instance = instance;
    this.watchFatalErrors(instance);
    // Attach before loading: the manifest's `MediaSource` then has somewhere to
    // go, and the library starts fetching as soon as it has both the element and
    // the source rather than waiting for a later attach.
    instance.attachMedia(this.element);
    instance.loadSource(url);
  }

  /**
   * The library configuration for this load.
   *
   * The caller's settings win over the bounded defaults — a project with a
   * lower-latency CDN has a reason to widen them — but the start position is
   * applied last, because it is the more specific instruction: it comes from
   * this particular load, not from the app's static configuration.
   */
  private libraryConfig(): HlsConfigLike {
    const start = this.startPosition;
    return {
      ...BOUNDED_LOAD_POLICY,
      ...this.config,
      ...(start === undefined || !(start > 0) ? {} : { startPosition: start }),
    };
  }

  /**
   * Subscribe to the library's failures, and only to its failures.
   *
   * Everything else hls.js reports is plumbing that the element already
   * reports — see the module comment — and a fatal error is the case with no
   * element equivalent, because a manifest that could not be fetched leaves the
   * element with nothing to attach and therefore nothing to say.
   */
  private watchFatalErrors(instance: HlsInstanceLike): void {
    instance.on(this.errorEvent, (_event, data) => {
      if (this.instance !== instance) return;
      this.onLibraryError(data);
    });
  }

  private onLibraryError(data: unknown): void {
    const info = errorData(data);
    // Non-fatal errors are the library's own retrying in progress. It has
    // already dealt with them, and reporting them would fill the error UI with
    // failures the user never experienced.
    if (info === undefined || info.fatal !== true) return;

    const error = this.classifyLibraryError(info);
    // The one place the recovery budget is spent, and it is spent only on
    // failures the taxonomy calls transient: `isRetryable` is false for a codec
    // the browser does not have, and the brief forbids retrying those.
    if (isRetryable(error) && this.tryRecover(info)) return;
    this.reportError(error);
  }

  /**
   * One bounded attempt to get the stream going again, or `false` to report it.
   *
   * When the budget runs out the error is reported with `retryable` still true,
   * so the UI can offer the manual retry the engine has just stopped performing
   * — the budget bounds the *engine's* loop, not the user's patience.
   */
  private tryRecover(info: HlsErrorDataLike): boolean {
    const instance = this.instance;
    if (instance === undefined) return false;
    if (this.recoveries >= this.recoveryAttempts) {
      log.warn("giving up on the stream after repeated recoveries", {
        attempts: this.recoveries,
        detail: info.details,
      });
      return false;
    }

    this.recoveries += 1;
    try {
      if (info.type === "mediaError") {
        // The library's remedy for a decoder that stopped producing frames: swap
        // the audio codec pair, or rebuild the `SourceBuffer`. It does not
        // restart the stream from the beginning, which is what makes it cheap
        // enough to try.
        instance.recoverMediaError();
      } else {
        // Resuming, not restarting: a `startLoad` with no position picks up from
        // the last known position, which is what a transport hiccup wants.
        instance.startLoad();
      }
      return true;
    } catch (error) {
      log.warn("the hls instance refused to recover", { error: message(error) });
      return false;
    }
  }

  /**
   * Take the library off the element and let it free what it holds.
   *
   * Guarded by clearing the field first, which is also what makes `destroy()`
   * idempotent here: the second call finds nothing to tear down.
   */
  private detachLibrary(): void {
    const instance = this.instance;
    if (instance === undefined) return;
    this.instance = undefined;
    try {
      instance.destroy();
    } catch (error) {
      // `destroy()` runs from unmount paths, where a throw takes the component
      // tree down with it, and there is nothing left to fix by then.
      log.debug("the hls instance did not tear down cleanly", { error: message(error) });
    }
  }

  /**
   * Classify a fatal library failure into the package's error taxonomy.
   *
   * `classifyNetworkError` decides the transport cases because it is the one
   * place that knows a CORS failure from a cancelled request; the message comes
   * from the library's slug instead, because the loader's own text is often a
   * bare HTTP status and the slug is what a person can act on.
   */
  private classifyLibraryError(data: HlsErrorDataLike): MediaError {
    const described = describeLibraryFailure(data);
    const source = this.describeSource();
    const classified = classifyByType(data, described, source);

    // Rebuilt rather than returned so that the slug survives into `details` on
    // every path — including the ones the taxonomy's own helpers build, which
    // have no way to know about hls.js.
    return new MediaError(classified.kind, classified.message, {
      cause: classified.cause,
      retryable: classified.retryable,
      source,
      details: {
        ...classified.details,
        ...(data.type === undefined ? {} : { hls: data.type }),
        ...(data.details === undefined ? {} : { hlsDetail: data.details }),
      },
    });
  }

  // --- The native fallback -------------------------------------------------

  /**
   * Let the element play the manifest itself.
   *
   * This is the Safari path: `Hls.isSupported()` is false because there is no
   * Media Source Extensions, and `canPlayType("application/vnd.apple.mpegurl")`
   * answers `"maybe"` because the browser has an HLS implementation of its own.
   * The engine does nothing beyond what `WebPlaybackEngine` already does — no
   * instance, no `MediaSource` — which is exactly the point: the player above
   * never learns which of the two paths is running.
   *
   * What the user loses is variant selection, and `getCapabilities()` says so.
   * What they keep is the stream.
   */
  private applyNativeFallback(url: string): void {
    if (!this.canPlayNatively(this.mimeTypes)) {
      throw unsupportedFormatError(
        "This browser cannot play HLS video: it does not support Media Source Extensions, and it does not play the format itself.",
        { reason: "hls-unsupported", mimeTypes: this.mimeTypes },
      );
    }
    super.applySource(url);
  }

  // --- Internals -----------------------------------------------------------

  /**
   * The manifest as tracks.
   *
   * Three probes rather than one, because `probeFromStream` numbers renditions
   * by their position in the list it is given and this engine needs the
   * numbering to be per kind: the index is what the library's `audioTrack` and
   * `subtitleTrack` take, and audio and subtitle renditions both start at zero.
   * One combined list would number the subtitles after the audio tracks and
   * select the wrong one.
   *
   * Worth doing at all for the frame rate: a manifest that declares `FRAME-RATE`
   * gives `stepFrames` something to work with, which the browser's own probe
   * never can.
   */
  private probeManifest(instance: HlsInstanceLike): MediaTracks {
    const duration = this.element.duration;
    const isLive = !Number.isFinite(duration);
    const name = this.sourceName();

    const ladder = probeFromStream(
      { isLive, duration, variants: instance.levels.map(toVariant) },
      name,
    ).tracks;
    const audio = probeFromStream(
      { isLive, renditions: instance.audioTracks.map(toAudioRendition) },
      name,
    ).tracks;
    const subtitle = probeFromStream(
      { isLive, renditions: instance.subtitleTracks.map(toSubtitleRendition) },
      name,
    ).tracks;

    return {
      video: ladder.video,
      audio: audio.audio,
      subtitle: subtitle.subtitle,
      chapters: ladder.chapters,
    };
  }

  /**
   * The library index of a track id, looked up rather than remembered.
   *
   * Recomputed from `getTracks()` on demand, for the reason the base recomputes
   * its own mapping: a rendition list that changed under a cached map selects
   * the wrong language.
   */
  private renditionIndex(kind: "audio" | "subtitle", id: string): number | undefined {
    const tracks = this.getTracks();
    const list = kind === "audio" ? tracks.audio : tracks.subtitle;
    return list.find((track) => track.id === id)?.index;
  }
}

// --- Module helpers --------------------------------------------------------

/**
 * Whether the library can run here.
 *
 * A library that throws from its own feature test is treated as one that cannot
 * run: the question `isSupported()` answers is "will hls.js work here", and an
 * exception out of it is not a yes. Falling through to the native path is the
 * graceful answer — a stream that plays is worth more than a diagnosis.
 */
function libraryRuns(hls: HlsConstructorLike): boolean {
  try {
    return hls.isSupported() === true;
  } catch (error) {
    log.warn("hls.js could not report whether it is supported", { error: message(error) });
    return false;
  }
}

/**
 * The event name to subscribe to for failures.
 *
 * Read from the namespace's `Events` when it is there, and otherwise taken from
 * the literal hls.js has used since v1, so a build that hands over a stripped
 * namespace still reports errors rather than silently never reporting any.
 * `ERROR` is the only name needed: everything else the engine cares about
 * arrives on the element.
 */
function errorEventName(hls: HlsConstructorLike): string {
  return hls.Events?.ERROR ?? HLS_ERROR_EVENT;
}

/** A complete load policy. See `BOUNDED_LOAD_POLICY` for why it is complete. */
function loadPolicy(
  timeouts: { readonly maxTimeToFirstByteMs: number; readonly maxLoadTimeMs: number },
  retry: HlsRetryConfigLike,
): HlsLoadPolicyLike {
  return {
    default: {
      ...timeouts,
      // Both retry paths bound: an unbounded *timeout* retry is the replay
      // behaviour the brief forbids, and it is the one a stalled CDN produces.
      timeoutRetry: retry,
      errorRetry: retry,
    },
  };
}

/** Whatever the library handed over, if it is an object at all. */
function errorData(data: unknown): HlsErrorDataLike | undefined {
  return typeof data === "object" && data !== null ? (data as HlsErrorDataLike) : undefined;
}

/**
 * A level index, or `undefined` for anything that is not one of ours.
 *
 * `Number` and not `parseInt`: `parseInt("2abc")` is 2, which would make a
 * stale or malformed id select a level that has nothing to do with it. The empty
 * string is rejected for the same reason — `Number("")` is 0, i.e. it would
 * silently select the first level.
 */
function levelIndex(id: string): number | undefined {
  if (id.trim() === "") return undefined;
  const index = Number(id);
  return Number.isInteger(index) && index >= 0 ? index : undefined;
}

/** A manifest variant as the shared stream normaliser wants it. */
function toVariant(level: HlsLevelLike, index: number): StreamVariant {
  return {
    id: String(index),
    // Carried for completeness: the library owns fetching, so the engine never
    // asks a variant for its URL.
    uri: level.url?.[0] ?? "",
    ...(level.bitrate === undefined ? {} : { bandwidth: level.bitrate }),
    ...(level.width === undefined ? {} : { width: level.width }),
    ...(level.height === undefined ? {} : { height: level.height }),
    ...(level.frameRate === undefined ? {} : { frameRate: level.frameRate }),
    ...(level.codecs === undefined ? {} : { codecs: level.codecs }),
    ...(level.name === undefined ? {} : { name: level.name }),
  };
}

function toAudioRendition(track: HlsRenditionLike): MediaRendition {
  return { ...toRendition(track), type: "audio" };
}

function toSubtitleRendition(track: HlsRenditionLike): MediaRendition {
  return { ...toRendition(track), type: "subtitles" };
}

/**
 * The fields an HLS rendition and a `MediaRendition` share.
 *
 * `isAutoselect` is the exception: a rendition the manifest marks `AUTOSELECT`
 * is one the browser may turn on by itself, which is a fact about the stream
 * rather than about this engine's selection, so it is carried through.
 */
function toRendition(track: HlsRenditionLike): Omit<MediaRendition, "type"> {
  return {
    id: String(track.id ?? track.name ?? ""),
    isDefault: track.default === true,
    isForced: track.forced === true,
    isAutoselect: track.autoselect === true,
    ...(track.groupId === undefined ? {} : { groupId: track.groupId }),
    ...(track.name === undefined ? {} : { name: track.name }),
    ...(track.lang === undefined ? {} : { language: track.lang }),
    ...(track.url === undefined ? {} : { uri: track.url }),
  };
}

/** What to tell the user about a fatal failure. See `FAILURE_MESSAGES`. */
function describeLibraryFailure(data: HlsErrorDataLike): string {
  if (data.type === "keySystemError") return LICENCE_MESSAGE;

  const slug = data.details ?? "unknown";
  const known = FAILURE_MESSAGES.get(slug);
  if (known !== undefined) return known;
  // The slug is kept in the message rather than swallowed: an unlisted failure is
  // exactly the one worth being able to search for.
  return `This stream could not be played (${slug}).`;
}

/**
 * The taxonomy kind for a fatal library failure.
 *
 * The permanent/transient decision is not made here — `MediaError`'s per-kind
 * defaults make it, and `isRetryable` reads it — so this function's whole job is
 * to pick the kind that carries the right default.
 */
function classifyByType(
  data: HlsErrorDataLike,
  described: string,
  source: string | undefined,
): MediaError {
  if (data.type === "keySystemError") {
    return new MediaError("permission", described, {
      cause: data.error,
      source,
      retryable: false,
    });
  }

  // Check permanent detail slugs BEFORE `networkError`: hls.js emits
  // `manifestParsingError` and `levelParsingError` with `type: "networkError"`,
  // and retrying an unreadable manifest wastes the user's time.
  if (data.details !== undefined && PERMANENT_DETAILS.has(data.details)) {
    return unsupportedFormatError(described, { hlsDetail: data.details });
  }

  if (data.type === "networkError") {
    // Wrapped rather than passed through: the classifier decides transient
    // versus permanent from the *kind* of failure, which is what it exists for,
    // and the description supplies the sentence the loader cannot.
    return classifyNetworkError(new Error(described, { cause: data.error }), source);
  }

  if (data.type === "mediaError" || data.type === "muxError") {
    // A paused or failed buffer rather than a missing codec, which is the one
    // media failure worth another attempt — `recoverMediaError` is aimed
    // exactly at it, so the kind is `decode` with the default overridden.
    return new MediaError("decode", described, {
      cause: data.error,
      source,
      retryable: true,
    });
  }

  // Everything else is unclassified, and an unclassified failure is not retried:
  // the library does not know what went wrong either, so a second attempt is a
  // guess, and guessing is what the brief's "never retry a permanent failure"
  // rule is protecting the user from.
  return new MediaError("unknown", described, {
    cause: data.error,
    source,
    retryable: false,
  });
}

/** A short string for a log field. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
