/**
 * URL guards (§ 66, § 67).
 *
 * ## What is at stake here, and what is not
 *
 * `media-core` already refuses a bad scheme at the one constructor the playback
 * path runs through (`urlSource` throws for anything but http/https), and that
 * is the rule that matters most: it is impossible to build a `UrlSource` for
 * `javascript:`. Two places in *this* package are not covered by it, because
 * the string never becomes a `MediaSource`:
 *
 *  1. **`openExternal`** — the one place a user-supplied string is handed to
 *     the operating system to open. On the desktop that becomes a shell
 *     invocation; on the web it becomes a navigation. `javascript:` there is
 *     script execution in the app's own origin, `file:` is a local file read in
 *     a context the app does not control, and `user:password@host` is a
 *     credential leak into the OS shell history, the browser's referrer and any
 *     proxy log in between. All three are refused, and the refusal carries the
 *     threat model because a guard whose reason is not written down is a guard
 *     someone "simplifies" later.
 *  2. **OS launch arguments** (`luma <location>`, § 48) — these arrive from
 *     outside the process. A URL argument is validated here; a path argument is
 *     passed through `librarySourceFromLocation`, which is media-core's
 *     canonicalisation.
 *
 * ## Why the checks are on the raw string as well as the parsed URL
 *
 * `new URL` normalises a great deal, but it does not remove control characters
 * from the *input we echo*. A location containing `\n` is the classic way to
 * smuggle a second line into a log, a shell argument or an HTTP header, and it
 * is one character to refuse. The check is on the raw value, before parsing,
 * because after parsing the evidence is gone.
 */

// `schemeOf` is media-core's, not a second copy: it carries the drive-letter
// rule (`C:\videos` is not a `c:` scheme) that a naive `split(":")` gets wrong,
// and two spellings of that rule is how a `javascript:` check gets bypassed.
import { schemeOf } from "@luma/media-core";
import { redactPath, redactUrl } from "@luma/shared";
import { SecurityRefusal } from "./refusal";

/** Schemes a network client may be pointed at. The brief's rule, in one place. */
export const NETWORK_SCHEMES: readonly string[] = ["http:", "https:"];

/** Schemes the OS may hand us as a *file* location, which media-core converts to a path. */
const FILE_SCHEME = "file:";

/** Control characters that must never reach a shell, a header or a log line. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export interface ParsedLocation {
  readonly kind: "url" | "path";
  readonly location: string;
}

/**
 * Validate a URL before it is handed to the OS or a network client.
 *
 * Returns the parsed URL so the caller does not parse it a second time and get
 * a different answer; the string form is what should be passed on, since it is
 * what was validated.
 */
export function assertExternalLink(value: string, subject: string): URL {
  const trimmed = value.trim();
  if (trimmed === "") {
    throw new SecurityRefusal("malformed", `${subject} was an empty link.`);
  }
  if (CONTROL_CHARACTERS.test(trimmed)) {
    throw new SecurityRefusal("malformed", `${subject} contained a control character.`, {
      redacted: redactUrl(trimmed),
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // No scheme (a relative link) or not a URL at all. Both are refused rather
    // than resolved: `openExternal("index.html")` would navigate the app's own
    // window to a resource the caller never validated.
    throw new SecurityRefusal("relative", `${subject} was not an absolute URL.`, {
      redacted: redactUrl(trimmed),
    });
  }

  if (!NETWORK_SCHEMES.includes(parsed.protocol)) {
    throw new SecurityRefusal(
      "scheme",
      `${subject} used the ${parsed.protocol} scheme; Luma only opens http and https links.`,
      { redacted: redactUrl(trimmed) },
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new SecurityRefusal(
      "credentials",
      `${subject} embedded credentials, which would be visible to the operating system and to every proxy in between.`,
      { redacted: redactUrl(trimmed) },
    );
  }

  return parsed;
}

/**
 * Classify a location that arrived from the operating system or a dropped link.
 *
 * `undefined` means "refused", and the caller reports it — a launch argument
 * that vanishes silently is a user double-clicking a file and nothing
 * happening, which is indistinguishable from the app being broken.
 *
 * A `file:` URL is accepted as a *path*: it is how a desktop file manager
 * passes a file, and media-core's `canonicalFilePath` turns it into one. It is
 * never accepted as a URL, because no network client in Luma may be pointed at
 * one (§ 66 "File URL exposure").
 */
export function classifyExternalLocation(value: string): ParsedLocation | undefined {
  const trimmed = value.trim();
  if (trimmed === "" || CONTROL_CHARACTERS.test(trimmed)) return undefined;

  const scheme = schemeOf(trimmed);
  if (scheme === undefined) {
    // No scheme: a bare path. Accepted only when it is absolute, so that a
    // relative location cannot be resolved against the process's working
    // directory, which is not a thing the user chose.
    return isAbsolutePathShape(trimmed) ? { kind: "path", location: trimmed } : undefined;
  }

  if (scheme === FILE_SCHEME) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== FILE_SCHEME) return undefined;
      if (parsed.username !== "" || parsed.password !== "") return undefined;
      if (parsed.hostname !== "" && parsed.hostname.toLowerCase() !== "localhost") {
        return undefined;
      }
      return { kind: "path", location: trimmed };
    } catch {
      return undefined;
    }
  }

  try {
    assertExternalLink(trimmed, "The link");
  } catch {
    return undefined;
  }
  return { kind: "url", location: trimmed };
}

/** Fully-qualified URL redaction for a caller that must log a refusal. */
export function redactedLocation(value: string): string {
  return schemeOf(value) === undefined ? redactPath(value) : redactUrl(value);
}

function isAbsolutePathShape(value: string): boolean {
  if (value.startsWith("/")) return true;
  if (value.startsWith("\\\\")) return true;
  return /^[a-zA-Z]:[\\/]/.test(value);
}
