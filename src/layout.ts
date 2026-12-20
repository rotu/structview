/**
 * @file The core of struct types made from combinators, such as `binary({ endian: "little" })
 *   .struct({ ... })`: what every type says about its layout (`T[layout]`), how a struct class
 *   resolves its layout when a view is made, `alloc`, and `check` and `update` for constants and
 *   checksums. See docs/design/combinators.md. Making a view has three stages: resolve the layout
 *   (read the fields that sizes come from, and work out where every member is), check that the
 *   bytes cover it, and return the view. The layout is then fixed: fields that sizes come from are
 *   read-only, and read the value they had when the view was made.
 */

import { Struct } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
  STATE as importedSTATE,
  byteLengthOf as importedByteLengthOf,
  checkInteger,
  viewMaker,
  type StructInternals,
  type ViewMaker,
} from "./internals.ts"
import { defineArray, type ArrayItemType } from "./arrays.ts"
import type { ScalarType } from "./types.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const LENGTH: typeof importedLENGTH = importedLENGTH
const STATE: typeof importedSTATE = importedSTATE
const byteLengthOf = importedByteLengthOf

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
 * A struct or a union: `"struct"` places each member right after the one before it, `"union"`
 * places every member at its start, as C does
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
  /** The member's type: read its layout information with `type[layout]` */
  readonly type: AnyMember
  /** Where the member starts in the struct, if that does not depend on the struct's bytes */
  readonly byteOffset: number | undefined
  /** Whether the struct's property for it is read-only */
  readonly readOnly: boolean
  /** Whether the size of another member comes from this one */
  readonly setsLayout: boolean
}

/**
 * Where a size comes from: a number, the name of an earlier member of the same struct, or
 * `undefined` for the rest of the space the struct is given
 */
export type LengthSource = number | string | undefined

/** Bytes, read as a `Uint8Array` over them */
export interface BytesInfo extends TypeInfoBase {
  readonly kind: "bytes"
  /** Number of bytes */
  readonly length: LengthSource
}

/** An array of items of a fixed size */
export interface ArrayInfo extends TypeInfoBase {
  readonly kind: "array"
  readonly of: ArrayItemType
  /** Number of items */
  readonly length: LengthSource
  /** Bytes from the start of one item to the start of the next */
  readonly byteStride: number
}

/** A region the outer struct sizes, read by another convention: a struct or a codec */
export interface FenceInfo extends TypeInfoBase {
  readonly kind: "fence"
  /** The region, a type of the outer layout, which gives the fence its size */
  readonly region: AnyMember
  /** How its bytes are read */
  readonly contents: AnyStructClass | Codec<unknown>
}

/** A member that is there only if the space the struct is given covers it */
export interface OptionalInfo extends TypeInfoBase {
  readonly kind: "optional"
  readonly of: AnyMember
}

/** A scalar whose value is fixed by the format, such as a magic number */
export interface ConstantInfo extends TypeInfoBase {
  readonly kind: "constant"
  readonly of: ScalarType<unknown>
  /** The value the format calls for, which `alloc` writes and `check` compares with */
  readonly value: unknown
}

/** A scalar that holds a checksum of other members */
export interface ChecksumInfo extends TypeInfoBase {
  readonly kind: "checksum"
  readonly of: ScalarType<unknown>
  /** Works out the checksum of the bytes it covers */
  readonly algorithm: (bytes: Uint8Array) => unknown
  /** The first member it covers */
  readonly from: string | undefined
  /** The last member it covers */
  readonly to: string | undefined
}

/** How a fence's bytes are read as a value, such as `binary.utf8` */
export interface CodecInfo {
  readonly kind: "codec"
  readonly name: string
}

/** What `T[layout]` holds, for any type */
export type TypeInfo =
  | ScalarInfo
  | StructInfo
  | BytesInfo
  | ArrayInfo
  | FenceInfo
  | OptionalInfo
  | ConstantInfo
  | ChecksumInfo

/** Byte order */
export type Endian = "little" | "big"

// ---------------------------------------------------------------------------------------------
// Types, for TypeScript

/** Only for TypeScript: what a member reads as, and what a struct makes of it */
declare const memberTypes: unique symbol

/**
 * What a member reads as (`Value`), whether the struct's property for it is writable (`Access`),
 * which members its size comes from (`Refs`), and what `alloc` takes for it (`Alloc`)
 */
export interface MemberTypes<Value, Access extends "readonly" | "writable", Refs, Alloc> {
  readonly value: Value
  readonly access: Access
  readonly refs: Refs
  readonly alloc: Alloc
}

/** A type that can be a member of a struct */
export interface Member<
  Value = unknown,
  Access extends "readonly" | "writable" = "readonly" | "writable",
  Refs extends string = string,
  Alloc = unknown,
> {
  readonly [layout]: TypeInfo
  /** Only for TypeScript; never there */
  readonly [memberTypes]?: MemberTypes<Value, Access, Refs, Alloc>
}

