/**
 * @file Where everything is: `frameOf` finds the parts of a struct or a list in some bytes, and
 *   `step` the next item of a list. Making one is the same walk, over bytes that are 0, where each
 *   value is written as soon as it has a place: so what depends on a field reads what was written
 *   there, and making a struct cannot disagree with reading it.
 */

import {
  asField,
  FIELD,
  fit,
  give,
  isLinked,
  isConstant,
  isNone,
  itemPlan,
  linksIn,
  nameOf,
  roundUp,
  shapeOf,
  sizeIn,
  sizeOf,
  sizeOfValue,
  takesRest,
  TYPE,
  writeValue,
  type Entry,
  type EntryLink,
  type Extent,
  type Given,
  type ListPlan,
  type Plan,
  type Shape,
  type StructPlan,
  type ViewedPlan,
} from "./library-plan.ts"

/** A struct or a list in some bytes */
export type Frame = StructFrame | ListFrame
interface Region {
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
}
export interface StructFrame extends Region {
  readonly plan: StructPlan
  /** Until all its fields have a place, the most that it can be */
  byteLength: number
  /** Its fields: `undefined` for one that is not there, or has no place yet */
  readonly parts: readonly (Part | undefined)[]
  /** Which numbers are written from what they are said of, in one that is being made */
  readonly written?: Set<number> | undefined
}
/** Where a list is, before it is known where it ends */
interface ListStart extends Region {
  readonly plan: ListPlan
  readonly shape: Shape
}
export interface ListFrame extends ListStart {
  readonly byteLength: number
}

/** A field, or an item: where its value is, or the struct or list that it is */
export interface Part extends Extent {
  /** Of a struct or a list, unless where it is is the same in every struct: see `partFrame` */
  readonly frame?: Frame | undefined
  /** What it is, if that is not the same in every struct */
  readonly plan?: Plan | undefined
}

/** What something is being made from */
export interface Filling {
  /** What it is to hold: `undefined`, if nothing says */
  readonly values: unknown
  /** Where that is, for errors, such as `points.2` */
  readonly path: string
}

/** For something that depends on bytes past the end of those there are */
export class NeedsBytes extends Error {
  readonly count: number

  constructor(count: number) {
    super(`Where things are depends on what is before byte ${count}, which is not there`)
    this.count = count
  }
}

/**
 * Where everything in a struct or a list is
 *
 * @param byteOffset Where it starts in the DataView
 * @param most How many bytes it can take. What does not say where it ends must be `fit` to them.
 * @param given What its type leaves for its place to say
 * @throws {RangeError} If it needs more than that, or a size or an offset is not one
 * @throws {NeedsBytes} If where it ends depends on bytes that are not there
 */
export function frameOf(
  plan: ViewedPlan,
  dataView: DataView,
  byteOffset: number,
  most: number,
  filling?: Filling,
  given?: Given,
): Frame {
  const region = { dataView, byteOffset }
  if (plan.kind !== "struct") return listFrame(plan, region, most, filling, given)
  const size = plan.fixedSize ?? given?.size
  if (size === undefined && plan.isOpen) throwNoEnd(plan)
  if (size !== undefined && size !== FITTING && most < size) {
    throwTooShort(nameOf(plan), size, most)
  }
  return structFrame(plan, region, size, most, filling)
}

/** The size of an open struct that is to be as large as what it is made from: see `fitTo` */
const FITTING = Infinity

