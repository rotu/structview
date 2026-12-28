/**
 * @file The tools to declare a format with: the types that are made of others, and those of numbers
 *   and text, in either byte order, read and written as JavaScript values
 */

import {
  bool,
  f16,
  f16be,
  f32,
  f32be,
  f64,
  f64be,
  i16,
  i16be,
  i32,
  i32be,
  i64,
  i64be,
  i8,
  u16,
  u16be,
  u32,
  u32be,
  u64,
  u64be,
  u8,
} from "./fields.ts"
import { bitTypes, type BitFields, type BitGroup, type BitTypes } from "./library-bits.ts"
import {
  array,
  basic,
  constant,
  sequence,
  structOf,
  type Basic,
  type DeclareStruct,
  type StructType,
} from "./library.ts"
import { FIELD, nameType } from "./library-plan.ts"
import type { ScalarType } from "./types.ts"

// TextDecoder and TextEncoder are not ECMAScript, so they are not in this project's TypeScript
// `lib`: declared here, as much of them as this file uses
declare const TextDecoder: new () => { decode(bytes: Uint8Array): string }
declare const TextEncoder: new () => { encode(value: string): Uint8Array }

const textDecoder = new TextDecoder()
const textEncoder = new TextEncoder()

/** A number, or another value of a fixed size, as a field from `defineStruct` reads and writes it */
const scalar = <T>(type: ScalarType<T>): Basic<T> =>
  basic<T>({
    size: type.BYTE_LENGTH,
    get: (dataView, byteOffset) => type.decode(dataView, byteOffset),
    set: (dataView, byteOffset, value) => type.encode(dataView, byteOffset, value),
  })

/** An integer. Another number is an error, where a DataView would wrap it. */
function int<T extends number | bigint>(name: string, type: ScalarType<T>): Basic<T> {
  const bits = 8 * type.BYTE_LENGTH
  const isBig = bits === 64
  const least = name.startsWith("i") ? -(2n ** BigInt(bits - 1)) : 0n
  const most = least + 2n ** BigInt(bits) - 1n
  // Of the same kind as its values, since comparing a number with a bigint is slow
  const [min, max] = isBig ? [least, most] : [Number(least), Number(most)]
  return basic<T>({
    size: type.BYTE_LENGTH,
    get: (dataView, byteOffset) => type.decode(dataView, byteOffset),
    set: (dataView, byteOffset, value) => {
      const isInteger = isBig ? typeof value === "bigint" : Number.isInteger(value)
      if (!(isInteger && min <= value && value <= max)) throwCannotHold(name, value)
      type.encode(dataView, byteOffset, value)
    },
  })
}

function throwCannotHold(name: string, value: unknown): never {
  throw new RangeError(`${name} cannot hold ${String(value)}`)
}

const region = (dataView: DataView, byteOffset: number, byteLength: number) =>
  new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength)

function encoded(value: unknown): Uint8Array {
  if (typeof value !== "string") throw new TypeError("Expected a string")
  return textEncoder.encode(value)
}

/** @param endOf Where the text ends in its bytes */
function text(name: string, endOf: (bytes: Uint8Array) => number): Basic<string> {
  return basic({
    sizeOf: (value: string) => encoded(value).length,
    get: (dataView: DataView, byteOffset: number, byteLength: number) => {
      const bytes = region(dataView, byteOffset, byteLength)
      return textDecoder.decode(bytes.subarray(0, endOf(bytes)))
    },
    set: (dataView: DataView, byteOffset: number, value: string, byteLength: number) => {
      const text = encoded(value)
      if (byteLength < text.length) {
        throw new RangeError(`The text is ${text.length} bytes, too long for ${byteLength}`)
      }
      // It would be read as the end of the text
      if (endOf(text) < text.length) throwCannotHold(name, JSON.stringify(value))
      const bytes = region(dataView, byteOffset, byteLength)
      bytes.set(text)
      bytes.fill(0, text.length)
    },
  })
}

/** Without the zeros that pad it */
function endOfPadded(bytes: Uint8Array): number {
  let end = bytes.length
  while (0 < end && bytes[end - 1] === 0) end -= 1
  return end
}
/** Up to the first zero */
function endOfCString(bytes: Uint8Array): number {
  const end = bytes.indexOf(0)
  return end < 0 ? bytes.length : end
}

