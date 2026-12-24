/**
 * @file `binary({ endian })`: the binary layout, in which each member of a struct starts right
 *   after the one before it, with no padding and no alignment, unless it says where it goes. Its
 *   types (`u16`, `f32`, ...) take the namespace's byte order.
 */

import type { ArrayItemType } from "./arrays.ts"
import {
  type AccessOf,
  type AnyMember,
  type AnyStruct,
  type ArrayMember,
  type Codec,
  type Endian,
  type Member,
  type Members,
  type NoParams,
  type ObjDefinition,
  type ObjOf,
  type ParamsOf,
  type Scalar,
  type Scope,
  type StructLayout,
  type StructOf,
  type ValueOf,
} from "./layout.ts"
import { cstring, scalar, utf8 } from "./members.ts"
import { array, as, bytes, optional, scalarNames, structLayout, type ScalarSet } from "./struct.ts"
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

/** Options for `binary` */
export interface BinaryOptions {
  /** The byte order of the namespace's types */
  readonly endian: Endian
}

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
   * The layout of a struct of these members: each starts right after the one before it. Members are
   * types of any namespace, layouts, classes from `defineStruct`, and the members a namespace
   * makes. A struct whose members depend on each other, or whose layout depends on its space, is an
   * `obj`.
   *
   * It is a value, not a class: `view(Type, buffer)` makes a view over a buffer or a region of one,
   * which the struct must fill; `viewPrefix(Type, buffer)` views the start of one; `alloc(Type)`
   * makes one in a new buffer.
   *
   * @example
   *   const le = binary({ endian: "little" })
   *   const Point = le.struct({ x: le.f32, y: le.f32 })
   *   const p = alloc(Point)
   *   p.x = 1.5
   *
   * @throws {TypeError} If a member is not a type, or the struct's layout depends on its space
   */
  struct<const M extends Members>(members: M): StructOf<M>

  /**
   * The layout of a struct whose members can depend on each other: `fn` gets the struct's scope,
   * `d`, which makes members the rest of the definition can read (static fields that sizes and
   * positions read, params, calcs, constraints, spans, and where members are: see `Scope`), and
   * returns the definition: its `fields`, in order; its `params`, the values its layout reads that
   * do not come from what came before (every field a size or a position reads, each `d.param()`,
   * and its space if its layout depends on it), by name; and its `byteLength`, if it sets one.
   *
   * A view takes the params it takes where it is used (`d.param()`); the others it reads from its
   * bytes. `alloc` takes every param, and makes a struct of the layout they give.
   *
   * @example
   *   const le = binary({ endian: "little" })
   *   const Packet = le.obj((d) => {
   *     const length = d.static(d.u16)
   *     return {
   *       params: { length },
   *       fields: { length, id: d.u16(), payload: d.bytes({ length }) },
   *     }
   *   })
   *   const p = view(Packet, buffer)
   *   const q = alloc(Packet, { length: 12 })
   *
   * @throws {TypeError} If a member is not a type, a member is placed twice, a size or an offset
   *   reads a field that is writable, placed after it, or not in params, a member that takes the
   *   rest of the struct is not last, or a member follows an optional one without being optional
   */
  obj<const D extends ObjDefinition>(fn: (d: Scope) => D): ObjOf<D>

  /**
   * The layout of a union, as in C: every member starts at the start of the union, so they all view
   * the same bytes, and the union is as long as its longest member. Every member has a fixed size.
   *
   * @example
   *   const le = binary({ endian: "little" })
   *   const Word = le.union({ value: le.u32, bytes: le.array(le.u8, { length: 4 }) })
   *   const w = alloc(Word)
   *   w.value = 0x01020304
   *   w.bytes.item(0) // 4
   *
   * @throws {TypeError} As `struct` does, and for a member without a fixed size
   */
  union<const M extends Members>(members: M): StructOf<M>

  /**
   * Bytes, read as a `Uint8Array` over them: `length` of them, or, without a length, the rest of
   * the struct (only as the last member). A scope's `d.bytes` takes a length from a field.
   */
  bytes(options?: { readonly length?: number }): Member<Uint8Array, "readonly", "plain", NoParams>

  /**
   * An array of items of a fixed size: scalars, or structs of a fixed size. Reads as a
   * `ScalarArray` or a `StructArray` over its bytes. A scope's `d.array` takes sizes from fields.
   * `view` takes an array too, for bytes that are all items: `view(le.array(Point), buffer)`.
   *
   * @param options `length`, the number of items, or `byteLength`, the size in bytes, or neither
   *   for as many as fit in the rest of the struct (only as the last member). `byteStride`, bytes
   *   from the start of one item to the start of the next, defaults to the item's size.
   */
  array<const Of extends ArrayItemType | StructLayout>(
    of: Of,
    options?: {
      readonly length?: number
      readonly byteLength?: number
      readonly byteStride?: number
    },
  ): ArrayMember<Of>

  /**
   * A fence: a region that the struct sizes, such as `bytes({ length: 16 })`, read by `contents`, a
   * codec (`binary.cstring`) or a struct of any layout. A codec's text shorter than the region
   * leaves the rest zeroed when written. A struct must fill the region, unless `prefix`.
   */
  as<T>(region: AnyMember, contents: Codec<T>): Member<T, "writable", "plain", NoParams>
  as<C extends AnyStruct>(
    region: AnyMember,
    contents: C,
    options?: { readonly prefix?: boolean },
  ): Member<ValueOf<C>, "readonly", "plain", ParamsOf<C>>

  /**
   * A member that is there only if the space the struct is given covers it, as a field that a later
   * version of a format added. Decided when a view is made: it reads `undefined` if absent, and
   * setting it then throws a `RangeError`. Only members after one optional member can be optional.
   * A struct with one depends on its space, so it is an `obj` that lists it in its params.
   */
  optional<X extends AnyMember>(
    member: X,
  ): Member<ValueOf<X> | undefined, AccessOf<X>, "plain", ParamsOf<X>>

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
  const scalars: Record<string, Scalar<unknown>> = {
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
  }
  for (const name of scalarNames) if (!(name in scalars)) throw new Error(`No scalar ${name}`)
  const set: ScalarSet = scalars
  return Object.freeze({
    endian,
    ...scalars,
    struct: (members: unknown) => structLayout(members, false, set, false),
    union: (members: unknown) => structLayout(members, true, set, false),
    obj: (fn: unknown) => structLayout(fn, false, set, true),
    bytes,
    array,
    as,
    optional: (member: unknown) => optional(member),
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
