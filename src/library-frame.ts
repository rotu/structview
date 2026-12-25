/**
 * @file From a plan and some bytes to a frame, which says where everything is in those bytes. What
 *   a struct or an array becomes is in library-shapes.ts. The fields that the library places come
 *   first. Then hooks place the others: each its own (`onPlace`), or a struct's `onLayout` all of
 *   them, through `FieldPlace`. Making a struct is the same walk, over bytes that are 0: what each
 *   field is to hold is written as soon as it has a place, so what a hook reads is there.
 */

import {
  arranged,
  checkArrays,
  sizeOf,
  takesRest,
  type ArrayPlan,
  type BasicPlan,
  type Entry,
  type Extent,
  type Hook,
  type ListOptions,
  type Plan,
  type SequencePlan,
  type StructPlan,
} from "./library-plan.ts"
import { START, step } from "./library-step.ts"
import { readValue, writeValue } from "./library-values.ts"

/** A struct, an array or a sequence in some bytes */
export type Frame = StructFrame | ListFrame
export type ListFrame = ArrayFrame | SequenceFrame

export interface StructFrame {
  /** @internal */
  readonly plan: StructPlan
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
  /** Until its hook says where it ends, the most that it can be */
  byteLength: number
  /** @internal Its fields: `undefined` for one that is not there, or has no place yet */
  readonly parts: readonly (Part | undefined)[]
}

/**
 * A field in a struct, or an item in a sequence: where it is, and what is known of it, if its
 * struct's layout is its own
 */
export interface Part extends Extent {
  /** For a struct or an array */
  readonly frame?: Frame | undefined
}

export interface ArrayFrame {
  /** @internal With what a hook says of it */
  readonly plan: ArrayPlan
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
  readonly byteLength: number
  /** @internal Number of items */
  readonly count: number
}

export interface SequenceFrame {
  /** @internal With what a hook says of it */
  readonly plan: SequencePlan
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
  /** That of its place, if it has a size: its items may end before that. Else, where they end. */
  readonly byteLength: number
}

/** What something is being made from */
export interface Filling {
  /** What it is to hold: `undefined`, if nothing says */
  readonly values: unknown
  /** Where that is, for messages, such as `points.2` */
  readonly path: string
  /** The items of what is iterated over, which can perhaps be only once. Shared by everything. */
  readonly items: Map<unknown, readonly unknown[]>
}

/**
 * How much space something is given: it ends there if that is `exact`, and may end before it if
 * not, since what follows it can be there too
 */
export interface Space {
  readonly size: number
  readonly exact: boolean
}
export const exactly = (size: number): Space => ({ size, exact: true })
export const atMost = (size: number): Space => ({ size, exact: false })

/**
 * Where everything in a struct, an array or a sequence is, which starts at `start` in the DataView
 * and is given `space` bytes
 *
 * @throws {RangeError} If it needs more than that, or a size or an offset that a hook gives is not
 *   a non-negative integer
 */
export function frameOf(
  plan: Plan,
  dataView: DataView,
  start: number,
  space: Space,
  filling?: Filling,
): Frame {
  if (plan.kind === "struct") return structFrame(plan, dataView, start, space, filling)
  if (plan.kind === "sequence") return sequenceFrame(plan, dataView, start, space, filling)
  return arrayFrame(plan as ArrayPlan, dataView, start, space, filling)
}

function structFrame(
  plan: StructPlan,
  dataView: DataView,
  start: number,
  space: Space,
  outer: Filling | undefined,
): StructFrame {
  const { path, entries, onLayout, extents, fixedSize } = plan
  const { size: most } = space
  if (fixedSize !== undefined && most < fixedSize) throwTooShort(path, fixedSize, most)
  if (extents !== undefined && outer === undefined) {
    return { plan, dataView, byteOffset: start, byteLength: fixedSize!, parts: extents }
  }
  const filling = outer
  if (filling !== undefined) checkMembers(plan, filling)
  const parts: (Part | undefined)[] = []
  const frame: StructFrame = { plan, dataView, byteOffset: start, byteLength: most, parts }
  for (const e of entries) {
    parts.push(e.at === undefined ? undefined : partOf(frame, filling, e, e.plan, e.at))
  }
  let size: number
  if (extents !== undefined) size = fixedSize!
  else if (onLayout === undefined) size = settle(frame, parts, filling)
  else size = runLayout(frame, space, parts, filling, onLayout)
  if (most < size) throwTooShort(path, size, most)
  for (const { name, index, path: field } of entries) {
    const part = parts[index]
    if (part !== undefined && size < part.at + part.size) {
      throw new RangeError(`${field} ends at ${part.at + part.size}, but ${path} at ${size}`)
    }
    if (part === undefined && valueIn(filling, name) !== undefined) {
      throw new RangeError(`${inside(filling!.path, name)} is not in this struct`)
    }
  }
  frame.byteLength = size
  return frame
}

