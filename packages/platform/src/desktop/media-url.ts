/**
 * How a local file becomes something an `HTMLMediaElement` can be pointed at.
 *
 * The web engine cannot open a path — a browser has no filesystem — so on the
 * desktop the question is answered by the shell: `register_media` resolves the
 * path against the folders the user granted, hands back an id, and
 * `commands/protocol.rs` serves the bytes for `luma://media/<id>` with Range
 * support. This module is the whole of the frontend's half of that: mint the
 * URL, and ask the shell to make the id real.
 *
 * ## Why the id is not cached
 *
 * `luma_stream::MediaRegistry::register` returns the same id for the same
 * canonical path, so caching one here would look like a free round trip saved.
 * It is not free: `MediaRegistry::clear` runs when playback ends, which is
 * precisely the moment a queue entry is about to be played again. A remembered
 * `luma://media/<id>` whose registration has been dropped resolves to nothing,
 * and the user gets a media error on a file that is sitting right there; asking
 * again re-registers it and returns the *same* id. So the cheap-looking
 * optimisation is a bug with a delay on it, and there is no cache.
 *
 * ## Why a handle is declined rather than converted
 *
 * A `FileHandleSource` carries a `FileSystemFileHandle`, which exposes no path
 * and exists in a WebView only where the File System Access API does. There is
 * nothing here to register, so this declines and the engine's own refusal — the
 * one that suggests the picker — is what the user sees. Returning `undefined`
 * is the whole point of that arm in the resolver contract: declining is a
 * supported answer, not a failure.
 *
 * ## Why the id is checked before it becomes a URL
 *
 * The protocol handler already rejects a malformed id with a 404
 * (`protocol.rs::is_well_formed_id`), so this check is not the security
 * boundary — a hostile id cannot traverse anything either way, because the
 * registry is the only thing that turns an id back into a path. What it buys is
 * diagnosability. The scheme is written down twice, in Rust and here, and the
 * failure mode of a mismatch is a black rectangle that logs nothing; a
 * rejection naming the id's shape is a message that says which of the two
 * halves is wrong.
 */

import { MediaError } from "@luma/media-core";
import type { LocalSourceResolver } from "@luma/player-core";
import { type BridgeOptions, createBridge } from "./bridge";

/**
 * The scheme `protocol.rs` registers. Must match `protocol::SCHEME`.
 *
 * Exported rather than inlined into `mediaUrl` because the scheme is the
 * application's, not this function's: anything that needs to recognise a Luma
 * media URL — a diagnostic, a test, a future service worker — should ask here
 * rather than spell `"luma"` a second time.
 */
export const MEDIA_SCHEME = "luma";

/**
 * The id alphabet `luma_stream::MediaRegistry::mint` produces: `m`, then hex.
 *
 * Written to admit exactly what `protocol.rs::is_well_formed_id` admits — one
 * to sixty-three hex digits after the `m`, so two to sixty-four characters
 * total. Being *stricter* than the handler would be the worse of the two
 * mistakes: it would refuse an id the shell considers valid, on a file the user
 * can see, for no reason either end could explain.
 */
const MEDIA_ID_PATTERN = /^m[0-9a-f]{1,63}$/;

/**
 * Validated loopback HTTP Range streaming URL minted by `media_server.rs`.
 *
 * Accepts strictly `http://127.0.0.1:<port>/media/<id>?t=<hex-token>` so an
 * unexpected or untrusted URL can never override the protocol boundary.
 */
const LOOPBACK_STREAM_URL_PATTERN =
  /^http:\/\/127\.0\.0\.1:(\d{1,5})\/media\/(m[0-9a-f]{1,63})\?t=[0-9a-f]{32,128}$/;

/**
 * Resolve the playable URL for a registered media id, preferring the desktop
 * shell's authenticated loopback HTTP Range streaming URL when present and
 * valid, and falling back to the `luma://` custom protocol otherwise.
 */
