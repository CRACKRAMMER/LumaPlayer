/**
 * A fixed-capacity circular buffer over a `Float32Array`.
 *
 * Written for the audio visualisers: `AnalyserNode` produces a fresh
 * `Uint8Array` on every animation frame, and allocating one per frame at 60fps
 * is exactly the kind of garbage that shows up as periodic jank. This buffer is
 * allocated once and overwritten in place.
 *
 * Also used for the volume-smoothed level meter and the debug frame-time
 * history, both of which want "the last N samples" without an array shift.
 */
export class RingBuffer {
  private readonly buffer: Float32Array;
  /** Index of the next write. Also the oldest entry once the buffer is full. */
  private writeIndex = 0;
  private filled = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError(`RingBuffer capacity must be a positive integer, received ${capacity}`);
    }
    this.buffer = new Float32Array(capacity);
  }

  /** Number of samples currently held (`<= capacity`). */
  get length(): number {
    return this.filled;
  }

  get isFull(): boolean {
    return this.filled === this.capacity;
  }

  /** Append a sample, overwriting the oldest when full. */
  push(value: number): void {
    this.buffer[this.writeIndex] = value;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.filled < this.capacity) this.filled++;
  }

  /** Append every sample in `values`. */
  pushAll(values: ArrayLike<number>): void {
    for (let i = 0; i < values.length; i++) {
      this.push(values[i] as number);
    }
  }

  /**
   * Read by age: `at(0)` is the oldest retained sample, `at(length - 1)` the
   * newest. Returns `undefined` past either end.
   */
  at(index: number): number | undefined {
    if (index < 0 || index >= this.filled) return undefined;
    const start = this.filled === this.capacity ? this.writeIndex : 0;
    return this.buffer[(start + index) % this.capacity];
  }

  /** Newest sample, or `undefined` when empty. */
  get last(): number | undefined {
    return this.filled === 0 ? undefined : this.at(this.filled - 1);
  }

  /** Copy out oldest-to-newest into `target`, resizing if it is too small. */
  toArray(target?: Float32Array): Float32Array {
    const out = target && target.length >= this.filled ? target : new Float32Array(this.filled);
    const start = this.filled === this.capacity ? this.writeIndex : 0;
    for (let i = 0; i < this.filled; i++) {
      out[i] = this.buffer[(start + i) % this.capacity] as number;
    }
    return out.length === this.filled ? out : out.subarray(0, this.filled);
  }

  /** Largest retained sample, or `undefined` when empty. */
  max(): number | undefined {
    if (this.filled === 0) return undefined;
    let result = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < this.filled; i++) {
      const value = this.at(i) as number;
      if (value > result) result = value;
    }
    return result;
  }

  /** Mean of retained samples, or `undefined` when empty. */
  mean(): number | undefined {
    if (this.filled === 0) return undefined;
    let sum = 0;
    for (let i = 0; i < this.filled; i++) sum += this.at(i) as number;
    return sum / this.filled;
  }

  /** Forget every sample without reallocating. */
  clear(): void {
    this.writeIndex = 0;
    this.filled = 0;
  }
}