const bytes = basic<Uint8Array>({
  /** The bytes themselves, to change in place */
  get: region,
  set: (dataView, byteOffset, value, byteLength) => {
    if (byteLength !== lengthOf(value)) {
      throw new RangeError(`It is ${byteLength} bytes, but its value is ${value.length}`)
    }
    region(dataView, byteOffset, byteLength).set(value)
  },
  sizeOf: lengthOf,
})
function lengthOf(value: unknown): number {
  if (!(value instanceof Uint8Array)) throw new TypeError("Expected a Uint8Array")
  return value.length
}

/**
 * What a format is declared with. 64-bit integers read as `bigint`. Writing an integer that its
 * type cannot hold is a `RangeError`; a number is rounded to what its float can hold.
 */
export interface Tools {
  readonly struct: DeclareStruct
  readonly array: typeof array
  readonly sequence: typeof sequence
  readonly basic: typeof basic
  readonly constant: typeof constant
  readonly bits: BitTypes["bits"]
  readonly flag: BitTypes["flag"]
  /**
   * A struct whose fields are bits of one integer. They are as in `e.bitfields`, which is for those
   * that are fields of the struct itself. The bits that have no name are left as they are.
   *
   * @example
   *   const Fragment = bitfields(2, {
   *     offset: { from: 0, count: 13 },
   *     more_fragments: 13,
   *     dont_fragment: 14,
   *   })
   */
  bitfields<const B extends BitGroup>(this: void, size: number, group: B): StructType<BitFields<B>>
  readonly u8: Basic<number>
  readonly i8: Basic<number>
  readonly bool: Basic<boolean>
  readonly u16: Basic<number>
  readonly i16: Basic<number>
  readonly u32: Basic<number>
  readonly i32: Basic<number>
  readonly u64: Basic<bigint>
  readonly i64: Basic<bigint>
  readonly f16: Basic<number>
  readonly f32: Basic<number>
  readonly f64: Basic<number>
  readonly bytes: Basic<Uint8Array>
  /** Text without the zeros that pad it */
  readonly utf8: Basic<string>
  /** Text up to its first zero */
  readonly cstring: Basic<string>
}

/** The types whose bytes have an order, as fields */
type Numbers = {
  readonly [K in "u16" | "i16" | "u32" | "i32" | "f16" | "f32" | "f64"]: ScalarType<number>
} & { readonly [K in "u64" | "i64"]: ScalarType<bigint> }

const toolsOf = (numbers: Numbers, isLittle: boolean): Tools => {
  const types = {
    u8: int("u8", u8),
    i8: int("i8", i8),
    bool: scalar(bool),
    u16: int("u16", numbers.u16),
    i16: int("i16", numbers.i16),
    u32: int("u32", numbers.u32),
    i32: int("i32", numbers.i32),
    u64: int("u64", numbers.u64),
    i64: int("i64", numbers.i64),
    f16: scalar(numbers.f16),
    f32: scalar(numbers.f32),
    f64: scalar(numbers.f64),
    bytes,
    utf8: text("utf8", endOfPadded),
    cstring: text("cstring", endOfCString),
  }
  // Now, or a namespace that has one of them under another name would name it for everyone
  for (const [name, type] of Object.entries(types)) nameType(type[FIELD].plan, name)
  const { bits, flag, each } = bitTypes(isLittle)
  const struct = structOf(each)
  const bitfields: Tools["bitfields"] = (size, group) =>
    struct((e) => ({ fields: e.bitfields(size, group) }))
  const combinators = { struct, array, sequence, basic, constant, bits, flag, bitfields }
  return Object.freeze({ ...combinators, ...types })
}

/** The tools for a little-endian format */
export const le: Tools = toolsOf({ u16, i16, u32, i32, u64, i64, f16, f32, f64 }, true)
/** The tools for a big-endian format */
export const be: Tools = toolsOf(
  {
    u16: u16be,
    i16: i16be,
    u32: u32be,
    i32: i32be,
    u64: u64be,
    i64: i64be,
    f16: f16be,
    f32: f32be,
    f64: f64be,
  },
  false,
)
