/**
 * @file Structs: what gives their fields their places in some bytes, by their layout, their `at`,
 *   and each other; and what the types of those fields take from it (`Scope`)
 */

import { Struct, structBytes } from "./core.ts"
import type { BasicType } from "./library.ts"
import { DATAVIEW as importedDATAVIEW, OFFSET as importedOFFSET } from "./internals.ts"
import { BasicPlan, NONE } from "./library-basic.ts"
import {
  FIELD,
  fillingFor,
  FITTING,
  inside,
  nameOf,
  NeedsBytes,
  placeSized,
  Plan,
  roundUp,
  sizeOf,
  throwNoEnd,
  throwTooShort,
  TYPE,
  whatIs,
  type Expected,
  type Extent,
  type FieldInfo,
  type Filling,
  type Frame,
  type Hook,
  type Link,
  type Params,
  type Part,
  type Scope,
  type Shape,
} from "./library-plan.ts"
import {
  labelOf,
  Par,
  placesOf,
  Seq,
  type FieldsInfo,
  type Layout,
  type Owner,
  type Placed,
} from "./library-layout.ts"
import { FRAME, framedMaker, ViewedPlan, type Framed, type ViewType } from "./library-views.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET

// ---------------------------------------------------------------------------------------------
// Structs

/** What declares a struct */
export interface StructOptions {
  readonly fields: FieldsInfo
  readonly size?: number | undefined
  readonly finish?: Hook | undefined
}

/** Where a field starts, as far as that is known before there are any bytes */
interface Start {
  /** `undefined` if that is not the same in every struct */
  readonly at?: number | undefined
  /** It is never before this */
  readonly least: number
}
/** A field, with all that is known of it in every struct */
interface Entry extends FieldInfo, Placed, Start {
  /** In the order that they have their places */
  readonly index: number
  /** Where it is, if that is the same in every struct that has it */
  readonly extent: Extent | undefined
  /** What other fields say of it, or of what is in it */
  readonly links: readonly Link[]
}
export interface StructFrame extends Frame {
  readonly plan: StructPlan
  /** Its fields: `undefined` for one that is not there */
  readonly parts: readonly (Part | undefined)[]
  /** Whether it was made, so that which branch of a union it has is known */
  readonly isMade: boolean
}

export class StructPlan extends ViewedPlan {
  readonly kind = "struct"
  readonly entries: readonly Entry[]
  /** Where they are. Each stands for itself by its index. */
  readonly layout: Layout<number>
  /** Those that say themselves where they are, and are not in the layout */
  readonly apart: readonly number[]
  /** What is always the same at the start of it: those fields, where they end, and what is after */
  readonly lead: {
    readonly parts: readonly Part[]
    readonly after: End
    readonly reach: number
    readonly rest: Layout<number>
  }
  /** Where each field is, if that is the same in every struct */
  readonly extents: readonly Extent[] | undefined
  /** Whether it can end before some of its fields do */
  readonly hasOptional: boolean
  /** Whether it ends where its place does, so that something must say where that is */
  readonly isOpen: boolean
  /** Whether fields can have some of the same bytes */
  readonly canOverlap: boolean
  readonly finish: Hook | undefined
  /** What its fields were made for */
  readonly owner: Owner | undefined
  readonly expects: boolean
  fixedSize: number | undefined
  protected get takes(): readonly (keyof Params)[] {
    return ["size"]
  }

