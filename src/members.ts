/**
 * @file The codecs for fences (`binary.utf8`, `binary.cstring`), and the scalar types of a
 *   namespace (`le.u16`), which every layout shares
 */

import {
  layout,
  type Codec,
  type CodecInfo,
  type Endian,
  type Scalar,
  type ScalarInfo,
} from "./layout.ts"
import type { ScalarType } from "./types.ts"

// TextDecoder and TextEncoder are not ECMAScript, so they are not in this project's TypeScript
// `lib`: declared here, as much of them as this file uses
declare const TextDecoder: new () => { decode(bytes: Uint8Array): string }
declare const TextEncoder: new () => { encode(value: string): Uint8Array }

const textDecoder = new TextDecoder()
const textEncoder = new TextEncoder()

/** Write `value` as UTF-8 to `bytes`, and zero the rest */
function writeText(value: string, bytes: Uint8Array): void {
  if (typeof value !== "string") throw new TypeError("Expected a string")
  const encoded = textEncoder.encode(value)
  if (encoded.length > bytes.length) {
    throw new RangeError(`The text is ${encoded.length} bytes, too long for ${bytes.length}`)
  }
  bytes.set(encoded)
  bytes.fill(0, encoded.length)
}

function codecInfo(name: string): CodecInfo {
  return Object.freeze({ kind: "codec", name })
}

export const utf8: Codec<string> = Object.freeze({
  [layout]: codecInfo("utf8"),
  decode(bytes: Uint8Array): string {
    let end = bytes.length
    while (end > 0 && bytes[end - 1] === 0) end -= 1
    return textDecoder.decode(bytes.subarray(0, end))
  },
  encode: writeText,
  byteLengthOf(value: string): number {
    return textEncoder.encode(value).length
  },
})

export const cstring: Codec<string> = Object.freeze({
  [layout]: codecInfo("cstring"),
  decode(bytes: Uint8Array): string {
    const end = bytes.indexOf(0)
    return textDecoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
  },
  encode: writeText,
  byteLengthOf(value: string): number {
    // With room for the zero byte that ends it
    return textEncoder.encode(value).length + 1
  },
})

/** A scalar type of a namespace, from a built-in scalar type */
export function scalar<T>(
  name: string,
  endian: Endian | undefined,
  type: ScalarType<T>,
): Scalar<T> {
  const info: ScalarInfo = Object.freeze({
    kind: "scalar",
    name,
    endian,
    byteLength: type.BYTE_LENGTH,
    minByteLength: type.BYTE_LENGTH,
    alignment: 1,
  })
  return Object.freeze({
    [layout]: info,
    BYTE_LENGTH: type.BYTE_LENGTH,
    // The built-in types' decode and encode are arrow functions, which take no `this`
    // oxlint-disable-next-line typescript/unbound-method
    decode: type.decode,
    // oxlint-disable-next-line typescript/unbound-method
    encode: type.encode,
  })
}
