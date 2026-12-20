/**
 * @file Factories for property descriptors representing fields in a binary struct. Each factory for
 *   a fixed-size value (`u8` to `f64be`, and `bool`) is also a `ScalarType`, so it can be the item
 *   type of an array: `defineArray({ of: f32 })`.
 */

import {
  structBytes as importedStructBytes,
  structDataView as importedStructDataView,
} from "./core.ts"
import {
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
  ScalarField,
  ScalarType,
  StructConstructor,
  StructPropertyDescriptor,
  TPropertyDescriptor,
  TypedArraySpecies,
} from "./types.ts"
import { getFloat16 as importedGetFloat16, setFloat16 as importedSetFloat16 } from "./float16.ts"

// Module-local aliases on purpose. V8's optimizing compiler does not treat imported bindings as
// constants, so using an import directly in the field getters below costs measurably more per
// access than using a module-local `const`. That includes the symbols: a getter that reads
// `this[DATAVIEW]` with an imported `DATAVIEW` does a keyed load each time. Other spellings were
// rejected:
// - `core.structDataView(...)` on a namespace import is rewritten back to a named import by the
//   bundler.
// - `const { ... } = core` (destructuring a namespace) stops bundlers from tree-shaking core.ts.
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const byteLengthOf = importedByteLengthOf
const structDataView = importedStructDataView
const structBytes = importedStructBytes
// Native DataView getFloat16/setFloat16 where they exist, else a pure-JS version (see float16.ts)
const getFloat16 = importedGetFloat16
const setFloat16 = importedSetFloat16
// TextDecoder and TextEncoder are not ECMAScript, so they are not in this project's TypeScript
// `lib`: declared here, as much of them as this file uses
declare const TextDecoder: new () => { decode(bytes: Uint8Array): string }
declare const TextEncoder: new () => { encodeInto(value: string, bytes: Uint8Array): unknown }

/**
 * A field's accessors, written against what a struct holds (see internals.ts): `this[DATAVIEW]` is
 * the DataView of the struct's buffer, and `this[OFFSET]` where the struct starts in it. Only for
 * the types: it returns `descriptor` as it is.
 */
function accessors<T>(
  descriptor: ThisType<StructInternals> & TPropertyDescriptor<T>,
): StructPropertyDescriptor<T> {
  return descriptor as StructPropertyDescriptor<T>
}

/**
 * A built-in scalar type: a field factory that is also a scalar type, with `BYTE_LENGTH`, `decode`,
 * and `encode`. The field's accessors call `decode` and `encode` too, so each type is written
 * once.
 */
function scalarField<T>(
  name: string,
  byteLength: number,
  decode: ScalarType<T>["decode"],
  encode: ScalarType<T>["encode"],
): ScalarField<T> {
  // A method of an object literal, so that the function is named after the type (`u8.name`)
  const field = {
    [name](fieldOffset: number): StructPropertyDescriptor<T> {
      checkInteger(fieldOffset, "fieldOffset", 0)
      return recordField(scalarAccessors(decode, encode, fieldOffset, DATAVIEW, OFFSET), {
        kind: "scalar",
        type: field,
        byteOffset: fieldOffset,
        byteLength,
      })
    },
  }[name]!
  return Object.freeze(Object.assign(field, { BYTE_LENGTH: byteLength, decode, encode }))
}

/**
 * The accessors of a scalar field. One getter and setter for every built-in type, given that type's
 * `decode` and `encode`: once V8 inlines the getter where a field is read, `decode` is a constant
 * there and is inlined too. Everything they use comes in as a parameter, so neither has a check
 * that a `const` has been initialized, and both stay small enough for V8 to inline without counting
 * them against its budget (see docs/performance.md).
 */
function scalarAccessors<T>(
  decode: ScalarType<T>["decode"],
  encode: ScalarType<T>["encode"],
  fieldOffset: number,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
): StructPropertyDescriptor<T> {
  return accessors({
    get() {
      return decode(this[DATAVIEW], this[OFFSET] + fieldOffset)
    },
    set(value) {
      encode(this[DATAVIEW], this[OFFSET] + fieldOffset, value)
    },
  })
}

