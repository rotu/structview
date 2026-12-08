/**
 * @file Experimental: struct classes from a Kaitai Struct spec (a `.ksy` file converted to JSON).
 *   Supports the subset of Kaitai Struct that maps onto fields at fixed offsets: see `fromKaitai`.
 *   Not exported from mod.ts.
 */

import { array, type ArrayItemType, type StructClass } from "./arrays.ts"
import {
  defineStruct,
  Struct,
  structBuffer,
  structByteLength,
  structByteOffset,
  structBytes,
} from "./core.ts"
import {
  bytes,
  f32,
  f32be,
  f64,
  f64be,
  fromStruct,
  i16,
  i16be,
  i32,
  i32be,
  i64,
  i64be,
  i8,
  string,
  substruct,
  u16,
  u16be,
  u32,
  u32be,
  u64,
  u64be,
  u8,
} from "./fields.ts"
import { switchOn, type SwitchCase } from "./switch.ts"
import type { ScalarField, StructPropertyDescriptor } from "./types.ts"
import { decodeUtf8 } from "./utf8.ts"

// ---------------------------------------------------------------------------------------------
// The spec, as JSON gives it. Strings are `string` rather than literal unions, so that a spec
// without literal types, such as one imported from a JSON file, is still accepted.

/** A `switch-on` type */
export interface KsySwitch {
  readonly "switch-on": string
  readonly cases: { readonly [key: string]: string }
}

/** One attribute of a type's `seq` */
export interface KsyAttribute {
  readonly id: string
  readonly type?: string | KsySwitch
  readonly size?: number | string
  readonly "size-eos"?: boolean
  readonly contents?: string | readonly (number | string)[]
  readonly repeat?: string
  readonly "repeat-expr"?: number | string
  readonly enum?: string
  readonly encoding?: string
  readonly doc?: string
  readonly "doc-ref"?: string | readonly string[]
}

/** An enum: names by value */
export type KsyEnum = { readonly [value: string]: string | { readonly id: string } }

/** A type: the spec's root, or one of its `types` */
export interface KsyType {
  readonly meta?: { readonly endian?: string; readonly encoding?: string }
  readonly doc?: string
  readonly "doc-ref"?: string | readonly string[]
  readonly seq?: readonly KsyAttribute[]
  readonly types?: { readonly [name: string]: KsyType }
  readonly enums?: { readonly [name: string]: KsyEnum }
}

/** A whole spec */
export interface KsySpec extends KsyType {
  readonly meta: { readonly id: string; readonly endian?: string; readonly encoding?: string }
}

// ---------------------------------------------------------------------------------------------
// The types of what `fromKaitai` makes, worked out from the spec's type. They need a spec with
// literal types, such as an object literal with `as const` (see tests/kaitai/gltf_binary.ts). From
// a spec without them, fields are `unknown`.

type Primitives = {
  u1: number
  u2: number
  u4: number
  u8: bigint
  s1: number
  s2: number
  s4: number
  s8: bigint
  f4: number
  f8: number
}
type PrimitiveValue<Name> = Name extends keyof Primitives
  ? Primitives[Name]
  : Name extends `${infer Base extends keyof Primitives}${"le" | "be"}`
    ? Primitives[Base]
    : never

type TypesOf<S> = S extends { readonly types: infer Types } ? Types : {}
type EnumsOf<S> = S extends { readonly enums: infer Enums } ? Enums : {}
type AttributesOf<T> = T extends { readonly seq: readonly (infer A)[] } ? A : never
type IdOf<A> = A extends { readonly id: infer Id extends string } ? Id : never

/** The value of a type named `Name`: a primitive, a string, or a struct of one of the spec's types */
type TypeValue<S, Name> = Name extends "str" | "strz"
  ? string
  : [PrimitiveValue<Name>] extends [never]
    ? Name extends keyof TypesOf<S>
      ? KaitaiStruct<S, TypesOf<S>[Name]>
      : unknown
    : PrimitiveValue<Name>

