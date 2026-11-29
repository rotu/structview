/**
 * Array-like views over binary data, with support for unaligned access
 *
 * @module
 */

import {
  Struct,
  structBytes as importedStructBytes,
  structDataView as importedStructDataView,
} from "./core.ts"
import { defineInspect } from "./inspect.ts"
import type { ScalarCodec } from "./scalars.ts"

// Module-local aliases on purpose; see the note in fields.ts.
const structDataView = importedStructDataView
const structBytes = importedStructBytes

/** An iterable of numbers with a readonly length property */
type IterableWithLength = Iterable<number> & { readonly length: number }

/**
 * An array-like view of fixed-size elements, backed by a `DataView`.
 *
 * Unlike a native TypedArray, it can start at any byte offset, and the element encoding (including
 * byte order) comes from the `ScalarCodec` it is constructed with.
 *
 * @example
 *   const view = new ArrayView(scalars.u32, { buffer, byteOffset: 3, byteLength: 16 })
 *   view.setAt(0, 0xdeadbeef)
 */
export class ArrayView extends Struct {
  readonly #codec: ScalarCodec<number>
  /** DataView of this view's memory, kept here so element access needs no lookup */
  readonly #dataView: DataView

  /**
   * @param codec Encoder/decoder for one element
   * @param arg Backing memory, as for `Struct`. The view holds as many whole elements as fit in its
   *   byte length; any trailing bytes are ignored.
   */
  constructor(codec: ScalarCodec<number>, arg: ConstructorParameters<typeof Struct>[0]) {
    if (!Number.isInteger(codec.byteLength) || codec.byteLength <= 0) {
      throw new RangeError("Element byteLength must be a positive integer")
    }
    super(arg)
    this.#codec = codec
    this.#dataView = structDataView(this)
  }

  static {
    Object.defineProperty(this.prototype, Symbol.toStringTag, {
      value: "ArrayView",
      configurable: true,
    })
    defineInspect(this.prototype, (self) => ({
      kind: "items",
      length: self.length,
      item: (i) => self.getAt(i),
    }))
  }

  /** The element encoder/decoder this view was constructed with */
  get codec(): ScalarCodec<number> {
    return this.#codec
  }

  /** Size of one element, in bytes */
  get BYTES_PER_ELEMENT(): number {
    return this.#codec.byteLength
  }

  /** Number of elements in this view */
  get length(): number {
    return Math.floor(this.#dataView.byteLength / this.#codec.byteLength)
  }

  #byteOffsetOf(index: number): number {
    if (!Number.isInteger(index) || index < 0 || index >= this.length) {
      throw new RangeError(`Index ${index} is out of range`)
    }
    return index * this.#codec.byteLength
  }

  /**
   * Get the value at the specified index
   *
   * @param index The element index (not byte offset)
   */
  getAt(index: number): number {
    return this.#codec.decode(this.#dataView, this.#byteOffsetOf(index))
  }

  /**
   * Set the value at the specified index
   *
   * @param index The element index (not byte offset)
   * @param value The value to set
   */
  setAt(index: number, value: number): undefined {
    this.#codec.encode(this.#dataView, this.#byteOffsetOf(index), value)
  }

  /**
   * Set multiple values from a source, like `TypedArray.prototype.set`. A source that is an
   * `ArrayView` with the same codec is copied bytewise, which is also safe when the two overlap.
   *
   * @param source Values to write
   * @param offset Element index at which to start writing
   */
  set(source: IterableWithLength, offset = 0): undefined {
    if (!Number.isInteger(offset) || offset < 0) {
      throw new RangeError("Invalid offset")
    }
    const sourceLength = source.length
    if (offset + sourceLength > this.length) {
      throw new RangeError("Source is too large")
    }

    if (#codec in source && source.#codec === this.#codec) {
      const width = this.#codec.byteLength
      structBytes(this, offset * width, (offset + sourceLength) * width).set(
        structBytes(source, 0, sourceLength * width),
      )
      return
    }

    let i = offset
    for (const value of source) {
      this.setAt(i++, value)
    }
  }

  /**
   * A view of elements `begin` up to (not including) `end`, sharing this view's memory and codec,
   * like `TypedArray.prototype.subarray`. Negative indices count back from the end, indices outside
   * the view are clamped to it, and fractional indices are truncated.
   *
   * @param begin First element index. Defaults to 0.
   * @param end Element index to stop before. Defaults to the length of the view.
   */
  subarray(begin = 0, end?: number): ArrayView {
    const dv = this.#dataView
    const width = this.#codec.byteLength
    const length = Math.floor(dv.byteLength / width)
    const start = relativeIndex(begin, length)
    const stop = end === undefined ? length : relativeIndex(end, length)
    return new ArrayView(this.#codec, {
      buffer: dv.buffer,
      byteOffset: dv.byteOffset + start * width,
      byteLength: Math.max(stop - start, 0) * width,
    })
  }

  /**
   * Iterate over the values in the view. The length is read when iteration starts, so if the view
   * is over a resizable buffer that shrinks during iteration, the iterator throws a `RangeError`.
   */
  [Symbol.iterator](): IterableIterator<number> {
    // Read everything once, and avoid a generator: both are much cheaper per element than getAt()
    const dv = this.#dataView
    const codec = this.#codec
    const width = codec.byteLength
    const length = Math.floor(dv.byteLength / width)
    let index = 0
    return {
      next(): IteratorResult<number> {
        if (index < length) {
          const value = codec.decode(dv, index * width)
          index++
          return { value, done: false }
        }
        return { value: undefined, done: true }
      },
      [Symbol.iterator]() {
        return this
      },
    }
  }
}

/**
 * Resolve a relative index the way `TypedArray.prototype.subarray` does: truncate it (NaN becomes
 * 0), count negative values back from `length`, and clamp to `[0, length]`.
 */
function relativeIndex(index: number, length: number): number {
  const n = Math.trunc(index) || 0
  return n < 0 ? Math.max(length + n, 0) : Math.min(n, length)
}
