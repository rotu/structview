/**
 * @file What every type made by a combinator says about its layout (`T[layout]`), and the types
 *   TypeScript sees for struct classes, their members, and a struct's scope (`Scope`). The code
 *   that makes struct classes and their views is in struct.ts. See docs/design/combinators.md.
 */

import type { Struct } from "./core.ts"
import type { ArrayItemType, ArrayOf, ScalarArray, StructArray } from "./arrays.ts"
import type { ScalarType } from "./types.ts"

const layoutKey: unique symbol = Symbol("structview.layout")
/**
 * The key of a type's layout information. Every type made by a combinator has it: `Packet[layout]`
 * says what a `Packet` holds and where, and `le.u16[layout]` that a `u16` is 2 bytes. The object is
 * frozen: it describes the type, and changing the type's behavior takes a new type.
 */
export const layout: typeof layoutKey = layoutKey

// ---------------------------------------------------------------------------------------------
// Layout information: what `T[layout]` holds

/** What every type's layout information says */
export interface TypeInfoBase {
  /** Size in bytes, if every value of the type has the same size; otherwise `undefined` */
  readonly byteLength: number | undefined
  /** The least space the type needs, in bytes */
  readonly minByteLength: number
  /** Alignment in bytes. 1 for every type of the binary layout. */
  readonly alignment: number
}

/** A number, bigint, or boolean of a fixed size, such as `le.u16` */
export interface ScalarInfo extends TypeInfoBase {
  readonly kind: "scalar"
  /** The type's name, such as `"u16"` */
  readonly name: string
  /** Its byte order, or `undefined` for a single byte or a type that does not say */
  readonly endian: Endian | undefined
}

/**
 * A struct or a union: in a `"struct"`, each member follows the one before it unless it says where
 * it goes; in a `"union"`, every member starts at the start, as in C
 */
export interface StructInfo extends TypeInfoBase {
  readonly kind: "struct" | "union"
  /**
   * What made it: `"binary"` for `binary(...).struct` and `binary(...).union`; `"defineStruct"` for
   * a class from `defineStruct` (always kind `"struct"`), whose field factories place each field
   */
  readonly rules: "binary" | "defineStruct"
  /**
   * The members, in the order they were declared. A class from `defineStruct` lists the fields its
   * field factories describe; computed fields, such as `fromStruct` ones, are not members.
   */
  readonly members: readonly MemberInfo[]
}

/** A member of a struct */
export interface MemberInfo {
  readonly name: string
  /** The member's type: read its layout information with `layoutOf(type)` */
  readonly type: AnyMember
  /** Where the member starts in the struct, if that does not depend on the struct's bytes */
  readonly byteOffset: number | undefined
  /** Whether the struct's property for it is read-only */
  readonly readOnly: boolean
  /** Whether a size or a position reads this field */
  readonly setsLayout: boolean
  /** Its offset from the start of the struct, if it gives one with `d.abs` */
  readonly abs?: SizeInfo
  /** Where it ends, from the start of the struct, if it gives that with `d.abs({ end })` */
  readonly end?: SizeInfo
  /** Its offset from where it would otherwise start, if it gives one with `d.rel` */
  readonly rel?: SizeInfo
}

/**
 * A calc, `d.calc(inputs, fn)`, by what it reads: its function is opaque. `reads` lists the fields
 * it reads, in the end, through other calcs too.
 */
export interface CalcInfo {
  readonly kind: "calc"
  /**
   * The fields it reads, by their paths from the start of the outermost struct, and the positions
   * of members it reads
   */
  readonly reads: readonly (string | PositionInfo)[]
  /** Whether it reads the size of the space a struct is given, `d.space` */
  readonly readsSpace: boolean
}

/** Where a member starts (`d.offset`) or ends (`d.end`), from the start of its struct */
export interface PositionInfo {
  readonly kind: "offset" | "end"
  /** The member, by its path from the start of the outermost struct */
  readonly of: string
}

/**
 * Where a size or an offset comes from: a number; a field, by its path from the start of the
 * outermost struct (such as `"format.block_align"`); where a member is; or a calc
 */
export type SizeInfo = number | string | PositionInfo | CalcInfo

/** Bytes, read as a `Uint8Array` over them */
export interface BytesInfo extends TypeInfoBase {
  readonly kind: "bytes"
  /** Number of bytes, or `undefined` for the rest of the struct */
  readonly length: SizeInfo | undefined
}

