/**
 * @file Structs: what gives their fields their places in some bytes, by their layout and their
 *   `at`; and what the types of those fields take from it (`Scope`)
 */

import { toObject } from "./copy.ts"
import { Struct } from "./core.ts"
import type { BasicType } from "./library.ts"
import { DATAVIEW as importedDATAVIEW, OFFSET as importedOFFSET } from "./internals.ts"
import { BasicPlan } from "./library-basic.ts"
import {
  about,
  fillingFor,
  FITTING,
  inside,
  nameOf,
  NeedsBytes,
  placeSized,
  Plan,
  sizeOf,
  tell,
  throwNoEnd,
  throwTooShort,
  whatIs,
  type Called,
  type Extent,
  type FieldInfo,
  type Filling,
  type Frame,
  type Part,
  type Says,
  type Scope,
  type Shape,
} from "./library-plan.ts"
import {
  calledOf,
  Computed,
  fieldsOf,
  placesOf,
  type Bound,
  type FieldsInfo,
  type Group,
  type Layout,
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
}

/** What the fields should hold: see `StructHooks` */
export interface Hooks {
  readonly init?: (given: any) => object
  readonly check?: (view: any) => { readonly [name: string]: boolean | undefined }
}

/** Where something starts, as far as that is known before there are any bytes */
interface Start {
  /** `undefined` if that is not the same in every struct */
  readonly at?: number | undefined
  /** It is never before this */
  readonly least: number
}
/** A field, with all that is known of it in every struct. Another field is the entry of that. */
interface Entry extends Placed {
  readonly plan: Plan
  /** In the order that they have their places */
  readonly index: number
  readonly at: number | undefined
  readonly size: number | undefined
  /** Whether it takes what is left of the container that it ends */
  readonly takesLeft: boolean
  /** Where it is, if that is the same in every struct that has it */
  readonly extent: Part | undefined
}
export interface StructFrame extends Frame {
  readonly plan: StructPlan
  readonly parts: readonly Part[]
}

export class StructPlan extends ViewedPlan {
  readonly kind = "struct"
  readonly entries: readonly Entry[]
  /** Where they are. Each stands for itself by its index. */
  readonly layout: Group
  /** Those with an `at`, which are not in the layout: some have their places before it */
  readonly before: readonly number[]
  readonly after: readonly number[]
  /** Those that a view has, as they were declared */
  readonly members: readonly Entry[]
  /**
   * What is always the same at the start of it: those fields, where the layout is by then, and the
   * rest of that
   */
  readonly lead: {
    readonly parts: readonly Part[]
    readonly after: number
    readonly reach: number
    readonly before: readonly number[]
    readonly rest: Group
  }
  /** Where each field is, if that is the same in every struct */
  readonly extents: readonly Part[] | undefined
  /** Whether it ends where its place does, so that something must say where that is */
  readonly isOpen: boolean
  /** Whether fields can have some of the same bytes */
  readonly canOverlap: boolean
  /** Whether what is written can be over something that says where fields are */
  readonly canMove: boolean
  /** Which entry each field is, for a type that means it by that */
  private readonly byField: ReadonlyMap<FieldInfo, Entry>
  readonly expects: boolean
  readonly fixedSize: number | undefined
  private readonly hooks: Hooks

