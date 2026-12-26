/**
 * @file From a plan and some bytes to a frame, which says where everything is in those bytes. What
 *   a struct or an array becomes is in library-shapes.ts. The fields that say where they are come
 *   first. Then the struct's `layout` places the others, through `FieldPlace`. Making a struct is
 *   the same walk, over bytes that are 0: what each field is to hold is written as soon as it has a
 *   place, so what a layout reads is there.
 */

import {
  arranged,
  checkArrays,
  contentOf,
  fieldName,
  filling as fillingItsPlace,
  nameOf,
  sizeOf,
  takesRest,
  type ArrayPlan,
  type BasicPlan,
  type Entry,
  type Extent,
  type ListOptions,
  type Plan,
  type PrefixedPlan,
  type SequencePlan,
  type StructPlan,
  type ViewedPlan,
} from "./library-plan.ts"
import { START, step } from "./library-step.ts"
import { readValue, sizeOfValue, writeValue } from "./library-values.ts"

/** A struct, an array or a sequence in some bytes */
export type Frame = StructFrame | ListFrame
export type ListFrame = ArrayFrame | SequenceFrame

export interface StructFrame {
  /** @internal */
  readonly plan: StructPlan
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
  /** Until its layout says where it ends, the most that it can be */
  byteLength: number
  /** @internal Its fields: `undefined` for one that is not there, or has no place yet */
  readonly parts: readonly (Part | undefined)[]
}

/**
 * A field in a struct, or an item in a sequence: where its value is, or the struct or list that it
 * is. One with a prefix starts before that.
 */
export interface Part extends Extent {
  /** For a struct or a list, unless where it is is the same in every struct: see `fieldFrame` */
  readonly frame?: Frame | undefined
}

export interface ArrayFrame {
  /** @internal With what a layout says of it */
  readonly plan: ArrayPlan
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
  readonly byteLength: number
  /** @internal Number of items */
  readonly count: number
}

