/**
 * Text helpers used when normalising untrusted strings: media metadata,
 * playlist entries, subtitle payloads and URL parameters.
 */

/**
 * Zero-width and bidi-control code points.
 *
 * Taggers and hand-edited subtitle files leave these behind; they render as
 * invisible junk and break layout measurement.
 *
 * Built from code points rather than written literally: invisible characters
 * in source are unreviewable and do not survive a re-save. Deliberately
 * excludes U+200D (zero-width joiner) and the variation selectors, which carry
 * meaning inside emoji sequences.
 */
const INVISIBLE_FORMATTING = new RegExp(
  "[" +
    "\u00AD" + // soft hyphen
    "\u200B\u200C\u200E\u200F" + // zero-width space/non-joiner, LRM, RLM
    "\u202A-\u202E" + // bidi embedding/override controls
    "\u2060-\u2064" + // word joiner, invisible operators
    "\u2066-\u2069" + // bidi isolates
    "\uFEFF" + // byte-order mark / zero-width no-break space
    "]",
  "g",
);

/**
 * Normalise a title for display: collapse whitespace, trim, and drop invisible
 * formatting characters.
 */
export function normaliseText(input: string): string {
  return input.replace(INVISIBLE_FORMATTING, "").replace(/\s+/g, " ").trim();
}

/**
 * Filename with its extension removed, with dots and underscores turned into
 * spaces. This is the last-resort title when a file carries no metadata.
 *
 *   "The.Matrix.1999.1080p.mkv" → "The Matrix 1999 1080p"
 */
export function titleFromFilename(filename: string): string {
  const withoutPath = filename.split(/[\\/]/).pop() ?? filename;
  const lastDot = withoutPath.lastIndexOf(".");
  const stem = lastDot > 0 ? withoutPath.slice(0, lastDot) : withoutPath;
  return normaliseText(stem.replace(/[._]+/g, " "));
}

/** Lowercase extension without the dot, or `""`. `"A.MKV"` → `"mkv"`. */
export function extensionOf(pathOrName: string): string {
  const name = pathOrName.split(/[\\/]/).pop() ?? pathOrName;
  const lastDot = name.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === name.length - 1) return "";
  return name.slice(lastDot + 1).toLowerCase();
}

/** Filename portion of a path, handling both separators. */
export function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

/** Directory portion of a path, handling both separators. */
export function dirname(path: string): string {
  const normalised = path.replace(/\\/g, "/");
  const index = normalised.lastIndexOf("/");
  if (index <= 0) return index === 0 ? "/" : "";
  return path.slice(0, index);
}

/**
 * Truncate to `max` characters on a word boundary, appending an ellipsis.
 * Used by media cards where a hard character cut reads badly.
 */