  /** @param owner For one that is given a function: what its fields were made for */
  constructor({ fields, size }: StructOptions, hooks: Hooks = {}, owner?: object) {
    super()
    this.hooks = hooks
    const { placed, layout, before, after } = placesOf(fields, owner)
    /** The sizes of those that take what is left of a container, where that is always the same */
    const left: number[] = []
    /** The size of a field, if that is always the same */
    const sizeAt = (index: number): number | undefined => {
      const { plan, size: own } = placed[index]!.info
      return own ?? plan.fixedSize ?? left[index]
    }
    const starts: Start[] = []
    /** @param within What it is in that says where that ends, if that is always the same */
    const place = (item: Layout, start: Start, within?: Within): Start => {
      if (typeof item === "object") return placeGroup(item, start, within)
      const field = placed[item]!
      const { at } = field.info
      const from = at === undefined ? start : { at, least: at }
      starts[item] = from
      if (takesLeft(field) && from.at !== undefined && within !== undefined) {
        left[item] = Math.max(within.end - from.at, 0)
      }
      const size = sizeAt(item)
      const least = from.least + (size ?? 0)
      checkWithin(field.name, least, within)
      const isKnown =
        from.at !== undefined && size !== undefined && field.info.plan.numbers.length === 0
      return { at: isKnown ? least : undefined, least }
    }
    const placeGroup = ({ kind, bound, items }: Group, start: Start, within?: Within): Start => {
      const placeItems = (from: Start, end?: Within): Start => {
        const ends: Start[] = []
        for (const item of items)
          ends.push(place(item, (kind === "seq" && ends.at(-1)) || from, end))
        return (kind === "seq" ? ends.at(-1) : ends[0]) ?? from
      }
      if (bound === undefined || kind === "same") return placeItems(start, within)
      const { says, count } = bound
      const called = calledOf(kind)
      if (typeof count === "object") {
        const first = fieldsOf({ kind, items })[0]!
        about(placed[first]!.name, () => {
          for (const info of numbersOf(count)) numberFor(info, placed, owner, first)
        })
        // Not where any of them is, since what is in it may not be there
        const { least } = placeItems({ least: start.least })
        return { least: kind === "seq" ? least : start.least }
      }
      const from = says === "end" ? { at: 0, least: 0 } : start
      const end = from.least + count
      if (end < start.least) throwPast("What is before it", start.least, { called, end })
      checkWithin(called.name!, end, within)
      placeItems(start, { called, end })
      return { at: from.at === undefined ? undefined : end, least: end }
    }
    const ends = [layout, ...before, ...after].map((item) => place(item, { at: 0, least: 0 }))
    const isKnown = ends.every(({ at }) => at !== undefined)
    const last = isKnown ? Math.max(...ends.map(({ least }) => least)) : undefined
    const entries: Entry[] = []
    const made = new Map<FieldInfo, Entry>()
    for (const [index, field] of placed.entries()) {
      const { plan, at, owner: of } = field.info
      const place = starts[index]!.at
      const size = sizeAt(index)
      const isKnown = place !== undefined && size !== undefined && plan.numbers.length === 0
      about(field.name, () => {
        for (const info of plan.numbers) numberFor(info, placed, owner, index)
        const extent = isKnown
          ? { at: place, size, end: place + size, shape: plan.shape(size) }
          : undefined
        const own = field.info.size ?? left[index]
        entries.push({ ...field, index, plan, at, size: own, takesLeft: takesLeft(field), extent })
      })
      if (of !== undefined) made.set(field.info, entries[index]!)
    }
    const extents = entries.flatMap(({ extent }) => extent ?? [])
    this.entries = entries
    this.layout = layout
    this.lead = leadOf(layout, before, entries)
    this.before = before
    this.after = after
    this.members = Object.keys(fields).map((name) => entries.find((e) => e.name === name)!)
    this.extents = extents.length === entries.length ? extents : undefined
    this.isOpen = entries.some((e) => e.isRest)
    this.canMove = entries.some(({ at }) => at !== undefined)
    this.canOverlap = this.canMove || entries.some((e) => e.isInPar || e.info.integer)
    this.byField = made
    this.expects = hooks.check !== undefined || entries.some((e) => e.plan.expects || canMisfit(e))
    if (size !== undefined) {
      sizeOf(size, "size", this)
      if (this.isOpen) throw new TypeError("A struct with a size has no rest")
    }
    this.fixedSize = this.isOpen ? undefined : (size ?? last)
    const least = Math.max(...ends.map((end) => end.least))
    for (const e of entries) {
      about(e.name, () => checkField(e, starts[e.index]!.least + (sizeAt(e.index) ?? 0), this))
    }
    // The fields are not, so it is a container
    if (size !== undefined && size < least) {
      throw new RangeError(`What it holds ends at ${least}, but its struct at ${size}`)
    }
  }