/** Field for a 8-bit unsigned integer */
export const u8: ScalarField<number> = scalarField<number>(
  "u8",
  1,
  (dv, o) => dv.getUint8(o),
  (dv, o, v) => dv.setUint8(o, v),
)
/** Field for a little-endian 16-bit unsigned integer */
export const u16: ScalarField<number> = scalarField<number>(
  "u16",
  2,
  (dv, o) => dv.getUint16(o, true),
  (dv, o, v) => dv.setUint16(o, v, true),
)
/** Field for a little-endian 32-bit unsigned integer */
export const u32: ScalarField<number> = scalarField<number>(
  "u32",
  4,
  (dv, o) => dv.getUint32(o, true),
  (dv, o, v) => dv.setUint32(o, v, true),
)
/** Field for a little-endian 64-bit unsigned integer */
export const u64: ScalarField<bigint> = scalarField<bigint>(
  "u64",
  8,
  (dv, o) => dv.getBigUint64(o, true),
  (dv, o, v) => dv.setBigUint64(o, v, true),
)
/** Field for a little-endian 8-bit signed integer */
export const i8: ScalarField<number> = scalarField<number>(
  "i8",
  1,
  (dv, o) => dv.getInt8(o),
  (dv, o, v) => dv.setInt8(o, v),
)
/** Field for a little-endian 16-bit signed integer */
export const i16: ScalarField<number> = scalarField<number>(
  "i16",
  2,
  (dv, o) => dv.getInt16(o, true),
  (dv, o, v) => dv.setInt16(o, v, true),
)
/** Field for a little-endian 32-bit signed integer */
export const i32: ScalarField<number> = scalarField<number>(
  "i32",
  4,
  (dv, o) => dv.getInt32(o, true),
  (dv, o, v) => dv.setInt32(o, v, true),
)
/** Field for a little-endian 64-bit signed integer */
export const i64: ScalarField<bigint> = scalarField<bigint>(
  "i64",
  8,
  (dv, o) => dv.getBigInt64(o, true),
  (dv, o, v) => dv.setBigInt64(o, v, true),
)

/**
 * Field for a little-endian unsigned integer of arbitrary byte length
 *
 * @param fieldOffset Where the integer starts in the struct
 * @param byteLength Its size in bytes, a positive integer
 */
export function biguintle(fieldOffset: number, byteLength: number): StructPropertyDescriptor<bigint>
/** @deprecated Pass the byte length as a number: `biguintle(fieldOffset, byteLength)` */
export function biguintle(
  fieldOffset: number,
  options: { readonly byteLength: number },
): StructPropertyDescriptor<bigint>
export function biguintle(
  fieldOffset: number,
  byteLength: number | { readonly byteLength: number },
): StructPropertyDescriptor<bigint> {
  return bigIntAccessors(fieldOffset, byteLengthOption(byteLength), true, false, biguintle)
}

/**
 * Field for a little-endian signed (two's complement) integer of arbitrary byte length
 *
 * @param fieldOffset Where the integer starts in the struct
 * @param byteLength Its size in bytes, a positive integer
 */
export function bigintle(fieldOffset: number, byteLength: number): StructPropertyDescriptor<bigint>
/** @deprecated Pass the byte length as a number: `bigintle(fieldOffset, byteLength)` */
export function bigintle(
  fieldOffset: number,
  options: { readonly byteLength: number },
): StructPropertyDescriptor<bigint>
export function bigintle(
  fieldOffset: number,
  byteLength: number | { readonly byteLength: number },
): StructPropertyDescriptor<bigint> {
  return bigIntAccessors(fieldOffset, byteLengthOption(byteLength), true, true, bigintle)
}

/**
 * Field for a big-endian unsigned integer of arbitrary byte length
 *
 * @param fieldOffset Where the integer starts in the struct
 * @param byteLength Its size in bytes, a positive integer
 */
export function biguintbe(
  fieldOffset: number,
  byteLength: number,
): StructPropertyDescriptor<bigint> {
  return bigIntAccessors(fieldOffset, byteLength, false, false, biguintbe)
}

/**
 * Field for a big-endian signed (two's complement) integer of arbitrary byte length
 *
 * @param fieldOffset Where the integer starts in the struct
 * @param byteLength Its size in bytes, a positive integer
 */
export function bigintbe(
  fieldOffset: number,
  byteLength: number,
): StructPropertyDescriptor<bigint> {
  return bigIntAccessors(fieldOffset, byteLength, false, true, bigintbe)
}

