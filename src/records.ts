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
import { Struct, structBytes } from "./core.ts"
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
   * Write the value at `at` in `target`, which is zeroed. If `wanted`, return the value as written
   * (a record needs a struct step's view to fill in a length field), else whatever costs least.
   */
  write(target: Uint8Array, at: number, wanted: boolean): unknown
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
  /** Get `value` ready to write */
  abstract prepare(value: In): PreparedStep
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
class ScalarStep<T> extends RecordStep<T> {
  readonly type: ScalarType<T>
  constructor(type: ScalarType<T>) {
    super()
    this.type = type
  }
  measure(data: Uint8Array, at: number): number {
    const n = this.type.BYTE_LENGTH
    return at + n <= data.length ? n : -1
  }
  read(data: Uint8Array, at: number): T {
    return this.type.decode(dataViewOf(data.buffer), data.byteOffset + at)
  }
  prepare(value: T): PreparedStep {
    return {
      byteLength: this.type.BYTE_LENGTH,
      write: (target, at) => {
        this.type.encode(dataViewOf(target.buffer), target.byteOffset + at, value)
        return value
      },
    }
  }
}

/**
 * Where a step's size comes from: a number; `[step, field]`, a field of an earlier struct step of
 * the same record (written for you when the record is written); a function of the earlier steps'
 * values (checked when the record is written); or `"rest"`, the rest of the input
 */
export type ByteLengthRef =
  | number
  | readonly [step: string, field: string]
  | ((before: any) => number | bigint)
  | "rest"

function checkByteLengthRef(ref: unknown): ByteLengthRef {
  const valid =
    typeof ref === "function" ||
    ref === "rest" ||
    (typeof ref === "number" && Number.isSafeInteger(ref) && ref >= 0) ||
    (Array.isArray(ref) &&
      ref.length === 2 &&
      typeof ref[0] === "string" &&
      typeof ref[1] === "string")
  if (!valid) {
    throw new TypeError(
      'byteLength must be a non-negative integer, [step, field], a function of the earlier steps, or "rest"',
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
    const ref = this.byteLengthRef as Exclude<ByteLengthRef, "rest">
    const raw =
      typeof ref === "number"
        ? ref
        : typeof ref === "function"
          ? ref(before)
          : (before[ref[0]] as Record<string, unknown> | undefined)?.[ref[1]]
    const n = typeof raw === "bigint" ? Number(raw) : raw
    if (!(typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
      throw new RecordError("length", `Invalid byteLength ${String(raw)}`)
    }
    return n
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
  /** `byteLengthRef` without a size of its own: undefined */
  get sizedBy(): ByteLengthRef | undefined {
    return this.#scans ? undefined : this.byteLengthRef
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
      write: (target, at) => {
        encodeUtf8Into(value, target.subarray(at, at + length))
        return value
      },
    }
  }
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
 * With `byteLength: [step, field]`, writing sets that field to the string's size, with a zero byte
 * after it.
 */
export function strz(options?: StrzOptions): RecordStep<string> {
  return new StrzStep(options)
}

/** Options for `sized` */
export type SizedOptions = {
  /** The size in bytes */
  readonly byteLength: ByteLengthRef
}

/** A run of bytes whose size the record gives */
class SizedStep<Out> extends RegionStep<Out, Out | Uint8Array> {
  readonly ctor: StructClass<object> | undefined
  readonly #Maker: ViewMaker<Out> | undefined
  constructor(ctor: StructClass<object> | undefined, options: SizedOptions) {
    super(checkByteLengthRef(options?.byteLength))
    this.ctor = ctor
    this.#Maker = ctor === undefined ? undefined : viewMaker<Out>(ctor)
  }
  /** The step's size, as for a `StrzStep` */
  get sizedBy(): ByteLengthRef {
    return this.byteLengthRef
  }
  read(data: Uint8Array, at: number, length: number): Out {
    const Maker = this.#Maker
    if (Maker === undefined) return data.subarray(at, at + length) as Out
    return viewIn(Maker, data, at, length)
  }
  prepare(value: Out | Uint8Array): PreparedStep {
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
    const ref = this.byteLengthRef
    if (typeof ref === "number" && bytes.length !== ref) {
      throw new RecordError("length", `${bytes.length} bytes, but the size is ${ref}`)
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

/**
 * A run of bytes whose size the record gives: in a field of an earlier step, as a number, computed,
 * or `"rest"` (see `rest`). Reading gives a `Uint8Array`, or with a struct class, a view of that
 * class over the bytes. Writing takes the bytes (or a struct to copy), and with `[step, field]`,
 * sets that field to their length.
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
export function sized(
  ofOrOptions: StructClass<object> | SizedOptions,
  options?: SizedOptions,
): RecordStep<unknown, unknown> {
  return typeof ofOrOptions === "function"
    ? new SizedStep(ofOrOptions, options as SizedOptions)
    : new SizedStep(undefined, ofOrOptions)
}

/**
 * The rest of the input, like Kaitai Struct's `size-eos`: for the end of a record whose input ends
 * where it does, such as a framed payload read with `decodeRecord`. A reader of a stream has it
 * only once the stream has ended. Reading gives a `Uint8Array`, or with a struct class, a view of
 * that class over the bytes.
 */
export function rest(): RecordStep<Uint8Array>
export function rest<Item extends object>(
  of: StructClass<Item>,
): RecordStep<Item, Item | Uint8Array>
export function rest(of?: StructClass<object>): RecordStep<unknown, unknown> {
  return new SizedStep(of, { byteLength: "rest" })
}

/** The steps of a record, by name, in order */
export type RecordSteps = { readonly [name: string]: Readable }

/** What reading a record with `Steps` gives: each step's value, by name */
export type RecordValue<Steps> = { readonly [K in keyof Steps]: ReadValue<Steps[K]> }

/** Steps that may be left out when writing: struct classes, written as zeros */
type OptionalStep<T> = T extends RecordStep<any, any> | ScalarType<any> ? false : true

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

/** A record type, from `defineRecord` */
export class RecordType<Steps extends RecordSteps> extends RecordStep<
  RecordValue<Steps>,
  RecordInput<Steps>
> {
  readonly steps: readonly (readonly [name: string, step: RecordStep<unknown, unknown>])[]
  readonly #names: readonly string[]
  readonly #template: Readonly<Record<string, undefined>>
  readonly #steps: readonly RecordStep<unknown, unknown>[]
  /**
   * For each step, whether later steps need its value while the record is measured: all of them
   * before a step whose size is computed
   */
  readonly #needed: readonly boolean[]
  readonly #anyNeeded: boolean
  /** Steps whose size is a field of an earlier step: their index, and the field */
  readonly #links: readonly {
    readonly index: number
    readonly step: string
    readonly field: string
  }[]
  /** Steps whose size is computed: checked on writing */
  readonly #computed: readonly number[]

  constructor(steps: Steps) {
    super()
    const list: [string, RecordStep<unknown, unknown>][] = []
    const needed: boolean[] = []
    const links: { index: number; step: string; field: string }[] = []
    const computed: number[] = []
    for (const name of Object.keys(steps)) {
      if (/^(0|[1-9]\d*)$/.test(name)) {
        throw new TypeError(`Step name ${name} looks like an index, which objects put first`)
      }
      const step = toStep(steps[name]!)
      const ref = step instanceof StrzStep || step instanceof SizedStep ? step.sizedBy : undefined
      if (typeof ref === "function") {
        needed.fill(true)
        computed.push(list.length)
      } else if (Array.isArray(ref)) {
        const [stepName, field] = ref as readonly [string, string]
        const index = list.findIndex(([n]) => n === stepName)
        const target = list[index]?.[1]
        if (!(target instanceof StructStep)) {
          throw new TypeError(
            `${name}'s byteLength refers to ${stepName}, which is not an earlier struct step`,
          )
        }
        const descriptor = findDescriptor(target.ctor.prototype, field)
        if (descriptor === undefined || typeof descriptor.set !== "function") {
          throw new TypeError(`${stepName} has no field ${field} that can be set`)
        }
        needed[index] = true
        links.push({ index: list.length, step: stepName, field })
      }
      list.push([name, step])
      needed.push(false)
    }
    this.steps = list
    this.#names = list.map(([name]) => name)
    this.#template = Object.fromEntries(list.map(([name]) => [name, undefined]))
    this.#steps = list.map(([, step]) => step)
    this.#needed = needed
    this.#anyNeeded = needed.includes(true)
    this.#links = links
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
    const prepared = this.#steps.map((step, i) => {
      try {
        return step.prepare(input[names[i]!])
      } catch (error) {
        if (error instanceof Error) error.message = `${names[i]}: ${error.message}`
        throw error
      }
    })
    for (const { index, step, field } of this.#links) {
      const given = (input[step] as Record<string, unknown> | undefined)?.[field]
      const actual = prepared[index]!.byteLength
      if (given !== undefined && Number(given) !== actual) {
        throw new RecordError(
          "length",
          `${step}.${field} is ${Number(given)}, but ${names[index]} is ${actual} bytes`,
        )
      }
    }
    let byteLength = 0
    for (const p of prepared) byteLength += p.byteLength
    return {
      byteLength,
      write: (target, at, wanted) => {
        // The values as written, only where a length field or a computed size needs them
        const keep = wanted || this.#computed.length > 0
        const written: Record<string, unknown> = keep ? { ...this.#template } : {}
        const needed = this.#needed
        let position = at
        for (let i = 0; i < prepared.length; i++) {
          const value = prepared[i]!.write(target, position, keep || needed[i]!)
          if (keep || needed[i]) written[names[i]!] = value
          position += prepared[i]!.byteLength
        }
        for (const { index, step, field } of this.#links) {
          ;(written[step] as Record<string, unknown>)[field] = prepared[index]!.byteLength
        }
        for (const index of this.#computed) {
          const step = this.#steps[index] as RegionStep<unknown, unknown>
          const expected = step.byteLengthFrom(written)
          if (expected !== prepared[index]!.byteLength) {
            throw new RecordError(
              "length",
              `${names[index]} is ${prepared[index]!.byteLength} bytes, but its byteLength gives ${expected}`,
            )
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
 * Steps whose size the record gives (`sized`, `rest`, and `strz` with a `byteLength`) take it from
 * a field of an earlier struct step, `[step, field]`, which writing fills in for you.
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
 *   as `u32`, `strz()`, `sized(...)`, `rest()`, or other records
 */
export function defineRecord<const Steps extends RecordSteps>(steps: Steps): RecordType<Steps> {
  return new RecordType(steps)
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