  get takesRest(): boolean {
    return this.isOpen
  }

  /** With what `init` gives for what is not given */
  private filled(filling: Filling | undefined): Filling | undefined {
    const { init } = this.hooks
    const values = filling?.values
    // Not an object: an error, which is found where it is written
    if (init === undefined || typeof values !== "object" || values === null) return filling
    const given = values instanceof Struct ? toObject(values) : values
    const isGiven = ([, value]: [string, unknown]) => value !== undefined
    const own = Object.fromEntries(Object.entries(given).filter(isGiven))
    return { values: { ...init(given), ...own }, path: filling!.path }
  }
  shape(given?: number, own?: Filling): Shape {
    const filling = this.filled(own)
    const isGiven = this.isOpen && given !== FITTING
    const size = this.fixedSize ?? (isGiven ? given : undefined)
    const isFitting = given === FITTING && filling !== undefined && this.saysSize(filling)
    return { size, takesRest: this.isOpen && size === undefined && !isFitting }
  }
  /** Whether what it is made from says how large it is: if it has a rest, that must be there */
  private saysSize(filling: Filling): boolean {
    return this.entries.every(({ isRest, name, plan }) => {
      if (!isRest) return true
      const own = fillingFor(filling, name)
      if (own === undefined) return false
      return saysSize(plan, own)
    })
  }

  /** What a field is called in errors */
  labelOf({ name }: Placed): string {
    return this.name === undefined ? name : `${this.name}.${name}`
  }
  /** The entry of a field that a type means by that */
  entryOf(info: FieldInfo): Entry | undefined {
    return this.byField.get(info)
  }

  protected frame(
    dataView: DataView,
    byteOffset: number,
    most: number,
    { size, takesRest }: Shape,
    own?: Filling,
  ): StructFrame {
    const filling = this.filled(own)
    if (takesRest) throwNoEnd(this)
    if (size !== undefined && most < size) throwTooShort(this, size, most)
    const { extents } = this
    if (extents !== undefined && filling === undefined) {
      return { plan: this, dataView, byteOffset, byteLength: size!, parts: extents }
    }
    return new Placing(this, dataView, byteOffset, size, most, filling).run()
  }

  protected *failingIn(frame: StructFrame, prefix: string): Generator<string> {
    const { parts } = frame
    for (const { name, index, plan, isInPar } of this.entries) {
      const part = parts[index]!
      // Nothing says that its bytes are its own
      if (isInPar) continue
      yield* plan.failing(frame, part, prefix + name)
    }
    yield* this.failingCheck(frame, prefix)
  }

  private *failingCheck(frame: StructFrame, prefix: string): Generator<string> {
    let all
    try {
      all = this.hooks.check?.(this.views.make(frame)) ?? {}
    } catch (error) {
      // It asked for something that cannot be read
      if (!(error instanceof RangeError)) throw error
      yield prefix.slice(0, -1)
      return
    }
    for (const [name, isRight] of Object.entries(all)) if (isRight === false) yield prefix + name
  }

  protected makeViews(): ViewType {
    class View extends Struct {}
    for (const e of this.members) {
      const member = { ...memberOf(e), enumerable: true, configurable: true }
      Object.defineProperty(View.prototype, e.name, member)
    }
    const { prototype } = View
    const Maker = framedMaker(prototype)
    return { prototype, make: (frame) => new Maker(frame) }
  }
}

/**
 * The number that a field takes, or something in its type: it must be before that in the same
 * struct
 *
 * @param owner What the fields of that struct were made for
 * @param count How many of them have their places before what takes it
 * @returns Which of them it is
 */
