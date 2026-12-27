/**
 * `DashPlaybackEngine` — MPEG-DASH over `WebPlaybackEngine`, through an injected
 * dash.js.
 *
 * ## Why the library is injected and not imported
 *
 * The same reason as the HLS engine, and the same mechanism: this package may
 * not depend on dash.js, so the app that ships the player owns the dependency
 * and its version, and the seam below is the only place the two meet. The
 * architecture guard in the root ESLint config blocks the import outright.
 *
 * ## What the engine gets from the library, and what it does not
 *
 * As in the HLS engine, the element stays the only source of transport truth:
 * dash.js's playback events duplicate `timeupdate`, `waiting` and the rest, and
 * the state machine is driven from the element so that a library-backed engine
 * and a native one behave identically. The library is heard from for exactly
 * two things:
 *
 *  - **Failures the element never sees.** A manifest that could not be fetched,
 *    a codec the browser has no support for, a licence the provider refused —
 *    none of these produce an `error` event on the element, because there is
 *    nothing for the element to have failed at.
 *  - **Structure.** The representation ladder and the audio and text tracks
 *    exist only in the MPD.
 *
 * ## There is no native fallback, deliberately
 *
 * No browser plays an MPD by itself — `canPlayType("application/dash+xml")` is
 * empty everywhere — so unlike HLS there is no second path to fall back to. What
 * there *is* is a runtime without Media Source Extensions at all, and that
 * arrives as an ordinary library failure: dash.js reports it through its own
 * error event with the tag `error: "capability"`, which this engine classifies as
 * `unsupported-format` and never retries. The user gets one clear message, from
 * the same place every other DASH failure comes from.
 *
 * ## Retries
 *
 * dash.js retries internally and its defaults are generous: three attempts at the
 * manifest, three at every segment. This engine narrows that to a bounded,
 * stated policy (see `BOUNDED_RETRY`) and then *reports* what the library could
 * not fix rather than restarting the stream behind the user's back — see
 * `onPlayerError` for why there is no engine-level recovery here when the HLS
 * engine has one.
 */

import {
  MediaError,
  classifyNetworkError,
  probeFromStream,
  type MediaErrorKind,
  type MediaRendition,
  type MediaSource,
  type MediaTracks,
  type StreamVariant,
} from "@luma/media-core";
import { createLogger } from "@luma/shared";
import type { EngineCapabilities, EngineLoadOptions } from "../../engine";
import { AUTO_QUALITY_ID } from "../../engine";
import type { EngineQuality } from "../../engine";
import { describeVariant, throwIfDestroyed } from "../support";
import { WebPlaybackEngine, redactUrlForError, type WebEngineOptions } from "../web";
import type { HTMLMediaElementLike } from "../web/element";

const log = createLogger("luma:player:dash");

/** The identifier `getCapabilities().id` reports, and the name in rejected calls. */
export const DASH_ENGINE_ID = "dash";

/** The event name dash.js has used for failures since v2. See `errorEventName`. */
const DASH_ERROR_EVENT = "error";

/** The media type whose ladder `getQualities` and `selectQuality` speak for. */
const VIDEO_TYPE = "video";

/**
 * The retry policy handed to the library, tighter than its own.
 *
 * dash.js retries the manifest three times and every segment three times by
 * default, which is a reasonable *client* policy and a poor *player* policy: the
 * brief requires a bounded wait ending in a visible failure, and a viewer who has
 * been watching a spinner for twenty seconds would rather be told the CDN is gone
 * and be offered a retry than have the library keep trying quietly.
 *
 * The manifest gets two attempts — a manifest fetch is one request, so a second
 * failure is already a pattern — and segments keep three, because one lost
 * segment in a long stream is a hiccup rather than a failure. Licences get one:
 * a licence server that refuses twice will refuse the third time too, and the
 * person waiting has already decided to watch.
 *
 * Partial objects are enough here, unlike hls.js's one-level `mergeConfig`:
 * dash.js documents `updateSettings` as updating only the properties it is
 * given, merging them into the defaults rather than replacing the object.
 */
const BOUNDED_RETRY = {
  streaming: {
    retryAttempts: {
      MPD: 2,
      XLinkExpansion: 1,
      MediaSegment: 3,
      InitializationSegment: 3,
      BitstreamSwitchingSegment: 3,
      IndexSegment: 3,
      FragmentInfoSegment: 3,
      license: 1,
      licenseCertificate: 1,
      other: 2,
    },
    retryIntervals: {
      MPD: 500,
      XLinkExpansion: 500,
      MediaSegment: 1_000,
      InitializationSegment: 1_000,
      BitstreamSwitchingSegment: 1_000,
      IndexSegment: 1_000,
      FragmentInfoSegment: 1_000,
      license: 1_000,
      licenseCertificate: 1_000,
      other: 1_000,
    },
  },
} as const;

/**
 * What to tell the user about a stream the provider will not let this browser
 * decrypt.
 *
 * A property of the failure's family rather than of any one code: dash.js reports
 * DRM trouble through half a dozen key-system errors, and they all mean the same
 * thing to the person reading the message.
 */
const LICENCE_MESSAGE =
  "This stream is protected, and the browser could not obtain a licence to play it.";

/**
 * What to tell the user, by error tag.
 *
 * dash.js tags its generic failures with a short string (`error: "download"`) and
 * its specific ones with a number (`error: { code: 11 }`). The tags are matched
 * as strings because that is what the library's own event types declare; the
 * numbers are read off the injected namespace instead of written down here, so a
 * release that renumbers them cannot make this table lie.
 *
 * The key-system tags are absent on purpose: `classify` words that whole family
 * from the kind it lands in, because the same refusal arrives as a tag
 * (`key_session`) or as any of fifteen codes, and one sentence in one place is
 * what stops the two paths describing the same failure differently.
 */