export function truncate(text: string, max: number, ellipsis = "…"): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;

  const slice = text.slice(0, Math.max(0, max - ellipsis.length));
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}${ellipsis}`;
}

/**
 * Natural-order comparison for names that embed numbers, so that
 * "Episode 2" sorts before "Episode 10".
 */
export function compareNatural(a: string, b: string): number {
  const segment = /(\d+)|(\D+)/g;
  const left = a.match(segment) ?? [];
  const right = b.match(segment) ?? [];
  const length = Math.min(left.length, right.length);

  for (let i = 0; i < length; i++) {
    const l = left[i] as string;
    const r = right[i] as string;
    const lNum = Number(l);
    const rNum = Number(r);
    const bothNumeric = !Number.isNaN(lNum) && !Number.isNaN(rNum);

    if (bothNumeric) {
      if (lNum !== rNum) return lNum - rNum;
    } else {
      const comparison = l.localeCompare(r, undefined, { sensitivity: "base" });
      if (comparison !== 0) return comparison;
    }
  }
  return left.length - right.length;
}

/** `"1:02:05"` style text is not this — this is `"3725"` seconds to `"1h 2m"`. */
export function formatBytes(bytes: number, placeholder = "—"): string {
  if (!Number.isFinite(bytes) || bytes < 0) return placeholder;
  if (bytes < 1024) return `${bytes} B`;

  const units = ["KB", "MB", "GB", "TB", "PB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  // One decimal below 10 keeps "1.4 GB" readable; above that the fraction is noise.
  const digits = value < 10 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

/** `"1920x1080"`. */
export function formatResolution(width?: number, height?: number): string | undefined {
  if (!width || !height) return undefined;
  return `${width}×${height}`;
}

/** `"23.976"` — three significant decimals is the convention for frame rates. */
export function formatFrameRate(frameRate?: number): string | undefined {
  if (!frameRate || !Number.isFinite(frameRate) || frameRate <= 0) return undefined;
  const rounded = Math.round(frameRate * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(3);
}

/** `"18.4 Mbps"` from bits per second. */
export function formatBitrate(bitsPerSecond?: number): string | undefined {
  if (!bitsPerSecond || !Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) return undefined;
  if (bitsPerSecond >= 1_000_000) return `${(bitsPerSecond / 1_000_000).toFixed(1)} Mbps`;
  if (bitsPerSecond >= 1_000) return `${(bitsPerSecond / 1_000).toFixed(0)} kbps`;
  return `${Math.round(bitsPerSecond)} bps`;
}

/** `"5.1"`, `"2.0"`, `"Mono"` from a channel count. */
export function formatChannels(channels?: number): string | undefined {
  if (!channels || channels <= 0) return undefined;
  switch (channels) {
    case 1:
      return "Mono";
    case 2:
      return "Stereo";
    case 6:
      return "5.1";
    case 8:
      return "7.1";
    default:
      return `${channels}ch`;
  }
}

/** `"48 kHz"`. */
export function formatSampleRate(hertz?: number): string | undefined {
  if (!hertz || hertz <= 0) return undefined;
  return hertz % 1000 === 0 ? `${hertz / 1000} kHz` : `${(hertz / 1000).toFixed(1)} kHz`;
}

/**
 * Best-effort BCP-47 lookup for the language tags that actually show up in
 * media files (ISO 639-1/2 codes). Falls back to the input, title-cased, so an
 * unknown tag still renders as something readable rather than a raw code.
 */
const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  eng: "English",
  ja: "Japanese",
  jpn: "Japanese",
  zh: "Chinese",
  chi: "Chinese",
  zho: "Chinese",
  "zh-hans": "Chinese (Simplified)",
  "zh-hant": "Chinese (Traditional)",
  ko: "Korean",
  kor: "Korean",
  fr: "French",
  fra: "French",
  fre: "French",
  de: "German",
  deu: "German",
  ger: "German",
  es: "Spanish",
  spa: "Spanish",
  it: "Italian",
  ita: "Italian",
  pt: "Portuguese",
  por: "Portuguese",
  ru: "Russian",
  rus: "Russian",
  ar: "Arabic",
  ara: "Arabic",
  hi: "Hindi",
  hin: "Hindi",
  nl: "Dutch",
  nld: "Dutch",
  pl: "Polish",
  pol: "Polish",
  sv: "Swedish",
  swe: "Swedish",
  tr: "Turkish",
  tur: "Turkish",
  th: "Thai",
  tha: "Thai",
  vi: "Vietnamese",
  vie: "Vietnamese",
  uk: "Ukrainian",
  ukr: "Ukrainian",
  he: "Hebrew",
  heb: "Hebrew",
  und: "Unknown",
};

export function languageName(code?: string): string | undefined {
  if (!code) return undefined;
  const key = code.toLowerCase().trim();
  if (key === "") return undefined;
  return LANGUAGE_NAMES[key] ?? key.toUpperCase();
}

/** True when the language tag denotes right-to-left script. */
export function isRtlLanguage(code?: string): boolean {
  if (!code) return false;
  const base = code.toLowerCase().split("-")[0] ?? "";
  return ["ar", "ara", "he", "heb", "fa", "fas", "per", "ur", "urd"].includes(base);
}
