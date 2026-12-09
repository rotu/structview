/**
 * @file Codecs (see `Codec` in types.ts): how values are read from bytes and written to them, apart
 *   from where the bytes are. Scalar types such as `u32` are the fixed-size codecs; this file has
 *   the others that the library provides (strings, raw bytes, magic numbers, variable-length
 *   integers, and struct classes as codecs), and the error they throw.
 */

import type { StructClass } from "./arrays.ts"
import { Struct, structBytes } from "./core.ts"
import { viewMaker } from "./internals.ts"
import type { Codec } from "./types.ts"
import { decodeUtf8, encodeUtf8Into, utf8ByteLength } from "./utf8.ts"

/** Why reading or writing a value or record failed */
export type RecordErrorReason =
  /** The input ended partway through a record */
  | "truncated"
  /** A record is longer than the reader's `maxRecordLength` */
  | "too-long"
  /** A length is not a non-negative integer, or does not match the data */
  | "length"
  /**
   * A value cannot be written as its codec or step says, such as a string containing a zero byte,
   * or bytes cannot be read as one, such as a variable-length integer too long to be exact
   */
  | "value"
  /** `decodeRecord` was given more bytes than the record */
  | "trailing"
  /** Bytes that must be a given value (`contents`) are not */
  | "contents"

/** An error reading or writing a value or record */
export class RecordError extends Error {
  readonly reason: RecordErrorReason
  constructor(reason: RecordErrorReason, message: string) {
    super(message)
    this.name = "RecordError"
    this.reason = reason
  }
}

const bufferBytesMap = new WeakMap<ArrayBufferLike, Uint8Array>()
let lastBuffer: ArrayBufferLike | undefined
let lastBytes: Uint8Array | undefined

let lastDataView: DataView | undefined
let lastDataViewBytes: Uint8Array | undefined

/**
 * `bufferBytes(dataView.buffer)`, remembering the last DataView: a codec's functions get the same
 * one many times over, and this skips reading its `buffer`.
 */
export function dataViewBytes(dataView: DataView): Uint8Array {
  if (dataView === lastDataView) return lastDataViewBytes!
  const bytes = bufferBytes(dataView.buffer)
  lastDataView = dataView
  lastDataViewBytes = bytes
  return bytes
}

/**
 * A `Uint8Array` of the whole of `buffer`, made on first use, for codecs that work on bytes rather
 * than through the DataView. Over a resizable buffer, it follows the buffer's length.
 */
export function bufferBytes(buffer: ArrayBufferLike): Uint8Array {
  if (buffer === lastBuffer) return lastBytes!
  let bytes = bufferBytesMap.get(buffer)
  if (bytes === undefined) {
    bytes = new Uint8Array(buffer)
    bufferBytesMap.set(buffer, bytes)
  }
  lastBuffer = buffer
  lastBytes = bytes
  return bytes
}

/**
 * Where the first zero byte in `bytes[from, end)` is, or -1. A short scan is a loop, which costs
 * less than making a subarray; a long one uses `indexOf` on a subarray, so as not to look past
 * `end`.
 */
function findZero(bytes: Uint8Array, from: number, end: number): number {
  const short = Math.min(end, from + 32)
  for (let i = from; i < short; i++) if (bytes[i] === 0) return i
  if (short === end) return -1
  const found = bytes.subarray(short, end).indexOf(0)
  return found < 0 ? -1 : short + found
}

/**
 * Decode UTF-8 from `bytes[start, end)`. A short string of ASCII is decoded here, which costs far
 * less than calling `TextDecoder`.
 */
function decodeShortUtf8(bytes: Uint8Array, start: number, end: number): string {
  if (end - start <= 16) {
    let ascii = ""
    for (let i = start; i < end; i++) {
      const byte = bytes[i]!
      if (byte >= 0x80) return decodeUtf8(bytes.subarray(start, end))
      ascii += String.fromCharCode(byte)
    }
    return ascii
  }
  return decodeUtf8(bytes.subarray(start, end))
}