  /** @param owner For one that is given a function: what its fields were made for */
  constructor({ fields, size, finish }: StructOptions, owner?: Owner) {
    super()
    const { placed, layout, apart } = placesOf(fields, owner)
    const links = placed.map(({ info }) => [...(info.links ?? []), ...info.plan.links])
    /** Which of them depend on what the bytes hold: what is after those has no place yet */
    const isFree = placed.map(({ info }, i) => info.choose !== undefined || links[i]!.length > 0)
    const starts: Start[] = []
    const place = (item: Layout<number>, start: Start): Start => {
      if (item instanceof Seq) return item.items.reduce((end, each) => place(each, end), start)
      if (item instanceof Par) {
        const ends = [start, ...item.items.map((each) => place(each, start))]
        const isKnown = ends.every(({ at }) => at !== undefined)
        const least = Math.max(...ends.map((end) => end.least))
        return { at: isKnown ? least : undefined, least }
      }
      const { at, plan, links: own } = placed[item]!.info
      const isMoved = own?.some(({ says }) => says === "at") === true
      const from = isMoved
        ? { at: undefined, least: 0 }
        : at === undefined
          ? start
          : { at, least: at }
      starts[item] = from
      const size = isFree[item] ? undefined : plan.fixedSize
      const isKnown = from.at !== undefined && size !== undefined
      const least = from.least + (plan.fixedSize ?? 0)
      return { at: isKnown ? least : undefined, least }
    }
    const { at: last } = place(layout, { at: 0, least: 0 })
    for (const index of apart) place(index, { at: 0, least: 0 })
    const entries = placed.map((field, index): Entry => {
      const { name, info } = field
      const { choose, align } = info
      for (const link of links[index]!) indexIn(placed, index, link, owner)
      const plan = name === undefined ? info.plan : info.plan.as({ name, struct: this.id })
      const { at } = starts[index]!
      const size = isFree[index] ? undefined : plan.fixedSize
      const extent =
        at === undefined || size === undefined ? undefined : { at, size, end: at + size }
      return {
        ...field,
        extent,
        index,
        ...starts[index]!,
        choose,
        align,
        plan,
        links: links[index]!,
      }
    })
    const extents = entries.flatMap(({ extent }) => extent ?? [])
    this.entries = entries
    this.layout = layout
    this.lead = leadOf(layout, entries)
    this.apart = apart
    this.extents = extents.length === entries.length ? extents : undefined
    this.hasOptional = entries.some((e) => e.isOptional)
    this.isOpen = this.hasOptional || entries.some((e) => e.isRest)
    this.canOverlap = entries.some(
      ({ isInPar, info }) =>
        isInPar || info.at !== undefined || info.links?.some(({ says }) => says === "at"),
    )
    this.finish = finish
    this.owner = owner
    this.expects = this.hasOptional || finish !== undefined || entries.some((e) => e.plan.expects)
    if (size !== undefined) {
      sizeOf(size, "size", this)
      if (this.isOpen) throw new TypeError("A struct with a size has no optional fields, or a rest")
    }
    this.fixedSize = this.isOpen ? undefined : (size ?? last)
    for (const e of entries) checkField(e, this)
  }

  protected settle(): void {
    const { size } = this.said
    if (size === this.fixedSize) return
    if (!this.isOpen) {
      throw new TypeError(`${nameOf(this)} says itself where it ends, so it does not take a size`)
    }
    this.fixedSize = size
  }

  get takesRest(): boolean {
    return this.isOpen && this.fixedSize === undefined
  }

  shape(given?: number, filling?: Filling): Shape {
    const isGiven = this.isOpen && given !== FITTING
    const size = this.fixedSize ?? (isGiven ? given : undefined)
    const isFitting = given === FITTING && filling !== undefined && this.saysSize(filling)
    return { size, takesRest: this.takesRest && size === undefined && !isFitting }
  }
  /** Whether what it is made from says how large it is: if it has a rest, that must be there */
  private saysSize(filling: Filling): boolean {
    return this.entries.every(({ isRest, isInPar, name, plan, choose, links }) => {
      if (!isRest) return true
      const own = fillingFor(filling, name!)
      if (own.values === undefined) return isInPar
      // If other fields say what it is, that is found when it has its place
      return choose !== undefined || links.length > 0 || !plan.shape(FITTING, own).takesRest
    })
  }

  protected frame(
    dataView: DataView,
    byteOffset: number,
    most: number,
    { size, takesRest }: Shape,
    filling?: Filling,
  ): StructFrame {
    if (takesRest) throwNoEnd(this)
    if (size !== undefined && most < size) throwTooShort(this, size, most)
    const { extents } = this
    if (extents !== undefined && filling === undefined) {
      const byteLength = size!
      if (!this.hasOptional || extents.every(({ end }) => end <= byteLength)) {
        return { plan: this, dataView, byteOffset, byteLength, parts: extents, isMade: false }
      }
    }
    return new Placing(this, dataView, byteOffset, size, most, filling).run()
  }