const TAG_MESSAGES = new Map<string, string>([
  ["download", "A part of this stream could not be downloaded."],
  ["manifestError", "This stream's manifest could not be read."],
  ["capability", "This browser cannot play this stream."],
  ["mediasource", "This browser cannot play this stream."],
  ["cc", "This stream's subtitles could not be read."],
]);

// --- The injected library, as this engine uses it ---------------------------

/**
 * The subset of dash.js's API this engine depends on, declared structurally.
 *
 * Deliberately not `import type { MediaPlayerClass } from "dashjs"`: the
 * dependency belongs to the app, and declaring the subset means the compiler —
 * not a comment — says exactly how much of the library this engine stands on.
 *
 * Every field the library can leave empty is declared nullable, because that is
 * what the real types say: a seam that promised `codecs: string` would refuse the
 * real class, and the error would name the seam rather than the mismatch.
 */
export interface DashRepresentationLike {
  /** Stable across manifest refreshes, unlike a position in the ladder. */
  readonly id: string;
  readonly bandwidth?: number;
  readonly width?: number;
  readonly height?: number;
  readonly frameRate?: number;
  readonly codecs?: string | null;
}

/** A `MediaInfo`: one audio or text track in the manifest. */
export interface DashTrackLike {
  readonly id?: string | null;
  readonly type?: string | null;
  readonly lang?: string | null;
  readonly codec?: string | null;
  readonly mimeType?: string | null;
  readonly isText?: boolean;
  readonly labels?: readonly { readonly text?: string; readonly lang?: string }[];
  readonly roles?: readonly { readonly schemeIdUri?: string; readonly value?: string }[] | null;
}

/**
 * A failure payload.
 *
 * `error` is a string tag for the generic failures and a `{ code, message }`
 * object for the specific ones, which is why it is `unknown`: the engine reads it
 * through `asFailure` and never assumes which shape arrived.
 */
export interface DashErrorEventLike {
  readonly error?: unknown;
  /** Present on download failures: `{ id, url }`. */
  readonly event?: unknown;
}

/**
 * The `streaming` settings this engine writes.
 *
 * The three declared groups are the ones this engine sets itself and a caller
 * needs to see what it is overriding. Everything else passes through through the
 * index signature, for the reason the HLS engine's config has one: the app owns
 * the library, so it owns the library's configuration, and mirroring all of
 * dash.js's settings here would mean editing this package on every minor release
 * to say nothing new.
 */
export interface DashStreamingSettingsLike {
  readonly retryAttempts?: Readonly<Record<string, number>>;
  readonly retryIntervals?: Readonly<Record<string, number>>;
  readonly abr?: {
    readonly autoSwitchBitrate?: { readonly video?: boolean; readonly audio?: boolean };
  };
  readonly [option: string]: unknown;
}

/**
 * The settings this engine writes.
 *
 * Note that handing over a *partial* object is correct here, unlike hls.js's
 * one-level `mergeConfig` that forces the HLS engine to restate a whole load
 * policy: dash.js's `updateSettings` updates only the properties it is given.
 *
 * The index signature is what lets an app pass a setting this seam has never
 * heard of. It has one cost worth knowing: dash.js's own `MediaPlayerSettingClass`
 * — the type `getSettings()` returns — is not assignable to a type with an index
 * signature, because TypeScript gives classes none. Hand one over as a spread,
 * `config: { ...player.getSettings() }`, and it is an ordinary object again.
 */
export interface DashSettingsLike {
  readonly streaming?: DashStreamingSettingsLike;
  readonly [option: string]: unknown;
}

/**
 * The names of the numeric error codes this engine classifies by.
 *
 * Written as a union of the library's own names so that `DashCodes` can look
 * them up with a typo-proof key — an index signature would have made a
 * misspelled name read as `undefined` and quietly drop a whole failure family to
 * "unknown".
 */