/** An array of items of a fixed size */
export interface ArrayInfo extends Omit<TypeInfoBase, "byteLength"> {
  readonly kind: "array"
  /** The items' type */
  readonly of: ArrayItemType | AnyMember
  /** Number of items, if the array gives it */
  readonly length: SizeInfo | undefined
  /**
   * Size in bytes: a number if it is fixed, else where it comes from if the array gives it, else
   * `undefined`
   */
  readonly byteLength: SizeInfo | undefined
  /** Bytes from the start of one item to the start of the next */
  readonly byteStride: SizeInfo
}

/** A region the outer struct sizes, read by another convention: a struct or a codec */
export interface FenceInfo extends TypeInfoBase {
  readonly kind: "fence"
  /** The region, a type of the outer layout, which gives the fence its size */
  readonly region: AnyMember
  /** How its bytes are read */
  readonly contents: AnyStructClass | Codec<unknown>
  /** Whether a struct it holds may be shorter than the region (it views the region's start) */
  readonly prefix: boolean
}

/** A member that is there only if the space the struct is given covers it */
export interface OptionalInfo extends TypeInfoBase {
  readonly kind: "optional"
  readonly of: AnyMember
}

/** How a fence's bytes are read as a value, such as `binary.utf8` */
export interface CodecInfo {
  readonly kind: "codec"
  readonly name: string
}

/** What `T[layout]` holds, for any type */
export type TypeInfo = ScalarInfo | StructInfo | BytesInfo | ArrayInfo | FenceInfo | OptionalInfo

/** Byte order */
export type Endian = "little" | "big"

// ---------------------------------------------------------------------------------------------
// Types, for TypeScript

/** Only for TypeScript: what a member reads as, and what a struct makes of it */
declare const memberTypes: unique symbol

/**
 * What a member is to its struct: `"plain"`; `"static"`, a field read once, when a view is made,
 * which sizes and positions can read (`d.static`); `"sized"`, a member whose size a static field
 * gives directly, so that `alloc` can work the field out from the member's value; or `"fixed"`, a
 * field whose value follows from the format or from other fields (`d.const`, `d.expect`,
 * `d.checksum`), which `alloc` takes no value for
 */
export type MemberRole = "plain" | "static" | "sized" | "fixed"

/**
 * What a member reads as (`Value`), whether the struct's property for it is writable (`Access`),
 * what it is to its struct (`Role`), and what `alloc` takes for it (`Alloc`)
 */
export interface MemberTypes<
  Value,
  Access extends "readonly" | "writable",
  Role extends MemberRole,
  Alloc,
> {
  readonly value: Value
  readonly access: Access
  readonly role: Role
  readonly alloc: Alloc
}

/** A type that can be a member of a struct */
export interface Member<
  Value = unknown,
  Access extends "readonly" | "writable" = "readonly" | "writable",
  Role extends MemberRole = MemberRole,
  Alloc = unknown,
> {
  readonly [layout]: TypeInfo
  /** Only for TypeScript; never there */
  readonly [memberTypes]?: MemberTypes<Value, Access, Role, Alloc>
}

/** Only for TypeScript: what a calc that reads a value gets */
declare const inputTypes: unique symbol

/**
 * Something a calc can read: a field, another calc, a span, or `d.space`. `Layout` says whether a
 * size or a position can read it: only read-only fields, and calcs of them, can.
 */
export interface Input<T, Layout extends boolean> {
  /** Only for TypeScript; never there */
  readonly [inputTypes]: { readonly value: T; readonly layout: Layout }
}

/** A calc, `d.calc(inputs, fn)`: a value worked out from others when it is needed */
export type Calc<T, Layout extends boolean = boolean> = Input<T, Layout>

/**
 * What a size or an offset can be: a number, a field that sizes can read (`d.static(d.u8)`), or a
 * calc of such fields
 */
export type Value = number | Input<number, true>

/** What a calc can read: a number, a field, another calc, a span, or `d.space` */
export type CalcInput = number | Input<unknown, boolean>

/** The values a calc's function gets for its inputs */
export type InputValues<I extends readonly unknown[]> = {
  -readonly [K in keyof I]: I[K] extends number
    ? number
    : I[K] extends Input<infer T, any>
      ? T
      : never
}

/** Whether a size or a position can read a calc of these inputs */
export type LayoutReadable<I extends readonly unknown[]> = I[number] extends
  | number
  | Input<unknown, true>
  ? true
  : false

