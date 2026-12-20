/**
 * @file Internal: what a struct holds, and how the library makes structs without their constructor.
 *   A struct is a plain object with three symbol-keyed properties: a DataView of its whole buffer
 *   (one per buffer, shared by every struct over it), where the struct starts in that DataView, and
 *   its length in bytes (`undefined` when it runs to the end of the buffer, so it follows a
 *   resizable buffer). Field accessors read these and call the DataView's methods. Not re-exported
 *   from mod.ts: none of this is public API.
 */

// Code in this file uses the non-exported constants below, as other modules use local copies of
// the imports. V8 does not treat a module's exported (or imported) bindings as constants, so in a
// function shared by many struct classes, `this[DATAVIEW]` with the export would be a generic
// lookup: in the shared `Maker`, that made creating structs 10-40x slower once 4 or more array
// classes had used it.

/** The DataView of the struct's whole buffer */
const dataViewKey: unique symbol = Symbol("structview.dataView")
export const DATAVIEW: typeof dataViewKey = dataViewKey
/** Where the struct starts in that DataView, which is also where it starts in the buffer */
const offsetKey: unique symbol = Symbol("structview.offset")
export const OFFSET: typeof offsetKey = offsetKey
/** The struct's length in bytes, or `undefined` if it runs to the end of the buffer */
const lengthKey: unique symbol = Symbol("structview.length")
export const LENGTH: typeof lengthKey = lengthKey
/** An array's number of items, on arrays from an `array` field, whose count each struct gives */
export const COUNT: unique symbol = Symbol("structview.count")
/**
 * What a struct from a combinator worked out about its layout when it was made, if the layout
 * depends on its bytes (see layout.ts)
 */
export const STATE: unique symbol = Symbol("structview.state")

/** A struct, seen from inside the library */
export interface StructInternals {
  [DATAVIEW]: DataView
  [OFFSET]: number
  [LENGTH]: number | undefined
}

/** Makes a struct of a given class without running the class's constructor; see `viewMaker` */
export type ViewMaker<T> = new (dataView: DataView, offset: number, length: number | undefined) => T

const makers = new WeakMap<object, ViewMaker<unknown>>()

/**
 * A constructor for structs of class `ctor` that skips the class's own constructor. `item()`,
 * `substruct` fields, and iteration make their structs with it.
 *
 * It is a plain function whose `prototype` is `ctor.prototype`, so what it makes is an instance of
 * `ctor`. V8 can then avoid allocating a struct that does not outlive the loop it is made in. With
 * `new ctor(...)` it cannot: V8 never does that for a class that `extends` another, which every
 * struct class does. `Object.create(ctor.prototype)` works only where the call always sees the same
 * prototype, which is not the case in a method shared by many array classes.
 */
export function viewMaker<T>(ctor: { readonly prototype: unknown }): ViewMaker<T> {
  let maker = makers.get(ctor)
  if (maker === undefined) {
    maker = newMaker(dataViewKey, offsetKey, lengthKey)
    maker.prototype = ctor.prototype
    makers.set(ctor, maker)
  }
  return maker as ViewMaker<T>
}

/**
 * A new constructor function that stores a struct's DataView, offset, and length. It reads the keys
 * from parameters rather than from this module's `const`s, which keeps it small: V8 checks before
 * each read of a `const` from an enclosing scope that it has been initialized, and those checks
 * count towards the budget of bytecode V8 will inline into one optimized function. Parameters that
 * are never reassigned have no such check, and V8 still treats them as constants.
 */
function newMaker(
  dataViewKey: typeof DATAVIEW,
  offsetKey: typeof OFFSET,
  lengthKey: typeof LENGTH,
): ViewMaker<unknown> {
  return function (
    this: StructInternals,
    dataView: DataView,
    offset: number,
    length: number | undefined,
  ) {
    this[dataViewKey] = dataView
    this[offsetKey] = offset
    this[lengthKey] = length
  } as unknown as ViewMaker<unknown>
}

/** The shared DataView of each buffer, made on first use */
const bufferDataViews = new WeakMap<ArrayBufferLike, DataView>()

