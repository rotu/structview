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
  viewMaker,
  type ViewMaker,
  type StructInternals,
} from "./internals.ts"
import type {
  ReadOnlyAccessorDescriptor,
  ScalarDecode,
  ScalarEncode,
  ScalarField,
  ScalarType,
  StructConstructor,
  StructPropertyDescriptor,
  TPropertyDescriptor,
  TypedArraySpecies,
} from "./types.ts"
import { getFloat16 as importedGetFloat16, setFloat16 as importedSetFloat16 } from "./float16.ts"
import {
  decodeUtf8 as importedDecodeUtf8,
  encodeUtf8Into as importedEncodeUtf8Into,
} from "./utf8.ts"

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
// TextDecoder and TextEncoder where they exist, else a pure-JS version (see utf8.ts)
const decodeUtf8 = importedDecodeUtf8
const encodeUtf8Into = importedEncodeUtf8Into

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
  decode: ScalarDecode<T>,
  encode: ScalarEncode<T>,
): ScalarField<T> {
  // A method of an object literal, so that the function is named after the type (`u8.name`)
  const field = {
    [name](fieldOffset: number): StructPropertyDescriptor<T> {
      return scalarAccessors(decode, encode, fieldOffset, DATAVIEW, OFFSET)
    },
  }[name]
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
  decode: ScalarDecode<T>,
  encode: ScalarEncode<T>,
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

/**
 * Throw for a value that an integer type cannot hold. Kept out of the setters, so that they stay
 * small enough to inline (see docs/performance.md).
 */
function outOfRange(type: string, value: unknown): never {
  throw new RangeError(`${String(value)} is not a ${type}: it must be an integer in its range`)
}

/** Field for a 8-bit unsigned integer */
export const u8: ScalarField<number> = scalarField<number>(
  "u8",
  1,
  (dv, o) => dv.getUint8(o),
  (dv, o, v) => ((v & 0xff) === v ? dv.setUint8(o, v) : outOfRange("u8", v)),
)
/** Field for a little-endian 16-bit unsigned integer */
export const u16: ScalarField<number> = scalarField<number>(
  "u16",
  2,
  (dv, o) => dv.getUint16(o, true),
  (dv, o, v) => ((v & 0xffff) === v ? dv.setUint16(o, v, true) : outOfRange("u16", v)),
)
/** Field for a little-endian 32-bit unsigned integer */
export const u32: ScalarField<number> = scalarField<number>(
  "u32",
  4,
  (dv, o) => dv.getUint32(o, true),
  (dv, o, v) => (v >>> 0 === v ? dv.setUint32(o, v, true) : outOfRange("u32", v)),
)
/** Field for a little-endian 64-bit unsigned integer */
export const u64: ScalarField<bigint> = scalarField<bigint>(
  "u64",
  8,
  (dv, o) => dv.getBigUint64(o, true),
  (dv, o, v) => (BigInt.asUintN(64, v) === v ? dv.setBigUint64(o, v, true) : outOfRange("u64", v)),
)
/** Field for a little-endian 8-bit signed integer */
export const i8: ScalarField<number> = scalarField<number>(
  "i8",
  1,
  (dv, o) => dv.getInt8(o),
  (dv, o, v) => ((v << 24) >> 24 === v ? dv.setInt8(o, v) : outOfRange("i8", v)),
)
/** Field for a little-endian 16-bit signed integer */
export const i16: ScalarField<number> = scalarField<number>(
  "i16",
  2,
  (dv, o) => dv.getInt16(o, true),
  (dv, o, v) => ((v << 16) >> 16 === v ? dv.setInt16(o, v, true) : outOfRange("i16", v)),
)
/** Field for a little-endian 32-bit signed integer */
export const i32: ScalarField<number> = scalarField<number>(
  "i32",
  4,
  (dv, o) => dv.getInt32(o, true),
  (dv, o, v) => ((v | 0) === v ? dv.setInt32(o, v, true) : outOfRange("i32", v)),
)
/** Field for a little-endian 64-bit signed integer */
export const i64: ScalarField<bigint> = scalarField<bigint>(
  "i64",
  8,
  (dv, o) => dv.getBigInt64(o, true),
  (dv, o, v) =>
    v >= -0x8000_0000_0000_0000n && v <= 0x7fff_ffff_ffff_ffffn
      ? dv.setBigInt64(o, v, true)
      : outOfRange("i64", v),
)

/** Field for a little-endian unsigned integer of arbitrary byte length */
export function biguintle(
  fieldOffset: number,
  { byteLength }: { byteLength: number },
): StructPropertyDescriptor<bigint> {
  if (!Number.isInteger(byteLength) || !(0 < byteLength)) {
    throw new TypeError("byteLength must be a positive integer")
  }
  return accessors({
    get() {
      const dv = this[DATAVIEW]
      const start = this[OFFSET] + fieldOffset
      let result = 0n
      for (let i = 0; i < byteLength; ++i) {
        result |= BigInt(dv.getUint8(start + i)) << BigInt(8 * i)
      }
      return result
    },
    set(value) {
      if (BigInt.asUintN(byteLength * 8, value) !== value) outOfRange("biguintle", value)
      const dv = this[DATAVIEW]
      const start = this[OFFSET] + fieldOffset
      for (let i = 0; i < byteLength; ++i) {
        dv.setUint8(start + i, Number((value >> BigInt(8 * i)) & 0xffn))
      }
    },
  })
}

/** Field for a little-endian signed integer of arbitrary byte length */
export function bigintle(
  offset: number,
  options: { byteLength: number },
): StructPropertyDescriptor<bigint> {
  const { byteLength } = options
  return accessors({
    get() {
      const dv = this[DATAVIEW]
      const start = this[OFFSET] + offset
      let result = 0n
      for (let i = 0; i < byteLength; ++i) {
        result |= BigInt(dv.getUint8(start + i)) << BigInt(8 * i)
      }
      return BigInt.asIntN(byteLength * 8, result)
    },
    set(value) {
      if (BigInt.asIntN(byteLength * 8, value) !== value) outOfRange("bigintle", value)
      const dv = this[DATAVIEW]
      const start = this[OFFSET] + offset
      for (let i = 0; i < byteLength; ++i) {
        dv.setUint8(start + i, Number((value >> BigInt(8 * i)) & 0xffn))
      }
    },
  })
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
  return {
    get() {
      const end = byteLength !== undefined ? fieldOffset + byteLength : undefined
      const str = decodeUtf8(structBytes(this, fieldOffset, end))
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
      encodeUtf8Into(value, bytes)
    },
  }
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
  return {
    get() {
      const end = byteLength !== undefined ? fieldOffset + byteLength : undefined
      return structBytes(this, fieldOffset, end)
    },
  }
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
  const byteLength = type.BYTE_LENGTH
  if (!(Number.isInteger(byteLength) && byteLength > 0)) {
    throw new RangeError("BYTE_LENGTH must be a positive integer")
  }
  if (typeof type.decode !== "function" || typeof type.encode !== "function") {
    throw new TypeError("decode and encode must be functions")
  }
  // The same accessors as a built-in type's, calling `decode` and `encode` directly
  return scalarField("field", byteLength, type.decode, type.encode)
}

/**
 * Field for an embedded struct
 *
 * The struct it gives is made without running `ctor`'s constructor, as an array's `item()` makes
 * its items: it is an instance of `ctor` over the field's bytes, and nothing more.
 *
 * @param ctor Constructor for the inner struct
 * @param byteOffset Where the inner struct starts relative to the outer struct
 * @param bytelength The length in bytes of the inner struct. Defaults to the inner struct class's
 *   static `BYTE_LENGTH` if it has one (read when the field is defined), else to the rest of the
 *   outer struct.
 * @returns Property descriptor for a struct
 */
export function substruct<T extends object>(
  ctor: StructConstructor<T>,
  byteOffset?: number,
  bytelength?: number,
): StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T> {
  const fixedLength = bytelength ?? (Reflect.get(ctor, "BYTE_LENGTH") as number | undefined)
  return accessors({
    enumerable: true,
    get: substructGetter(viewMaker<T>(ctor), byteOffset ?? 0, fixedLength, DATAVIEW, OFFSET),
  }) as StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T>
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
 * @remarks
 *
 *   I'm not totally happy with this. - TypedArray does not support endianness. - Changing the
 *   length property of the parent struct will not change the length of the returned value. `a=x.ar;
 *   x.arlength=2;` will not change a's length (though it will still be a live view of the
 *   underlying buffer).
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
  const { length, species } = kwargs
  return accessors({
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
  }) as StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T>
}