function structFrame(
  struct: StructPlan,
  region: Region,
  size: number | undefined,
  most: number,
  filling: Filling | undefined,
): StructFrame {
  const { entries, extents, isOpen } = struct
  const { dataView, byteOffset } = region
  const byteLength = size ?? most
  if (extents !== undefined && filling === undefined) {
    const isShort = isOpen && extents.some(({ end }) => byteLength < end)
    if (!isShort) return { plan: struct, dataView, byteOffset, byteLength, parts: extents }
  }
  if (filling !== undefined) checkMembers(struct, filling)
  const parts: (Part | undefined)[] = []
  const written = filling && new Set<number>()
  const frame: StructFrame = { plan: struct, dataView, byteOffset, byteLength, parts, written }
  let end = 0
  /** Whether the struct ends before an optional field, and so before those after it */
  let isCut = false
  /** One that is to be as large as what it is made from ends after the last that this gives */
  const last = size === FITTING ? lastGiven(entries, filling!) : Infinity
  for (const e of entries) {
    const { at, isOptional, choose, links, plan: field } = e
    const start = at ?? end
    isCut ||= isOptional && (last < e.index || byteLength < start + field.fixedSize!)
    if (isCut) {
      parts.push(undefined)
      continue
    }
    if (choose !== undefined) {
      const plan = choosePlan(frame, e, filling)
      parts.push({ ...linkedPart(frame, e, plan, end, filling), plan })
    } else if (links.length > 0) {
      parts.push(linkedPart(frame, e, field, end, filling))
    } else {
      const own = filling && fillingFor(filling, e.name)
      parts.push(partAt(field, frame, start, spaceAfter(frame, start), own))
    }
    // One that is always the same is not for what it is said of to change
    const part = parts[e.index]!
    if (isConstant(part.plan ?? field)) written?.add(e.index)
    ;({ end } = part)
  }
  if (size === FITTING) end = Math.max(0, ...parts.map((part) => part?.end ?? 0))
  frame.byteLength = size === undefined || size === FITTING ? end : size
  if (extents === undefined) {
    for (const { plan: field, index } of entries) {
      const part = parts[index]
      if (part === undefined || part.end <= frame.byteLength) continue
      throw new RangeError(
        `${nameOf(field)} ends at ${part.end}, but ${nameOf(struct)} at ${frame.byteLength}`,
      )
    }
  }
  if (filling?.values !== undefined) {
    for (const { name, index } of entries) {
      if (parts[index] !== undefined || fillingFor(filling, name).values === undefined) continue
      throw new RangeError(`${inside(filling.path, name)} is not in this struct`)
    }
  }
  return frame
}

const lastGiven = (entries: readonly Entry[], filling: Filling) =>
  entries.findLastIndex(({ name }) => fillingFor(filling, name).values !== undefined)

/** The size of a struct, for the fields in it that go by that */
function spaceOf({ plan, byteLength }: StructFrame): number {
  return byteLength === FITTING ? throwNoEnd(plan) : byteLength
}
const spaceAfter = ({ byteLength }: StructFrame, at: number) => Math.max(byteLength - at, 0)

/** The type of a field that is chosen for each struct */
function choosePlan(struct: StructFrame, e: Entry, filling: Filling | undefined): Plan {
  const { entries } = struct.plan
  const type = e.choose!((field: { readonly [FIELD]: Entry["info"] }) => {
    const info = field[FIELD]
    if (info.owner === e.info.owner && info.isSpace === true) return spaceOf(struct)
    const number = entries.find((other) => other.info === info)
    if (number === undefined) {
      throw new TypeError(`${nameOf(e.plan)} depends on a field that is not in its struct`)
    }
    const { index, name } = number
    const part = struct.parts[index]
    if (part === undefined) {
      throw new TypeError(`${nameOf(e.plan)} depends on ${name}, which is not before it`)
    }
    const { written } = struct
    const isGiven = filling && fillingFor(filling, name).values !== undefined
    // It is written with what it is said of, so that must be there
    const isWaiting = (other: Entry) =>
      struct.parts[other.index] === undefined &&
      other.links.some((link) => link.number === index && isMade(struct, filling, other, link))
    if (isGiven !== true && !written?.has(index) && entries.some(isWaiting)) {
      throw new TypeError(
        `${nameOf(e.plan)} depends on ${name}, which is not known before what it is said of`,
      )
    }
    // This goes by it, so it cannot be something else later
    written?.add(index)
    return valueAt(part.plan ?? number.plan, struct, part)
  }) as { readonly [TYPE]?: unknown; readonly [FIELD]: { readonly plan: Plan } } | undefined
  if (type?.[TYPE] !== true) throw new TypeError(`${nameOf(e.plan)} was not given a type`)
  return asField(type[FIELD].plan, e.plan.field!)
}

/**
 * Whether a number is written from what it is said of: if that is being made from something, or
 * nothing says what the number is. A place, or a stride, is not known from what is there, so it can
 * be given.
 */
function isMade(
  { plan, written }: StructFrame,
  filling: Filling | undefined,
  { name }: Entry,
  { says, number }: EntryLink,
): boolean {
  if (filling === undefined || number === undefined) return false
  const isGiven = (key: string) => fillingFor(filling, key).values !== undefined
  const isKnown = written!.has(number) || isGiven(plan.entries[number]!.name)
  return !isKnown || (says !== "at" && says !== "stride" && isGiven(name))
}

const planAt = ({ parts, plan }: StructFrame, number: number) =>
  parts[number]!.plan ?? plan.entries[number]!.plan
const numberAt = (struct: StructFrame, number: number) =>
  valueAt(planAt(struct, number), struct, struct.parts[number]!)