/** The byte length given to `biguintle` or `bigintle`, which 0.17 took as `{ byteLength }` */
function byteLengthOption(arg: number | { readonly byteLength: number }): unknown {
  return typeof arg === "object" && arg !== null ? arg.byteLength : arg
}

/** The accessors of an arbitrary-width integer field, one byte at a time */
function bigIntAccessors(
  fieldOffset: number,
  byteLengthArg: unknown,
  littleEndian: boolean,
  signed: boolean,
  type: object,
): StructPropertyDescriptor<bigint> {
  checkInteger(fieldOffset, "fieldOffset", 0)
  const byteLength = checkInteger(byteLengthArg, "byteLength", 1)
  const bits = byteLength * 8
  // Where byte i of the value (least significant first) is, relative to the field
  const at = littleEndian ? (i: number) => i : (i: number) => byteLength - 1 - i
  const descriptor = accessors({
    get() {
      const dv = this[DATAVIEW]
      const start = this[OFFSET] + fieldOffset
      let result = 0n
      for (let i = 0; i < byteLength; ++i) {
        result |= BigInt(dv.getUint8(start + at(i))) << BigInt(8 * i)
      }
      return signed ? BigInt.asIntN(bits, result) : result
    },
    set(value) {
      const dv = this[DATAVIEW]
      const start = this[OFFSET] + fieldOffset
      for (let i = 0; i < byteLength; ++i) {
        dv.setUint8(start + at(i), Number((value >> BigInt(8 * i)) & 0xffn))
      }
    },
  })
  return recordField(descriptor, { kind: "scalar", type, byteOffset: fieldOffset, byteLength })
}

/** Field for a little-endian 16-bit binary float (float16_t) */
export const f16: ScalarField<number> = scalarField<number>(
  "f16",
  2,
  (dv, o) => getFloat16(dv, o, true),
  (dv, o, v) => setFloat16(dv, o, v, true),
)

/** Field for a little-endian 32-bit binary float (float32_t) */
export const f32: ScalarField<number> = scalarField<number>(
  "f32",
  4,
  (dv, o) => dv.getFloat32(o, true),
  (dv, o, v) => dv.setFloat32(o, v, true),
)

/** Field for a little-endian 64-bit binary float (float64_t) */
export const f64: ScalarField<number> = scalarField<number>(
  "f64",
  8,
  (dv, o) => dv.getFloat64(o, true),
  (dv, o, v) => dv.setFloat64(o, v, true),
)

/**
 * Field for a UTF-8 string. When `byteLength` is provided, covers exactly that many bytes starting
 * at `fieldOffset`. When omitted, extends from `fieldOffset` to the end of the struct
 * (variable-length).
 */
export function string(fieldOffset: number, byteLength?: number): StructPropertyDescriptor<string> {
  checkOffsetAndLength(fieldOffset, byteLength)
  const TEXT_DECODER = new TextDecoder()
  const TEXT_ENCODER = new TextEncoder()
  return recordField<StructPropertyDescriptor<string>>(
    {
      get() {
        const end = byteLength !== undefined ? fieldOffset + byteLength : undefined
        const str = TEXT_DECODER.decode(structBytes(this, fieldOffset, end))
        let trimmedLength = str.length
        while (trimmedLength > 0 && str.charCodeAt(trimmedLength - 1) === 0) {
          trimmedLength -= 1
        }

        return str.slice(0, trimmedLength)
      },
      set(value) {
        const end = byteLength !== undefined ? fieldOffset + byteLength : undefined
        const bytes = structBytes(this, fieldOffset, end)
        bytes.fill(0)
        TEXT_ENCODER.encodeInto(value, bytes)
      },
    },
    { kind: "string", byteOffset: fieldOffset, byteLength },
  )
}

/**
 * Field for a live `Uint8Array` view into the struct's buffer. When `byteLength` is provided,
 * covers exactly that many bytes starting at `fieldOffset`. When omitted, extends from
 * `fieldOffset` to the end of the struct (variable-length). The field is read-only; mutations
 * happen through the returned `Uint8Array` directly.
 */
