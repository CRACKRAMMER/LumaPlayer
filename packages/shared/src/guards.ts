/**
 * Small runtime guards.
 *
 * These exist so that code parsing untrusted input (media metadata, subtitles,
 * playlists, IPC payloads) narrows types without reaching for `any` or a cast.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A number that is finite and `>= 0`. Used constantly for media timings. */
export function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

export function isArrayOf<T>(value: unknown, guard: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.every(guard);
}

export function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

/** `Object.hasOwn` with a narrowed key — safer than `in` for untrusted objects. */
export function hasOwn<T extends object>(obj: T, key: PropertyKey): boolean {
  return Object.hasOwn(obj, key);
}

/** Exhaustiveness helper for discriminated unions. */
export function assertNever(value: never, context = "value"): never {
  throw new Error(`Unexpected ${context}: ${JSON.stringify(value)}`);
}

/**
 * Narrow an unknown to a number, falling back when it is absent or unusable.
 * The bulk of metadata normalisation is this function applied field by field.
 */
export function toNumberOr(value: unknown, fallback: number): number {
  if (isFiniteNumber(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}
