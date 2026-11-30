/**
 * @file `defineArray`: classes for arrays of structs or of scalar values. An array's items behave
 *   like struct fields of the same type: an array of structs gives live views of its items, as a
 *   `substruct` field does, and an array of a scalar type such as `f32` gives and takes values, as
 *   an `f32` field does.
 */

import {
  Struct,
  structBuffer as importedStructBuffer,
  structByteLength as importedStructByteLength,
  structByteOffset as importedStructByteOffset,
  structBytes as importedStructBytes,
  structDataView as importedStructDataView,
} from "./core.ts"
import { defineInspect } from "./inspect.ts"
import type { ScalarType, StructConstructor } from "./types.ts"

// Module-local aliases on purpose; see the note in fields.ts.
const structBuffer = importedStructBuffer
const structByteLength = importedStructByteLength
const structByteOffset = importedStructByteOffset
const structBytes = importedStructBytes
const structDataView = importedStructDataView

/** A struct class: a constructor of `Struct` subclass instances, such as one from `defineStruct` */
export type StructClass<Item extends object> = StructConstructor<Item> & {
  readonly prototype: Struct
}

/** What an array can hold: a struct class (its items are views) or a scalar type (values) */
export type ArrayItemType = StructClass<object> | ScalarType<unknown>

/** An array of structs. Its items are live views into the array's memory. */
export interface StructArray<Item extends object> extends Struct, Iterable<Item> {
  /** Number of items: the array's fixed `length`, or as many whole items as fit in its bytes */
  readonly length: number
  /**
   * A view of the item at `index`, sharing the array's memory, like a `substruct` field. Change the
   * item through it. Each call makes a new view.
   *
   * @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length`
   */
  item(index: number): Item
  /** @deprecated Use `item()` instead */
  element(index: number): Item
  /**
   * Copy the items of another array of the same struct class and `byteStride` into this one,
   * starting at item `offset`, like `TypedArray.prototype.set`. Safe when the two overlap.
   */
  set(source: StructArray<Item>, offset?: number): undefined
  /**
   * An array of items `begin` up to (not including) `end`, sharing this array's memory, like
   * `TypedArray.prototype.subarray`. Negative indices count back from the end, indices outside the
   * array are clamped to it, and fractional indices are truncated. The result has no fixed length.
   */
  subarray(begin?: number, end?: number): StructArray<Item>
  /**
   * Iterate over views of the items. The length is read when iteration starts, so items added by
   * growing a resizable buffer during iteration are not visited.
   */
  [Symbol.iterator](): IterableIterator<Item>
}

/** An array of scalar values, such as `defineArray({ of: f32 })` */
export interface ScalarArray<T> extends Struct, Iterable<T> {
  /** Number of items: the array's fixed `length`, or as many whole items as fit in its bytes */
  readonly length: number
  /**
   * The value of the item at `index`
   *
   * @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length`
   */
  item(index: number): T
  /**
   * Set the item at `index` to `value`
   *
   * @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length`
   */
  setItem(index: number, value: T): undefined
  /**
   * Write values from `source` starting at item `offset`, like `TypedArray.prototype.set`. A source
   * that is an array of the same scalar type and `byteStride` is copied bytewise, which is also
   * safe when the two overlap. Any other source is copied value by value.
   */
  set(source: Iterable<T> & { readonly length: number }, offset?: number): undefined
  /**
   * An array of items `begin` up to (not including) `end`, sharing this array's memory, like
   * `TypedArray.prototype.subarray`. Negative indices count back from the end, indices outside the
   * array are clamped to it, and fractional indices are truncated. The result has no fixed length.
   */
  subarray(begin?: number, end?: number): ScalarArray<T>
  /**
   * Iterate over the values. The length is read when iteration starts, so if the array is over a
   * resizable buffer that shrinks during iteration, the iterator throws a `RangeError`.
   */
  [Symbol.iterator](): IterableIterator<T>
}

/** The instance type of an array of `Of` */
export type ArrayOf<Of> =
  Of extends StructClass<infer Item>
    ? StructArray<Item>
    : Of extends ScalarType<infer T>
      ? ScalarArray<T>
      : never