/** Write a number that is worked out from what it is said of: `plan`, whose errors these are */
function writeNumber(
  struct: StructFrame,
  number: number,
  plan: Plan,
  values: number,
  path: string,
): void {
  const { written } = struct
  const own = planAt(struct, number)
  if (written!.has(number)) {
    const before = numberAt(struct, number)
    if (before === values) return
    throw new RangeError(
      `${nameOf(plan)} needs ${nameOf(own)} to be ${values}, but it is ${String(before)}`,
    )
  }
  const { at, size } = struct.parts[number]!
  partAt(own, struct, at, size, { values, path })
  written!.add(number)
}

/** A field, with what others say of it: those are read, or if it is being made, written */
function linkedPart(
  struct: StructFrame,
  e: Entry,
  plan: Plan,
  end: number,
  filling: Filling | undefined,
): Part {
  const own = filling && fillingFor(filling, e.name)
  let at = e.info.at ?? end
  let size: number | undefined
  let given: Given | undefined
  /** A size that is to be written, once it is known */
  let toWrite: { readonly says: "size" | "to"; readonly number: number } | undefined
  // What a type that is chosen for this struct takes is not known before
  const isNew = e.choose !== undefined && isLinked(plan)
  const links = isNew ? linksIn(struct.plan.entries, e.index, plan, e.info.owner) : e.links
  for (const link of links) {
    const { says, depth, number } = link
    const isOfList = says === "length" || says === "stride"
    if (number !== undefined && isNone(planAt(struct, number))) {
      if (isOfList) given = give(given, says, null, depth)
      continue
    }
    let from: number | undefined
    if (number !== undefined && isMade(struct, filling, e, link)) {
      if (says === "at") {
        writeNumber(struct, number, plan, at, own!.path)
        continue
      }
      if (!isOfList) {
        toWrite = { says, number }
        continue
      }
      // Of lists in a list, the first says it. Without one, the number does, if it is given.
      if (says === "length") {
        const first = firstOf(own!, depth)
        if (depth === 0 || first?.values !== undefined) from = itemsIn(first!)?.length ?? 0
      } else {
        const item = itemPlan(plan, depth + 1)
        const first = firstOf(own!, depth + 1)
        const itemGiven = givenOf(given, depth + 1)
        from = sizeIn(
          item,
          first?.values === undefined || item.kind === "struct"
            ? itemGiven
            : fitTo(item, first, itemGiven),
        )
      }
      if (from !== undefined) writeNumber(struct, number, plan, from, own!.path)
    }
    const value = sizeOf(
      from ?? (number === undefined ? spaceOf(struct) : numberAt(struct, number)),
      says,
      plan,
    )
    if (says === "at") {
      if (own !== undefined && value < end) {
        throw new RangeError(
          `${nameOf(plan)} is to start at ${value}, before the last ends at ${end}`,
        )
      }
      at = value
    } else if (isOfList) {
      given = give(given, says, value, depth)
    } else size = sizeOf(says === "to" ? value - at : value, "size", plan)
  }
  const left = spaceAfter(struct, at)
  if (toWrite === undefined) return sizedPart(plan, struct, at, left, size, own, given)
  const from = toWrite.says === "to" ? 0 : at
  let part = partAt(plan, struct, at, left, own, fitTo(plan, own!, given))
  const whole = roundUp(part.end - from, e.align ?? 1)
  if (whole !== part.end - from) {
    part = sizedPart(plan, struct, at, left, from + whole - at, own, given)
  }
  writeNumber(struct, toWrite.number, plan, whole, own!.path)
  return part
}

const givenOf = (given: Given | undefined, depth: number): Given | undefined =>
  depth === 0 ? given : givenOf(given?.item, depth - 1)

/** What the first of the items in something is made from, or of those in that */
function firstOf(filling: Filling, depth: number): Filling | undefined {
  if (depth === 0) return filling
  const items = itemsIn(filling)
  return items?.length
    ? firstOf(fillingFor({ ...filling, values: items }, 0), depth - 1)
    : undefined
}

/** Something that is to take `size` bytes, if that is said */
function sizedPart(
  plan: Plan,
  region: Region,
  at: number,
  left: number,
  size: number | undefined,
  filling: Filling | undefined,
  given: Given | undefined,
): Part {
  const whole = size === undefined ? given : fit(plan, size, given)
  const part = partAt(plan, region, at, left, filling, whole)
  if (part.size === (size ?? part.size)) return part
  throw new RangeError(`${nameOf(plan)} is ${part.size} bytes, but should be ${size}`)
}