/** A scalar type of a namespace, such as `le.u16`: a member, and an item type for arrays */
export interface Scalar<T> extends Member<T, "writable", never, T>, ScalarType<T> {
  readonly [layout]: ScalarInfo
  /**
   * A member of this type that holds a checksum of other members. Nothing checks or updates it on
   * its own: call `check(view, name)` to compare it with the checksum of the bytes it covers, and
   * `update(view, name)` to write that checksum.
   *
   * @param algorithm Works out the checksum of the bytes it covers
   * @param span The members it covers, by name: from `from` (default: the first member) to `to`
   *   (default: the member just before the checksum), both included
   */
  check(
    algorithm: (bytes: Uint8Array) => T,
    span?: { readonly from?: string; readonly to?: string },
  ): Member<T, "writable", never, T>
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
   * layout is resolved now, and fixed from then on. Bytes past what the layout needs are ignored,
   * and not part of the view.
   *
   * @throws {RangeError} If the bytes are too short for the layout, or a length read from them is
   *   not a non-negative integer
   */
  new (source: StructSource): Instance
  readonly prototype: Instance
  readonly [layout]: StructInfo
  /** Only for TypeScript; never there */
  readonly [memberTypes]?: MemberTypes<Instance, "readonly", never, Alloc>
  /**
   * A struct in a new buffer of the size its layout needs, with every optional member present.
   * Constants are written, and so are the fields that sizes come from, which `values` must give.
   * `values` may also give the starting value of any writable member, the bytes of a `bytes` member
   * (which also give the size of one that takes the rest of the struct), and the values of a struct
   * member.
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
export type AccessOf<X> =
  PhantomOf<X> extends MemberTypes<any, infer A, any, any>
    ? A
    : X extends abstract new (...args: any[]) => unknown
      ? "readonly"
      : "writable"
export type RefsOfMember<X> =
  PhantomOf<X> extends MemberTypes<any, any, infer R extends string, any> ? R : never
export type AllocOf<X> =
  PhantomOf<X> extends MemberTypes<any, any, any, infer A>
    ? A
    : X extends abstract new (...args: any[]) => infer I
      ? { readonly [K in keyof I as K extends string ? K : never]?: I[K] }
      : X extends ScalarType<infer V>
        ? V
        : never

/** The names of the members that other members' sizes come from */
export type RefsOf<M> = { [K in keyof M]: RefsOfMember<M[K]> }[keyof M]

/** The members a reference names must be there, and read as numbers */
export type RefTargets<M> = {
  readonly [K in RefsOf<M> & string]: Member<number | bigint> | ScalarType<number | bigint>
}

type Simplify<T> = { [K in keyof T]: T[K] } & {}

type IsReadonly<M, K extends keyof M> =
  K extends RefsOf<M> ? true : AccessOf<M[K]> extends "writable" ? false : true

/** The properties of a struct with members `M` */
export type StructFields<M> = Simplify<
  { readonly [K in keyof M as IsReadonly<M, K> extends true ? K : never]: ValueOf<M[K]> } & {
    -readonly [K in keyof M as IsReadonly<M, K> extends true ? never : K]: ValueOf<M[K]>
  }
>

/** A struct with members `M` */
export type StructInstance<M> = Struct & StructFields<M>

/** Whether `alloc` needs values for a member: a struct member whose own `alloc` does */
type NeedsAlloc<X> = [AllocOf<X>] extends [never]
  ? false
  : {} extends AllocOf<X>
    ? false
    : AllocOf<X> extends Uint8Array
      ? false
      : AllocOf<X> extends object
        ? true
        : false

/** What `alloc` takes for a struct with members `M` */
export type AllocValues<M> = Simplify<
  { readonly [K in RefsOf<M> & keyof M]: ValueOf<M[K]> } & {
    readonly [
      K in keyof M as K extends RefsOf<M> ? never : NeedsAlloc<M[K]> extends true ? K : never
    ]: AllocOf<M[K]>
  } & {
    readonly [
      K in keyof M as K extends RefsOf<M>
        ? never
        : NeedsAlloc<M[K]> extends true
          ? never
          : [AllocOf<M[K]>] extends [never]
            ? never
            : K
    ]?: AllocOf<M[K]>
  }
>

/** The struct class `struct(members)` makes */
export type StructOf<M> = StructType<StructInstance<M>, AllocValues<M>>

// ---------------------------------------------------------------------------------------------
// Plans: what the core works out about each type when it is defined

/** How a member's size is found when a view is made */
type SizeRule =
  /** Always `fixedSize` */
  | "fixed"
  /** The value of another member, times `scale` */
  | "ref"
  /** All the space left */
  | "rest"
  /** A struct that resolves its own layout */
  | "self"

export interface MemberPlan {
  readonly kind: "scalar" | "struct" | "bytes" | "array" | "fence" | "constant" | "checksum"
  /** The type, for the struct's layout information */
  readonly type: AnyMember
  readonly rule: SizeRule
  readonly fixedSize: number | undefined
  readonly minSize: number
  /** Whether it takes the rest of the space */
  readonly greedy: boolean
  readonly optional: boolean
  /** The member its size comes from, for rule "ref" */
  readonly ref: string | undefined
  /** Bytes per unit of the referenced value, for rule "ref" */
  readonly scale: number
  /** Scalars, constants, and checksums */
  readonly scalar: ScalarType<unknown> | undefined
  /** Constants: the value */
  readonly constant: unknown
  /** Checksums */
  readonly checksum: ChecksumInfo | undefined
  /** Struct members, and fences holding a struct */
  readonly struct: StructPlan | undefined
  /** Fences holding a codec */
  readonly codec: Codec<unknown> | undefined
  /** Arrays */
  readonly arrayMaker: ViewMaker<unknown> | undefined
}

interface StructPlan {
  readonly info: StructInfo
  /**
   * `"view"`: a class from a combinator, which resolves its layout when a view is made. `"legacy"`:
   * a class from `defineStruct`, or any struct class with a static `BYTE_LENGTH`, whose fields read
   * their positions themselves.
   */
  readonly mode: "view" | "legacy"
  /** Whether each member follows the one before (a struct) or all start at 0 (a union) */
  readonly sequential: boolean
  readonly members: readonly MemberEntry[]
  /** The order to resolve members in: each after the members its position and size come from */
  readonly order: readonly number[]
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly greedy: boolean
  readonly Maker: ViewMaker<StructInternals>
}

interface MemberEntry {
  readonly name: string
  readonly index: number
  readonly plan: MemberPlan
  /** Where it starts, if that does not depend on the bytes */
  readonly constOffset: number | undefined
  /** The index of the member its size comes from, or -1 */
  readonly refIndex: number
  /** Whether another member's size comes from this one */
  readonly isRef: boolean
  /** For a checksum: the members it covers */
  readonly span: readonly [number, number] | undefined
}

/** What a view of a struct whose layout depends on its bytes worked out when it was made */
interface ViewState {
  /** Where each member starts, from the start of the struct */
  readonly offsets: number[]
  /** Each member's size, or -1 if it is an optional member that is absent */
  readonly sizes: number[]
  /** Per member: the value of a field that sets the layout, or a struct member's view */
  readonly slots: unknown[]
}

type View = StructInternals & { [STATE]: ViewState }

/** Plans of struct classes, by the class that made them and by its prototype */
const structPlans = new WeakMap<object, StructPlan>()
/** Plans of struct classes as members, by class, each making instances of that class */
const classPlans = new WeakMap<object, StructPlan>()
/** Plans of other member types, by type */
const memberPlans = new WeakMap<object, MemberPlan>()

/** The plan registered for a struct class, or for a class it extends */
function structPlanOf(type: unknown): StructPlan | undefined {
  for (let t = type; typeof t === "function"; t = Object.getPrototypeOf(t)) {
    const plan = structPlans.get(t)
    if (plan) return plan
  }
  return undefined
}

/** The plan of the struct class a view is an instance of */
function viewPlanOf(view: unknown): StructPlan | undefined {
  if (typeof view !== "object" || view === null) return undefined
  for (let p = Object.getPrototypeOf(view) as object | null; p; p = Object.getPrototypeOf(p)) {
    const plan = structPlans.get(p)
    if (plan) return plan
  }
  return undefined
}

function isStructClass(type: unknown): boolean {
  return typeof type === "function" && type.prototype instanceof Struct
}

function isScalarType(type: unknown): type is ScalarType<unknown> {
  return (
    (typeof type === "object" || typeof type === "function") &&
    type !== null &&
    typeof Reflect.get(type, "decode") === "function" &&
    typeof Reflect.get(type, "encode") === "function" &&
    typeof Reflect.get(type, "BYTE_LENGTH") === "number"
  )
}

/** A class's static `BYTE_LENGTH`, if it declares one */
function staticByteLength(type: object): number | undefined {
  const size = Reflect.get(type, "BYTE_LENGTH") as unknown
  if (size === undefined) return undefined
  return checkInteger(size, "BYTE_LENGTH", 0)
}

/**
 * The plan of a struct class as a member or a fence's contents: its own views are instances of it
 * (a subclass's too). A class from `defineStruct` or with a static `BYTE_LENGTH` has the size
 * `BYTE_LENGTH` says, if it says one.
 */
function structClassPlan(type: unknown, what: string): StructPlan {
  const known = classPlans.get(type as object)
  if (known) return known
  const base = structPlanOf(type)
  let plan: StructPlan
  if (base?.mode === "view") {
    plan = { ...base, Maker: viewMaker<StructInternals>(type as { readonly prototype: unknown }) }
  } else if (isStructClass(type)) {
    const declared = staticByteLength(type as object)
    if (base === undefined && declared === undefined) {
      throw new TypeError(
        `${what} must be a struct class from a combinator or defineStruct, or one with a static BYTE_LENGTH`,
      )
    }
    const fixedSize = declared ?? base!.fixedSize
    plan = {
      info: legacyInfo(type as object),
      mode: "legacy",
      sequential: true,
      members: base?.members ?? [],
      order: base?.order ?? [],
      fixedSize,
      minSize: fixedSize ?? base!.minSize,
      greedy: fixedSize === undefined,
      Maker: viewMaker<StructInternals>(type as { readonly prototype: unknown }),
    }
  } else {
    throw new TypeError(`${what} must be a struct class`)
  }
  classPlans.set(type as object, plan)
  return plan
}

/**
 * The size of a struct class as a member, if it has a fixed one
 *
 * @throws {TypeError} If it is not a struct class a struct can hold
 */
export function structClassSize(type: unknown): number | undefined {
  return structClassPlan(type, "A struct field's class").fixedSize
}

/** Layout information of each class from `defineStruct` or with a static `BYTE_LENGTH` */
const legacyInfos = new WeakMap<object, StructInfo>()

/**
 * The layout information of a class from `defineStruct`, or of another struct class with a static
 * `BYTE_LENGTH`: its registered information, with the size `BYTE_LENGTH` gives if it declares one
 */
function legacyInfo(type: object): StructInfo {
  let info = legacyInfos.get(type)
  if (info === undefined) {
    const base = structPlanOf(type)?.info
    const declared = staticByteLength(type)
    const byteLength = declared ?? base?.byteLength
    info = Object.freeze({
      kind: "struct",
      rules: "defineStruct",
      members: base?.members ?? Object.freeze([]),
      byteLength,
      minByteLength: byteLength ?? base?.minByteLength ?? 0,
      alignment: 1,
    })
    legacyInfos.set(type, info)
  }
  return info
}

/** Information about a scalar type that has none of its own, such as `u16` from fields.ts */
function scalarInfo(type: ScalarType<unknown>): ScalarInfo {
  const name = Reflect.get(type, "name")
  return Object.freeze({
    kind: "scalar",
    name: typeof name === "string" ? name : "",
    endian: undefined,
    byteLength: type.BYTE_LENGTH,
    minByteLength: type.BYTE_LENGTH,
    alignment: 1,
  })
}

/**
 * The layout information of any type that can be a member: `type[layout]` where it has one, and for
 * a scalar type with none of its own (such as `u16` from the field factories, or one of your own),
 * its size and name. A struct class from `defineStruct` gives the size its static `BYTE_LENGTH`
 * says, if it declares one.
 *
 * @example
 *   for (const member of Packet[layout].members) {
 *     console.log(member.name, member.byteOffset, layoutOf(member.type).byteLength)
 *   }
 *
 * @throws {TypeError} If `type` cannot be a member
 */
export function layoutOf(type: AnyMember): TypeInfo {
  if (isStructClass(type)) return structClassPlan(type, "The type").info
  const own = Reflect.get(type, layout) as TypeInfo | undefined
  if (own !== undefined) return own
  if (isScalarType(type)) return scalarInfo(type)
  throw new TypeError("Expected a type, such as le.u16, le.bytes(...), or a struct class")
}

/** The plan of any type that can be a member */
export function memberPlan(type: unknown, name: string): MemberPlan {
  if (typeof type !== "object" && typeof type !== "function") throwNotAMember(name)
  if (type === null) throwNotAMember(name)
  const known = memberPlans.get(type)
  if (known) return known
  if (isStructClass(type)) {
    return structMemberPlan(type as AnyMember, structClassPlan(type, `Member ${name}`))
  }
  // A scalar type of another kind, such as `u16` from fields.ts or one of the caller's own
  if (isScalarType(type)) {
    const plan = scalarPlan(type, "scalar")
    memberPlans.set(type, plan)
    return plan
  }
  throwNotAMember(name)
}

function throwNotAMember(name: string): never {
  throw new TypeError(
    `Member ${name} must be a type, such as le.u16, le.bytes(...), or a struct class`,
  )
}

/** Register the plan of a member type, as a combinator makes it */
export function registerMember<T extends object>(type: T, plan: MemberPlan): T {
  memberPlans.set(type, plan)
  return type
}

const defaults = {
  rule: "fixed",
  greedy: false,
  optional: false,
  ref: undefined,
  scale: 1,
  scalar: undefined,
  constant: undefined,
  checksum: undefined,
  struct: undefined,
  codec: undefined,
  arrayMaker: undefined,
} as const

/** The plan of a scalar, constant, or checksum member */
export function scalarPlan(
  type: ScalarType<unknown>,
  kind: "scalar" | "constant" | "checksum",
  extra: {
    readonly type?: AnyMember
    readonly constant?: unknown
    readonly checksum?: ChecksumInfo
  } = {},
): MemberPlan {
  return {
    ...defaults,
    kind,
    type: extra.type ?? (type as AnyMember),
    fixedSize: type.BYTE_LENGTH,
    minSize: type.BYTE_LENGTH,
    scalar: type,
    constant: extra.constant,
    checksum: extra.checksum,
  }
}

function structMemberPlan(type: AnyMember, struct: StructPlan): MemberPlan {
  const variable = struct.fixedSize === undefined
  return {
    ...defaults,
    kind: "struct",
    type,
    // A class from defineStruct does not resolve a layout: one of no fixed size takes the rest
    rule: variable ? (struct.mode === "view" ? "self" : "rest") : "fixed",
    fixedSize: struct.fixedSize,
    minSize: struct.minSize,
    greedy: struct.greedy,
    struct,
  }
}

/** The size rule of something sized by a `LengthSource` of `scale` bytes per unit */
function sizedBy(
  length: LengthSource,
  scale: number,
): Pick<MemberPlan, "rule" | "fixedSize" | "minSize" | "greedy" | "ref" | "scale"> {
  if (typeof length === "number") {
    return {
      rule: "fixed",
      fixedSize: length * scale,
      minSize: length * scale,
      greedy: false,
      ref: undefined,
      scale,
    }
  }
  if (typeof length === "string") {
    return { rule: "ref", fixedSize: undefined, minSize: 0, greedy: false, ref: length, scale }
  }
  return { rule: "rest", fixedSize: undefined, minSize: 0, greedy: true, ref: undefined, scale }
}

/** The plan of a `bytes` member */
export function bytesPlan(type: AnyMember, info: BytesInfo): MemberPlan {
  return { ...defaults, kind: "bytes", type, ...sizedBy(info.length, 1) }
}

/**
 * The size of an array item: a scalar type, or a struct class of a fixed size
 *
 * @throws {TypeError} If `of` is neither, or a struct whose size depends on its bytes
 */
export function itemSize(of: unknown): number {
  if (isStructClass(of)) {
    const plan = structClassPlan(of, "An array's item type")
    if (plan.fixedSize === undefined) {
      throw new TypeError(
        "An array's items must have a fixed size; this struct's depends on its bytes",
      )
    }
    return plan.fixedSize
  }
  if (isScalarType(of)) return checkInteger(of.BYTE_LENGTH, "BYTE_LENGTH", 1)
  throw new TypeError("An array's item type must be a scalar type or a struct class")
}

/** The array classes of `array` members, by item type and stride */
const arrayClasses = new WeakMap<object, Map<number, ViewMaker<unknown>>>()

/** The plan of an `array` member */
export function arrayPlan(type: AnyMember, info: ArrayInfo): MemberPlan {
  let byStride = arrayClasses.get(info.of)
  if (byStride === undefined) {
    byStride = new Map()
    arrayClasses.set(info.of, byStride)
  }
  let arrayMaker = byStride.get(info.byteStride)
  if (arrayMaker === undefined) {
    // An array class with no fixed length: its length is its byte length over the stride
    const ArrayClass = defineArray({ of: info.of, byteStride: info.byteStride } as never)
    arrayMaker = viewMaker<unknown>(ArrayClass as { readonly prototype: unknown })
    byStride.set(info.byteStride, arrayMaker)
  }
  return {
    ...defaults,
    kind: "array",
    type,
    arrayMaker,
    ...sizedBy(info.length, info.byteStride),
  }
}

/** The plan of a fence: sized by `region`, read by `contents` */
export function fencePlan(type: AnyMember, info: FenceInfo): MemberPlan {
  const region = memberPlan(info.region, "region")
  if (region.rule === "self" || region.optional) {
    throw new TypeError("A fence's region must be a type of a size its struct gives, such as bytes")
  }
  const isCodec = typeof info.contents === "object"
  const struct = isCodec ? undefined : structClassPlan(info.contents, "A fence's contents")
  if (struct?.fixedSize !== undefined && region.fixedSize !== undefined) {
    if (struct.fixedSize > region.fixedSize) {
      throw new RangeError(
        `A struct of ${struct.fixedSize} bytes does not fit in a fence of ${region.fixedSize}`,
      )
    }
  }
  return {
    ...defaults,
    kind: "fence",
    type,
    rule: region.rule,
    fixedSize: region.fixedSize,
    minSize: Math.max(region.minSize, struct?.minSize ?? 0),
    greedy: region.greedy,
    ref: region.ref,
    scale: region.scale,
    struct,
    codec: isCodec ? (info.contents as Codec<unknown>) : undefined,
  }
}

/** The plan of an optional member */
export function optionalPlan(type: AnyMember, info: OptionalInfo): MemberPlan {
  const inner = memberPlan(info.of, "of optional")
  if (inner.optional) throw new TypeError("A member is optional or not: optional(optional(...))")
  if (inner.greedy) {
    throw new TypeError(
      "An optional member must not take the rest of the space: a rest member that is absent is empty",
    )
  }
  return { ...inner, type, optional: true }
}

// ---------------------------------------------------------------------------------------------
// Struct and union layouts

interface StructLayout {
  readonly entries: readonly MemberEntry[]
  readonly order: readonly number[]
  readonly infos: readonly MemberInfo[]
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly greedy: boolean
}

/**
 * Work out the layout of a struct or union from its members, as far as it does not depend on its
 * bytes
 *
 * @param sequential `true` for a struct, each member right after the one before; `false` for a
 *   union, every member at its start
 */
function planStruct(members: Members, sequential: boolean): StructLayout {
  if (typeof members !== "object" || members === null) {
    throw new TypeError("Expected an object of members, such as { length: le.u16 }")
  }
  const names = Object.keys(members)
  // JavaScript lists integer-like keys first, whatever order they were written in
  const indexLike = names.find((name) => /^(?:0|[1-9]\d*)$/.test(name))
  if (indexLike !== undefined) {
    throw new TypeError(
      `Member ${indexLike} has a name like an array index, whose place in the object is not where it was written`,
    )
  }
  const plans = names.map((name) => memberPlan(members[name], name))

  // The members other members' sizes come from: in a struct an earlier one, in a union any other
  const refTargets = new Set<number>()
  const refIndex = plans.map((plan, i) => {
    if (plan.ref === undefined) return -1
    const t = names.indexOf(plan.ref)
    if (t < 0 || t === i || (sequential && t > i)) {
      throw new TypeError(
        `The size of ${names[i]} comes from ${plan.ref}, which must be ${sequential ? "an earlier" : "another"} member`,
      )
    }
    if (plans[t]!.kind !== "scalar" || plans[t]!.optional) {
      throw new TypeError(
        `The size of ${names[i]} comes from ${plan.ref}, which must be a scalar member, not optional`,
      )
    }
    refTargets.add(t)
    return t
  })
  // Resolve each member after the one its size comes from
  const order: number[] = []
  for (let i = 0; i < names.length; i++) {
    if (refIndex[i]! >= 0 && !order.includes(refIndex[i]!)) order.push(refIndex[i]!)
    if (!order.includes(i)) order.push(i)
  }

  const entries: MemberEntry[] = []
  const infos: MemberInfo[] = []
  let running: number | undefined = 0
  let fixedSize: number | undefined = 0
  let minSize = 0
  let firstOptional: string | undefined
  for (const [i, name] of names.entries()) {
    const plan = plans[i]!
    let constOffset: number | undefined
    if (sequential) {
      if (plan.greedy && i !== names.length - 1) {
        throw new TypeError(
          `${name} takes the rest of the space it is given, so it must be the last member`,
        )
      }
      if (plan.optional) {
        firstOptional ??= name
      } else if (firstOptional !== undefined) {
        throw new TypeError(
          `${name} follows the optional member ${firstOptional}, so it must be optional too`,
        )
      }
      constOffset = running
      if (!plan.optional) minSize += plan.minSize
      // Members after one whose size depends on the bytes start where the bytes say
      if (running !== undefined) {
        running = plan.fixedSize === undefined ? undefined : running + plan.fixedSize
      }
      if (fixedSize !== undefined) {
        fixedSize =
          plan.fixedSize === undefined || plan.optional ? undefined : fixedSize + plan.fixedSize
      }
    } else {
      if (plan.kind === "checksum") {
        throw new TypeError(
          `The checksum ${name} would cover itself: in a union, every member overlaps it`,
        )
      }
      constOffset = 0
      if (!plan.optional) minSize = Math.max(minSize, plan.minSize)
      if (fixedSize !== undefined) {
        fixedSize =
          plan.fixedSize === undefined || plan.optional
            ? undefined
            : Math.max(fixedSize, plan.fixedSize)
      }
    }
    const isRef = refTargets.has(i)
    entries.push({
      name,
      index: i,
      plan,
      constOffset,
      refIndex: refIndex[i]!,
      isRef,
      span: checksumSpan(plan, i, names, plans),
    })
    infos.push(
      Object.freeze({
        name,
        type: plan.type,
        byteOffset: constOffset,
        readOnly: isRef || !isWritable(plan),
        setsLayout: isRef,
      }),
    )
  }
  const greedy = sequential
    ? plans.length > 0 && (plans.at(-1)!.greedy || plans.at(-1)!.optional)
    : plans.some((plan) => plan.greedy || plan.optional)
  return { entries, order, infos, fixedSize, minSize, greedy }
}

/** The members a checksum in a struct covers, by index */
function checksumSpan(
  plan: MemberPlan,
  index: number,
  names: readonly string[],
  plans: readonly MemberPlan[],
): readonly [number, number] | undefined {
  const info = plan.checksum
  if (info === undefined) return undefined
  const name = names[index]
  const from = info.from === undefined ? 0 : names.indexOf(info.from)
  const to = info.to === undefined ? index - 1 : names.indexOf(info.to)
  if (from < 0 || to < 0) {
    throw new TypeError(
      `The checksum ${name} must cover members: give it { from, to }, the names of members`,
    )
  }
  if (from > to || (from <= index && index <= to)) {
    throw new TypeError(
      `The checksum ${name} must cover members from one to another, not including itself`,
    )
  }
  for (let i = from; i <= to; i++) {
    if (plans[i]!.optional) {
      throw new TypeError(`The checksum ${name} cannot cover the optional member ${names[i]}`)
    }
  }
  return [from, to]
}

function isWritable(plan: MemberPlan): boolean {
  switch (plan.kind) {
    case "scalar":
    case "checksum":
      return true
    case "fence":
      return plan.codec !== undefined
    default:
      return false
  }
}

// ---------------------------------------------------------------------------------------------
// Struct classes

/**
 * A struct class with `members`: for `"struct"`, each member right after the one before it; for
 * `"union"`, every member at its start
 */
export function structClass(members: Members, kind: "struct" | "union"): StructOf<Members> {
  const sequential = kind === "struct"
  const shape = planStruct(members, sequential)
  const info: StructInfo = Object.freeze({
    kind,
    rules: "binary",
    members: Object.freeze(shape.infos),
    byteLength: shape.fixedSize,
    minByteLength: shape.minSize,
    alignment: 1,
  })

  // The class. Its constructor resolves the layout; views made inside the library skip it.
  let plan: StructPlan
  const StructClass = class extends Struct {
    constructor(source: StructSource) {
      super(regionOf(source))
      const self = this as unknown as View
      const resolved = resolve(plan, self[DATAVIEW], self[OFFSET], byteLengthOf(self))
      self[LENGTH] = resolved.length
      if (resolved.state !== undefined) self[STATE] = resolved.state
    }

    static override alloc(...args: unknown[]): never {
      const values = (args[0] ?? {}) as Values
      const size = allocate(plan, values, undefined, 0)
      const buffer = new ArrayBuffer(size)
      allocate(plan, values, new DataView(buffer), 0)
      const view = new (this as unknown as new (source: StructSource) => object)(buffer)
      assign(plan, view, values)
      return view as never
    }
  }
  plan = {
    info,
    mode: "view",
    sequential,
    members: shape.entries,
    order: shape.order,
    fixedSize: shape.fixedSize,
    minSize: shape.minSize,
    greedy: shape.greedy,
    Maker: viewMaker<StructInternals>(StructClass),
  }
  for (const entry of shape.entries) {
    Object.defineProperty(StructClass.prototype, entry.name, {
      ...descriptorOf(entry),
      enumerable: true,
      configurable: true,
    })
  }
  Object.defineProperty(StructClass, layout, { value: info })
  structPlans.set(StructClass, plan)
  structPlans.set(StructClass.prototype, plan)
  return StructClass as unknown as StructOf<Members>
}

/** A field of a class from `defineStruct`, as its field factory describes it */
export interface LegacyField {
  readonly name: string
  readonly byteOffset: number
  readonly type: AnyMember
  /** Whether the class's property for it is read-only */
  readonly readOnly: boolean
}

/**
 * Register the layout of a class from `defineStruct`: where each field is, as its field factory
 * describes it. The class keeps its own constructor and accessors, and its fields keep reading
 * their positions and sizes from the bytes each time; this gives it layout information
 * (`Class[layout]`), and lets it be a member of a struct from a combinator.
 */
export function registerLegacyStruct(
  type: abstract new (...args: never[]) => Struct,
  fields: readonly LegacyField[],
): void {
  const plans = fields.map((field) => memberPlan(field.type, field.name))
  const sizeSources = new Set(plans.map((plan) => plan.ref))
  let fixedSize: number | undefined = 0
  let minSize = 0
  for (const [i, field] of fields.entries()) {
    const plan = plans[i]!
    minSize = Math.max(minSize, field.byteOffset + plan.minSize)
    fixedSize =
      fixedSize === undefined || plan.fixedSize === undefined
        ? undefined
        : Math.max(fixedSize, field.byteOffset + plan.fixedSize)
  }
  const info: StructInfo = Object.freeze({
    kind: "struct",
    rules: "defineStruct",
    members: Object.freeze(
      fields.map((field) =>
        Object.freeze({
          name: field.name,
          type: field.type,
          byteOffset: field.byteOffset,
          readOnly: field.readOnly,
          setsLayout: sizeSources.has(field.name),
        }),
      ),
    ),
    byteLength: fixedSize,
    minByteLength: minSize,
    alignment: 1,
  })
  const plan: StructPlan = {
    info,
    mode: "legacy",
    sequential: true,
    members: [],
    order: [],
    fixedSize,
    minSize,
    greedy: fixedSize === undefined,
    Maker: viewMaker<StructInternals>(type),
  }
  structPlans.set(type, plan)
  structPlans.set(type.prototype, plan)
  // A getter, so that a subclass's static BYTE_LENGTH sets its size
  Object.defineProperty(type, layout, {
    get(this: object) {
      return legacyInfo(this)
    },
  })
}

/** The `{ buffer, byteOffset, byteLength }` of a struct's source, for the `Struct` constructor */
function regionOf(source: StructSource): {
  readonly buffer: ArrayBufferLike
  readonly byteOffset?: number
  readonly byteLength?: number
} {
  if (typeof source !== "object" || source === null) {
    throw new TypeError("Expected a buffer, or a region of one such as a Uint8Array")
  }
  return "buffer" in source ? source : { buffer: source }
}

// ---------------------------------------------------------------------------------------------
// Resolving a layout

interface Resolved {
  readonly length: number
  readonly state: ViewState | undefined
}

/**
 * Work out where every member of a struct is, from its bytes: the first stage of making a view.
 *
 * @param start Where the struct starts in `dataView`
 * @param available The space it is given
 * @throws {RangeError} If the space is too short, or a length read is not a non-negative integer
 */
function resolve(plan: StructPlan, dataView: DataView, start: number, available: number): Resolved {
  if (plan.fixedSize !== undefined) {
    if (plan.fixedSize > available) throwTooShort("The struct", plan.fixedSize, available)
    return { length: plan.fixedSize, state: undefined }
  }
  const { members } = plan
  const { sequential } = plan
  const offsets: number[] = members.map(() => 0)
  const sizes: number[] = members.map(() => -1)
  const slots: unknown[] = members.map(() => undefined)
  let next = 0
  let end = 0
  for (const i of plan.order) {
    const member = members[i]!
    const m = member.plan
    const offset = sequential ? next : 0
    const left = available - offset
    if (m.optional && left < m.minSize) {
      // Absent; in a struct, so is every member after it
      if (sequential) break
      continue
    }
    const at = start + offset
    let size: number
    let slot: unknown
    switch (m.rule) {
      case "fixed":
        size = m.fixedSize!
        break
      case "ref":
        size = (slots[member.refIndex] as number) * m.scale
        break
      case "rest":
        size = left
        break
      case "self": {
        const inner = resolve(m.struct!, dataView, at, left)
        size = inner.length
        slot = makeView(m.struct!, dataView, at, inner)
        break
      }
    }
    if (size > left) throwTooShort(member.name, size, left)
    const contents = m.kind === "fence" ? m.struct : undefined
    if (contents !== undefined && contents.fixedSize !== undefined) {
      if (contents.fixedSize > size) throwTooShort(member.name, contents.fixedSize, size)
    } else if (contents?.mode === "view") {
      slot = makeView(contents, dataView, at, resolve(contents, dataView, at, size))
    } else if (member.isRef) {
      slot = layoutValue(member.name, m.scalar!.decode(dataView, at))
    }
    offsets[i] = offset
    sizes[i] = size
    slots[i] = slot
    next = offset + size
    end = Math.max(end, next)
  }
  return { length: end, state: { offsets, sizes, slots } }
}

function makeView(plan: StructPlan, dataView: DataView, offset: number, resolved: Resolved): View {
  const view = new plan.Maker(dataView, offset, resolved.length) as View
  if (resolved.state !== undefined) view[STATE] = resolved.state
  return view
}

/** A size or position read from a field that sets the layout, as a number */
function layoutValue(name: string, value: unknown): number {
  const n = typeof value === "bigint" ? Number(value) : value
  if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) return n
  throw new RangeError(
    `${name} is ${String(value)}, which is not a size: not a non-negative integer`,
  )
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}

