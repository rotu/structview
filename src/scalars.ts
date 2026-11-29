/** @file Encoders/decoders for fixed-size binary values, shared by field factories and `ArrayView` */

import { getFloat16, setFloat16 } from "./float16.ts"

/**
 * Encoder/decoder for one fixed-size value.
 *
 * Values are read and written through a `DataView`, so they may start at any byte offset. A codec
 * decides the size and encoding of the value, including its byte order.
 *
 * @template T The JavaScript type of a decoded value
 */
export interface ScalarCodec<T> {
  /** Size of one value, in bytes. Must be a positive integer. */
  readonly byteLength: number
  /** Read the value that starts at `byteOffset` */
  decode(dv: DataView, byteOffset: number): T
  /** Write `value` starting at `byteOffset` */
  encode(dv: DataView, byteOffset: number, value: T): void
}

/** The built-in codecs. Multi-byte codecs are little-endian. */
export interface Scalars {
  readonly u8: ScalarCodec<number>
  readonly i8: ScalarCodec<number>
  readonly u16: ScalarCodec<number>
  readonly i16: ScalarCodec<number>
  readonly u32: ScalarCodec<number>
  readonly i32: ScalarCodec<number>
  readonly u64: ScalarCodec<bigint>
  readonly i64: ScalarCodec<bigint>
  readonly f16: ScalarCodec<number>
  readonly f32: ScalarCodec<number>
  readonly f64: ScalarCodec<number>
}

function codec<T>(c: ScalarCodec<T>): ScalarCodec<T> {
  return Object.freeze(c)
}

/** The built-in codecs */
export const scalars: Scalars = Object.freeze({
  u8: codec({
    byteLength: 1,
    decode: (dv, o) => dv.getUint8(o),
    encode: (dv, o, v) => dv.setUint8(o, v),
  }),
  i8: codec({
    byteLength: 1,
    decode: (dv, o) => dv.getInt8(o),
    encode: (dv, o, v) => dv.setInt8(o, v),
  }),
  u16: codec({
    byteLength: 2,
    decode: (dv, o) => dv.getUint16(o, true),
    encode: (dv, o, v) => dv.setUint16(o, v, true),
  }),
  i16: codec({
    byteLength: 2,
    decode: (dv, o) => dv.getInt16(o, true),
    encode: (dv, o, v) => dv.setInt16(o, v, true),
  }),
  u32: codec({
    byteLength: 4,
    decode: (dv, o) => dv.getUint32(o, true),
    encode: (dv, o, v) => dv.setUint32(o, v, true),
  }),
  i32: codec({
    byteLength: 4,
    decode: (dv, o) => dv.getInt32(o, true),
    encode: (dv, o, v) => dv.setInt32(o, v, true),
  }),
  u64: codec<bigint>({
    byteLength: 8,
    decode: (dv, o) => dv.getBigUint64(o, true),
    encode: (dv, o, v) => dv.setBigUint64(o, v, true),
  }),
  i64: codec<bigint>({
    byteLength: 8,
    decode: (dv, o) => dv.getBigInt64(o, true),
    encode: (dv, o, v) => dv.setBigInt64(o, v, true),
  }),
  f16: codec({
    byteLength: 2,
    decode: (dv, o) => getFloat16(dv, o, true),
    encode: (dv, o, v) => setFloat16(dv, o, v, true),
  }),
  f32: codec({
    byteLength: 4,
    decode: (dv, o) => dv.getFloat32(o, true),
    encode: (dv, o, v) => dv.setFloat32(o, v, true),
  }),
  f64: codec({
    byteLength: 8,
    decode: (dv, o) => dv.getFloat64(o, true),
    encode: (dv, o, v) => dv.setFloat64(o, v, true),
  }),
})