/**
 * A field at a place in its struct
 *
 * @param plan Its own, with what a hook says of it
 * @param given The size of its place, if that does not follow from its type
 */
function partOf(
  struct: StructFrame,
  filling: Filling | undefined,
  e: Entry,
  plan: Plan,
  at: number,
  given?: number,
): Part {
  const { dataView, byteOffset, byteLength } = struct
  const left = byteLength - at
  const size = given ?? plan.fixedSize ?? 0
  if (left < size) throwTooShort(e.path, size, Math.max(left, 0))
  if (plan.kind === "basic") {
    if (filling !== undefined)
      fill(plan, dataView, byteOffset + at, size, fillingFor(filling, e.name))
    return { at, size, frame: undefined }
  }
  const own = filling && fillingFor(filling, e.name)
  const frame = frameOf(
    plan,
    dataView,
    byteOffset + at,
    given === undefined ? atMost(left) : exactly(given),
    own,
  )
  // It must fill the place that it is given
  if (given !== undefined && frame.byteLength !== given) {
    throw new RangeError(`${e.path} is ${frame.byteLength} bytes, but its place is ${given}`)
  }
  return { at, size: frame.byteLength, frame }
}

function arrayFrame(
  plan: ArrayPlan,
  dataView: DataView,
  start: number,
  { size: space }: Space,
  filling: Filling | undefined,
): ArrayFrame {
  checkArrays(plan)
  const { item, path } = plan
  const count = plan.length!
  const stride = plan.stride!
  const size = count * stride
  if (space < size) throwTooShort(path, size, space)
  const items = filling && itemsIn(filling)
  if (items !== undefined && items.length !== count) throwCount(filling!, items.length, `${count}`)
  // Also for fixed values in the items, which their hooks can read
  for (let i = 0; filling !== undefined && (items ?? plan.expects) && i < count; i++) {
    const at = start + i * stride
    const own = fillingFor({ ...filling, values: items }, i)
    if (item.kind === "basic") fill(item, dataView, at, item.fixedSize!, own)
    else frameOf(item, dataView, at, exactly(stride), own)
  }
  return { plan, dataView, byteOffset: start, byteLength: size, count }
}

function sequenceFrame(
  plan: SequencePlan,
  dataView: DataView,
  start: number,
  { size: space, exact }: Space,
  filling: Filling | undefined,
): SequenceFrame {
  const { item, path, length, onNext } = plan
  const frame = { plan, dataView, byteOffset: start, byteLength: space }
  // Its items are found when they are asked for
  if (exact && filling === undefined) return frame
  if (!exact && takesRest(plan)) throwNoSpace(path)
  const region = { dataView, origin: start, size: exact ? space : undefined, most: space }
  const items = filling && itemsIn(filling)
  let cursor = START
  for (;;) {
    const own = filling && fillingFor({ ...filling, values: items }, cursor.index)
    const taken = step(plan, region, cursor, own)
    if (taken.kind === "done") {
      const { index } = cursor
      if (items !== undefined && index < items.length) {
        throwCount(filling!, items.length, `${index}`)
      }
      // One that its hook ends can be made with bytes to spare
      return exact && onNext !== undefined ? frame : { ...frame, byteLength: taken.end }
    }
    if (taken.kind === "more") {
      // Each item that is left takes at least a byte
      const left = length === undefined ? 0 : length - cursor.index - 1
      throw new NeedsBytes(start + taken.end + left * (item.fixedSize ?? 1))
    }
    if (items?.length === cursor.index) throwCount(filling!, items.length, "more")
    cursor = taken.next
  }
}