// ---------------------------------------------------------------------------------------------
// Accessors

/** Where a member starts in its view's DataView */
function startOf(member: MemberEntry): (view: View) => number {
  const { constOffset, index } = member
  return constOffset === undefined
    ? (view) => view[OFFSET] + view[STATE].offsets[index]!
    : (view) => view[OFFSET] + constOffset
}

/** A member's size in a view */
function sizeOf(member: MemberEntry): (view: View) => number {
  const { index } = member
  const fixed = member.plan.fixedSize
  return fixed === undefined ? (view) => view[STATE].sizes[index]! : () => fixed
}

type Descriptor = {
  readonly get: (this: View) => unknown
  readonly set?: (this: View, value: unknown) => void
}

/** The property descriptor of a member */
function descriptorOf(member: MemberEntry): Descriptor {
  const descriptor = baseDescriptorOf(member)
  if (!member.plan.optional) return descriptor
  // An optional member is there if its view gave it a size
  const { index, name } = member
  const { get, set } = descriptor
  return {
    get() {
      return this[STATE].sizes[index]! >= 0 ? get.call(this) : undefined
    },
    ...(set && {
      set(value: unknown) {
        if (this[STATE].sizes[index]! < 0) {
          throw new RangeError(`${name} is not in this struct: its bytes are too short to hold it`)
        }
        set.call(this, value)
      },
    }),
  }
}