/** Only for TypeScript: tells a span from other inputs */
declare const spanBrand: unique symbol

/** Bytes of a struct, `d.span(from, to)`, for a checksum or a calc to read */
export interface Span extends Input<Uint8Array, false> {
  /** Only for TypeScript; never there */
  readonly [spanBrand]: true
}

/**
 * An end of a span: a position, from the struct's start, that the layout gives (a number, a
 * read-only field, `d.offset` or `d.end`, `d.space`, or a calc of them); or a member of the struct,
 * short for `d.offset(member)` as the start and `d.end(member)` as the end. A field as an end
 * stands for where it is, not its value: give a field's value as a position with a calc.
 */
export type SpanEnd = Value | AnyMember

/** A field a scope made with `d.u16()` and the like: read and written in place */
export type WritableField<T> = Member<T, "writable", "plain", T> & Input<T, false>
/** A field read once, when a view is made, which sizes and positions can read: `d.static(d.u16)` */
export type StaticField<T> = Member<T, "readonly", "static", T> & Input<T, true>
/** A field whose value follows from the format or from others: `d.const`, `d.expect`, `d.checksum` */
export type FixedField<T> = Member<T, "readonly", "fixed", never> & Input<T, true>

/** Only for TypeScript: a scope's scalar type */
declare const scalarBrand: unique symbol

/**
 * A scalar type of a scope, such as `d.u16`: `d.u16()` makes a field of it, and `d.static(d.u16)`,
 * `d.const(d.u16, value)`, and the like take it uncalled
 */
export interface ScalarMaker<T> {
  (): WritableField<T>
  /** Only for TypeScript; never there */
  readonly [scalarBrand]: Scalar<T>
}

/** A scalar type, as the scope's methods take one: `d.u16`, or a namespace's `le.u16` */
export type ScalarArg<T> = ScalarMaker<T> | ScalarType<T>

/** A scalar type of a namespace, such as `le.u16`: a member, and an item type for arrays */
export interface Scalar<T> extends Member<T, "writable", "plain", T>, ScalarType<T> {
  readonly [layout]: ScalarInfo
}

/** How a fence's bytes are read as a value and written from one, such as `binary.utf8` */
export interface Codec<T> {
  readonly [layout]?: CodecInfo
  /** The value of `bytes`, the fence's bytes */
  decode(bytes: Uint8Array): T
  /**
   * Write `value` to `bytes`, the fence's bytes
   *
   * @throws {RangeError} If it does not fit
   */
  encode(value: T, bytes: Uint8Array): void
  /** How many bytes `value` takes, for `alloc` to size a fence that takes the rest of a struct */
  byteLengthOf?(value: T): number
}

/** Where a struct class's view goes: a buffer, or a region of one, such as a `Uint8Array` */
export type StructSource =
  | ArrayBufferLike
  | {
      readonly buffer: ArrayBufferLike
      readonly byteOffset?: number
      readonly byteLength?: number
    }

/** A struct class made by a combinator, such as `le.struct({ ... })` */
export interface StructType<Instance extends object, Alloc> {
  /**
   * A view of a struct over `source`: a buffer, or a region of one such as a `Uint8Array`. Its
   * layout is resolved now, and fixed from then on. The struct must fill the source exactly: use
   * `prefix` to view the start of a longer one.
   *
   * @throws {RangeError} If the source is too short for the struct or longer than it, or a size or
   *   an offset read from it is not a non-negative integer
   */
  new (source: StructSource): Instance
  readonly prototype: Instance
  readonly [layout]: StructInfo
  /** Only for TypeScript; never there */
  readonly [memberTypes]?: MemberTypes<Instance, "readonly", "plain", Alloc>
  /**
   * A view of the struct at the start of `source`, which may hold more: the bytes past the struct
   * are not part of it, and `structByteLength(view)` is where they start. For records one after
   * another, and a struct followed by padding. Its class's constructor is not run.
   *
   * @throws {RangeError} If the source is too short for the struct, or a size or an offset read
   *   from it is not a non-negative integer
   */
  prefix<T>(this: new (source: StructSource) => T, source: StructSource): T
  /**
   * A struct in a new buffer of the size its layout needs, with every optional member present. The
   * fields a size or a position reads (static fields) are written, from `values`, and so are the
   * constants (`d.const`). Fields whose value follows from others (`d.expect`, `d.checksum`) are
   * not: `update(view)` writes them once the rest is filled in. `values` may also give the starting
   * value of any writable member, the bytes of a `bytes` member (which also give the value of a
   * static field that is its length, and the size of one that takes the rest of the struct), and
   * the values of a struct member.
   *
   * @throws {TypeError} If `values` lacks a static field a size or a position reads, or names a
   *   member that does not exist or takes no value
   */
  alloc<T>(this: new (source: StructSource) => T, ...values: AllocArguments<Alloc>): T
}

