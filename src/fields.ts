/** @file Factories for property descriptors representing fields in a binary struct */

import {
  structBytes as importedStructBytes,
  structDataView as importedStructDataView,
} from "./core.ts"
import type {
  ReadOnlyAccessorDescriptor,
  StructConstructor,
  StructPropertyDescriptor,
  TypedArraySpecies,
} from "./types.ts"
import { uncurryThis } from "./uncurry-this.ts"

// DataView methods, called with the struct as the first argument (a struct is a DataView
// internally; see core.ts): `DataViewFns.getFloat32(struct, 0, true)` does what
// `DataView.prototype.getFloat32.call(struct, 0, true)` does.

/** Names of DataView's methods, such as `"getFloat32"` */
type DataViewMethodName = {
  [K in keyof DataView]: DataView[K] extends (...args: never) => unknown ? K : never
}[keyof DataView]

/** Each DataView method, taking the DataView as its first argument */
type DataViewFns = {
  readonly [K in DataViewMethodName]: (
    dataView: unknown,
    ...args: Parameters<DataView[K]>
  ) => ReturnType<DataView[K]>
}

const DataViewFns: DataViewFns = (() => {
  const fns: Record<string, unknown> = {}
  // Functions only: the descriptor's value, so the `buffer` and `byteLength` getters are not called
  for (const [name, { value }] of Object.entries(
    Object.getOwnPropertyDescriptors(DataView.prototype),
  )) {
    if (typeof value === "function") {
      fns[name] = uncurryThis(value as () => unknown)
    }
  }
  // A copy: adding this many computed keys one by one leaves `fns` in dictionary mode, where
  // V8 cannot constant-fold reads from it. The copy gets fast properties.
  return Object.freeze({ ...fns }) as DataViewFns
})()

// Module-local aliases on purpose. V8's optimizing compiler does not treat imported bindings as
// constants, so calling an import directly in the field getters below costs measurably more per
// access than calling a module-local `const`. Other spellings were rejected:
// - `core.structDataView(...)` on a namespace import is rewritten back to a named import by the
//   bundler.
// - `const { ... } = core` (destructuring a namespace) stops bundlers from tree-shaking core.ts.
const structDataView = importedStructDataView
const structBytes = importedStructBytes

/** Field for a 8-bit unsigned integer */
export function u8(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getUint8(this, fieldOffset)
    },
    set(value) {
      DataViewFns.setUint8(this, fieldOffset, value)
    },
  }
}
/** Field for a little-endian 16-bit unsigned integer */
export function u16(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getUint16(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setUint16(this, fieldOffset, value, true)
    },
  }
}
/** Field for a little-endian 32-bit unsigned integer */
export function u32(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getUint32(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setUint32(this, fieldOffset, value, true)
    },
  }
}
/** Field for a little-endian 64-bit unsigned integer */
export function u64(fieldOffset: number): StructPropertyDescriptor<bigint> {
  return {
    get() {
      return DataViewFns.getBigUint64(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setBigUint64(this, fieldOffset, value, true)
    },
  }
}
/** Field for a little-endian 8-bit signed integer */
export function i8(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getInt8(this, fieldOffset)
    },
    set(value) {
      DataViewFns.setInt8(this, fieldOffset, value)
    },
  }
}
/** Field for a little-endian 16-bit signed integer */
export function i16(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getInt16(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setInt16(this, fieldOffset, value, true)
    },
  }
}
/** Field for a little-endian 32-bit signed integer */
export function i32(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getInt32(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setInt32(this, fieldOffset, value, true)
    },
  }
}
/** Field for a little-endian 64-bit signed integer */
export function i64(fieldOffset: number): StructPropertyDescriptor<bigint> {
  return {
    get() {
      return DataViewFns.getBigInt64(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setBigInt64(this, fieldOffset, value, true)
    },
  }
}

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
export function f16(fieldOffset: number): StructPropertyDescriptor<number> {
  if (
    typeof DataView.prototype.getFloat16 !== "function" ||
    typeof DataView.prototype.setFloat16 !== "function"
  ) {
    throw new TypeError("float16 is not supported in this environment")
  }
  return {
    get() {
      return DataViewFns.getFloat16(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setFloat16(this, fieldOffset, value, true)
    },
  }
}

/** Field for a little-endian 32-bit binary float (float32_t) */
export function f32(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getFloat32(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setFloat32(this, fieldOffset, value, true)
    },
  }
}

/** Field for a little-endian 64-bit binary float (float64_t) */
export function f64(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getFloat64(this, fieldOffset, true)
    },
    set(value) {
      DataViewFns.setFloat64(this, fieldOffset, value, true)
    },
  }
}