export function resolveMediaStreamUrl(id: string, streamUrl?: string): string {
  // Always validate the id first so a protocol-alphabet drift is surfaced loudly.
  const fallback = mediaUrl(id);
  if (streamUrl === undefined) return fallback;
  const match = LOOPBACK_STREAM_URL_PATTERN.exec(streamUrl);
  if (match === null) return fallback;
  const port = Number(match[1]);
  const urlId = match[2];
  if (!Number.isInteger(port) || port < 1 || port > 65535 || urlId !== id) {
    return fallback;
  }
  return streamUrl;
}

/** Use Tauri's WebView-specific protocol origin for both originals and conversion results. */
export function mediaUrl(id: string): string {
  if (!MEDIA_ID_PATTERN.test(id)) {
    throw new MediaError(
      "unknown",
      `The desktop shell returned a media id Luma does not recognise — ${describeId(id)} — ` +
        "where an `m` followed by hex digits was expected. The scheme is declared in " +
        "`protocol.rs` and here, and a build whose two halves disagree produces a player " +
        "that shows a black rectangle and logs nothing.",
      { retryable: false, details: { scheme: MEDIA_SCHEME } },
    );
  }
  // WebView2 needs http(s)://luma.localhost. Ask Tauri for the origin
  // using only the id because convertFileSrc encodes slashes in its input.
  const runtime = globalThis as typeof globalThis & {
    __TAURI_INTERNALS__?: { convertFileSrc?: (file: string, protocol: string) => string };
  };
  const mapped = runtime.__TAURI_INTERNALS__?.convertFileSrc?.(id, MEDIA_SCHEME);
  if (mapped?.startsWith("http://") || mapped?.startsWith("https://")) {
    return new URL(`/media/${id}`, mapped).href;
  }
  return `${MEDIA_SCHEME}://media/${id}`;
}

/** One entry of Rust's `OpenedMedia`; only the fields a URL needs. */
interface OpenedMedia {
  readonly id: string;
  readonly streamUrl?: string;
}

/**
 * The resolver `createWebEngine` wants on the desktop.
 *
 * Deliberately *not* a member of `PlatformAdapter`, even though the desktop
 * adapter is what makes it possible. It is a `player-core` seam rather than a
 * platform capability: the web adapter would have nothing to put in the field,
 * and every web caller would have to skip past a `localSourceResolver` that is
 * absent by construction — which makes a desktop-only feature look like an
 * unimplemented one. So the composition root builds it beside the adapter and
 * hands it to the engine, which is where the engine's own option lives.
 *
 * Takes `BridgeOptions` and builds its own `Bridge`, mirroring
 * `createDesktopPlatformAdapter`. Two of them is not two connections: a `Bridge`
 * holds no socket and no session — it translates a refusal's kind and unwraps an
 * event's payload, and both of those are pure functions of what came in.
 */
export function createLocalSourceResolver(options: BridgeOptions = {}): LocalSourceResolver {
  const bridge = createBridge(options);

  return async (source) => {
    if (source.kind !== "file") return undefined;

    // `permission` as the fallback, because registration's refusal in practice
    // *is* a permission: either no folder has been granted yet, or this file is
    // outside every folder that has. The shell's own refusal carries its kind
    // and the bridge prefers it — this only names the failure when the refusal
    // arrived unreadable, and "you have not been granted this" is the honest
    // description of a path that could not be registered.
    const opened = await bridge.call<OpenedMedia>(
      "register_media",
      { request: { path: source.path } },
      "permission",
    );
    return resolveMediaStreamUrl(opened.id, opened.streamUrl);
  };
}

/**
 * The id, described rather than quoted.
 *
 * An id is a handle the shell minted and not user content, so quoting it is not
 * a privacy problem — but it is also not a sentence, and a log line reading
 * "id: m0000000000000001" says less than "8 characters, digit and lowercase
 * letter". The length and the character classes are what tell a reader which
 * half of the pair is out of step, and they describe a hostile id without
 * echoing it back into a terminal.
 */
function describeId(id: string): string {
  if (id === "") return "empty";
  const classes = new Set<string>();
  for (const character of id) {
    if (character >= "0" && character <= "9") classes.add("digit");
    else if (character >= "a" && character <= "z") classes.add("lowercase letter");
    else if (character >= "A" && character <= "Z") classes.add("uppercase letter");
    else classes.add("punctuation");
  }
  return `${id.length} characters (${[...classes].sort().join(", ")})`;
}