  protected *expectedIn(frame: StructFrame, prefix: string): Generator<Expected> {
    const { parts, byteLength, isMade } = frame
    const own = prefix.slice(0, -1)
    if (this.hasOptional) {
      const isMet = () => Math.max(0, ...parts.map((part) => part?.end ?? 0)) === byteLength
      yield { path: own, isMet, write: () => {} }
    }
    for (const { name, index, plan, choose, isInPar } of this.entries) {
      const part = parts[index]
      if (part === undefined) continue
      // Nothing says that its bytes are its own
      if (isInPar && choose === undefined && !isMade) continue
      const path = name === undefined ? own : prefix + name
      yield* (part.plan ?? plan).expected(frame, part, path)
    }
    if (this.finish === undefined) return
    const view = this.views.make(frame)
    const values = this.finish(view, structBytes(view))
    if (typeof values !== "object" || values === null) {
      throw new TypeError(
        `The finish of ${nameOf(this)} must give an object, not ${String(values)}`,
      )
    }
    for (const [name, value] of Object.entries(values)) {
      const e = this.entries.find((entry) => entry.name === name)
      const part = e && parts[e.index]
      const own = part?.plan ?? e?.plan
      if (!(own instanceof BasicPlan)) {
        throw new TypeError(
          `The finish of ${nameOf(this)} gives ${name}, which is not a field with a value`,
        )
      }
      if (part !== undefined && own.type !== NONE) {
        yield own.shouldHold(frame, part, prefix + name, value)
      }
    }
  }

  protected makeViews(): ViewType {
    class View extends Struct {}
    for (const e of this.entries) {
      if (e.name === undefined) continue
      const member = { ...memberOf(e), enumerable: true, configurable: true }
      Object.defineProperty(View.prototype, e.name, member)
    }
    const { prototype } = View
    const Maker = framedMaker(prototype)
    return { prototype, make: (frame) => new Maker(frame) }
  }
}

/**
 * Which field a number is, that another takes, or something in its type: it must be before that in
 * the same struct
 *
 * @param owner What the fields of that struct were made for
 */
function indexIn(
  fields: readonly Placed[],
  index: number,
  { says, number }: Link,
  owner: Owner | undefined,
): number {
  const name = labelOf(fields[index]!)
  if (number.owner === undefined || number.owner !== owner) {
    throw new TypeError(
      `The ${says} of ${name} is a field that was not made by the "e" of the same struct`,
    )
  }
  const from = fields.findIndex((other) => other.info === number)
  if (from < 0) throw new TypeError(`The ${says} of ${name} is a field that is not in its struct`)
  if (index < from) {
    throw new TypeError(`${name} must be after ${labelOf(fields[from]!)}, which is read first`)
  }
  return from
}

function leadOf(layout: Layout<number>, entries: readonly Entry[]): StructPlan["lead"] {
  const parts: Extent[] = []
  const items = layout instanceof Seq ? layout.items : [layout]
  for (const item of items) {
    const e = typeof item === "number" ? entries[item]! : undefined
    // Fields are in the order of the layout, so these are the first
    if (e?.extent === undefined) break
    parts.push(e.extent)
  }
  const end = parts.at(-1)?.end ?? 0
  const reach = Math.max(0, ...parts.map((part) => part.end))
  return { parts, after: { end, there: end }, reach, rest: new Seq(items.slice(parts.length)) }
}

function checkField(e: Entry, struct: StructPlan): void {
  const { plan, least, extent, links, choose, isRest, isOptional, info } = e
  const saysSize = links.some(({ says }) => says === "size" || says === "to")
  if (isRest) {
    if (isOptional) throw new TypeError(`${nameOf(plan)} is the rest, so it is always there`)
    if (choose === undefined && !plan.takesRest) {
      throw new TypeError(`${nameOf(plan)} says itself where it ends, so it is not the rest`)
    }
  } else if (plan.takesRest && !saysSize && choose === undefined) {
    throw new TypeError(`${nameOf(plan)} does not say where it ends: give it a size`)
  }
  if (
    isOptional &&
    (choose !== undefined || info.links?.some(({ says }) => says === "at" || says === "to"))
  ) {
    throw new TypeError(
      `${nameOf(plan)} is optional, so other fields cannot say what or where it is`,
    )
  }
  if (isOptional && !links.some(({ says }) => says === "size")) {
    // Whatever the numbers that it goes by are
    const { size } = plan.shape(undefined, undefined, { number: () => 0 })
    if (size === undefined) {
      throwUnsized(plan)
    }
  }
  sizeOf(least, "offset", plan)
  const end = least + (plan.fixedSize ?? 0)
  if (struct.fixedSize !== undefined && struct.fixedSize < end) {
    throw new RangeError(
      `${nameOf(plan)} ends at ${end}${extent === undefined ? " or after" : ""}, but its struct at ${struct.fixedSize}`,
    )
  }
}
function throwUnsized(plan: Plan): never {
  throw new TypeError(
    `${nameOf(plan)} is optional, so its size must be known before what it holds is read`,
  )
}

