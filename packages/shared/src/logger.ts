/**
 * Structured logging.
 *
 * Requirements this satisfies (project.md § Logging, § Privacy):
 *  - Production builds must not be a `console.log` swamp: the default level is
 *    `warn`, so `info`/`debug` are silent unless explicitly enabled.
 *  - Records are structured (level, scope, time, fields) rather than string
 *    concatenation, so a sink can forward them to Rust tracing or a file.
 *  - Local media paths are user data. `redactPath` exists so that logs which
 *    must mention a file log a stable hash plus the extension, never the full
 *    path or the filename.
 */

export const LOG_LEVELS = ["debug", "info", "warn", "error", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export interface LogRecord {
  readonly time: number;
  readonly level: Exclude<LogLevel, "silent">;
  readonly scope: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, unknown>>;
}

export type LogSink = (record: LogRecord) => void;

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  /** A logger with an extended scope, e.g. `luma:player` → `luma:player:web`. */
  child(scope: string): Logger;
  readonly scope: string;
}

export interface LoggerConfig {
  /** Minimum level that reaches sinks. Defaults to `warn` in production. */
  level?: LogLevel;
  sinks?: LogSink[];
  /** Injectable for deterministic tests. */
  now?: () => number;
  /** Opt-in counters, e.g. to surface suppressed debug volume in diagnostics. */
  onSuppressed?: (count: number) => void;
}

const defaultNow = (): number => Date.now();

/** Renders a record the way the browser console formats it. */
function consoleSink(record: LogRecord): void {
  const label = `[${record.scope}] ${record.message}`;
  const payload = record.fields ? [label, record.fields] : [label];
  switch (record.level) {
    case "debug":
      // eslint-disable-next-line no-console -- this is the console bridge
      console.debug(...payload);
      break;
    case "info":
      // eslint-disable-next-line no-console -- this is the console bridge
      console.info(...payload);
      break;
    case "warn":
      console.warn(...payload);
      break;
    case "error":
      console.error(...payload);
      break;
  }
}

interface LoggerState {
  level: LogLevel;
  sinks: LogSink[];
  now: () => number;
  suppressed: number;
  onSuppressed?: (count: number) => void;
}

function createScopedLogger(scope: string, state: LoggerState): Logger {
  const write =
    (level: Exclude<LogLevel, "silent">) =>
    (message: string, fields?: Record<string, unknown>): void => {
      if (LEVEL_RANK[level] < LEVEL_RANK[state.level]) {
        state.suppressed++;
        // Flush the counter in batches so diagnostics can report volume without
        // paying for a callback on every suppressed line.
        if (state.suppressed % 100 === 0) state.onSuppressed?.(state.suppressed);
        return;
      }
      const record: LogRecord = { time: state.now(), level, scope, message, fields };
      for (const sink of state.sinks) {
        try {
          sink(record);
        } catch {
          // A misbehaving sink must never take down the caller.
        }
      }
    };

  return {
    scope,
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
    child: (childScope: string) => createScopedLogger(`${scope}:${childScope}`, state),
  };
}

/**
 * Configure the root logger. Called once during app bootstrap (and by tests).
 * Returns a `reset` function so tests can restore defaults.
 */
export function configureLogging(config: LoggerConfig = {}): () => void {
  const previous = rootState;
  rootState = {
    level: config.level ?? rootState.level,
    sinks: config.sinks ?? rootState.sinks,
    now: config.now ?? rootState.now,
    suppressed: 0,
    onSuppressed: config.onSuppressed,
  };
  rootLogger = createScopedLogger(rootLogger.scope, rootState);
  return () => {
    rootState = previous;
    rootLogger = createScopedLogger(rootLogger.scope, rootState);
  };
}

const isProduction = (): boolean => {
  // `import.meta.env` is absent outside a bundler; guard for node/CLI contexts.
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  if (!env) return true;
  return env["PROD"] === true || env["MODE"] === "production";
};

let rootState: LoggerState = {
  level: isProduction() ? "warn" : "debug",
  sinks: [consoleSink],
  now: defaultNow,
  suppressed: 0,
};

let rootLogger: Logger = createScopedLogger("luma", rootState);

/** The application logger. Prefer `logger.child(scope)` over a new root. */
export const logger: Logger = {
  get scope() {
    return rootLogger.scope;
  },
  debug: (m, f) => rootLogger.debug(m, f),
  info: (m, f) => rootLogger.info(m, f),
  warn: (m, f) => rootLogger.warn(m, f),
  error: (m, f) => rootLogger.error(m, f),
  child: (scope) => rootLogger.child(scope),
};

/** Create a named logger without going through the root. */
export function createLogger(scope: string): Logger {
  return rootLogger.child(scope);
}

// --- Redaction -------------------------------------------------------------

/**
 * Hashes a string to a short, stable hex digest (FNV-1a, 32-bit).
 *
 * Not cryptographic and not meant to be: it exists so that two log lines about
 * the same file can be correlated without either line containing the path.
 */
export function stableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Replace a filesystem path with something safe to log: a stable digest plus
 * the extension, which is all diagnostics actually need.
 *
 *   /home/ana/Private/holiday.mp4  →  media#3f9a1c02.mp4
 */
export function redactPath(path: string): string {
  const lastDot = path.lastIndexOf(".");
  const lastSep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const hasExtension = lastDot > lastSep && lastDot !== -1;
  const extension = hasExtension ? path.slice(lastDot + 1).toLowerCase() : "";
  const digest = stableHash(path);
  return extension ? `media#${digest}.${extension}` : `media#${digest}`;
}

/** Strip query and credentials from a URL, keeping origin and path shape. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
    }
    parsed.search = parsed.search ? "?…" : "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "invalid-url";
  }
}