function baseDescriptorOf(member: MemberEntry): Descriptor {
  const { plan, index } = member
  const start = startOf(member)
  const size = sizeOf(member)
  if (member.isRef) {
    return {
      get() {
        return this[STATE].slots[index]
      },
    }
  }
  switch (plan.kind) {
    case "scalar":
    case "checksum":
      return scalarDescriptor(plan.scalar!, member.constOffset, start, DATAVIEW, OFFSET)
    case "constant": {
      const { get } = scalarDescriptor(plan.scalar!, member.constOffset, start, DATAVIEW, OFFSET)
      return { get }
    }
    case "bytes":
      return {
        get() {
          return new Uint8Array(this[DATAVIEW].buffer, start(this), size(this))
        },
      }
    case "array": {
      const Maker = plan.arrayMaker!
      return {
        get() {
          return new Maker(this[DATAVIEW], start(this), size(this))
        },
      }
    }
    case "struct":
    case "fence": {
      const struct = plan.struct
      if (struct === undefined) return codecDescriptor(plan.codec!, start, size)
      // A struct that resolves its own layout was resolved when this view was made
      if (struct.mode === "view" && struct.fixedSize === undefined) {
        return {
          get() {
            return this[STATE].slots[index]
          },
        }
      }
      const { Maker, fixedSize } = struct
      return fixedSize === undefined
        ? {
            get() {
              return new Maker(this[DATAVIEW], start(this), size(this))
            },
          }
        : {
            get() {
              return new Maker(this[DATAVIEW], start(this), fixedSize)
            },
          }
    }
  }
}

