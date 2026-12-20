/**
 * @file Member types that every layout shares: `bytes`, `array`, fences (`as`) and their codecs,
 *   `optional`, `constant`, and scalar types with `check`. The namespaces (`binary(...)`) hand them
 *   out; `defineStruct` describes its fields with them.
 */

import { checkInteger } from "./internals.ts"
import type { ArrayItemType } from "./arrays.ts"
import {
  arrayPlan,
  bytesPlan,
  fencePlan,
  itemSize,
  layout,
  optionalPlan,
  registerMember,
  scalarPlan,
  type AnyMember,
  type AnyStructClass,
  type ArrayInfo,
  type BytesInfo,
  type ChecksumInfo,
  type Codec,
  type CodecInfo,
  type ConstantInfo,
  type Endian,
  type FenceInfo,
  type LengthSource,
  type Member,
  type OptionalInfo,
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
  const self: Scalar<T> = Object.freeze({
    [layout]: info,
    BYTE_LENGTH: type.BYTE_LENGTH,
    // The built-in types' decode and encode are arrow functions, which take no `this`
    // oxlint-disable-next-line typescript/unbound-method
    decode: type.decode,
    // oxlint-disable-next-line typescript/unbound-method
    encode: type.encode,
    check(
      algorithm: (bytes: Uint8Array) => T,
      span: { readonly from?: string; readonly to?: string } = {},
    ): Member<T, "writable", never, T> {
      if (typeof algorithm !== "function") throw new TypeError("algorithm must be a function")
      const checksum: ChecksumInfo = Object.freeze({
        kind: "checksum",
        of: self,
        algorithm,
        from: memberName(span.from, "from"),
        to: memberName(span.to, "to"),
        byteLength: type.BYTE_LENGTH,
        minByteLength: type.BYTE_LENGTH,
        alignment: 1,
      })
      const member = Object.freeze({ [layout]: checksum })
      return registerMember(member, scalarPlan(self, "checksum", { type: member, checksum }))
    },
  })
  return registerMember(self, scalarPlan(self, "scalar"))
}

function memberName(name: unknown, option: string): string | undefined {
  if (name === undefined || typeof name === "string") return name
  throw new TypeError(`${option} must be the name of a member`)
}

function lengthSource(length: unknown, option: string): LengthSource {
  if (length === undefined || typeof length === "string") return length
  return checkInteger(length, option, 0)
}

/** Common to every type of the binary layout */
function sizes(
  byteLength: number | undefined,
  minByteLength: number,
): { byteLength: number | undefined; minByteLength: number; alignment: 1 } {
  return { byteLength, minByteLength, alignment: 1 }
}

export function bytes(options: { readonly length?: LengthSource } = {}): AnyMember {
  const length = lengthSource(options.length, "length")
  const fixed = typeof length === "number" ? length : undefined
  const info: BytesInfo = Object.freeze({ kind: "bytes", length, ...sizes(fixed, fixed ?? 0) })
  const member = Object.freeze({ [layout]: info })
  return registerMember(member, bytesPlan(member, info))
}

export function array(
  of: ArrayItemType,
  options: { readonly length?: LengthSource; readonly byteStride?: number } = {},
): AnyMember {
  const size = itemSize(of)
  const length = lengthSource(options.length, "length")
  const byteStride =
    options.byteStride === undefined ? size : checkInteger(options.byteStride, "byteStride", 1)
  if (byteStride < size) {
    throw new RangeError(`byteStride must be at least the item's size, ${size}`)
  }
  const fixed = typeof length === "number" ? length * byteStride : undefined
  const info: ArrayInfo = Object.freeze({
    kind: "array",
    of,
    length,
    byteStride,
    ...sizes(fixed, fixed ?? 0),
  })
  const member = Object.freeze({ [layout]: info })
  return registerMember(member, arrayPlan(member, info))
}

export function as(region: AnyMember, contents: AnyStructClass | Codec<unknown>): AnyMember {
  if (typeof contents === "object" && contents !== null) {
    if (typeof contents.decode !== "function" || typeof contents.encode !== "function") {
      throw new TypeError("A fence's contents must be a struct class or a codec")
    }
  }
  const info = { kind: "fence", region, contents, ...sizes(undefined, 0) } as FenceInfo
  const member = { [layout]: info }
  const plan = fencePlan(member, info)
  Object.assign(info, sizes(plan.fixedSize, plan.minSize))
  Object.freeze(info)
  return registerMember(Object.freeze(member), plan)
}

export function optional(of: AnyMember): AnyMember {
  const info = { kind: "optional", of, ...sizes(undefined, 0) } as OptionalInfo
  const member = { [layout]: info }
  const plan = optionalPlan(member, info)
  // An optional member may be absent, so it needs no space
  Object.assign(info, sizes(plan.fixedSize, 0))
  Object.freeze(info)
  return registerMember(Object.freeze(member), plan)
}

export function constant(type: ScalarType<unknown>, value: unknown): AnyMember {
  if (
    typeof type !== "object" && typeof type !== "function"
      ? true
      : type === null || typeof type.decode !== "function" || typeof type.encode !== "function"
  ) {
    throw new TypeError("A constant's type must be a scalar type, such as le.u16")
  }
  const size = checkInteger(type.BYTE_LENGTH, "BYTE_LENGTH", 1)
  const info: ConstantInfo = Object.freeze({
    kind: "constant",
    of: type,
    value,
    ...sizes(size, size),
  })
  const member = Object.freeze({ [layout]: info })
  return registerMember(member, scalarPlan(type, "constant", { type: member, constant: value }))
}
