/**
 * @file Factories for property descriptors representing fields in a binary struct. Each factory for
 *   a fixed-size value (`u8` to `f64be`, and `bool`) is also a `ScalarType`, so it can be the item
 *   type of an array: `defineArray({ of: f32 })`.
 */

import {
  structBuffer as importedStructBuffer,
  structByteLength as importedStructByteLength,
  structByteOffset as importedStructByteOffset,
  structBytes as importedStructBytes,
  structDataView as importedStructDataView,
} from "./core.ts"
import type {
  AnyStruct,
  DataViewScalarType,
  ReadOnlyAccessorDescriptor,
  ScalarField,
  ScalarType,
  StructConstructor,
  StructPropertyDescriptor,
  TypedArraySpecies,
} from "./types.ts"
import { getFloat16 as importedGetFloat16, setFloat16 as importedSetFloat16 } from "./float16.ts"
import { DataViewFns as importedDataViewFns } from "./dataview-fns.ts"
import {
  decodeUtf8 as importedDecodeUtf8,
  encodeUtf8Into as importedEncodeUtf8Into,
} from "./utf8.ts"

// Module-local aliases on purpose. V8's optimizing compiler does not treat imported bindings as
// constants, so calling an import directly in the field getters below costs measurably more per
// access than calling a module-local `const`. Other spellings were rejected:
// - `core.structDataView(...)` on a namespace import is rewritten back to a named import by the
//   bundler.
// - `const { ... } = core` (destructuring a namespace) stops bundlers from tree-shaking core.ts.
const DataViewFns = importedDataViewFns
const structDataView = importedStructDataView
const structBytes = importedStructBytes
const structBuffer = importedStructBuffer
const structByteOffset = importedStructByteOffset
const structByteLength = importedStructByteLength
// Native DataView getFloat16/setFloat16 where they exist, else a pure-JS version (see float16.ts)
const getFloat16 = importedGetFloat16
const setFloat16 = importedSetFloat16
// TextDecoder and TextEncoder where they exist, else a pure-JS version (see utf8.ts)
const decodeUtf8 = importedDecodeUtf8
const encodeUtf8Into = importedEncodeUtf8Into

/**
 * Make `field` a scalar type too, by giving it `BYTE_LENGTH`, `decode`, and `encode`, then freeze
 * it. Fields keep their own getters and setters, so field access does not go through `decode` and
 * `encode`: those are for arrays.
 *
 * The built-in `decode` and `encode` call the `DataViewFns` helpers, which take a struct as well as
 * a DataView. Arrays pass themselves: V8 inlines a helper only where it already knows the
 * argument's hidden class, as it does for `this` in an array method. (Given a DataView kept in a
 * field of the array instead, the helpers took about twice as long.)
 */
function scalarField<T>(
  field: (fieldOffset: number) => StructPropertyDescriptor<T>,
  byteLength: number,
  decode: ScalarType<T>["decode"],
  encode: ScalarType<T>["encode"],
): ScalarField<T> {
  return Object.freeze(Object.assign(field, { BYTE_LENGTH: byteLength, decode, encode }))
}