function numberFor(
  info: FieldInfo,
  placed: readonly Placed[],
  owner: object | undefined,
  count: number,
): number {
  if (info.owner === undefined || info.owner !== owner) {
    throw new TypeError(`It depends on a field that was not made by the "e" of the same struct`)
  }
  const index = placed.findIndex((other) => other.info === info)
  if (index === -1) throw new TypeError("It depends on a field that is not in its struct")
  const number = placed[index]!
  if (count <= index) throw new TypeError(`It must be after ${number.name}, which is read first`)
  if (!number.isInPar) return index
  // Nothing says whether it is there
  throw new TypeError(
    `It depends on ${number.name}, which is in parallel with others, so may not be there`,
  )
}

function leadOf(
  { items }: Group,
  before: readonly number[],
  entries: readonly Entry[],
): StructPlan["lead"] {
  const parts: Part[] = []
  // They have their places in this order
  const all = [...before, ...items]
  let known = 0
  for (const item of all) {
    if (typeof item === "object" && item.kind !== "same") break
    const extents = fieldsOf(item).flatMap((index) => entries[index]!.extent ?? [])
    if (extents.length === 0) break
    parts.push(...extents)
    known++
  }
  const count = Math.max(0, known - before.length)
  const end = count === 0 ? 0 : parts.at(-1)!.end
  const reach = Math.max(0, ...parts.map((part) => part.end))
  return {
    parts,
    after: end,
    reach,
    before: before.slice(known),
    rest: { kind: "seq", items: items.slice(count) },
  }
}

/** @param end Where it ends, or the least that can be */
function checkField(e: Entry, end: number, struct: StructPlan): void {
  const { plan, size, extent, isRest } = e
  if (isRest) {
    if (!plan.takesRest) {
      throw new TypeError(`${nameOf(plan)} says itself where it ends, so it is not the rest`)
    }
  } else if (plan.takesRest && size === undefined && !takesLeft(e)) {
    throw new TypeError(`${nameOf(plan)} does not say where it ends: give it a size`)
  }
  if (e.isInPar && !e.isEnd && size === undefined && !isSized(plan)) {
    throw new TypeError(
      "Something is after it in e.par, so its size must be known before what it holds is read",
    )
  }
  if (struct.fixedSize !== undefined && struct.fixedSize < end) {
    throw new RangeError(
      `It ends at ${end}${extent === undefined ? " or after" : ""}, but its struct at ${struct.fixedSize}`,
    )
  }
}
/** Whether a value says how large it is. If other fields do, that is found when it has its place. */
const saysSize = (plan: Plan, own: Filling): boolean =>
  plan.numbers.length > 0 || !plan.shape(FITTING, own).takesRest
/** Whether something says how large it is that what is in it might not take */
const canMisfit = ({ plan, size, isRest, takesLeft: isLeft }: Entry): boolean =>
  (isRest || isLeft || size !== undefined) &&
  !(plan instanceof BasicPlan && plan.fixedSize === undefined)
/** Whether it takes what is left of the container that it ends, since nothing else says its size */
const takesLeft = ({ isEnd, info: { plan, size } }: Placed): boolean =>
  isEnd && size === undefined && !isSized(plan)
/** Whether its size is known without what it holds, whatever the numbers are that it goes by */
function isSized(plan: Plan): boolean {
  // Any that items can be that far apart by
  const number = (says: Says) => (says === "stride" ? 2 ** 32 : 1)
  return plan.shape(undefined, undefined, { number }).size !== undefined
}
function throwPrevious(): never {
  throw new RangeError("There is no space for what is before it")
}
const numbersOf = (count: Bound["count"]): readonly FieldInfo[] => {
  if (count instanceof Computed) return count.from
  return typeof count === "object" ? [count] : []
}
/** A container, and where it ends */
interface Within {
  readonly called: Called
  readonly end: number
}
function checkWithin(what: string, end: number, within: Within | undefined): void {
  if (within !== undefined && within.end < end) throwPast(what, end, within)
}
function throwPast(what: string, end: number, within: Within): never {
  throw tell(
    new RangeError(
      `It ends at ${end}, but the ${nameOf(within.called)} that it is in at ${within.end}`,
    ),
    () => what,
  )
}

