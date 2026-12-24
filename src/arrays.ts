/**
 * @file `defineArray`: classes for arrays of structs or of scalar values. An array's items behave
 *   like struct fields of the same type: an array of structs gives live views of its items, as a
 *   `substruct` field does, and an array of a scalar type such as `f32` gives and takes values, as
 *   an `f32` field does.
 */

import { Struct, structBytes as importedStructBytes } from "./core.ts"
import {
  COUNT as importedCOUNT,
  DATAVIEW as importedDATAVIEW,
  OFFSET as importedOFFSET,
  byteLengthOf as importedByteLengthOf,
  checkInteger,
  recordField,
  viewMaker,
  type ViewMaker,
  type StructInternals,
} from "./internals.ts"
import type {
  ReadOnlyAccessorDescriptor,
  ScalarType,
  StructConstructor,
  StructPropertyDescriptor,
} from "./types.ts"

// Module-local aliases on purpose; see the note in fields.ts.
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const COUNT: typeof importedCOUNT = importedCOUNT

/**
 * How an array class gets its length: a fixed number of items, as many whole items as fit in its
 * bytes (`undefined`), or `COUNTED`, a count stored on each array (arrays from an `array` field)
 */
const COUNTED: unique symbol = Symbol("counted")
type LengthMode = number | undefined | typeof COUNTED
const byteLengthOf = importedByteLengthOf
const structBytes = importedStructBytes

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
   * item through it. Each call makes a new view, without running the item class's constructor.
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
   * growing a resizable buffer during iteration are not visited. Once done, `next()` returns a view
   * just past the last item as `value` rather than `undefined`; `for..of`, spreading, and
   * destructuring never look at it. That lets V8 avoid allocating the items in a `for..of` loop.
   */
  [Symbol.iterator](): IterableIterator<Item, Item>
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
   * resizable buffer that shrinks during iteration, the iterator throws a `RangeError`. Once done,
   * `next()` returns as `value` what the type reads from zeroed bytes (0, 0n, or false) rather than
   * `undefined`; `for..of`, spreading, and destructuring never look at it. That lets V8 avoid
   * allocating every number the iterator returns.
   */
  [Symbol.iterator](): IterableIterator<T, T>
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
} & ByteStrideOption<Of>

/** `byteStride`, which items with a static `BYTE_LENGTH` may leave out */
type ByteStrideOption<Of> = Of extends { readonly BYTE_LENGTH: number }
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
    }

/** Options for `defineArray` as 0.16 took them, with the struct class as `struct` */
type DeprecatedDefineArrayOptions<
  Of extends StructClass<object>,
  Length extends number | undefined,
> = {
  /** @deprecated Use `of` */
  readonly struct: Of
  readonly length?: Length
} & ByteStrideOption<Of>

/** How the items of an array class are laid out, for `set` to tell when a bytewise copy is right */
type Layout = { readonly of: ArrayItemType; readonly byteStride: number }
/** The layout of each class made by `defineArray`, keyed by its prototype */
const layouts = new WeakMap<object, Layout>()

/** Prototypes of arrays that are not from `defineArray`: see library-shapes.ts */
const otherArrays = new WeakSet<object>()

/** Have the instances of a class count as arrays, for `isArrayView` */
export function registerArrayView(prototype: object): void {
  otherArrays.add(prototype)
}

/** Whether a struct is an array: an instance of a class made by `defineArray`, or one registered */
export function isArrayView(struct: object): boolean {
  return layoutOf(struct) !== undefined || otherArrays.has(Object.getPrototypeOf(struct) as object)
}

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
/** @deprecated Pass the struct class as `of`, not `struct` */
export function defineArray<
  const Of extends StructClass<object>,
  const Length extends number | undefined = undefined,