/** The UTF-8 size of a string with no zero character in it, or a `RecordError` */
function zeroFreeLength(value: string): number {
  if (typeof value !== "string") throw new TypeError("Expected a string")
  if (value.includes("\0")) {
    throw new RecordError("value", "The string cannot contain a zero character")
  }
  return utf8ByteLength(value)
}

/**
 * A string in UTF-8 ending with a zero byte, like C's `char *` or Kaitai Struct's `strz`:
 * self-delimiting. Reading gives the string without the zero; writing a string that contains one
 * throws a `RecordError`.
 */
export const cstring: Codec<string> = Object.freeze({
  measure: (dataView: DataView, byteOffset: number, end: number, searched: number): number => {
    const zero = findZero(dataViewBytes(dataView), searched, end)
    return zero < 0 ? -1 : zero - byteOffset + 1
  },
  decode: (dataView: DataView, byteOffset: number, byteLength: number): string =>
    decodeShortUtf8(dataViewBytes(dataView), byteOffset, byteOffset + byteLength - 1),
  byteLengthOf: (value: string): number => zeroFreeLength(value) + 1,
  // `byteLengthOf` has checked the value, and `byteLength` is its size and the zero
  encode: (dataView: DataView, byteOffset: number, value: string, byteLength: number): void => {
    encodeUtf8Into(value, dataViewBytes(dataView).subarray(byteOffset, byteOffset + byteLength - 1))
  },
})

/**
 * A string in UTF-8 that ends at its first zero byte, or else at the end of its bytes, like C's
 * `char name[16]`: bounded. Written, it is padded with zeros, and fills its bytes without one if it
 * must; on its own (in a record, with a size from another step), it takes a zero after it.
 */
export const paddedUtf8: Codec<string> = Object.freeze({
  decode: (dataView: DataView, byteOffset: number, byteLength: number): string => {
    const bytes = dataViewBytes(dataView)
    const end = byteOffset + byteLength
    const zero = findZero(bytes, byteOffset, end)
    return decodeShortUtf8(bytes, byteOffset, zero < 0 ? end : zero)
  },
  byteLengthOf: (value: string): number => zeroFreeLength(value) + 1,
  encode: (dataView: DataView, byteOffset: number, value: string, byteLength: number): void => {
    const length = zeroFreeLength(value)
    if (length > byteLength) {
      throw new RecordError("value", `A ${length}-byte string does not fit in ${byteLength} bytes`)
    }
    encodeUtf8Into(value, dataViewBytes(dataView).subarray(byteOffset, byteOffset + length))
  },
})

/**
 * A string in UTF-8 that is all of its bytes, zeros included, like Kaitai Struct's `str`: bounded.
 * Written, it must fill them.
 */
export const utf8: Codec<string> = Object.freeze({
  decode: (dataView: DataView, byteOffset: number, byteLength: number): string =>
    decodeShortUtf8(dataViewBytes(dataView), byteOffset, byteOffset + byteLength),
  byteLengthOf: (value: string): number => {
    if (typeof value !== "string") throw new TypeError("Expected a string")
    return utf8ByteLength(value)
  },
  encode: (dataView: DataView, byteOffset: number, value: string, byteLength: number): void => {
    const length = utf8ByteLength(value)
    if (length !== byteLength) {
      throw new RecordError("length", `A ${length}-byte string, but the size is ${byteLength}`)
    }
    encodeUtf8Into(value, dataViewBytes(dataView).subarray(byteOffset, byteOffset + length))
  },
})

/**
 * Bytes as they are: bounded. Reading gives a `Uint8Array` over them (in a record, over its copy).
 * Written, they must fill their place.
 */