// ---------------------------------------------------------------------------------------------
// Where the fields are

/** Where some fields end */
interface End {
  readonly end: number
  /** Where the last of them that is there does, since an optional one has a place without that */
  readonly there: number
}
const lastOf = (ends: readonly End[]): End => ({
  end: Math.max(...ends.map(({ end }) => end)),
  there: Math.max(...ends.map(({ there }) => there)),
})

/** A struct whose fields are given their places, one after another */
class Placing implements StructFrame {
  readonly plan: StructPlan
  readonly dataView: DataView
  readonly byteOffset: number
  /** Until all its fields have a place, the most that it can be */
  byteLength: number
  readonly parts: (Part | undefined)[]
  readonly isMade: boolean
  readonly #size: number | undefined
  readonly #filling: Filling | undefined
  /** Which numbers something went by, in one that is being made, so that they cannot change */
  readonly #settled: Set<number> | undefined
  readonly #most: number
  /** Where the last of what is there ends */
  #reach = 0
  /** What each field holds that is given a value, if another could change that */
  readonly #held: Map<Entry, unknown> = new Map()

  constructor(
    plan: StructPlan,
    dataView: DataView,
    byteOffset: number,
    size: number | undefined,
    most: number,
    filling: Filling | undefined,
  ) {
    this.plan = plan
    this.dataView = dataView
    this.byteOffset = byteOffset
    this.byteLength = size ?? most
    this.parts = plan.entries.map(() => undefined)
    this.isMade = filling !== undefined
    this.#most = most
    this.#size = size
    this.#filling = filling
    this.#settled = filling && new Set()
  }

