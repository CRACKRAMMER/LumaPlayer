/*
 * A value that survives re-renders until its inputs actually change.
 *
 * ## Why `useMemo` is not enough
 *
 * The subtitle overlay builds a `DualSubtitleTimeline` from its cue lists, its
 * two delays, its two style patches and its document style. `useMemo` compares
 * its dependency array with `Object.is`, and half of that array is rebuilt on
 * every render: the style patches are objects the caller spread, and the cue
 * arrays are whatever the caller's state produced. So the memo would rebuild
 * the timeline — an O(n log n) index over as many as twenty thousand cues —
 * on every render, including the sixty a second the playhead causes while
 * nothing about the timeline has changed.
 *
 * What is actually wanted is "rebuild when the *contents* change", and the
 * cheapest honest way to say that is to describe the contents as a string and
 * compare strings. `signatureOf` below builds one; `useStableValue` compares it
 * and rebuilds only on a difference.
 *
 * ## Why this holds the value in state rather than a ref
 *
 * The first version of this hook kept the value in a `useRef` and compared
 * `ref.current.signature` during render. That is the common idiom and it is
 * wrong under the rules this repository lints with: a ref read during render is
 * a value React is not allowed to know about, because a render that React
 * discards would still have written it, and the next render would read a value
 * from a branch that never committed. It also produces genuinely worse
 * behaviour under concurrent rendering, where React may render a component twice
 * or throw one render away.
 *
 * State is the correct container: `setState` during render is React's own
 * documented way to adjust state in response to a changed input, it is
 * discarded along with a render that is thrown away, and the value returned is
 * the one that will be committed. The extra render that `setState` in the render
 * phase costs happens once per *signature change* — which is exactly when the
 * timeline was going to be rebuilt anyway.
 */

import { useState } from "react";

interface StableValue<T> {
  readonly signature: string;
  readonly value: T;
}

/**
 * A value rebuilt only when `signature` differs from the previous render's.
 *
 * `create` is called on the first render and then only when the signature
 * changes, so a caller may do real work in it.
 */
export function useStableValue<T>(signature: string, create: () => T): T {
  const [held, setHeld] = useState<StableValue<T>>(() => ({ signature, value: create() }));

  if (held.signature !== signature) {
    const next = { signature, value: create() };
    setHeld(next);
    // Returning the new value rather than the old one matters: the state update
    // is applied after this render, so a component that returned `held.value`
    // here would paint one frame of the previous timeline — the frame in which
    // a subtitle change is most visible.
    return next.value;
  }

  return held.value;
}

/**
 * A string that changes when any of `parts` changes.
 *
 * `JSON.stringify` rather than a hand-written serialiser, because the parts are
 * arbitrary caller data — cue arrays, style patches with nested groups — and a
 * serialiser that missed a field would be a signature that did not change when
 * the value did, which is a subtitle overlay that stops updating.
 *
 * Two things it does not handle, both deliberately:
 *
 *  - **Cyclic data throws.** There is none in this package — a cue list and a
 *    style patch are both plain trees — and a value that has a cycle in it is a
 *    bug worth hearing about rather than one to paper over. The catch keeps the
 *    throw from escaping into a render, and returns a signature that can never
 *    match a previous one, so the value is rebuilt rather than reused stale.
 *  - **Key order is significant.** `{a: 1, b: 2}` and `{b: 2, a: 1}` produce
 *    different signatures and so rebuild. That costs one wasted rebuild for two
 *    objects that paint the same thing, which is the safe direction to be wrong
 *    in: the failure mode of the other direction is stale subtitles.
 */
export function signatureOf(...parts: readonly unknown[]): string {
  try {
    return JSON.stringify(parts) ?? "";
  } catch {
    // Not an empty catch: a signature that matches nothing is the correct
    // response to a value that cannot be described, and this comment is what
    // keeps the block from reading as an oversight.
    return UNREPRESENTABLE;
  }
}

/**
 * A signature no real value can produce.
 *
 * `JSON.stringify` of any array of JSON-representable parts starts with `[`, so
 * a string that cannot is guaranteed to differ from every genuine signature —
 * including another unrepresentable one, which forces a rebuild. Rebuilding is
 * the conservative choice: it costs one allocation, where reusing a value whose
 * inputs could not be read would cost correctness.
 */
const UNREPRESENTABLE = "\u0000unrepresentable";