/** For a layout that depends on bytes past the end of those there are, which only `measure` allows */
export class NeedsBytes extends Error {
  readonly count: number

  constructor(count: number) {
    super(`The layout depends on what is before byte ${count}, which is not there`)
    this.count = count
  }
}

/**
 * The size of the struct at the start of some bytes, which need not all be there: only those that
 * its layout depends on
 *
 * @returns Its size; or, if there are too few bytes to tell, a number of bytes that it takes to get
 *   further, which is more than there are
 * @throws {RangeError} If it takes all the space it is given
 */
export function measure(plan: Plan, dataView: DataView): number {
  try {
    return frameOf(plan, dataView, 0, atMost(Infinity)).byteLength
  } catch (error) {
    if (error instanceof NeedsBytes) return error.count
    throw error
  }
}

/** The frame of a field that is not of a basic type */
export function fieldFrame({ dataView, byteOffset }: StructFrame, e: Entry, part: Part): Frame {
  return part.frame ?? frameOf(e.plan, dataView, byteOffset + part.at, exactly(part.size))
}

/** Where an item of a basic type starts in the DataView: those all have one size */
export function itemStart({ plan, byteOffset }: ArrayFrame, index: number): number {
  return byteOffset + index * plan.stride!
}

/** The frame of an item that is not of a basic type */
export function itemFrame(array: ArrayFrame, index: number): Frame {
  const { plan, dataView } = array
  return frameOf(plan.item, dataView, itemStart(array, index), exactly(plan.stride!))
}

/** Whether it is a sequence or an array, and not a struct */
export const isList = (frame: Frame): frame is ListFrame => frame.plan.kind !== "struct"

// ---------------------------------------------------------------------------------------------
// Fields with hooks of their own

/** A struct whose fields' hooks are placing them */
interface Settling {
  readonly struct: StructFrame
  readonly placing: Placing
  /** The fields whose hooks have run, or are running: some may turn out not to be there */
  readonly begun: Entry[]
  /** Those that are running, each for the one before it */
  readonly open: Entry[]
}
const SETTLING: unique symbol = Symbol("structview.settling")
type SettlingFields = { readonly [SETTLING]: Settling }

/** Have the hook of each field that has one place it, in the order they need, and give the size */
function settle(
  struct: StructFrame,
  parts: (Part | undefined)[],
  filling: Filling | undefined,
): number {
  const { path, entries, fixedSize, onSize } = struct.plan
  const settling: Settling = { struct, placing: { parts, filling }, begun: [], open: [] }
  const Fields = settlingFields(struct.plan)
  const fields = new Fields(settling)
  for (const e of entries) if (e.onPlace !== undefined) settleField(fields, e)
  return onSize === undefined ? fixedSize! : sizeOf(onSize.run(fields), `The size of ${path}`)
}

/** Place a field, if its hook has not */
function settleField(fields: SettlingFields, e: Entry): void {
  const { struct, placing, begun, open } = fields[SETTLING]
  if (open.includes(e)) {
    const circle = [...open.slice(open.indexOf(e)), e].map(({ name }) => name).join(" > ")
    throw new TypeError(`Where ${e.path} is depends on itself: ${circle}`)
  }
  if (begun.includes(e)) return
  begun.push(e)
  open.push(e)
  const { name, run } = e.onPlace!
  const place = run(fields) as Place | undefined
  open.pop()
  if (place === undefined && e.optional) return
  if (typeof place !== "object" || place === null) {
    throw new TypeError(
      `The hook ${name} must say where ${e.path} is, as { at: 8 }, not ${JSON.stringify(place)}`,
    )
  }
  putAt(struct, placing, e, place)
}

const settlingClasses = new WeakMap<StructPlan, new (settling: Settling) => SettlingFields>()

/**
 * What the hooks of a struct's fields are given: the fields, by name. To get one is to place it, if
 * it has a hook too. A class for each struct, so that making one makes no getters.
 */
