/**
 * @file The ready-made environment: the basic types whose names are standard (see
 *   docs/design/combinators.md), read and written as JavaScript values. It is an ordinary
 *   environment, which nothing else here uses.
 */

import { defineArray, type ScalarArray } from "./arrays.ts"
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
import type { ContextOf } from "./library.ts"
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
  read(dataView: DataView, byteOffset: number): T
  write(dataView: DataView, byteOffset: number, value: T): void
  /** For a fixed value. A 64-bit integer that JSON cannot write exactly is text. */
  parse?(value: unknown): T
}
/** Text, of the size its place gives it */
export interface Text {
  readonly size?: undefined
  read(dataView: DataView, byteOffset: number, byteLength: number): string
  write(dataView: DataView, byteOffset: number, value: string, byteLength: number): void
}
/** Bytes, of the size their place gives them */
export interface Bytes {
  readonly size?: undefined
  /** A view of the bytes, to change in place */
  read(dataView: DataView, byteOffset: number, byteLength: number): Uint8Array
  /** For a fixed value: hexadecimal text, `"89504e47"` */
  parse(value: unknown): Uint8Array
}

/** Many values of one type, of the size their place gives them */
export interface Values<T> {
  readonly size?: undefined
  /** A view of the values, to change in place */
  read(dataView: DataView, byteOffset: number, byteLength: number): ScalarArray<T>
}

function wrong(value: unknown, expected: string): never {
  throw new TypeError(`A fixed value is ${JSON.stringify(value)}, not ${expected}`)
}

const boolean = (value: unknown): boolean =>
  typeof value === "boolean" ? value : wrong(value, "true or false")
const number = (value: unknown): number =>
  typeof value === "number" ? value : wrong(value, "a number")
const bigint = (value: unknown): bigint =>
  Number.isSafeInteger(value) || (typeof value === "string" && /^-?\d+$/.test(value))
    ? BigInt(value as number | string)
    : wrong(value, "an integer, or the text of one")
function hex(value: unknown): Uint8Array {
  if (typeof value !== "string" || !/^(?:[\da-f]{2})*$/i.test(value)) {
    return wrong(value, "hexadecimal text")
  }
  return Uint8Array.from(value.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function scalar<T, const Size extends number>(
  type: ScalarType<T>,
  size: Size,
  parse?: (value: unknown) => T,
): Scalar<T, Size> {
  // The field factories' functions, which take no `this`
  // oxlint-disable-next-line typescript/unbound-method
  return Object.freeze({ size, read: type.decode, write: type.encode, ...(parse && { parse }) })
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
    write(dataView: DataView, byteOffset: number, value: number) {
      if (!(Number.isInteger(value) && min <= value && value <= max)) throwCannotHold(name, value)
      type.encode(dataView, byteOffset, value)
    },
  })
}

/** An integer of 64 bits */
function int64(name: string, type: ScalarType<bigint>): Scalar<bigint, 8> {
  const isSigned = name.startsWith("i")
  return Object.freeze({
    ...scalar(type, 8, bigint),
    write(dataView: DataView, byteOffset: number, value: bigint) {
      const wrapped = isSigned ? BigInt.asIntN(64, value) : BigInt.asUintN(64, value)
      if (wrapped !== value) throwCannotHold(name, value)
      type.encode(dataView, byteOffset, value)
    },
  })
}

function throwCannotHold(name: string, value: unknown): never {
  throw new RangeError(`${name} cannot hold ${String(value)}`)
}