/** `alloc`'s arguments: `values`, optional when nothing in it is required */
export type AllocArguments<Alloc> = {} extends Alloc ? [values?: Alloc] : [values: Alloc]

/**
 * A struct class that is not from a combinator but can be a member: one from `defineStruct`, or
 * another `Struct` subclass with a static `BYTE_LENGTH`
 */
export type DefinedStructClass = (abstract new (...args: any[]) => Struct) &
  ({ readonly [layout]: StructInfo } | { readonly BYTE_LENGTH: number })

/** Any struct class that can be a member or a fence's contents */
export type AnyStructClass = StructType<object, unknown> | DefinedStructClass

/** Anything that can be a member of a struct */
export type AnyMember = Member<any, any, any, any> | DefinedStructClass | ScalarType<any>

/** Members of a struct, by name */
export type Members = { readonly [name: string]: AnyMember }

type PhantomOf<X> = typeof memberTypes extends keyof X
  ? NonNullable<X[typeof memberTypes]>
  : unknown

/** What a member reads as */
export type ValueOf<X> = X extends abstract new (...args: any[]) => infer I
  ? I
  : PhantomOf<X> extends MemberTypes<infer V, any, any, any>
    ? V
    : X extends ScalarType<infer V>
      ? V
      : never
/** Whether a struct's property for a member is writable */
export type AccessOf<X> =
  PhantomOf<X> extends MemberTypes<any, infer A, any, any>
    ? A
    : X extends abstract new (...args: any[]) => unknown
      ? "readonly"
      : "writable"
/** What a member is to its struct */
export type RoleOf<X> =
  PhantomOf<X> extends MemberTypes<any, any, infer R extends MemberRole, any> ? R : "plain"
/** What `alloc` takes for a member */
export type AllocOf<X> =
  PhantomOf<X> extends MemberTypes<any, any, any, infer A>
    ? A
    : X extends abstract new (...args: any[]) => infer I
      ? { readonly [K in keyof I as K extends string ? K : never]?: I[K] }
      : X extends ScalarType<infer V>
        ? V
        : never

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** The properties of a struct with members `M` */
export type StructFields<M> = Simplify<
  { readonly [K in keyof M as AccessOf<M[K]> extends "writable" ? never : K]: ValueOf<M[K]> } & {
    -readonly [K in keyof M as AccessOf<M[K]> extends "writable" ? K : never]: ValueOf<M[K]>
  }
>

/** A struct with members `M` */
export type StructInstance<M> = Struct & StructFields<M>

/** Whether `alloc` needs values for a member: a struct member whose own `alloc` does */
type NeedsAlloc<X> = [AllocOf<X>] extends [never]
  ? false
  : {} extends AllocOf<X>
    ? false
    : AllocOf<X> extends Iterable<unknown>
      ? false
      : AllocOf<X> extends object
        ? true
        : false

type KeysWithRole<M, R extends MemberRole> = {
  [K in keyof M]: RoleOf<M[K]> extends R ? K : never
}[keyof M]

type OtherKeys<M> = Exclude<keyof M, KeysWithRole<M, "static" | "fixed">>

type OtherValues<M> = {
  readonly [K in OtherKeys<M> as NeedsAlloc<M[K]> extends true ? K : never]: AllocOf<M[K]>
} & {
  readonly [
    K in OtherKeys<M> as NeedsAlloc<M[K]> extends true
      ? never
      : [AllocOf<M[K]>] extends [never]
        ? never
        : K
  ]?: AllocOf<M[K]>
}

type StaticValues<M> = { readonly [K in KeysWithRole<M, "static">]: ValueOf<M[K]> }

/** One of the members `K`, at least */
type OneOf<M, K extends keyof M> = {
  [P in K]: { readonly [Q in P]: AllocOf<M[Q]> }
}[K]

/**
 * The static fields: all of them, or any of them and a member whose size one of them gives, which
 * gives that field's value
 */