/**
 * The accessors of a scalar member. One that always starts at the same place reads from there
 * directly; what they use comes in as parameters, for the reason in `newMaker` (internals.ts).
 */
function scalarDescriptor(
  type: ScalarType<unknown>,
  constOffset: number | undefined,
  start: (view: View) => number,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
): Descriptor & { readonly set: (this: View, value: unknown) => void } {
  if (constOffset !== undefined) {
    return {
      get() {
        return type.decode(this[DATAVIEW], this[OFFSET] + constOffset)
      },
      set(value) {
        type.encode(this[DATAVIEW], this[OFFSET] + constOffset, value)
      },
    }
  }
  return {
    get() {
      return type.decode(this[DATAVIEW], start(this))
    },
    set(value) {
      type.encode(this[DATAVIEW], start(this), value)
    },
  }
}

function codecDescriptor(
  codec: Codec<unknown>,
  start: (view: View) => number,
  size: (view: View) => number,
): Descriptor {
  return {
    get() {
      return codec.decode(new Uint8Array(this[DATAVIEW].buffer, start(this), size(this)))
    },
    set(value) {
      codec.encode(value, new Uint8Array(this[DATAVIEW].buffer, start(this), size(this)))
    },
  }
}

// ---------------------------------------------------------------------------------------------
// alloc