/** @param endOf Where the text ends in its bytes */
function text(name: string, endOf: (bytes: Uint8Array) => number): Text {
  const region = (dataView: DataView, byteOffset: number, byteLength: number) =>
    new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength)
  return Object.freeze({
    read(dataView: DataView, byteOffset: number, byteLength: number) {
      const bytes = region(dataView, byteOffset, byteLength)
      return textDecoder.decode(bytes.subarray(0, endOf(bytes)))
    },
    write(dataView: DataView, byteOffset: number, value: string, byteLength: number) {
      if (typeof value !== "string") throw new TypeError("Expected a string")
      const encoded = textEncoder.encode(value)
      if (byteLength < encoded.length) {
        throw new RangeError(`The text is ${encoded.length} bytes, too long for ${byteLength}`)
      }
      // It would be read as the end of the text
      if (endOf(encoded) < encoded.length) throwCannotHold(name, JSON.stringify(value))
      const bytes = region(dataView, byteOffset, byteLength)
      bytes.set(encoded)
      bytes.fill(0, encoded.length)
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

/**
 * A basic type for as many values of another, one after another, as fill the space it is given:
 * `u8[]` in the ready-made environment, or for a format's own type, `"tls.u24be[]":
 * valuesOf(u24be)`
 */
export function valuesOf<T>(type: Scalar<T, number>): Values<T> {
  const { size } = type
  const View = defineArray({
    of: {
      BYTE_LENGTH: size,
      decode: (dataView: DataView, byteOffset: number): T => type.read(dataView, byteOffset),
      encode: (dataView: DataView, byteOffset: number, value: T) =>
        type.write(dataView, byteOffset, value),
    },
  })
  return Object.freeze({
    read(dataView: DataView, byteOffset: number, byteLength: number) {
      if (byteLength % size !== 0) {
        throw new RangeError(`${byteLength} bytes are not a whole number of values of ${size}`)
      }
      const { buffer, byteOffset: start } = dataView
      return new View({ buffer, byteOffset: start + byteOffset, byteLength }) as ScalarArray<T>
    },
  })
}

// Not an interface: that would not be an environment's types, whatever they are named
type Scalars = {
  readonly u8: Scalar<number, 1>
  readonly i8: Scalar<number, 1>
  readonly bool: Scalar<boolean, 1>
  readonly u16le: Scalar<number, 2>
  readonly u16be: Scalar<number, 2>
  readonly i16le: Scalar<number, 2>
  readonly i16be: Scalar<number, 2>
  readonly u32le: Scalar<number, 4>
  readonly u32be: Scalar<number, 4>
  readonly i32le: Scalar<number, 4>
  readonly i32be: Scalar<number, 4>
  readonly u64le: Scalar<bigint, 8>
  readonly u64be: Scalar<bigint, 8>
  readonly i64le: Scalar<bigint, 8>
  readonly i64be: Scalar<bigint, 8>
  readonly f16le: Scalar<number, 2>
  readonly f16be: Scalar<number, 2>
  readonly f32le: Scalar<number, 4>
  readonly f32be: Scalar<number, 4>
  readonly f64le: Scalar<number, 8>
  readonly f64be: Scalar<number, 8>
}
const scalars: Scalars = {
  u8: int("u8", u8, 1),
  i8: int("i8", i8, 1),
  bool: scalar(bool, 1, boolean),
  u16le: int("u16le", u16, 2),
  u16be: int("u16be", u16be, 2),
  i16le: int("i16le", i16, 2),
  i16be: int("i16be", i16be, 2),
  u32le: int("u32le", u32, 4),
  u32be: int("u32be", u32be, 4),
  i32le: int("i32le", i32, 4),
  i32be: int("i32be", i32be, 4),
  u64le: int64("u64le", u64),
  u64be: int64("u64be", u64be),
  i64le: int64("i64le", i64),
  i64be: int64("i64be", i64be),
  f16le: scalar(f16, 2, number),
  f16be: scalar(f16be, 2, number),
  f32le: scalar(f32, 4, number),
  f32be: scalar(f32be, 4, number),
  f64le: scalar(f64, 8, number),
  f64be: scalar(f64be, 8, number),
}

/** For each scalar type, one of many of its values: `u16be[]` for `u16be` */
type ValuesOfScalars = {
  readonly [K in keyof Scalars as `${K}[]`]: Scalars[K] extends Scalar<infer T, number>
    ? Values<T>
    : never
}
const valuesOfScalars = Object.fromEntries(
  Object.entries(scalars).map(([name, type]) => [
    `${name}[]`,
    valuesOf(type as Scalar<unknown, number>),
  ]),
) as ValuesOfScalars

/**
 * The standard basic types, for JavaScript: 64-bit integers read as `bigint`. Writing an integer
 * that its type cannot hold is a `RangeError`; a number is rounded to what its float can hold.
 */
export const standard: {
  readonly types: Scalars &
    ValuesOfScalars & {
      readonly bytes: Bytes
      readonly utf8: Text
      readonly cstring: Text
    }
} = Object.freeze({
  types: Object.freeze({
    ...scalars,
    ...valuesOfScalars,
    bytes: Object.freeze({
      read: (dataView: DataView, byteOffset: number, byteLength: number) =>
        new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength),
      parse: hex,
    }),
    utf8: text("utf8", endOfPadded),
    cstring: text("cstring", endOfCString),
  }),
})

/**
 * What the `onLayout` hook of a struct is given, with the types of the ready-made environment: for
 * a hook that is written apart from the call to `bind`, in a schema file
 *
 * @example
 *   export const hooks = {
 *     length_prefixed(c: LayoutContext<typeof library, "Text">): LayoutEnd {
 *       const { length, data } = c.fields
 *       return { end: data.place({ at: length.end, size: length.value }).end }
 *     },
 *   }
 *
 * @template L The library
 * @template Name The struct's name, or those of each that shares the hook
 * @template Types Other basic types that the library uses, which are the format's own
 */
export type LayoutContext<L, Name extends TypeName<L>, Types = {}> = L extends {
  readonly types: infer T
}
  ? Name extends keyof T
    ? ContextOf<
        L,
        { readonly types: Types & Omit<(typeof standard)["types"], keyof Types> },
        T[Name]
      >
    : never
  : never
type TypeName<L> = L extends { readonly types: infer T } ? keyof T : never
