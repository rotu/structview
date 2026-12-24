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
import type { Codec } from "./layout.ts"
import { cstring, utf8 } from "./members.ts"
import type { ScalarType } from "./types.ts"

/** A basic type of a fixed size */
export interface Scalar<T, Size extends number> {
  readonly size: Size
  read(dataView: DataView, byteOffset: number): T
  write(dataView: DataView, byteOffset: number, value: T): void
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
}

function scalar<T, const Size extends number>(type: ScalarType<T>, size: Size): Scalar<T, Size> {
  // The field factories' functions, which take no `this`
  // oxlint-disable-next-line typescript/unbound-method
  return Object.freeze({ size, read: type.decode, write: type.encode })
}

function text(codec: Codec<string>): Text {
  const region = (dataView: DataView, byteOffset: number, byteLength: number) =>
    new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength)
  return Object.freeze({
    read: (dataView: DataView, byteOffset: number, byteLength: number) =>
      codec.decode(region(dataView, byteOffset, byteLength)),
    write(dataView: DataView, byteOffset: number, value: string, byteLength: number) {
      codec.encode(value, region(dataView, byteOffset, byteLength))
    },
  })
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
    u8: scalar(u8, 1),
    i8: scalar(i8, 1),
    bool: scalar(bool, 1),
    u16le: scalar(u16, 2),
    u16be: scalar(u16be, 2),
    i16le: scalar(i16, 2),
    i16be: scalar(i16be, 2),
    u32le: scalar(u32, 4),
    u32be: scalar(u32be, 4),
    i32le: scalar(i32, 4),
    i32be: scalar(i32be, 4),
    u64le: scalar(u64, 8),
    u64be: scalar(u64be, 8),
    i64le: scalar(i64, 8),
    i64be: scalar(i64be, 8),
    f16le: scalar(f16, 2),
    f16be: scalar(f16be, 2),
    f32le: scalar(f32, 4),
    f32be: scalar(f32be, 4),
    f64le: scalar(f64, 8),
    f64be: scalar(f64be, 8),
    bytes: Object.freeze({
      read: (dataView: DataView, byteOffset: number, byteLength: number) =>
        new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength),
    }),
    utf8: text(utf8),
    cstring: text(cstring),
  }),
})

/** Declarations of the standard basic types, for the `types` of a library that uses them */
export const standardTypes = Object.freeze({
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
} as const)