export interface SequenceFrame {
  /** @internal With what a layout says of it */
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
 * @throws {RangeError} If it needs more than that, or a size or an offset that a layout gives is
 *   not a non-negative integer
 */
export function frameOf(
  plan: ViewedPlan,
  dataView: DataView,
  start: number,
  given: Space,
  filling?: Filling,
): Frame {
  const { fixedSize } = plan
  if (fixedSize !== undefined && given.size < fixedSize) {
    throwTooShort(nameOf(plan), fixedSize, given.size)
  }
  const space = fixedSize === undefined ? given : exactly(fixedSize)
  if (!space.exact && takesRest(plan)) throwNoSpace(nameOf(plan))
  if (plan.kind === "struct") return structFrame(plan, dataView, start, space, filling)
  if (plan.kind === "sequence") return sequenceFrame(plan, dataView, start, space, filling)
  return arrayFrame(plan, dataView, start, space, filling)
}

function structFrame(
  plan: StructPlan,
  dataView: DataView,
  start: number,
  space: Space,
  filling: Filling | undefined,
): StructFrame {
  const { entries, layout, isOpen, fixedSize, extents } = plan
  const { size: most } = space
  if (extents !== undefined && layout === undefined && filling === undefined) {
    const isShort = fixedSize === undefined && extents.some(({ end }) => most < end)
    if (!isShort) return { plan, dataView, byteOffset: start, byteLength: most, parts: extents }
  }
  if (filling !== undefined) checkMembers(plan, filling)
  const parts: (Part | undefined)[] = []
  const frame: StructFrame = { plan, dataView, byteOffset: start, byteLength: most, parts }
  for (const e of entries) {
    const { at, plan: type } = e
    const isThere = at !== undefined && !(e.optional && most < at + type.fixedSize!)
    parts.push(isThere ? fieldPart(frame, filling, e, type, at) : undefined)
  }
  const says = isOpen || fixedSize !== undefined
  const given = layout && runLayout(frame, says ? most : undefined, { parts, filling }, layout)
  const size = says ? most : endGiven(plan, given)
  if (most < size) throwTooShort(nameOf(plan), size, most)
  for (const e of entries) {
    const part = parts[e.index]
    if (part !== undefined && size < part.end) {
      throw new RangeError(
        `${fieldName(plan, e)} ends at ${part.end}, but ${nameOf(plan)} at ${size}`,
      )
    }
    if (part === undefined && valueIn(filling, e.name) !== undefined) {
      throw new RangeError(`${inside(filling!.path, e.name)} is not in this struct`)
    }
  }
  frame.byteLength = size
  return frame
}

/**
 * A field at a place in its struct
 *
 * @param plan Its own, with what a layout says of it
 * @param given The size of its place, if the layout says that
 */
function fieldPart(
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
  if (left < size) throwTooShort(fieldName(struct.plan, e), size, Math.max(left, 0))
  const space = given === undefined ? atMost(left) : exactly(given)
  const own = filling && fillingFor(filling, e.name)
  const part = partAt(plan, dataView, byteOffset, at, space, own)
  // It must fill the place that it is given
  if (given !== undefined && part.end !== at + given) {
    throw new RangeError(
      `${fieldName(struct.plan, e)} is ${part.end - at} bytes, but its place is ${given}`,
    )
  }
  return part
}

/**
 * Something of any type, in what it is in
 *
 * @param origin Where that starts in the DataView
 * @param at Where this starts in that
 * @throws {NeedsBytes} If where it ends depends on bytes that are not there
 */
export function partAt(
  plan: Plan,
  dataView: DataView,
  origin: number,
  at: number,
  space: Space,
  filling?: Filling,
): Part {
  if (plan.kind === "prefixed") return prefixedPart(plan, dataView, origin, at, space, filling)
  if (plan.kind === "basic") {
    const size = plan.fixedSize ?? space.size
    if (space.size < size) throwTooShort(nameOf(plan), size, space.size)
    if (filling !== undefined) fill(plan, dataView, origin + at, size, filling)
    return { start: at, end: at + size, at, size, frame: undefined }
  }
  const frame = frameOf(plan, dataView, origin + at, space, filling)
  const { byteLength: size } = frame
  return { start: at, end: at + size, at, size, frame }
}

/** Something after its size, or its count. If it is being made, that is what it takes, or has. */
function prefixedPart(
  { says, prefix, item }: PrefixedPlan,
  dataView: DataView,
  origin: number,
  start: number,
  space: Space,
  filling: Filling | undefined,
): Part {
  const prefixSize = prefix.fixedSize!
  const at = start + prefixSize
  const left = space.size - prefixSize
  const what = () => `The ${says} before ${nameOf(item)}`
  if (left < 0) throwTooShort(what(), prefixSize, space.size)
  const write = (values: number) =>
    fill(prefix, dataView, origin + start, prefixSize, { ...filling!, values })
  const read = () => {
    if (dataView.byteLength < origin + at) throw new NeedsBytes(origin + at)
    return sizeOf(readValue(prefix.type, dataView, origin + start, prefixSize), what())
  }
  if (says === "count") {
    const length = filling === undefined ? read() : (itemsIn(filling)?.length ?? 0)
    if (filling !== undefined) write(length)
    const counted = arranged(item, { length })
    return { ...partAt(counted, dataView, origin, at, { ...space, size: left }, filling), start }
  }
  if (filling !== undefined) {
    const part = partAt(sizedBy(item, filling), dataView, origin, at, atMost(left), filling)
    write(part.end - at)
    return { ...part, start }
  }
  const size = read()
  if (left < size) throwTooShort(nameOf(item), size, left)
  const part = partAt(item, dataView, origin, at, exactly(size))
  if (part.end !== at + size) {
    throw new RangeError(
      `${nameOf(item)} is ${part.end - at} bytes, but the size before it is ${size}`,
    )
  }
  return { ...part, start }
}

/** The type of something that is as large as what it is made from, if nothing else says its size */
export function sizedBy(plan: Plan, filling: Filling): Plan {
  if (!takesRest(plan)) return plan
  const { values, path } = filling
  if (plan.kind === "basic") {
    const size = values === undefined ? 0 : sizeOfValue(plan.type, values, whatIs(path))
    return { ...plan, fixedSize: size }
  }
  return arranged(plan, { length: itemsIn(filling)?.length ?? 0 })
}

function arrayFrame(
  said: ArrayPlan,
  dataView: DataView,
  start: number,
  { size: space }: Space,
  filling: Filling | undefined,
): ArrayFrame {
  checkArrays(said)
  const plan = said.length === undefined ? fillingItsPlace(said, space) : said
  const { item } = plan
  const count = plan.length!
  const stride = plan.stride!
  const size = count * stride
  if (space < size) throwTooShort(nameOf(plan), size, space)
  const items = filling && itemsIn(filling)
  if (items !== undefined && items.length !== count) throwCount(filling!, items.length, `${count}`)
  // Also for fixed values in the items, which their layouts can read
  for (let i = 0; filling !== undefined && (items ?? plan.expects) && i < count; i++) {
    const own = fillingFor({ ...filling, values: items }, i)
    partAt(item, dataView, start, i * stride, itemSpace(plan), own)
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
  const { item, length, next } = plan
  const frame = { plan, dataView, byteOffset: start, byteLength: space }
  // Its items are found when they are asked for
  if (exact && filling === undefined) return frame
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
      // One that `next` ends can be made with bytes to spare
      return exact && next !== undefined ? frame : { ...frame, byteLength: taken.end }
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
 * @throws {RangeError} If it does not say where it ends
 */
export function measure(plan: ViewedPlan, dataView: DataView): number {
  try {
    return frameOf(plan, dataView, 0, atMost(Infinity)).byteLength
  } catch (error) {
    if (error instanceof NeedsBytes) return error.count
    throw error
  }
}

/** The frame of a field that is a struct or a list */
export function fieldFrame({ dataView, byteOffset }: StructFrame, e: Entry, part: Part): Frame {
  // One with a prefix is never at the same place in every struct
  const plan = e.plan as ViewedPlan
  return part.frame ?? frameOf(plan, dataView, byteOffset + part.at, exactly(part.size))
}

/** Where an item of a basic type starts in the DataView: those all have one size */
export function itemStart({ plan, byteOffset }: ArrayFrame, index: number): number {
  return byteOffset + index * plan.stride!
}

/** An item of any type */
export function itemPart({ plan, dataView, byteOffset }: ArrayFrame, index: number): Part {
  return partAt(plan.item, dataView, byteOffset, index * plan.stride!, itemSpace(plan))
}

/** What is given to an item of an array: what it does not take of its stride is padding */
export function itemSpace({ item, stride }: ArrayPlan): Space {
  return takesRest(item) ? exactly(stride!) : atMost(stride!)
}

/** Whether it is a sequence or an array, and not a struct */
export const isList = (frame: Frame): frame is ListFrame => frame.plan.kind !== "struct"

// ---------------------------------------------------------------------------------------------
// What a layout, and a sequence's `next`, are given

/** What `next` is given: where the item before is in the sequence, and what is in it */
export function previousPlace(dataView: DataView, origin: number, item: Plan, part: Part): object {
  const { start: at, end, frame } = part
  if (frame === undefined) {
    const { type } = contentOf(item) as BasicPlan
    return { at, end, value: readValue(type, dataView, origin + part.at, part.size) }
  }
  return frame.plan.kind === "struct"
    ? { at, end, fields: fieldsOf(frame as StructFrame) }
    : { at, end }
}

/** What a layout says of the place of a field */
type Place = ListOptions & {
  readonly at: number
  readonly size?: number
  readonly to?: number
}

function putAt(struct: StructFrame, { parts, filling }: Placing, e: Entry, options: Place): void {
  const what = () => fieldName(struct.plan, e)
  const at = placeNumber(options.at, "offset", what)
  const { to, size = to === undefined ? to : to - at } = options
  if (size !== undefined) placeNumber(size, "size", what)
  const plan = arranged(e.plan, options)
  checkArrays(plan)
  if (size === undefined && takesRest(plan)) {
    throw new TypeError(
      `${what()} does not say where it ends: give it a size, or "to", where that is`,
    )
  }
  parts[e.index] = fieldPart(struct, filling, e, plan, at, size)
}

/** A size or a position. The text of an error takes longer to make than all the rest. */
function placeNumber(value: number, name: string, what: () => string): number {
  if (Number.isSafeInteger(value) && 0 <= value) return value
  return sizeOf(value, `The ${name} of ${what()}`)
}

/**
 * Have a struct's layout place the fields that do not say where they are
 *
 * @param space The size of the struct, if something else says it
 * @returns What the layout does
 */
function runLayout(
  struct: StructFrame,
  space: number | undefined,
  placing: Placing,
  layout: (given: Context) => unknown,
): unknown {
  const given = layout({ fields: fieldsOf(struct, placing), space })
  const { plan } = struct
  const missing = plan.entries.find(
    (e) => e.at === undefined && !e.optional && placing.parts[e.index] === undefined,
  )
  if (missing) throw new TypeError(`The layout must place ${fieldName(plan, missing)}`)
  return given
}

/** Where a layout says that its struct ends */
function endGiven(plan: StructPlan, given: unknown): number {
  const end = (given as { readonly end?: unknown } | undefined)?.end
  if (typeof end === "number") return sizeOf(end, `The end of ${nameOf(plan)}`)
  throw new TypeError(
    `The layout must give where ${nameOf(plan)} ends, as { end: 8 }, not ${JSON.stringify(given)}`,
  )
}

interface Context {
  readonly fields: PlacesByName
  readonly space: number | undefined
}
/** For a struct whose layout is placing its fields */
interface Placing {
  /** Where to put them: the parts of the struct */
  readonly parts: (Part | undefined)[]
  /** What it is made from, if it is being made */
  readonly filling: Filling | undefined
}
type PlacesByName = { readonly [name: string]: FieldPlace | undefined }

/** The fields of a struct, as a layout is given them */
function fieldsOf(struct: StructFrame, placing?: Placing): PlacesByName {
  const { entries } = struct.plan
  const fields = Object.create(null) as Record<string, FieldPlace | undefined>
  for (const e of entries) {
    // One that is for the layout to place is there for that, though it has no place yet
    const isToPlace = placing !== undefined && e.at === undefined
    const isThere = isToPlace || struct.parts[e.index] !== undefined
    fields[e.name] = isThere ? new FieldPlace(struct, e, placing) : undefined
  }
  return fields
}

/**
 * A field, as a layout is given it: where it is, and what it holds; and for one that does not say
 * where it is, `place`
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
    return this.#part.start
  }

  /** Where it ends */
  get end(): number {
    return this.#part.end
  }

  /** What it holds: if that changes later, the layout of a view that is there does not */
  get value(): unknown {
    const part = this.#part
    const { dataView, byteOffset } = this.#struct
    const plan = contentOf(this.#entry.plan)
    if (plan.kind !== "basic") {
      const a = plan.kind === "array" ? "an" : "a"
      throw new TypeError(`${this.#name} is ${a} ${plan.kind}, not a value`)
    }
    const end = byteOffset + part.at + part.size
    if (dataView.byteLength < end) throw new NeedsBytes(end)
    return readValue(plan.type, dataView, byteOffset + part.at, part.size)
  }

  /** The fields of a struct, by name: `undefined` for an optional one that is not there */
  get fields(): PlacesByName {
    const part = this.#part
    const { plan } = this.#entry
    if (contentOf(plan).kind !== "struct") throw new TypeError(`${this.#name} has no fields`)
    return fieldsOf(fieldFrame(this.#struct, this.#entry, part) as StructFrame)
  }

  /** Say where it is */
  place(options: Place): this {
    const placing = this.#placing
    const e = this.#entry
    if (placing === undefined || this.#struct.parts[e.index] !== undefined) {
      throw new TypeError(`${this.#name} has a place already`)
    }
    putAt(this.#struct, placing, e, options)
    return this
  }

  get #part(): Part {
    const part = this.#struct.parts[this.#entry.index]
    if (part === undefined) throw new TypeError(`${this.#name} has no place yet`)
    return part
  }

  get #name(): string {
    return fieldName(this.#struct.plan, this.#entry)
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
  throw new RangeError(`${what} does not say where it ends, so something must say its size`)
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}