type StaticsOf<M> = [KeysWithRole<M, "sized">] extends [never]
  ? StaticValues<M>
  : StaticValues<M> | (Partial<StaticValues<M>> & OneOf<M, KeysWithRole<M, "sized">>)

/** What `alloc` takes for a struct with members `M` */
export type AllocValues<M> = Simplify<OtherValues<M> & StaticsOf<M>>

/** The struct class `struct(members)` makes */
export type StructOf<M> = StructType<StructInstance<M>, AllocValues<M>>

/**
 * A struct member a scope made, `d.struct(members)`: not a class, since its layout may depend on
 * fields outside it
 */
export type ScopeStruct<M> = Member<StructInstance<M>, "readonly", "plain", AllocValues<M>>

/** What an array's items can be: a scalar type, a struct class, or a struct a scope made */
export type ArrayItem = ArrayItemType | ScalarMaker<any> | Member<object, any, any, any>

/** The array an array member of items `Of` reads as */
export type ArrayOfItem<Of> =
  Of extends ScalarMaker<infer T>
    ? ScalarArray<T>
    : Of extends ArrayItemType
      ? ArrayOf<Of>
      : Of extends Member<infer I extends object, any, any, any>
        ? StructArray<I>
        : never

/** What `alloc` takes for one of an array's items */
export type ItemAllocOf<Of> = Of extends ScalarMaker<infer T> ? T : AllocOf<Of>

/** What `alloc` takes for an array: its items' values, such as an `Array` or a typed array */
export type ItemValues<T> = ArrayLike<T> & Iterable<T>

/** The member type of `d.array(of, options)`: `"sized"` if a static field gives its number of items */
export type ArrayMember<Of, O> = Member<
  ArrayOfItem<Of>,
  "readonly",
  O extends { readonly length: Member<any, any, "static", any> } ? "sized" : "plain",
  ItemValues<ItemAllocOf<Of>>
>

/** Options of an array member */
export interface ArrayOptions {
  /** Number of items */
  readonly length?: Value
  /** Size in bytes: a whole number of strides */
  readonly byteLength?: Value
  /** Bytes from the start of one item to the start of the next. Defaults to the item's size. */
  readonly byteStride?: Value
}

/** The member type of `bytes({ length })`: `"sized"` if a static field gives its length */
export type BytesMember<L> = Member<
  Uint8Array,
  "readonly",
  L extends Member<any, any, "static", any> ? "sized" : "plain",
  Uint8Array
>

/**
 * A struct's scope, the argument of the callback of `le.struct((d) => members)`. It makes members
 * whose identity the rest of the definition can use: fields that sizes and positions read, calcs,
 * constraints, and spans. A struct made with `d.struct` reads the fields of the scope around it.
 *
 * @example
 *   const le = binary({ endian: "little" })
 *   const Packet = le.struct((d) => {
 *     const length = d.static(d.u16)
 *     const payload = d.bytes({ length })
 *     return { length, id: d.u16(), payload, sum: d.checksum(d.u8, sum8, d.span(length, payload)) }
 *   })
 */
export interface Scope {
  /** A field of this type, `d.u8()`; and the type, for `d.static(d.u8)` and the like */
  readonly u8: ScalarMaker<number>
  readonly i8: ScalarMaker<number>
  readonly u16: ScalarMaker<number>
  readonly i16: ScalarMaker<number>
  readonly u32: ScalarMaker<number>
  readonly i32: ScalarMaker<number>
  readonly u64: ScalarMaker<bigint>
  readonly i64: ScalarMaker<bigint>
  readonly f16: ScalarMaker<number>
  readonly f32: ScalarMaker<number>
  readonly f64: ScalarMaker<number>
  readonly bool: ScalarMaker<boolean>