>(options: DeprecatedDefineArrayOptions<Of, Length>): ArrayClass<ArrayOf<Of>, Length>
export function defineArray(options: {
  readonly of?: ArrayItemType
  readonly struct?: StructClass<object>
  readonly byteStride?: number
  readonly length?: number
}): unknown {
  const { length } = options
  const of = options.struct === undefined ? options.of : ofFromStruct(options)
  if (length !== undefined) checkInteger(length, "length", 0)
  const { isStruct, byteStride } = itemLayout(of, options.byteStride)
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

/** The `of` of a `defineArray` call that gives the struct class the 0.16 way, as `struct` */
function ofFromStruct(options: {
  readonly of?: unknown
  readonly struct?: unknown
}): StructClass<object> {
  if (options.of !== undefined) throw new TypeError("give of or struct, not both")
  if (!isStructClass(options.struct)) throw new TypeError("struct must be a struct class")
  return options.struct
}

function isStructClass(of: unknown): of is StructClass<object> {
  return typeof of === "function" && of.prototype instanceof Struct
}

/**
 * Check what an array holds, and work out its stride: `byteStride` if given, else the size of `of`.
 * `itemByteLength` is the size of one item, or the stride if `of` has no `BYTE_LENGTH`.
 */
function itemLayout(
  of: unknown,
  byteStrideOption: number | undefined,
): { isStruct: boolean; byteStride: number; itemByteLength: number } {
  const isStruct = isStructClass(of)
  if (!isStruct && !isScalarType(of)) {
    throw new TypeError("of must be a struct class or a scalar type, such as f32")
  }
  const byteLengthOfItem = Reflect.get(of as object, "BYTE_LENGTH") as unknown
  const itemByteLength =
    byteLengthOfItem === undefined ? undefined : checkInteger(byteLengthOfItem, "of.BYTE_LENGTH", 1)
  if (byteStrideOption === undefined && itemByteLength === undefined) {
    throw new TypeError("byteStride is required, because of has no static BYTE_LENGTH")
  }
  const byteStride = checkInteger(byteStrideOption ?? itemByteLength, "byteStride", 1)
  if (itemByteLength !== undefined && byteStride < itemByteLength) {
    throw new RangeError("byteStride must be at least of.BYTE_LENGTH, so that items do not overlap")
  }
  return { isStruct, byteStride, itemByteLength: itemByteLength ?? byteStride }
}

/**
 * Where an `array` field's length comes from: a number, or a numeric field of the struct, such as
 * `u32(0)` (the same descriptor you give the field itself) or one computed with `fromStruct`
 */
export type ArrayFieldLength = number | { readonly get?: () => number }

/** Options for an `array` field */
export type ArrayFieldOptions = {
  /** Bytes from the start of one item to the start of the next. Defaults to `of.BYTE_LENGTH`. */
  readonly byteStride?: number
} & (
  | {
      /** Number of items */
      readonly length?: ArrayFieldLength
      readonly byteLength?: undefined
    }
  | {
      /** Size of the array in bytes: a whole number of strides */
      readonly byteLength?: ArrayFieldLength
      readonly length?: undefined
    }
)

/** Array classes for `array` fields, each with its count stored on every array; by item, stride */
const countedArrayClasses = new WeakMap<object, Map<number, unknown>>()

function countedArrayClass(of: object, isStruct: boolean, byteStride: number): unknown {
  let byStride = countedArrayClasses.get(of)
  if (byStride === undefined) {
    byStride = new Map()
    countedArrayClasses.set(of, byStride)
  }
  let ArrayClass = byStride.get(byteStride)
  if (ArrayClass === undefined) {
    ArrayClass = isStruct
      ? structArrayClass(of as StructClass<object>, byteStride, COUNTED)
      : scalarArrayClass(of as ScalarType<unknown>, byteStride, COUNTED)
    byStride.set(byteStride, ArrayClass)
  }
  return ArrayClass
}

/**
 * Field for an array whose length the struct gives: in another field, as a number, or computed.
 * Reading the field gives an array of `of` (struct views, or values for a scalar type) starting at
 * `byteOffset`, with its length taken when the field is read: read the field again after the length
 * changes. The field itself is read-only; write items with the array's `setItem` and `set`, or
 * through the struct views it gives.
 *
 * @example
 *   const count = u32(0)
 *   class Mesh extends defineStruct({
 *     count,
 *     vertices: array(Vec3, 4, { length: count }),
 *   }) {}
 *
 * @param of A struct class, or a scalar type such as `u16`
 * @param byteOffset Where the array starts in the struct
 * @param options `length` (a number of items) or `byteLength` (a size in bytes, a whole number of
 *   strides), each a number or a numeric field (see `fromStruct` for a computed one); with neither,
 *   the array runs to the end of the struct. `byteStride` defaults to `of.BYTE_LENGTH`.
 * @throws {RangeError} If `byteOffset`, `byteStride`, or a fixed `length` or `byteLength` is not a
 *   non-negative integer (a positive one for `byteStride`), or a fixed `byteLength` is not a whole
 *   number of strides; {TypeError} if one of them is not a number. When the field is read, a
 *   RangeError if the length from a field is not a non-negative integer, the byte length is not a
 *   whole number of strides, or the array does not fit in the struct.
 */
export function array<const Of extends ArrayItemType>(
  of: Of,
  byteOffset: number,
  options: ArrayFieldOptions = {},
): StructPropertyDescriptor<ArrayOf<Of>> & ReadOnlyAccessorDescriptor<ArrayOf<Of>> {
  checkInteger(byteOffset, "byteOffset", 0)
  const { isStruct, byteStride, itemByteLength } = itemLayout(of, options.byteStride)
  const lengthOption = options.length ?? options.byteLength
  const inBytes = options.length === undefined && options.byteLength !== undefined
  // A fixed length is checked now, rather than each time the field is read
  if (typeof lengthOption === "number") {
    checkInteger(lengthOption, inBytes ? "byteLength" : "length", 0)
    if (inBytes && lengthOption % byteStride !== 0) throwNotWholeStrides(lengthOption, byteStride)
  }
  const ArrayClass = countedArrayClass(of, isStruct, byteStride)
  const Maker = viewMaker<ArrayOf<Of>>(ArrayClass as { readonly prototype: unknown })
  const record = {
    kind: "array",
    byteOffset,
    of,
    byteStride,
    length: lengthOption,
    inBytes,
  } as const
  return recordField(
    {
      enumerable: true,
      get: arrayFieldGetter(
        Maker,
        byteOffset,
        byteStride,
        itemByteLength,
        lengthFunction(lengthOption),
        inBytes,
        DATAVIEW,
        OFFSET,
        COUNT,
      ),
    },
    record,
  ) as StructPropertyDescriptor<ArrayOf<Of>> & ReadOnlyAccessorDescriptor<ArrayOf<Of>>
}

/** A function giving a struct's array length from an `ArrayFieldLength`; undefined for none */
function lengthFunction(
  length: ArrayFieldLength | undefined,
): ((struct: object) => number) | undefined {
  if (length === undefined) return undefined
  if (typeof length === "number") return () => length
  if (typeof length === "object" && length !== null && typeof length.get === "function") {
    const get = length.get
    return (struct) => get.call(struct)
  }
  throw new TypeError(
    "length must be a number or a numeric field, such as u32(0) or fromStruct(...)",
  )
}

/**
 * The getter of an `array` field, with what it uses as parameters rather than `const`s, for the
 * reason in `newMaker` (internals.ts)
 */
function arrayFieldGetter<T>(
  Maker: ViewMaker<T>,
  byteOffset: number,
  byteStride: number,
  itemByteLength: number,
  lengthOf: ((struct: object) => number) | undefined,
  inBytes: boolean,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
  COUNT: typeof importedCOUNT,
): (this: StructInternals) => T {
  return function () {
    const available = byteLengthOf(this) - byteOffset
    let count: number
    if (lengthOf === undefined) {
      count =
        available < itemByteLength ? 0 : Math.floor((available - itemByteLength) / byteStride) + 1
    } else {
      const length = lengthOf(this)
      if (!(Number.isSafeInteger(length) && length >= 0)) throwInvalidLength(length, inBytes)
      if (inBytes) {
        if (length % byteStride !== 0) throwNotWholeStrides(length, byteStride)
        count = length / byteStride
      } else {
        count = length
      }
    }
    const byteLength = count === 0 ? 0 : (count - 1) * byteStride + itemByteLength
    if (byteLength > available) throwArrayTooLong(count, available)
    const result = new Maker(this[DATAVIEW], this[OFFSET] + byteOffset, byteLength)
    ;(result as { [COUNT]: number })[COUNT] = count
    return result
  }
}

function throwInvalidLength(length: unknown, inBytes: boolean): never {
  throw new RangeError(
    `Invalid array ${inBytes ? "byteLength" : "length"} ${String(length)}: not a non-negative integer`,
  )
}
function throwNotWholeStrides(byteLength: number, byteStride: number): never {
  throw new RangeError(
    `Array byteLength ${byteLength} is not a multiple of byteStride ${byteStride}`,
  )
}
function throwArrayTooLong(count: number, available: number): never {
  throw new RangeError(
    `An array of ${count} items does not fit in the ${available} bytes left in the struct`,
  )
}

/**
 * The iterator of every array class. One class, so every iterator has the same shape, and V8 reads
 * its fields directly however many array classes a program iterates. With a class per array class,
 * code shared by them all would read the iterator's fields the slow way once it had seen more than
 * four. Each array class supplies its own `next`, which `for..of` reads once, as soon as the
 * iterator is made: V8 then knows which function it is, and the per-class values it uses (`Maker`,
 * `byteStride`) are constants there.
 */
class ArrayIterator<T> implements IterableIterator<T, T> {
  declare readonly next: (this: ArrayIterator<T>) => IteratorResult<T, T>
  declare readonly dataView: DataView
  /** Where the next item starts */
  declare offset: number
  /** Where the item after the last one starts */
  declare readonly end: number
  constructor(
    next: (this: ArrayIterator<T>) => IteratorResult<T, T>,
    dataView: DataView,
    offset: number,
    end: number,
  ) {
    this.next = next
    this.dataView = dataView
    this.offset = offset
    this.end = end
  }
  [Symbol.iterator](): this {
    return this
  }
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

/**
 * Give an array class its `length` getter. A fixed length and a length from the array's bytes get
 * separate functions: V8 shares what it learns about a function among every closure made from it,
 * so in one shared getter, even arrays with a fixed length would pay for the computation.
 */
function defineLength(
  prototype: object,
  byteStride: number,
  fixedLength: LengthMode,
  COUNT: typeof importedCOUNT,
): void {
  const get =
    fixedLength === COUNTED
      ? function (this: { [COUNT]: number }): number {
          return this[COUNT]
        }
      : fixedLength === undefined
        ? function (this: StructInternals): number {
            return Math.floor(byteLengthOf(this) / byteStride)
          }
        : function (): number {
            return fixedLength
          }
  Object.defineProperty(prototype, "length", { get, configurable: true })
}

/** What `type` reads from zeroed bytes, or `undefined` if reading them throws */
function zeroValue<T>(type: ScalarType<T>): T | undefined {
  try {
    return type.decode(new DataView(new ArrayBuffer(type.BYTE_LENGTH)), 0)
  } catch {
    return undefined
  }
}

/**
 * A function that throws a RangeError unless `index` is an integer from 0 up to (not including) the
 * array's length. Separate functions for a fixed length and one from the array's bytes, which
 * compares bytes rather than working out the length. Both are kept small, with the `throw` in
 * another function: V8 inlines code only within a budget of bytecode per optimized function, and
 * every byte here is spent on each `item()` a loop calls.
 */
function indexChecker(
  byteStride: number,
  fixedLength: LengthMode,
  COUNT: typeof importedCOUNT,
): (array: StructInternals, index: number) => void {
  if (fixedLength === COUNTED) {
    return function (array, index) {
      const count = (array as StructInternals & { [COUNT]: number })[COUNT]
      if (!(Number.isInteger(index) && index >= 0 && index < count)) throwIndexError(index)
    }
  }
  return fixedLength === undefined
    ? function (array, index) {
        if (!(
          Number.isInteger(index) &&
          index >= 0 &&
          (index + 1) * byteStride <= byteLengthOf(array)
        ))
          throwIndexError(index)
      }
    : function (_array, index) {
        if (!(Number.isInteger(index) && index >= 0 && index < fixedLength)) throwIndexError(index)
      }
}

/** Throw the error for an index out of range; see `indexChecker` for why it is separate */
function throwIndexError(index: number): never {
  throw new RangeError(`Index ${index} is out of range`)
}

/**
 * Throw unless `offset` is a non-negative integer (see `checkInteger`) and `source.length` items
 * fit in `length` items from it
 */
function checkSetRange(sourceLength: number, offset: number, length: number): void {
  checkInteger(offset, "offset", 0)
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
  fixedLength: LengthMode,
) {
  return structArrayClassWith(
    struct,
    byteStride,
    fixedLength,
    viewMaker<Item>(struct),
    indexChecker(byteStride, fixedLength, COUNT),
    DATAVIEW,
    OFFSET,
  )
}

/**
 * `structArrayClass`, with what its methods use as parameters rather than `const`s, for the reason
 * in `newMaker` (internals.ts): `Maker` makes items without running the item class's constructor,
 * and `checkItem` checks an index.
 */
function structArrayClassWith<Item extends object>(
  struct: StructClass<Item>,
  byteStride: number,
  fixedLength: LengthMode,
  Maker: ViewMaker<Item>,
  checkItem: (array: StructInternals, index: number) => void,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
) {
  /** Makes arrays with the same items and no fixed length, for `subarray` */
  let UnsizedMaker: ReturnType<typeof viewMaker<StructArray>> | undefined

  /**
   * The `next` of this class's iterators. One `return` of one object literal, with a struct as
   * `value` even when `done` (the struct just past the last item): V8 avoids allocating the result
   * and the item in a `for..of` loop only if both are always the same object. With two `return`s,
   * or `value` sometimes `undefined`, it allocates both for every item.
   */
  const next = function (this: ArrayIterator<Item>): IteratorResult<Item, Item> {
    const offset = this.offset
    const done = offset >= this.end
    if (!done) this.offset = offset + byteStride
    return { value: new Maker(this.dataView, offset, byteStride), done } as IteratorResult<
      Item,
      Item
    >
  }

  class StructArray extends Struct {
    declare readonly length: number

    item(index: number): Item {
      const self = this as unknown as StructInternals
      checkItem(self, index)
      return new Maker(self[DATAVIEW], self[OFFSET] + byteStride * index, byteStride)
    }

    /** @deprecated Use `item()` instead */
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
      UnsizedMaker ??= viewMaker(
        fixedLength === undefined ? StructArray : structArrayClass(struct, byteStride, undefined),
      )
      const self = this as unknown as StructInternals
      return new UnsizedMaker(self[DATAVIEW], self[OFFSET] + range.byteOffset, range.byteLength)
    }

    /**
     * Iterate over the items in the array. The length is read when iteration starts, so items added
     * by growing a resizable buffer during iteration are not visited.
     */
    [Symbol.iterator](): IterableIterator<Item, Item> {
      const self = this as unknown as StructInternals
      const start = self[OFFSET]
      return new ArrayIterator(next, self[DATAVIEW], start, start + byteStride * this.length)
    }
  }
  defineLength(StructArray.prototype, byteStride, fixedLength, COUNT)
  layouts.set(StructArray.prototype, { of: struct, byteStride })
  return StructArray
}

/**
 * An array class whose items `Maker` makes, with no fixed length: for layouts from a combinator
 * whose items' layout each view of the outer struct works out (see struct.ts). `key` stands for the
 * item type in `set`, which copies bytewise from an array of the same key and stride. Not exported
 * from mod.ts.
 */
export function structArrayClassOf(
  key: object,
  Maker: ViewMaker<object>,
  byteStride: number,
): { readonly prototype: StructArray<object> } {
  return structArrayClassWith(
    key as StructClass<object>,
    byteStride,
    undefined,
    Maker,
    indexChecker(byteStride, undefined, COUNT),
    DATAVIEW,
    OFFSET,
  ) as unknown as { readonly prototype: StructArray<object> }
}

function scalarArrayClass<T>(type: ScalarType<T>, byteStride: number, fixedLength: LengthMode) {
  return scalarArrayClassWith(
    type,
    byteStride,
    fixedLength,
    zeroValue(type),
    indexChecker(byteStride, fixedLength, COUNT),
    DATAVIEW,
    OFFSET,
  )
}

/**
 * `scalarArrayClass`, with what its methods use as parameters, as for `structArrayClassWith`.
 * `doneValue` is the iterator's `value` once done: what the type reads from zeroed bytes (0, 0n,
 * false), so that `value` is always the same kind of value. Were it sometimes `undefined`, V8 would
 * allocate every number it returns (a "heap number"), instead of keeping it in a register.
 */
function scalarArrayClassWith<T>(
  type: ScalarType<T>,
  byteStride: number,
  fixedLength: LengthMode,
  doneValue: T | undefined,
  checkItem: (array: StructInternals, index: number) => void,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
) {
  /** Makes arrays with the same items and no fixed length, for `subarray` */
  let UnsizedMaker: ReturnType<typeof viewMaker<ScalarArray>> | undefined

  /** The `next` of this class's iterators; see the one for arrays of structs */
  const next = function (this: ArrayIterator<T>): IteratorResult<T, T> {
    const offset = this.offset
    const done = offset >= this.end
    if (!done) this.offset = offset + byteStride
    return {
      value: done ? doneValue : type.decode(this.dataView, offset),
      done,
    } as IteratorResult<T, T>
  }

  class ScalarArray extends Struct {
    declare readonly length: number

    item(index: number): T {
      const self = this as unknown as StructInternals
      checkItem(self, index)
      return type.decode(self[DATAVIEW], self[OFFSET] + index * byteStride)
    }

    setItem(index: number, value: T): undefined {
      const self = this as unknown as StructInternals
      checkItem(self, index)
      type.encode(self[DATAVIEW], self[OFFSET] + index * byteStride, value)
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
      // The range is checked above, so write each value directly rather than through setItem
      const self = this as unknown as StructInternals
      const dataView = self[DATAVIEW]
      const start = self[OFFSET] + offset * byteStride
      if (Array.isArray(source)) {
        for (let i = 0; i < sourceLength; i++) {
          type.encode(dataView, start + i * byteStride, source[i] as T)
        }
        return
      }
      // Any other iterable: stop at its stated length, in case it yields more
      let i = 0
      for (const value of source) {
        if (i >= sourceLength) break
        type.encode(dataView, start + i * byteStride, value)
        i++
      }
    }

    subarray(begin = 0, end?: number): ScalarArray {
      const range = subarrayRange(begin, end, this.length, byteStride)
      UnsizedMaker ??= viewMaker(
        fixedLength === undefined ? ScalarArray : scalarArrayClass(type, byteStride, undefined),
      )
      const self = this as unknown as StructInternals
      return new UnsizedMaker(self[DATAVIEW], self[OFFSET] + range.byteOffset, range.byteLength)
    }

    /**
     * Iterate over the values in the array. The length is read when iteration starts, so if the
     * array is over a resizable buffer that shrinks during iteration, the iterator throws a
     * `RangeError`.
     */
    [Symbol.iterator](): IterableIterator<T, T> {
      const self = this as unknown as StructInternals
      const start = self[OFFSET]
      return new ArrayIterator(next, self[DATAVIEW], start, start + byteStride * this.length)
    }
  }
  defineLength(ScalarArray.prototype, byteStride, fixedLength, COUNT)
  layouts.set(ScalarArray.prototype, { of: type, byteStride })
  return ScalarArray
}
