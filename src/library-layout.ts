/**
 * @file Where everything is: `frameOf` finds the parts of a struct or a list in some bytes, and
 *   `step` the next item of a list. Making one is the same walk, over bytes that are 0, where each
 *   value is written as soon as it has a place: so a layout reads what was written before it, and
 *   making a struct cannot disagree with reading it.
 */

import {
  asField,
  contentOf,
  FIELD,
  fit,
  indexOfField,
  isNone,
  itemPlan,
  nameOf,
  roundUp,
  say,
  sizeOf,
  sizeOfValue,
  takesRest,
  throwNoSize,
  TYPE,
  writeValue,
  type Entry,
  type EntryLink,
  type Extent,
  type ListPlan,
  type Params,
  type Plan,
  type PrefixedPlan,
  type StructPlan,
  type ViewedPlan,
} from "./library-plan.ts"

/** A struct or a list in some bytes, with what a layout says of it in its plan */
export type Frame = StructFrame | ListFrame
interface Region {
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
}
export interface StructFrame extends Region {
  readonly plan: StructPlan
  /** Until its layout says where it ends, the most that it can be */
  byteLength: number
  /** Its fields: `undefined` for one that is not there, or has no place yet */
  readonly parts: readonly (Part | undefined)[]
  /** Which numbers are written from what they are said of, in one that is being made */
  readonly written?: Set<number> | undefined
}
export interface ListFrame extends Region {
  readonly plan: ListPlan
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

/** For a layout that depends on bytes past the end of those there are */
export class NeedsBytes extends Error {
  readonly count: number

