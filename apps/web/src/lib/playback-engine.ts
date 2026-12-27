/**
 * Which engine plays this source, and how it gets built.
 *
 * `@luma/player-core` deliberately has no engine selection: it exports three
 * engines and `PlayerController` takes whichever it is given, because the answer
 * depends on the source and only the application has the source. This file is
 * that answer, and it is the only place in Luma that decides.
 *
 * ## Why the choice is per source rather than per session
 *
 * It would be tidier to build one engine at startup and keep it. It would also
 * be wrong, in a way that is invisible until a user meets it:
 *
 *  - `HlsPlaybackEngine.attachLibrary` hands *every* source to hls.js once the
 *    library runs, because it cannot know a manifest from a fragment until it
 *    fetches one. A progressive MP4 given to it is not played natively and does
 *    not fall back — it fails as a manifest load error.
 *  - The converse holds too, and the cost is asymmetric: asking a plain
 *    `HTMLMediaElement` for a `.m3u8` works on Safari and fails everywhere else,
 *    which is the most common cross-browser media bug there is.
 *
 * So the kind is derived from each source, and a source that needs a different
 * engine than the one currently loaded makes the controller swap it —
 * `PlayerController.replaceEngine`, in `player-frame.ts`. The queue, the
 * history, the resume position and the user's settings survive the swap, which
 * is the whole reason that method exists rather than the frame being rebuilt.
 *
 * ## Why two of the three are imported lazily
 *
 * `hls.js` and `dashjs` are each larger than the rest of the application
 * together, and a library of local files needs neither. A static import would
 * put both in the entry chunk of a page whose first screen is a grid of posters.
 * The dynamic import is what makes the cost proportional to what the user
 * actually opened.
 *
 * `MediaSource.stream` is already the answer when the URL came through
 * media-core: `urlSource()` infers it from the path and from a `format=` query
 * parameter, which is what CDNs actually emit. Nothing here re-derives it.
 */

import { resolveTarget, type MediaSource, type StreamKind } from "@luma/media-core";
import type { MpvContract } from "@luma/platform";
import { createWebEngine, type LocalSourceResolver, type PlaybackEngine } from "@luma/player-core";

import {
  readDesktopEnginePreference,
  type DesktopEnginePreference,
} from "./desktop-preferences";
import { createImageEngine } from "./image-engine";
import { createMpvEngine } from "./mpv-engine";
import { isLikelyImageSource } from "./playback-plan-runner";

/**
 * Which engine a source needs.
 *
 * `progressive` is the honest name rather than `web`: the engine is
 * `WebPlaybackEngine`, but so are the other two — they subclass it — and what
 * distinguishes this one is that the media element plays the bytes itself.
 * `mpv` drives the desktop native `libmpv` decoding and OpenGL render engine.
 */
export type PlaybackEngineKind = "progressive" | "image" | "mpv" | StreamKind;

export interface EngineSelectionOptions {
  /** Whether the desktop native `libmpv` runtime is available and render-ready. */
  readonly mpvAvailable?: boolean;
  /** Optional explicit engine preference override (defaults to stored desktop preference). */
  readonly desktopEngine?: DesktopEnginePreference;
}

export function engineKindFor(
  source: MediaSource,
  options?: EngineSelectionOptions,
): PlaybackEngineKind {
  if (isLikelyImageSource(source)) return "image";
  const resolved = resolveTarget(source);
  if (
    options?.mpvAvailable === true &&
    (options.desktopEngine ?? readDesktopEnginePreference()) === "mpv" &&
    (resolved.kind === "file" || resolved.kind === "url")
  ) {
    return "mpv";
  }
  // Only a `url` can be a stream: a path, a blob, a handle and an in-memory
  // buffer are all files, and a file is never a manifest. `stream` is set on
  // `UrlSource` alone, for exactly this reason.
  if (resolved.kind !== "url") return "progressive";
  return resolved.stream ?? "progressive";
}