export type DashErrorCodeName =
  // The download family: a fetch that failed or was refused.
  | "MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE"
  | "XLINK_LOADER_LOADING_FAILURE_ERROR_CODE"
  | "SEGMENT_BASE_LOADER_ERROR_CODE"
  | "FRAGMENT_LOADER_LOADING_FAILURE_ERROR_CODE"
  | "FRAGMENT_LOADER_NULL_REQUEST_ERROR_CODE"
  | "URL_RESOLUTION_FAILED_GENERIC_ERROR_CODE"
  | "TIME_SYNC_FAILED_ERROR_CODE"
  | "DOWNLOAD_ERROR_ID_MANIFEST_CODE"
  | "DOWNLOAD_ERROR_ID_CONTENT_CODE"
  | "DOWNLOAD_ERROR_ID_INITIALIZATION_CODE"
  | "DOWNLOAD_ERROR_ID_SIDX_CODE"
  | "DOWNLOAD_ERROR_ID_XLINK_CODE"
  // The manifest family: fetched, but not usable.
  | "MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE"
  | "MANIFEST_ERROR_ID_PARSE_CODE"
  | "MANIFEST_ERROR_ID_NOSTREAMS_CODE"
  | "MANIFEST_ERROR_ID_MULTIPLEXED_CODE"
  | "TIMED_TEXT_ERROR_ID_PARSE_CODE"
  // The capability family: this runtime cannot carry these bytes.
  | "CAPABILITY_MEDIASOURCE_ERROR_CODE"
  | "MEDIASOURCE_TYPE_UNSUPPORTED_CODE"
  | "MSS_UNSUPPORTED_CODEC_CODE"
  | "MSS_NO_TFRF_CODE"
  // The licence family: the provider would not let this browser decrypt.
  | "CAPABILITY_MEDIAKEYS_ERROR_CODE"
  | "MEDIA_KEYERR_CODE"
  | "MEDIA_KEYERR_UNKNOWN_CODE"
  | "MEDIA_KEYERR_CLIENT_CODE"
  | "MEDIA_KEYERR_SERVICE_CODE"
  | "MEDIA_KEYERR_OUTPUT_CODE"
  | "MEDIA_KEYERR_HARDWARECHANGE_CODE"
  | "MEDIA_KEYERR_DOMAIN_CODE"
  | "MEDIA_KEY_MESSAGE_ERROR_CODE"
  | "MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_CODE"
  | "MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_CODE"
  | "MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE"
  | "KEY_STATUS_CHANGED_EXPIRED_ERROR_CODE"
  | "KEY_SYSTEM_ACCESS_DENIED_ERROR_CODE"
  | "KEY_SESSION_CREATED_ERROR_CODE"
  | "SERVER_CERTIFICATE_UPDATED_ERROR_CODE"
  // The buffer family: the bytes arrived and the runtime would not take them.
  | "APPEND_ERROR_CODE"
  | "REMOVE_ERROR_CODE"
  | "DATA_UPDATE_FAILED_ERROR_CODE";

/**
 * The numeric error codes, as read off the injected namespace.
 *
 * Read from the library's `errors` table rather than repeated as literals: they
 * are the library's public constants, and a copy of them here would be a second
 * source of truth that goes stale without saying so. Every one optional, because
 * a build may hand over a namespace without the table — in which case the string
 * tags still classify the failures.
 */
export type DashErrorCodesLike = Readonly<Partial<Record<DashErrorCodeName, number>>>;

/**
 * A dash.js listener.
 *
 * One argument, unlike hls.js's `(event, data)`: dash.js hands the listener its
 * payload object and nothing else.
 */
export type DashListenerLike = (event: unknown) => void;

export interface DashPlayerLike {
  /**
   * Attach the element and start loading, in one call.
   *
   * Not `attachView` plus `attachSource`: those exist, but `initialize` is the
   * entry point dash.js documents, and the one that leaves the player ready for
   * the queries below rather than throwing out of them.
   *
   * `startTime` is a `string | number` union because that is what the library
   * declares — it takes a time string as readily as seconds — and narrowing it to
   * the `number` this engine actually passes would make the real `MediaPlayer`
   * class unassignable to this interface. Verified against the installed `dashjs`
   * types: with `number`, TS refuses the library's own overload set and the error
   * blames this seam rather than naming the mismatch. The engine itself never
   * passes a string; `applySource` converts nothing because there is nothing to
   * convert.
   */
  initialize(
    view: HTMLMediaElementLike,
    source: string,
    autoPlay: boolean,
    startTime?: number | string,
  ): void;
  destroy(): void;
  on(event: string, listener: DashListenerLike): void;
  /** Merges into the current settings. Anything omitted is left alone. */
  updateSettings(settings: DashSettingsLike): void;
  /** The ladder, as filtered by the app's own bitrate limits. */
  getRepresentationsByType(type: string): readonly DashRepresentationLike[];
  setRepresentationForTypeById(type: string, id: string, forceReplace?: boolean): void;
  getTracksFor(type: string): readonly DashTrackLike[];
  /** Selects an audio or text track. */
  setCurrentTrack(track: DashTrackLike): void;
  /** Whether text is rendered at all. */
  enableText(enable: boolean): boolean;
}

export interface DashFactoryLike {
  create(): DashPlayerLike;
}

/**
 * The injected library.
 *
 * dash.js exports `MediaPlayer` as a function carrying statics — calling it
 * reaches `create()`, and the event names and error codes hang off it — so the
 * seam is a callable with properties, which is what it really is.
 */
export interface DashMediaPlayerLike {
  (): DashFactoryLike;
  /** Event names. `ERROR` is the only one this engine needs. */
  readonly events?: { readonly ERROR?: string };
  /** Numeric error codes. See `DashErrorCodesLike`. */
  readonly errors?: DashErrorCodesLike;
}

export interface DashEngineOptions extends WebEngineOptions {
  /** dash.js's `MediaPlayer` factory: `createDashEngine({ dash: MediaPlayer, element })`. */
  readonly dash: DashMediaPlayerLike;
  /** dash.js settings, merged over this engine's bounded retry policy. */
  readonly config?: DashSettingsLike;
}

/** Build a DASH engine over an injected dash.js. */
export function createDashEngine(options: DashEngineOptions): DashPlaybackEngine {
  return new DashPlaybackEngine(options);
}

export class DashPlaybackEngine extends WebPlaybackEngine {
  protected override readonly engineId: string = DASH_ENGINE_ID;

  private readonly dash: DashMediaPlayerLike;
  private readonly config: DashSettingsLike;
  private readonly errorEvent: string;
  /** The numeric codes to classify by, resolved once from the namespace. */
  private readonly codes: DashCodes;

  /** The live player, or `undefined` before the first load and after teardown. */
  private player: DashPlayerLike | undefined;
  /** The current load's start position and generation token. See `load`. */
  private startPosition: number | undefined;
  private dashLoadGeneration = 0;