/** Field for a 8-bit unsigned integer */
export const u8: ScalarField<number> = scalarField<number>(
  function u8(fieldOffset) {
    return {
      get() {
        return DataViewFns.getUint8(this, fieldOffset)
      },
      set(value) {
        DataViewFns.setUint8(this, fieldOffset, value)
      },
    }
  },
  1,
  (dv, o) => (dv instanceof DataView ? dv.getUint8(o) : DataViewFns.getUint8(dv, o)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setUint8(o, v)
    else DataViewFns.setUint8(dv, o, v)
  },
)
/** Field for a little-endian 16-bit unsigned integer */
export const u16: ScalarField<number> = scalarField<number>(
  function u16(fieldOffset) {
    return {
      get() {
        return DataViewFns.getUint16(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setUint16(this, fieldOffset, value, true)
      },
    }
  },
  2,
  (dv, o) => (dv instanceof DataView ? dv.getUint16(o, true) : DataViewFns.getUint16(dv, o, true)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setUint16(o, v, true)
    else DataViewFns.setUint16(dv, o, v, true)
  },
)
/** Field for a little-endian 32-bit unsigned integer */
export const u32: ScalarField<number> = scalarField<number>(
  function u32(fieldOffset) {
    return {
      get() {
        return DataViewFns.getUint32(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setUint32(this, fieldOffset, value, true)
      },
    }
  },
  4,
  (dv, o) => (dv instanceof DataView ? dv.getUint32(o, true) : DataViewFns.getUint32(dv, o, true)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setUint32(o, v, true)
    else DataViewFns.setUint32(dv, o, v, true)
  },
)
/** Field for a little-endian 64-bit unsigned integer */
export const u64: ScalarField<bigint> = scalarField<bigint>(
  function u64(fieldOffset) {
    return {
      get() {
        return DataViewFns.getBigUint64(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setBigUint64(this, fieldOffset, value, true)
      },
    }
  },
  8,
  (dv, o) =>
    dv instanceof DataView ? dv.getBigUint64(o, true) : DataViewFns.getBigUint64(dv, o, true),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setBigUint64(o, v, true)
    else DataViewFns.setBigUint64(dv, o, v, true)
  },
)
/** Field for a little-endian 8-bit signed integer */
export const i8: ScalarField<number> = scalarField<number>(
  function i8(fieldOffset) {
    return {
      get() {
        return DataViewFns.getInt8(this, fieldOffset)
      },
      set(value) {
        DataViewFns.setInt8(this, fieldOffset, value)
      },
    }
  },
  1,
  (dv, o) => (dv instanceof DataView ? dv.getInt8(o) : DataViewFns.getInt8(dv, o)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setInt8(o, v)
    else DataViewFns.setInt8(dv, o, v)
  },
)
/** Field for a little-endian 16-bit signed integer */
export const i16: ScalarField<number> = scalarField<number>(
  function i16(fieldOffset) {
    return {
      get() {
        return DataViewFns.getInt16(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setInt16(this, fieldOffset, value, true)
      },
    }
  },
  2,
  (dv, o) => (dv instanceof DataView ? dv.getInt16(o, true) : DataViewFns.getInt16(dv, o, true)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setInt16(o, v, true)
    else DataViewFns.setInt16(dv, o, v, true)
  },
)
/** Field for a little-endian 32-bit signed integer */
export const i32: ScalarField<number> = scalarField<number>(
  function i32(fieldOffset) {
    return {
      get() {
        return DataViewFns.getInt32(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setInt32(this, fieldOffset, value, true)
      },
    }
  },
  4,
  (dv, o) => (dv instanceof DataView ? dv.getInt32(o, true) : DataViewFns.getInt32(dv, o, true)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setInt32(o, v, true)
    else DataViewFns.setInt32(dv, o, v, true)
  },
)
/** Field for a little-endian 64-bit signed integer */
export const i64: ScalarField<bigint> = scalarField<bigint>(
  function i64(fieldOffset) {
    return {
      get() {
        return DataViewFns.getBigInt64(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setBigInt64(this, fieldOffset, value, true)
      },
    }
  },
  8,
  (dv, o) =>
    dv instanceof DataView ? dv.getBigInt64(o, true) : DataViewFns.getBigInt64(dv, o, true),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setBigInt64(o, v, true)
    else DataViewFns.setBigInt64(dv, o, v, true)
  },
)

/** Field for a little-endian unsigned integer of arbitrary byte length */
export function biguintle(
  fieldOffset: number,
  { byteLength }: { byteLength: number },
): StructPropertyDescriptor<bigint> {
  if (!Number.isInteger(byteLength) || !(0 < byteLength)) {
    throw new TypeError("byteLength must be a positive integer")
  }
  return {
    get() {
      let result = 0n
      for (let i = 0; i < byteLength; ++i) {
        result |= BigInt(DataViewFns.getUint8(this, fieldOffset + i)) << BigInt(8 * i)
      }
      return result
    },
    set(value) {
      for (let i = 0; i < byteLength; ++i) {
        DataViewFns.setUint8(this, fieldOffset + i, Number((value >> BigInt(8 * i)) & 0xffn))
      }
    },
  }
}

/** Field for a little-endian signed integer of arbitrary byte length */
export function bigintle(
  offset: number,
  options: { byteLength: number },
): StructPropertyDescriptor<bigint> {
  const { byteLength } = options
  return {
    get() {
      let result = 0n
      for (let i = 0; i < byteLength; ++i) {
        result |= BigInt(DataViewFns.getUint8(this, offset + i)) << BigInt(8 * i)
      }
      return BigInt.asIntN(byteLength * 8, result)
    },
    set(value) {
      for (let i = 0; i < byteLength; ++i) {
        DataViewFns.setUint8(this, offset + i, Number((value >> BigInt(8 * i)) & 0xffn))
      }
    },
  }
}

/** Field for a little-endian 16-bit binary float (float16_t) */
export const f16: ScalarField<number> = scalarField<number>(
  function f16(fieldOffset) {
    return {
      get() {
        return getFloat16(this, fieldOffset, true)
      },
      set(value) {
        setFloat16(this, fieldOffset, value, true)
      },
    }
  },
  2,
  (dv, o) => getFloat16(dv, o, true),
  (dv, o, v) => {
    setFloat16(dv, o, v, true)
  },
)

/** Field for a little-endian 32-bit binary float (float32_t) */
export const f32: ScalarField<number> = scalarField<number>(
  function f32(fieldOffset) {
    return {
      get() {
        return DataViewFns.getFloat32(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setFloat32(this, fieldOffset, value, true)
      },
    }
  },
  4,
  (dv, o) =>
    dv instanceof DataView ? dv.getFloat32(o, true) : DataViewFns.getFloat32(dv, o, true),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setFloat32(o, v, true)
    else DataViewFns.setFloat32(dv, o, v, true)
  },
)

/** Field for a little-endian 64-bit binary float (float64_t) */
export const f64: ScalarField<number> = scalarField<number>(
  function f64(fieldOffset) {
    return {
      get() {
        return DataViewFns.getFloat64(this, fieldOffset, true)
      },
      set(value) {
        DataViewFns.setFloat64(this, fieldOffset, value, true)
      },
    }
  },
  8,
  (dv, o) =>
    dv instanceof DataView ? dv.getFloat64(o, true) : DataViewFns.getFloat64(dv, o, true),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setFloat64(o, v, true)
    else DataViewFns.setFloat64(dv, o, v, true)
  },
)

/**
 * Field for a UTF-8 string. When `byteLength` is provided, covers exactly that many bytes starting
 * at `fieldOffset`. When omitted, extends from `fieldOffset` to the end of the struct's buffer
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
 * `fieldOffset` to the end of the struct's buffer (variable-length). The field is read-only;
 * mutations happen through the returned `Uint8Array` directly.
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
  function bool(fieldOffset) {
    return {
      get() {
        return Boolean(DataViewFns.getUint8(this, fieldOffset))
      },
      set(value) {
        DataViewFns.setUint8(this, fieldOffset, value ? 1 : 0)
      },
    }
  },
  1,
  (dv, o) => Boolean(dv instanceof DataView ? dv.getUint8(o) : DataViewFns.getUint8(dv, o)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setUint8(o, v ? 1 : 0)
    else DataViewFns.setUint8(dv, o, v ? 1 : 0)
  },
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
 * Make a scalar type of your own, whose `decode` and `encode` get a real `DataView` with methods.
 * Like a built-in one such as `u32`, the result is a field factory (`u24be(4)` is a field at byte 4)
 * and a scalar type (`defineArray({ of: u24be })`).
 *
 * Each access looks up the DataView of the struct or array (see `structDataView`), which makes it
 * slower than a built-in scalar type.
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
export function fromDataView<T>(type: DataViewScalarType<T>): ScalarField<T>
export function fromDataView<T>(
  fieldGetter: ((dv: DataView) => T) | DataViewScalarType<T>,
  fieldSetter?: (dv: DataView, value: T) => void,
): StructPropertyDescriptor<T> | ScalarField<T> {
  if (typeof fieldGetter !== "function") {
    return dataViewScalarField(fieldGetter)
  }
  if (fieldSetter !== undefined) {
    return {
      enumerable: true,
      get() {
        const dv = structDataView(this)
        return fieldGetter(dv)
      },
      set(value) {
        const dv = structDataView(this)
        fieldSetter(dv, value)
      },
    }
  }
  return {
    enumerable: true,
    get() {
      const dv = structDataView(this)
      return fieldGetter(dv)
    },
  }
}

/** The DataView with methods for `view`: `view` itself if it is one, else the struct's */
function asDataView(view: AnyStruct | DataView): DataView {
  return view instanceof DataView ? view : structDataView(view)
}

/** `fromDataView` for a scalar type */
function dataViewScalarField<T>(type: DataViewScalarType<T>): ScalarField<T> {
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
  return scalarField<T>(
    function (fieldOffset) {
      return {
        enumerable: true,
        get() {
          return type.decode(structDataView(this), fieldOffset)
        },
        set(value) {
          type.encode(structDataView(this), fieldOffset, value)
        },
      }
    },
    byteLength,
    (view, o) => type.decode(asDataView(view), o),
    (view, o, v) => {
      type.encode(asDataView(view), o, v)
    },
  )
}

/**
 * Field for an embedded struct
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
  const offset = byteOffset ?? 0
  const fixedLength = bytelength ?? (Reflect.get(ctor, "BYTE_LENGTH") as number | undefined)
  return {
    enumerable: true,
    get() {
      // Straight from the outer struct's internal slots, like other fields. Going through
      // structDataView made (and kept, in a WeakMap) a second DataView for every outer struct,
      // which made nested access up to 3 times as slow.
      return new ctor({
        buffer: structBuffer(this),
        byteOffset: structByteOffset(this) + offset,
        byteLength: fixedLength ?? structByteLength(this) - offset,
      })
    },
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
  return {
    get() {
      const dv = structDataView(this)
      let lengthValue: number | undefined
      if (typeof length === "undefined") {
        lengthValue = Math.floor((dv.byteLength - fieldOffset) / species.BYTES_PER_ELEMENT)
      } else if (typeof length === "number") {
        lengthValue = length
      } else if (typeof length === "string") {
        lengthValue = Reflect.get(this, length)
      }
      return new species(dv.buffer, dv.byteOffset + fieldOffset, lengthValue)
    },
  }
}

/** Field for a big-endian 16-bit unsigned integer */
export const u16be: ScalarField<number> = scalarField<number>(
  function u16be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getUint16(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setUint16(this, fieldOffset, value, false)
      },
    }
  },
  2,
  (dv, o) =>
    dv instanceof DataView ? dv.getUint16(o, false) : DataViewFns.getUint16(dv, o, false),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setUint16(o, v, false)
    else DataViewFns.setUint16(dv, o, v, false)
  },
)
/** Field for a big-endian 32-bit unsigned integer */
export const u32be: ScalarField<number> = scalarField<number>(
  function u32be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getUint32(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setUint32(this, fieldOffset, value, false)
      },
    }
  },
  4,
  (dv, o) =>
    dv instanceof DataView ? dv.getUint32(o, false) : DataViewFns.getUint32(dv, o, false),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setUint32(o, v, false)
    else DataViewFns.setUint32(dv, o, v, false)
  },
)
/** Field for a big-endian 64-bit unsigned integer */
export const u64be: ScalarField<bigint> = scalarField<bigint>(
  function u64be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getBigUint64(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setBigUint64(this, fieldOffset, value, false)
      },
    }
  },
  8,
  (dv, o) =>
    dv instanceof DataView ? dv.getBigUint64(o, false) : DataViewFns.getBigUint64(dv, o, false),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setBigUint64(o, v, false)
    else DataViewFns.setBigUint64(dv, o, v, false)
  },
)
/** Field for a big-endian 16-bit signed integer */
export const i16be: ScalarField<number> = scalarField<number>(
  function i16be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getInt16(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setInt16(this, fieldOffset, value, false)
      },
    }
  },
  2,
  (dv, o) => (dv instanceof DataView ? dv.getInt16(o, false) : DataViewFns.getInt16(dv, o, false)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setInt16(o, v, false)
    else DataViewFns.setInt16(dv, o, v, false)
  },
)
/** Field for a big-endian 32-bit signed integer */
export const i32be: ScalarField<number> = scalarField<number>(
  function i32be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getInt32(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setInt32(this, fieldOffset, value, false)
      },
    }
  },
  4,
  (dv, o) => (dv instanceof DataView ? dv.getInt32(o, false) : DataViewFns.getInt32(dv, o, false)),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setInt32(o, v, false)
    else DataViewFns.setInt32(dv, o, v, false)
  },
)
/** Field for a big-endian 64-bit signed integer */
export const i64be: ScalarField<bigint> = scalarField<bigint>(
  function i64be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getBigInt64(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setBigInt64(this, fieldOffset, value, false)
      },
    }
  },
  8,
  (dv, o) =>
    dv instanceof DataView ? dv.getBigInt64(o, false) : DataViewFns.getBigInt64(dv, o, false),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setBigInt64(o, v, false)
    else DataViewFns.setBigInt64(dv, o, v, false)
  },
)

