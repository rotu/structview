/**
 * @file What every type made by a combinator says about its layout (`T[layout]`), and the types
 *   TypeScript sees for layouts, their members, their views (`View<L>`), and a struct's scope
 *   (`Scope`). The code that plans layouts and makes their views is in struct.ts. See
 *   docs/design/combinators.md.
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
  /**
   * The params of a struct from `obj`, by name, and where each comes from: `{ kind: "param" }` for
   * one it takes where it is used (`d.param()`), a field's path, or `{ kind: "space" }` for its
   * space. Empty for other structs.
   */
  readonly params: { readonly [name: string]: SizeInfo }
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
  readonly reads: readonly (string | PositionInfo | ParamInfo)[]
  /** Whether it reads the size of the space a struct is given, `d.space` */
  readonly readsSpace: boolean
}

/** The size of the space a struct is given, `d.space` */
export interface SpaceInfo {
  readonly kind: "space"
  /** The struct, by its path from the start of the outermost struct: `""` for that one */
  readonly of: string
}

/** A param a struct takes where it is used, `d.param()`, by its name in the definition's params */
export interface ParamInfo {
  readonly kind: "param"
  readonly name: string
}

/** Where a member starts (`d.offset`) or ends (`d.end`), from the start of its struct */
export interface PositionInfo {
  readonly kind: "offset" | "end"
  /** The member, by its path from the start of the outermost struct */
  readonly of: string
}

/**
 * Where a size or an offset comes from: a number; a field, by its path from the start of the
 * outermost struct (such as `"format.block_align"`); where a member is; `d.space`; a param; or a
 * calc
 */
export type SizeInfo = number | string | PositionInfo | SpaceInfo | ParamInfo | CalcInfo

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
  readonly of: AnyMember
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
  readonly contents: AnyStruct | Codec<unknown>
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
 * which sizes and positions can read (`d.static`); or `"fixed"`, a field whose value follows from
 * the format or from other fields (`d.const`, `d.expect`, `d.checksum`)
 */
export type MemberRole = "plain" | "static" | "fixed"

/**
 * What a member reads as (`Value`), whether the struct's property for it is writable (`Access`),
 * what it is to its struct (`Role`), and the params `alloc` takes for it, under its name
 * (`Params`)
 */
export interface MemberTypes<
  Value,
  Access extends "readonly" | "writable",
  Role extends MemberRole,
  Params,
> {
  readonly value: Value
  readonly access: Access
  readonly role: Role
  readonly params: Params
}

/** A type that can be a member of a struct */
export interface Member<
  Value = unknown,
  Access extends "readonly" | "writable" = "readonly" | "writable",
  Role extends MemberRole = MemberRole,
  Params = unknown,
> {
  readonly [layout]: TypeInfo
  /** Only for TypeScript; never there */
  readonly [memberTypes]?: MemberTypes<Value, Access, Role, Params>
  /** Only for TypeScript: tells it from a class from `defineStruct`, which has a layout too */
  readonly prototype?: never
}

/** No params */
export type NoParams = {}

/** Only for TypeScript: what a calc that reads a value gets */
declare const inputTypes: unique symbol

/**
 * Something a calc can read: a field, another calc, a span, a param, or `d.space`. `Layout` says
 * whether a size or a position can read it: only read-only fields, params, and calcs of them, can.
 */
export interface Input<T, Layout extends boolean> {
  /** Only for TypeScript; never there */
  readonly [inputTypes]: { readonly value: T; readonly layout: Layout }
}

/** A calc, `d.calc(inputs, fn)`: a value worked out from others when it is needed */
export type Calc<T, Layout extends boolean = boolean> = Input<T, Layout>

/**
 * What a size or an offset can be: a number, a field that sizes can read (`d.static(d.u8)`), a
 * param, or a calc of them
 */
export type Value = number | Input<number, true>

/** Only for TypeScript: tells a param from other inputs */
declare const paramBrand: unique symbol

/** A value a struct takes from where it is used, `d.param()`: a number */
export interface Param extends Input<number, true> {
  /** Only for TypeScript; never there */
  readonly [paramBrand]: true
}

/** Only for TypeScript: tells `d.space` from other inputs */
declare const spaceBrand: unique symbol

/** The size of the space a struct is given, `d.space` */
export interface Space extends Input<number, true> {
  /** Only for TypeScript; never there */
  readonly [spaceBrand]: true
}

/** What a calc can read: a number, a field, another calc, a span, a param, or `d.space` */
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

/** Bytes of a struct, `d.span(d.offset(from), d.end(to))`, for a checksum or a calc to read */
export interface Span extends Input<Uint8Array, false> {
  /** Only for TypeScript; never there */
  readonly [spanBrand]: true
}