type Values = { readonly [name: string]: unknown }

/**
 * The size of a struct made from `values`, every optional member present. With a DataView, also
 * write its constants and the fields that set its layout, from `base`.
 */
function allocate(
  plan: StructPlan,
  values: Values,
  dataView: DataView | undefined,
  base: number,
): number {
  if (typeof values !== "object" || values === null) {
    throw new TypeError("alloc takes an object of values, by member name")
  }
  if (plan.mode === "legacy") return plan.fixedSize ?? 0
  const { sequential } = plan
  const refValues: number[] = []
  let next = 0
  let end = 0
  for (const i of plan.order) {
    const member = plan.members[i]!
    const { plan: m, name } = member
    const value = values[name]
    if (member.isRef) {
      if (value === undefined) {
        throw new TypeError(
          `alloc needs a value for ${name}: the size of another member comes from it`,
        )
      }
      refValues[i] = layoutValue(name, value)
    }
    const offset = sequential ? next : 0
    const at = base + offset
    let size: number
    switch (m.rule) {
      case "fixed":
        size = m.fixedSize!
        break
      case "ref":
        size = refValues[member.refIndex]! * m.scale
        break
      case "rest":
        size = restAllocSize(m, name, value)
        break
      case "self":
        size = allocate(m.struct!, (value ?? {}) as Values, dataView, at)
        break
    }
    if (dataView !== undefined) {
      if (m.kind === "constant") {
        m.scalar!.encode(dataView, at, m.constant)
      } else if (member.isRef) {
        m.scalar!.encode(dataView, at, value)
      } else if (m.kind === "fence" && m.struct !== undefined) {
        const needed = allocate(m.struct, (value ?? {}) as Values, dataView, at)
        if (needed > size) throwTooShort(name, needed, size)
      }
    }
    next = offset + size
    end = Math.max(end, next)
  }
  return end
}

