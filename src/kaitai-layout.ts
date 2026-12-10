/**
 * @file `kaitaiLayout`: Kaitai Struct's types, for writing a Kaitai type in TypeScript, and `seq`,
 *   which makes a struct class of a type of fixed size, or else a record type (see records.ts), as
 *   `fromKaitai` does for a `.ksy` spec. A type's `meta` (byte order and text encoding) reaches its
 *   fields when they become accessors: `u4` is `u4le` or `u4be`, and a type without its own `meta`
 *   takes that of the type it is in.
 */

import { contents as contentsCodec, type ContentsCodec } from "./codec.ts"
import {
  bytes as bytesField,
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
  string,
  u16,
  u16be,
  u32,
  u32be,
  u64,
  u64be,
  u8,
} from "./fields.ts"
import { KaitaiUnsupportedError } from "./kaitai.ts"

export { KaitaiUnsupportedError } from "./kaitai.ts"
import {
  alignedScalar,
  arrayOf,
  dependsOnMeta,
  endianScalar,
  inMeta,
  isMetaDependent,
  layoutOf,
  layoutStruct,
  type Aligned,
  type AlignedField,
  type AlignedScalar,
  type LayoutArrayClass,
  type LayoutMeta,
  type LayoutStructClass,
  type LayoutType,
} from "./layout.ts"
import type { ScalarType } from "./types.ts"
import {
  defineRecord,
  oneOf,
  repeat as repeatStep,
  sized as sizedStep,
  str as strStep,
  strz as strzStep,
  type ByteLengthRef,
  type Readable,
  type ReadValue,
  type RecordStep,
  type RecordType,
  type StepRef,
  type WriteValue,
} from "./records.ts"

/** A type's `meta`, as a `.ksy` spec gives it */
export type KaitaiMeta = {
  /** Byte order of `u2` to `f8`: `"le"` or `"be"` */
  readonly endian?: "le" | "be"
  /** Encoding of `str` and `strz`: `"UTF-8"` or `"ASCII"` (read as UTF-8) */
  readonly encoding?: string
}

/**
 * A `size` or `repeat-expr`: a number, an earlier attribute (`["id"]`, or `["id", "field"]` of a
 * struct), computed from the earlier attributes, or `"eos"`, to the end of the input
 */
export type KaitaiSize = number | StepRef | ((before: any) => number | bigint) | "eos"

/** A field of fixed size that is not a scalar, such as `bytes(8)` or `str(8)`, and its record step */
export type KaitaiField<T, Field extends AlignedField<T> = AlignedField<T>> = Field & {
  /** The same as a step of a record, for a type that is not of fixed size */
  readonly step: RecordStep<T>
}

/** A field of raw bytes, `bytes(8)`: a live view, changed through it rather than assigned */
export type KaitaiBytesField = KaitaiField<
  Uint8Array,
  ((fieldOffset: number) => ReturnType<typeof bytesField>) & Aligned
>

/** What an attribute of a `seq` can be */
export type KaitaiAttribute = LayoutType | Readable

/** The attributes of a `seq`, by id, in order */
export type KaitaiAttributes = { readonly [id: string]: KaitaiAttribute }

/** Whether every attribute has a fixed size */
type AllFixed<A> = false extends { [K in keyof A]: A[K] extends LayoutType ? true : false }[keyof A]
  ? false
  : true

/** An attribute as a record step */
type StepOf<T> = T extends { readonly step: RecordStep<infer V> } ? RecordStep<V> : T

/** The steps of a `seq` that is a record */
type StepsOf<A> = { readonly [K in keyof A]: Extract<StepOf<A[K]>, Readable> }

/** What `seq` makes: a struct class if every attribute has a fixed size, else a record type */
export type KaitaiSeq<A> = AllFixed<A> extends true ? LayoutStructClass<A> : RecordType<StepsOf<A>>

/** Options for `seq` */
export type KaitaiSeqOptions<A> = {
  /**
   * The type's own `meta`. What it leaves out comes from the type this one is in, or else from
   * `kaitaiLayout`.
   */
  readonly meta?: KaitaiMeta
  /** The type's `doc` */
  readonly doc?: string
  /** Each attribute's `doc`, by id */
  readonly fieldDocs?: { readonly [K in keyof A]?: string }
}