/** The value of one item of attribute `A` */
type ItemValue<S, A> = A extends { readonly contents: unknown }
  ? Uint8Array
  : A extends { readonly type: infer T }
    ? T extends string
      ? TypeValue<S, T>
      : T extends { readonly cases: infer Cases }
        ? { [K in keyof Cases]: TypeValue<S, Cases[K]> }[keyof Cases] | Uint8Array
        : unknown
    : Uint8Array

/** A repeated attribute: an array of struct views or values, or a frozen JS array of views */
export type KaitaiList<T> = Iterable<T> & { readonly length: number }

type FieldValue<S, A> = A extends { readonly repeat: string }
  ? KaitaiList<ItemValue<S, A>>
  : A extends { readonly enum: string; readonly type: `${"u" | "s"}8${"" | "le" | "be"}` }
    ? number | bigint
    : ItemValue<S, A>

/** Whether attribute `A` gives a field that can be set: a primitive, or a string of fixed place */
type IsWritable<A> = A extends { readonly repeat: string }
  ? false
  : A extends { readonly contents: unknown }
    ? false
    : A extends { readonly type: infer T extends string }
      ? [PrimitiveValue<T>] extends [never]
        ? T extends "str"
          ? A extends { readonly size: number } | { readonly "size-eos": true }
            ? true
            : false
          : false
        : true
      : false

/** A struct of type `T` of spec `S` */
export type KaitaiStruct<S, T> = Struct & {
  readonly [A in AttributesOf<T> as IsWritable<A> extends true ? never : IdOf<A>]: FieldValue<S, A>
} & {
  -readonly [A in AttributesOf<T> as IsWritable<A> extends true ? IdOf<A> : never]: FieldValue<S, A>
}

/** The struct class of type `T` of spec `S` */
export type KaitaiClass<S, T> = {
  new (arg: ConstructorParameters<typeof Struct>[0]): KaitaiStruct<S, T>
  readonly prototype: Struct
  /** The size of the type in bytes, if it has a fixed size */
  readonly BYTE_LENGTH?: number
}

type EnumName<X> = X extends string
  ? X
  : X extends { readonly id: infer Id extends string }
    ? Id
    : never
/**
 * The value of an enum key: a number literal key as it is, or a string key that spells a number
 * (`"1313821514"`) or, past `Number.MAX_SAFE_INTEGER`, a bigint. A key that spells it any other way
 * (`"0xFF"`) gives `number | bigint`.
 */
type EnumValue<Key> = Key extends number
  ? Key
  : Key extends `-${infer Digits}`
    ? DecimalValue<Key, Digits>
    : Key extends string
      ? DecimalValue<Key, Key>
      : number | bigint

/** The number of characters in string `S` */
type LengthOf<
  S extends string,
  Counted extends unknown[] = [],
> = S extends `${infer _First}${infer Rest}`
  ? LengthOf<Rest, [...Counted, unknown]>
  : Counted["length"]
/**
 * The value of decimal key `Key`, whose digits are `Digits`: up to 15 digits is always a safe
 * integer, 17 or more never is, and 16 may be either, which the types do not tell apart
 */
type DecimalValue<Key, Digits extends string> =
  LengthOf<Digits> extends 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15
    ? Key extends `${infer N extends number}`
      ? N
      : number | bigint
    : LengthOf<Digits> extends 16
      ? number | bigint
      : Key extends `${infer B extends bigint}`
        ? B
        : number | bigint