/** The size `alloc` gives a member that takes the rest of the struct */
function restAllocSize(m: MemberPlan, name: string, value: unknown): number {
  if (value === undefined) return 0
  if (m.kind === "bytes") return bytesValue(name, value).length
  if (m.kind === "fence" && m.codec !== undefined) {
    if (m.codec.byteLengthOf === undefined) {
      throw new TypeError(`alloc cannot size ${name}: its codec has no byteLengthOf`)
    }
    return m.codec.byteLengthOf(value)
  }
  throw new TypeError(`alloc takes no value for ${name}`)
}

function bytesValue(name: string, value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new TypeError(`alloc takes a Uint8Array for ${name}`)
  return value
}

/** Set the members `values` gives, other than those that set the layout, which are written */
function assign(plan: StructPlan, view: object, values: Values): void {
  const byName = new Map(plan.members.map((m) => [m.name, m]))
  for (const name of Object.keys(values)) {
    const member = byName.get(name)
    if (member === undefined) throw new TypeError(`alloc: ${name} is not a member`)
    const value = values[name]
    if (member.isRef || value === undefined) continue
    const m = member.plan
    const target = view as Record<string, unknown>
    if (m.struct !== undefined) {
      if (typeof value !== "object" || value === null) {
        throw new TypeError(`alloc takes an object of values for ${name}`)
      }
      const nested = target[name] as Record<string, unknown>
      if (m.struct.mode === "view") assign(m.struct, nested, value as Values)
      else Object.assign(nested, value)
    } else if (m.kind === "bytes") {
      const bytes = target[name] as Uint8Array
      const source = bytesValue(name, value)
      if (source.length !== bytes.length) {
        throw new RangeError(
          `${name} is ${bytes.length} bytes, but alloc was given ${source.length}`,
        )
      }
      bytes.set(source)
    } else if (isWritable(m)) {
      target[name] = value
    } else {
      throw new TypeError(`alloc takes no value for ${name}`)
    }
  }
}