/**
 * Something of any type, in what it is in
 *
 * @param at Where it starts in that
 * @param most As for `frameOf`, as is `given`
 */
export function partAt(
  plan: Plan,
  region: Region,
  at: number,
  most: number,
  filling?: Filling,
  given?: Given,
): Part {
  const { dataView } = region
  const start = region.byteOffset + at
  if (plan.kind !== "basic") {
    const frame = frameOf(plan, dataView, start, most, filling, given)
    const { byteLength: size } = frame
    return { at, size, end: at + size, frame }
  }
  const { type, value: constant } = plan
  const size = sizeIn(plan, given)
  if (size === undefined) throwNoEnd(plan)
  if (most < size) throwTooShort(nameOf(plan), size, most)
  const value = filling && (constant ?? filling.values)
  if (value !== undefined) {
    if (dataView.byteLength < start + size) throw new NeedsBytes(start + size)
    writeValue(type, placeIn(region, { at, size }), value, whatIs(filling!.path))
  }
  return { at, size, end: at + size, frame: undefined }
}

/** The place of a value alone */
export const placeIn = (
  { dataView, byteOffset }: Region,
  { at, size }: Pick<Extent, "at" | "size">,
): DataView => new DataView(dataView.buffer, dataView.byteOffset + byteOffset + at, size)

/** What is given of something that is as large as what it is made from, if nothing else says that */
export function fitTo(plan: Plan, filling: Filling, given?: Given): Given | undefined {
  if (!takesRest(plan, given)) return given
  if (plan.kind === "struct") return give(given, "size", FITTING)
  const { values, path } = filling
  if (plan.kind !== "basic") {
    return give(given, "length", itemsIn(filling)?.length ?? 0)
  }
  return fit(plan, values === undefined ? 0 : sizeOfValue(plan.type, values, whatIs(path)))
}

/** The value of a basic type, or what `get` gives for it if that is live */
function valueAt(plan: Plan, { dataView, byteOffset }: Region, { at, size }: Extent): unknown {
  if (plan.kind !== "basic") throw new TypeError(`${nameOf(plan)} is not a value`)
  const start = byteOffset + at
  if (dataView.byteLength < start + size) throw new NeedsBytes(start + size)
  return plan.type.get(dataView, start, size)
}

/** The struct or list that a field or an item is */
export function partFrame(plan: Plan, { dataView, byteOffset }: Region, part: Part): Frame {
  return part.frame ?? frameOf(plan as ViewedPlan, dataView, byteOffset + part.at, part.size)
}

// ---------------------------------------------------------------------------------------------
// Lists, one item at a time

/** A place between two items */
export interface Cursor {
  /** Where the item before it ends, from the start of the list */
  readonly at: number
  /** How many items are before it */
  readonly index: number
  /** Whether that is the last */
  readonly isLast: boolean
}
export const START: Cursor = Object.freeze({ at: 0, index: 0, isLast: false })

export type Step =
  | { readonly kind: "item"; readonly part: Part; readonly next: Cursor }
  /** There are no more. What the list was given past `end` is not part of it. */
  | { readonly kind: "done"; readonly end: number }
  /** To tell takes the bytes before `end`, or more */
  | {
      readonly kind: "more"
      readonly end: number
      /** Whether it is whole if there are none: nothing says where it ends, and no item is begun */
      readonly canEnd: boolean
    }

/**
 * The next item of a list. It changes nothing and keeps nothing, so a step can be taken again from
 * the same cursor, with more bytes. What `more` means is for its caller to say.
 *
 * @throws {RangeError} If what is there cannot be the list, whatever follows
 */
export function step(
  list: ListStart,
  { at, index, isLast }: Cursor,
  most: number = Infinity,
  filling?: Filling,
): Step {
  const { plan, shape, dataView, byteOffset } = list
  const { length, size } = shape
  /** Whether the list ends with its place, and that ends there */
  const isEnd = at === size && length === undefined
  if (isLast || index === length || isEnd) return { kind: "done", end: at }
  const { stride } = shape
  if (stride === undefined && plan.kind === "array") {
    throw new TypeError(
      `The items of ${nameOf(plan)} have no size, so something must say its stride`,
    )
  }
  const left = (size ?? most) - at
  if (left < (stride ?? 1)) {
    throw new RangeError(`${nameOf(plan)} has ${size ?? most} bytes, too few for item ${index}`)
  }
  const more = (end: number): Step => ({
    kind: "more",
    end,
    canEnd: isRest(plan, shape) && dataView.byteLength <= byteOffset + at,
  })
  let part: Part
  try {
    part = partAt(plan.item, list, at, stride ?? left, filling, shape.item)
  } catch (error) {
    if (error instanceof NeedsBytes) return more(error.count - byteOffset)
    throw error
  }
  // An item of an array has a stride to itself, whatever it takes of that
  const end = stride === undefined ? part.end : at + stride
  if (end === at) throw new RangeError(`An item of ${nameOf(plan)} takes no bytes`)
  if (dataView.byteLength < byteOffset + end) return more(end)
  const isEnded = plan.until?.(list as never, part as never) === true
  return { kind: "item", part, next: { at: end, index: index + 1, isLast: isEnded } }
}