  constructor(options: DashEngineOptions) {
    if (typeof options.dash !== "function") {
      // A wiring mistake fails where it is made, rather than at the first stream
      // as "this stream could not be opened" — which would send the reader to the
      // URL instead of to the factory that built this engine.
      throw new TypeError(
        "createDashEngine needs the dash.js MediaPlayer factory: createDashEngine({ dash: MediaPlayer, element })",
      );
    }

    super(options);
    this.dash = options.dash;
    this.config = options.config ?? {};
    this.errorEvent = errorEventName(options.dash);
    this.codes = new DashCodes(options.dash.errors);
  }

  // --- Queries -------------------------------------------------------------

  override getCapabilities(): EngineCapabilities {
    const base = super.getCapabilities();
    return {
      ...base,
      // Unconditional, unlike the HLS engine's: there is no fallback path here
      // that could leave a ladder present but unselectable.
      qualitySelection: "supported",
      // Selected through the library rather than through the element's own track
      // lists, which Chromium does not expose at all — so the base's answer would
      // be "unknown" for a stream whose tracks are perfectly selectable.
      audioTrackSelection: "supported",
      subtitleTrackSelection: "supported",
    };
  }

  /**
   * The representation ladder, with the automatic entry first.
   *
   * Not part of the engine interface — `selectQuality` takes an id but nothing
   * enumerates them — so, like `catch` on a promise, the read has to exist
   * somewhere. See `EngineQuality`.
   */
  override getQualities(): readonly EngineQuality[] {
    const representations = this.representations();
    if (representations.length === 0) return [];

    const variants = representations.map((representation) => ({
      // The representation's own id, not its position: an MPD is refreshed
      // periodically, and a position is only meaningful within one revision of
      // it. The id survives a refresh, which is what makes a stored quality
      // preference worth storing.
      id: representation.id,
      label: describeVariant({
        width: representation.width,
        height: representation.height,
        bitrate: representation.bandwidth,
      }),
      ...(representation.width === undefined ? {} : { width: representation.width }),
      ...(representation.height === undefined ? {} : { height: representation.height }),
      ...(representation.bandwidth === undefined ? {} : { bitrate: representation.bandwidth }),
    }));

    // First, because automatic is where a fresh load starts, and a menu whose
    // first row is not the current choice reads as if nothing were selected.
    return [{ id: AUTO_QUALITY_ID, label: "Auto", isAuto: true }, ...variants];
  }

  // --- Transport -----------------------------------------------------------

  override async load(source: MediaSource, options: EngineLoadOptions = {}): Promise<void> {
    const gen = ++this.dashLoadGeneration;
    this.startPosition = options.startPosition;
    try {
      await super.load(
        source,
        // The player positions the stream itself when `initialize` is given a
        // start time, so the same number must not also be handed to the element:
        // a seek into a source that has had nothing appended is refused by some
        // browsers and fights the player's positioning in the rest.
        { ...options, startPosition: undefined },
      );
    } finally {
      if (this.dashLoadGeneration === gen) this.startPosition = undefined;
    }
  }

  override async selectQuality(id: string | null): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const player = this.player;
    if (player === undefined) return;

    if (id === null || id === AUTO_QUALITY_ID) {
      // Only the ABR switch: the library keeps its own last choice and returns to
      // it when automatic selection resumes, so clearing the manual
      // representation would be a second, redundant instruction.
      player.updateSettings(autoSwitch(true));
      return;
    }

    // Validated against the ladder rather than trusted: an id a caller stored
    // from a previous stream is not worth throwing over, but passing it on would
    // send the library looking through its ladder for something that is not
    // there.
    if (!this.representations().some((representation) => representation.id === id)) return;