  constructor(count: number) {
    super(`The layout depends on what is before byte ${count}, which is not there`)
    this.count = count
  }
}

/**
 * Where everything in a struct or a list is
 *
 * @param byteOffset Where it starts in the DataView
 * @param most How many bytes it can take. What does not say where it ends must be `fit` to them.
 * @throws {RangeError} If it needs more than that, or a size or an offset is not one
 * @throws {NeedsBytes} If where it ends depends on bytes that are not there
 */
export function frameOf(
  plan: ViewedPlan,
  dataView: DataView,
  byteOffset: number,
  most: number,
  filling?: Filling,
): Frame {
  if (takesRest(plan)) throwNoEnd(plan)
  if (most < (plan.fixedSize ?? 0)) throwTooShort(nameOf(plan), plan.fixedSize!, most)
  const region = { dataView, byteOffset }
  return plan.kind === "struct"
    ? structFrame(plan, region, most, filling)
    : listFrame(plan, region, most, filling)
}

function structFrame(
  plan: StructPlan,
  region: Region,
  most: number,
  filling: Filling | undefined,
): StructFrame {
  const { entries, layout, fixedSize, extents, isRow } = plan
  const { dataView, byteOffset } = region
  const byteLength = fixedSize ?? most
  if (extents !== undefined && layout === undefined && filling === undefined) {
    const isShort = plan.isOpen && extents.some(({ end }) => byteLength < end)
    if (!isShort) return { plan, dataView, byteOffset, byteLength, parts: extents }
  }
  if (filling !== undefined) checkMembers(plan, filling)
  const parts: (Part | undefined)[] = []
  const written = filling && new Set<number>()
  const frame: StructFrame = { plan, dataView, byteOffset, byteLength, parts, written }
  for (const e of entries) {
    const { at, optional, plan: field } = e
    const isThere = at !== undefined && !(optional === true && byteLength < at + field.fixedSize!)
    parts.push(isThere ? fieldPart(frame, e, field, at, filling) : undefined)
  }
  if (isRow) {
    let end = 0
    for (const e of entries) {
      const part = (parts[e.index] ??= nextPart(frame, e, end, filling))
      ;({ end } = part)
    }
    frame.byteLength = end
  }
  if (layout !== undefined) {
    const put = (e: Entry, options: PlaceOptions) =>
      (parts[e.index] = placeField(frame, e, options, filling))
    const given = layout({ fields: fieldsOf(frame, put), space: fixedSize })
    const end = fixedSize ?? endGiven(plan, given)
    if (most < end) throwTooShort(nameOf(plan), end, most)
    frame.byteLength = end
  }
  if (extents === undefined) {
    for (const { plan: field, index, optional } of entries) {
      const part = parts[index]
      if (part === undefined) {
        if (optional === true) continue
        throw new TypeError(`The layout must place ${nameOf(field)}`)
      }
      if (part.end <= frame.byteLength) continue
      throw new RangeError(
        `${nameOf(field)} ends at ${part.end}, but ${nameOf(plan)} at ${frame.byteLength}`,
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

/** Where a layout says that its struct ends */
function endGiven(plan: StructPlan, given: unknown): number {
  const end = (given as { readonly end?: unknown } | undefined)?.end
  if (typeof end === "number") return sizeOf(end, "end", plan)
  throw new TypeError(
    `The layout must give where ${nameOf(plan)} ends, as { end: 8 }, not ${JSON.stringify(given)}`,
  )
}

/** A field that starts where the one before it ends, or where another field says */
function nextPart(struct: StructFrame, e: Entry, end: number, filling: Filling | undefined): Part {
  if (e.choose === undefined) return linkedPart(struct, e, e.plan, end, filling)
  const plan = choosePlan(struct, e, filling)
  return { ...linkedPart(struct, e, plan, end, filling), plan }
}

/** The type of a field that is chosen for each struct */
function choosePlan(struct: StructFrame, e: Entry, filling: Filling | undefined): Plan {
  const { entries } = struct.plan
  const type = e.choose!((field: { readonly [FIELD]: NonNullable<Entry["info"]> }) => {
    const index = indexOfField(
      entries.map(({ info }) => info),
      field[FIELD],
    )
    const part = index === undefined ? undefined : struct.parts[index]
    if (index === undefined || part === undefined) {
      const what = index === undefined ? "something" : nameOf(entries[index]!.plan)
      throw new TypeError(`${nameOf(e.plan)} depends on ${what}, which is not a field before it`)
    }
    const { plan } = entries[index]!
    // It is written with what it is said of, so that must be there
    const isWaiting = (other: Entry) =>
      struct.parts[other.index] === undefined &&
      other.links.some(
        (link) => link.number === index && isMade(struct, filling, other.index, link),
      )
    if (!struct.written?.has(index) && entries.some(isWaiting)) {
      throw new TypeError(
        `${nameOf(e.plan)} depends on ${nameOf(plan)}, which is not known before what it is said of`,
      )
    }
    return valueAt(part.plan ?? plan, struct, part)
  }) as { readonly [TYPE]?: unknown; readonly [FIELD]: { readonly plan: Plan } } | undefined
  if (type?.[TYPE] !== true) throw new TypeError(`${nameOf(e.plan)} was not given a type`)
  return asField(type[FIELD].plan, e.plan.field!)
}

/**
 * Whether a number is written from what it is said of: if that is being made from something, or
 * nothing says what the number is. A place is not known from what is there, so it can be given.
 */
function isMade(
  { plan, written }: StructFrame,
  filling: Filling | undefined,
  index: number,
  { says, number }: EntryLink,
): boolean {
  if (filling === undefined) return false
  const isGiven = (i: number) => fillingFor(filling, plan.entries[i]!.name).values !== undefined
  return !(isGiven(number) || written!.has(number)) || (says !== "at" && isGiven(index))
}

/** A field, with what others say of it: those are read, or if it is being made, written */
function linkedPart(
  struct: StructFrame,
  e: Entry,
  plan: Plan,
  end: number,
  filling: Filling | undefined,
): Part {
  const { entries } = struct.plan
  const own = filling && fillingFor(filling, e.name)
  let at = e.info?.at ?? end
  let size: number | undefined
  let content = plan
  /** A size that is to be written, once it is known */
  let toWrite: EntryLink | undefined
  const planOf = ({ number }: EntryLink) => struct.parts[number]!.plan ?? entries[number]!.plan
  const write = (link: EntryLink, values: number) => {
    const place = struct.parts[link.number]!
    const { written } = struct
    if (written!.has(link.number)) {
      const before = valueAt(planOf(link), struct, place)
      if (before === values) return
      const number = nameOf(planOf(link))
      throw new RangeError(
        `${nameOf(plan)} needs ${number} to be ${values}, but it is ${String(before)}`,
      )
    }
    partAt(planOf(link), struct, place.at, place.size, { ...own!, values })
    written!.add(link.number)
  }
  for (const link of e.links) {
    const { says, depth, number } = link
    if (isNone(planOf(link))) continue
    const read = () => valueAt(planOf(link), struct, struct.parts[number]!)
    let from: number | undefined
    if (isMade(struct, filling, e.index, link)) {
      if (says === "at") {
        write(link, at)
        continue
      }
      if (depth === 0 && says !== "length") {
        toWrite = link
        continue
      }
      // Of the items, the first says how large each is. Without one, the number does, if it is given.
      const first = firstOf(own!, depth)
      if (depth === 0 || first?.values !== undefined) {
        from =
          says === "length"
            ? (itemsIn(first!)?.length ?? 0)
            : fitTo(itemPlan(content, depth), first!).fixedSize!
        write(link, from)
      }
    }
    const value = sizeOf(from ?? read(), says, plan)
    if (says === "at") {
      if (filling !== undefined && value < end) {
        throw new RangeError(
          `${nameOf(plan)} is to start at ${value}, before the last ends at ${end}`,
        )
      }
      at = value
    } else if (depth > 0 || says === "length") {
      let said: Params = says === "length" ? { length: value } : { size: value }
      for (let i = 0; i < depth; i++) said = { of: said }
      content = say(content, said)
    } else size = sizeOf(says === "to" ? value - at : value, "size", plan)
  }
  const left = Math.max(struct.byteLength - at, 0)
  if (toWrite === undefined) return sizedPart(plan, content, struct, at, left, size, own)
  const from = toWrite.says === "to" ? 0 : at
  let part = partAt(fitTo(content, own!), struct, at, left, own)
  const whole = roundUp(part.end - from, e.align ?? 1)
  if (whole !== part.end - from) {
    part = sizedPart(plan, content, struct, at, left, from + whole - at, own)
  }
  write(toWrite, whole)
  return part
}

/** What the first of the items in something is made from, or of those in that */
function firstOf(filling: Filling, depth: number): Filling | undefined {
  if (depth === 0) return filling
  const items = itemsIn(filling)
  return items?.length
    ? firstOf(fillingFor({ ...filling, values: items }, 0), depth - 1)
    : undefined
}

/**
 * Something that is to take `size` bytes, if that is said
 *
 * @param plan What it is called in errors
 */
function sizedPart(
  plan: Plan,
  content: Plan,
  region: Region,
  at: number,
  left: number,
  size: number | undefined,
  filling: Filling | undefined,
): Part {
  if (size !== undefined && left < size) throwTooShort(nameOf(plan), size, left)
  const whole = size === undefined ? content : fit(content, size)
  if (takesRest(whole)) throwNoSize(whole)
  const part = partAt(whole, region, at, left, filling)
  const taken = part.end - at
  if (taken === (size ?? taken)) return part
  throw new RangeError(`${nameOf(plan)} is ${taken} bytes, but should be ${size}`)
}

/** @param plan That of the field, with what a layout says of it */
function fieldPart(
  struct: StructFrame,
  e: Entry,
  plan: Plan,
  at: number,
  filling: Filling | undefined,
): Part {
  const left = Math.max(struct.byteLength - at, 0)
  const size = plan.fixedSize ?? 0
  if (left < size) throwTooShort(nameOf(plan), size, left)
  return partAt(plan, struct, at, left, filling && fillingFor(filling, e.name))
}

/**
 * Something of any type, in what it is in
 *
 * @param at Where it starts in that
 * @param most As for `frameOf`
 */
export function partAt(
  plan: Plan,
  region: Region,
  at: number,
  most: number,
  filling?: Filling,
): Part {
  if (plan.kind === "prefixed") return prefixedPart(plan, region, at, most, filling)
  const { dataView } = region
  const start = region.byteOffset + at
  if (plan.kind !== "basic") {
    const frame = frameOf(plan, dataView, start, most, filling)
    const { byteLength: size } = frame
    return { start: at, at, size, end: at + size, frame }
  }
  const { fixedSize: size, type, said } = plan
  if (size === undefined) throwNoEnd(plan)
  if (most < size) throwTooShort(nameOf(plan), size, most)
  const value = filling && (said.value ?? filling.values)
  if (value !== undefined) {
    if (dataView.byteLength < start + size) throw new NeedsBytes(start + size)
    writeValue(type, placeIn(region, { at, size }), value, whatIs(filling!.path))
  }
  return { start: at, at, size, end: at + size, frame: undefined }
}

/** The place of a value alone */
export const placeIn = (
  { dataView, byteOffset }: Region,
  { at, size }: Pick<Extent, "at" | "size">,
): DataView => new DataView(dataView.buffer, dataView.byteOffset + byteOffset + at, size)

/** Something after its size, or its count: that is read, or if it is being made, written */
function prefixedPart(
  plan: PrefixedPlan,
  region: Region,
  start: number,
  most: number,
  filling: Filling | undefined,
): Part {
  const { says, prefix, item, fixedSize } = plan
  const number = partAt(prefix, region, start, most)
  const left = (fixedSize ?? most) - number.size
  let size = fixedSize === undefined ? undefined : left
  let content = item
  if (filling !== undefined) {
    const length = says === "count" ? (itemsIn(filling)?.length ?? 0) : undefined
    content = fitTo(say(item, { length }), filling)
  } else {
    const value = sizeOf(valueAt(prefix, region, number), says, plan)
    if (says === "count") content = say(item, { length: value })
    else size = value
  }
  const part = sizedPart(plan, content, region, number.end, left, size, filling)
  if (filling !== undefined) {
    const { length } = contentOf(content) as ListPlan
    const values = says === "count" ? length : part.end - number.end
    partAt(prefix, region, start, most, { ...filling, values })
  }
  return { ...part, start }
}

/** Something that is as large as what it is made from, if nothing else says its size */
export function fitTo(plan: Plan, filling: Filling): Plan {
  if (!takesRest(plan)) return plan
  const { values, path } = filling
  if (plan.kind === "basic") {
    return say(plan, {
      size: values === undefined ? 0 : sizeOfValue(plan.type, values, whatIs(path)),
    })
  }
  return plan.kind === "struct" ? plan : say(plan, { length: itemsIn(filling)?.length ?? 0 })
}

/** The value of a basic type, or what `get` gives for it if that is live */
function valueAt(plan: Plan, { dataView, byteOffset }: Region, { at, size }: Extent): unknown {
  const content = contentOf(plan)
  if (content.kind !== "basic") throw new TypeError(`${nameOf(plan)} is not a value`)
  const start = byteOffset + at
  if (dataView.byteLength < start + size) throw new NeedsBytes(start + size)
  return content.type.get(dataView, start, size)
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
  /** The item before it: all that `next` is told */
  readonly previous: Part | undefined
}
export const START: Cursor = Object.freeze({ at: 0, index: 0, previous: undefined })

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
  plan: ListPlan,
  region: Region,
  { at, index, previous }: Cursor,
  most: number = Infinity,
  filling?: Filling,
): Step {
  const { each, length, fixedSize: size } = plan
  /** Whether the list ends with its place, and that ends there */
  const isEnd = (offset: number) => offset === size && length === undefined
  if (index === length || isEnd(at)) return { kind: "done", end: at }
  let start = at
  if (plan.kind === "sequence" && plan.next !== undefined && previous !== undefined) {
    const given = plan.next(new Place(region, plan.item, previous)) as { at?: unknown } | undefined
    if (given === undefined) return { kind: "done", end: at }
    start = sizeOf(given.at, "next offset", plan)
    if (start < at) {
      throw new RangeError(
        `An item of ${nameOf(plan)} starts at ${start}, before the last ends at ${at}`,
      )
    }
    if (isEnd(start)) return { kind: "done", end: start }
  }
  const stride = strideOf(plan)
  const left = (size ?? most) - start
  if (left < (stride ?? 1)) {
    throw new RangeError(`${nameOf(plan)} has ${size ?? most} bytes, too few for item ${index}`)
  }
  const { dataView, byteOffset } = region
  const more = (end: number): Step => ({
    kind: "more",
    end,
    canEnd: takesRest(plan) && dataView.byteLength <= byteOffset + at,
  })
  let part: Part
  try {
    part = partAt(each, region, start, stride ?? left, filling)
  } catch (error) {
    if (error instanceof NeedsBytes) return more(error.count - byteOffset)
    throw error
  }
  // An item of an array has a stride to itself, whatever it takes of that
  const end = stride === undefined ? part.end : start + stride
  if (end === start) throw new RangeError(`An item of ${nameOf(plan)} takes no bytes`)
  if (dataView.byteLength < byteOffset + end) return more(end)
  return { kind: "item", part, next: { at: end, index: index + 1, previous: part } }
}

export function strideOf(plan: ListPlan): number | undefined {
  if (plan.kind === "sequence") return undefined
  if (plan.stride !== undefined) return plan.stride
  throw new TypeError(`The items of ${nameOf(plan)} have no size, so something must say its stride`)
}

function listFrame(
  plan: ListPlan,
  region: Region,
  most: number,
  filling: Filling | undefined,
): ListFrame {
  strideOf(plan)
  const { length, fixedSize: size, expects } = plan
  const { dataView, byteOffset } = region
  const items = filling && itemsIn(filling)
  const throwCount = (count: string | number) => {
    throw new RangeError(
      `${whatIs(filling!.path)} has ${items!.length} items, but there are ${count} in its place`,
    )
  }
  if (items !== undefined && items.length !== (length ?? items.length)) throwCount(length!)
  // Its items are found when they are asked for. One that is made has its fixed values written too.
  const isToFill = filling !== undefined && (items !== undefined || expects)
  if (size !== undefined && !isToFill) return { plan, dataView, byteOffset, byteLength: size }
  let cursor = START
  for (;;) {
    const { index } = cursor
    const own = filling && fillingFor({ ...filling, values: items }, index)
    const taken = step(plan, region, cursor, most, own)
    if (taken.kind === "more") {
      // Each item that is left takes at least a byte
      const left = length === undefined ? 0 : length - index - 1
      throw new NeedsBytes(byteOffset + taken.end + left * (plan.item.fixedSize ?? 1))
    }
    if (taken.kind === "done") {
      if (index < (items?.length ?? 0)) throwCount(index)
      // One that `next` ends can be made with bytes to spare
      const canSpare = plan.kind === "sequence" && plan.next !== undefined
      if (size !== undefined && taken.end !== size && !canSpare) {
        const path = whatIs(filling!.path)
        throw new RangeError(`${path} is ${taken.end} bytes, but its place is ${size}`)
      }
      return { plan, dataView, byteOffset, byteLength: size ?? taken.end }
    }
    if (items?.length === index) throwCount("more")
    cursor = taken.next
  }
}

/** Go through a list whose bytes are all there: gives the items, and then where they end */
export function* itemsOf(list: ListFrame): Generator<Part, number, undefined> {
  let cursor = START
  for (;;) {
    const taken = step(list.plan, list, cursor, list.byteLength)
    if (taken.kind === "done") return taken.end
    if (taken.kind === "more") throwTooShort(nameOf(list.plan), taken.end, list.byteLength)
    yield taken.part
    cursor = taken.next
  }
}

// ---------------------------------------------------------------------------------------------
// What a layout, and a list's `next`, are given

/** What a layout says of the place of a field: `to` is another way to say its size */
type PlaceOptions = Params & { readonly at: number; readonly to?: number | undefined }

function placeField(
  struct: StructFrame,
  e: Entry,
  options: PlaceOptions,
  filling: Filling | undefined,
): Part {
  const { at, to } = options
  sizeOf(at, "offset", e.plan)
  const size = to === undefined ? options.size : to - at
  const plan = say(e.plan, { ...options, at: undefined, to: undefined, size } as Params)
  if (takesRest(plan)) throwNoSize(plan)
  return fieldPart(struct, e, plan, at, filling)
}

/** The fields of a struct, by name: `undefined` for an optional one that is not there */
function fieldsOf(
  struct: StructFrame,
  put?: (e: Entry, options: PlaceOptions) => Part,
): { readonly [name: string]: Place | undefined } {
  const fields = Object.create(null) as Record<string, Place | undefined>
  for (const e of struct.plan.entries) {
    const part = struct.parts[e.index]
    const isToPlace = put !== undefined && e.at === undefined
    const own = isToPlace ? (options: PlaceOptions) => put(e, options) : undefined
    fields[e.name] =
      part || isToPlace ? new Place(struct, part?.plan ?? e.plan, part, own) : undefined
  }
  return fields
}

/** A field, or an item: where it is, and what it holds; and for one with no place yet, `place` */
class Place {
  readonly #in: Region
  readonly #plan: Plan
  #part: Part | undefined
  readonly #put: ((options: PlaceOptions) => Part) | undefined

  constructor(
    region: Region,
    plan: Plan,
    part: Part | undefined,
    put?: (options: PlaceOptions) => Part,
  ) {
    this.#in = region
    this.#plan = plan
    this.#part = part
    this.#put = put
  }

  get at(): number {
    return this.#placed.start
  }

  get end(): number {
    return this.#placed.end
  }

  get value(): unknown {
    return valueAt(this.#plan, this.#in, this.#placed)
  }

  get fields(): unknown {
    if (contentOf(this.#plan).kind !== "struct") {
      throw new TypeError(`${nameOf(this.#plan)} has no fields`)
    }
    return fieldsOf(partFrame(this.#plan, this.#in, this.#placed) as StructFrame)
  }

  place(options: PlaceOptions): this {
    if (this.#part !== undefined || this.#put === undefined) {
      throw new TypeError(`${nameOf(this.#plan)} has a place already`)
    }
    this.#part = this.#put(options)
    return this
  }

  get #placed(): Part {
    if (this.#part === undefined) throw new TypeError(`${nameOf(this.#plan)} has no place yet`)
    return this.#part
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
  // One without a length can perhaps be gone through only once, and a layout can run again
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