/** Arguments to an array constructor: the same as for any struct */
type StructArguments = ConstructorParameters<typeof Struct>[0]

/** A class from `defineArray` */
export type ArrayClass<Instance, Length extends number | undefined> = {
  new (arg: StructArguments): Instance
  /**
   * Create an array in a newly allocated buffer. An array with a fixed `length` needs no arguments.
   * See `Struct.alloc`.
   */
  alloc<T>(
    this: new (arg: { readonly buffer: ArrayBufferLike }) => T,
    args?: { byteLength?: number; maxByteLength?: number },
  ): T
  /** Size in bytes, `length * byteStride`, if the array has a fixed `length` */
  readonly BYTE_LENGTH: Length extends number ? number : undefined
  readonly MAX_BYTE_LENGTH?: number
}

/** Options for `defineArray` */
export type DefineArrayOptions<Of extends ArrayItemType, Length extends number | undefined> = {
  /** What each item is: a struct class, or a scalar type such as `f32` */
  readonly of: Of
  /**
   * Total number of items (not bytes). If omitted, the array holds as many whole items as fit in
   * its bytes.
   */
  readonly length?: Length
} & (Of extends { readonly BYTE_LENGTH: number }
  ? {
      /** Bytes from the start of one item to the start of the next. Defaults to `of.BYTE_LENGTH`. */
      readonly byteStride?: number
    }
  : {
      /**
       * Bytes from the start of one item to the start of the next. Required, because `of` has no
       * static `BYTE_LENGTH`.
       */
      readonly byteStride: number
    })

/** How the items of an array class are laid out, for `set` to tell when a bytewise copy is right */
type Layout = { readonly of: ArrayItemType; readonly byteStride: number }
/** The layout of each class made by `defineArray`, keyed by its prototype */
const layouts = new WeakMap<object, Layout>()

/** The layout of `array`, if it is an instance of a class made by `defineArray` */
function layoutOf(array: unknown): Layout | undefined {
  if (typeof array !== "object" || array === null) return undefined
  for (let p = Object.getPrototypeOf(array) as object | null; p; p = Object.getPrototypeOf(p)) {
    const layout = layouts.get(p)
    if (layout) return layout
  }
  return undefined
}

/**
 * Create a class for an array of structs or of scalar values. The class is a struct class itself:
 * construct it like any struct, or with `alloc`, and use it as the `of` of another array or in a
 * `substruct` field.
 *
 * @example
 *   class Particle extends defineStruct({ x: f32(0), y: f32(4) }) {
 *     static BYTE_LENGTH = 8
 *   }
 *   class Particles extends defineArray({ of: Particle }) {} // byteStride defaults to 8
 *   class Samples extends defineArray({ of: f32, length: 16 }) {} // Samples.BYTE_LENGTH is 64
 *
 *   const samples = Samples.alloc()
 *   samples.setItem(0, 1.5)
 *
 * @param options What each item is (`of`), the bytes from one item to the next (`byteStride`,
 *   defaulting to `of.BYTE_LENGTH`), and optionally a fixed number of items (`length`)
 * @returns A new class, inheriting from `Struct`
 */
export function defineArray<
  const Of extends ArrayItemType,
  const Length extends number | undefined = undefined,