/** Whether nothing says where a list ends */
const isRest = ({ until }: ListPlan, { size, length }: Shape) =>
  size === undefined && length === undefined && until === undefined

function listFrame(
  plan: ListPlan,
  region: Region,
  most: number,
  filling: Filling | undefined,
  given: Given | undefined,
): ListFrame {
  const shape = shapeOf(plan, given)
  const { length, size } = shape
  if (isRest(plan, shape)) throwNoEnd(plan)
  if (size !== undefined && most < size) throwTooShort(nameOf(plan), size, most)
  const { dataView, byteOffset } = region
  const list = { plan, shape, dataView, byteOffset }
  const items = filling && itemsIn(filling)
  const throwCount = (count: string | number) => {
    throw new RangeError(
      `${whatIs(filling!.path)} has ${items!.length} items, but there are ${count} in its place`,
    )
  }
  if (items !== undefined && items.length !== (length ?? items.length)) throwCount(length!)
  // Its items are found when they are asked for. One that is made has its constants written too.
  const isToFill = filling !== undefined && (items !== undefined || plan.expects)
  if (size !== undefined && !isToFill)
    return { plan, shape, dataView, byteOffset, byteLength: size }
  let cursor = START
  for (;;) {
    const { index } = cursor
    const own = filling && fillingFor({ ...filling, values: items }, index)
    const taken = step(list, cursor, most, own)
    if (taken.kind === "more") {
      // Each item that is left takes at least a byte
      const left = length === undefined ? 0 : length - index - 1
      throw new NeedsBytes(byteOffset + taken.end + left * (sizeIn(plan.item, shape.item) ?? 1))
    }
    if (taken.kind === "done") {
      if (index < (items?.length ?? 0)) throwCount(index)
      // One that `until` ends can be made with bytes to spare
      const canSpare = plan.until !== undefined
      if (size !== undefined && taken.end !== size && !canSpare) {
        const path = whatIs(filling!.path)
        throw new RangeError(`${path} is ${taken.end} bytes, but its place is ${size}`)
      }
      return { plan, shape, dataView, byteOffset, byteLength: size ?? taken.end }
    }
    if (items?.length === index) throwCount("more")
    cursor = taken.next
  }
}

/** Go through a list whose bytes are all there: gives the items, and then where they end */
export function* itemsOf(list: ListFrame): Generator<Part, number, undefined> {
  let cursor = START
  for (;;) {
    const taken = step(list, cursor, list.byteLength)
    if (taken.kind === "done") return taken.end
    if (taken.kind === "more") throwTooShort(nameOf(list.plan), taken.end, list.byteLength)
    yield taken.part
    cursor = taken.next
  }
}

// ---------------------------------------------------------------------------------------------
// What something is made from

const inside = (path: string, key: string | number) => (path === "" ? `${key}` : `${path}.${key}`)
const whatIs = (path: string) => (path === "" ? "The value" : path)

/** What a field or an item is made from */
const fillingFor = ({ values, path }: Filling, key: string | number): Filling => ({
  values: (values as { readonly [key: PropertyKey]: unknown } | undefined)?.[key],
  path: inside(path, key),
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

/** What the items of a list are made from, if something says */
export function itemsIn({ values, path }: Filling): readonly unknown[] | undefined {
  if (values === undefined || Array.isArray(values)) return values
  // One without a length can perhaps be gone through only once, and it can be made again, with more bytes
  if (typeof values === "object" && values !== null && "length" in values) {
    return Array.from(values as ArrayLike<unknown>)
  }
  throw new TypeError(`${whatIs(path)} must be an array`)
}

function throwNoEnd(plan: Plan): never {
  throw new RangeError(`${nameOf(plan)} does not say where it ends, so something must say its size`)
}
function throwTooShort(what: string, needed: number, given: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${given} are left`)
}