    // Manual selection, in this order: dash.js documents that a manually chosen
    // representation "will be overwritten by the ABR rules unless
    // autoSwitchBitrate is set to false", so switching automatic selection off
    // *first* is what makes the choice stick. The reverse order leaves the ABR
    // controller free to override the user's choice on its next tick.
    player.updateSettings(autoSwitch(false));
    player.setRepresentationForTypeById(VIDEO_TYPE, id, true);
  }

  override async selectAudioTrack(id: string): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const track = this.trackBy("audio", id);
    if (track === undefined) return;

    // The library's own track object, handed straight back to it: it is the object
    // the player indexes its internal state by, and a structural copy carrying the
    // same fields would not be recognised as one of its tracks.
    this.player?.setCurrentTrack(track);
    this.emit("track-changed", { kind: "audio", id });
  }

  override async selectSubtitleTrack(id: string | null): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const player = this.player;
    if (player === undefined) return;

    if (id === null) {
      // The only way to turn subtitles off: this API has an "enable text"
      // switch rather than an "off" track.
      player.enableText(false);
      this.emit("track-changed", { kind: "subtitle", id: null });
      return;
    }

    const track = this.trackBy("text", id);
    if (track === undefined) return;
    // Enable, then select. Rendering a track requires text to be enabled at all,
    // and dash.js turns text off by way of the track modes — so selecting first
    // and enabling second would leave the menu showing a subtitle track the
    // renderer has not been told to draw.
    player.enableText(true);
    player.setCurrentTrack(track);
    this.emit("track-changed", { kind: "subtitle", id });
  }

  // --- Teardown ------------------------------------------------------------

  override async destroy(): Promise<void> {
    // The base first, so this engine's element listeners are off before the
    // library tears the element down — dash.js resets the element on its way out,
    // which fires `emptied` and `durationchange`. Then the player, which still
    // owns the element until it has released it.
    await super.destroy();
    this.detachPlayer();
  }

  // --- Hooks for the base --------------------------------------------------

  /**
   * Build a player and hand it the URL.
   *
   * This is where the resolved URL arrives: by now a blob or an in-memory source
   * has become an object URL, which dash.js fetches from like any other.
   */
  protected override applySource(url: string): void {
    // One player per element, always: a second one attached to the same element
    // takes its `MediaSource` from the first, and the loser keeps fetching
    // segments that nothing will ever play.
    this.detachPlayer();

    const player = this.dash().create();
    this.player = player;
    this.watchErrors(player);

    // The retry policy first, so that it covers the manifest fetch `initialize` is
    // about to start: settings applied afterwards would bound every request
    // except the one most likely to fail.
    player.updateSettings(this.settings());

    const start = this.startPosition;
    // `autoPlay` false, always: the element is the transport, and this engine's
    // `play()` is what starts playback — after the base has applied the load's own
    // `autoplay` option and its autoplay-policy handling. A player told to
    // autoplay would call `play()` on the element itself, out of order and without
    // the policy branch.
    if (start !== undefined && start > 0) {
      player.initialize(this.element, url, false, start);
    } else {
      // No start time at all rather than a zero: dash.js reads an absent start as
      // "from the beginning, or the live edge", and `0` as a request to seek to
      // zero, which a live stream cannot honour.
      player.initialize(this.element, url, false);
    }
  }

  /**
   * The settings for a load: the bounded retry policy, with the app's own
   * settings laid over it key by key.
   *
   * The extra level of merging is not decoration, and the reason is the mirror
   * image of the HLS engine's problem. There, hls.js replaces a whole policy, so
   * a partial one is a bug; here, a plain `{...BOUNDED_RETRY, ...config}` spread
   * would let *any* `streaming` setting the app passes — a `liveDelay`, an ABR
   * rule — replace the entire group and drop the retry bounds with it, which is
   * the brief's "bounded retries" requirement failing through the back door. The
   * app can still widen or narrow the policy by naming those keys itself.
   */
  private settings(): DashSettingsLike {
    const app = this.config.streaming;
    return {
      ...BOUNDED_RETRY,
      ...this.config,
      streaming: {
        ...BOUNDED_RETRY.streaming,
        ...app,
        retryAttempts: { ...BOUNDED_RETRY.streaming.retryAttempts, ...app?.retryAttempts },
        retryIntervals: { ...BOUNDED_RETRY.streaming.retryIntervals, ...app?.retryIntervals },
      },
    };
  }

  /**
   * Tracks as the manifest describes them, falling back to the element.
   *
   * Per list, not as a whole: a manifest that declares text tracks but no ladder
   * — or the window before the MPD has parsed at all — would otherwise hide
   * tracks the browser can already see.
   */
  protected override collectTracks(): MediaTracks {
    // A probe that ran over the actual bytes outranks a manifest, which only
    // describes what *should* be there. Same rule the base applies to the
    // browser's own probe, and the reason `setTracks` exists.
    if (this.trackOverride !== undefined) return this.trackOverride;

    const browser = this.probeBrowser().tracks;
    if (this.player === undefined) return browser;

    const manifest = this.probeManifest();
    return {
      video: manifest.video.length > 0 ? manifest.video : browser.video,
      audio: manifest.audio.length > 0 ? manifest.audio : browser.audio,
      subtitle: manifest.subtitle.length > 0 ? manifest.subtitle : browser.subtitle,
      chapters: browser.chapters,
    };
  }

  // --- The library path ----------------------------------------------------

  /**
   * Subscribe to the player's failures, and only to its failures.
   *
   * Everything else dash.js reports is plumbing the element already reports —
   * buffering, seeking, the position — and driving the state machine from two
   * sources is how a player ends up believing two different things at once.
   */
  private watchErrors(player: DashPlayerLike): void {
    // Subscribed on the *player*, not the element, even though dash.js's failure
    // event is literally named `"error"` — the same word the element's own failure
    // event uses. The element's `error` is handled by the base engine, which
    // classifies it from the element's `MediaError`; this one carries dash.js's
    // payloads and would be meaningless to that classifier.
    player.on(this.errorEvent, (event) => {
      // Ignored unless this is still the player in use. A library that emits
      // from a fetch already in flight when it is torn down would otherwise
      // report a failure of the stream the user has just left — over the new
      // one that is loading perfectly well. The identity check is what makes
      // "only the current player may move this engine's state" a fact rather
      // than an assumption about the library's teardown order.
      if (this.player !== player) return;
      this.onPlayerError(event);
    });
  }

  /**
   * Report a failure the library could not fix.
   *
   * There is no engine-level recovery here, and that is a decision rather than an
   * omission. The HLS engine retries in place because hls.js offers two narrow,
   * cheap remedies — `startLoad()`, which resumes, and `recoverMediaError()`,
   * which rebuilds one `SourceBuffer`. dash.js's equivalent is re-attaching the
   * whole source, which is not a retry but a restart: it re-runs manifest loading,
   * rebuilds every buffer and re-seeks, all behind a user watching a spinner. The
   * library has already retried within the bounded policy set in `applySource`, so
   * what arrives here is a real failure — and it carries `retryable`, so the UI
   * can offer the retry this engine declined to perform silently.
   */
  private onPlayerError(event: unknown): void {
    const failure = asFailure(event);
    // A payload with nothing in it is not a failure anyone can act on, and
    // reporting it would show the user an empty error.
    if (failure === undefined) return;
    this.reportError(this.classify(failure));
  }

  /**
   * Take the player off the element and let it free what it holds.
   *
   * The field is cleared before the call, which is also what makes `destroy()`
   * idempotent here: a second call finds nothing to tear down.
   */
  private detachPlayer(): void {
    const player = this.player;
    if (player === undefined) return;
    this.player = undefined;
    try {
      player.destroy();
    } catch (error) {
      // `destroy()` runs from unmount paths, where a throw takes the component
      // tree down with it, and there is nothing left to fix by then.
      log.debug("the dash player did not tear down cleanly", { error: message(error) });
    }
  }

  /**
   * Classify a library failure into the package's error taxonomy.
   *
   * Transport failures go through `classifyNetworkError`, which is the one place
   * that knows a CORS failure from a cancelled request; the rest are decided by
   * the failure's tag or its code, and the message comes from this module's tables
   * because the library's own text is often just a number.
   */
  private classify(failure: DashFailure): MediaError {
    const source = this.describeSource();
    const kind = this.failureKind(failure);
    // The kind, not the slug, decides this one sentence. A licence refusal
    // arrives either as a tag that names its family or as one of the fifteen
    // key-system codes, and the person reading the message needs the same
    // explanation either way — "the provider would not let this browser play the
    // stream" — rather than "could not be played (error 114)".
    const described = kind === "permission" ? LICENCE_MESSAGE : describeFailure(failure);
    const classified =
      kind === "network"
        ? classifyNetworkError(new Error(described), source)
        : new MediaError(kind, described, {
            source,
            // A format the runtime cannot play and a licence it cannot obtain are
            // both permanence by policy rather than by taxonomy default: asking
            // again produces the same answer.
            ...(kind === "permission" || kind === "unsupported-format" ? { retryable: false } : {}),
          });

    // Rebuilt so the library's own vocabulary survives into `details` on every
    // path — including the ones the taxonomy's helpers build, which have no way to
    // know about dash.js.
    return new MediaError(classified.kind, classified.message, {
      cause: classified.cause,
      retryable: classified.retryable,
      source,
      details: {
        ...classified.details,
        ...(failure.tag === undefined ? {} : { dash: failure.tag }),
        ...(failure.code === undefined ? {} : { dashCode: failure.code }),
        ...(failure.url === undefined ? {} : { dashUrl: redactUrlForError(failure.url) }),
      },
    });
  }

  /** The taxonomy kind a failure implies. See `DashCodes` for the number sets. */
  private failureKind(failure: DashFailure): MediaErrorKind {
    switch (failure.tag) {
      case "download":
        return "network";
      case "capability":
      case "mediasource":
      case "manifestError":
        // No Media Source Extensions, or none that can carry these bytes, or an
        // MPD that cannot be read at all. None of the three is retryable: the same
        // browser will give the same answer about the same manifest.
        return "unsupported-format";
      case "cc":
        return "subtitle-parse";
      case "key_session":
      case "key_message":
        return "permission";
      default:
        break;
    }

    const code = failure.code;
    if (code === undefined) return "unknown";
    if (this.codes.network.has(code)) return "network";
    if (this.codes.capability.has(code)) return "unsupported-format";
    if (this.codes.manifest.has(code)) return "unsupported-format";
    if (this.codes.licence.has(code)) return "permission";
    // Appending to or updating the buffer failed. `decode` rather than
    // `unsupported-format`: the bytes arrived and the browser accepted the format,
    // so this is the failure a reload can genuinely fix.
    if (this.codes.buffer.has(code)) return "decode";
    return "unknown";
  }

  // --- Internals -----------------------------------------------------------

  /**
   * The video ladder, or an empty list.
   *
   * Guarded because dash.js *throws* from its queries before a manifest is
   * initialized — and throws a bare string, not an `Error`, so a caller checking
   * `instanceof Error` would not recognise it and a `getQualities()` called a
   * moment too early would take down the render that called it.
   */
  private representations(): readonly DashRepresentationLike[] {
    const player = this.player;
    if (player === undefined) return [];
    try {
      return player.getRepresentationsByType(VIDEO_TYPE);
    } catch (error) {
      log.debug("the dash player has no ladder yet", { error: message(error) });
      return [];
    }
  }

  /**
   * The library's tracks of a kind, or an empty list.
   *
   * The same guard as `representations()`, for the same reason: the query throws
   * until the manifest has been parsed.
   */
  private tracksFor(kind: "audio" | "text"): readonly DashTrackLike[] {
    const player = this.player;
    if (player === undefined) return [];
    try {
      return player.getTracksFor(kind);
    } catch (error) {
      log.debug("the dash player has no track list yet", { error: message(error), kind });
      return [];
    }
  }

  /**
   * One of the library's own track objects, found by the id this engine published.
   *
   * Looked up through `getTracks()` rather than by matching `trackId` against
   * the argument, and the difference is not cosmetic: the id a caller holds is
   * the *published* one — `audio:0:<hash>`, built by the shared probe — while
   * `trackId` returns the library's own (`"aud-en"`). Comparing the two would
   * never match, and every selection would silently do nothing. The index the
   * published track carries is a position in the very list `collectTracks`
   * numbered, which is the library's own list, so it addresses the same track
   * the menu showed.
   */
  private trackBy(kind: "audio" | "text", id: string): DashTrackLike | undefined {
    const published = kind === "audio" ? this.getTracks().audio : this.getTracks().subtitle;
    const index = published.find((track) => track.id === id)?.index;
    return index === undefined ? undefined : this.tracksFor(kind)[index];
  }

  /**
   * The manifest as tracks.
   *
   * Three probes rather than one, for the reason the HLS engine does the same:
   * `probeFromStream` numbers renditions by their position in the list it is
   * given, and audio and text tracks arrive as two separate lists from the
   * library, so each kind has to be numbered from zero independently.
   *
   * Worth doing at all for the frame rate: an MPD that declares `frameRate` gives
   * `stepFrames` something to work with on a stream, which the browser's own probe
   * never can.
   */
  private probeManifest(): MediaTracks {
    const duration = this.element.duration;
    const isLive = !Number.isFinite(duration);
    const name = this.sourceName();

    const ladder = probeFromStream(
      { isLive, duration, variants: this.representations().map(toVariant) },
      name,
    ).tracks;
    const audio = probeFromStream(
      { isLive, renditions: this.tracksFor("audio").map(toAudioRendition) },
      name,
    ).tracks;
    const subtitle = probeFromStream(
      { isLive, renditions: this.tracksFor("text").map(toSubtitleRendition) },
      name,
    ).tracks;

    return {
      video: ladder.video,
      audio: audio.audio,
      subtitle: subtitle.subtitle,
      chapters: ladder.chapters,
    };
  }
}