/** Field for a big-endian 16-bit binary float (float16_t) */
export const f16be: ScalarField<number> = scalarField<number>(
  function f16be(fieldOffset) {
    return {
      get() {
        return getFloat16(this, fieldOffset, false)
      },
      set(value) {
        setFloat16(this, fieldOffset, value, false)
      },
    }
  },
  2,
  (dv, o) => getFloat16(dv, o, false),
  (dv, o, v) => {
    setFloat16(dv, o, v, false)
  },
)

/** Field for a big-endian 32-bit binary float (float32_t) */
export const f32be: ScalarField<number> = scalarField<number>(
  function f32be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getFloat32(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setFloat32(this, fieldOffset, value, false)
      },
    }
  },
  4,
  (dv, o) =>
    dv instanceof DataView ? dv.getFloat32(o, false) : DataViewFns.getFloat32(dv, o, false),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setFloat32(o, v, false)
    else DataViewFns.setFloat32(dv, o, v, false)
  },
)

/** Field for a big-endian 64-bit binary float (float64_t) */
export const f64be: ScalarField<number> = scalarField<number>(
  function f64be(fieldOffset) {
    return {
      get() {
        return DataViewFns.getFloat64(this, fieldOffset, false)
      },
      set(value) {
        DataViewFns.setFloat64(this, fieldOffset, value, false)
      },
    }
  },
  8,
  (dv, o) =>
    dv instanceof DataView ? dv.getFloat64(o, false) : DataViewFns.getFloat64(dv, o, false),
  (dv, o, v) => {
    if (dv instanceof DataView) dv.setFloat64(o, v, false)
    else DataViewFns.setFloat64(dv, o, v, false)
  },
)