  run(): StructFrame {
    const { plan: struct, parts } = this
    const { entries, extents } = struct
    if (this.#filling !== undefined) checkMembers(struct, this.#filling)
    const { end } = this.#placeLayout()
    for (const index of struct.apart) this.#placeAll(index, { end: 0, there: 0 })
    if (this.#size === undefined && Number.isNaN(this.#reach)) {
      throw new RangeError(
        `Where ${nameOf(struct)} ends depends on fields in parallel, and nothing says how large one of them is`,
      )
    }
    if (this.#size === undefined && struct.isOpen) {
      // Now that it is known how large it is, so is which fields are there
      const { dataView, byteOffset } = this
      return new Placing(struct, dataView, byteOffset, this.#reach, this.#most, this.#filling).run()
    }
    this.byteLength = this.#size ?? end
    for (const e of this.byteLength < this.#reach && extents === undefined ? entries : []) {
      const part = parts[e.index]
      if (part === undefined || part.end <= this.byteLength) continue
      throw new RangeError(
        `${nameOf(e.plan)} ends at ${part.end}, but ${nameOf(struct)} at ${this.byteLength}`,
      )
    }
    for (const [e, value] of this.#held) {
      if (isSame(this.#holds(e), value)) continue
      throw new RangeError(
        `${inside(this.#filling!.path, e.name!)} does not hold what it is given, since another field has some of the same bytes`,
      )
    }
    return this
  }

  #placeLayout(): End {
    const { layout, lead } = this.plan
    // One that does not fit is an error, which that finds
    if (this.#filling !== undefined || this.byteLength < lead.reach)
      return this.#placeAll(layout, { end: 0, there: 0 })
    for (let i = 0; i < lead.parts.length; i++) this.parts[i] = lead.parts[i]
    this.#reach = lead.reach
    return this.#placeAll(lead.rest, lead.after)
  }
  /**
   * Give the fields of a layout their places
   *
   * @param after What it starts after
   */
  #placeAll(layout: Layout<number>, after: End): End {
    if (layout instanceof Seq) {
      return layout.items.reduce<End>((end, item) => this.#placeAll(item, end), after)
    }
    if (layout instanceof Par) {
      // Those that are left alone go by what the others have written
      const isIdle = layout.items.map((item) => this.#isIdle(item))
      const ends = layout.items.filter((_, i) => !isIdle[i]).map((i) => this.#placeAll(i, after))
      const idle = layout.items.filter((_, i) => isIdle[i]).map((i) => this.#skip(i, after))
      return lastOf([after, ...ends, ...idle])
    }
    const e = this.plan.entries[layout]!
    const { end, there } = after
    const { extent } = e
    // Not worked out again, unless it is written, or does not fit
    if (this.#filling === undefined && extent !== undefined && extent.end <= this.byteLength) {
      this.parts[layout] = extent
      this.#reach = Math.max(this.#reach, extent.end)
      return { end: extent.end, there: extent.end }
    }
    if (Number.isNaN(end) && e.info.at === undefined) {
      throw new RangeError(
        `Where ${nameOf(e.plan)} is depends on fields in parallel, and nothing says how large one of them is`,
      )
    }
    const plan = e.choose === undefined ? e.plan : this.#choose(e)
    const isAway = e.isOptional && !this.#isGiven(e) ? this.#endIfAway(e, plan, end) : undefined
    if (isAway !== undefined) return { end: isAway, there }
    // The rest starts before a field that is not there, so that nothing of that is lost
    const isCut = this.#size === undefined || this.#size < end
    const part = this.#place(e, plan, e.isRest && isCut ? there : end)
    this.parts[layout] = e.choose === undefined ? part : { ...part, plan }
    // One that is always the same is not for what it is said of to change
    if (plan.expects) this.#settled?.add(layout)
    if (this.plan.canOverlap && this.#isGiven(e)) this.#held.set(e, this.#holds(e))
    this.#reach = Math.max(this.#reach, part.end)
    return { end: part.end, there: part.end }
  }
  /** Whether nothing says that what is made has any of a layout, so that is left alone */
  #isIdle(layout: Layout<number>): boolean {
    if (this.#filling === undefined) return false
    if (typeof layout !== "number") return layout.items.every((item) => this.#isIdle(item))
    const e = this.plan.entries[layout]!
    return e.choose === undefined && !this.#isGiven(e)
  }
  /** As `placeAll`, of what is left alone: nothing is written, but what is after it is after that */
  #skip(layout: Layout<number>, after: End): End {
    if (layout instanceof Seq) {
      return layout.items.reduce<End>((end, item) => this.#skip(item, end), after)
    }
    if (layout instanceof Par) return lastOf(layout.items.map((item) => this.#skip(item, after)))
    const e = this.plan.entries[layout]!
    const isKnown = e.info.links?.some(({ says }) => says !== "size") !== true
    const size = isKnown ? this.#sizeOf(e, e.plan, true) : undefined
    const end = (e.info.at ?? after.end) + (size ?? NaN)
    if (e.isOptional) return { end, there: after.there }
    this.#reach = Math.max(this.#reach, end)
    return { end, there: end }
  }
  /** Where an optional field would end, if that is after the struct does: so it is not there */
  #endIfAway(e: Entry, plan: Plan, start: number): number | undefined {
    const size = this.#sizeOf(e, plan, false)
    if (size === undefined) {
      throwUnsized(plan)
    }
    const end = (e.info.at ?? start) + size
    return this.#size === undefined || this.#size < end ? end : undefined
  }
  /**
   * The size of a field that is not given a value, if that is known without what it holds
   *
   * @param isSettling Whether something goes by that, so that no number it depends on can change
   */
  #sizeOf(e: Entry, plan: Plan, isSettling: boolean): number | undefined {
    const { entries, owner } = this.plan
    const number: Scope["number"] = (link, of) => {
      const index = indexIn(entries, e.index, link, owner)
      const value = this.#valueOf(entries[index]!)
      if (isSettling) this.#settled?.add(index)
      return value === undefined ? undefined : sizeOf(value, link.says, of)
    }
    const link = e.info.links?.find(({ says }) => says === "size")
    if (link !== undefined) return number(link, plan)
    return plan.shape(undefined, undefined, { number }).size
  }
  /** What a field that is there holds, as something that does not change with the bytes */
  #holds(e: Entry): unknown {
    const part = this.parts[e.index]!
    const plan = part.plan ?? e.plan
    const value = plan instanceof BasicPlan ? plan.get(this, part) : undefined
    if (typeof value !== "object" && plan instanceof BasicPlan) return value
    const { buffer, byteOffset } = this.dataView
    return new Uint8Array(buffer, byteOffset + this.byteOffset + part.at, part.size).slice()
  }

  /** Whether what the struct is made from has a value for a field */
  #isGiven({ name }: Entry): boolean {
    if (this.#filling === undefined || name === undefined) return false
    return fillingFor(this.#filling, name).values !== undefined
  }

  /** What a field holds that has its place already: `undefined` if it is not there */
  #valueOf({ index, plan }: Entry): unknown {
    const part = this.parts[index]
    if (part === undefined) return undefined
    const own = part.plan ?? plan
    if (!(own instanceof BasicPlan)) throw new TypeError(`${nameOf(own)} is not a value`)
    const end = this.byteOffset + part.end
    if (this.dataView.byteLength < end) throw new NeedsBytes(end)
    return own.get(this, part)
  }

  /** The type of a field that is chosen for each struct */
  #choose(e: Entry): Plan {
    const type = e.choose!((field: { readonly [FIELD]: FieldInfo }) =>
      this.#ask(e, field[FIELD]),
    ) as { readonly [TYPE]?: unknown; readonly [FIELD]: { readonly plan: Plan } } | undefined
    if (type?.[TYPE] !== true) throw new TypeError(`${nameOf(e.plan)} was not given a type`)
    return type[FIELD].plan.as(e.plan.field!)
  }
  /** What a field holds, that `e` or something in it depends on */
  #ask(e: Entry, info: FieldInfo): unknown {
    const { entries } = this.plan
    const number = entries.find((other) => other.info === info)
    if (number === undefined) {
      throw new TypeError(`${nameOf(e.plan)} depends on a field that is not in its struct`)
    }
    const { index } = number
    const name = labelOf(number)
    if (e.index <= index) {
      throw new TypeError(`${nameOf(e.plan)} depends on ${name}, which is not before it`)
    }
    // It is written with what it is said of, so that must be there
    const isWaiting = (other: Entry) =>
      e.index < other.index && other.links.some((link) => link.number === info)
    if (this.#filling !== undefined && !this.#isKnown(number) && entries.some(isWaiting)) {
      throw new TypeError(
        `${nameOf(e.plan)} depends on ${name}, which is not known before what it is said of`,
      )
    }
    this.#settled?.add(index)
    return this.#valueOf(number)
  }

  #isKnown(number: Entry): boolean {
    return this.#settled?.has(number.index) === true || this.#isGiven(number)
  }

  /**
   * What a number says of a field, or of something in it
   *
   * @param made What it is by what the field is made from. A place, or a stride, is not known from
   *   what is there, so one that is given is used.
   */
  #number(e: Entry, link: Link, plan: Plan, made?: number | null): number | undefined {
    const { says } = link
    const { entries, owner } = this.plan
    const index = indexIn(entries, e.index, link, owner)
    const number = entries[index]!
    const value = this.#valueOf(number) as number | undefined
    // It is `none`
    if (value === undefined) return undefined
    const settled = this.#settled
    if (settled === undefined) return sizeOf(value, says, plan)
    if (made === null && !this.#isKnown(number)) {
      const what = says === "to" ? "size" : says
      throw new RangeError(
        `${nameOf(plan)} does not say its ${what}, so ${nameOf(number.plan)} must be given`,
      )
    }
    const canSay = (says !== "at" && says !== "stride") || !this.#isKnown(number)
    const known = sizeOf(made != null && canSay ? made : value, says, plan)
    if (known !== value) {
      const own = this.parts[index]!.plan ?? number.plan
      if (settled.has(index)) {
        throw new RangeError(
          `${nameOf(plan)} needs ${nameOf(own)} to be ${known}, but it is ${value}`,
        )
      }
      const { at, size } = this.parts[index]!
      const path = inside(this.#filling!.path, labelOf(e))
      placeSized(own, this, at, size, size, { values: known, path })
      if (this.#held.has(number)) this.#held.set(number, this.#holds(number))
    }
    settled.add(index)
    return known
  }

  #left(at: number): number {
    return Math.max(this.byteLength - at, 0)
  }

  /** A field, with what others say of it: those are read, or if it is being made, written */
  #place(e: Entry, plan: Plan, end: number): Part {
    const own =
      this.#filling &&
      (e.name === undefined
        ? { values: undefined, path: inside(this.#filling.path, labelOf(e)) }
        : fillingFor(this.#filling, e.name))
    let at = e.info.at ?? end
    if (e.links.length === 0 && e.choose === undefined && !e.isRest) {
      return plan.place(this, at, this.#left(at), plan.shape(), own)
    }
    const scope: Scope = { number: (link, of, made) => this.#number(e, link, of, made) }
    if (e.isRest) {
      const left = this.#left(at)
      if (this.#size !== undefined) return placeSized(plan, this, at, left, left, own, scope)
      return plan.place(this, at, left, plan.shape(FITTING, own, scope), own)
    }
    /** Which number says how large it is, or where it ends, if one that is there does */
    let ends: Link | undefined
    /** Whether that is written, from how large it is */
    let isMade = false
    for (const link of e.info.links ?? []) {
      if (link.says === "at") {
        const start = this.#number(e, link, plan, own && at)
        if (own !== undefined && start !== undefined && start < end) {
          throw new RangeError(
            `${nameOf(plan)} is to start at ${start}, before the last ends at ${end}`,
          )
        }
        at = start ?? at
      } else {
        const number = this.plan.entries.find(({ info }) => info === link.number)!
        if (this.#valueOf(number) === undefined) continue
        ends = link
        const isKnown = this.#isKnown(number)
        // What has optional fields can be larger than what is known of it
        const canBeMore = plan instanceof StructPlan && plan.hasOptional
        isMade = !isKnown || (this.#isGiven(e) && !canBeMore)
      }
    }
    const left = this.#left(at)
    if (ends === undefined) return placeSized(plan, this, at, left, undefined, own, scope)
    const from = ends.says === "to" ? 0 : at
    const fitted = own && isMade ? plan.shape(FITTING, own, scope) : undefined
    if (fitted === undefined || fitted.takesRest) {
      const size = this.#number(e, ends, plan, fitted && null)! + from - at
      return placeSized(plan, this, at, left, sizeOf(size, "size", plan), own, scope)
    }
    let part = plan.place(this, at, left, fitted, own)
    const whole = roundUp(part.end - from, e.align ?? 1)
    if (whole !== part.end - from) {
      part = placeSized(plan, this, at, left, from + whole - at, own, scope)
    }
    this.#number(e, ends, plan, whole)
    return part
  }
}

/** Of two that `holds` gives */
function isSame(a: unknown, b: unknown): boolean {
  if (!(a instanceof Uint8Array && b instanceof Uint8Array)) return Object.is(a, b)
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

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

// ---------------------------------------------------------------------------------------------
// Views

/** A member: a getter, and a setter if it can be set, which read and write the bytes */
function memberOf({
  name,
  index,
  at,
  isOptional,
  choose,
  plan,
}: Entry): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  if (
    at !== undefined &&
    !isOptional &&
    plan.fixedSize !== undefined &&
    plan instanceof BasicPlan
  ) {
    return fixedMember(plan.type, plan.isSettable, { at, size: plan.fixedSize }, DATAVIEW, OFFSET)
  }
  return {
    get() {
      const frame = this[FRAME]
      const part = frame.parts[index]
      return part && (part.plan ?? plan).get(frame, part)
    },
    ...((plan.isSettable || choose !== undefined) && {
      set(value: unknown) {
        const frame = this[FRAME]
        const part = frame.parts[index]
        if (part === undefined) throw new RangeError(`${name} is not in this struct`)
        ;(part.plan ?? plan).set(frame, part, value, name!)
      },
    }),
  }
}

/** As those of `defineStruct` are made: see `scalarAccessors` in fields.ts */
function fixedMember(
  type: BasicType<unknown>,
  isSettable: boolean,
  { at, size }: Pick<Extent, "at" | "size">,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
): PropertyDescriptor & ThisType<Framed> {
  return {
    get() {
      return type.get(this[DATAVIEW], this[OFFSET] + at, size)
    },
    ...(isSettable && {
      set(value: unknown) {
        type.set!(this[DATAVIEW], this[OFFSET] + at, value, size)
      },
    }),
  }
}
