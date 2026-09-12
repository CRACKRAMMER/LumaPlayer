/**
 * `BoundedSelection`, the best `k` of a stream.
 *
 * The property worth testing is not the heap — it is the equivalence: for any
 * stream, the selection's output must equal the first `k` rows of the fully
 * sorted stream, under the same comparator the repository sorts with. That is the
 * whole basis for the web backend keeping only `offset + limit` rows while the
 * reference implementation sorts everything, and if the two ever disagree, one
 * library shows a different page than the other.
 *
 * The other property is the memory bound, which is asserted directly: the
 * selection never holds more than `capacity`, however long the stream is.
 */

import { describe, expect, it } from "vitest";
import { BoundedSelection } from "./top-k";

/** Ascending by `value`, which is the shape every `library-core` comparator has. */
function byValue(a: { value: number }, b: { value: number }): number {
  return a.value - b.value;
}

function values(rows: readonly { value: number }[]): number[] {
  return rows.map((row) => row.value);
}

describe("BoundedSelection", () => {
  it("keeps the k best, best first", () => {
    const selection = new BoundedSelection<{ value: number }>(3, byValue);
    for (const value of [5, 1, 9, 3, 7, 2]) selection.offer({ value });

    expect(values(selection.toSortedArray())).toEqual([1, 2, 3]);
    expect(selection.size).toBe(3);
  });

  it("agrees with sorting the whole stream and slicing it", () => {
    // The equivalence the backend's correctness rests on. A heap that dropped the
    // wrong row on an eviction would show up here and nowhere else.
    const stream = Array.from({ length: 200 }, (_, index) => ({
      value: ((index * 37) % 101) - 50,
    }));

    for (const capacity of [1, 2, 7, 50]) {
      const selection = new BoundedSelection<{ value: number }>(capacity, byValue);
      for (const row of stream) selection.offer(row);

      const expected = [...stream].sort(byValue).slice(0, capacity);
      expect(values(selection.toSortedArray())).toEqual(values(expected));
      expect(selection.size).toBe(Math.min(capacity, stream.length));
    }
  });

  it("never holds more than its capacity, however long the stream is", () => {
    // The reason it exists: a 50 000-row library must not be materialised in the
    // tab the user is looking at.
    const selection = new BoundedSelection<{ value: number }>(4, byValue);
    for (let index = 0; index < 5_000; index += 1) selection.offer({ value: index });
    expect(selection.size).toBe(4);
  });

  it("drops the later of two equal rows, so the stream's order does not decide the page", () => {
    // Every comparator in `library-core` ends with a tie-break on id, so a real
    // call site never ties. This pins the behaviour anyway: a row that ties with
    // the worst held one sorts *after* it under the comparator's own tie-break,
    // so keeping the first is the correct answer rather than an arbitrary one.
    const tied = (): number => 0;
    const first = { value: 1, tag: "first" };
    const second = { value: 1, tag: "second" };

    const selection = new BoundedSelection<typeof first>(1, tied);
    selection.offer(first);
    selection.offer(second);

    expect(selection.toSortedArray()).toEqual([first]);
  });

  it("keeps nothing at a capacity of zero or less, and refuses to crash on nonsense", () => {
    // A page request is clamped by `resolvePageRequest`, so these only arrive
    // from a caller that skipped it — and the answer is still an empty selection
    // rather than a throw.
    for (const capacity of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const selection = new BoundedSelection<{ value: number }>(capacity, byValue);
      selection.offer({ value: 1 });
      expect(selection.toSortedArray()).toEqual([]);
    }
  });

  it("floors a fractional capacity, because a row count is an integer", () => {
    const selection = new BoundedSelection<{ value: number }>(2.9, byValue);
    selection.offer({ value: 3 });
    selection.offer({ value: 1 });
    selection.offer({ value: 2 });
    expect(values(selection.toSortedArray())).toEqual([1, 2]);
  });

  it("sorts its output with the comparator it was given, not by insertion order", () => {
    // The repository slices `offset` off this array, so its order *is* the page.
    const descending = (a: { value: number }, b: { value: number }): number => b.value - a.value;
    const selection = new BoundedSelection<{ value: number }>(2, descending);
    selection.offer({ value: 1 });
    selection.offer({ value: 5 });
    selection.offer({ value: 3 });

    expect(values(selection.toSortedArray())).toEqual([5, 3]);
  });
});
