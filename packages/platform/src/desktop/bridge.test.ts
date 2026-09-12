/**
 * What `bridge.ts` has to get right, in this order of importance:
 *
 *  1. **A refusal from Rust arrives as a `MediaError` with the right kind**, and
 *     a `tool` refusal takes the *caller's* kind rather than a fixed one. This is
 *     the whole reason the file exists: everything above it — the retry policy,
 *     the "this format is not supported" copy, the failure record — branches on
 *     the `MediaErrorKind`, and `RefusalKind::Tool` alone cannot say whether
 *     ffprobe or ffmpeg failed.
 *  2. **The strict shape check refuses what merely looks like a refusal.** A
 *     plain object with a `kind` field is not rare — an IndexedDB failure record,
 *     an already-translated `MediaError` thrown by this side of the boundary —
 *     and reading one as a Rust refusal silently re-labels it.
 *  3. **A timeout stays retryable**, which is the one place the shell's policy
 *     and media-core's disagree and the only reason the override exists.
 *
 * ## What is not asserted, and why
 *
 * Nothing here exercises a real `@tauri-apps/api`. `defaultInvoke` and
 * `defaultListen` are three lines each around a dynamic import, and the import
 * is the part that cannot run outside a Tauri WebView — so the seam is the
 * `invoke`/`listen` options, and the untested remainder is exactly the code that
 * has no branching to get wrong.
 *
 * The refusal *wire format* is asserted against a hand-written literal rather
 * than against Rust's serialiser. That is a real gap: if `MediaError::kind` in
 * `src-tauri/crates/luma-media/src/error.rs` changed its rename rule, these tests
 * would keep passing. `REFUSAL_KINDS` is the list both sides are written from,
 * and a Rust test asserting the same nine strings is the thing that would close
 * it — noted rather than papered over.
 */

import { describe, expect, it } from "vitest";
import { isRetryable, MediaError } from "@luma/media-core";
import {
  createBridge,
  REFUSAL_KINDS,
  toDesktopError,
  type InvokeFn,
  type ListenFn,
} from "./bridge";

/** One recorded `invoke`. */
interface Invocation {
  readonly command: string;
  readonly args: Record<string, unknown> | undefined;
}

/**
 * An `invoke` that records its calls and then rejects with `failure`.
 *
 * Hand-written rather than a `vi.fn<InvokeFn>()`: the bridge's seam is a generic
 * function type, and a mock of it needs a cast in every direction. A closure over
 * an array says the same thing and typechecks without one.
 */
function invokeRejecting(failure: unknown): { invoke: InvokeFn; calls: Invocation[] } {
  const calls: Invocation[] = [];
  const invoke: InvokeFn = async (command, args) => {
    calls.push({ command, args });
    throw failure;
  };
  return { invoke, calls };
}

/** An `invoke` that records its calls and then resolves with `result`. */
function invokeResolving(result: unknown): { invoke: InvokeFn; calls: Invocation[] } {
  const calls: Invocation[] = [];
  const invoke: InvokeFn = async (command, args) => {
    calls.push({ command, args });
    return result as never;
  };
  return { invoke, calls };
}