export function bytes(
  fieldOffset: number,
  byteLength?: number,
): StructPropertyDescriptor<Uint8Array> & ReadOnlyAccessorDescriptor<Uint8Array> {
  checkOffsetAndLength(fieldOffset, byteLength)
  return recordField<StructPropertyDescriptor<Uint8Array> & ReadOnlyAccessorDescriptor<Uint8Array>>(
    {
      get() {
        const end = byteLength !== undefined ? fieldOffset + byteLength : undefined
        return structBytes(this, fieldOffset, end)
      },
    },
    { kind: "bytes", byteOffset: fieldOffset, byteLength },
  )
}

/** Check the `fieldOffset` and optional `byteLength` of a `string` or `bytes` field */
function checkOffsetAndLength(fieldOffset: number, byteLength: number | undefined): void {
  checkInteger(fieldOffset, "fieldOffset", 0)
  if (byteLength !== undefined) checkInteger(byteLength, "byteLength", 0)
}

/** Field for a boolean stored in a byte (0 = false, nonzero = true) True will be stored as 1 */
export const bool: ScalarField<boolean> = scalarField<boolean>(
  "bool",
  1,
  (dv, o) => Boolean(dv.getUint8(o)),
  (dv, o, v) => dv.setUint8(o, v ? 1 : 0),
)

/**
 * Define a descriptor based on a dataview of the struct
 *
 * @param fieldGetter Function which, given a dataview, returns the field value
 * @param fieldSetter Optional function which, given a dataview and a value, sets the field value
 * @returns An enumerable property descriptor; readonly if no setter is provided
 */
export function fromDataView<T>(
  fieldGetter: (dv: DataView) => T,
  fieldSetter: (dv: DataView, value: T) => void,
): StructPropertyDescriptor<T>
export function fromDataView<T>(
  fieldGetter: (dv: DataView) => T,
): StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T>
/**
 * Make a scalar type of your own into a field factory. Like a built-in scalar type such as `u32`,
 * the result is a field factory (`u24be(4)` is a field at byte 4) and a scalar type (`defineArray({
 * of: u24be })`). `decode` and `encode` get the DataView of the struct's buffer, and the byte
 * offset of the value in it.
 *
 * @example
 *   const u24be = fromDataView({
 *     BYTE_LENGTH: 3,
 *     decode: (dv, o) => (dv.getUint16(o) << 8) | dv.getUint8(o + 2),
 *     encode: (dv, o, v) => {
 *       dv.setUint16(o, v >>> 8)
 *       dv.setUint8(o + 2, v & 0xff)
 *     },
 *   })
 */
export function fromDataView<T>(type: ScalarType<T>): ScalarField<T>
export function fromDataView<T>(
  fieldGetter: ((dv: DataView) => T) | ScalarType<T>,
  fieldSetter?: (dv: DataView, value: T) => void,
): StructPropertyDescriptor<T> | ScalarField<T> {
  if (typeof fieldGetter !== "function") {
    return scalarTypeField(fieldGetter)
  }
  // `structDataView` gives a DataView of just the struct, so offsets are relative to the struct
  return recordField(fromDataViewFunctions(fieldGetter, fieldSetter), { kind: "dataView" })
}

function fromDataViewFunctions<T>(
  fieldGetter: (dv: DataView) => T,
  fieldSetter: ((dv: DataView, value: T) => void) | undefined,
): StructPropertyDescriptor<T> {
  if (fieldSetter !== undefined) {
    return {
      enumerable: true,
      get() {
        return fieldGetter(structDataView(this))
      },
      set(value) {
        fieldSetter(structDataView(this), value)
      },
    }
  }
  return {
    enumerable: true,
    get() {
      return fieldGetter(structDataView(this))
    },
  }
}

/**
 * Define a field computed from the struct's other fields. Useful on its own, and as the `length` of
 * an `array` field when no single field holds it.
 *
 * The struct's type is not known where its fields are defined, so give `get` a parameter type of
 * the fields it reads.
 *
 * @example
 *   const rows = u8(0)
 *   const columns = u8(1)
 *   class Grid extends defineStruct({
 *     rows,
 *     columns,
 *     cells: array(u8, 2, {
 *       length: fromStruct((grid: { rows: number; columns: number }) => grid.rows * grid.columns),
 *     }),
 *   }) {}
 *
 * @param get Function which, given the struct, returns the field value
 * @param set Optional function which, given the struct and a value, sets other fields from it
 * @returns An enumerable property descriptor; readonly if no setter is provided
 */
