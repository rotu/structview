/**
 * @file `binary({ endian })`: the binary layout, in which each member of a struct starts right
 *   after the one before it, with no padding and no alignment. Its types (`u16`, `f32`, ...) take
 *   the namespace's byte order.
 */

import { checkInteger } from "./internals.ts"
import type { ArrayItemType, ArrayOf } from "./arrays.ts"
import {
  arrayPlan,
  binaryStruct,
  bytesPlan,
  fencePlan,
  layout,
  optionalPlan,
  registerMember,
  scalarPlan,
  itemSize,
  type AccessOf,
  type AllocOf,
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
  type Members,
  type OptionalInfo,
  type RefTargets,
  type RefsOfMember,
  type Scalar,
  type ScalarInfo,
  type StructOf,
  type ValueOf,
} from "./layout.ts"
import {
  bool as boolField,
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
import type { ScalarType } from "./types.ts"

// TextDecoder and TextEncoder are not ECMAScript, so they are not in this project's TypeScript
// `lib`: declared here, as much of them as this file uses
declare const TextDecoder: new () => { decode(bytes: Uint8Array): string }
declare const TextEncoder: new () => { encode(value: string): Uint8Array }

/** Options for `binary` */
export interface BinaryOptions {
  /** The byte order of the namespace's types */
  readonly endian: Endian
}

/** The name of a member that a size comes from, if `length` names one */
export type RefName<L> = L extends string ? L : never

/** The types and combinators of the binary layout, from `binary({ endian })` */
export interface Binary {
  /** The byte order of this namespace's types */
  readonly endian: Endian
  readonly u8: Scalar<number>
  readonly i8: Scalar<number>
  readonly u16: Scalar<number>
  readonly i16: Scalar<number>
  readonly u32: Scalar<number>
  readonly i32: Scalar<number>
  readonly u64: Scalar<bigint>
  readonly i64: Scalar<bigint>
  readonly f16: Scalar<number>
  readonly f32: Scalar<number>
  readonly f64: Scalar<number>
  /** A byte that reads as `false` if 0 and `true` otherwise, and is written as 0 or 1 */
  readonly bool: Scalar<boolean>

  /**
   * A struct class: each member starts right after the one before it. Members are types of any
   * namespace, struct classes, and the members `bytes`, `array`, `as`, `optional`, and `constant`
   * make. A member whose size comes from an earlier member names it (`{ length: "count" }`); that
   * member is then read-only on views, and reads the value it had when the view was made.
   *
   * `new Type(buffer)` makes a view over a buffer or a region of one; `Type.alloc(values)` makes
   * one in a new buffer.
   *
   * @example
   *   const le = binary({ endian: "little" })
   *   class Packet extends le.struct({
   *     length: le.u16,
   *     id: le.u16,
   *     payload: le.bytes({ length: "length" }),
   *   }) {}
   *   const p = new Packet(buffer)
   *   const q = Packet.alloc({ length: 12, id: 7 })
   *
   * @throws {TypeError} If a member is not a type, a size comes from a member that is not an
   *   earlier scalar, a member that takes the rest of the struct is not last, or a member follows
   *   an optional one without being optional itself
   */
  struct<const M extends Members>(members: M & RefTargets<M>): StructOf<M>

  /**
   * Bytes, read as a `Uint8Array` over them: `length` of them, as many as an earlier member says
   * (by its name), or, without a length, the rest of the struct (only as the last member)
   */
  bytes<const L extends LengthSource = undefined>(options?: {
    readonly length?: L
  }): Member<Uint8Array, "readonly", RefName<NoInfer<L>>, Uint8Array>

  /**
   * An array of items of a fixed size: scalars, or structs of a fixed size. Reads as a
   * `ScalarArray` or a `StructArray` over its bytes.
   *
   * @param options `length`, the number of items: a number, the name of an earlier member, or
   *   nothing for as many as fit in the rest of the struct (only as the last member). `byteStride`,
   *   bytes from the start of one item to the start of the next, defaults to the item's size; each
   *   item takes `byteStride` bytes, the last one too.
   */
  array<const Of extends ArrayItemType, const L extends LengthSource = undefined>(
    of: Of,
    options?: { readonly length?: L; readonly byteStride?: number },
  ): Member<ArrayOf<Of>, "readonly", RefName<NoInfer<L>>, never>

  /**
   * A fence: a region that the struct sizes, such as `bytes({ length: 16 })`, read by `contents`, a
   * codec (`binary.cstring`) or a struct class of any layout. Contents shorter than the region
   * leave the rest of it alone when read, and zeroed when written by a codec.
   */
  as<R extends AnyMember, T>(
    region: R,
    contents: Codec<T>,
  ): Member<T, "writable", RefsOfMember<R>, T>
  as<R extends AnyMember, C extends AnyStructClass>(
    region: R,
    contents: C,
  ): Member<InstanceType<C>, "readonly", RefsOfMember<R>, AllocOf<C>>

  /**
   * A member that is there only if the space the struct is given covers it, as a field that a later
   * version of a format added. Decided when a view is made: it reads `undefined` if absent, and
   * setting it then throws a `RangeError`. Only members after one optional member can be optional;
   * `alloc` makes them all.
   */
  optional<X extends AnyMember>(
    member: X,
  ): Member<ValueOf<X> | undefined, AccessOf<X>, RefsOfMember<X>, AllocOf<X>>

  /**
   * A scalar whose value the format fixes, such as a magic number: read-only on views, written by
   * `alloc`, compared by `check(view, name)` and written by `update(view, name)`
   */
  constant<T>(type: ScalarType<T>, value: NoInfer<T>): Member<T, "readonly", never, never>

  /** A codec for a fence: UTF-8 text, the fence's zero bytes at the end left out */
  readonly utf8: Codec<string>
  /** A codec for a fence: UTF-8 text up to the first zero byte, or all of the fence if none */
  readonly cstring: Codec<string>
}

/** `binary` itself, which also holds the codecs, as `binary.utf8` and `binary.cstring` */
export interface BinaryFactory {
  /**
   * The types and combinators of the binary layout, with `endian` byte order
   *
   * @example
   *   const le = binary({ endian: "little" })
   *   const Point = le.struct({ x: le.f32, y: le.f32 })
   */
  (options: BinaryOptions): Binary
  /** UTF-8 text, the fence's zero bytes at the end left out */
  readonly utf8: Codec<string>
  /** UTF-8 text up to the first zero byte, or all of the fence if none */
  readonly cstring: Codec<string>
}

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

const utf8: Codec<string> = Object.freeze({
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

const cstring: Codec<string> = Object.freeze({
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
function scalar<T>(name: string, endian: Endian | undefined, type: ScalarType<T>): Scalar<T> {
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
      return registerMember(member, scalarPlan(self, checksum, "checksum"))
    },
  })
  return registerMember(self, scalarPlan(self, info, "scalar"))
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

function bytes(options: { readonly length?: LengthSource } = {}): AnyMember {
  const length = lengthSource(options.length, "length")
  const fixed = typeof length === "number" ? length : undefined
  const info: BytesInfo = Object.freeze({ kind: "bytes", length, ...sizes(fixed, fixed ?? 0) })
  const member = Object.freeze({ [layout]: info })
  return registerMember(member, bytesPlan(member, info))
}

function array(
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

function as(region: AnyMember, contents: AnyStructClass | Codec<unknown>): AnyMember {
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

function optional(of: AnyMember): AnyMember {
  const info = { kind: "optional", of, ...sizes(undefined, 0) } as OptionalInfo
  const member = { [layout]: info }
  const plan = optionalPlan(member, info)
  // An optional member may be absent, so it needs no space
  Object.assign(info, sizes(plan.fixedSize, 0))
  Object.freeze(info)
  return registerMember(Object.freeze(member), plan)
}

function constant(type: ScalarType<unknown>, value: unknown): AnyMember {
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
  return registerMember(member, scalarPlan(type, info, "constant"))
}

function namespace(endian: Endian): Binary {
  const little = endian === "little"
  return Object.freeze({
    endian,
    u8: scalar("u8", undefined, u8),
    i8: scalar("i8", undefined, i8),
    u16: scalar("u16", endian, little ? u16 : u16be),
    i16: scalar("i16", endian, little ? i16 : i16be),
    u32: scalar("u32", endian, little ? u32 : u32be),
    i32: scalar("i32", endian, little ? i32 : i32be),
    u64: scalar("u64", endian, little ? u64 : u64be),
    i64: scalar("i64", endian, little ? i64 : i64be),
    f16: scalar("f16", endian, little ? f16 : f16be),
    f32: scalar("f32", endian, little ? f32 : f32be),
    f64: scalar("f64", endian, little ? f64 : f64be),
    bool: scalar("bool", undefined, boolField),
    struct: (members: Members) => binaryStruct(members, "binary"),
    bytes,
    array,
    as,
    optional,
    constant,
    utf8,
    cstring,
  }) as unknown as Binary
}

const namespaces = new Map<Endian, Binary>()

/**
 * The types and combinators of the binary layout, with `endian` byte order. Each member of a struct
 * starts right after the one before it, with no padding and no alignment.
 */
export const binary: BinaryFactory = Object.freeze(
  Object.assign(
    function binary(options: BinaryOptions): Binary {
      const endian = options?.endian
      if (endian !== "little" && endian !== "big") {
        throw new TypeError('endian must be "little" or "big"')
      }
      let ns = namespaces.get(endian)
      if (ns === undefined) {
        ns = namespace(endian)
        namespaces.set(endian, ns)
      }
      return ns
    },
    { utf8, cstring },
  ),
)