describe("a refusal from Rust", () => {
  it("keeps the rule that fired, in the details, whatever bucket it lands in", () => {
    const error = toDesktopError(
      { kind: "traversal", message: "That path is outside the folders you have added." },
      "permission",
    );

    expect(error).toBeInstanceOf(MediaError);
    expect(error.details["refusal"]).toBe("traversal");
    expect(error.message).toBe("That path is outside the folders you have added.");
  });

  it("maps each rule onto the taxonomy the UI branches on", () => {
    const kindOf = (kind: string): string =>
      toDesktopError({ kind, message: "refused" }, "unknown").kind;

    // "Luma will not touch that" is `permission`, and both forms of it are.
    expect(kindOf("scope")).toBe("permission");
    expect(kindOf("traversal")).toBe("permission");
    // "Luma cannot do that, and trying again will not change it".
    expect(kindOf("scheme")).toBe("unsupported-format");
    expect(kindOf("unsupported")).toBe("unsupported-format");
    // `cancelled` has a real counterpart, and it is the one `isRetryable`
    // independently refuses.
    expect(kindOf("cancelled")).toBe("aborted");
    // The two with no counterpart say so rather than claiming a kind they are
    // not — `details.refusal` is where the specific rule survives.
    expect(kindOf("malformed")).toBe("unknown");
    expect(kindOf("oversize")).toBe("unknown");
  });

  it("takes the caller's kind for `tool`, because Rust's cannot tell them apart", () => {
    const refusal = { kind: "tool", message: "ffprobe exited with status 1" };

    // The same refusal, from two commands. This is the assertion that fails if
    // anyone replaces the parameter with a constant.
    expect(toDesktopError(refusal, "metadata").kind).toBe("metadata");
    expect(toDesktopError(refusal, "transcode").kind).toBe("transcode");
  });

  it("keeps a timeout retryable, which media-core's default would not", () => {
    const error = toDesktopError({ kind: "timeout", message: "Reading took too long." }, "metadata");

    // The kind has no `timeout` counterpart, so it reads `unknown` — permanent
    // by default — and the override is what stops a slow disk looking broken.
    expect(error.kind).toBe("unknown");
    expect(error.retryable).toBe(true);
    expect(isRetryable(error)).toBe(true);
  });

  it("carries the subject as a source, and only when Rust sent one", () => {
    const withSubject = toDesktopError(
      { kind: "oversize", message: "That file is too large.", subject: "clip-4f2a.mkv" },
      "subtitle-parse",
    );
    expect(withSubject.source).toBe("clip-4f2a.mkv");
    expect(withSubject.details["subject"]).toBe("clip-4f2a.mkv");

    const without = toDesktopError({ kind: "oversize", message: "Too large." }, "unknown");
    expect(without.source).toBeUndefined();
    // Absent rather than present-and-undefined: a `details` record is serialised
    // into a failure report, and `{"subject": null}` reads as "there was one and
    // it was empty".
    expect("subject" in without.details).toBe(false);
  });

  it("keeps the original failure as the cause, for the report and the stack", () => {
    const wire = { kind: "scheme", message: "Luma does not open that kind of link." };
    const error = toDesktopError(wire, "unknown");
    expect(error.cause).toBe(wire);
  });
});

describe("what merely looks like a refusal", () => {
  const notARefusal: readonly [string, unknown][] = [
    ["a kind outside the nine", { kind: "video", message: "no" }],
    ["an empty message", { kind: "traversal", message: "" }],
    ["a missing message", { kind: "traversal" }],
    ["a numeric kind", { kind: 4, message: "no" }],
    ["a string", "traversal"],
    ["null", null],
    ["an Error", new Error("The IPC layer failed")],
    ["a MediaError from this side", new MediaError("network", "already translated")],
  ];

  for (const [description, value] of notARefusal) {
    it(`does not read ${description} as one`, () => {
      const error = toDesktopError(value, "network");
      // `readRefusal` returned `undefined`, so this went through media-core's
      // classifier: the caller's kind stands and no refusal is claimed.
      expect(error.details["refusal"]).toBeUndefined();
      expect(error.kind).toBe("network");
    });
  }

  it("still reads an abort, through media-core's own classifier", () => {
    const abort = new Error("The operation was aborted");
    abort.name = "AbortError";

    const error = toDesktopError(abort, "network");
    expect(error.kind).toBe("aborted");
    // Not the fallback: the abort is recognised, so it is not reported as a
    // network problem the user could retry.
    expect(error.retryable).toBe(false);
  });

  it("preserves an already-translated MediaError rather than re-wrapping it", () => {
    const original = new MediaError("decode", "The video track could not be decoded", {
      details: { codec: "hevc" },
    });
    expect(toDesktopError(original, "unknown")).toBe(original);
  });

  it("lists exactly the nine rules Rust can send", () => {
    // The list is the contract with `RefusalKind` in error.rs. A tenth variant
    // added on the Rust side without a line here would arrive as "not a refusal"
    // and be reported to the user as an unclassified error — so the count is
    // asserted, not just the membership.
    expect([...REFUSAL_KINDS]).toHaveLength(9);
    expect(new Set(REFUSAL_KINDS).size).toBe(9);
  });
});

