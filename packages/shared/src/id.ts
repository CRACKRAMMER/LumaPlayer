/**
 * Identifier generation.
 *
 * `crypto.randomUUID` is available in every target runtime (browsers, WebViews,
 * Node 19+), but it is not available in tests running on a stripped jsdom or in
 * a context where `crypto` has been stubbed, so there is a fallback. The
 * fallback is NOT cryptographically strong; it is used only for local, non-
 * security identifiers and is documented as such.
 */

const HEX = "0123456789abcdef";

/** RFC 4122 version 4 UUID. */
export function uuid(): string {
  const cryptoRef = globalThis.crypto as Crypto | undefined;
  if (cryptoRef && typeof cryptoRef.randomUUID === "function") {
    return cryptoRef.randomUUID();
  }
  return fallbackUuid();
}

function fallbackUuid(): string {
  const bytes = new Uint8Array(16);
  fillRandom(bytes);
  // Set version (4) and variant (10xx) bits per RFC 4122.
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;

  let out = "";
  for (let i = 0; i < 16; i++) {
    if (i === 4 || i === 6 || i === 8 || i === 10) out += "-";
    out += HEX[(bytes[i] as number) >> 4];
    out += HEX[(bytes[i] as number) & 0x0f];
  }
  return out;
}

/**
 * `Uint8Array` is generic over its backing buffer, and `getRandomValues` refuses
 * a view whose buffer might be a `SharedArrayBuffer`. Naming the buffer type
 * explicitly is what makes this callable at all.
 */
function fillRandom(bytes: Uint8Array<ArrayBuffer>): void {
  const cryptoRef = globalThis.crypto as Crypto | undefined;
  if (cryptoRef?.getRandomValues) {
    cryptoRef.getRandomValues(bytes);
    return;
  }
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
}

/**
 * Short, URL-safe, monotonically-tagged id.
 *
 * Used for entities that appear in URLs, cache keys and CSS ids where a 36-char
 * UUID is noise: media items, playlists, subtitle tracks, sprite sheets.
 * The counter guarantees uniqueness within a session even if the random source
 * repeats, which a pure-random short id cannot promise.
 */
let counter = 0;

export function shortId(prefix?: string): string {
  counter = (counter + 1) % 0xffffff;
  const bytes = new Uint8Array(6);
  fillRandom(bytes);
  let random = "";
  for (const byte of bytes) {
    random += HEX[byte >> 4];
    random += HEX[byte & 0x0f];
  }
  const stamp = counter.toString(36).padStart(4, "0");
  return prefix ? `${prefix}_${random}${stamp}` : `${random}${stamp}`;
}

/**
 * A stable identifier for a value, used to key caches by content rather than
 * by object reference. Order-stable over object keys so that two structurally
 * equal values always produce the same key.
 */
export function contentId(value: unknown): string {
  return fnv1a(canonicalise(value));
}

export function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Deterministic JSON: object keys sorted, `undefined` dropped, cycles marked. */
function canonicalise(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";

  const type = typeof value;
  if (type === "number") return Number.isFinite(value as number) ? String(value) : "null";
  if (type === "boolean" || type === "bigint") return String(value);
  if (type === "string") return JSON.stringify(value);
  if (type === "function") return "[function]";
  if (type === "symbol") return String(value);

  const object = value as object;
  if (seen.has(object)) return "[circular]";
  seen.add(object);

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalise(item, seen)).join(",")}]`;
  }

  if (value instanceof Date) return `"${value.toISOString()}"`;
  if (value instanceof Map) {
    const entries = Array.from(value.entries())
      .map(([k, v]) => `${canonicalise(k, seen)}:${canonicalise(v, seen)}`)
      .sort();
    return `{${entries.join(",")}}`;
  }
  if (value instanceof Set) {
    return `[${Array.from(value)
      .map((item) => canonicalise(item, seen))
      .sort()
      .join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalise(entry, seen)}`);
  }
  return `{${parts.join(",")}}`;
}

/** Reset the `shortId` counter. Test-only affordance. */
export function __resetIdCounter(): void {
  counter = 0;
}
