/**
 * `SecurityRefusal` — the one error every guard in this package throws.
 *
 * ## Why the offending value is never carried
 *
 * A refusal is nearly always about a *path* or a *URL* the user supplied, and
 * those are exactly the strings § 88 forbids writing down: local media paths
 * must not leave the device, and § 53 forbids them in job-failure diagnostics.
 * An error that carried `{ value: "/home/ana/Private/holiday.mp4" }` would put
 * a local path into whatever the caller logs next — the guard would then be the
 * leak. This type therefore carries `redacted`, computed with `@luma/shared`'s
 * `redactPath`/`redactUrl`, and the raw input is dropped on the floor the
 * moment the message is built.
 *
 * ## Why the reasons are a closed list
 *
 * `reason` is what tests assert and what the UI branches on, so it is a union
 * rather than a string. It is deliberately about *what was wrong with the
 * input* rather than about which guard rejected it: two guards refusing a
 * `data:` URL (a dropped link, a launch argument) should read the same to the
 * caller, or the UI grows a branch per call site.
 *
 * Nothing here is a substitute for the desktop's own validation. Rust re-checks
 * every path it is handed, because a compromised WebView is precisely the
 * threat these guards cannot see.
 */

export const SECURITY_REFUSAL_REASONS = [
  /** A protocol Luma does not open. `javascript:`, `data:`, `ftp:` and the rest. */
  "scheme",
  /** `user:password@host` in a URL. The credentials would reach the OS shell. */
  "credentials",
  /** A path segment that is not a single component (`.`, `..`, `a/b`, embedded NUL). */
  "traversal",
  /** A location that would resolve against something Luma cannot know. */
  "relative",
  /** More bytes than a limit allows, from a source Luma does not control. */
  "oversize",
  /** Unparseable, or carrying characters that must never reach a shell or a log. */
  "malformed",
] as const;

export type SecurityRefusalReason = (typeof SECURITY_REFUSAL_REASONS)[number];

export interface SecurityRefusalOptions {
  /** Underlying failure, kept for diagnostics. Never shown to a user verbatim. */
  readonly cause?: unknown;
  /**
   * The input, already redacted. Callers build it with `redactPath`/`redactUrl`
   * from `@luma/shared`; passing the raw value here is the bug this type exists
   * to prevent, which is why the constructor cannot do it for you — it cannot
   * know whether the input is a path or a URL.
   */
  readonly redacted?: string;
}

export class SecurityRefusal extends Error {
  override readonly name = "SecurityRefusal";
  readonly reason: SecurityRefusalReason;
  readonly redacted: string | undefined;

  constructor(reason: SecurityRefusalReason, message: string, options: SecurityRefusalOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.reason = reason;
    this.redacted = options.redacted;
  }

  /**
   * The shape a log sink or an IPC boundary receives. `redacted` is safe by
   * construction; `message` is written to be safe by the guards themselves.
   */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      reason: this.reason,
      message: this.message,
      ...(this.redacted === undefined ? {} : { redacted: this.redacted }),
    };
  }
}

export function isSecurityRefusal(value: unknown): value is SecurityRefusal {
  return value instanceof SecurityRefusal;
}