/** Kaitai Struct's types and `seq`, from `kaitaiLayout` */
export type KaitaiLayout = {
  readonly u1: AlignedScalar<number>
  readonly s1: AlignedScalar<number>
  /** Unsigned and signed integers, and floats, in the byte order of the type they are in */
  readonly u2: AlignedScalar<number>
  readonly u4: AlignedScalar<number>
  readonly u8: AlignedScalar<bigint>
  readonly s2: AlignedScalar<number>
  readonly s4: AlignedScalar<number>
  readonly s8: AlignedScalar<bigint>
  readonly f4: AlignedScalar<number>
  readonly f8: AlignedScalar<number>
  readonly u2le: AlignedScalar<number>
  readonly u4le: AlignedScalar<number>
  readonly u8le: AlignedScalar<bigint>
  readonly s2le: AlignedScalar<number>
  readonly s4le: AlignedScalar<number>
  readonly s8le: AlignedScalar<bigint>
  readonly f4le: AlignedScalar<number>
  readonly f8le: AlignedScalar<number>
  readonly u2be: AlignedScalar<number>
  readonly u4be: AlignedScalar<number>
  readonly u8be: AlignedScalar<bigint>
  readonly s2be: AlignedScalar<number>
  readonly s4be: AlignedScalar<number>
  readonly s8be: AlignedScalar<bigint>
  readonly f4be: AlignedScalar<number>
  readonly f8be: AlignedScalar<number>
  /**
   * Raw bytes of a `size`: a live view if the size is a number, else a step of a record (`size:
   * id`, or `"eos"` for `size-eos`)
   */
  readonly bytes: {
    (size: number): KaitaiBytesField
    (size: Exclude<KaitaiSize, number>): RecordStep<Uint8Array>
  }
  /** A `str` of a `size`, in the type's encoding: a field if the size is a number, else a step */
  readonly str: {
    (size: number): KaitaiField<string>
    (size: Exclude<KaitaiSize, number>): RecordStep<string>
  }
  /** A `strz`: text up to a zero byte, within `size` bytes if given. Always a step of a record. */
  readonly strz: (size?: KaitaiSize) => RecordStep<string>
  /** `contents`: bytes that must be there, checked on reading and written for you */
  readonly contents: (value: string | Uint8Array | readonly (number | string)[]) => ContentsCodec
  /** `repeat: expr` with a number, for an attribute of fixed size: an array type */
  readonly arrayOf: <const Of extends LayoutType>(of: Of, n: number) => LayoutArrayClass<Of>
  /** `repeat: expr` or `repeat: eos`: a step of a record giving an array */
  readonly repeat: <const Of extends Readable>(
    of: Of,
    count: KaitaiSize,
  ) => RecordStep<ReadValue<Of>[], readonly WriteValue<Of>[]>
  /** A user type within a `size` (or `size-eos`), read as if the input ended there */
  readonly sized: <const Of extends Readable>(
    of: Of,
    size: KaitaiSize,
  ) => RecordStep<ReadValue<Of>, WriteValue<Of>>
  /** A `switch-on` type: the case for the value of `on`, or `fallback` (Kaitai's `_`) */
  readonly switchOn: <const Case extends Readable>(
    on: StepRef | ((before: any) => unknown),
    cases: ReadonlyMap<unknown, Case> | { readonly [key: string | number]: Case },
    fallback?: Case,
  ) => RecordStep<ReadValue<Case>, WriteValue<Case>>
  /**
   * Define a type from its `seq`: a struct class if every attribute has a fixed size, with each at
   * the offset after the last (Kaitai has no padding), else a record type. Its attributes are made
   * for its `meta`, which a type without its own takes from the type it is in.
   *
   * @example
   *   const { u2, u4, str, strz, seq } = kaitaiLayout({ endian: "le" })
   *   class Header extends seq({ kind: u2, length: u4, tag: str(4) }) {}
   *   const Entry = seq({ head: Header, name: strz() }, { meta: { endian: "be" } }) // a record
   */
  readonly seq: <const A extends KaitaiAttributes>(
    attributes: A,
    options?: KaitaiSeqOptions<A>,
  ) => KaitaiSeq<A>
}

function layoutMeta(meta: KaitaiMeta, base: LayoutMeta): LayoutMeta {
  return { ...base, ...pinnedMeta(meta) }
}

/** The meta a `seq` sets itself, in `LayoutMeta` terms */
function pinnedMeta(meta: KaitaiMeta): Partial<LayoutMeta> {
  const { endian, encoding } = meta
  if (endian !== undefined && endian !== "le" && endian !== "be") {
    throw new KaitaiUnsupportedError(`endian ${JSON.stringify(endian)}`)
  }
  return {
    ...(endian === undefined ? {} : { endian: endian === "be" ? "big" : "little" }),
    ...(encoding === undefined ? {} : { encoding: normalizeEncoding(encoding) }),
  }
}

function normalizeEncoding(encoding: string): string {
  return encoding.toUpperCase().replaceAll("_", "-")
}