export interface BuildEngineOptions {
  readonly element: HTMLElement;
  /** Absent on the web; supplied by the desktop entry point. */
  readonly resolveLocalSource?: LocalSourceResolver;
  /** Optional desktop native `libmpv` bridge. */
  readonly mpv?: MpvContract;
}

export interface ProgressiveEngineOptions {
  readonly element: HTMLMediaElement;
  readonly resolveLocalSource?: LocalSourceResolver;
}

/**
 * The engine that needs no library, and so is ready before any source is.
 *
 * Exists as its own function because `createPlayerFrame` has to hand a live
 * controller to the first render, which is before anything has been opened and
 * therefore before the kind is known. Progressive is the only engine that can
 * answer that: it is the media element, it imports nothing, and building one is
 * pure object construction with no I/O behind it. A streaming source swaps it
 * out a moment later.
 */
export function createProgressiveEngine(options: ProgressiveEngineOptions): PlaybackEngine {
  return createWebEngine(sharedMediaOptions(options));
}

/**
 * The engine for a kind, loading its library if that kind needs one.
 *
 * The injection is the point of the engines' constructors — `createHlsEngine`
 * takes the `Hls` class rather than importing it — which is what let
 * `player-core` be tested against a fake library with no bundler involved. This
 * is the one place that pays for that, by being the only place that imports the
 * real ones.
 */
export async function buildEngine(
  kind: PlaybackEngineKind,
  options: BuildEngineOptions,
): Promise<PlaybackEngine> {
  if (kind === "image") {
    return createImageEngine({
      element: options.element as HTMLImageElement,
      ...(options.resolveLocalSource === undefined
        ? {}
        : { resolveLocalSource: options.resolveLocalSource }),
    });
  }

  if (kind === "mpv" && options.mpv !== undefined) {
    return createMpvEngine({ mpv: options.mpv });
  }

  const mediaOptions: ProgressiveEngineOptions = {
    element: options.element as HTMLMediaElement,
    ...(options.resolveLocalSource === undefined
      ? {}
      : { resolveLocalSource: options.resolveLocalSource }),
  };
  const shared = sharedMediaOptions(mediaOptions);

  switch (kind) {
    case "mpv":
    case "progressive":
      return createProgressiveEngine(mediaOptions);

    case "hls": {
      // The engine and its library are imported together, and the engine is
      // imported by its package subpath: `@luma/player-core` keeps the two
      // streaming engines off its barrel so that an app which only plays files
      // does not pull their option types into its type graph.
      const [{ createHlsEngine }, { default: Hls }] = await Promise.all([
        import("@luma/player-core/engines/hls"),
        import("hls.js"),
      ]);
      // hls.js's ESM build default-exports the class, whose static
      // `isSupported` is what the engine checks for.
      return createHlsEngine({ ...shared, hls: Hls });
    }

    case "dash": {
      const [{ createDashEngine }, { MediaPlayer }] = await Promise.all([
        import("@luma/player-core/engines/dash"),
        import("dashjs"),
      ]);
      // dash.js exports a factory rather than a class: `MediaPlayer()` returns
      // the player object the engine drives.
      // A one-segment MPD hint can leave no complete segment ready at startup.
      // Use dash.js's service description or segment-based buffer instead.
      return createDashEngine({
        ...shared,
        dash: MediaPlayer,
        config: { streaming: { delay: { useSuggestedPresentationDelay: false } } },
      });
    }
  }
}

/**
 * The option object both builders share.
 *
 * `resolveLocalSource` is spread conditionally rather than passed as
 * `undefined`, because the engines' option types are exact-optional (`?:` under
 * `exactOptionalPropertyTypes`): a present-but-undefined key is a different type
 * from an absent one, and the check inside the engine is on absence.
 */
function sharedMediaOptions(options: ProgressiveEngineOptions): ProgressiveEngineOptions {
  return {
    element: options.element,
    ...(options.resolveLocalSource === undefined
      ? {}
      : { resolveLocalSource: options.resolveLocalSource }),
  };
}
