/**
 * `BoundedSelection` — the best `k` of a stream, without keeping the stream.
 *
 * ## Why a platform backend needs this at all
 *
 * `LibraryRepository` mandates paging for a stated reason: a library of 50 000
 * files cannot be materialised to render a grid. An implementation that reads
 * every matching row, sorts it and then slices a window honours the letter of
 * that (the *caller* still gets one page) while doing exactly the thing the
 * contract forbids *inside* the backend — and on the web it does it on the
 * main thread, in the tab the user is looking at.
 *
 * Every read also has to count its matches, because `Page.total` is required on
 * every page. That count is unavoidable: the matcher is a domain rule
 * (`matchesItemQuery`) no store can express, so a read visits every row of the
 * collection whatever it does with them. What this class removes is the *other*
 * half of the cost — the memory. The pass streams; only `k` rows are ever held,
 * where `k` is `offset + limit` (bounded by the caller's page request, not by
 * the size of the library).
 *
 * ## Why a heap rather than a plain array
 *
 * The rows arrive in whatever order the store yields them, so a full array plus
 * a "is this better than the worst so far?" scan would compare against up to `k`
 * rows per input row: O(n·k). The heap keeps the worst of the current best at
 * the root, so an offer is one comparison in the common case where the row is
 * not good enough, and O(log k) when it is. The comparison function is the
 * *same* comparator the reference implementation sorts with, which is the point:
 * a tie-break added to `compareItems` cannot be forgotten here.
 */

export class BoundedSelection<T> {
  private readonly heap: T[] = [];
  private readonly capacity: number;
  private readonly compare: (a: T, b: T) => number;

  /**
   * @param capacity how many rows to keep — `offset + limit`, never the whole set.
   * @param compare ascending "better first", i.e. negative when `a` sorts before `b`.
   *   Must be a total order for the result to be deterministic; every comparator
   *   in `library-core` is, because each ends with a tie-break on id.
   */
  constructor(capacity: number, compare: (a: T, b: T) => number) {
    this.capacity = Number.isFinite(capacity) ? Math.max(0, Math.floor(capacity)) : 0;
    this.compare = compare;
  }

  get size(): number {
    return this.heap.length;
  }

  /** Offer one row. Silently ignored when it cannot beat what is already held. */
  offer(value: T): void {
    if (this.capacity <= 0) return;

    if (this.heap.length < this.capacity) {
      this.heap.push(value);
      this.siftUp(this.heap.length - 1);
      return;
    }

    // Full: the root is the worst row held. `>= 0` (not `> 0`) means a row that
    // *ties* with the worst is dropped, which is correct — it would sort after
    // the one already held by the comparator's own tie-break.
    if (this.compare(value, this.at(0)) >= 0) return;
    this.heap[0] = value;
    this.siftDown(0);
  }

  /** The rows held, best first. */
  toSortedArray(): T[] {
    return [...this.heap].sort(this.compare);
  }

  /** A max-heap with respect to `compare`: the root is the row that sorts last. */
  private siftUp(start: number): void {
    let index = start;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      const child = this.at(index);
      const above = this.at(parent);
      if (this.compare(child, above) <= 0) return;
      this.heap[index] = above;
      this.heap[parent] = child;
      index = parent;
    }
  }

  private siftDown(start: number): void {
    let index = start;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let largest = index;
      if (left < this.heap.length && this.compare(this.at(left), this.at(largest)) > 0) {
        largest = left;
      }
      if (right < this.heap.length && this.compare(this.at(right), this.at(largest)) > 0) {
        largest = right;
      }
      if (largest === index) return;
      const held = this.at(index);
      this.heap[index] = this.at(largest);
      this.heap[largest] = held;
      index = largest;
    }
  }

  /**
   * Read a slot the algorithms above have already bounded.
   *
   * `noUncheckedIndexedAccess` types every read as possibly-undefined, and a
   * silent `?? fallback` here would hide a real out-of-range bug behind a
   * plausible-looking value. Throwing states the invariant instead.
   */
  private at(index: number): T {
    const value = this.heap[index];
    if (value === undefined) throw new Error(`BoundedSelection lost its slot ${index}`);
    return value;
  }
}