export const rawBytes: Codec<Uint8Array> = Object.freeze({
  decode: (dataView: DataView, byteOffset: number, byteLength: number): Uint8Array =>
    dataViewBytes(dataView).subarray(byteOffset, byteOffset + byteLength),
  byteLengthOf: (value: Uint8Array): number => {
    if (!(value instanceof Uint8Array)) throw new TypeError("Expected a Uint8Array")
    return value.length
  },
  encode: (dataView: DataView, byteOffset: number, value: Uint8Array, byteLength: number): void => {
    if (!(value instanceof Uint8Array)) throw new TypeError("Expected a Uint8Array")
    if (value.length !== byteLength) {
      throw new RecordError("length", `${value.length} bytes, but the size is ${byteLength}`)
    }
    dataViewBytes(dataView).set(value, byteOffset)
  },
})

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(" ")
}

/** A fixed codec of bytes that must be a given value: see `contents` */
export interface ContentsCodec extends Codec<Uint8Array, Uint8Array | undefined> {
  readonly BYTE_LENGTH: number
  /** The bytes */
  readonly bytes: Uint8Array
}

/**
 * Bytes that must be `value`, like Kaitai Struct's `contents` (a file's magic number): a fixed
 * codec. `value` is a string (in UTF-8), bytes, or both in a list. Reading bytes that differ throws
 * a `RecordError` (`"contents"`). Writing may leave the value out, and writes the bytes.
 */
export function contents(value: string | Uint8Array | readonly (number | string)[]): ContentsCodec {
  const parts = typeof value === "string" || value instanceof Uint8Array ? [value] : value
  const out: number[] = []
  for (const part of parts) {
    if (typeof part === "number") out.push(part)
    else if (typeof part === "string") {
      const encoded = new Uint8Array(utf8ByteLength(part))
      encodeUtf8Into(part, encoded)
      out.push(...encoded)
    } else out.push(...part)
  }
  const expected = Uint8Array.from(out)
  const n = expected.length
  return Object.freeze({
    BYTE_LENGTH: n,
    bytes: expected,
    default: expected,
    measure: (dataView: DataView, byteOffset: number, end: number): number => {
      const bytes = dataViewBytes(dataView)
      const available = Math.min(n, end - byteOffset)
      for (let i = 0; i < available; i++) {
        if (bytes[byteOffset + i] !== expected[i]) {
          throw new RecordError("contents", `Expected ${hex(expected)}, but byte ${i} differs`)
        }
      }
      return available === n ? n : -1
    },
    decode: (dataView: DataView, byteOffset: number): Uint8Array =>
      dataViewBytes(dataView).subarray(byteOffset, byteOffset + n),
    encode: (dataView: DataView, byteOffset: number, given: Uint8Array | undefined): void => {
      if (
        given !== undefined &&
        !(given.length === n && given.every((byte, i) => byte === expected[i]))
      ) {
        throw new RecordError("value", `Expected ${hex(expected)}`)
      }
      dataViewBytes(dataView).set(expected, byteOffset)
    },
  })
}

/**
 * An unsigned integer in LEB128, as in DWARF, WebAssembly and Protocol Buffers: seven bits a byte,
 * least significant first, with the high bit set on every byte but the last. Self-delimiting. Its
 * values are numbers, so it takes at most 8 bytes, and a value past `Number.MAX_SAFE_INTEGER`
 * throws a `RecordError` (`"value"`).
 */
export const uleb128: Codec<number> = Object.freeze({
  measure: (dataView: DataView, byteOffset: number, end: number): number => {
    for (let i = 0; i < 8; i++) {
      if (byteOffset + i >= end) return -1
      if ((dataView.getUint8(byteOffset + i) & 0x80) === 0) return i + 1
    }
    throw new RecordError("value", "A LEB128 integer of more than 8 bytes")
  },
  decode: (dataView: DataView, byteOffset: number, byteLength: number): number => {
    let value = 0
    let scale = 1
    for (let i = 0; i < byteLength; i++) {
      value += (dataView.getUint8(byteOffset + i) & 0x7f) * scale
      scale *= 128
    }
    if (value > Number.MAX_SAFE_INTEGER) {
      throw new RecordError("value", "A LEB128 integer past Number.MAX_SAFE_INTEGER")
    }
    return value
  },
  byteLengthOf: (value: number): number => {
    if (!(Number.isSafeInteger(value) && value >= 0)) {
      throw new RecordError("value", `${String(value)} is not a non-negative safe integer`)
    }
    let n = 1
    for (let v = value; v >= 0x80; v = Math.floor(v / 128)) n++
    return n
  },
  encode: (dataView: DataView, byteOffset: number, value: number, byteLength: number): void => {
    let v = value
    for (let i = 0; i < byteLength - 1; i++) {
      dataView.setUint8(byteOffset + i, (v % 128) | 0x80)
      v = Math.floor(v / 128)
    }
    if (v >= 0x80) throw new RecordError("length", `${value} does not fit in ${byteLength} bytes`)
    dataView.setUint8(byteOffset + byteLength - 1, v)
  },
})