/** A field a scope made with `d.u16()` and the like: read and written in place */
export type WritableField<T> = Member<T, "writable", "plain", NoParams> & Input<T, false>
/** A field read once, when a view is made, which sizes and positions can read: `d.static(d.u16)` */
export type StaticField<T> = Member<T, "readonly", "static", NoParams> & Input<T, true>
/** A field whose value follows from the format or from others: `d.const`, `d.expect`, `d.checksum` */
export type FixedField<T> = Member<T, "readonly", "fixed", NoParams> & Input<T, true>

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
export interface Scalar<T> extends Member<T, "writable", "plain", NoParams>, ScalarType<T> {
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
}

/** Where a view goes: a buffer, or a region of one, such as a `Uint8Array` */
export type StructSource =
  | ArrayBufferLike
  | {
      readonly buffer: ArrayBufferLike
      readonly byteOffset?: number
      readonly byteLength?: number
    }

/** Only for TypeScript: the params that making a struct takes */
declare const structTypes: unique symbol

/**
 * A struct's layout, made by a combinator such as `le.struct({ ... })`: which members it has, and
 * where each goes. It is a plain, frozen value, not a class: it says nothing about how its bytes
 * are accessed. Functions take it for that: `view` and `viewPrefix` for a live view over bytes,
 * `alloc` for a view of a new struct, `decode` for its values copied out, and `measure` for how
 * many bytes it takes. As a member of another struct, it is a type like any other.
 *
 * `Instance` is what a view of it reads as (`View<L>`); `Alloc` the params `alloc` takes; `Read`
 * the params a view takes, those from where it is used; and as a member, `alloc` takes `AsMember`
 * under the member's name: its fields among its params, and its members' (those it takes where it
 * is used are bound with `d.bind`, and its place gives its space). `Open` is whether it lists its
 * space, `d.space`, in its params: then its size comes from where it is, not from its bytes.
 */
export interface StructLayout<
  Instance extends object = object,
  Alloc = any,
  Read = any,
  AsMember = any,
  Open extends boolean = boolean,
> extends Member<Instance, "readonly", "plain", AsMember> {
  readonly [layout]: StructInfo
  /** Only for TypeScript; never there */
  readonly [structTypes]?: { readonly alloc: Alloc; readonly read: Read; readonly open: Open }
}

/** An array's layout, made by `le.array(...)`: `view` takes one, for bytes that are all items */
export type ArrayLayout = Member<ScalarArray<any> | StructArray<any>, "readonly", "plain", NoParams>

/**
 * What a view of a layout reads as: live, over the bytes. Reading a member reads the bytes, and
 * setting one writes them. The members that set the layout, and those whose value the format fixes,
 * are read-only.
 *
 * @example
 *   const Point = le.struct({ x: le.f32, y: le.f32 })
 *   type Point = View<typeof Point>
 *   function norm(p: Point): number {
 *     return Math.hypot(p.x, p.y)
 *   }
 */
export type View<L> = ValueOf<L>

/**
 * What `decode` gives for a layout: the same members as `View`, copied out of the bytes. Structs
 * are plain objects, arrays are JavaScript arrays, and bytes are a `Uint8Array` of their own.
 */
export type Plain<L> = PlainValue<ValueOf<L>>

type PlainValue<V> = V extends
  | string
  | number
  | bigint
  | boolean
  | symbol
  | null
  | undefined
  | ArrayBufferView
  ? V
  : V extends ScalarArray<infer T>
    ? T[]
    : V extends StructArray<infer Item>
      ? PlainValue<Item>[]
      : V extends Struct
        ? {
            -readonly [
              K in keyof V as K extends keyof Struct
                ? never
                : V[K] extends (...args: never[]) => unknown
                  ? never
                  : K
            ]: PlainValue<V[K]>
          }
        : V

/** The params a view of a layout takes, those from where it is used (`d.param()`), by name */
export type ViewParams<L> = L extends { readonly [structTypes]?: { readonly read: infer R } }
  ? R
  : NoParams

/** The params `alloc` takes for a layout, by name */
export type AllocParams<L> = L extends { readonly [structTypes]?: { readonly alloc: infer A } }
  ? A
  : NoParams

/** A struct's params as arguments: none, if it takes none */
export type ParamArguments<P> = [keyof P] extends [never]
  ? [params?: { readonly [name: string]: never }]
  : [params: P]

/**
 * A struct class, not a layout from a combinator, that can be a member: one from `defineStruct`, or
 * another `Struct` subclass with a static `BYTE_LENGTH`
 */
export type DefinedStructClass = (abstract new (...args: any[]) => Struct) &
  ({ readonly [layout]: StructInfo } | { readonly BYTE_LENGTH: number })