/**
 * The DataView of `buffer` that every struct over it shares. Over a resizable or growable buffer,
 * it follows the buffer's length.
 *
 * @throws {TypeError} If `buffer` is not an ArrayBuffer or SharedArrayBuffer
 */
export function bufferDataView(buffer: ArrayBufferLike): DataView {
  let dataView = bufferDataViews.get(buffer)
  if (dataView === undefined) {
    dataView = new DataView(buffer)
    bufferDataViews.set(buffer, dataView)
  }
  return dataView
}

/**
 * The struct's length in bytes. One without a fixed length runs to the end of its buffer.
 *
 * @throws {TypeError} If the buffer is detached, or has shrunk to end before the struct starts
 */
export const byteLengthOf: (struct: StructInternals) => number = byteLengthOfWith(
  dataViewKey,
  offsetKey,
  lengthKey,
)

/** `byteLengthOf`, with the keys as parameters for the reason in `newMaker` */
function byteLengthOfWith(
  dataViewKey: typeof DATAVIEW,
  offsetKey: typeof OFFSET,
  lengthKey: typeof LENGTH,
): (struct: StructInternals) => number {
  return function byteLengthOf(struct) {
    const length = struct[lengthKey]
    if (length !== undefined) return length
    const rest = struct[dataViewKey].byteLength - struct[offsetKey]
    return rest < 0 ? throwOutOfBounds() : rest
  }
}

/**
 * Throw the error for a struct past the end of its buffer. A separate function so that the code
 * that checks stays small: V8 inlines a function only within a budget of bytecode, and a `throw`
 * with its message would spend that budget on a path that hardly ever runs.
 */
function throwOutOfBounds(): never {
  throw new TypeError("The struct is out of bounds of its buffer")
}

/**
 * Check a size or position given where a struct, field, or array is defined, and return it. Not a
 * number (missing, for example) is a TypeError; a number that is not a safe integer of at least
 * `min` is a RangeError. Not for the code that reads and writes structs, which this would slow
 * down.
 *
 * @param name The argument or option, for the message, such as `"byteOffset"`
 * @param min 0 for a position or a length that can be empty, 1 for a size that cannot
 */
export function checkInteger(value: unknown, name: string, min: 0 | 1): number {
  const expected = `${name} must be a ${min === 0 ? "non-negative" : "positive"} integer`
  if (typeof value !== "number") {
    throw new TypeError(`${expected}, not ${value === null ? "null" : typeof value}`)
  }
  if (!(Number.isSafeInteger(value) && value >= min)) {
    throw new RangeError(`${expected}, not ${value}`)
  }
  return value
}

/**
 * What a field factory says about the field it made, for `defineStruct` to describe the struct's
 * layout. Fields of other kinds, such as `fromStruct` ones, have none.
 */
export type FieldRecord =
  | {
      readonly kind: "scalar"
      readonly byteOffset: number
      /** A scalar type: `BYTE_LENGTH`, `decode`, and `encode` */
      readonly type: object
    }
  | {
      readonly kind: "bytes" | "string"
      readonly byteOffset: number
      /** `undefined` for the rest of the struct */
      readonly byteLength: number | undefined
    }
  | {
      readonly kind: "struct"
      readonly byteOffset: number
      /** The struct class */
      readonly type: object
      /** `undefined` for the rest of the struct */
      readonly byteLength: number | undefined
    }
  | {
      readonly kind: "array"
      readonly byteOffset: number
      readonly of: object
      readonly byteStride: number
      /** A number, a field's descriptor, or `undefined` for as many as fit */
      readonly length: unknown
      /** Whether `length` counts bytes rather than items */
      readonly inBytes: boolean
    }

const fieldRecords = new WeakMap<object, FieldRecord>()

/** Record what a field factory made, and return the field's descriptor */
export function recordField<D extends object>(descriptor: D, record: FieldRecord): D {
  fieldRecords.set(descriptor, record)
  return descriptor
}

/** What the field factory that made `descriptor` said about it, if any did */
export function fieldRecord(descriptor: unknown): FieldRecord | undefined {
  return typeof descriptor === "object" && descriptor !== null
    ? fieldRecords.get(descriptor)
    : undefined
}