function settlingFields(plan: StructPlan): new (settling: Settling) => SettlingFields {
  let Fields = settlingClasses.get(plan)
  if (Fields === undefined) {
    Fields = class {
      readonly [SETTLING]: Settling
      constructor(settling: Settling) {
        this[SETTLING] = settling
      }
    }
    for (const e of plan.entries) {
      Object.defineProperty(Fields.prototype, e.name, {
        get(this: SettlingFields) {
          if (e.onPlace !== undefined) settleField(this, e)
          const { struct } = this[SETTLING]
          return struct.parts[e.index] && new FieldPlace(struct, e, undefined)
        },
      })
    }
    settlingClasses.set(plan, Fields)
  }
  return Fields
}

/** What an `onNext` hook is given: where the item before is in the sequence, and its fields */
export function previousPlace({ at, size, frame }: Part): object {
  const fields = frame?.plan.kind === "struct" ? fieldsOf(frame as StructFrame) : undefined
  return { at, end: at + size, fields }
}

/** What a hook says of the place of a field */
type Place = ListOptions & {
  readonly at: number
  readonly size?: number
  readonly to?: number
}

function putAt(struct: StructFrame, { parts, filling }: Placing, e: Entry, options: Place): void {
  const at = placeNumber(options.at, "offset", e)
  const { to, size = to === undefined ? to : to - at } = options
  if (size !== undefined) placeNumber(size, "size", e)
  const plan = arranged(e.plan, options)
  checkArrays(plan)
  if (size === undefined && takesRest(plan)) {
    throw new TypeError(
      `${e.path} would take the rest of the space: give it a size, or "to", where it ends`,
    )
  }
  parts[e.index] = partOf(struct, filling, e, plan, at, size)
}

/** A size or a position. The text of an error takes longer to make than all the rest. */
function placeNumber(value: number, name: string, { path }: Entry): number {
  if (Number.isSafeInteger(value) && 0 <= value) return value
  return sizeOf(value, `The ${name} of ${path}`)
}

// ---------------------------------------------------------------------------------------------
// What an `onLayout` hook is given

/** Have a struct's hook place the fields that the library does not, and say where it ends */
function runLayout(
  struct: StructFrame,
  space: Space,
  parts: (Part | undefined)[],
  filling: Filling | undefined,
  { name, run }: Hook,
): number {
  const { path, entries } = struct.plan
  const context = new Context(struct, space, { parts, filling })
  const given = run(context) as { readonly end?: unknown } | undefined
  if (typeof given?.end !== "number") {
    throw new TypeError(
      `The hook ${name} must give where ${path} ends, as { end: 8 }, not ${JSON.stringify(given)}`,
    )
  }
  const missing = entries.find((e) => !e.optional && parts[e.index] === undefined)
  if (missing) throw new TypeError(`The hook ${name} must place ${missing.path}`)
  return sizeOf(given.end, `The end of ${path}`)
}

/** For a struct whose hook is placing its fields */
interface Placing {
  /** Where to put them: the parts of the struct */
  readonly parts: (Part | undefined)[]
  /** What it is made from, if it is being made */
  readonly filling: Filling | undefined
}
type Fields = { readonly [name: string]: FieldPlace | undefined }

/** What a hook is given. A class, since V8 is slow to make an object literal with a getter. */
class Context {
  readonly fields: Fields
  readonly #path: string
  readonly #space: Space

  constructor(struct: StructFrame, space: Space, placing: Placing) {
    this.fields = fieldsOf(struct, placing)
    this.#path = struct.plan.path
    this.#space = space
  }

  /** The size of the space that the struct is given, if something says what that is */
  get space(): number {
    const { size, exact } = this.#space
    return exact ? size : throwNoSpace(this.#path)
  }
}

/** The fields of a struct, as a hook is given them */
function fieldsOf(struct: StructFrame, placing?: Placing): Fields {
  const { entries } = struct.plan
  const fields = Object.create(null) as Record<string, FieldPlace | undefined>
  for (const e of entries) {
    // One that is for the hook to place is there for that, though it has no place yet
    const isThere = placing !== undefined || struct.parts[e.index] !== undefined
    fields[e.name] = isThere ? new FieldPlace(struct, e, placing) : undefined
  }
  return fields
}

/**
 * A field, as an `onLayout` hook is given it: where it is, and what it holds; and for one that the
 * library leaves to the hook, `place`
 */
class FieldPlace {
  readonly #struct: StructFrame
  readonly #entry: Entry
  readonly #placing: Placing | undefined

  constructor(struct: StructFrame, entry: Entry, placing: Placing | undefined) {
    this.#struct = struct
    this.#entry = entry
    this.#placing = placing
  }

