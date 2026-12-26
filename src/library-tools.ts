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
import { array, basic, counted, sequence, sized, struct } from "./library-types.ts"
import type { BasicOf, Type } from "./library.ts"
import type { ScalarType } from "./types.ts"

// TextDecoder and TextEncoder are not ECMAScript, so they are not in this project's TypeScript
// `lib`: declared here, as much of them as this file uses
declare const TextDecoder: new () => { decode(bytes: Uint8Array): string }
declare const TextEncoder: new () => { encode(value: string): Uint8Array }

const textDecoder = new TextDecoder()
const textEncoder = new TextEncoder()

/** A basic type of a fixed size */
export interface Scalar<T, Size extends number> {
  readonly size: Size
  get(dataView: DataView, byteOffset: number): T
  set(dataView: DataView, byteOffset: number, value: T): void
}
/** Text, of the size its place gives it */
export interface Text {
  readonly size?: undefined
  get(dataView: DataView, byteOffset: number, byteLength: number): string
  set(dataView: DataView, byteOffset: number, value: string, byteLength: number): void
  sizeOf(value: string): number
}
/** Bytes, of the size their place gives them */
export interface Bytes {
  readonly size?: undefined
  /** The bytes themselves, to change in place */
  get(dataView: DataView, byteOffset: number, byteLength: number): Uint8Array
  /** A copy of them */
  read(dataView: DataView, byteOffset: number, byteLength: number): Uint8Array
  write(dataView: DataView, byteOffset: number, value: Uint8Array, byteLength: number): void
  sizeOf(value: Uint8Array): number
}

function scalar<T, const Size extends number>(type: ScalarType<T>, size: Size): Scalar<T, Size> {
  // The field factories' functions, which take no `this`
  // oxlint-disable-next-line typescript/unbound-method
  return Object.freeze({ size, get: type.decode, set: type.encode })
}

/** An integer of up to 32 bits. Another number is an error, where a DataView would wrap it. */
function int<const Size extends number>(
  name: string,
  type: ScalarType<number>,
  size: Size,
): Scalar<number, Size> {
  const count = 2 ** (8 * size)
  const min = name.startsWith("i") ? -count / 2 : 0
  const max = min + count - 1
  return Object.freeze({
    ...scalar(type, size),
    set(dataView: DataView, byteOffset: number, value: number) {
      if (!(Number.isInteger(value) && min <= value && value <= max)) throwCannotHold(name, value)
      type.encode(dataView, byteOffset, value)
    },
  })
}

/** An integer of 64 bits */
function int64(name: string, type: ScalarType<bigint>): Scalar<bigint, 8> {
  const isSigned = name.startsWith("i")
  return Object.freeze({
    ...scalar(type, 8),
    set(dataView: DataView, byteOffset: number, value: bigint) {
      const wrapped = isSigned ? BigInt.asIntN(64, value) : BigInt.asUintN(64, value)
      if (wrapped !== value) throwCannotHold(name, value)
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
function text(name: string, endOf: (bytes: Uint8Array) => number): Text {
  return Object.freeze({
    sizeOf: (value: string) => encoded(value).length,
    get(dataView: DataView, byteOffset: number, byteLength: number) {
      const bytes = region(dataView, byteOffset, byteLength)
      return textDecoder.decode(bytes.subarray(0, endOf(bytes)))
    },
    set(dataView: DataView, byteOffset: number, value: string, byteLength: number) {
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

const bytes: Bytes = Object.freeze({
  get: region,
  read: (dataView: DataView, byteOffset: number, byteLength: number) =>
    region(dataView, byteOffset, byteLength).slice(),
  write(dataView: DataView, byteOffset: number, value: Uint8Array, byteLength: number) {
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

/** A basic type, as a tool */
export type Basic<B> = Type<BasicOf<B>, {}> & B

/**
 * What a format is declared with. 64-bit integers read as `bigint`. Writing an integer that its
 * type cannot hold is a `RangeError`; a number is rounded to what its float can hold.
 */
export interface Tools {
  readonly struct: typeof struct
  readonly array: typeof array
  readonly sequence: typeof sequence
  readonly sized: typeof sized
  readonly counted: typeof counted
  readonly basic: typeof basic
  readonly u8: Basic<Scalar<number, 1>>
  readonly i8: Basic<Scalar<number, 1>>
  readonly bool: Basic<Scalar<boolean, 1>>
  readonly u16: Basic<Scalar<number, 2>>
  readonly i16: Basic<Scalar<number, 2>>
  readonly u32: Basic<Scalar<number, 4>>
  readonly i32: Basic<Scalar<number, 4>>
  readonly u64: Basic<Scalar<bigint, 8>>
  readonly i64: Basic<Scalar<bigint, 8>>
  readonly f16: Basic<Scalar<number, 2>>
  readonly f32: Basic<Scalar<number, 4>>
  readonly f64: Basic<Scalar<number, 8>>
  readonly bytes: Basic<Bytes>
  /** Text without the zeros that pad it */
  readonly utf8: Basic<Text>
  /** Text up to its first zero */
  readonly cstring: Basic<Text>
}

/** The tools that are the same in either byte order */
const common = {
  struct,
  array,
  sequence,
  sized,
  counted,
  basic,
  u8: basic(int("u8", u8, 1)),
  i8: basic(int("i8", i8, 1)),
  bool: basic(scalar(bool, 1)),
  bytes: basic(bytes),
  utf8: basic(text("utf8", endOfPadded)),
  cstring: basic(text("cstring", endOfCString)),
}

/** The tools for a little-endian format */
export const le: Tools = Object.freeze({
  ...common,
  u16: basic(int("u16", u16, 2)),
  i16: basic(int("i16", i16, 2)),
  u32: basic(int("u32", u32, 4)),
  i32: basic(int("i32", i32, 4)),
  u64: basic(int64("u64", u64)),
  i64: basic(int64("i64", i64)),
  f16: basic(scalar(f16, 2)),
  f32: basic(scalar(f32, 4)),
  f64: basic(scalar(f64, 8)),
})

/** The tools for a big-endian format */
export const be: Tools = Object.freeze({
  ...common,
  u16: basic(int("u16", u16be, 2)),
  i16: basic(int("i16", i16be, 2)),
  u32: basic(int("u32", u32be, 4)),
  i32: basic(int("i32", i32be, 4)),
  u64: basic(int64("u64", u64be)),
  i64: basic(int64("i64", i64be)),
  f16: basic(scalar(f16be, 2)),
  f32: basic(scalar(f32be, 4)),
  f64: basic(scalar(f64be, 8)),
})
