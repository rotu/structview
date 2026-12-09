/**
 * @file Experimental: struct classes and record types from a Kaitai Struct spec (a `.ksy` file
 *   converted to JSON). A type of fixed size, with every attribute at a fixed offset, becomes a
 *   struct class; any other becomes a record type (see records.ts), read and written in order. See
 *   `fromKaitai`. Not exported from mod.ts.
 */

import type { StructClass } from "./arrays.ts"
import { defineStruct, Struct, type StructDocs } from "./core.ts"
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
import {
  contents,
  defineRecord,
  oneOf,
  repeat,
  sized,
  str,
  strz,
  type ByteLengthRef,
  type Readable,
  type RecordStep,
  type StepRef,
} from "./records.ts"
import type { ScalarField, ScalarType, StructPropertyDescriptor } from "./types.ts"
import { encodeUtf8Into, utf8ByteLength } from "./utf8.ts"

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

/**
 * Whether attribute `A` has a fixed size and needs nothing else of a record: a primitive, or bytes,
 * a `str` or a fixed type with a numeric `size`, or a fixed type
 */
type IsFixedAttribute<S, A> = A extends
  | { readonly repeat: unknown }
  | { readonly "size-eos": true }
  | { readonly contents: unknown }
  ? false
  : A extends { readonly size: infer Size }
    ? Size extends number
      ? A extends { readonly type: infer T }
        ? T extends "str"
          ? true
          : IsFixedType<S, T>
        : true
      : false
    : A extends { readonly type: infer T }
      ? IsFixedType<S, T>
      : false

type IsFixedType<S, T> = T extends string
  ? [PrimitiveValue<T>] extends [never]
    ? T extends keyof TypesOf<S>
      ? IsFixed<S, TypesOf<S>[T]>
      : false
    : true
  : false

/** Whether type `T` of spec `S` becomes a struct class, rather than a record type */
export type IsFixed<S, T> = false extends IsFixedAttribute<S, AttributesOf<T>> ? false : true

/** The value of a type named `Name`: a primitive, a string, or a struct or record of a type */
type TypeValue<S, Name> = Name extends "str" | "strz"
  ? string
  : [PrimitiveValue<Name>] extends [never]
    ? Name extends keyof TypesOf<S>
      ? IsFixed<S, TypesOf<S>[Name]> extends true
        ? KaitaiStruct<S, TypesOf<S>[Name]>
        : KaitaiRecord<S, TypesOf<S>[Name]>
      : unknown
    : PrimitiveValue<Name>

/** What writing a type named `Name` takes */
type TypeInput<S, Name> = Name extends "str" | "strz"
  ? string
  : [PrimitiveValue<Name>] extends [never]
    ? Name extends keyof TypesOf<S>
      ? IsFixed<S, TypesOf<S>[Name]> extends true
        ? Partial<KaitaiStruct<S, TypesOf<S>[Name]>> | KaitaiStruct<S, TypesOf<S>[Name]>
        : KaitaiInput<S, TypesOf<S>[Name]>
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

/** What writing one item of attribute `A` takes */
type ItemInput<S, A> = A extends { readonly contents: unknown }
  ? Uint8Array
  : A extends { readonly type: infer T }
    ? T extends string
      ? TypeInput<S, T>
      : T extends { readonly cases: infer Cases }
        ? { [K in keyof Cases]: TypeInput<S, Cases[K]> }[keyof Cases] | Uint8Array
        : unknown
    : Uint8Array

type Is64BitEnum<A> = A extends {
  readonly enum: string
  readonly type: `${"u" | "s"}8${"" | "le" | "be"}`
}
  ? true
  : false

type FieldValue<S, A> = A extends { readonly repeat: string }
  ? ItemValue<S, A>[]
  : Is64BitEnum<A> extends true
    ? number | bigint
    : ItemValue<S, A>

type FieldInput<S, A> = A extends { readonly repeat: string }
  ? readonly ItemInput<S, A>[]
  : Is64BitEnum<A> extends true
    ? number | bigint
    : ItemInput<S, A>