/** Any struct that can be a member or a fence's contents: a layout, or a class of its own */
export type AnyStruct = StructLayout | DefinedStructClass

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
/** The params `alloc` takes for a member, under its name */
export type ParamsOf<X> = PhantomOf<X> extends MemberTypes<any, any, any, infer P> ? P : NoParams

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** The properties of a struct with members `M` */
export type StructFields<M> = Simplify<
  { readonly [K in keyof M as AccessOf<M[K]> extends "writable" ? never : K]: ValueOf<M[K]> } & {
    -readonly [K in keyof M as AccessOf<M[K]> extends "writable" ? K : never]: ValueOf<M[K]>
  }
>

/** A struct with members `M` */
export type StructInstance<M> = Struct & StructFields<M>

/** The params of the members of a struct with members `M`, each under the member's name */
export type MemberParams<M> = {
  readonly [K in keyof M as {} extends ParamsOf<M[K]> ? never : K]: ParamsOf<M[K]>
}

/** The layout `struct(members)` makes */
export type StructOf<M> = StructLayout<
  StructInstance<M>,
  Simplify<MemberParams<M>>,
  NoParams,
  Simplify<MemberParams<M>>,
  false
>

/** What an obj's function returns: its fields, and its params and its size, if it has them */
export interface ObjDefinition {
  /** Its members, in order */
  readonly fields: Members
  /**
   * The values its layout reads from outside its bytes, and the fields its layout reads, by name:
   * `d.param()`, read-only fields, and its space, `d.space`
   */
  readonly params?: { readonly [name: string]: Param | Space | ReadOnlyField }
  /** Its size: its members must fit, and bytes past them are not read */
  readonly byteLength?: Value
}

/**
 * What the function of a struct in a scope returns, `d.obj`: its fields, the fields in it that it
 * lists as params, and its size. Its place gives its space, and the outermost obj lists
 * `d.param()`.
 */
export interface ScopeObjDefinition {
  readonly fields: Members
  readonly params?: { readonly [name: string]: ReadOnlyField }
  readonly byteLength?: Value
}

/** A read-only field that can be a param: a static field, or `d.expect` */
type ReadOnlyField = Member<any, "readonly", "static" | "fixed", any> & Input<unknown, true>

type ParamsIn<D> = D extends { readonly params: infer P } ? P : NoParams

/** The value of a param */
type ParamValue<X> = X extends Input<infer T, any> ? T : never

/** Whether an obj's params list its space */
type ListsSpace<P> = [Extract<P[keyof P], Space>] extends [never] ? false : true

/** What a view of an obj takes: its params from where it is used */
type ReadParams<P> = {
  readonly [K in keyof P as P[K] extends Param ? K : never]: ParamValue<P[K]>
}

/** What `alloc` takes for an obj as a member: its fields among its params, and its members' */
type FieldParams<P> = {
  readonly [K in keyof P as P[K] extends Param | Space ? never : K]: ParamValue<P[K]>
}

/** What `alloc` takes for an obj: every param, and its members' */
type AllParams<P> = { readonly [K in keyof P]: ParamValue<P[K]> }

/** The layout `obj(fn)` makes, from `D`, the definition `fn` returns */
export type ObjOf<D extends ObjDefinition> = StructLayout<
  StructInstance<D["fields"]>,
  Simplify<AllParams<ParamsIn<D>> & MemberParams<D["fields"]>>,
  Simplify<ReadParams<ParamsIn<D>>>,
  Simplify<FieldParams<ParamsIn<D>> & MemberParams<D["fields"]>>,
  ListsSpace<ParamsIn<D>>
>

/** A struct member a scope made with its own scope, `d.obj(fn)`, from `D`, what `fn` returns */
export type ScopeObj<D extends ScopeObjDefinition> = Member<
  StructInstance<D["fields"]>,
  "readonly",
  "plain",
  Simplify<FieldParams<ParamsIn<D>> & MemberParams<D["fields"]>>
>

/**
 * A struct member a scope made, `d.struct(members)`: not a layout of its own, since it may depend
 * on fields outside it
 */
export type ScopeStruct<M> = Member<
  StructInstance<M>,
  "readonly",
  "plain",
  Simplify<MemberParams<M>>
>

/** A layout bound to its params from where it is used, `d.bind(Type, params)` */
export type BoundStruct<L> = Member<ValueOf<L>, "readonly", "plain", ParamsOf<L>>

/** What `d.bind` takes for a layout: a value for each param it takes where it is used */
export type BindParams<L> = { readonly [K in keyof ViewParams<L>]: Value }

/** What an array's items can be: a scalar type, a struct's layout or class, or a scope's struct */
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