/** A struct class as a codec: see `structCodec` */
export interface StructCodec<Item extends object> extends Codec<
  Item,
  Item | Partial<Item> | Uint8Array
> {
  readonly ctor: StructClass<Item>
}

const structCodecs = new WeakMap<object, StructCodec<object>>()

/**
 * A struct class as a codec, fixed if the class has a static `BYTE_LENGTH`, else bounded. Reading
 * gives a view of the class over the bytes. Writing takes a struct of the class or bytes to copy,
 * or an object of values for some of its fields (the rest are zero).
 */
export function structCodec<Item extends object>(ctor: StructClass<Item>): StructCodec<Item> {
  const known = structCodecs.get(ctor)
  if (known !== undefined) return known as unknown as StructCodec<Item>
  const declared = Reflect.get(ctor, "BYTE_LENGTH") as unknown
  const fixed =
    typeof declared === "number" && Number.isSafeInteger(declared) && declared >= 0
      ? declared
      : undefined
  const Maker = viewMaker<Item>(ctor)
  const sizeOf = (value: Item | Partial<Item> | Uint8Array): number => {
    if (value instanceof Uint8Array) return value.length
    if (value instanceof ctor) return structBytes(value as unknown as Struct).length
    if (typeof value !== "object" || value === null) {
      throw new TypeError(`Expected a ${ctor.name}, bytes, or an object of field values`)
    }
    if (fixed === undefined) {
      throw new TypeError(`${ctor.name} has no BYTE_LENGTH, so give a struct or bytes to copy`)
    }
    return fixed
  }
  const codec: StructCodec<Item> = Object.freeze({
    ctor,
    BYTE_LENGTH: fixed,
    decode: (dataView: DataView, byteOffset: number, byteLength: number): Item =>
      new Maker(dataView, byteOffset, byteLength),
    byteLengthOf: sizeOf,
    encode: (
      dataView: DataView,
      byteOffset: number,
      value: Item | Partial<Item> | Uint8Array,
      byteLength: number,
    ): void => {
      if (value instanceof Uint8Array || value instanceof ctor) {
        const n = sizeOf(value)
        if (n !== byteLength) {
          throw new RecordError(
            "length",
            `${ctor.name || "A struct"} of ${n} bytes, not ${byteLength}`,
          )
        }
        const source = value instanceof Uint8Array ? value : structBytes(value as unknown as Struct)
        dataViewBytes(dataView).set(source, byteOffset)
        return
      }
      // An object of field values, over the bytes it is given
      if (typeof value !== "object" || value === null) {
        throw new TypeError(`Expected a ${ctor.name}, bytes, or an object of field values`)
      }
      const view = new Maker(dataView, byteOffset, byteLength) as Record<string, unknown>
      const fields = value as Record<string, unknown>
      for (const key in fields) view[key] = fields[key]
    },
  })
  structCodecs.set(ctor, codec as unknown as StructCodec<object>)
  return codec
}

/** Whether `value` is a codec: an object or function with a `decode` function */
export function isCodec(value: unknown): value is Codec<unknown, unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { decode?: unknown }).decode === "function"
  )
}

/** Whether `value` is a struct class */
export function isStructClass(value: unknown): value is StructClass<object> {
  return typeof value === "function" && value.prototype instanceof Struct
}