  /**
   * A static field: read once, when a view is made, and read-only. Sizes and positions read static
   * fields; `alloc` needs their values, unless it gets them from a member they give the size of.
   */
  static<T>(type: ScalarArg<T>): StaticField<T>
  /**
   * A field whose value the format fixes, such as a magic number: read-only, written by `alloc`,
   * compared by `check` and written by `update`
   */
  const<T>(type: ScalarArg<T>, value: NoInfer<T>): FixedField<T>
  /**
   * A field whose value follows from others: read-only, compared by `check` and written by `update`
   * once the rest is filled in
   *
   * @param value A number, a field, or a calc, which may read any field of the struct
   */
  expect<T>(type: ScalarArg<T>, value: NoInfer<T> | Input<NoInfer<T>, boolean>): FixedField<T>
  /**
   * A checksum: `d.expect(type, d.calc([span], algorithm))`
   *
   * @param span The bytes it covers, `d.span(from, to)`
   */
  checksum<T>(
    type: ScalarArg<T>,
    algorithm: (bytes: Uint8Array) => NoInfer<T>,
    span: Span,
  ): FixedField<T>
  /**
   * A value worked out by `fn` from the values of `inputs`: numbers, fields, other calcs, spans,
   * and `d.space`. A size or a position can read it if it reads only read-only fields.
   */
  calc<const I extends readonly CalcInput[], R>(
    inputs: I,
    fn: (...values: InputValues<I>) => R,
  ): Calc<R, LayoutReadable<I>>
  /**
   * Bytes of the struct, from `from` to `to`: positions from the struct's start that the layout
   * gives, worked out when the span is read. A member stands for where it starts, as `from`, and
   * where it ends, as `to`.
   */
  span(from: SpanEnd, to: SpanEnd): Span
  /**
   * Where a member of this struct starts, from the struct's start: for sizes, offsets, and calcs of
   * members placed after it, and for constraints
   */
  offset(member: AnyMember): Calc<number, true>
  /** Where a member of this struct ends, from the struct's start (see `offset`) */
  end(member: AnyMember): Calc<number, true>
  /** The size of the space the struct is given, for calcs. A struct that reads it is that long. */
  readonly space: Calc<number, true>
  /**
   * Set the struct's size: its members must fit, bytes past them are not read, a member that takes
   * the rest takes the rest of the struct, and an optional member is there if the size covers it
   */
  byteLength(value: Value): void
  /**
   * Place `member` at `offset` bytes from the struct's start, or with `{ end }`, ending there (its
   * size must not depend on its own bytes). The next member follows it.
   */
  abs<T>(offset: Value | { readonly end: Value }, member: ScalarMaker<T>): WritableField<T>
  abs<X extends AnyMember>(offset: Value | { readonly end: Value }, member: X): X
  /**
   * Place `member` `offset` bytes after where it would otherwise start: where the member before it
   * ends, or 0 in a union. The next member follows it.
   */
  rel<T>(offset: Value, member: ScalarMaker<T>): WritableField<T>
  rel<X extends AnyMember>(offset: Value, member: X): X
  /**
   * Bytes, read as a `Uint8Array` over them: `length` of them, or, without a length, the rest of
   * the struct (only as the last member)
   */
  bytes<const L extends Value | undefined = undefined>(options?: {
    readonly length?: L
  }): BytesMember<L>
  /**
   * An array of items of the same size: scalars, or structs whose size does not depend on their own
   * bytes. Its size is `length` items, or `byteLength` bytes, or, with neither, the rest of the
   * struct (only as the last member).
   */
  array<const Of extends ArrayItem, const O extends ArrayOptions = {}>(
    of: Of,
    options?: O,
  ): ArrayMember<Of, O>
  /**
   * A fence: a region that the struct sizes, such as `d.bytes({ length })`, read by `contents`, a
   * codec (`binary.utf8`) or a struct class of any layout. A struct must fill the region, unless
   * `prefix` is given.
   */
  as<T>(region: AnyMember, contents: Codec<T>): Member<T, "writable", "plain", T>
  as<C extends AnyStructClass>(
    region: AnyMember,
    contents: C,
    options?: { readonly prefix?: boolean },
  ): Member<InstanceType<C>, "readonly", "plain", AllocOf<C>>
  /**
   * A member that is there only if the struct's space, or its size, covers it. It reads `undefined`
   * if absent, and setting it then throws a `RangeError`.
   */
  optional<X extends AnyMember>(
    member: X,
  ): Member<ValueOf<X> | undefined, AccessOf<X>, "plain", AllocOf<X>>
  /** A struct member, with a scope of its own if given a callback. Not a class. */
  struct<const M extends Members>(members: M | ((d: Scope) => M)): ScopeStruct<M>
  /** A union member: a struct whose members all start at its start, and have fixed sizes */
  union<const M extends Members>(members: M | ((d: Scope) => M)): ScopeStruct<M>
}

/** What `check` finds */
export interface CheckResult<T> {
  /** The field's value */
  readonly actual: T
  /** What it should be: the constant, or the value its expectation works out */
  readonly expected: T
  /** Whether the two are the same */
  readonly ok: boolean
}