/** Field for a big-endian 16-bit unsigned integer */
export const u16be: ScalarField<number> = scalarField<number>(
  "u16be",
  2,
  (dv, o) => dv.getUint16(o, false),
  (dv, o, v) => ((v & 0xffff) === v ? dv.setUint16(o, v, false) : outOfRange("u16be", v)),
)
/** Field for a big-endian 32-bit unsigned integer */
export const u32be: ScalarField<number> = scalarField<number>(
  "u32be",
  4,
  (dv, o) => dv.getUint32(o, false),
  (dv, o, v) => (v >>> 0 === v ? dv.setUint32(o, v, false) : outOfRange("u32be", v)),
)
/** Field for a big-endian 64-bit unsigned integer */
export const u64be: ScalarField<bigint> = scalarField<bigint>(
  "u64be",
  8,
  (dv, o) => dv.getBigUint64(o, false),
  (dv, o, v) =>
    BigInt.asUintN(64, v) === v ? dv.setBigUint64(o, v, false) : outOfRange("u64be", v),
)
/** Field for a big-endian 16-bit signed integer */
export const i16be: ScalarField<number> = scalarField<number>(
  "i16be",
  2,
  (dv, o) => dv.getInt16(o, false),
  (dv, o, v) => ((v << 16) >> 16 === v ? dv.setInt16(o, v, false) : outOfRange("i16be", v)),
)
/** Field for a big-endian 32-bit signed integer */
export const i32be: ScalarField<number> = scalarField<number>(
  "i32be",
  4,
  (dv, o) => dv.getInt32(o, false),
  (dv, o, v) => ((v | 0) === v ? dv.setInt32(o, v, false) : outOfRange("i32be", v)),
)
/** Field for a big-endian 64-bit signed integer */
export const i64be: ScalarField<bigint> = scalarField<bigint>(
  "i64be",
  8,
  (dv, o) => dv.getBigInt64(o, false),
  (dv, o, v) =>
    v >= -0x8000_0000_0000_0000n && v <= 0x7fff_ffff_ffff_ffffn
      ? dv.setBigInt64(o, v, false)
      : outOfRange("i64be", v),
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
