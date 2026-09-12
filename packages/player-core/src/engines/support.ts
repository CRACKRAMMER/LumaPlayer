/**
 * Primitives the engines need and the frozen `PlaybackEngine` interface
 * deliberately does not carry.
 *
 * Everything here is shared by two or more of `web`, `hls` and `dash`, and none
 * of it belongs in `../engine`: that module is the contract every engine
 * satisfies, and a helper that only exists because the web platform has an
 * awkward shape would be a leak of the web platform into an interface a native
 * engine also has to implement.
 */

import { MediaError } from "@luma/media-core";
import { destroyedError } from "../engine";

/**
 * Reject a call made after `destroy()`.
 *
 * Every engine has its own id because the rejection message names the engine —
 * "the hls playback engine has been destroyed" is what makes a log line from a
 * Tauri session diagnosable, and the streaming engines wrap a web engine
 * internally, so a leaked `destroyedError("web")` from an HLS engine would name
 * the wrong object.
 */
export function throwIfDestroyed(destroyed: boolean, engineId: string): void {
  if (destroyed) throw destroyedError(engineId);
}

/**
 * Build an error for an operation the engine cannot perform at all.
 *
 * The taxonomy in `media-core` classifies *media* failures — a codec, a
 * transport, a permission — and has no kind for "this operation does not apply
 * to this media". Reporting a live-stream seek as `unsupported-format` would
 * reach the user as "This format is not supported by your browser", which is
 * both wrong and alarming, and `aborted` would claim something cancelled it.
 * `unknown` with a specific message is the honest answer until the taxonomy
 * grows a kind for it; `retryable` is forced false because retrying is exactly
 * what will not help.
 *
 * Callers are expected to consult `getCapabilities()` first: reaching here is a
 * caller that did not, and the message is written for the log rather than the
 * screen.
 */
export function unsupportedOperation(
  description: string,
  details: Readonly<Record<string, unknown>> = {},
): MediaError {
  return new MediaError("unknown", description, { retryable: false, details });
}

/**
 * The quality id of the "let the engine choose" entry.
 *
 * `selectQuality` takes `null` for automatic per the engine contract, but a menu
 * built from `getQualities()` needs something to put in the list; this is that
 * id, and every engine's `selectQuality` accepts it as well as `null`. Shared
 * rather than declared per engine because a UI that stores the user's choice
 * must be able to restore it after the stream is reopened by a different engine.
 */
export const AUTO_QUALITY_ID = "auto";

/**
 * One selectable variant, as a quality menu needs it.
 *
 * `PlaybackEngine.selectQuality(id)` selects a quality but the interface offers
 * no way to enumerate them, so each streaming engine also exposes
 * `getQualities()`. The shape is defined here rather than per engine because the
 * UI renders one menu regardless of which engine is behind it.
 */
export interface EngineQuality {
  /** Pass to `selectQuality`. `null` selects `isAuto`. */
  readonly id: string;
  /** Ready to render, e.g. `"1080p"`, `"1280×720"`, `"2.4 Mbps"`. */
  readonly label: string;
  readonly width?: number;
  readonly height?: number;
  /** Bits per second, when the manifest declares one. */
  readonly bitrate?: number;
  /** True for the single entry that means "let the engine choose". */
  readonly isAuto?: boolean;
}

/**
 * A human label for a variant, preferring the most specific fact available.
 *
 * Resolution is what a viewer recognises ("1080p"), but a manifest may declare
 * only a bitrate — and for audio-only ladders there is no resolution at all, so
 * falling back to bitrate rather than to "Variant 3" is what keeps the menu
 * usable.
 */
export function describeVariant(variant: {
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly bitrate?: number | undefined;
  readonly name?: string | undefined;
}): string {
  if (variant.name !== undefined && variant.name !== "") return variant.name;
  if (variant.height !== undefined && variant.height > 0) return `${variant.height}p`;
  if (variant.bitrate !== undefined && variant.bitrate > 0) {
    return `${(variant.bitrate / 1_000_000).toFixed(1)} Mbps`;
  }
  if (variant.width !== undefined && variant.width > 0) return `${variant.width}px`;
  return "Auto";
}