>(options: DefineArrayOptions<Of, Length>): ArrayClass<ArrayOf<Of>, Length>
export function defineArray(options: {
  readonly of: ArrayItemType
  readonly byteStride?: number
  readonly length?: number
}): unknown {
  const { of, length } = options
  if (length !== undefined && !(Number.isInteger(length) && length >= 0)) {
    throw new RangeError("length must be a non-negative integer")
  }
  const isStruct = typeof of === "function" && of.prototype instanceof Struct
  if (!isStruct && !isScalarType(of)) {
    throw new TypeError("of must be a struct class or a scalar type, such as f32")
  }
  const itemByteLength = Reflect.get(of, "BYTE_LENGTH") as unknown
  if (
    itemByteLength !== undefined &&
    !(typeof itemByteLength === "number" && Number.isInteger(itemByteLength) && itemByteLength > 0)
  ) {
    throw new RangeError("of.BYTE_LENGTH must be a positive integer")
  }
  const byteStride = options.byteStride ?? itemByteLength
  if (byteStride === undefined) {
    throw new TypeError("byteStride is required, because of has no static BYTE_LENGTH")
  }
  if (!(Number.isInteger(byteStride) && byteStride > 0)) {
    throw new RangeError("byteStride must be a positive integer")
  }
  if (itemByteLength !== undefined && byteStride < itemByteLength) {
    throw new RangeError("byteStride must be at least of.BYTE_LENGTH, so that items do not overlap")
  }

  const ArrayClass = isStruct
    ? structArrayClass(of as StructClass<object>, byteStride, length)
    : scalarArrayClass(of as ScalarType<unknown>, byteStride, length)
  if (length !== undefined) {
    // Like `static BYTE_LENGTH = ...` in a class body
    Object.defineProperty(ArrayClass, "BYTE_LENGTH", {
      value: length * byteStride,
      writable: true,
      enumerable: true,
      configurable: true,
    })
  }
  return ArrayClass
}

function isScalarType(of: unknown): of is ScalarType<unknown> {
  return (
    (typeof of === "object" || typeof of === "function") &&
    of !== null &&
    typeof Reflect.get(of, "decode") === "function" &&
    typeof Reflect.get(of, "encode") === "function" &&
    Reflect.get(of, "BYTE_LENGTH") !== undefined
  )
}

/** Throw a RangeError unless `index` is an integer from 0 up to (not including) `length` */
function checkIndex(index: number, length: number): void {
  if (!(Number.isInteger(index) && index >= 0 && index < length)) {
    throw new RangeError(`Index ${index} is out of range`)
  }
}