/** What `fromKaitai` makes from spec `S` */
export type KaitaiModule<S> = {
  /** The class of the spec's root type */
  readonly root: KaitaiClass<S, S>
  /** The class of each of the spec's `types` */
  readonly types: { readonly [Name in keyof TypesOf<S>]: KaitaiClass<S, TypesOf<S>[Name]> }
  /** The value of each name of each of the spec's `enums` */
  readonly enums: {
    readonly [E in keyof EnumsOf<S>]: {
      readonly [V in keyof EnumsOf<S>[E] as EnumName<EnumsOf<S>[E][V]>]: EnumValue<V>
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Making the classes

/** Thrown for a part of Kaitai Struct that `fromKaitai` does not support yet */
export class KaitaiUnsupportedError extends Error {
  override name = "KaitaiUnsupportedError"
}

const PRIMITIVES: {
  readonly [name: string]: readonly [le: ScalarField<any>, be: ScalarField<any>]
} = {
  u1: [u8, u8],
  u2: [u16, u16be],
  u4: [u32, u32be],
  u8: [u64, u64be],
  s1: [i8, i8],
  s2: [i16, i16be],
  s4: [i32, i32be],
  s8: [i64, i64be],
  f4: [f32, f32be],
  f8: [f64, f64be],
}

/** A built type: its class, and its size in bytes (fixed, or worked out from a struct of it) */
type Built = {
  readonly ctor: StructClass<object>
  readonly byteLength: number | undefined
  readonly byteLengthOf: (struct: Struct) => number
}

/** A field's size in bytes: a number, or worked out from the struct */
type Size = number | ((struct: Struct) => number)

/**
 * Make struct classes from a Kaitai Struct spec: one for the root type and one for each of its
 * `types`. Each attribute of a type's `seq` becomes a field, named by its `id`, and each `doc`
 * becomes the doc of the class or field (see `structDocs`).
 *
 * Supported: primitives (`u1` to `s8`, `f4`, `f8`, with or without `le`/`be`, and the spec's
 * `meta.endian`), `contents`, raw bytes with `size` or `size-eos`, `str` (UTF-8 or ASCII) with
 * `size` or `size-eos`, user types, `switch-on` (with a `switchOn` field) with enum, integer and
 * `_` cases, `enum` (the field gives the number; see below), and `repeat: eos` and `repeat: expr`.
 * A `size`, `repeat-expr` or `switch-on` can be a number or the id of an earlier attribute of the
 * same type.
 *
 * Not yet supported: an attribute after one whose size varies, `instances`, `params`, `if`,
 * `repeat: until`, `strz`, bit-sized integers, `process`, nested `types`, and expressions other
 * than a number or an attribute's id. Each throws a `KaitaiUnsupportedError`.
 *
 * Enum values are numbers, or bigints where a number would not be exact: write a 64-bit enum key in
 * the spec as a string, such as `"0xFFFF_FFFF_FFFF_FFFF"`, since a number key in JavaScript is
 * rounded. An enum field of a 64-bit integer (`u8`, `s8`) gives its value in the same form, rather
 * than always a bigint, so that it compares equal to the enum's values; `switch-on` compares in
 * that form too.
 *
 * Nothing is checked when a struct is made: `contents` gives the bytes that are there, and an
 * attribute past the end of the struct throws when it is read.
 */
export function fromKaitai<const S extends KsySpec>(spec: S): KaitaiModule<S> {
  const types: { readonly [name: string]: KsyType } = spec.types ?? {}
  const enums = enumValues(spec.enums ?? {})
  const defaultEndian = endianOf(spec, "le")
  const built = new Map<string, Built>()
  const building = new Set<string>()

  function userType(name: string): Built {
    const done = built.get(name)
    if (done !== undefined) return done
    const type = Object.hasOwn(types, name) ? types[name] : undefined
    if (type === undefined) throw new TypeError(`Unknown type ${name}`)
    if (building.has(name)) throw new KaitaiUnsupportedError(`Recursive type ${name}`)
    building.add(name)
    const result = buildType(name, type, false)
    building.delete(name)
    built.set(name, result)
    return result
  }

  function buildType(name: string, type: KsyType, isRoot: boolean): Built {
    for (const key of ["instances", "params"] as const) {
      if (key in type) throw new KaitaiUnsupportedError(`${key} (in ${name})`)
    }
    if (!isRoot && ("types" in type || "enums" in type)) {
      throw new KaitaiUnsupportedError(`Nested types and enums (in ${name})`)
    }
    const endian = endianOf(type, defaultEndian)
    const descriptors: Record<string, PropertyDescriptor & { doc?: string }> = {}
    const ids = new Set<string>()
    let offset = 0
    let variable:
      | { readonly id: string; readonly offset: number; readonly size: (s: Struct) => number }
      | undefined
    for (const attribute of type.seq ?? []) {
      const where = `${name}.${attribute.id}`
      if (variable !== undefined) {
        throw new KaitaiUnsupportedError(`${where} comes after ${variable.id}, whose size varies`)
      }
      for (const key of ["if", "process", "terminator", "pad-right", "include", "consume"]) {
        if (key in attribute) throw new KaitaiUnsupportedError(`${key} (in ${where})`)
      }
      const { descriptor, size } = buildAttribute(attribute, offset, endian, ids, where)
      const doc = docOf(attribute)
      descriptors[attribute.id] = doc === undefined ? descriptor : { ...descriptor, doc }
      ids.add(attribute.id)
      if (typeof size === "number") offset += size
      else variable = { id: attribute.id, offset, size }
    }
    const doc = docOf(type)
    const ctor = defineStruct(descriptors, doc === undefined ? {} : { doc }) as StructClass<object>
    Object.defineProperty(ctor, "name", { value: className(name) })
    if (variable === undefined) {
      const byteLength = offset
      Object.defineProperty(ctor, "BYTE_LENGTH", { value: byteLength })
      return { ctor, byteLength, byteLengthOf: () => byteLength }
    }
    const { offset: lastOffset, size: lastSize } = variable
    return {
      ctor,
      byteLength: undefined,
      byteLengthOf: (struct) => lastOffset + lastSize(struct),
    }
  }

  /** A field for `attribute` at byte `offset`, and its size */
  function buildAttribute(
    attribute: KsyAttribute,
    offset: number,
    endian: "le" | "be",
    ids: ReadonlySet<string>,
    where: string,
  ): { descriptor: PropertyDescriptor; size: Size } {
    const rest: Size = (struct) => structByteLength(struct) - offset
    // The size of the attribute's region, if the spec gives one
    let region: Size | undefined
    if (attribute.size !== undefined) {
      const size = expression(attribute.size, ids, where)
      region = typeof size === "number" ? size : (struct) => size(struct) as number
    } else if (attribute["size-eos"]) {
      region = rest
    }

    if (attribute.contents !== undefined) {
      const expected = contentsBytes(attribute.contents)
      return { descriptor: bytes(offset, expected.length), size: expected.length }
    }
    if (attribute.repeat !== undefined) {
      return buildRepeat(attribute, offset, endian, ids, where, region)
    }
    if (attribute.enum !== undefined && !Object.hasOwn(enums, attribute.enum)) {
      throw new TypeError(`Unknown enum ${attribute.enum} (in ${where})`)
    }

    const type = attribute.type
    if (type === undefined) {
      // Raw bytes
      if (region === undefined) throw new TypeError(`${where} needs a type, size or size-eos`)
      if (typeof region === "number") return { descriptor: bytes(offset, region), size: region }
      if (region === rest) return { descriptor: bytes(offset), size: rest }
      const length = region
      return {
        descriptor: fromStruct((s: Struct) => structBytes(s, offset, offset + length(s))),
        size: length,
      }
    }

    if (typeof type === "object") {
      const on = expression(type["switch-on"], ids, where)
      if (typeof on === "number")
        throw new KaitaiUnsupportedError(`Constant switch-on (in ${where})`)
      const cases = new Map<unknown, SwitchCase>()
      let fallback: SwitchCase | undefined
      for (const [key, caseType] of Object.entries(type.cases)) {
        const of = caseOf(caseType, endian)
        if (key === "_") fallback = of
        else cases.set(caseKey(key, where), of)
      }
      let size: Size | undefined = region
      if (size === undefined) {
        // Without a size, every case must have the same fixed size
        const sizes = new Set(
          [...cases.values(), ...(fallback ? [fallback] : [])].map(
            (of) => (Reflect.get(of, "BYTE_LENGTH") as number | undefined) ?? NaN,
          ),
        )
        const [only] = sizes
        if (sizes.size !== 1 || Number.isNaN(only)) {
          throw new KaitaiUnsupportedError(
            `switch-on without size, where the cases differ in size (in ${where})`,
          )
        }
        size = only as number
      }
      const byteLength = typeof size === "number" ? size : fromStruct(size)
      return {
        // A 64-bit field reads as a bigint, and the cases are numbers where they can be
        descriptor: switchOn(
          fromStruct((s: Struct) => enumForm(on(s))),
          cases,
          offset,
          {
            byteLength,
            ...(fallback === undefined ? {} : { default: fallback }),
          },
        ),
        size,
      }
    }

    if (type === "str" || type === "strz") {
      if (type === "strz") throw new KaitaiUnsupportedError(`strz (in ${where})`)
      checkEncoding(attribute.encoding ?? spec.meta.encoding, where)
      if (region === undefined) throw new TypeError(`${where} needs a size or size-eos`)
      if (typeof region === "number") return { descriptor: string(offset, region), size: region }
      if (region === rest) return { descriptor: string(offset), size: rest }
      const length = region
      return {
        descriptor: fromStruct((s: Struct) =>
          decodeUtf8(structBytes(s, offset, offset + length(s))),
        ),
        size: length,
      }
    }

    const primitive = primitiveOf(type, endian)
    if (primitive !== undefined) {
      if (region !== undefined) throw new KaitaiUnsupportedError(`size on ${type} (in ${where})`)
      if (attribute.enum !== undefined && primitive.BYTE_LENGTH === 8) {
        // A 64-bit integer reads as a bigint, but the enum's values are numbers where they can
        // be: give the value in the same form, so that it compares equal to them
        const inner = primitive(offset) as StructPropertyDescriptor<bigint>
        return {
          descriptor: fromStruct(
            (s: Struct) => enumForm(inner.get!.call(s)) as number | bigint,
            (s: Struct, value: number | bigint) => inner.set!.call(s, BigInt(value)),
          ),
          size: 8,
        }
      }
      return { descriptor: primitive(offset), size: primitive.BYTE_LENGTH }
    }

    // A user type
    const { ctor, byteLength, byteLengthOf } = userType(type)
    if (typeof region === "number")
      return { descriptor: substruct(ctor, offset, region), size: region }
    if (region === rest) return { descriptor: substruct(ctor, offset), size: rest }
    if (region !== undefined) {
      const length = region
      return {
        descriptor: fromStruct((s: Struct) => viewAt(ctor, s, offset, length(s))),
        size: length,
      }
    }
    if (byteLength !== undefined) {
      return { descriptor: substruct(ctor, offset, byteLength), size: byteLength }
    }
    // Its own size varies: read it from a view of the rest of the struct
    const sizeOf = (s: Struct) =>
      byteLengthOf(viewAt(ctor, s, offset, structByteLength(s) - offset))
    return {
      descriptor: fromStruct((s: Struct) => viewAt(ctor, s, offset, sizeOf(s))),
      size: sizeOf,
    }
  }

  function buildRepeat(
    attribute: KsyAttribute,
    offset: number,
    endian: "le" | "be",
    ids: ReadonlySet<string>,
    where: string,
    region: Size | undefined,
  ): { descriptor: PropertyDescriptor; size: Size } {
    const { repeat, type } = attribute
    if (repeat !== "eos" && repeat !== "expr") {
      throw new KaitaiUnsupportedError(`repeat: ${String(repeat)} (in ${where})`)
    }
    if (typeof type !== "string" || type === "str" || type === "strz") {
      throw new KaitaiUnsupportedError(
        `repeat of anything but a primitive or user type (in ${where})`,
      )
    }
    if (region !== undefined && typeof region !== "number") {
      throw new KaitaiUnsupportedError(`repeat with a size that varies (in ${where})`)
    }
    const count =
      repeat === "expr" ? expression(attribute["repeat-expr"] ?? NaN, ids, where) : undefined
    const primitive = primitiveOf(type, endian)
    const item = primitive === undefined ? userType(type) : undefined
    // Items of a fixed size, one after another: an `array` field
    const stride = region ?? primitive?.BYTE_LENGTH ?? item?.byteLength
    if (stride !== undefined) {
      const of = (primitive ?? item!.ctor) as ArrayItemType
      const options =
        count === undefined
          ? { byteStride: stride }
          : {
              byteStride: stride,
              length:
                typeof count === "number" ? count : fromStruct(count as (s: Struct) => number),
            }
      return {
        descriptor: array(of, offset, options),
        size:
          count === undefined
            ? (s) => structByteLength(s) - offset
            : typeof count === "number"
              ? count * stride
              : (s) => (count(s) as number) * stride,
      }
    }
    // Items whose size varies: walk them, reading each one's size from a view of it
    const { ctor, byteLengthOf } = item!
    const walk = (s: Struct): Struct[] => {
      const end = structByteLength(s)
      const limit =
        count === undefined ? Infinity : typeof count === "number" ? count : (count(s) as number)
      const items: Struct[] = []
      let at = offset
      while (count === undefined ? at < end : items.length < limit) {
        const length = byteLengthOf(viewAt(ctor, s, at, end - at))
        if (!(Number.isSafeInteger(length) && length >= 0 && at + length <= end)) {
          throw new RangeError(`${where}[${items.length}] does not fit in the struct`)
        }
        items.push(viewAt(ctor, s, at, length))
        at += length
      }
      return items
    }
    return {
      descriptor: fromStruct((s: Struct) => Object.freeze(walk(s))),
      size: (s) => {
        const items = walk(s)
        const last = items.at(-1)
        return last === undefined
          ? 0
          : structByteOffset(last) + structByteLength(last) - structByteOffset(s) - offset
      },
    }
  }

  /** A case of a `switch-on`: a primitive or a user type */
  function caseOf(name: string, endian: "le" | "be"): SwitchCase {
    return primitiveOf(name, endian) ?? (userType(name).ctor as SwitchCase)
  }

  /** The value of a `cases` key: an enum value, an integer, or a string */
  function caseKey(key: string, where: string): unknown {
    const enumMatch = /^(\w+)::(\w+)$/.exec(key)
    if (enumMatch) {
      const [, enumName, valueName] = enumMatch as unknown as [string, string, string]
      const values = Object.hasOwn(enums, enumName) ? enums[enumName] : undefined
      const value = values && Object.hasOwn(values, valueName) ? values[valueName] : undefined
      if (value === undefined) throw new TypeError(`Unknown enum value ${key} (in ${where})`)
      return value
    }
    const number = integerLiteral(key)
    if (number !== undefined) return number
    const quoted = /^"(.*)"$|^'(.*)'$/.exec(key)
    if (quoted) return quoted[1] ?? quoted[2]
    throw new KaitaiUnsupportedError(`Case ${key} (in ${where})`)
  }

  const root = buildType(spec.meta.id, spec, true).ctor
  return {
    root,
    types: Object.fromEntries(Object.keys(types).map((name) => [name, userType(name).ctor])),
    enums,
  } as unknown as KaitaiModule<S>
}

/** A view of type `ctor` over `length` bytes at `offset` in struct `s` */
function viewAt(ctor: StructClass<object>, s: Struct, offset: number, length: number): Struct {
  return new (ctor as unknown as typeof Struct)({
    buffer: structBuffer(s),
    byteOffset: structByteOffset(s) + offset,
    byteLength: length,
  })
}

/**
 * A number, or the function that reads it from the struct: an integer literal, or the id of an
 * earlier attribute of the same type
 */
function expression(
  value: number | string,
  ids: ReadonlySet<string>,
  where: string,
): number | ((struct: Struct) => unknown) {
  if (typeof value === "number") return value
  const number = integerLiteral(value)
  if (typeof number === "bigint") {
    throw new KaitaiUnsupportedError(`${value} is past Number.MAX_SAFE_INTEGER (in ${where})`)
  }
  if (number !== undefined) return number
  if (/^[a-z_][a-z0-9_]*$/.test(value)) {
    if (!ids.has(value)) {
      throw new KaitaiUnsupportedError(
        `${value} is not an earlier attribute of the same type (in ${where})`,
      )
    }
    return (struct) => (struct as unknown as Record<string, unknown>)[value]
  }
  throw new KaitaiUnsupportedError(`Expression ${JSON.stringify(value)} (in ${where})`)
}

/**
 * The value of an integer literal (decimal, `0x`, `0b` or `0o`, with `_` separators allowed): a
 * number, or a bigint past `Number.MAX_SAFE_INTEGER`, as for a 64-bit enum value
 */
function integerLiteral(text: string): number | bigint | undefined {
  const t = text.replaceAll("_", "")
  const match = /^(-?)(0x[0-9a-f]+|0b[01]+|0o[0-7]+|\d+)$/i.exec(t)
  if (!match) return undefined
  const magnitude = BigInt(match[2]!)
  return enumForm(match[1] ? -magnitude : magnitude) as number | bigint
}

/**
 * An integer in the form `fromKaitai` gives enum values and compares `switch-on` values in: a
 * number where that is exact, else a bigint
 */
function enumForm(value: unknown): unknown {
  return typeof value === "bigint" &&
    value >= BigInt(Number.MIN_SAFE_INTEGER) &&
    value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value
}

function primitiveOf(name: string, endian: "le" | "be"): ScalarField<any> | undefined {
  const match = /^([us][1248]|f[48])(le|be)?$/.exec(name)
  if (!match) return undefined
  const pair = PRIMITIVES[match[1]!]!
  return (match[2] ?? endian) === "be" ? pair[1] : pair[0]
}

function endianOf(type: KsyType, inherited: "le" | "be"): "le" | "be" {
  const endian = type.meta?.endian
  if (endian === undefined) return inherited
  if (endian === "le" || endian === "be") return endian
  throw new KaitaiUnsupportedError(`endian ${JSON.stringify(endian)}`)
}

function checkEncoding(encoding: string | undefined, where: string): void {
  const normalized = encoding?.toUpperCase().replaceAll("_", "-")
  if (normalized !== "UTF-8" && normalized !== "ASCII") {
    throw new KaitaiUnsupportedError(`encoding ${String(encoding)} (in ${where})`)
  }
}

// TextEncoder is not ECMAScript, so it is not in this project's TypeScript `lib`
declare const TextEncoder: new () => { encode(value: string): Uint8Array }

function contentsBytes(contents: string | readonly (number | string)[]): Uint8Array {
  const parts = typeof contents === "string" ? [contents] : contents
  const out: number[] = []
  for (const part of parts) {
    if (typeof part === "number") out.push(part)
    else out.push(...new TextEncoder().encode(part))
  }
  return Uint8Array.from(out)
}

function enumValues(enums: {
  readonly [name: string]: KsyEnum
}): Record<string, Record<string, number | bigint>> {
  const result: Record<string, Record<string, number | bigint>> = {}
  for (const [name, values] of Object.entries(enums)) {
    const byName: Record<string, number | bigint> = {}
    for (const [key, value] of Object.entries(values)) {
      const number = integerLiteral(key)
      if (number === undefined) throw new KaitaiUnsupportedError(`Enum key ${key} (in ${name})`)
      byName[typeof value === "string" ? value : value.id] = number
    }
    result[name] = Object.freeze(byName)
  }
  return Object.freeze(result)
}

function docOf(item: {
  readonly doc?: string
  readonly "doc-ref"?: string | readonly string[]
}): string | undefined {
  const refs = item["doc-ref"] === undefined ? [] : [item["doc-ref"]].flat()
  const parts = [item.doc?.trim(), ...refs.map((ref) => `See ${ref}`)].filter(
    (part): part is string => Boolean(part),
  )
  return parts.length === 0 ? undefined : parts.join("\n\n")
}

function className(id: string): string {
  return id.replace(/(?:^|_)([a-z0-9])/g, (_, c: string) => c.toUpperCase())
}