export function fromStruct<T, S = any>(
  get: (struct: S) => T,
  set: (struct: S, value: T) => void,
): StructPropertyDescriptor<T>
export function fromStruct<T, S = any>(
  get: (struct: S) => T,
): StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T>
export function fromStruct<T, S>(
  get: (struct: S) => T,
  set?: (struct: S, value: T) => void,
): StructPropertyDescriptor<T> {
  if (typeof get !== "function" || (set !== undefined && typeof set !== "function")) {
    throw new TypeError("get and set must be functions")
  }
  return recordField(fromStructFunctions(get, set), { kind: "computed" })
}

function fromStructFunctions<T, S>(
  get: (struct: S) => T,
  set: ((struct: S, value: T) => void) | undefined,
): StructPropertyDescriptor<T> {
  if (set !== undefined) {
    return {
      enumerable: true,
      get() {
        return get(this as S)
      },
      set(value) {
        set(this as S, value)
      },
    }
  }
  return {
    enumerable: true,
    get() {
      return get(this as S)
    },
  }
}

/** `fromDataView` for a scalar type */
function scalarTypeField<T>(type: ScalarType<T>): ScalarField<T> {
  if (typeof type !== "object" || type === null) {
    throw new TypeError("Expected a function or an object with BYTE_LENGTH, decode, and encode")
  }
  const byteLength = checkInteger(type.BYTE_LENGTH, "BYTE_LENGTH", 1)
  if (typeof type.decode !== "function" || typeof type.encode !== "function") {
    throw new TypeError("decode and encode must be functions")
  }
  // Accessors of its own, which call `decode` and `encode` as methods of `type`, as it may expect
  const field = function (fieldOffset: number): StructPropertyDescriptor<T> {
    checkInteger(fieldOffset, "fieldOffset", 0)
    return recordField(
      accessors({
        enumerable: true,
        get() {
          return type.decode(this[DATAVIEW], this[OFFSET] + fieldOffset)
        },
        set(value) {
          type.encode(this[DATAVIEW], this[OFFSET] + fieldOffset, value)
        },
      }),
      { kind: "scalar", type: field, byteOffset: fieldOffset, byteLength },
    )
  }
  const decode: ScalarType<T>["decode"] = (dv, o) => type.decode(dv, o)
  const encode: ScalarType<T>["encode"] = (dv, o, v) => type.encode(dv, o, v)
  return Object.freeze(Object.assign(field, { BYTE_LENGTH: byteLength, decode, encode }))
}

/**
 * Field for an embedded struct
 *
 * The struct it gives is made without running `ctor`'s constructor, as an array's `item()` makes
 * its items: it is an instance of `ctor` over the field's bytes, and nothing more.
 *
 * @param ctor Constructor for the inner struct
 * @param byteOffset Where the inner struct starts relative to the outer struct
 * @param byteLength The length in bytes of the inner struct. Defaults to the inner struct class's
 *   static `BYTE_LENGTH` if it has one (read when the field is defined), else to the rest of the
 *   outer struct.
 * @returns Property descriptor for a struct
 */
export function substruct<T extends object>(
  ctor: StructConstructor<T>,
  byteOffset?: number,
  byteLength?: number,
): StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T> {
  const offset = checkInteger(byteOffset ?? 0, "byteOffset", 0)
  const fixedLength =
    byteLength !== undefined
      ? checkInteger(byteLength, "byteLength", 0)
      : (Reflect.get(ctor, "BYTE_LENGTH") as number | undefined)
  return recordField(
    accessors({
      enumerable: true,
      get: substructGetter(viewMaker<T>(ctor), offset, fixedLength, DATAVIEW, OFFSET),
    }) as StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T>,
    { kind: "substruct", of: ctor, byteOffset: offset, byteLength: fixedLength },
  )
}

/**
 * The getter of a `substruct` field. Separate functions for a fixed length and one from the outer
 * struct's bytes, made from parameters rather than `const`s, for the reason in `newMaker`
 * (internals.ts).
 */
function substructGetter<T>(
  Maker: ViewMaker<T>,
  offset: number,
  fixedLength: number | undefined,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
): (this: StructInternals) => T {
  return fixedLength === undefined
    ? function () {
        return new Maker(this[DATAVIEW], this[OFFSET] + offset, byteLengthOf(this) - offset)
      }
    : function () {
        return new Maker(this[DATAVIEW], this[OFFSET] + offset, fixedLength)
      }
}