// ---------------------------------------------------------------------------------------------
// check and update

/** What `check` finds */
export interface CheckResult<T> {
  /** The member's value */
  readonly actual: T
  /** What it should be: the constant, or the checksum of the bytes it covers */
  readonly expected: T
  /** Whether the two are the same */
  readonly ok: boolean
}

/** The names of a struct's members, for `check` and `update` */
type MemberName<V> = Extract<Exclude<keyof V, keyof Struct>, string>

function expectedValue(view: object, name: string): { member: MemberEntry; expected: unknown } {
  const plan = viewPlanOf(view)
  const member = plan?.members.find((m) => m.name === name)
  if (plan === undefined || member === undefined) {
    throw new TypeError(`${name} is not a member of this struct`)
  }
  const m = member.plan
  if (m.kind === "constant") return { member, expected: m.constant }
  if (m.kind === "checksum") {
    const [from, to] = member.span!
    const v = view as View
    const startAt = (i: number) => plan.members[i]!.constOffset ?? v[STATE].offsets[i]!
    const sizeAt = (i: number) => plan.members[i]!.plan.fixedSize ?? v[STATE].sizes[i]!
    const begin = startAt(from)
    const end = startAt(to) + sizeAt(to)
    if (end < begin) {
      throw new RangeError(`The checksum ${name} covers bytes from ${begin} to ${end}: none`)
    }
    const bytes = new Uint8Array(v[DATAVIEW].buffer, v[OFFSET] + begin, end - begin)
    return { member, expected: m.checksum!.algorithm(bytes) }
  }
  throw new TypeError(`${name} is not a constant or a checksum`)
}

/**
 * Compare a constant or checksum member with what it should be: the constant, or the checksum of
 * the bytes it covers. Never throws for a mismatch: what to do about one is the caller's decision.
 *
 * @throws {TypeError} If `name` is not a constant or checksum member of `view`
 */
export function check<V extends Struct, K extends MemberName<V>>(
  view: V,
  name: K,
): CheckResult<V[K]> {
  const { expected } = expectedValue(view, name)
  const actual = (view as Record<string, unknown>)[name]
  return Object.freeze({ actual, expected, ok: actual === expected }) as CheckResult<V[K]>
}

/**
 * Write what a constant or checksum member should be: the constant, or the checksum of the bytes it
 * covers. Nothing updates a checksum on its own; call this after changing what it covers.
 *
 * @returns The value written
 * @throws {TypeError} If `name` is not a constant or checksum member of `view`
 */
export function update<V extends Struct, K extends MemberName<V>>(view: V, name: K): V[K] {
  const { member, expected } = expectedValue(view, name)
  const v = view as unknown as View
  const offset = member.constOffset ?? v[STATE].offsets[member.index]!
  member.plan.scalar!.encode(v[DATAVIEW], v[OFFSET] + offset, expected)
  return expected as V[K]
}