// --- Module helpers --------------------------------------------------------

/**
 * The event name to subscribe to for failures.
 *
 * Read from the namespace's `events` when it is there, and otherwise taken from
 * the literal dash.js has used since v2 — `"error"`, which is also the element's
 * own failure event name, and therefore the one name this engine must never
 * confuse: the subscription is on the *player*, not the element.
 */
function errorEventName(dash: DashMediaPlayerLike): string {
  return dash.events?.ERROR ?? DASH_ERROR_EVENT;
}

/** A reported failure, in the terms this engine classifies by. */
interface DashFailure {
  /** `"download"`, `"capability"`, `"manifestError"`, `"cc"`, `"key_session"`, … */
  readonly tag?: string;
  /** A number from the library's `errors` table, when it reported one. */
  readonly code?: number;
  /** The library's own text, kept for the log and for unclassified failures. */
  readonly message?: string;
  /** The URL a download failure names, when it names one. */
  readonly url?: string;
}

/**
 * The classification sets, resolved from the library's own `errors` table.
 *
 * Sets rather than a switch over numbers, because the numbers are the library's
 * and several of them mean the same thing here; a set holds the "several" without
 * repeating the decision.
 */
class DashCodes {
  readonly network: ReadonlySet<number>;
  readonly manifest: ReadonlySet<number>;
  readonly capability: ReadonlySet<number>;
  readonly licence: ReadonlySet<number>;
  readonly buffer: ReadonlySet<number>;