/**
 * Field for a UTF-8 string. When `byteLength` is provided, covers exactly that many bytes starting
 * at `fieldOffset`. When omitted, extends from `fieldOffset` to the end of the struct's buffer
 * (variable-length).
 */
export function string(fieldOffset: number, byteLength?: number): StructPropertyDescriptor<string> {
  const TEXT_DECODER = new TextDecoder()
  const TEXT_ENCODER = new TextEncoder()
  return {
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
export function bool(fieldOffset: number): StructPropertyDescriptor<boolean> {
  return {
    get() {
      return Boolean(DataViewFns.getUint8(this, fieldOffset))
    },
    set(value) {
      DataViewFns.setUint8(this, fieldOffset, value ? 1 : 0)
    },
  }
}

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
export function fromDataView<T>(
  fieldGetter: (dv: DataView) => T,
  fieldSetter?: (dv: DataView, value: T) => void,
): StructPropertyDescriptor<T> {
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

/**
 * Field for an embedded struct
 *
 * @param ctor Constructor for the inner struct
 * @param byteOffset Where the inner struct starts relative to the outer struct
 * @param bytelength The length in bytes of the inner struct
 * @returns Property descriptor for a struct
 */
export function substruct<T extends object>(
  ctor: StructConstructor<T>,
  byteOffset?: number,
  bytelength?: number,
): StructPropertyDescriptor<T> & ReadOnlyAccessorDescriptor<T> {
  return fromDataView((dv) => {
    const offset2 = dv.byteOffset + (byteOffset ?? 0)
    const bytelength2 = bytelength ?? dv.byteLength - (byteOffset ?? 0)
    return Reflect.construct(ctor, [
      { buffer: dv.buffer, byteOffset: offset2, byteLength: bytelength2 },
    ])
  })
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
export function u16be(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getUint16(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setUint16(this, fieldOffset, value, false)
    },
  }
}
/** Field for a big-endian 32-bit unsigned integer */
export function u32be(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getUint32(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setUint32(this, fieldOffset, value, false)
    },
  }
}
/** Field for a big-endian 64-bit unsigned integer */
export function u64be(fieldOffset: number): StructPropertyDescriptor<bigint> {
  return {
    get() {
      return DataViewFns.getBigUint64(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setBigUint64(this, fieldOffset, value, false)
    },
  }
}
/** Field for a big-endian 16-bit signed integer */
export function i16be(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getInt16(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setInt16(this, fieldOffset, value, false)
    },
  }
}
/** Field for a big-endian 32-bit signed integer */
export function i32be(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getInt32(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setInt32(this, fieldOffset, value, false)
    },
  }
}
/** Field for a big-endian 64-bit signed integer */
export function i64be(fieldOffset: number): StructPropertyDescriptor<bigint> {
  return {
    get() {
      return DataViewFns.getBigInt64(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setBigInt64(this, fieldOffset, value, false)
    },
  }
}

/** Field for a big-endian 16-bit binary float (float16_t) */
export function f16be(fieldOffset: number): StructPropertyDescriptor<number> {
  if (
    typeof DataView.prototype.getFloat16 !== "function" ||
    typeof DataView.prototype.setFloat16 !== "function"
  ) {
    throw new TypeError("float16 is not supported in this environment")
  }
  return {
    get() {
      return DataViewFns.getFloat16(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setFloat16(this, fieldOffset, value, false)
    },
  }
}

/** Field for a big-endian 32-bit binary float (float32_t) */
export function f32be(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getFloat32(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setFloat32(this, fieldOffset, value, false)
    },
  }
}

/** Field for a big-endian 64-bit binary float (float64_t) */
export function f64be(fieldOffset: number): StructPropertyDescriptor<number> {
  return {
    get() {
      return DataViewFns.getFloat64(this, fieldOffset, false)
    },
    set(value) {
      DataViewFns.setFloat64(this, fieldOffset, value, false)
    },
  }
}
