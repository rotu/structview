/**
 * @file Records: data read and written in order, as a stream, where some parts have a size known
 *   only from the data (a zero-terminated string) or from an earlier part (a length field). A
 *   record is a list of steps. A step is a struct class of fixed size (its fields at fixed offsets,
 *   as always), a scalar type such as `u32`, a `strz`, a `sized` run of bytes, or another record.
 *   Only the reader and writer deal with where each step starts; no struct's fields move. A record
 *   type is only a description. `RecordReader` (synchronous, fed with `push`) and
 *   `AsyncRecordReader` (over a stream) read whatever type the caller asks for next, so what comes
 *   next can depend on what was just read. `RecordWriter` writes them. Each record read is copied
 *   out of the input, into shared 64 KiB slabs, so it stays valid whatever happens to the input.
 */

import type { StructClass } from "./arrays.ts"
import { Struct, structBytes, type StructDocs } from "./core.ts"
import { bufferDataView, viewMaker, type ViewMaker } from "./internals.ts"
import { Slab } from "./slab.ts"
import type { ScalarType } from "./types.ts"
import { decodeUtf8, encodeUtf8Into, utf8ByteLength } from "./utf8.ts"

/** Why reading or writing a record failed */
export type RecordErrorReason =
  /** The input ended partway through a record */
  | "truncated"
  /** A record is longer than the reader's `maxRecordLength` */
  | "too-long"
  /** A length is not a non-negative integer, or does not match the data */
  | "length"
  /** A value cannot be written as the step says, such as a string containing a zero byte */
  | "value"
  /** `decodeRecord` was given more bytes than the record */
  | "trailing"
  /** Bytes that must be a given value (`contents`) are not */
  | "contents"

/** An error reading or writing a record */
export class RecordError extends Error {
  readonly reason: RecordErrorReason
  constructor(reason: RecordErrorReason, message: string) {
    super(message)
    this.name = "RecordError"
    this.reason = reason
  }
}

/**
 * What one attempt to read a record knows about the input. Kept between attempts at the same place:
 * what scanning steps (`strz`) have found, so that a retry after more input arrives does not scan
 * the same bytes again. Positions are from the start of the record. What a scan finds depends only
 * on the bytes, so this holds whichever type is read there.
 */
export interface ReadContext {
  /**
   * For a scan starting at a position, the length it found, kept from an attempt that ran out of
   * bytes later on
   */
  readonly found: Map<number, number>
  /**
   * Scans finished in the current attempt, as position and length pairs: the reader moves them to
   * `found` only if the attempt runs out of bytes, which costs less than a `Map` for every scan
   */
  readonly finished: number[]
  /** For a scan starting at a position that has not finished, how far it has looked */
  readonly searched: Map<number, number>
  /**
   * Whether the bytes end where the input does. A step that runs to the end of the input (`rest`)
   * has a size only then.
   */
  atEnd: boolean
  /**
   * The size of each step inside a record, in the order a record's `measure` found them, for its
   * `read` to use rather than measuring again. Only the first `count` are current.
   */
  readonly sizes: number[]
  /** How many of `sizes` are current: a record's `measure` takes the next with `count++` */
  count: number
  /** The next of `sizes` for a record's `read` to use */
  next: number
}

/** Earlier steps' values, by name, while reading or writing a record */
export type StepValues = Readonly<Record<string, unknown>>

/** A step's value, ready to be written: its size, and how to write it */
export interface PreparedStep {
  readonly byteLength: number
  /**
   * Values that earlier steps must have for the step to be written as prepared, such as a length
   * field for its size: the record writes them, or checks them where they are computed
   */
  readonly fills?: readonly StepFill[] | undefined
  /**
   * Write the value at `at` in `target`, which is zeroed. If `wanted`, return the value as written
   * (a record needs a struct step's view to fill in a length field), else whatever costs least.
   */
  write(target: Uint8Array, at: number, wanted: boolean): unknown
}

/**
 * A reference to the value of an earlier step of the same record: `[step]`, a scalar step, or
 * `[step, field]`, a field of a struct step
 */
export type StepRef = readonly [step: string] | readonly [step: string, field: string]

/** A value a step's size or contents come from: an earlier step's, or computed from all of them */
export type ValueRef = StepRef | ((before: any) => unknown)

/** A value that an earlier step must have, for a step to be written as prepared */
export interface StepFill {
  /** Where the value goes: written there, or, if computed, checked */
  readonly ref: ValueRef
  readonly value: number
  /** What the value is, for an error message */
  readonly what: string
}

/** A value a step reads from earlier steps */
export interface StepReference {
  readonly ref: ValueRef
  /** Whether writing the step fills it in (see `StepFill`), so it must be a field that can be set */
  readonly fills: boolean
}

function isStepRef(ref: unknown): ref is StepRef {
  return (
    Array.isArray(ref) &&
    (ref.length === 1 || ref.length === 2) &&
    ref.every((part) => typeof part === "string")
  )
}

/** The value `ref` gives, from the earlier steps' values */
function refValue(values: StepValues, ref: ValueRef): unknown {
  if (typeof ref === "function") return ref(values)
  const value = values[ref[0]]
  return ref.length === 1 ? value : (value as Record<string, unknown> | undefined)?.[ref[1]]
}

function refText(ref: ValueRef): string {
  return typeof ref === "function" ? "a computed value" : ref.join(".")
}