/** Throw a RangeError unless `source.length` items fit in `length` items from `offset` */
function checkSetRange(sourceLength: number, offset: number, length: number): void {
  if (!(Number.isInteger(offset) && offset >= 0)) {
    throw new RangeError("Invalid offset")
  }
  if (offset + sourceLength > length) {
    throw new RangeError("Source is too large")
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

/** The byte range in an array of `length` items that `subarray(begin, end)` covers */
function subarrayRange(
  begin: number,
  end: number | undefined,
  length: number,
  byteStride: number,
): { readonly byteOffset: number; readonly byteLength: number } {
  const start = relativeIndex(begin, length)
  const stop = end === undefined ? length : relativeIndex(end, length)
  return { byteOffset: start * byteStride, byteLength: Math.max(stop - start, 0) * byteStride }
}

// The classes below are made once per defineArray call. Their methods read the item type and
// stride from the enclosing function, not from fields of the array: an array has no fields of its
// own, so it is as cheap to construct as any struct, and V8 can treat those values as constants
// when it inlines a method.

function structArrayClass<Item extends object>(
  struct: StructClass<Item>,
  byteStride: number,
  fixedLength: number | undefined,
) {
  /** Class with the same items and no fixed length, for `subarray` */
  let unsized: typeof StructArray | undefined

  class StructArray extends Struct {
    static {
      defineInspect(this.prototype, (self) => ({
        kind: "items",
        length: self.length,
        item: (i) => self.item(i),
      }))
    }

    get length(): number {
      return fixedLength ?? Math.floor(structByteLength(this) / byteStride)
    }

    item(index: number): Item {
      checkIndex(index, this.length)
      return new struct({
        buffer: structBuffer(this),
        byteOffset: structByteOffset(this) + byteStride * index,
        byteLength: byteStride,
      })
    }

    /** @deprecated use item() instead */
    element(index: number): Item {
      return this.item(index)
    }

    set(source: StructArray, offset = 0): undefined {
      const layout = layoutOf(source)
      if (layout?.of !== struct || layout.byteStride !== byteStride) {
        throw new TypeError("Source must be an array of the same struct class and byteStride")
      }
      const sourceLength = source.length
      checkSetRange(sourceLength, offset, this.length)
      structBytes(this, offset * byteStride, (offset + sourceLength) * byteStride).set(
        structBytes(source, 0, sourceLength * byteStride),
      )
    }

    subarray(begin = 0, end?: number): StructArray {
      const range = subarrayRange(begin, end, this.length, byteStride)
      unsized ??=
        fixedLength === undefined ? StructArray : structArrayClass(struct, byteStride, undefined)
      return new unsized({
        buffer: structBuffer(this),
        byteOffset: structByteOffset(this) + range.byteOffset,
        byteLength: range.byteLength,
      })
    }

    /**
     * Iterate over the items in the array. The length is read when iteration starts, so items added
     * by growing a resizable buffer during iteration are not visited.
     */
    [Symbol.iterator](): IterableIterator<Item> {
      // Read everything once, and avoid a generator: both are much cheaper per item than item(i).
      // Most of what is left is the DataView constructor that every struct goes through.
      const buffer = structBuffer(this)
      const byteOffset = structByteOffset(this)
      const length = this.length
      let index = 0
      return {
        next(): IteratorResult<Item> {
          if (index < length) {
            const value = new struct({
              buffer,
              byteOffset: byteOffset + byteStride * index,
              byteLength: byteStride,
            })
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
  layouts.set(StructArray.prototype, { of: struct, byteStride })
  return StructArray
}

function scalarArrayClass<T>(
  type: ScalarType<T>,
  byteStride: number,
  fixedLength: number | undefined,
) {
  /** Class with the same items and no fixed length, for `subarray` */
  let unsized: typeof ScalarArray | undefined

  class ScalarArray extends Struct {
    static {
      defineInspect(this.prototype, (self) => ({
        kind: "items",
        length: self.length,
        item: (i) => self.item(i),
      }))
    }

    /**
     * A DataView with methods, over this array's memory, for `decode` and `encode`: a scalar type
     * you write yourself may call DataView methods on it, which a struct does not have.
     */
    readonly #dataView: DataView

    constructor(arg: StructArguments) {
      super(arg)
      this.#dataView = structDataView(this)
    }

    get length(): number {
      return fixedLength ?? Math.floor(this.#dataView.byteLength / byteStride)
    }

    item(index: number): T {
      checkIndex(index, this.length)
      return type.decode(this.#dataView, index * byteStride)
    }

    setItem(index: number, value: T): undefined {
      checkIndex(index, this.length)
      type.encode(this.#dataView, index * byteStride, value)
    }

    set(source: Iterable<T> & { readonly length: number }, offset = 0): undefined {
      const sourceLength = source.length
      checkSetRange(sourceLength, offset, this.length)
      const layout = layoutOf(source)
      if (layout?.of === type && layout.byteStride === byteStride) {
        structBytes(this, offset * byteStride, (offset + sourceLength) * byteStride).set(
          structBytes(source as unknown as Struct, 0, sourceLength * byteStride),
        )
        return
      }
      let i = offset
      for (const value of source) {
        this.setItem(i++, value)
      }
    }

    subarray(begin = 0, end?: number): ScalarArray {
      const range = subarrayRange(begin, end, this.length, byteStride)
      unsized ??=
        fixedLength === undefined ? ScalarArray : scalarArrayClass(type, byteStride, undefined)
      const dv = this.#dataView
      return new unsized({
        buffer: dv.buffer,
        byteOffset: dv.byteOffset + range.byteOffset,
        byteLength: range.byteLength,
      })
    }

    /**
     * Iterate over the values in the array. The length is read when iteration starts, so if the
     * array is over a resizable buffer that shrinks during iteration, the iterator throws a
     * `RangeError`.
     */
    [Symbol.iterator](): IterableIterator<T> {
      // Read everything once, and avoid a generator: both are much cheaper per item than item(i)
      const dv = this.#dataView
      const length = this.length
      let index = 0
      return {
        next(): IteratorResult<T> {
          if (index < length) {
            const value = type.decode(dv, index * byteStride)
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
  layouts.set(ScalarArray.prototype, { of: type, byteStride })
  return ScalarArray
}
