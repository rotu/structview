/**
 * @file `binary({ endian })`: the binary layout, in which each member of a struct starts right
 *   after the one before it, with no padding and no alignment. Its types (`u16`, `f32`, ...) take
 *   the namespace's byte order.
 */

import type { ArrayItemType, ArrayOf } from "./arrays.ts"
import {
  structClass,
  type AccessOf,
  type AllocOf,
  type AnyMember,
  type AnyStructClass,
  type Codec,
  type Endian,
  type LengthSource,
  type Member,
  type Members,
  type RefTargets,
  type RefsOfMember,
  type Scalar,
  type StructOf,
  type ValueOf,
} from "./layout.ts"
import { array, as, bytes, constant, cstring, optional, scalar, utf8 } from "./members.ts"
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
   * A union class, as in C: every member starts at the start of the union, so they all view the
   * same bytes, and the union is as long as its longest member. Members are as for `struct`; a size
   * may come from any other member.
   *
   * @example
   *   const le = binary({ endian: "little" })
   *   const Word = le.union({ value: le.u32, bytes: le.array(le.u8, { length: 4 }) })
   *   const w = Word.alloc({ value: 0x01020304 })
   *   w.bytes.item(0) // 4
   *
   * @throws {TypeError} As `struct` does, and for a checksum member, which would cover itself
   */
  union<const M extends Members>(members: M & RefTargets<M>): StructOf<M>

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
    struct: (members: Members) => structClass(members, "struct"),
    union: (members: Members) => structClass(members, "union"),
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