/** Whether attribute `A` of a struct gives a field that can be set: a primitive, or a `str` */
type IsWritable<A> = A extends { readonly type: infer T extends string }
  ? [PrimitiveValue<T>] extends [never]
    ? T extends "str"
      ? true
      : false
    : true
  : false

/** A struct of type `T` of spec `S`, a type of fixed size */
export type KaitaiStruct<S, T> = Struct & {
  readonly [A in AttributesOf<T> as IsWritable<A> extends true ? never : IdOf<A>]: FieldValue<S, A>
} & {
  -readonly [A in AttributesOf<T> as IsWritable<A> extends true ? IdOf<A> : never]: FieldValue<S, A>
}

/** The struct class of type `T` of spec `S`, a type of fixed size */
export type KaitaiClass<S, T> = {
  new (arg: ConstructorParameters<typeof Struct>[0]): KaitaiStruct<S, T>
  readonly prototype: Struct
  /** The size of the type in bytes */
  readonly BYTE_LENGTH: number
}

/** What reading a record of type `T` of spec `S` gives: each attribute's value, by id */
export type KaitaiRecord<S, T> = {
  readonly [A in AttributesOf<T> as IdOf<A>]: FieldValue<S, A>
}

/**
 * What writing a record of type `T` of spec `S` takes: each attribute's value, by id. Each may be
 * left out where the record allows: `contents`, a struct, a primitive (written as zero, or as the
 * size or count of a later attribute).
 */
export type KaitaiInput<S, T> = {
  readonly [A in AttributesOf<T> as IdOf<A>]?: FieldInput<S, A>
}

/** The record type of type `T` of spec `S`, a type whose size varies */
export type KaitaiRecordType<S, T> = RecordStep<KaitaiRecord<S, T>, KaitaiInput<S, T>> & {
  /** The type's documentation, and its attributes' (in `fields`) */
  readonly docs: StructDocs | undefined
}

/** What `fromKaitai` makes of type `T` of spec `S`: a struct class or a record type */
export type KaitaiType<S, T> =
  IsFixed<S, T> extends true ? KaitaiClass<S, T> : KaitaiRecordType<S, T>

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
  /** The struct class or record type of the spec's root type */
  readonly root: KaitaiType<S, S>
  /** The struct class or record type of each of the spec's `types` */
  readonly types: { readonly [Name in keyof TypesOf<S>]: KaitaiType<S, TypesOf<S>[Name]> }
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

/** A built type: a struct class (of fixed size), or a record type */
type Built =
  | { readonly fixed: true; readonly ctor: StructClass<object>; readonly byteLength: number }
  | { readonly fixed: false; readonly record: RecordStep<unknown, unknown> }

/**
 * Make struct classes and record types from a Kaitai Struct spec: one for the root type and one for
 * each of its `types`.
 *
 * A type of fixed size becomes a struct class, whose fields are at fixed offsets and are views of
 * the bytes: one whose attributes are all primitives, or bytes, `str` or types of a numeric `size`,
 * or types of fixed size themselves. Any other type becomes a record type (see `defineRecord`),
 * read with a `RecordReader` or `decodeRecord` and written with `encodeRecord`: reading copies the
 * bytes, and gives an object with each attribute's value. Each attribute becomes a field or step,
 * named by its `id`, and each `doc` the doc of the class or field (see `structDocs`), or of the
 * record or step (its `docs`).
 *
 * Supported: primitives (`u1` to `s8`, `f4`, `f8`, with or without `le`/`be`, and the spec's
 * `meta.endian`), `contents` (checked on reading, and written for you), raw bytes with `size` or
 * `size-eos`, `str` (UTF-8 or ASCII) with `size` or `size-eos`, `strz`, user types, `switch-on`
 * with enum, integer and `_` cases, `enum` (the field gives the number; see below), and `repeat:
 * eos` and `repeat: expr`. A `size`, `repeat-expr` or `switch-on` can be a number, the id of an
 * earlier attribute of the same type, or `id.field` of an earlier attribute of a fixed type.
 * Writing a record fills in an earlier primitive that a `size` or `repeat-expr` comes from.
 *
 * Not yet supported: `instances`, `params`, `if`, `repeat: until`, bit-sized integers, `process`,
 * nested `types`, and other expressions. Each throws a `KaitaiUnsupportedError`.
 *
 * Enum values are numbers, or bigints where a number would not be exact: write a 64-bit enum key in
 * the spec as a string, such as `"0xFFFF_FFFF_FFFF_FFFF"`, since a number key in JavaScript is
 * rounded. An enum field of a 64-bit integer (`u8`, `s8`) gives its value in the same form, rather
 * than always a bigint, so that it compares equal to the enum's values; `switch-on` compares in
 * that form too.
 */