  constructor(codes: DashErrorCodesLike | undefined) {
    // A missing table yields empty sets, so a stripped build classifies by tag
    // alone rather than by matching `undefined` against every code it sees.
    this.network = numbers(codes, [
      "MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE",
      "XLINK_LOADER_LOADING_FAILURE_ERROR_CODE",
      "SEGMENT_BASE_LOADER_ERROR_CODE",
      "FRAGMENT_LOADER_LOADING_FAILURE_ERROR_CODE",
      "FRAGMENT_LOADER_NULL_REQUEST_ERROR_CODE",
      "URL_RESOLUTION_FAILED_GENERIC_ERROR_CODE",
      // Not a fetch that failed but a clock that drifted too far from the
      // server's, which is the same family: the transport, not the media.
      "TIME_SYNC_FAILED_ERROR_CODE",
      "DOWNLOAD_ERROR_ID_MANIFEST_CODE",
      "DOWNLOAD_ERROR_ID_CONTENT_CODE",
      "DOWNLOAD_ERROR_ID_INITIALIZATION_CODE",
      "DOWNLOAD_ERROR_ID_SIDX_CODE",
      "DOWNLOAD_ERROR_ID_XLINK_CODE",
    ]);
    this.manifest = numbers(codes, [
      "MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE",
      "MANIFEST_ERROR_ID_PARSE_CODE",
      "MANIFEST_ERROR_ID_NOSTREAMS_CODE",
      "MANIFEST_ERROR_ID_MULTIPLEXED_CODE",
      "TIMED_TEXT_ERROR_ID_PARSE_CODE",
    ]);
    this.capability = numbers(codes, [
      "CAPABILITY_MEDIASOURCE_ERROR_CODE",
      "MEDIASOURCE_TYPE_UNSUPPORTED_CODE",
      // Smooth Streaming's own refusals. dash.js can read the manifests but no
      // browser can play what they describe, which is the same answer.
      "MSS_UNSUPPORTED_CODEC_CODE",
      "MSS_NO_TFRF_CODE",
    ]);
    // The whole key system, listed code by code because that is the only way to
    // recognise it: unlike the tags — where `key_session` names the family — the
    // numbers are indistinguishable from any other failure's. Media Keys rather
    // than Media Source for the capability code, because a browser with no DRM
    // is a browser that cannot obtain a licence.
    this.licence = numbers(codes, [
      "CAPABILITY_MEDIAKEYS_ERROR_CODE",
      "MEDIA_KEYERR_CODE",
      "MEDIA_KEYERR_UNKNOWN_CODE",
      "MEDIA_KEYERR_CLIENT_CODE",
      "MEDIA_KEYERR_SERVICE_CODE",
      "MEDIA_KEYERR_OUTPUT_CODE",
      "MEDIA_KEYERR_HARDWARECHANGE_CODE",
      "MEDIA_KEYERR_DOMAIN_CODE",
      "MEDIA_KEY_MESSAGE_ERROR_CODE",
      "MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_CODE",
      "MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_CODE",
      "MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE",
      "KEY_STATUS_CHANGED_EXPIRED_ERROR_CODE",
      "KEY_SYSTEM_ACCESS_DENIED_ERROR_CODE",
      "KEY_SESSION_CREATED_ERROR_CODE",
      "SERVER_CERTIFICATE_UPDATED_ERROR_CODE",
    ]);
    this.buffer = numbers(codes, [
      "APPEND_ERROR_CODE",
      "REMOVE_ERROR_CODE",
      "DATA_UPDATE_FAILED_ERROR_CODE",
    ]);
  }
}