/** Check that text in `meta`'s encoding can be read: UTF-8, or ASCII, a subset of it */
function checkEncoding(meta: LayoutMeta): void {
  if (meta.encoding !== "UTF-8" && meta.encoding !== "ASCII") {
    throw new KaitaiUnsupportedError(`encoding ${meta.encoding}`)
  }
}

/** A record `ByteLengthRef` for a Kaitai size: `"eos"` is the rest of the input */
function byteLengthRef(size: KaitaiSize): ByteLengthRef {
  return size === "eos" ? "rest" : size
}

function checkSize(size: unknown): void {
  if (typeof size === "number" && !(Number.isSafeInteger(size) && size > 0)) {
    throw new RangeError("A size must be a positive integer")
  }
}

/** A step that depends on meta if any of `parts` does: made for `meta`, and remade for others */
function stepFor<T extends object>(
  parts: readonly unknown[],
  meta: LayoutMeta,
  make: (meta: LayoutMeta) => T,
  always = false,
): T {
  const step = make(meta)
  if (!always && !parts.some((part) => isMetaDependent(part))) return step
  return dependsOnMeta(step, meta, {}, (m) => make(m))
}

/** An attribute as a step of a record */
function asStep(attribute: unknown): Readable {
  if (typeof attribute === "function" && "step" in attribute) {
    return (attribute as KaitaiField<unknown>).step
  }
  return attribute as Readable
}

const cache = new Map<string, KaitaiLayout>()

function makeLayout(meta: LayoutMeta): KaitaiLayout {
  const fixed = <T>(name: string, type: ScalarType<T>): AlignedScalar<T> =>
    alignedScalar(name, type, 1)
  const le = {
    u2: fixed("u2le", u16),
    u4: fixed("u4le", u32),
    u8: fixed("u8le", u64),
    s2: fixed("s2le", i16),
    s4: fixed("s4le", i32),
    s8: fixed("s8le", i64),
    f4: fixed("f4le", f32),
    f8: fixed("f8le", f64),
  }
  const be = {
    u2: fixed("u2be", u16be),
    u4: fixed("u4be", u32be),
    u8: fixed("u8be", u64be),
    s2: fixed("s2be", i16be),
    s4: fixed("s4be", i32be),
    s8: fixed("s8be", i64be),
    f4: fixed("f4be", f32be),
    f8: fixed("f8be", f64be),
  }
  // In the byte order of the type they are in
  const byMeta = <K extends keyof typeof le>(name: K): (typeof le)[K] =>
    endianScalar(
      name,
      le[name] as ScalarType<unknown>,
      be[name] as ScalarType<unknown>,
      1,
      meta,
    ) as unknown as (typeof le)[K]

  function bytes(size: KaitaiSize): unknown {
    checkSize(size)
    if (typeof size !== "number") return sizedStep({ byteLength: byteLengthRef(size) })
    const field = (fieldOffset: number) => bytesField(fieldOffset, size)
    return Object.freeze(
      Object.assign(field, {
        BYTE_LENGTH: size,
        ALIGNMENT: 1,
        step: sizedStep({ byteLength: size }),
      }),
    )
  }

  function str(size: KaitaiSize): unknown {
    checkSize(size)
    if (typeof size !== "number") {
      return stepFor(
        [],
        meta,
        (m) => (checkEncoding(m), strStep({ byteLength: byteLengthRef(size) })),
        true,
      )
    }
    const make = (m: LayoutMeta): KaitaiField<string> => {
      checkEncoding(m)
      const field = (fieldOffset: number) => string(fieldOffset, size)
      return Object.freeze(
        Object.assign(field, {
          BYTE_LENGTH: size,
          ALIGNMENT: 1,
          step: strStep({ byteLength: size }),
        }),
      )
    }
    return dependsOnMeta(make(meta), meta, {}, make)
  }

  function seq(attributes: KaitaiAttributes, options: KaitaiSeqOptions<KaitaiAttributes> = {}) {
    const pinned = pinnedMeta(options.meta ?? {})
    const fixedSize = Object.values(attributes).every((a) => layoutOf(a) !== undefined)
    const structOptions = {
      ...(options.doc === undefined ? {} : { doc: options.doc }),
      ...(options.fieldDocs === undefined ? {} : { fieldDocs: options.fieldDocs }),
    }
    if (fixedSize) {
      return layoutStruct(
        attributes as { readonly [id: string]: LayoutType },
        { packed: true },
        meta,
        pinned,
        structOptions,
      )
    }
    const make = (m: LayoutMeta) => {
      const steps: Record<string, Readable> = {}
      for (const [id, attribute] of Object.entries(attributes)) {
        steps[id] = asStep(inMeta(attribute, m))
      }
      return defineRecord(steps, {
        ...(options.doc === undefined ? {} : { doc: options.doc }),
        ...(options.fieldDocs === undefined
          ? {}
          : { stepDocs: options.fieldDocs as { readonly [id: string]: string } }),
      })
    }
    const own = { ...meta, ...pinned }
    const record = make(own)
    if (!Object.values(attributes).some((a) => isMetaDependent(a))) return record
    return dependsOnMeta(record, own, pinned, (m) => make(m))
  }

  return Object.freeze({
    u1: fixed("u1", u8),
    s1: fixed("s1", i8),
    u2: byMeta("u2"),
    u4: byMeta("u4"),
    u8: byMeta("u8"),
    s2: byMeta("s2"),
    s4: byMeta("s4"),
    s8: byMeta("s8"),
    f4: byMeta("f4"),
    f8: byMeta("f8"),
    u2le: le.u2,
    u4le: le.u4,
    u8le: le.u8,
    s2le: le.s2,
    s4le: le.s4,
    s8le: le.s8,
    f4le: le.f4,
    f8le: le.f8,
    u2be: be.u2,
    u4be: be.u4,
    u8be: be.u8,
    s2be: be.s2,
    s4be: be.s4,
    s8be: be.s8,
    f4be: be.f4,
    f8be: be.f8,
    bytes: bytes as KaitaiLayout["bytes"],
    str: str as KaitaiLayout["str"],
    strz: (size?: KaitaiSize): RecordStep<string> => {
      if (size !== undefined) checkSize(size)
      return stepFor(
        [],
        meta,
        (m) => (
          checkEncoding(m),
          strzStep(size === undefined ? {} : { byteLength: byteLengthRef(size) })
        ),
        true,
      )
    },
    contents: contentsCodec,
    arrayOf: <const Of extends LayoutType>(of: Of, n: number): LayoutArrayClass<Of> =>
      arrayOf(of, n),
    repeat: <const Of extends Readable>(of: Of, count: KaitaiSize) =>
      stepFor([of], meta, (m) => repeatStep(inMeta(of, m), { count })),
    sized: <const Of extends Readable>(of: Of, size: KaitaiSize) => {
      checkSize(size)
      return stepFor([of], meta, (m) =>
        sizedStep(inMeta(of, m), { byteLength: byteLengthRef(size) }),
      )
    },
    switchOn: <const Case extends Readable>(
      on: StepRef | ((before: any) => unknown),
      cases: ReadonlyMap<unknown, Case> | { readonly [key: string | number]: Case },
      fallback?: Case,
    ) => {
      const entries: [unknown, Case][] =
        cases instanceof Map ? [...cases] : Object.entries(cases as Record<string, Case>)
      const parts = [...entries.map(([, c]) => c), fallback]
      return stepFor(parts, meta, (m) =>
        oneOf(
          on,
          // In the shape given: oneOf matches an object's keys to numbers and strings alike
          cases instanceof Map
            ? new Map(entries.map(([key, c]) => [key, inMeta(c, m)]))
            : Object.fromEntries(entries.map(([key, c]) => [key, inMeta(c, m)])),
          fallback === undefined ? {} : { default: inMeta(fallback, m) },
        ),
      )
    },
    seq: seq as KaitaiLayout["seq"],
  }) as KaitaiLayout
}