// ---------------------------------------------------------------------------------------------
// Where the fields are

/** A struct whose fields are given their places, one after another */
class Placing implements StructFrame {
  readonly plan: StructPlan
  readonly dataView: DataView
  readonly byteOffset: number
  /** Until all its fields have a place, the most that it can be */
  byteLength: number
  /** Those of the fields that have a place already, and then of all */
  readonly parts: Part[] = []
  readonly #size: number | undefined
  readonly #filling: Filling | undefined
  /** Which numbers something went by, in one that is being made, so that they cannot change */
  readonly #settled: Set<number> | undefined
  readonly #most: number
  /** Where the last of what is there ends */
  #reach = 0
  /** Which field is given its place */
  #now: Entry | undefined
  /** Where the container ends that this is in */
  #end: number | undefined
  /** Or the number that is to say that, which is written from what is in it */
  #fits: Entry | undefined
  /** Whether it is in a branch of one that may not be what is there */
  #isDoubtful = false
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
    this.#most = most
    this.#size = size
    this.#filling = filling
    this.#settled = filling && new Set()
  }

  run(): StructFrame {
    const { plan: struct, parts } = this
    const { entries, extents } = struct
    if (this.#filling !== undefined) checkMembers(struct, this.#filling)
    this.#placeFields()
    if (this.#size === undefined && struct.isOpen) {
      // Now that it is known how large it is, so is what the rest of it is
      const { dataView, byteOffset } = this
      return new Placing(struct, dataView, byteOffset, this.#reach, this.#most, this.#filling).run()
    }
    this.byteLength = this.#size ?? this.#reach
    for (const e of this.byteLength < this.#reach && extents === undefined ? entries : []) {
      const part = parts[e.index]!
      if (part.end <= this.byteLength || part.problem !== undefined) continue
      this.#throwOf(e, `It ends at ${part.end}, but ${nameOf(struct)} at ${this.byteLength}`)
    }
    if (this.#filling !== undefined && struct.canMove) this.#checkPlaces()
    for (const [e, value] of this.#held) {
      const part = this.parts[e.index]!
      if (isSame(this.#holds(e.plan, part), value)) continue
      this.#throwOf(
        e,
        "It does not hold what it is given, since another field has some of the same bytes",
      )
    }
    return this
  }

  /** Whether everything is where a reader finds it: what was written last can say otherwise */
  #checkPlaces(): void {
    const { plan: struct, dataView, byteOffset, byteLength: size } = this
    const frame = new Placing(struct, dataView, byteOffset, size, size, undefined).run()
    const { parts } = frame
    for (const e of struct.entries) {
      const [made, read] = [this.parts[e.index]!, parts[e.index]!]
      if (made.at !== read.at || made.end !== read.end) {
        this.#throwOf(
          e,
          "It is not where it is read, since another field has some of the same bytes",
        )
      }
      // What is in it can be written over too
      const { plan } = e
      if (e.isInPar || plan instanceof BasicPlan) continue
      about(this.#pathOf(e), () => plan.get(frame, read))
    }
  }

  /** Give all of them their places */
  #placeFields(): void {
    const { layout, before, after, lead } = this.plan
    try {
      // One that does not fit is an error, which that finds
      if (this.#filling !== undefined || this.byteLength < lead.reach) {
        for (const index of before) this.#placeAll(index, 0)
        this.#placeAll(layout, 0)
      } else {
        for (let i = 0; i < lead.parts.length; i++) this.parts[i] = lead.parts[i]
        this.#reach = lead.reach
        for (const index of lead.before) this.#placeAll(index, 0)
        this.#placeAll(lead.rest, lead.after)
      }
      for (const index of after) this.#placeAll(index, 0)
    } catch (error) {
      throw tell(error, () => this.#pathOf(this.#now!))
    }
  }
  #throwOf(e: Entry, message: string): never {
    throw tell(new RangeError(message), () => this.#pathOf(e))
  }
  #pathOf(e: Entry): string {
    if (this.#filling === undefined) return this.plan.labelOf(e)
    return inside(this.#filling.path, e.name)
  }
  /**
   * Give the fields of a layout their places
   *
   * @returns Where the last of them ends
   */
  #placeAll(layout: Layout, start: number): number {
    if (typeof layout === "object") {
      return layout.bound === undefined
        ? this.#placeItems(layout, start)
        : this.#placeBound(layout, layout.bound, start)
    }
    const e = this.plan.entries[layout]!
    this.#now = e
    const { extent } = e
    // Not worked out again, unless it is written, or does not fit
    if (this.#filling === undefined && extent !== undefined && extent.end <= this.byteLength) {
      this.parts[layout] = extent
      this.#reach = Math.max(this.#reach, extent.end)
      return extent.end
    }
    const part = this.#place(e, start)
    this.parts[layout] = part
    if (!this.#held.has(e)) this.#hold(e, part)
    // Past the end of what it is in, if it is not there
    if (part.problem === undefined) this.#reach = Math.max(this.#reach, part.end)
    return part.end
  }
  #placeItems({ kind, items }: Group, start: number): number {
    if (kind === "seq") return items.reduce<number>((end, item) => this.#placeAll(item, end), start)
    return items.map((item) => this.#placeAll(item, start))[0]!
  }
  /** Something else says where it ends, unless that is a number that is written from what is in it */
  #placeBound(group: Group, bound: Bound, start: number): number {
    const { kind, items } = group
    // What errors are of
    this.#now = this.plan.entries[fieldsOf(group)[0]!]!
    if (this.#isPast(start)) throwPrevious()
    const called = calledOf(kind as "seq")
    const [outer, wasDoubtful, wasFitting] = [this.#end, this.#isDoubtful, this.#fits]
    try {
      const number = this.#numberToWrite(group, bound)
      if (number !== undefined) {
        this.#fits = number
        const end = this.#placeItems(group, start)
        this.#number(bound.says, number, called, bound.says === "end" ? end : end - start)
        return end
      }
      const given = items.filter((item) => this.#hasGiven(item))
      const size = this.#sizeOf(bound, called, start, given.length > 0)
      const left = this.#left(start)
      if (left < size) throwTooShort(called, size, left)
      const end = start + size
      this.#end = end
      this.#fits = undefined
      this.#reach = Math.max(this.#reach, end)
      if (kind === "seq") this.#placeItems(group, start)
      else {
        // Those that are given are written first, so that the others go by the same numbers
        for (const item of given) this.#placeAll(item, start)
        this.#isDoubtful = true
        for (const item of items) if (!given.includes(item)) this.#tryAll(item, start)
      }
      return end
    } finally {
      this.#end = outer
      this.#isDoubtful = wasDoubtful
      this.#fits = wasFitting
    }
  }
  /**
   * The number that says where a container ends, if what is in that says it: that is so if the last
   * of it is given and ends there, and if not, unless the number is known
   */
  #numberToWrite(group: Group, { count }: Bound): Entry | undefined {
    if (group.kind !== "seq" || this.#settled === undefined || this.#isDoubtful) return undefined
    if (typeof count !== "object" || count instanceof Computed) return undefined
    const number = this.plan.entryOf(count)!
    let last = group.items.at(-1)!
    while (typeof last === "object" && last.bound === undefined) {
      last = last.items.at(-1)!
    }
    const e = typeof last === "number" ? this.plan.entries[last] : undefined
    const own = e?.takesLeft === true ? fillingFor(this.#filling!, e.name) : undefined
    const isSaid = own !== undefined && saysSize(e!.plan, own)
    return isSaid || !this.#isKnown(number) ? number : undefined
  }
  /** @param isGiven Whether anything in it is, so that what says how large it is must be too */
  #sizeOf({ says, count }: Bound, called: Called, start: number, isGiven: boolean): number {
    const values = numbersOf(count).map((info) => {
      const number = this.plan.entryOf(info)!
      if (isGiven) this.#checkKnown(number, called, says)
      this.#settled?.add(number.index)
      return this.#valueOf(number)
    })
    const value = count instanceof Computed ? count.get(...values) : (values[0] ?? count)
    return sizeOf(says === "end" ? (value as number) - start : value, "size", called)
  }
  /** Whether there is no space for what is before `at`, so that nothing is there */
  #isPast(at: number): boolean {
    return this.#isDoubtful && this.#end! < at
  }
  /** As `#placeAll`, for what may not be there: if it cannot be, that is for whoever asks for it */
  #tryAll(item: Layout, start: number): void {
    try {
      this.#placeAll(item, start)
    } catch (error) {
      const told = tell(error, () => this.#pathOf(this.#now!))
      const problem = () => {
        throw told
      }
      for (const index of fieldsOf(item)) {
        this.parts[index] ??= { at: start, size: 0, end: start, problem }
      }
    }
  }
  /** Whether anything in a layout is given a value */
  #hasGiven(layout: Layout): boolean {
    if (typeof layout !== "number") return layout.items.some((item) => this.#hasGiven(item))
    return this.#isGiven(this.plan.entries[layout]!)
  }
  /** Keep what a field is given, if another could change that */
  #hold(e: Entry, part: Part): void {
    if (this.plan.canOverlap && this.#isGiven(e)) this.#held.set(e, this.#holds(e.plan, part))
  }
  /** What a field that is there holds, as something that does not change with the bytes */
  #holds(plan: Plan, part: Part): unknown {
    const value = plan instanceof BasicPlan ? plan.get(this, part) : undefined
    if (typeof value !== "object" && plan instanceof BasicPlan) return value
    const { buffer, byteOffset } = this.dataView
    return new Uint8Array(buffer, byteOffset + this.byteOffset + part.at, part.size).slice()
  }

  /** Whether what the struct is made from has a value for a field */
  #isGiven({ name }: Entry): boolean {
    return this.#filling !== undefined && fillingFor(this.#filling, name) !== undefined
  }

  /** The number that a field holds, which has its place already */
  #valueOf({ index, plan }: Entry): number {
    const part = this.parts[index]!
    const end = this.byteOffset + part.end
    if (this.dataView.byteLength < end) throw new NeedsBytes(end)
    return plan.get(this, part) as number
  }

  #isKnown(number: Entry): boolean {
    return this.#settled?.has(number.index) === true || this.#isGiven(number)
  }

  #checkKnown(number: Entry, of: Called, says: Says): void {
    if (this.#isKnown(number)) return
    const what = says === "end" ? "size" : says
    throw new RangeError(`${nameOf(of)} does not say its ${what}, so ${number.name} must be given`)
  }
  /**
   * What a number says of a container, or of a list
   *
   * @param made What it is by what that is made from. A stride is not known from what is there, so
   *   one that is given is used.
   */
  #number(says: Says, number: Entry, plan: Called, made?: number | null): number {
    const { index } = number
    const value = this.#valueOf(number)
    const settled = this.#settled
    if (settled === undefined) return sizeOf(value, says, plan)
    if (made === null) this.#checkKnown(number, plan, says)
    const canSay = says !== "stride" || !this.#isKnown(number)
    const known = sizeOf(made != null && canSay ? made : value, says, plan)
    if (known !== value) {
      if (settled.has(index)) {
        throw new RangeError(`It needs ${number.name} to be ${known}, but it is ${value}`)
      }
      const part = this.parts[index]!
      const { at, size } = part
      placeSized(number.plan, this, at, size, size, {
        values: known,
        path: this.#pathOf(this.#now!),
      })
      if (this.#held.has(number)) this.#hold(number, part)
    }
    settled.add(index)
    return known
  }

  #left(at: number): number {
    return Math.max((this.#end ?? this.byteLength) - at, 0)
  }

  /** A field: it is read, or if it is being made, written, with the numbers that its type goes by */
  #place(e: Entry, start: number): Part {
    /** What it is made from: without that, it is read, as it is in what is there */
    const own = this.#filling && fillingFor(this.#filling, e.name)
    const { plan, at = start, size: said } = e
    if (this.#isPast(at)) return { at, size: 0, end: at, problem: throwPrevious }
    const isAlone = plan.numbers.length === 0
    const scope: Scope | undefined = isAlone
      ? undefined
      : {
          number: (says, from, of, made) => this.#number(says, this.plan.entryOf(from)!, of, made),
        }
    const left = this.#left(at)
    const isRest = e.isRest && this.#size === undefined
    const fits = e.takesLeft ? this.#fits : undefined
    if (isRest || fits !== undefined) {
      const shape = plan.shape(FITTING, own, scope)
      if (isRest || !shape.takesRest) return plan.place(this, at, left, shape, own)
      if (own !== undefined) this.#checkKnown(fits!, plan, "size")
      return placeSized(plan, this, at, left, 0, own, scope)
    }
    const size = said ?? (e.isRest || e.takesLeft ? left : undefined)
    const known = size ?? plan.fixedSize
    // If its size is known without what is in it, that is not looked at before it is asked for. In
    // one that is being made it is, or no one could read that, unless others may be there instead.
    const isUnread =
      own === undefined && (this.#filling === undefined || this.#isDoubtful) && isAlone
    if (isUnread && known !== undefined) return this.#unread(plan, at, known)
    return placeSized(plan, this, at, left, size, own, scope)
  }
  /** Where something is whose content has not been looked at */
  #unread(plan: Plan, at: number, size: number): Part {
    const part = { at, size, end: at + size }
    const left = this.#left(at)
    if (size <= left) return part
    if (!this.#isDoubtful) throwTooShort(plan, size, left)
    return { ...part, problem: () => throwTooShort(plan, size, left) }
  }
}

/** Of two that `holds` gives */
function isSame(a: unknown, b: unknown): boolean {
  if (!(a instanceof Uint8Array && b instanceof Uint8Array)) return Object.is(a, b)
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

function checkMembers({ entries }: StructPlan, { values, path }: Filling): void {
  if (typeof values !== "object" || values === null) {
    throw tell(new TypeError("It must be an object"), () => whatIs(path))
  }
  for (const name of Object.keys(values)) {
    if (entries.some((e) => e.name === name)) continue
    throw tell(new TypeError("It is not a member of the struct"), () => inside(path, name))
  }
}

// ---------------------------------------------------------------------------------------------
// Views

/** Where a field is, unless it cannot be there */
function partOf({ parts }: StructFrame, { index }: Entry): Part {
  const part = parts[index]!
  return part.problem === undefined ? part : part.problem()
}

/** A member: a getter, and a setter if it can be set, which read and write the bytes */
function memberOf(e: Entry): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  const { name, extent, plan } = e
  if (extent !== undefined && plan instanceof BasicPlan) {
    return fixedMember(plan.type, plan.isSettable, extent, DATAVIEW, OFFSET)
  }
  return {
    get() {
      const frame = this[FRAME]
      try {
        return plan.get(frame, partOf(frame, e))
      } catch (error) {
        throw tell(error, () => frame.plan.labelOf(e))
      }
    },
    ...(plan.isSettable && {
      set(value: unknown) {
        const frame = this[FRAME]
        plan.set(frame, partOf(frame, e), value, name!)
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