/** The member type of `d.array(of, options)`: its items take no params from `alloc` */
export type ArrayMember<Of> = Member<ArrayOfItem<Of>, "readonly", "plain", NoParams>

/** Options of an array member */
export interface ArrayOptions {
  /** Number of items */
  readonly length?: Value
  /** Size in bytes: a whole number of strides */
  readonly byteLength?: Value
  /** Bytes from the start of one item to the start of the next. Defaults to the item's size. */
  readonly byteStride?: Value
}

/** The member type of `d.bytes(options)` */
export type BytesMember = Member<Uint8Array, "readonly", "plain", NoParams>

/**
 * A struct's scope, the argument of the function of `le.obj((d) => definition)`. It makes members
 * whose identity the rest of the definition can use: fields that sizes and positions read, params,
 * calcs, constraints, and spans. A struct made with `d.struct` or `d.obj` reads the fields and
 * params of the scope around it.
 *
 * @example
 *   const le = binary({ endian: "little" })
 *   const Packet = le.obj((d) => {
 *     const length = d.static(d.u16)
 *     const payload = d.bytes({ length })
 *     return {
 *       params: { length },
 *       fields: {
 *         length,
 *         id: d.u16(),
 *         payload,
 *         sum: d.checksum(d.u8, sum8, d.span(d.offset(length), d.end(payload))),
 *       },
 *     }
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
   * fields, and the outermost obj lists each one they read in its params, which `alloc` takes.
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
   * @param span The bytes it covers, `d.span(d.offset(from), d.end(to))`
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
   * gives (a number, a read-only field, `d.offset(member)` or `d.end(member)`, `d.space`, or a calc
   * of them), worked out when the span is read
   */
  span(from: Value, to: Value): Span
  /**
   * Where a member of this struct starts, from the struct's start: for sizes, offsets, and calcs of
   * members placed after it, and for constraints
   */
  offset(member: AnyMember): Calc<number, true>
  /** Where a member of this struct ends, from the struct's start (see `offset`) */
  end(member: AnyMember): Calc<number, true>
  /**
   * The size of the space the struct is given, for calcs. A struct that reads it is that long. The
   * outermost obj's space is a param it can list; a struct in it has the space its place gives it.
   */
  readonly space: Space
  /**
   * A value the struct takes from where it is used: from a view's params, `alloc`'s, or `d.bind`
   * where a layout is placed in another. The outermost obj lists it in its params.
   */
  param(): Param
  /**
   * A struct's layout, given its params from where it is used (`d.param()`): a member, or an
   * array's items. Each is a value of this scope, worked out when the layout is.
   */
  bind<L extends StructLayout>(type: L, params: BindParams<L>): BoundStruct<L>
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
  bytes(options?: { readonly length?: Value }): BytesMember
  /**
   * An array of items of the same size: scalars, or structs whose size does not depend on their own
   * bytes. Its size is `length` items, or `byteLength` bytes, or, with neither, the rest of the
   * struct (only as the last member).
   */
  array<const Of extends ArrayItem>(of: Of, options?: ArrayOptions): ArrayMember<Of>
  /**
   * A fence: a region that the struct sizes, such as `d.bytes({ length })`, read by `contents`, a
   * codec (`binary.utf8`) or a struct of any layout. A struct must fill the region, unless `prefix`
   * is given.
   */
  as<T>(region: AnyMember, contents: Codec<T>): Member<T, "writable", "plain", NoParams>
  as<C extends AnyStruct>(
    region: AnyMember,
    contents: C,
    options?: { readonly prefix?: boolean },
  ): Member<ValueOf<C>, "readonly", "plain", ParamsOf<C>>
  /**
   * A member that is there only if the struct's space, or its size, covers it. It reads `undefined`
   * if absent, and setting it then throws a `RangeError`.
   */
  optional<X extends AnyMember>(
    member: X,
  ): Member<ValueOf<X> | undefined, AccessOf<X>, "plain", ParamsOf<X>>
  /** A struct member of these members, which may read this scope's fields. Not a layout of its own. */
  struct<const M extends Members>(members: M): ScopeStruct<M>
  /** A union member: a struct whose members all start at its start, and have fixed sizes */
  union<const M extends Members>(members: M): ScopeStruct<M>
  /**
   * A struct member with a scope of its own, for its own `d.space`, size, and fields: `fn` returns
   * its `fields`; its `params`, fields in it that a layout value reads, which `alloc` takes under
   * the member's name (the outermost obj may list them instead); and its `byteLength`, if it sets
   * one. Not a layout of its own.
   */
  obj<const D extends ScopeObjDefinition>(fn: (d: Scope) => D): ScopeObj<D>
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
