/**
 * @file Structs: what gives their fields their places in some bytes, by their layout, their `at`,
 *   and each other; and what the types of those fields take from it (`Scope`)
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
  type Count,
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
  fieldsOf,
  isSaid,
  labelOf,
  PAR,
  Par,
  placesOf,
  Same,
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
  readonly at: number | Entry | undefined
  readonly size: number | Entry | undefined
  readonly to: Entry | undefined
  /** Whether it takes what is left of the `e.par` that it is in */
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
  readonly layout: Layout<number>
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
    readonly rest: Layout<number>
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
  constructor({ fields, size }: StructOptions, hooks: Hooks = {}, owner?: Owner) {
    super()
    this.hooks = hooks
    const { placed, layout, before, after } = placesOf(fields, owner)
    /** Which of them depend on what the bytes hold: what is after those has no place yet */
    const isFree = placed.map(({ info }) => isSaid(info))
    /** The size of a field, if nothing but its type or itself says it */
    const sizeAt = ({ plan, size: own }: FieldInfo) =>
      typeof own === "number" ? own : plan.fixedSize
    const starts: Start[] = []
    /** The sizes of those that take what is left of an `e.par`, where that is always the same */
    const left: number[] = []
    /** @param most Where what it is in ends, if that is always the same */
    const place = (item: Layout<number>, start: Start, most = Infinity): Start => {
      if (item instanceof Seq) {
        return item.items.reduce((end, each) => place(each, end, most), start)
      }
      if (item instanceof Par) {
        const { size } = item
        if (typeof size === "object") {
          about(PAR.name!, () => numberFor(size, placed, owner, item.after))
          for (const each of item.items) place(each, { least: start.least })
          return { least: start.least }
        }
        const end = start.least + size
        if (most < end) throwPast(PAR.name!, end, PAR, most)
        for (const each of item.items) place(each, start, end)
        return { at: start.at === undefined ? undefined : end, least: end }
      }
      if (item instanceof Same) return item.items.map((each) => place(each, start, most))[0]!
      const field = placed[item]!
      const { info } = field
      const { at } = info
      const from =
        typeof at === "object" ? { least: 0 } : at === undefined ? start : { at, least: at }
      starts[item] = from
      if (takesLeft(field) && from.at !== undefined && most !== Infinity) {
        left[item] = Math.max(most - from.at, 0)
      }
      const size = sizeAt(info) ?? left[item]
      const least = from.least + (size ?? 0)
      if (most < least) throwPast(labelOf(field), least, PAR, most)
      const isKnown = from.at !== undefined && size !== undefined && !isFree[item]
      return { at: isKnown ? least : undefined, least }
    }
    const ends = [layout, ...before, ...after].map((item) => place(item, { at: 0, least: 0 }))
    const isKnown = ends.every(({ at }) => at !== undefined)
    const last = isKnown ? Math.max(...ends.map(({ least }) => least)) : undefined
    const entries: Entry[] = []
    const made = new Map<FieldInfo, Entry>()
    for (const [index, field] of placed.entries()) {
      const { plan, at, size, to, owner: of } = field.info
      const from = (info: FieldInfo): Entry =>
        entries[about(labelOf(field), () => numberFor(info, placed, owner, index))]!
      const place = starts[index]!.at
      const own = sizeAt(field.info) ?? left[index]
      const known = isFree[index] ? undefined : own
      const entry: Entry = {
        ...field,
        index,
        plan,
        at: typeof at === "object" ? from(at) : at,
        size: typeof size === "object" ? from(size) : (size ?? left[index]),
        to: to && from(to),
        takesLeft: takesLeft(field),
        extent:
          place === undefined || known === undefined
            ? undefined
            : {
                at: place,
                size: known,
                end: place + known,
                shape: about(labelOf(field), () => plan.shape(known)),
              },
      }
      for (const info of plan.numbers) from(info)
      entries.push(entry)
      if (of !== undefined) made.set(field.info, entry)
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
      about(labelOf(e), () => checkField(e, starts[e.index]!.least + (sizeAt(e.info) ?? 0), this))
    }
    // The fields are not, so it is an `e.par`
    if (size !== undefined && size < least) {
      throw new RangeError(`${PAR.name} ends at ${least}, but its struct at ${size}`)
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
    return this.entries.every(({ isRest, name, plan, info }) => {
      if (!isRest) return true
      const own = fillingFor(filling, name!)
      if (own === undefined) return false
      // If other fields say what it is, that is found when it has its place
      return isSaid(info) || !plan.shape(FITTING, own).takesRest
    })
  }

  /** What a field is called in errors */
  labelOf(e: Placed): string {
    return this.name === undefined ? labelOf(e) : `${this.name}.${labelOf(e)}`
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
    const own = prefix.slice(0, -1)
    for (const { name, index, plan, isInPar } of this.entries) {
      const part = parts[index]!
      // Nothing says that its bytes are its own
      if (isInPar) continue
      yield* plan.failing(frame, part, name === undefined ? own : prefix + name)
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
      Object.defineProperty(View.prototype, e.name!, member)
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
  owner: Owner | undefined,
  count: number,
): number {
  if (info.owner === undefined || info.owner !== owner) {
    throw new TypeError(`It depends on a field that was not made by the "e" of the same struct`)
  }
  const index = placed.findIndex((other) => other.info === info)
  if (index === -1) throw new TypeError("It depends on a field that is not in its struct")
  const number = placed[index]!
  if (count <= index)
    throw new TypeError(`It must be after ${labelOf(number)}, which is read first`)
  if (!number.isInPar) return index
  // Nothing says whether it is there
  throw new TypeError(
    `It depends on ${labelOf(number)}, which is in parallel with others, so may not be there`,
  )
}

function leadOf(
  layout: Layout<number>,
  before: readonly number[],
  entries: readonly Entry[],
): StructPlan["lead"] {
  const items = layout instanceof Seq ? layout.items : [layout]
  const parts: Part[] = []
  // They have their places in this order
  const all = [...before, ...items]
  let known = 0
  for (const item of all) {
    if (item instanceof Seq || item instanceof Par) break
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
    rest: new Seq(items.slice(count)),
  }
}

/** @param end Where it ends, or the least that can be */
function checkField(e: Entry, end: number, struct: StructPlan): void {
  const { plan, at, size, to, extent, isRest } = e
  const saysSize = (size ?? to) !== undefined
  if (isRest) {
    if (!plan.takesRest) {
      throw new TypeError(`${nameOf(plan)} says itself where it ends, so it is not the rest`)
    }
  } else if (plan.takesRest && !saysSize && !takesLeft(e)) {
    throw new TypeError(`${nameOf(plan)} does not say where it ends: give it a size`)
  }
  if (e.isInPar && !e.isLast && !saysSize && !isSized(plan)) {
    throw new TypeError(
      "Something is after it in e.par, so its size must be known before what it holds is read",
    )
  }
  if (typeof at === "number") sizeOf(at, "offset", plan)
  if (struct.fixedSize !== undefined && struct.fixedSize < end) {
    throw new RangeError(
      `It ends at ${end}${extent === undefined ? " or after" : ""}, but its struct at ${struct.fixedSize}`,
    )
  }
}
/** Whether something says how large it is that what is in it might not take */
const canMisfit = ({ plan, size, to, isRest }: Entry): boolean =>
  (isRest || (size ?? to) !== undefined) &&
  !(plan instanceof BasicPlan && plan.fixedSize === undefined)
/** Whether it takes what is left of the `e.par` that it is in, since nothing else says its size */
const takesLeft = ({ isInPar, isLast, info: { plan, size, to } }: Placed): boolean =>
  isInPar && isLast && (size ?? to) === undefined && !isSized(plan)
/** Whether its size is known without what it holds, whatever the numbers are that it goes by */
function isSized(plan: Plan): boolean {
  // Any that items can be that far apart by
  const number = (says: Says) => (says === "stride" ? 2 ** 32 : 1)
  return plan.shape(undefined, undefined, { number }).size !== undefined
}
function throwPrevious(): never {
  throw new RangeError("There is no space for what is before it")
}
function throwPast(what: string, end: number, within: Called, most: number): never {
  throw tell(
    new RangeError(`It ends at ${end}, but the ${nameOf(within)} that it is in at ${most}`),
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
  /** Where the `e.par` ends that this is in */
  #end: number | undefined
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
      // One whose place is not said is after all that is there
      for (const index of after) this.#placeAll(index, this.#reach)
    } catch (error) {
      throw tell(error, () => this.#pathOf(this.#now!))
    }
  }
  #throwOf(e: Entry, message: string): never {
    throw tell(new RangeError(message), () => this.#pathOf(e))
  }
  #pathOf(e: Entry): string {
    if (this.#filling === undefined) return this.plan.labelOf(e)
    return inside(this.#filling.path, labelOf(e))
  }
  /**
   * Give the fields of a layout their places
   *
   * @returns Where the last of them ends
   */
  #placeAll(layout: Layout<number>, start: number): number {
    if (layout instanceof Seq) {
      return layout.items.reduce<number>((end, item) => this.#placeAll(item, end), start)
    }
    if (layout instanceof Par) return this.#placePar(layout, start)
    if (layout instanceof Same) return layout.items.map((item) => this.#placeAll(item, start))[0]!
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
    // Past the end of an `e.par`, if it is not there
    if (part.problem === undefined) this.#reach = Math.max(this.#reach, part.end)
    return part.end
  }
  /** What is in it does not say how large it is, or where what is after it starts */
  #placePar(par: Par<number>, start: number): number {
    const { items, size } = par
    if (this.#isPast(start)) throwPrevious()
    const given = items.filter((item) => this.#hasGiven(item))
    const end = start + this.#sizeOf(size, given.length > 0, this.#left(start))
    const [outer, wasDoubtful] = [this.#end, this.#isDoubtful]
    this.#end = end
    // Those that are given are written first, so that the others go by the same numbers
    for (const item of given) this.#placeAll(item, start)
    this.#isDoubtful = true
    for (const item of items) if (!given.includes(item)) this.#tryAll(item, start)
    this.#end = outer
    this.#isDoubtful = wasDoubtful
    this.#reach = Math.max(this.#reach, end)
    return end
  }
  /** Whether there is no space for what is before `at`, so that nothing is there */
  #isPast(at: number): boolean {
    return this.#isDoubtful && this.#end! < at
  }
  /** How large an `e.par` is */
  #sizeOf(count: Count, isGiven: boolean, left: number): number {
    try {
      const size =
        typeof count === "number"
          ? count
          : this.#number("size", this.plan.entryOf(count)!, PAR, isGiven ? null : undefined)
      return size <= left ? size : throwTooShort(PAR, size, left)
    } catch (error) {
      throw tell(error, () => (this.#filling ? whatIs(this.#filling.path) : nameOf(this.plan)))
    }
  }
  /** As `#placeAll`, for what may not be there: if it cannot be, that is for whoever asks for it */
  #tryAll(item: Layout<number>, start: number): void {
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
  #hasGiven(layout: Layout<number>): boolean {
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
    if (this.#filling === undefined || name === undefined) return false
    return fillingFor(this.#filling, name) !== undefined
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

  /**
   * What a number says of a field, or of something in it
   *
   * @param made What it is by what the field is made from. A place, or a stride, is not known from
   *   what is there, so one that is given is used.
   */
  #number(says: Says, number: Entry, plan: Called, made?: number | null): number {
    const { index } = number
    const value = this.#valueOf(number)
    const settled = this.#settled
    if (settled === undefined) return sizeOf(value, says, plan)
    if (made === null && !this.#isKnown(number)) {
      const what = says === "to" ? "size" : says
      throw new RangeError(
        `${nameOf(plan)} does not say its ${what}, so ${labelOf(number)} must be given`,
      )
    }
    const canSay = (says !== "at" && says !== "stride") || !this.#isKnown(number)
    const known = sizeOf(made != null && canSay ? made : value, says, plan)
    if (known !== value) {
      if (settled.has(index)) {
        throw new RangeError(`It needs ${labelOf(number)} to be ${known}, but it is ${value}`)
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

  /** A field, with what others say of it: those are read, or if it is being made, written */
  #place(e: Entry, end: number): Part {
    /** What it is made from: without that, it is read, as it is in what is there */
    const own =
      this.#filling && e.name !== undefined ? fillingFor(this.#filling, e.name) : undefined
    const { plan, at: start, size: said, to } = e
    let at = typeof start === "number" ? start : end
    if (this.#isPast(at)) return { at, size: 0, end: at, problem: throwPrevious }
    // If its size is known without what is in it, that is not looked at before it is asked for. In
    // one that is being made it is, or no one could read that, unless others may be there instead.
    const isUnread =
      own === undefined &&
      (this.#filling === undefined || this.#isDoubtful) &&
      plan.numbers.length === 0
    const scope: Scope | undefined =
      plan.numbers.length === 0
        ? undefined
        : {
            number: (says, from, of, made) =>
              this.#number(says, this.plan.entryOf(from)!, of, made),
          }
    if (e.isRest && this.#size === undefined) {
      return plan.place(this, at, this.#left(at), plan.shape(FITTING, own, scope), own)
    }
    if (typeof start === "object") {
      at = this.#number("at", start, plan, own && at)
    }
    const left = this.#left(at)
    /** The number that says how large it is, or where it ends */
    const number = to ?? (typeof said === "object" ? said : undefined)
    if (number === undefined) {
      const size = typeof said === "number" ? said : e.isRest || e.takesLeft ? left : undefined
      const known = size ?? plan.fixedSize
      if (isUnread && known !== undefined) return this.#unread(plan, at, known)
      return placeSized(plan, this, at, left, size, own, scope)
    }
    const says = to === undefined ? "size" : "to"
    const from = to === undefined ? at : 0
    const fitted = own ? plan.shape(FITTING, own, scope) : undefined
    if (fitted === undefined || fitted.takesRest) {
      const size = this.#number(says, number, plan, fitted && null) + from - at
      sizeOf(size, "size", plan)
      if (isUnread) return this.#unread(plan, at, size)
      return placeSized(plan, this, at, left, size, own, scope)
    }
    const part = plan.place(this, at, left, fitted, own)
    // Before that is written, which can be over it
    this.#hold(e, part)
    this.#number(says, number, plan, part.end - from)
    return part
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