/**
 * Field for a typed array
 *
 * @deprecated Use an `array` field: `array(f32, 4, { length: 2 })` for `typedArray(4, { species:
 *   Float32Array, length: 2 })`, and the field itself, such as `count` in `const count = u8(0)`,
 *   rather than its name `"count"` for a length from another field. An `array` field can start at
 *   any byte offset and be big-endian, where a TypedArray must be aligned and is always in the
 *   platform's byte order. It gives a `ScalarArray` rather than a TypedArray: call `item(i)` and
 *   `setItem(i, value)` rather than indexing, and `Float32Array.from(arr)` for a copy as a
 *   TypedArray.
 * @param fieldOffset Where the array starts relative to the parent struct
 */
export function typedArray<T>(
  fieldOffset: number,
  kwargs: {
    /** Length or property name for the length of the array */
    readonly length: number | string | undefined
    /** TypedArray constructor */
    readonly species: TypedArraySpecies<T>
  },
): StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T> {
  checkInteger(fieldOffset, "fieldOffset", 0)
  const { length, species } = kwargs
  const info = { kind: "typedArray", species, byteOffset: fieldOffset, length } as const
  return recordField(
    accessors({
      get() {
        let lengthValue: number | undefined
        if (typeof length === "undefined") {
          lengthValue = Math.floor((byteLengthOf(this) - fieldOffset) / species.BYTES_PER_ELEMENT)
        } else if (typeof length === "number") {
          lengthValue = length
        } else if (typeof length === "string") {
          lengthValue = Reflect.get(this, length)
        }
        return new species(this[DATAVIEW].buffer, this[OFFSET] + fieldOffset, lengthValue)
      },
    }) as StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T>,
    info,
  )
}

/** Field for a big-endian 16-bit unsigned integer */
export const u16be: ScalarField<number> = scalarField<number>(
  "u16be",
  2,
  (dv, o) => dv.getUint16(o, false),
  (dv, o, v) => dv.setUint16(o, v, false),
)
/** Field for a big-endian 32-bit unsigned integer */
export const u32be: ScalarField<number> = scalarField<number>(
  "u32be",
  4,
  (dv, o) => dv.getUint32(o, false),
  (dv, o, v) => dv.setUint32(o, v, false),
)
/** Field for a big-endian 64-bit unsigned integer */
export const u64be: ScalarField<bigint> = scalarField<bigint>(
  "u64be",
  8,
  (dv, o) => dv.getBigUint64(o, false),
  (dv, o, v) => dv.setBigUint64(o, v, false),
)
/** Field for a big-endian 16-bit signed integer */
export const i16be: ScalarField<number> = scalarField<number>(
  "i16be",
  2,
  (dv, o) => dv.getInt16(o, false),
  (dv, o, v) => dv.setInt16(o, v, false),
)
/** Field for a big-endian 32-bit signed integer */
export const i32be: ScalarField<number> = scalarField<number>(
  "i32be",
  4,
  (dv, o) => dv.getInt32(o, false),
  (dv, o, v) => dv.setInt32(o, v, false),
)
/** Field for a big-endian 64-bit signed integer */
export const i64be: ScalarField<bigint> = scalarField<bigint>(
  "i64be",
  8,
  (dv, o) => dv.getBigInt64(o, false),
  (dv, o, v) => dv.setBigInt64(o, v, false),
)

/** Field for a big-endian 16-bit binary float (float16_t) */
export const f16be: ScalarField<number> = scalarField<number>(
  "f16be",
  2,
  (dv, o) => getFloat16(dv, o, false),
  (dv, o, v) => setFloat16(dv, o, v, false),
)

/** Field for a big-endian 32-bit binary float (float32_t) */
export const f32be: ScalarField<number> = scalarField<number>(
  "f32be",
  4,
  (dv, o) => dv.getFloat32(o, false),
  (dv, o, v) => dv.setFloat32(o, v, false),
)

/** Field for a big-endian 64-bit binary float (float64_t) */
export const f64be: ScalarField<number> = scalarField<number>(
  "f64be",
  8,
  (dv, o) => dv.getFloat64(o, false),
  (dv, o, v) => dv.setFloat64(o, v, false),
)