/**
 * Kaitai Struct's types, and `seq`, which defines a type from its attributes: `u1` to `s8`, `f4`
 * and `f8` (in the byte order of the type they are in, or with `le` or `be`), `bytes`, `str`,
 * `strz`, `contents`, and `repeat`, `sized`, and `switchOn` for records. `meta` is the default
 * `meta` of every type: little-endian and UTF-8 unless it says otherwise. Each call with the same
 * meta gives the same object.
 *
 * Experimental, like `fromKaitai`: Kaitai's `instances`, `params`, `if`, `enum`, bit-sized
 * integers, `process`, and encodings other than UTF-8 and ASCII are not here yet.
 *
 * @example
 *   const { u2, u4, bytes, seq } = kaitaiLayout({ endian: "le" })
 *   class Chunk extends seq({ kind: u2, length: u4 }) {}
 *   class BigChunk extends seq({ chunk: Chunk, payload: bytes(8) }, { meta: { endian: "be" } }) {}
 *   // BigChunk's chunk reads kind and length big-endian: Chunk sets no endian of its own
 */
export function kaitaiLayout(meta: KaitaiMeta = {}): KaitaiLayout {
  const resolved = layoutMeta(meta, { endian: "little", encoding: "UTF-8" })
  const key = `${resolved.endian}/${resolved.encoding}`
  let layout = cache.get(key)
  if (layout === undefined) {
    layout = makeLayout(resolved)
    cache.set(key, layout)
  }
  return layout
}
