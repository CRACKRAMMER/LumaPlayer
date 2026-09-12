/**
 * Running a controller command from an event handler, without losing its
 * failure.
 *
 * Every command on `PlayerController` is `async` and every one of them can
 * reject: `seek` on a live stream, `stepFrames` on a video whose frame rate is
 * unknown, and any of them on a controller that has been destroyed while the
 * click was in flight. In a React event handler there is nowhere to return that
 * rejection to.
 *
 * The two ways to lose it are both wrong, and both are the kind of thing that
 * only shows up as a console message in production:
 *
 *  - `void controller.seek(t)` leaves an unhandled promise rejection, which the
 *    browser reports as a crash-shaped error attributed to the page.
 *  - `.catch(() => {})` makes the failure invisible, and the control that
 *    appears not to work has nothing anywhere explaining why.
 *
 * So: reported through the structured logger, at `warn`, with the command's
 * name and the error's kind — never its message, because a `MediaError` is
 * allowed to mention the source it failed on and § 88 of the brief forbids
 * local paths and URLs reaching a log sink.
 */

import { isMediaError } from "@luma/media-core";
import { createLogger } from "@luma/shared";

const log = createLogger("media-ui");

/**
 * Run `action`, reporting a rejection instead of discarding it.
 *
 * Returns nothing on purpose. A caller that needs to know the outcome awaits the
 * controller method directly; this exists for the callers that cannot — an
 * `onClick`, a key handler — and those must not be given the illusion of a
 * result they will not read.
 */
export function invoke(action: () => Promise<unknown>, command: string): void {
  action().catch((error: unknown) => {
    log.warn("a player command was refused", {
      command,
      reason: error instanceof Error ? error.name : "unknown",
      ...(isMediaError(error) ? { kind: error.kind, retryable: error.retryable } : {}),
    });
  });
}