/** The numbers named, skipping the ones this build does not publish. */
function numbers(
  codes: DashErrorCodesLike | undefined,
  names: readonly DashErrorCodeName[],
): ReadonlySet<number> {
  const found = new Set<number>();
  if (codes === undefined) return found;
  for (const name of names) {
    const value = codes[name];
    if (typeof value === "number") found.add(value);
  }
  return found;
}

/** The failure inside a payload, whatever shape the payload turned out to be. */
function asFailure(event: unknown): DashFailure | undefined {
  if (typeof event !== "object" || event === null) return undefined;
  const payload = event as DashErrorEventLike;
  const error = payload.error;
  const url = urlOf(payload.event);

  if (typeof error === "string") {
    return { tag: error, ...(url === undefined ? {} : { url }) };
  }

  if (typeof error === "object" && error !== null) {
    const coded = error as { readonly code?: unknown; readonly message?: unknown };
    return {
      ...(typeof coded.code === "number" ? { code: coded.code } : {}),
      ...(typeof coded.message === "string" ? { message: coded.message } : {}),
      ...(url === undefined ? {} : { url }),
    };
  }

  // Neither a tag nor a code: only worth reporting if it at least names what it
  // was fetching, because that is what makes it diagnosable.
  return url === undefined ? undefined : { url };
}

/** The URL a failure's own detail object names, when it names one. */
function urlOf(detail: unknown): string | undefined {
  if (typeof detail !== "object" || detail === null) return undefined;
  const url = (detail as { readonly url?: unknown }).url;
  return typeof url === "string" ? url : undefined;
}

/** What to tell the user about a failure. See `TAG_MESSAGES`. */
function describeFailure(failure: DashFailure): string {
  if (failure.tag !== undefined) {
    const known = TAG_MESSAGES.get(failure.tag);
    if (known !== undefined) return known;
  }
  // The library's own text when there is any, and otherwise the code: an unlisted
  // failure is exactly the one worth being able to search for.
  if (failure.message !== undefined && failure.message !== "") return failure.message;
  return failure.code === undefined
    ? "This stream could not be played."
    : `This stream could not be played (error ${failure.code}).`;
}

/** The settings object that turns ABR on or off for the video track. */
function autoSwitch(enabled: boolean): DashSettingsLike {
  return { streaming: { abr: { autoSwitchBitrate: { video: enabled } } } };
}

/**
 * The id this engine publishes for a track.
 *
 * The library's own id when it has one, and otherwise the language and codec: a
 * `MediaInfo` may carry a null id, and an empty string would make every such track
 * look like the same track to a selection by id.
 */
function trackId(kind: string, track: DashTrackLike): string {
  if (track.id !== undefined && track.id !== null && track.id !== "") return track.id;
  return `${kind}:${track.lang ?? "und"}:${track.codec ?? "unknown"}`;
}

/** A manifest representation as the shared stream normaliser wants it. */
function toVariant(representation: DashRepresentationLike): StreamVariant {
  return {
    id: representation.id,
    // Carried for completeness: the library owns fetching, so the engine never
    // asks a representation for its URL.
    uri: "",
    ...(representation.bandwidth === undefined ? {} : { bandwidth: representation.bandwidth }),
    ...(representation.width === undefined ? {} : { width: representation.width }),
    ...(representation.height === undefined ? {} : { height: representation.height }),
    ...(representation.frameRate === undefined ? {} : { frameRate: representation.frameRate }),
    ...(representation.codecs === undefined || representation.codecs === null
      ? {}
      : { codecs: representation.codecs }),
  };
}

function toAudioRendition(track: DashTrackLike): MediaRendition {
  return { ...toRendition("audio", track), type: "audio" };
}

function toSubtitleRendition(track: DashTrackLike): MediaRendition {
  return { ...toRendition("text", track), type: "subtitles" };
}

/**
 * The fields a DASH `MediaInfo` and a `MediaRendition` share.
 *
 * The default and forced flags come from the manifest's roles rather than from a
 * field of their own: DASH expresses both with `<Role>`, and reading those is the
 * only way to know which track a player should start on. A `MediaInfo` carries no
 * AUTOSELECT equivalent either — automatic selection is the library's decision
 * rather than a property of the track — so that flag is always false here.
 */
function toRendition(kind: "audio" | "text", track: DashTrackLike): Omit<MediaRendition, "type"> {
  const label = track.labels?.[0]?.text;
  const language = track.lang ?? track.labels?.[0]?.lang;
  return {
    id: trackId(kind, track),
    isDefault: hasRole(track, "main"),
    isForced: hasRole(track, "forced-subtitle"),
    isAutoselect: false,
    ...(label === undefined || label === "" ? {} : { name: label }),
    ...(language === undefined || language === null || language === "" ? {} : { language }),
  };
}

/** Whether a track's manifest roles include one of these values. */
function hasRole(track: DashTrackLike, ...values: readonly string[]): boolean {
  return (track.roles ?? []).some(
    (role) => role.value !== undefined && values.includes(role.value),
  );
}

/** What a thrown value says, without assuming it is an `Error`. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
