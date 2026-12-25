/**
 * @file The ready-made environment: the basic types whose names are standard (see
 *   docs/design/combinators.md), read and written as JavaScript values. It is an ordinary
 *   environment, which nothing else here uses.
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
  /** For a fixed value: text stands for a number that JSON cannot write exactly, such as `"NaN"` */
  parse(value: unknown): T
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

function wrong(value: unknown, expected: string): never {
  throw new TypeError(`A fixed value is ${JSON.stringify(value)}, not ${expected}`)
}

const integer = (value: unknown): number =>
  Number.isSafeInteger(value) ? (value as number) : wrong(value, "an integer")
const boolean = (value: unknown): boolean =>
  typeof value === "boolean" ? value : wrong(value, "true or false")
const bigint = (value: unknown): bigint =>
  Number.isSafeInteger(value) || (typeof value === "string" && /^-?\d+$/.test(value))
    ? BigInt(value as number | string)
    : wrong(value, "an integer, or the text of one")
function float(value: unknown): number {
  if (typeof value === "number") return value
  if (value === "NaN") return Number.NaN
  const isText =
    typeof value === "string" && /^-?(?:Infinity|\d+(?:\.\d+)?(?:e[-+]?\d+)?)$/.test(value)
  return isText ? Number(value) : wrong(value, "a number, or the text of one")
}
function hex(value: unknown): Uint8Array {
  if (typeof value !== "string" || !/^(?:[\da-f]{2})*$/i.test(value)) {
    return wrong(value, "hexadecimal text")
  }
  return Uint8Array.from(value.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function scalar<T, const Size extends number>(
  type: ScalarType<T>,
  size: Size,
  parse: (value: unknown) => T,
): Scalar<T, Size> {
  // The field factories' functions, which take no `this`
  // oxlint-disable-next-line typescript/unbound-method
  return Object.freeze({ size, read: type.decode, write: type.encode, parse })
}

/** @param endOf Where the text ends in its bytes */
function text(endOf: (bytes: Uint8Array) => number): Text {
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

/** The standard basic types, for JavaScript: 64-bit integers read as `bigint` */
export const standard: {
  readonly types: {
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
    readonly bytes: Bytes
    readonly utf8: Text
    readonly cstring: Text
  }
} = Object.freeze({
  types: Object.freeze({
    u8: scalar(u8, 1, integer),
    i8: scalar(i8, 1, integer),
    bool: scalar(bool, 1, boolean),
    u16le: scalar(u16, 2, integer),
    u16be: scalar(u16be, 2, integer),
    i16le: scalar(i16, 2, integer),
    i16be: scalar(i16be, 2, integer),
    u32le: scalar(u32, 4, integer),
    u32be: scalar(u32be, 4, integer),
    i32le: scalar(i32, 4, integer),
    i32be: scalar(i32be, 4, integer),
    u64le: scalar(u64, 8, bigint),
    u64be: scalar(u64be, 8, bigint),
    i64le: scalar(i64, 8, bigint),
    i64be: scalar(i64be, 8, bigint),
    f16le: scalar(f16, 2, float),
    f16be: scalar(f16be, 2, float),
    f32le: scalar(f32, 4, float),
    f32be: scalar(f32be, 4, float),
    f64le: scalar(f64, 8, float),
    f64be: scalar(f64be, 8, float),
    bytes: Object.freeze({
      read: (dataView: DataView, byteOffset: number, byteLength: number) =>
        new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength),
      parse: hex,
    }),
    utf8: text(endOfPadded),
    cstring: text(endOfCString),
  }),
})

/** Declarations of the standard basic types, for the `types` of a library that uses them */
export const standardTypes = {
  u8: { size: 1 },
  i8: { size: 1 },
  bool: { size: 1 },
  u16le: { size: 2 },
  u16be: { size: 2 },
  i16le: { size: 2 },
  i16be: { size: 2 },
  u32le: { size: 4 },
  u32be: { size: 4 },
  i32le: { size: 4 },
  i32be: { size: 4 },
  u64le: { size: 8 },
  u64be: { size: 8 },
  i64le: { size: 8 },
  i64be: { size: 8 },
  f16le: { size: 2 },
  f16be: { size: 2 },
  f32le: { size: 4 },
  f32be: { size: 4 },
  f64le: { size: 8 },
  f64be: { size: 8 },
  bytes: {},
  utf8: {},
  cstring: {},
} as const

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