describe("createBridge", () => {
  it("passes the command and its arguments through unchanged", async () => {
    const { invoke, calls } = invokeResolving({ ok: true });
    const bridge = createBridge({ invoke });

    const args = { request: { path: "/mnt/films/a.mkv" } };
    await expect(bridge.call("register_media", args, "permission")).resolves.toEqual({ ok: true });
    // Byte-for-byte, not re-shaped: the argument record *is* Rust's `Args`
    // struct, and a key renamed here is a command that stops deserialising.
    expect(calls).toEqual([{ command: "register_media", args }]);
  });

  it("translates a rejection rather than letting the wire shape escape", async () => {
    const { invoke } = invokeRejecting({ kind: "scope", message: "That folder is not added." });
    const bridge = createBridge({ invoke });

    await expect(bridge.call("probe_media", undefined, "metadata")).rejects.toMatchObject({
      name: "MediaError",
      kind: "permission",
      message: "That folder is not added.",
    });
  });

  it("hands listeners the payload, not the envelope", async () => {
    const seen: unknown[] = [];
    const listen: ListenFn = async (_event, handler) => {
      // One cast, and it is the test's own premise: a fake `listen` cannot know
      // which `T` its caller asked for, so it builds the envelope Tauri would
      // send and asserts nothing about what is inside it. The assertion is on
      // the other side — what the caller's handler actually received.
      const deliver = handler as (event: Record<string, unknown>) => void;
      deliver({ payload: { id: "media:1" }, event: "luma://opened", id: 1 });
      return () => {};
    };
    const bridge = createBridge({ invoke: noInvoke, listen });

    await bridge.listen<{ id: string }>("luma://opened", (payload) => seen.push(payload));
    // Tauri's envelope also carries `event` and a listener `id`, and the
    // adapters' handlers take a bare payload. Unwrapping here rather than in
    // each of them is what keeps `OPENED_EVENT`'s reader one function.
    expect(seen).toEqual([{ id: "media:1" }]);
  });

  it("makes the removal idempotent, so a double cleanup is not a double removal", async () => {
    let removals = 0;
    const listen: ListenFn = async () => () => {
      removals += 1;
    };
    const bridge = createBridge({ invoke: noInvoke, listen });

    const remove = await bridge.listen("luma://opened", () => {});
    remove();
    remove();

    // A React strict-mode effect runs its cleanup twice on every mount. A second
    // call that reached the SDK would remove a *later* registration that
    // happened to hold the same handler.
    expect(removals).toBe(1);
  });

  it("propagates a failure to subscribe, so the caller can report it", async () => {
    const listen: ListenFn = async () => {
      throw new Error("no event API");
    };
    const bridge = createBridge({ invoke: noInvoke, listen });

    // Not swallowed here: `DesktopLaunch` and `DesktopDragDropAdapter` catch it
    // and log, which is where the decision about a dropped file belongs. A
    // `bridge.listen` that resolved to a no-op would make a shell that cannot
    // deliver drops indistinguishable from one that can.
    await expect(bridge.listen("luma://opened", () => {})).rejects.toThrow("no event API");
  });
});

/** An `invoke` these cases never reach, so their failures are unambiguous. */
const noInvoke: InvokeFn = async (command) => {
  throw new Error(`unexpected invoke: ${command}`);
};