export function fromKaitai<const S extends KsySpec>(spec: S): KaitaiModule<S> {
  const types: { readonly [name: string]: KsyType } = spec.types ?? {}
  const enums = enumValues(spec.enums ?? {})
  const defaultEndian = endianOf(spec, "le")
  const built = new Map<string, Built>()
  const building = new Set<string>()
  const fixedness = new Map<string, boolean>()

  function typeOf(name: string): KsyType {
    const type = Object.hasOwn(types, name) ? types[name] : undefined
    if (type === undefined) throw new TypeError(`Unknown type ${name}`)
    return type
  }

  function userType(name: string): Built {
    const done = built.get(name)
    if (done !== undefined) return done
    const type = typeOf(name)
    if (building.has(name)) throw new KaitaiUnsupportedError(`Recursive type ${name}`)
    building.add(name)
    const result = buildType(name, type, false)
    building.delete(name)
    built.set(name, result)
    return result
  }

  /** Whether a type has a fixed size, as `IsFixed` says */
  function isFixed(type: KsyType): boolean {
    return (type.seq ?? []).every((attribute) => isFixedAttribute(attribute))
  }
  function isFixedAttribute(attribute: KsyAttribute): boolean {
    if (
      attribute.repeat !== undefined ||
      attribute["size-eos"] ||
      attribute.contents !== undefined
    ) {
      return false
    }
    const { type, size } = attribute
    if (size !== undefined) {
      if (typeof size !== "number") return false
      return type === undefined || type === "str" || isFixedTypeName(type)
    }
    return type !== undefined && isFixedTypeName(type)
  }
  function isFixedTypeName(type: string | KsySwitch): boolean {
    if (typeof type !== "string" || type === "str" || type === "strz") return false
    if (primitiveOf(type, "le") !== undefined) return true
    const known = fixedness.get(type)
    if (known !== undefined) return known
    if (building.has(type)) throw new KaitaiUnsupportedError(`Recursive type ${type}`)
    building.add(type)
    const fixed = isFixed(typeOf(type))
    building.delete(type)
    fixedness.set(type, fixed)
    return fixed
  }

  function buildType(name: string, type: KsyType, isRoot: boolean): Built {
    for (const key of ["instances", "params"] as const) {
      if (key in type) throw new KaitaiUnsupportedError(`${key} (in ${name})`)
    }
    if (!isRoot && ("types" in type || "enums" in type)) {
      throw new KaitaiUnsupportedError(`Nested types and enums (in ${name})`)
    }
    const endian = endianOf(type, defaultEndian)
    const ids = new Set<string>()
    const attributes = type.seq ?? []
    for (const attribute of attributes) {
      const where = `${name}.${attribute.id}`
      for (const key of ["if", "process", "terminator", "pad-right", "include", "consume"]) {
        if (key in attribute) throw new KaitaiUnsupportedError(`${key} (in ${where})`)
      }
      if (attribute.enum !== undefined && !Object.hasOwn(enums, attribute.enum)) {
        throw new TypeError(`Unknown enum ${attribute.enum} (in ${where})`)
      }
    }
    const doc = docOf(type)
    if (isFixed(type)) {
      const descriptors: Record<string, PropertyDescriptor & { doc?: string }> = {}
      let offset = 0
      for (const attribute of attributes) {
        const where = `${name}.${attribute.id}`
        const { descriptor, size } = fixedField(attribute, offset, endian, where)
        const fieldDoc = docOf(attribute)
        descriptors[attribute.id] =
          fieldDoc === undefined ? descriptor : { ...descriptor, doc: fieldDoc }
        offset += size
      }
      const ctor = defineStruct(
        descriptors,
        doc === undefined ? {} : { doc },
      ) as StructClass<object>
      Object.defineProperty(ctor, "name", { value: className(name) })
      Object.defineProperty(ctor, "BYTE_LENGTH", { value: offset })
      return { fixed: true, ctor, byteLength: offset }
    }
    const steps: Record<string, Readable> = {}
    const stepDocs: Record<string, string> = {}
    for (const attribute of attributes) {
      const where = `${name}.${attribute.id}`
      steps[attribute.id] = recordStep(attribute, endian, ids, where)
      const stepDoc = docOf(attribute)
      if (stepDoc !== undefined) stepDocs[attribute.id] = stepDoc
      ids.add(attribute.id)
    }
    const record = defineRecord(steps, {
      ...(doc === undefined ? {} : { doc }),
      stepDocs,
    }) as unknown as RecordStep<unknown, unknown>
    return { fixed: false, record }
  }

  /** A field at byte `offset` of a struct, for an attribute of fixed size, and its size */
  function fixedField(
    attribute: KsyAttribute,
    offset: number,
    endian: "le" | "be",
    where: string,
  ): { descriptor: PropertyDescriptor; size: number } {
    const { type, size } = attribute as { type?: string; size?: number }
    if (type === undefined) return { descriptor: bytes(offset, size), size: size! }
    if (type === "str") {
      checkEncoding(attribute.encoding ?? spec.meta.encoding, where)
      return { descriptor: string(offset, size), size: size! }
    }
    const primitive = primitiveOf(type, endian)
    if (primitive !== undefined) {
      if (size !== undefined) throw new KaitaiUnsupportedError(`size on ${type} (in ${where})`)
      if (attribute.enum !== undefined && primitive.BYTE_LENGTH === 8) {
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
    const { ctor, byteLength } = userType(type) as Extract<Built, { fixed: true }>
    return { descriptor: substruct(ctor, offset, size ?? byteLength), size: size ?? byteLength }
  }

  /** A record step for an attribute */
  function recordStep(
    attribute: KsyAttribute,
    endian: "le" | "be",
    ids: ReadonlySet<string>,
    where: string,
  ): Readable {
    if (attribute.contents !== undefined) return contents(contentsBytes(attribute.contents))
    const { repeat: repeatKind } = attribute
    const item = itemStep(attribute, endian, ids, where)
    if (repeatKind === undefined) return item
    if (repeatKind === "eos") return repeat(item, { count: "eos" })
    if (repeatKind === "expr") {
      const count = expression(attribute["repeat-expr"] ?? NaN, ids, where)
      return repeat(item, { count })
    }
    throw new KaitaiUnsupportedError(`repeat: ${String(repeatKind)} (in ${where})`)
  }

  /** A record step for one item of an attribute */
  function itemStep(
    attribute: KsyAttribute,
    endian: "le" | "be",
    ids: ReadonlySet<string>,
    where: string,
  ): Readable {
    // The size of the item's region, if the spec gives one
    let region: ByteLengthRef | undefined
    if (attribute.size !== undefined) region = expression(attribute.size, ids, where)
    else if (attribute["size-eos"]) region = "rest"
    const within = (step: Readable): Readable =>
      region === undefined ? step : sized(step, { byteLength: region })

    const type = attribute.type
    if (type === undefined) {
      if (region === undefined) throw new TypeError(`${where} needs a type, size or size-eos`)
      return sized({ byteLength: region })
    }
    if (typeof type === "object") {
      const on = expression(type["switch-on"], ids, where)
      if (typeof on === "number") {
        throw new KaitaiUnsupportedError(`Constant switch-on (in ${where})`)
      }
      const cases = new Map<unknown, Readable>()
      let fallback: Readable | undefined
      for (const [key, caseType] of Object.entries(type.cases)) {
        const of = caseOf(caseType, endian, where)
        if (key === "_") fallback = of
        else cases.set(caseKey(key, where), of)
      }
      return within(oneOf(on, cases, fallback === undefined ? {} : { default: fallback }))
    }
    if (type === "str" || type === "strz") {
      checkEncoding(attribute.encoding ?? spec.meta.encoding, where)
      if (type === "strz") return region === undefined ? strz() : strz({ byteLength: region })
      if (region === undefined) throw new TypeError(`${where} needs a size or size-eos`)
      return str({ byteLength: region })
    }
    const primitive = primitiveOf(type, endian)
    if (primitive !== undefined) {
      if (region !== undefined) throw new KaitaiUnsupportedError(`size on ${type} (in ${where})`)
      return attribute.enum !== undefined && primitive.BYTE_LENGTH === 8
        ? enumScalar(primitive)
        : primitive
    }
    return within(userTypeStep(type))
  }

  function userTypeStep(name: string): Readable {
    const result = userType(name)
    return result.fixed ? result.ctor : result.record
  }

  /** A case of a `switch-on`: a primitive or a user type */
  function caseOf(name: string, endian: "le" | "be", where: string): Readable {
    if (name === "str" || name === "strz") {
      throw new KaitaiUnsupportedError(`A ${name} case (in ${where})`)
    }
    return primitiveOf(name, endian) ?? userTypeStep(name)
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

  const root = buildType(spec.meta.id, spec, true)
  const valueOf = (b: Built): unknown => (b.fixed ? b.ctor : b.record)
  return {
    root: valueOf(root),
    types: Object.fromEntries(Object.keys(types).map((name) => [name, valueOf(userType(name))])),
    enums,
  } as unknown as KaitaiModule<S>
}

/**
 * A 64-bit integer type whose values are in the form of enum values: numbers where they can be, so
 * that they compare equal to them
 */
function enumScalar(type: ScalarType<bigint>): ScalarType<number | bigint> {
  return {
    BYTE_LENGTH: 8,
    decode: (dataView, byteOffset) =>
      enumForm(type.decode(dataView, byteOffset)) as number | bigint,
    encode: (dataView, byteOffset, value) => type.encode(dataView, byteOffset, BigInt(value)),
  }
}

/**
 * A number, or a reference to an earlier attribute: an integer literal, the id of an earlier
 * attribute of the same type, or `id.field`
 */
function expression(
  value: number | string,
  ids: ReadonlySet<string>,
  where: string,
): number | StepRef {
  if (typeof value === "number") return value
  const number = integerLiteral(value)
  if (typeof number === "bigint") {
    throw new KaitaiUnsupportedError(`${value} is past Number.MAX_SAFE_INTEGER (in ${where})`)
  }
  if (number !== undefined) return number
  const match = /^([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?$/.exec(value)
  if (match) {
    const [, id, field] = match as unknown as [string, string, string | undefined]
    if (!ids.has(id)) {
      throw new KaitaiUnsupportedError(
        `${id} is not an earlier attribute of the same type (in ${where})`,
      )
    }
    return field === undefined ? [id] : [id, field]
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

function contentsBytes(contents: string | readonly (number | string)[]): Uint8Array {
  const parts = typeof contents === "string" ? [contents] : contents
  const out: number[] = []
  for (const part of parts) {
    if (typeof part === "number") out.push(part)
    else {
      const bytes = new Uint8Array(utf8ByteLength(part))
      encodeUtf8Into(part, bytes)
      out.push(...bytes)
    }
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