/** A size or count from `ref`: a non-negative integer, or a `RecordError` */
function sizeFrom(ref: number | ValueRef, values: StepValues, what: string): number {
  const raw = typeof ref === "number" ? ref : refValue(values, ref)
  const n = typeof raw === "bigint" ? Number(raw) : raw
  if (!(typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
    throw new RecordError("length", `Invalid ${what} ${String(raw)}`)
  }
  return n
}

/** The fills for a size or count from `ref` that comes out as `value` */
function fillsFor(ref: unknown, value: number, what: string): readonly StepFill[] | undefined {
  return typeof ref === "function" || isStepRef(ref)
    ? [{ ref: ref as ValueRef, value, what }]
    : undefined
}

/** The references for a size or count from `ref` */
function referencesFor(ref: unknown): StepReference[] {
  return typeof ref === "function" || isStepRef(ref) ? [{ ref: ref as ValueRef, fills: true }] : []
}

function joinFills(
  a: readonly StepFill[] | undefined,
  b: readonly StepFill[] | undefined,
): readonly StepFill[] | undefined {
  return a === undefined ? b : b === undefined ? a : [...a, ...b]
}

/**
 * A part of a record. Extend it to add a kind of step of your own.
 *
 * @template Out What reading the step gives
 * @template In What writing it takes
 */
export abstract class RecordStep<Out, In = Out> {
  /** Phantom properties, for the types only */
  declare readonly __out?: Out
  declare readonly __in?: In
  /**
   * The size in bytes of the step starting at `at` in `data`, or -1 if `data` ends before that is
   * known (or before the step ends). `before` holds the values of earlier steps of the record.
   */
  abstract measure(data: Uint8Array, at: number, before: StepValues, context: ReadContext): number
  /**
   * The value of the step of `length` bytes at `at` in `data`, as `measure` found it, on the same
   * `context`
   */
  abstract read(
    data: Uint8Array,
    at: number,
    length: number,
    before: StepValues,
    context: ReadContext,
  ): Out
  /**
   * Get `value` ready to write. `input` is what the record is written from: the values given for
   * every step, by name.
   */
  abstract prepare(value: In, input?: StepValues): PreparedStep
  /**
   * The values of earlier steps of the record that this step reads (its size, say): the record
   * reads them first. None by default.
   */
  references(): readonly StepReference[] {
    return []
  }
}

/** What a reader can read and a writer write: a step, a fixed-size struct class, or a scalar type */
export type Readable = RecordStep<any, any> | StructClass<object> | ScalarType<any>

/** What reading `T` gives */
export type ReadValue<T> =
  T extends RecordStep<infer Out, any>
    ? Out
    : T extends ScalarType<infer V>
      ? V
      : T extends StructClass<infer Item>
        ? Item
        : never

/**
 * What writing `T` takes. For a struct class, values for some of its fields (the rest are zero), or
 * a struct of that class to copy.
 */
export type WriteValue<T> =
  T extends RecordStep<any, infer In>
    ? In
    : T extends ScalarType<infer V>
      ? V
      : T extends StructClass<infer Item>
        ? Partial<Item> | Item
        : never

// -----------------------------------------------------------------------------------------------
// Steps

/**
 * The shared DataView of a buffer, remembering the last one: a reader puts many records in one
 * slab, so this mostly skips the WeakMap lookup in `bufferDataView`
 */
let lastBuffer: ArrayBufferLike | undefined
let lastDataView: DataView | undefined
function dataViewOf(buffer: ArrayBufferLike): DataView {
  if (buffer !== lastBuffer) {
    lastDataView = bufferDataView(buffer)
    lastBuffer = buffer
  }
  return lastDataView!
}

/** A view of struct class `Maker` over `length` bytes at `at` in `data`, without its constructor */
function viewIn<T>(Maker: ViewMaker<T>, data: Uint8Array, at: number, length: number): T {
  return new Maker(dataViewOf(data.buffer), data.byteOffset + at, length)
}

/** A struct class of fixed size, read as a view of a copy of its bytes */
class StructStep<Item extends object> extends RecordStep<Item, Partial<Item> | Item> {
  readonly ctor: StructClass<Item>
  readonly byteLength: number
  readonly #Maker: ViewMaker<Item>
  constructor(ctor: StructClass<Item>) {
    super()
    const byteLength = Reflect.get(ctor, "BYTE_LENGTH") as unknown
    if (!(typeof byteLength === "number" && Number.isSafeInteger(byteLength) && byteLength >= 0)) {
      throw new TypeError(
        `A struct class in a record needs a static BYTE_LENGTH; ${ctor.name || "this one"} has none`,
      )
    }
    this.ctor = ctor
    this.byteLength = byteLength
    this.#Maker = viewMaker<Item>(ctor)
  }
  measure(data: Uint8Array, at: number): number {
    return at + this.byteLength <= data.length ? this.byteLength : -1
  }
  read(data: Uint8Array, at: number): Item {
    return viewIn(this.#Maker, data, at, this.byteLength)
  }
  prepare(value: Partial<Item> | Item | undefined): PreparedStep {
    const { byteLength } = this
    if (value instanceof this.ctor) {
      const bytes = structBytes(value as unknown as Struct)
      if (bytes.length !== byteLength) {
        throw new RecordError("length", `Struct of ${bytes.length} bytes, not ${byteLength}`)
      }
      return {
        byteLength,
        write: (target, at, wanted) => {
          target.set(bytes, at)
          return wanted ? this.read(target, at) : undefined
        },
      }
    }
    if (value !== undefined && (typeof value !== "object" || value === null)) {
      throw new TypeError(`Expected an object of field values for ${this.ctor.name}`)
    }
    return {
      byteLength,
      write: (target, at) => {
        const view = this.read(target, at)
        if (value !== undefined) {
          const fields = value as Record<string, unknown>
          for (const key in fields) (view as Record<string, unknown>)[key] = fields[key]
        }
        return view
      },
    }
  }
}

/** A scalar type such as `u32`: read as its value */
class ScalarStep<T> extends RecordStep<T, T | undefined> {
  readonly type: ScalarType<T>
  /** Whether the type's values are bigints, rather than numbers */
  readonly #bigint: boolean
  constructor(type: ScalarType<T>) {
    super()
    this.type = type
    this.#bigint =
      typeof type.decode(new DataView(new ArrayBuffer(type.BYTE_LENGTH)), 0) === "bigint"
  }
  /** `n` as a value of the type */
  fromNumber(n: number): T {
    return (this.#bigint ? BigInt(n) : n) as T
  }
  measure(data: Uint8Array, at: number): number {
    const n = this.type.BYTE_LENGTH
    return at + n <= data.length ? n : -1
  }
  read(data: Uint8Array, at: number): T {
    return this.type.decode(dataViewOf(data.buffer), data.byteOffset + at)
  }
  /** Without a value, it is written as zeros */
  prepare(value: T | undefined): PreparedStep {
    return {
      byteLength: this.type.BYTE_LENGTH,
      write: (target, at) => {
        if (value === undefined) return this.read(target, at)
        this.type.encode(dataViewOf(target.buffer), target.byteOffset + at, value)
        return value
      },
    }
  }
}

/**
 * Where a step's size comes from: a number; `[step]` (a scalar step) or `[step, field]` (a field of
 * a struct step), an earlier step of the same record, written for you when the record is written; a
 * function of the earlier steps' values, checked when the record is written; or `"rest"`, the rest
 * of the input
 */
export type ByteLengthRef = number | StepRef | ((before: any) => number | bigint) | "rest"

function checkByteLengthRef(ref: unknown): ByteLengthRef {
  const valid =
    typeof ref === "function" ||
    ref === "rest" ||
    (typeof ref === "number" && Number.isSafeInteger(ref) && ref >= 0) ||
    isStepRef(ref)
  if (!valid) {
    throw new TypeError(
      'byteLength must be a non-negative integer, [step], [step, field], a function of the earlier steps, or "rest"',
    )
  }
  return ref as ByteLengthRef
}

/**
 * A step whose size the record gives, rather than its value: in a field of an earlier step, as a
 * number, computed, or to the end of the input
 */
abstract class RegionStep<Out, In> extends RecordStep<Out, In> {
  readonly byteLengthRef: ByteLengthRef
  constructor(byteLengthRef: ByteLengthRef) {
    super()
    this.byteLengthRef = byteLengthRef
  }
  /** The size, from the earlier steps' values; not for `"rest"` */
  byteLengthFrom(before: StepValues): number {
    return sizeFrom(this.byteLengthRef as Exclude<ByteLengthRef, "rest">, before, "byteLength")
  }
  override references(): readonly StepReference[] {
    return referencesFor(this.byteLengthRef)
  }
  measure(data: Uint8Array, at: number, before: StepValues, context: ReadContext): number {
    if (this.byteLengthRef === "rest") return context.atEnd ? data.length - at : -1
    const n = this.byteLengthFrom(before)
    return at + n <= data.length ? n : -1
  }
}

/** Options for `strz` */
export type StrzOptions = {
  /**
   * The size in bytes, for a string in a field of a given size (like C's `char name[16]`), which
   * ends at the first zero byte in it or else at the end of the field. Without it, the string ends
   * at the first zero byte, whose size is then known only by finding it.
   */
  readonly byteLength?: ByteLengthRef
}

/** A string ending with a zero byte, in UTF-8 */
class StrzStep extends RegionStep<string, string> {
  /** Whether the string has no size of its own, and ends at the first zero byte */
  readonly #scans: boolean
  constructor(options: StrzOptions = {}) {
    const ref = options.byteLength
    super(ref === undefined ? 0 : checkByteLengthRef(ref))
    this.#scans = ref === undefined
  }
  override references(): readonly StepReference[] {
    return this.#scans ? [] : super.references()
  }
  override measure(data: Uint8Array, at: number, before: StepValues, context: ReadContext): number {
    if (!this.#scans) return super.measure(data, at, before, context)
    if (context.found.size > 0) {
      const known = context.found.get(at)
      if (known !== undefined) return known
    }
    const from = context.searched.size > 0 ? Math.max(at, context.searched.get(at) ?? at) : at
    const zero = data.indexOf(0, from)
    if (zero < 0) {
      context.searched.set(at, data.length)
      return -1
    }
    if (context.searched.size > 0) context.searched.delete(at)
    const length = zero - at + 1
    context.finished.push(at, length)
    return length
  }
  read(data: Uint8Array, at: number, length: number): string {
    let end = at + length
    if (this.#scans) end -= 1
    else {
      const zero = data.indexOf(0, at)
      if (zero >= 0 && zero < end) end = zero
    }
    return decodeShortUtf8(data, at, end)
  }
  prepare(value: string): PreparedStep {
    if (typeof value !== "string") throw new TypeError("A strz value must be a string")
    if (value.includes("\0")) {
      throw new RecordError("value", "A strz value cannot contain a zero character")
    }
    const length = utf8ByteLength(value)
    const ref = this.byteLengthRef
    // A string of a given size is padded with zeros; it fills the whole field without one
    const byteLength = !this.#scans && typeof ref === "number" ? ref : length + 1
    if (length > byteLength) {
      throw new RecordError("value", `A ${length}-byte string does not fit in ${byteLength} bytes`)
    }
    return {
      byteLength,
      fills: this.#scans ? undefined : fillsFor(ref, byteLength, "the string's size"),
      write: (target, at) => {
        encodeUtf8Into(value, target.subarray(at, at + length))
        return value
      },
    }
  }
}

/** A string in UTF-8 that fills its whole size */
class StrStep extends RegionStep<string, string> {
  constructor(options: StrOptions) {
    super(checkByteLengthRef(options?.byteLength))
  }
  read(data: Uint8Array, at: number, length: number): string {
    return decodeShortUtf8(data, at, at + length)
  }
  prepare(value: string): PreparedStep {
    if (typeof value !== "string") throw new TypeError("A str value must be a string")
    const byteLength = utf8ByteLength(value)
    const ref = this.byteLengthRef
    if (typeof ref === "number" && byteLength !== ref) {
      throw new RecordError("length", `A ${byteLength}-byte string, but the size is ${ref}`)
    }
    return {
      byteLength,
      fills: fillsFor(ref, byteLength, "the string's size"),
      write: (target, at) => {
        encodeUtf8Into(value, target.subarray(at, at + byteLength))
        return value
      },
    }
  }
}

/** Options for `str` */
export type StrOptions = {
  /** The size in bytes */
  readonly byteLength: ByteLengthRef
}

/**
 * A string in UTF-8 of a size the record gives, like Kaitai Struct's `str` with `size` or
 * `size-eos`: all of its bytes, zeros included. Writing a string of another size than a fixed
 * `byteLength` throws a `RecordError`; with `[step]` or `[step, field]`, it sets that to the size.
 */
export function str(options: StrOptions): RecordStep<string> {
  return new StrStep(options)
}

/**
 * Decode UTF-8 from `data[start, end)`. A short string of ASCII is decoded here, which costs far
 * less than calling `TextDecoder`.
 */
function decodeShortUtf8(data: Uint8Array, start: number, end: number): string {
  if (end - start <= 16) {
    let ascii = ""
    for (let i = start; i < end; i++) {
      const byte = data[i]!
      if (byte >= 0x80) return decodeUtf8(data.subarray(start, end))
      ascii += String.fromCharCode(byte)
    }
    return ascii
  }
  return decodeUtf8(data.subarray(start, end))
}

/**
 * A string in UTF-8, like C's `char *` or Kaitai Struct's `strz`. Without options, it ends with a
 * zero byte. With a `byteLength`, it is a field of that size, ending at its first zero byte or else
 * at the end of the field, and is padded with zeros when written. Reading gives the string without
 * the zero; writing a string that contains one throws a `RecordError`.
 *
 * With `byteLength: [step]` or `[step, field]`, writing sets that to the string's size, with a zero
 * byte after it.
 */
export function strz(options?: StrzOptions): RecordStep<string> {
  return new StrzStep(options)
}

/** A run of bytes whose size the record gives, as bytes, a struct view, or another step */
class SizedStep<Out, In> extends RegionStep<Out, In> {
  readonly ctor: StructClass<object> | undefined
  readonly #Maker: ViewMaker<Out> | undefined
  /** The step read from the bytes, if not a struct class: it may not need all of them */
  readonly #inner: RecordStep<Out, In> | undefined
  constructor(of: Readable | undefined, options: SizedOptions) {
    super(checkByteLengthRef(options?.byteLength))
    const isStruct = typeof of === "function" && of.prototype instanceof Struct
    this.ctor = isStruct ? (of as StructClass<object>) : undefined
    this.#Maker = isStruct ? viewMaker<Out>(of as StructClass<object>) : undefined
    this.#inner = of === undefined || isStruct ? undefined : (toStep(of) as RecordStep<Out, In>)
  }
  override measure(data: Uint8Array, at: number, before: StepValues, context: ReadContext): number {
    const n = super.measure(data, at, before, context)
    const inner = this.#inner
    if (n < 0 || inner === undefined) return n
    // The inner step's size, for `read`: in the region, the input ends where the region does
    const slot = context.count++
    const atEnd = context.atEnd
    context.atEnd = true
    let m: number
    try {
      m = inner.measure(data.subarray(0, at + n), at, before, context)
    } finally {
      context.atEnd = atEnd
    }
    if (m < 0) throw new RecordError("length", `A step does not fit in its ${n} bytes`)
    context.sizes[slot] = m
    return n
  }
  read(
    data: Uint8Array,
    at: number,
    length: number,
    before: StepValues,
    context: ReadContext,
  ): Out {
    const inner = this.#inner
    if (inner !== undefined) {
      const m = context.sizes[context.next++]!
      return inner.read(data.subarray(0, at + length), at, m, before, context)
    }
    const Maker = this.#Maker
    if (Maker === undefined) return data.subarray(at, at + length) as Out
    return viewIn(Maker, data, at, length)
  }
  prepare(value: In, input?: StepValues): PreparedStep {
    const ref = this.byteLengthRef
    const inner = this.#inner
    if (inner !== undefined) {
      const prepared = inner.prepare(value, input)
      const byteLength = typeof ref === "number" ? ref : prepared.byteLength
      if (prepared.byteLength > byteLength) {
        throw new RecordError(
          "length",
          `${prepared.byteLength} bytes, but the size is ${byteLength}`,
        )
      }
      return {
        byteLength,
        fills: joinFills(fillsFor(ref, byteLength, "the size"), prepared.fills),
        // The rest of a fixed size stays zero
        write: (target, at, wanted) => prepared.write(target, at, wanted),
      }
    }
    const bytes =
      value instanceof Uint8Array
        ? value
        : this.ctor !== undefined && value instanceof this.ctor
          ? structBytes(value as Struct)
          : undefined
    if (bytes === undefined) {
      throw new TypeError(
        this.ctor === undefined
          ? "A sized value must be a Uint8Array"
          : `A sized value must be a Uint8Array or a ${this.ctor.name}`,
      )
    }
    if (typeof ref === "number" && bytes.length !== ref) {
      throw new RecordError("length", `${bytes.length} bytes, but the size is ${ref}`)
    }
    return {
      byteLength: bytes.length,
      fills: fillsFor(ref, bytes.length, "the size"),
      write: (target, at, wanted) => {
        target.set(bytes, at)
        return wanted
          ? this.read(target, at, bytes.length, NO_VALUES, undefined as never)
          : undefined
      },
    }
  }
  override references(): readonly StepReference[] {
    return [...super.references(), ...(this.#inner?.references() ?? [])]
  }
}

/** Options for `sized` */
export type SizedOptions = {
  /** The size in bytes */
  readonly byteLength: ByteLengthRef
}

/**
 * A run of bytes whose size the record gives: in an earlier step, as a number, computed, or
 * `"rest"` (see `rest`). Reading gives a `Uint8Array`; with a struct class, a view of that class
 * over the bytes; or with another step (a record, say), that step read from the bytes, as if the
 * input ended where they do (it need not use all of them). Writing takes the bytes (or a struct to
 * copy, or the other step's value), and with `[step]` or `[step, field]`, sets that to their size.
 *
 * @example
 *   const Entry = defineRecord({
 *     head: Header, // a struct class with a `length` field
 *     body: sized({ byteLength: ["head", "length"] }),
 *   })
 */
export function sized(options: SizedOptions): RecordStep<Uint8Array>
export function sized<Item extends object>(
  of: StructClass<Item>,
  options: SizedOptions,
): RecordStep<Item, Item | Uint8Array>
export function sized<T extends Readable>(
  of: T,
  options: SizedOptions,
): RecordStep<ReadValue<T>, WriteValue<T>>
export function sized(
  ofOrOptions: Readable | SizedOptions,
  options?: SizedOptions,
): RecordStep<unknown, unknown> {
  return options === undefined
    ? new SizedStep(undefined, ofOrOptions as SizedOptions)
    : new SizedStep(ofOrOptions as Readable, options)
}

/**
 * The rest of the input, like Kaitai Struct's `size-eos`: for the end of a record whose input ends
 * where it does, such as a framed payload read with `decodeRecord`, or a step in a `sized` one. A
 * reader of a stream has it only once the stream has ended. Reading gives a `Uint8Array`; with a
 * struct class, a view of that class over the bytes; or with another step, that step read from
 * them.
 */
export function rest(): RecordStep<Uint8Array>
export function rest<Item extends object>(
  of: StructClass<Item>,
): RecordStep<Item, Item | Uint8Array>
export function rest<T extends Readable>(of: T): RecordStep<ReadValue<T>, WriteValue<T>>
export function rest(of?: Readable): RecordStep<unknown, unknown> {
  return new SizedStep(of, { byteLength: "rest" })
}

/** Bytes that must be a given value, like Kaitai Struct's `contents` (a file's magic number) */
class ContentsStep extends RecordStep<Uint8Array, Uint8Array | undefined> {
  readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    super()
    this.bytes = bytes
  }
  measure(data: Uint8Array, at: number): number {
    const { bytes } = this
    const available = Math.min(bytes.length, data.length - at)
    for (let i = 0; i < available; i++) {
      if (data[at + i] !== bytes[i]) {
        throw new RecordError("contents", `Expected ${hex(bytes)}, but byte ${i} differs`)
      }
    }
    return available === bytes.length ? bytes.length : -1
  }
  read(data: Uint8Array, at: number, length: number): Uint8Array {
    return data.subarray(at, at + length)
  }
  /** Without a value, it writes its bytes */
  prepare(value: Uint8Array | undefined): PreparedStep {
    const { bytes } = this
    if (
      value !== undefined &&
      !(value.length === bytes.length && value.every((byte, i) => byte === bytes[i]))
    ) {
      throw new RecordError("value", `Expected ${hex(bytes)}`)
    }
    return {
      byteLength: bytes.length,
      write: (target, at, wanted) => {
        target.set(bytes, at)
        return wanted ? this.read(target, at, bytes.length) : undefined
      },
    }
  }
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(" ")
}

/**
 * Bytes that must be `value`, like Kaitai Struct's `contents`: a string (in UTF-8), bytes, or both
 * in a list. Reading bytes that differ throws a `RecordError` (`"contents"`). Writing may leave the
 * value out.
 */
export function contents(
  value: string | Uint8Array | readonly (number | string)[],
): RecordStep<Uint8Array, Uint8Array | undefined> {
  const parts = typeof value === "string" ? [value] : value instanceof Uint8Array ? [value] : value
  const out: number[] = []
  for (const part of parts) {
    if (typeof part === "number") out.push(part)
    else if (typeof part === "string") {
      const bytes = new Uint8Array(utf8ByteLength(part))
      encodeUtf8Into(part, bytes)
      out.push(...bytes)
    } else out.push(...part)
  }
  return new ContentsStep(Uint8Array.from(out))
}

/** What `oneOf` chooses between: a step for each value of what it switches on */
export type RecordCases =
  | ReadonlyMap<unknown, Readable>
  | { readonly [key: string | number]: Readable }

type CaseOf<Cases> = Cases extends ReadonlyMap<unknown, infer Case> ? Case : Cases[keyof Cases]

/** Options for `oneOf` */
export type OneOfOptions = {
  /** The step when no case matches. Without one, the rest of the input, as bytes. */
  readonly default?: Readable
}

/** A key of `oneOf`'s cases as it compares: a safe integer as a number, whatever its type */
function caseKey(key: unknown): unknown {
  if (
    typeof key === "bigint" &&
    key >= BigInt(Number.MIN_SAFE_INTEGER) &&
    key <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(key)
  }
  return key
}

/** One of several steps, chosen by the value of an earlier step */
class OneOfStep extends RecordStep<unknown, unknown> {
  readonly #on: ValueRef
  readonly #cases: ReadonlyMap<unknown, RecordStep<unknown, unknown>>
  readonly #default: RecordStep<unknown, unknown>
  constructor(on: string | ValueRef, cases: RecordCases, options: OneOfOptions = {}) {
    super()
    const ref = typeof on === "string" ? ([on] as const) : on
    if (!(typeof ref === "function" || isStepRef(ref))) {
      throw new TypeError(
        "on must be a step name, [step, field], or a function of the earlier steps",
      )
    }
    if (typeof cases !== "object" || cases === null) {
      throw new TypeError("cases must be a Map or an object")
    }
    const found = new Map<unknown, RecordStep<unknown, unknown>>()
    const entries: Iterable<readonly [unknown, Readable]> =
      cases instanceof Map ? cases : Object.entries(cases)
    for (const [key, of] of entries) {
      // An object's keys are strings: one that spells an integer is that integer
      const k =
        cases instanceof Map || !/^-?(0|[1-9]\d*)$/.test(key as string)
          ? key
          : Number.isSafeInteger(Number(key))
            ? Number(key)
            : BigInt(key as string)
      found.set(caseKey(k), toStep(of))
    }
    this.#on = ref
    this.#cases = found
    this.#default = options.default === undefined ? rest() : toStep(options.default)
  }
  #choose(values: StepValues): RecordStep<unknown, unknown> {
    return this.#cases.get(caseKey(refValue(values, this.#on))) ?? this.#default
  }
  measure(data: Uint8Array, at: number, before: StepValues, context: ReadContext): number {
    return this.#choose(before).measure(data, at, before, context)
  }
  read(
    data: Uint8Array,
    at: number,
    length: number,
    before: StepValues,
    context: ReadContext,
  ): unknown {
    return this.#choose(before).read(data, at, length, before, context)
  }
  prepare(value: unknown, input: StepValues = NO_VALUES): PreparedStep {
    if (refValue(input, this.#on) === undefined) {
      throw new TypeError(`Choosing the case needs ${refText(this.#on)}`)
    }
    return this.#choose(input).prepare(value, input)
  }
  override references(): readonly StepReference[] {
    const result: StepReference[] = [{ ref: this.#on, fills: false }]
    for (const step of [...this.#cases.values(), this.#default]) result.push(...step.references())
    return result
  }
}

/**
 * One of several steps, chosen by the value of an earlier step, like Kaitai Struct's `switch-on` or
 * a tagged union. `on` is the name of an earlier step (a scalar), `[step, field]`, or a function of
 * the earlier steps' values. Its value is looked up in `cases`: a `Map`, or an object whose keys
 * are the values (an integer value, number or bigint, matches its decimal key). With no match, the
 * step is `options.default`, or else the rest of the input as bytes (so put it in a `sized` step,
 * unless it ends the input).
 *
 * Writing chooses the case by the value given for `on`, which must be there.
 *
 * @example
 *   const Chunk = defineRecord({
 *     length: u32,
 *     type: u32,
 *     data: sized(oneOf("type", { 1: JsonChunk, 2: BinChunk }), { byteLength: ["length"] }),
 *   })
 */
export function oneOf<
  const Cases extends RecordCases,
  Default extends Readable | undefined = undefined,
>(
  on: string | ValueRef,
  cases: Cases,
  options?: { readonly default?: Default },
): RecordStep<
  ReadValue<CaseOf<Cases>> | (Default extends Readable ? ReadValue<Default> : Uint8Array),
  WriteValue<CaseOf<Cases>> | (Default extends Readable ? WriteValue<Default> : Uint8Array)
> {
  return new OneOfStep(on, cases, options as OneOfOptions) as never
}

/**
 * How many times a step repeats: a number; `[step]` or `[step, field]`, an earlier step of the same
 * record, written for you when the record is written; a function of the earlier steps' values; or
 * `"eos"`, to the end of the input
 */
export type CountRef = number | StepRef | ((before: any) => number | bigint) | "eos"

/** Options for `repeat` */
export type RepeatOptions = {
  readonly count: CountRef
}

/** The size of every value of `step`, if they all have the same */
function fixedByteLength(step: RecordStep<unknown, unknown>): number | undefined {
  if (step instanceof StructStep) return step.byteLength
  if (step instanceof ScalarStep) return step.type.BYTE_LENGTH
  if (step instanceof ContentsStep) return step.bytes.length
  return undefined
}

/** A step again and again */
class RepeatStep<Out, In> extends RecordStep<Out[], readonly In[]> {
  readonly #item: RecordStep<Out, In>
  readonly #count: CountRef
  readonly #fixed: number | undefined
  constructor(of: Readable, options: RepeatOptions) {
    super()
    const count = options?.count
    if (!(
      typeof count === "function" ||
      count === "eos" ||
      (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) ||
      isStepRef(count)
    )) {
      throw new TypeError(
        'count must be a non-negative integer, [step], [step, field], a function of the earlier steps, or "eos"',
      )
    }
    this.#item = toStep(of) as RecordStep<Out, In>
    this.#count = count
    this.#fixed = fixedByteLength(this.#item)
  }
  #countFrom(before: StepValues): number {
    return sizeFrom(this.#count as Exclude<CountRef, "eos">, before, "count")
  }
  measure(data: Uint8Array, at: number, before: StepValues, context: ReadContext): number {
    const eos = this.#count === "eos"
    if (eos && !context.atEnd) return -1
    const count = eos ? -1 : this.#countFrom(before)
    const fixed = this.#fixed
    if (fixed !== undefined) {
      if (!eos) {
        const n = count * fixed
        return at + n <= data.length ? n : -1
      }
      const n = data.length - at
      if (n > 0 && (fixed === 0 || n % fixed !== 0)) {
        throw new RecordError("length", `${n} bytes are not a whole number of ${fixed}-byte items`)
      }
      return n
    }
    const item = this.#item
    const sizes = context.sizes
    let position = at
    for (let i = 0; eos ? position < data.length : i < count; i++) {
      const slot = context.count++
      const m = item.measure(data, position, before, context)
      if (m < 0) return -1
      if (m === 0 && eos) {
        throw new RecordError("length", "An item of no bytes would repeat to the end forever")
      }
      sizes[slot] = m
      position += m
    }
    return position - at
  }
  read(
    data: Uint8Array,
    at: number,
    length: number,
    before: StepValues,
    context: ReadContext,
  ): Out[] {
    const item = this.#item
    const fixed = this.#fixed
    const eos = this.#count === "eos"
    const items: Out[] = []
    if (fixed !== undefined) {
      const count = eos ? (fixed === 0 ? 0 : length / fixed) : this.#countFrom(before)
      for (let i = 0; i < count; i++) {
        items.push(item.read(data, at + i * fixed, fixed, before, context))
      }
      return items
    }
    const end = at + length
    const count = eos ? Infinity : this.#countFrom(before)
    let position = at
    while (eos ? position < end : items.length < count) {
      const m = context.sizes[context.next++]!
      items.push(item.read(data, position, m, before, context))
      position += m
    }
    return items
  }
  prepare(values: readonly In[], input?: StepValues): PreparedStep {
    if (!Array.isArray(values)) throw new TypeError("A repeated value must be an array")
    const count = this.#count
    if (typeof count === "number" && values.length !== count) {
      throw new RecordError("length", `${values.length} items, but the count is ${count}`)
    }
    const item = this.#item
    let fills = fillsFor(count, values.length, "the number of items")
    let byteLength = 0
    const prepared = values.map((value: In, i) => {
      let p: PreparedStep
      try {
        p = item.prepare(value, input)
      } catch (error) {
        if (error instanceof Error) error.message = `[${i}]: ${error.message}`
        throw error
      }
      byteLength += p.byteLength
      fills = joinFills(fills, p.fills)
      return p
    })
    return {
      byteLength,
      fills,
      write: (target, at, wanted) => {
        const written: unknown[] = []
        let position = at
        for (const p of prepared) {
          const value = p.write(target, position, wanted)
          if (wanted) written.push(value)
          position += p.byteLength
        }
        return wanted ? written : undefined
      },
    }
  }
  override references(): readonly StepReference[] {
    return [...referencesFor(this.#count), ...this.#item.references()]
  }
}

/**
 * A step again and again, like Kaitai Struct's `repeat`: `count` times (a number, an earlier step,
 * or computed), or with `count: "eos"`, to the end of the input. Reading gives an array; writing
 * takes one, and with `[step]` or `[step, field]`, sets that to its length.
 */
export function repeat<T extends Readable>(
  of: T,
  options: RepeatOptions,
): RecordStep<ReadValue<T>[], readonly WriteValue<T>[]> {
  return new RepeatStep(of, options) as never
}

/** The steps of a record, by name, in order */
export type RecordSteps = { readonly [name: string]: Readable }

/** What reading a record with `Steps` gives: each step's value, by name */
export type RecordValue<Steps> = { readonly [K in keyof Steps]: ReadValue<Steps[K]> }

/**
 * Steps that may be left out when writing: struct classes and scalar types, written as zeros (or
 * filled in, for a size), and steps that take `undefined`
 */
type OptionalStep<T> =
  T extends RecordStep<any, infer In> ? (undefined extends In ? true : false) : true

/** What writing a record with `Steps` takes: each step's value, by name */
export type RecordInput<Steps> = {
  readonly [K in keyof Steps as OptionalStep<Steps[K]> extends true ? K : never]?: WriteValue<
    Steps[K]
  >
} & {
  readonly [K in keyof Steps as OptionalStep<Steps[K]> extends true ? never : K]: WriteValue<
    Steps[K]
  >
}

/** Options for `defineRecord` */
export type DefineRecordOptions = {
  /** The record's documentation */
  readonly doc?: string
  /** Each step's documentation, by name */
  readonly stepDocs?: { readonly [name: string]: string }
}

/** A record type, from `defineRecord` */
export class RecordType<Steps extends RecordSteps> extends RecordStep<
  RecordValue<Steps>,
  RecordInput<Steps>
> {
  readonly steps: readonly (readonly [name: string, step: RecordStep<unknown, unknown>])[]
  /** The record's documentation, and its steps' (in `fields`), from `defineRecord`'s options */
  readonly docs: StructDocs | undefined
  readonly #names: readonly string[]
  readonly #indexes: ReadonlyMap<string, number>
  readonly #template: Readonly<Record<string, undefined>>
  readonly #steps: readonly RecordStep<unknown, unknown>[]
  /**
   * For each step, whether later steps need its value while the record is measured: all of them
   * before a step that refers to a function of them
   */
  readonly #needed: readonly boolean[]
  readonly #anyNeeded: boolean
  /** Whether a step refers to a function of the earlier steps, which writing must check */
  readonly #computed: boolean

  constructor(steps: Steps, options: DefineRecordOptions = {}) {
    super()
    const list: [string, RecordStep<unknown, unknown>][] = []
    const indexes = new Map<string, number>()
    const needed: boolean[] = []
    let computed = false
    for (const name of Object.keys(steps)) {
      if (/^(0|[1-9]\d*)$/.test(name)) {
        throw new TypeError(`Step name ${name} looks like an index, which objects put first`)
      }
      const step = toStep(steps[name]!)
      for (const { ref, fills } of step.references()) {
        if (typeof ref === "function") {
          needed.fill(true)
          computed = true
          continue
        }
        const [stepName, field] = ref
        const index = indexes.get(stepName)
        if (index === undefined) {
          throw new TypeError(`${name} refers to ${stepName}, which is not an earlier step`)
        }
        const target = list[index]![1]
        if (fills) {
          if (field === undefined) {
            if (!(target instanceof ScalarStep)) {
              throw new TypeError(`${name} refers to ${stepName}, which is not a scalar step`)
            }
          } else {
            if (!(target instanceof StructStep)) {
              throw new TypeError(
                `${name} refers to ${stepName}.${field}, but ${stepName} is not a struct step`,
              )
            }
            const descriptor = findDescriptor(target.ctor.prototype, field)
            if (descriptor === undefined || typeof descriptor.set !== "function") {
              throw new TypeError(`${stepName} has no field ${field} that can be set`)
            }
          }
        }
        needed[index] = true
      }
      indexes.set(name, list.length)
      list.push([name, step])
      needed.push(false)
    }
    this.steps = list
    const { doc, stepDocs } = options
    this.docs =
      doc === undefined && stepDocs === undefined
        ? undefined
        : Object.freeze({
            ...(doc === undefined ? {} : { doc }),
            fields: Object.freeze({ ...stepDocs }),
          })
    this.#names = list.map(([name]) => name)
    this.#indexes = indexes
    this.#template = Object.fromEntries(list.map(([name]) => [name, undefined]))
    this.#steps = list.map(([, step]) => step)
    this.#needed = needed
    this.#anyNeeded = needed.includes(true)
    this.#computed = computed
  }

  measure(data: Uint8Array, at: number, _before: StepValues, context: ReadContext): number {
    const steps = this.#steps
    const sizes = context.sizes
    const values: Record<string, unknown> = this.#anyNeeded ? {} : NO_VALUES
    let position = at
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!
      const slot = context.count++
      const n = step.measure(data, position, values, context)
      if (n < 0) return -1
      sizes[slot] = n
      if (this.#needed[i]) {
        // Read it now, from the sizes it has just found
        const next = context.next
        context.next = slot + 1
        values[this.#names[i]!] = step.read(data, position, n, values, context)
        context.next = next
      }
      position += n
    }
    return position - at
  }

  read(
    data: Uint8Array,
    at: number,
    _length: number,
    _before: StepValues,
    context: ReadContext,
  ): RecordValue<Steps> {
    const steps = this.#steps
    const names = this.#names
    const sizes = context.sizes
    // From a template, so every value of this record type starts with its properties in order
    const values: Record<string, unknown> = { ...this.#template }
    let position = at
    for (let i = 0; i < steps.length; i++) {
      const n = sizes[context.next++]!
      values[names[i]!] = steps[i]!.read(data, position, n, values, context)
      position += n
    }
    return values as RecordValue<Steps>
  }

  prepare(value: RecordInput<Steps>): PreparedStep {
    if (typeof value !== "object" || value === null) {
      throw new TypeError("A record value must be an object of step values")
    }
    const input = value as Record<string, unknown>
    const names = this.#names
    const steps = this.#steps
    const prepared = steps.map((step, i) => {
      try {
        return step.prepare(input[names[i]!], input)
      } catch (error) {
        if (error instanceof Error) error.message = `${names[i]}: ${error.message}`
        throw error
      }
    })
    // Fill in the values that later steps' sizes and counts come from
    // Filled fields of struct steps, set once they are written, and computed values, checked then
    let done: (StepFill & { readonly ref: StepRef })[] | undefined
    let checks: StepFill[] | undefined
    for (let i = 0; i < prepared.length; i++) {
      const fills = prepared[i]!.fills
      if (fills === undefined) continue
      for (const fill of fills) {
        const { ref, value: n } = fill
        if (typeof ref === "function") {
          ;(checks ??= []).push({ ...fill, what: `${names[i]}: ${fill.what}` })
          continue
        }
        const given = refValue(input, ref)
        const earlier = done?.find((d) => d.ref[0] === ref[0] && d.ref[1] === ref[1])?.value
        if (
          (given !== undefined && Number(given) !== n) ||
          (earlier !== undefined && earlier !== n)
        ) {
          throw new RecordError(
            "length",
            `${ref.join(".")} is ${Number(given ?? earlier)}, but ${names[i]}: ${fill.what} is ${n}`,
          )
        }
        ;(done ??= []).push(fill as StepFill & { readonly ref: StepRef })
        if (ref.length === 1) {
          const index = this.#indexes.get(ref[0])!
          const scalar = steps[index] as ScalarStep<unknown>
          prepared[index] = scalar.prepare(scalar.fromNumber(n))
        }
      }
    }
    let byteLength = 0
    for (const p of prepared) byteLength += p.byteLength
    return {
      byteLength,
      write: (target, at, wanted) => {
        // The values as written, only where a length field or a computed size needs them
        const keep = wanted || this.#computed
        const written: Record<string, unknown> = keep ? { ...this.#template } : {}
        const needed = this.#needed
        let position = at
        for (let i = 0; i < prepared.length; i++) {
          const value = prepared[i]!.write(target, position, keep || needed[i]!)
          if (keep || needed[i]) written[names[i]!] = value
          position += prepared[i]!.byteLength
        }
        if (done !== undefined) {
          for (const { ref, value } of done) {
            if (ref.length === 2) (written[ref[0]] as Record<string, unknown>)[ref[1]] = value
          }
        }
        if (checks !== undefined) {
          for (const { ref, value, what } of checks) {
            const expected = sizeFrom(ref, written, what)
            if (expected !== value) {
              throw new RecordError(
                "length",
                `${what} is ${value}, but it is computed as ${expected}`,
              )
            }
          }
        }
        return keep ? written : undefined
      },
    }
  }
}

/** The values passed to steps when no step needs any */
const NO_VALUES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>

function findDescriptor(proto: object | null, key: string): PropertyDescriptor | undefined {
  for (let p = proto; p !== null; p = Object.getPrototypeOf(p) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(p, key)
    if (descriptor) return descriptor
  }
  return undefined
}

/**
 * Define a record: steps read and written one after another. Reading gives an object with each
 * step's value by name: a struct view (of a copy of the bytes), a scalar value, a string, or bytes.
 * Its type is read-only, but the object is not frozen, which would cost about a tenth of the time
 * it takes to read. Writing takes an object of the same shape; struct steps may be left out or
 * given only some fields (the rest are zero).
 *
 * Steps whose size the record gives (`sized`, `str`, and `strz` with a `byteLength`) or count
 * (`repeat`) can take it from an earlier step, `[step]` (a scalar step) or `[step, field]` (a field
 * of a struct step), which writing fills in for you. Writing may leave out struct and scalar steps
 * (written as zeros, or filled in) and `contents`.
 *
 * @example
 *   class Header extends defineStruct({ version: u8(0), length: u16(1) }) {
 *     static BYTE_LENGTH = 3
 *   }
 *   const Entry = defineRecord({
 *     head: Header,
 *     name: strz(),
 *     body: sized({ byteLength: ["head", "length"] }),
 *   })
 *   const bytes = encodeRecord(Entry, { head: { version: 1 }, name: "a.txt", body }) // sets length
 *   const entry = decodeRecord(Entry, bytes)
 *
 * @param steps The steps, in order: struct classes with a static `BYTE_LENGTH`, scalar types such
 *   as `u32`, `strz()`, `str(...)`, `sized(...)`, `rest()`, `contents(...)`, `oneOf(...)`,
 *   `repeat(...)`, or other records
 * @param options The record's documentation, and its steps'
 */
export function defineRecord<const Steps extends RecordSteps>(
  steps: Steps,
  options?: DefineRecordOptions,
): RecordType<Steps> {
  return new RecordType(steps, options)
}

const structSteps = new WeakMap<object, RecordStep<unknown, unknown>>()

/** The step for something a reader can read */
function toStep<T extends Readable>(type: T): RecordStep<ReadValue<T>, WriteValue<T>> {
  if (type instanceof RecordStep) return type as RecordStep<ReadValue<T>, WriteValue<T>>
  if (
    (typeof type === "function" || typeof type === "object") &&
    type !== null &&
    typeof (type as ScalarType<unknown>).decode === "function" &&
    typeof (type as ScalarType<unknown>).encode === "function"
  ) {
    let step = structSteps.get(type)
    if (step === undefined) {
      step = new ScalarStep(type as ScalarType<unknown>)
      structSteps.set(type, step)
    }
    return step as RecordStep<ReadValue<T>, WriteValue<T>>
  }
  if (typeof type === "function" && type.prototype instanceof Struct) {
    let step = structSteps.get(type)
    if (step === undefined) {
      step = new StructStep(type as StructClass<object>)
      structSteps.set(type, step)
    }
    return step as RecordStep<ReadValue<T>, WriteValue<T>>
  }
  throw new TypeError("Expected a record step, a struct class, or a scalar type")
}

// -----------------------------------------------------------------------------------------------
// Reading

/** Options for reading records */
export type RecordReaderOptions = {
  /**
   * The longest record the reader takes, in bytes. A longer one throws a `RecordError` with reason
   * `"too-long"` rather than being buffered without end (a `strz` with no zero byte, say). Default
   * 1 MiB.
   */
  readonly maxRecordLength?: number
}

function newContext(): ReadContext {
  return {
    found: new Map(),
    finished: [],
    searched: new Map(),
    atEnd: false,
    sizes: [],
    count: 0,
    next: 0,
  }
}

/**
 * Reads records, and anything else a record step can be, from bytes pushed into it in chunks of any
 * size. Ask for what comes next with `tryRead`: it gives the value, or `undefined` if more bytes
 * are needed, and then reads nothing. What it gives is copied out of the input.
 *
 * The reader may keep a pushed chunk until its bytes are read: do not change a chunk after pushing
 * it.
 *
 * After a `RecordError`, the reader is where it was before the failed read; `skip` can move past
 * the bad bytes, where the format allows that.
 */
export class RecordReader {
  #buffer: Uint8Array = new Uint8Array(0)
  #start = 0
  #end = 0
  /** Whether `#buffer` is the reader's own, rather than a chunk it was given */
  #owned = false
  #ended = false
  #context: ReadContext = newContext()
  readonly #slab = new Slab()
  readonly #maxRecordLength: number

  constructor(options: RecordReaderOptions = {}) {
    const max = options.maxRecordLength ?? 1 << 20
    if (!(Number.isSafeInteger(max) && max > 0)) {
      throw new RangeError("maxRecordLength must be a positive integer")
    }
    this.#maxRecordLength = max
  }

  /** Bytes pushed but not yet read */
  get bufferedByteLength(): number {
    return this.#end - this.#start
  }

  /** Whether `end` has been called and every byte read */
  get done(): boolean {
    return this.#ended && this.#end === this.#start
  }

  /** Add bytes */
  push(chunk: Uint8Array): void {
    if (this.#ended) throw new TypeError("Cannot push after end()")
    const length = chunk.length
    if (length === 0) return
    const unread = this.#end - this.#start
    if (unread === 0) {
      this.#buffer = chunk
      this.#start = 0
      this.#end = length
      this.#owned = false
      return
    }
    if (!this.#owned || this.#end + length > this.#buffer.length) {
      const capacity = this.#owned ? this.#buffer.length : 0
      const target =
        this.#owned && unread + length <= capacity
          ? this.#buffer
          : new Uint8Array(Math.max(capacity * 2, unread + length, 4096))
      if (target === this.#buffer) target.copyWithin(0, this.#start, this.#end)
      else target.set(this.#buffer.subarray(this.#start, this.#end))
      this.#buffer = target
      this.#start = 0
      this.#end = unread
      this.#owned = true
    }
    this.#buffer.set(chunk, this.#end)
    this.#end += length
  }

  /** Say that no more bytes will come: a record cut short then throws rather than waiting */
  end(): void {
    this.#ended = true
  }

  /**
   * Read the next `type` (a record, a struct class with a `BYTE_LENGTH`, a scalar type, or a step
   * such as `strz()`): its value, copied out of the input; or `undefined` if the bytes so far end
   * before it does (and nothing is read), or if the input has ended and every byte has been read.
   *
   * @throws {RecordError} If the input has ended partway through it (`"truncated"`), it is longer
   *   than `maxRecordLength` (`"too-long"`), or it gives a length that is not valid (`"length"`)
   */
  tryRead<T extends Readable>(type: T): ReadValue<T> | undefined {
    const values = this.#read(toStep(type), 1)
    return values.length === 0 ? undefined : values[0]
  }

  /**
   * Read every whole `type` there is so far. They are measured first and then copied out together,
   * which costs less per value than `tryRead` for each.
   *
   * @throws {RecordError} As `tryRead` does, but only if no value could be read before the error
   */
  readAll<T extends Readable>(type: T): ReadValue<T>[] {
    return this.#read(toStep(type), Infinity)
  }

  /** Read up to `limit` values of `step` */
  #read<T>(step: RecordStep<T, unknown>, limit: number): T[] {
    const data = this.#buffer.subarray(this.#start, this.#end)
    const context = this.#context
    context.atEnd = this.#ended
    context.count = 0
    const max = this.#maxRecordLength
    // For each value: its position, its size, and its first entry in `context.sizes`
    const found: number[] = []
    let position = 0
    let error: RecordError | undefined
    while (found.length < 3 * limit && position < data.length) {
      const first = context.count
      context.finished.length = 0
      let n: number
      try {
        n = step.measure(data, position, NO_VALUES, context)
      } catch (e) {
        // Read what came before; the error comes again from the next read
        if (found.length > 0) break
        throw e
      }
      if (n < 0) {
        // Keep what the scans found, for the next attempt once more bytes arrive
        const finished = context.finished
        for (let i = 0; i < finished.length; i += 2)
          context.found.set(finished[i]!, finished[i + 1]!)
        const available = data.length - position
        if (context.atEnd) {
          error = new RecordError("truncated", `Input ended partway through, ${available} bytes in`)
        } else if (available >= max) {
          error = new RecordError("too-long", `Record is over ${max} bytes`)
        }
        break
      }
      if (n > max) {
        error = new RecordError("too-long", `Record of ${n} bytes is over ${max}`)
        break
      }
      found.push(position, n, first)
      position += n
      // A value of no bytes (`rest()` at the end, say) is read once, not forever
      if (n === 0) break
    }
    if (found.length === 0) {
      if (error !== undefined) throw error
      return []
    }
    const copy = this.#slab.take(position)
    copy.set(data.subarray(0, position))
    const values: T[] = []
    for (let i = 0; i < found.length; i += 3) {
      context.next = found[i + 2]!
      values.push(step.read(copy, found[i]!, found[i + 1]!, NO_VALUES, context))
    }
    this.#consume(position)
    return values
  }

  /** Move past `byteLength` bytes without reading them, such as past a record that could not be read */
  skip(byteLength: number): void {
    if (!(Number.isSafeInteger(byteLength) && byteLength >= 0)) {
      throw new RangeError("byteLength must be a non-negative integer")
    }
    if (byteLength > this.#end - this.#start) {
      throw new RangeError(`Only ${this.#end - this.#start} bytes to skip`)
    }
    this.#consume(byteLength)
  }

  #consume(byteLength: number): void {
    if (byteLength === 0) return
    this.#start += byteLength
    // Positions in the context are from the old start: scans start again from the new one
    const context = this.#context
    if (context.found.size > 0) context.found.clear()
    if (context.searched.size > 0) context.searched.clear()
    if (this.#start === this.#end && !this.#owned) {
      // Let go of the caller's chunk
      this.#buffer = new Uint8Array(0)
      this.#start = this.#end = 0
    }
  }
}

/**
 * As much of a `ReadableStream` as reading records needs, declared here because the library's types
 * do not include the DOM's: a DOM or Node `ReadableStream` is one. A stream without async iteration
 * (older Safari) is read through its reader.
 */
export interface ReadableStreamLike<T> {
  getReader(): {
    read(): Promise<{ done: false; value: T } | { done: true; value?: unknown }>
    cancel(): Promise<void>
  }
}

/** An async iterator of chunks, from a `ReadableStream` or any async iterable */
function chunksOf(
  source: AsyncIterable<Uint8Array> | ReadableStreamLike<Uint8Array>,
): AsyncIterator<Uint8Array> {
  if (Symbol.asyncIterator in source) {
    return (source as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
  }
  // A ReadableStream without async iteration (older Safari)
  const reader = (source as ReadableStreamLike<Uint8Array>).getReader()
  return {
    next: async () => {
      const { done, value } = await reader.read()
      return done ? { done: true, value: undefined } : { done: false, value }
    },
    return: async () => {
      await reader.cancel()
      return { done: true, value: undefined }
    },
  }
}

/**
 * Reads records from a stream of chunks, as `RecordReader` does from chunks pushed into it. It
 * waits for more input only when what it holds ends before the value asked for: `readMany` gives
 * everything that is already there, with one wait at most, which costs far less per record than a
 * `read` for each.
 */
export class AsyncRecordReader {
  readonly #reader: RecordReader
  readonly #chunks: AsyncIterator<Uint8Array>
  #ended = false

  constructor(
    source: AsyncIterable<Uint8Array> | ReadableStreamLike<Uint8Array>,
    options?: RecordReaderOptions,
  ) {
    this.#reader = new RecordReader(options)
    this.#chunks = chunksOf(source)
  }

  /**
   * Read the next `type`, waiting for input as needed. Gives `undefined` if the input has ended,
   * with every byte read.
   *
   * @throws {RecordError} As `RecordReader.tryRead` does
   */
  async read<T extends Readable>(type: T): Promise<ReadValue<T> | undefined> {
    for (;;) {
      const value = this.#reader.tryRead(type)
      if (value !== undefined || this.#reader.done) return value
      await this.#fill()
    }
  }

  /**
   * Read every whole `type` there is, waiting for input only if there is none. Gives an empty array
   * once the input has ended, with every byte read.
   */
  async readMany<T extends Readable>(type: T): Promise<ReadValue<T>[]> {
    for (;;) {
      const values = this.#reader.readAll(type)
      if (values.length > 0 || this.#reader.done) return values
      await this.#fill()
    }
  }

  /** Stop reading the source */
  async cancel(): Promise<void> {
    await this.#chunks.return?.()
    this.#reader.end()
  }

  async #fill(): Promise<void> {
    if (this.#ended) return
    const { done, value } = await this.#chunks.next()
    if (done) {
      this.#ended = true
      this.#reader.end()
    } else {
      this.#reader.push(value)
    }
  }
}

// -----------------------------------------------------------------------------------------------
// Writing

/**
 * Writes records, and anything else a record step can be, one after another into a buffer of its
 * own that grows as needed. `take` hands over what has been written.
 */
export class RecordWriter {
  #buffer = new Uint8Array(0)
  #length = 0

  /** Bytes written and not yet taken */
  get byteLength(): number {
    return this.#length
  }

  /**
   * Write `value` as `type`
   *
   * @throws {RecordError} If the value cannot be written as `type` says: a `strz` containing a
   *   zero, or a length field that does not match its `sized` step (`"value"` or `"length"`)
   */
  write<T extends Readable>(type: T, value: WriteValue<T>): void {
    const prepared = toStep(type).prepare(value)
    const needed = this.#length + prepared.byteLength
    if (needed > this.#buffer.length) {
      const next = new Uint8Array(Math.max(this.#buffer.length * 2, needed, 4096))
      next.set(this.#buffer.subarray(0, this.#length))
      this.#buffer = next
    }
    // If it throws, nothing counts as written; the bytes it wrote are zeroed for the next write
    try {
      prepared.write(this.#buffer, this.#length, false)
    } catch (error) {
      this.#buffer.fill(0, this.#length, needed)
      throw error
    }
    this.#length = needed
  }

  /** The bytes written so far. The writer starts a new buffer for what it writes next. */
  take(): Uint8Array {
    const out = this.#buffer.subarray(0, this.#length)
    this.#buffer = new Uint8Array(0)
    this.#length = 0
    return out
  }
}

// -----------------------------------------------------------------------------------------------
// Helpers

/**
 * Read one `type` from `bytes`, which must hold exactly that
 *
 * @throws {RecordError} If `bytes` end before it does (`"truncated"`) or go on after it
 *   (`"trailing"`), or a length in it is not valid
 */
export function decodeRecord<T extends Readable>(
  type: T,
  bytes: Uint8Array,
  options?: RecordReaderOptions,
): ReadValue<T> {
  const reader = new RecordReader({ maxRecordLength: Number.MAX_SAFE_INTEGER, ...options })
  reader.push(bytes)
  reader.end()
  const value = reader.tryRead(type)
  if (value === undefined) throw new RecordError("truncated", "No bytes to read")
  if (reader.bufferedByteLength > 0) {
    throw new RecordError("trailing", `${reader.bufferedByteLength} bytes after the record`)
  }
  return value
}

/** Read `type` again and again from `bytes`, to the end */
export function decodeRecords<T extends Readable>(
  type: T,
  bytes: Uint8Array,
  options?: RecordReaderOptions,
): ReadValue<T>[] {
  const reader = new RecordReader(options)
  reader.push(bytes)
  reader.end()
  // At the end of input, a record cut short throws
  return reader.readAll(type)
}

/** Write `value` as `type`, into a buffer of exactly its size */
export function encodeRecord<T extends Readable>(type: T, value: WriteValue<T>): Uint8Array {
  const prepared = toStep(type).prepare(value)
  const out = new Uint8Array(prepared.byteLength)
  prepared.write(out, 0, false)
  return out
}

/** Read `type` again and again from a stream of chunks, to the end */
export async function* decodeRecordsAsync<T extends Readable>(
  type: T,
  source: AsyncIterable<Uint8Array> | ReadableStreamLike<Uint8Array>,
  options?: RecordReaderOptions,
): AsyncGenerator<ReadValue<T>, void, undefined> {
  const reader = new AsyncRecordReader(source, options)
  for (;;) {
    const values = await reader.readMany(type)
    if (values.length === 0) return
    yield* values
  }
}

/** The part of `TransformStreamDefaultController` that the transformers use */
export interface RecordStreamController<O> {
  enqueue(chunk: O): void
}

/** A transformer for `new TransformStream(...)` */
export interface RecordTransformer<I, O> {
  transform(chunk: I, controller: RecordStreamController<O>): void
  flush(controller: RecordStreamController<O>): void
}

/**
 * A transformer that reads `type` again and again from a stream of byte chunks: `new
 * TransformStream(recordDecodeTransformer(Entry))`. It enqueues each value as it is read.
 */
export function recordDecodeTransformer<T extends Readable>(
  type: T,
  options?: RecordReaderOptions,
): RecordTransformer<Uint8Array, ReadValue<T>> {
  const reader = new RecordReader(options)
  return {
    transform(chunk, controller) {
      reader.push(chunk)
      for (const value of reader.readAll(type)) controller.enqueue(value)
    },
    flush(controller) {
      reader.end()
      // A record cut short throws, which errors the stream
      for (const value of reader.readAll(type)) controller.enqueue(value)
    },
  }
}

/**
 * A transformer that writes each value as `type`: `new
 * TransformStream(recordEncodeTransformer(Entry))`. It enqueues one chunk per value.
 */
export function recordEncodeTransformer<T extends Readable>(
  type: T,
): RecordTransformer<WriteValue<T>, Uint8Array> {
  return {
    transform(value, controller) {
      controller.enqueue(encodeRecord(type, value))
    },
    flush() {},
  }
}