  /** Where it starts, from the start of its struct */
  get at(): number {
    return this.#part.at
  }

  /** Where it ends */
  get end(): number {
    const { at, size } = this.#part
    return at + size
  }

  /** What it holds: if that changes later, the layout of a view that is there does not */
  get value(): unknown {
    const part = this.#part
    const { dataView, byteOffset } = this.#struct
    const { plan } = this.#entry
    if (plan.kind !== "basic") {
      const a = plan.kind === "array" ? "an" : "a"
      throw new TypeError(`${this.#entry.path} is ${a} ${plan.kind}, not a value`)
    }
    const end = byteOffset + part.at + part.size
    if (dataView.byteLength < end) throw new NeedsBytes(end)
    return readValue(plan.type, dataView, byteOffset + part.at, part.size)
  }

  /** The fields of a struct, by name: `undefined` for an optional one that is not there */
  get fields(): Fields {
    const part = this.#part
    if (this.#entry.plan.kind !== "struct") throw new TypeError(`${this.#entry.path} has no fields`)
    return fieldsOf(fieldFrame(this.#struct, this.#entry, part) as StructFrame)
  }

  /** Say where it is */
  place(options: Place): this {
    const placing = this.#placing
    const e = this.#entry
    if (placing === undefined || this.#struct.parts[e.index] !== undefined) {
      throw new TypeError(`${e.path} has a place already`)
    }
    putAt(this.#struct, placing, e, options)
    return this
  }

  get #part(): Part {
    const part = this.#struct.parts[this.#entry.index]
    if (part === undefined) throw new TypeError(`${this.#entry.path} has no place yet`)
    return part
  }
}

// ---------------------------------------------------------------------------------------------
// Making a struct

/**
 * Write what a field or an item is to hold, if something says
 *
 * @throws {NeedsBytes} If there are too few to write it in
 */
function fill(
  { type, fixed }: BasicPlan,
  dataView: DataView,
  start: number,
  size: number,
  { values, path }: Filling,
): void {
  const value = fixed ?? values
  if (value === undefined) return
  if (dataView.byteLength < start + size) throw new NeedsBytes(start + size)
  writeValue(type, placeIn(dataView, start, size), value, path)
}

/** The place of a value alone */
export const placeIn = ({ buffer, byteOffset }: DataView, start: number, size: number): DataView =>
  new DataView(buffer, byteOffset + start, size)

const inside = (path: string, key: string | number) => (path === "" ? `${key}` : `${path}.${key}`)
const whatIs = (path: string) => (path === "" ? "The value" : path)

const valueIn = (filling: Filling | undefined, key: string | number): unknown =>
  (filling?.values as { readonly [key: PropertyKey]: unknown } | undefined)?.[key]

/** What a field or an item is made from */
const fillingFor = (filling: Filling, key: string | number): Filling => ({
  values: valueIn(filling, key),
  path: inside(filling.path, key),
  items: filling.items,
})

function checkMembers({ entries }: StructPlan, { values, path }: Filling): void {
  if (values === undefined) return
  if (typeof values !== "object" || values === null) {
    throw new TypeError(`${whatIs(path)} must be an object`)
  }
  for (const name of Object.keys(values)) {
    if (entries.some((e) => e.name === name)) continue
    throw new TypeError(`${inside(path, name)} is not a member of the struct`)
  }
}

/** What the items of an array or a sequence are made from, if something says */
export function itemsIn({ values, path, items }: Filling): readonly unknown[] | undefined {
  if (values === undefined) return undefined
  if (Array.isArray(values)) return values
  let list = items.get(values)
  if (list === undefined) {
    const isList = typeof values === "object" && values !== null && Symbol.iterator in values
    if (!isList) throw new TypeError(`${whatIs(path)} must be an array`)
    list = [...(values as Iterable<unknown>)]
    items.set(values, list)
  }
  return list
}

function throwCount({ path }: Filling, given: number, count: string): never {
  throw new RangeError(`${whatIs(path)} has ${given} items, but there are ${count} in its place`)
}

function throwNoSpace(what: string): never {
  throw new RangeError(
    `${what} takes all the space it is given, so something must say how much that is`,
  )
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}
