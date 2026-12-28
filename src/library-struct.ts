/**
 * @file Structs: what gives their fields their places in some bytes, by their layout, their `at`,
 *   and each other; and what the types of those fields take from it (`Scope`)
 */

import { Struct } from "./core.ts"
import type { BasicType } from "./library.ts"
import { DATAVIEW as importedDATAVIEW, OFFSET as importedOFFSET } from "./internals.ts"
import { BasicPlan } from "./library-basic.ts"
import {
  about,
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
  tell,
  throwNoEnd,
  throwTooShort,
  TYPE,
  whatIs,
  type Extent,
  type FieldInfo,
  type Filling,
  type Frame,
  type Hook,
  type Part,
  type Says,
  type Scope,
  type Shape,
} from "./library-plan.ts"
import {
  labelOf,
  Par,
  isSaid,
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
}

/** Where a field starts, as far as that is known before there are any bytes */
interface Start {
  /** `undefined` if that is not the same in every struct */
  readonly at?: number | undefined
  /** It is never before this */
  readonly least: number
}
/** A field, with all that is known of it in every struct. Another field is the entry of that. */
interface Entry extends Placed {
  readonly plan: Plan
  readonly choose: Hook | undefined
  /** In the order that they have their places */
  readonly index: number
  readonly at: number | Entry | undefined
  readonly size: number | Entry | undefined
  readonly to: Entry | undefined
  readonly align: number | undefined
  /** All that it takes numbers from, or something in its type does */
  readonly numbers: ReadonlySet<Entry>
  /** Where it is, if that is the same in every struct that has it */
  readonly extent: Part | undefined
}
export interface StructFrame extends Frame {
  readonly plan: StructPlan
  /** Its fields: `undefined` for one that is not there */
  readonly parts: readonly (Part | undefined)[]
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
    readonly after: End
    readonly reach: number
    readonly before: readonly number[]
    readonly rest: Layout<number>
  }
  /** Where each field is, if that is the same in every struct */
  readonly extents: readonly Part[] | undefined
  /** Whether it can end before some of its fields do */
  readonly hasOptional: boolean
  /** Whether it ends where its place does, so that something must say where that is */
  readonly isOpen: boolean
  /** Whether fields can have some of the same bytes */
  readonly canOverlap: boolean
  /** Whether what is written can be over something that says where fields are */
  readonly canMove: boolean
  /** Which entry each field is, for a type or a function that means it by that */
  private readonly byField: ReadonlyMap<FieldInfo, Entry>
  readonly expects: boolean
  readonly fixedSize: number | undefined
  /** @param owner For one that is given a function: what its fields were made for */
  constructor({ fields, size }: StructOptions, owner?: Owner) {
    super()
    const { placed, layout, before, after } = placesOf(fields, owner)
    /** Which of them depend on what the bytes hold: what is after those has no place yet */
    const isFree = placed.map(({ info }) => isSaid(info))
    /** The size of a field, if nothing but its type or itself says it */
    const sizeAt = ({ plan, size: own }: FieldInfo) =>
      typeof own === "number" ? own : plan.fixedSize
    const starts: Start[] = []
    const place = (item: Layout<number>, start: Start): Start => {
      if (item instanceof Seq) return item.items.reduce((end, each) => place(each, end), start)
      if (item instanceof Par) {
        const ends = [start, ...item.items.map((each) => place(each, start))]
        const isKnown = ends.every(({ at }) => at !== undefined)
        const least = Math.max(...ends.map((end) => end.least))
        return { at: isKnown ? least : undefined, least }
      }
      const { info } = placed[item]!
      const { at } = info
      const from =
        typeof at === "object" ? { least: 0 } : at === undefined ? start : { at, least: at }
      starts[item] = from
      const size = sizeAt(info)
      const least = from.least + (size ?? 0)
      const isKnown = from.at !== undefined && size !== undefined && !isFree[item]
      return { at: isKnown ? least : undefined, least }
    }
    const ends = [layout, ...before, ...after].map((item) => place(item, { at: 0, least: 0 }))
    const isKnown = ends.every(({ at }) => at !== undefined)
    const last = isKnown ? Math.max(...ends.map(({ least }) => least)) : undefined
    const entries: Entry[] = []
    const made = new Map<FieldInfo, Entry>()
    for (const [index, field] of placed.entries()) {
      const { plan, choose, align, at, size, to, owner: of } = field.info
      const numbers = new Set<Entry>()
      const from = (info: FieldInfo): Entry => {
        const number = about(labelOf(field), () => numberFor(info, placed, owner, made))
        numbers.add(number)
        return number
      }
      const place = starts[index]!.at
      const known = isFree[index] ? undefined : sizeAt(field.info)
      const entry: Entry = {
        ...field,
        index,
        plan,
        choose,
        at: typeof at === "object" ? from(at) : at,
        size: typeof size === "object" ? from(size) : size,
        to: to && from(to),
        align,
        numbers,
        extent:
          place === undefined || known === undefined
            ? undefined
            : { at: place, size: known, end: place + known, shape: plan.shape(known) },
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
    this.hasOptional = entries.some((e) => e.isOptional)
    this.isOpen = this.hasOptional || entries.some((e) => e.isRest)
    this.canMove = entries.some(({ at }) => at !== undefined)
    this.canOverlap = this.canMove || entries.some((e) => e.isInPar)
    this.byField = made
    this.expects = this.hasOptional || entries.some((e) => e.plan.expects || canMisfit(e))
    if (size !== undefined) {
      sizeOf(size, "size", this)
      if (this.isOpen) throw new TypeError("A struct with a size has no optional fields, or a rest")
    }
    this.fixedSize = this.isOpen ? undefined : (size ?? last)
    for (const e of entries) {
      about(labelOf(e), () => checkField(e, starts[e.index]!.least + (sizeAt(e.info) ?? 0), this))
    }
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
    return this.entries.every(({ isRest, isInPar, name, plan, choose, numbers }) => {
      if (!isRest) return true
      const own = fillingFor(filling, name!)
      if (own === undefined) return isInPar
      // If other fields say what it is, that is found when it has its place
      return choose !== undefined || numbers.size > 0 || !plan.shape(FITTING, own).takesRest
    })
  }

  /** What a field is called in errors */
  labelOf(e: Placed): string {
    return this.name === undefined ? labelOf(e) : `${this.name}.${labelOf(e)}`
  }
  /** The entry of a field that a type, or a function, means by that */
  entryOf(info: FieldInfo): Entry | undefined {
    return this.byField.get(info)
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
        return { plan: this, dataView, byteOffset, byteLength, parts: extents }
      }
    }
    return new Placing(this, dataView, byteOffset, size, most, filling).run()
  }

  protected *failingIn(frame: StructFrame, prefix: string): Generator<string> {
    const { parts, byteLength } = frame
    const own = prefix.slice(0, -1)
    if (this.hasOptional && byteLength !== Math.max(0, ...parts.map((part) => part?.end ?? 0))) {
      yield own
    }
    for (const { name, index, plan, isInPar } of this.entries) {
      const part = parts[index]
      // Nothing says that its bytes are its own
      if (part === undefined || isInPar) continue
      yield* (part.plan ?? plan).failing(frame, part, name === undefined ? own : prefix + name)
    }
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
 * @param made Those that are before it
 */
function numberFor(
  info: FieldInfo,
  placed: readonly Placed[],
  owner: Owner | undefined,
  made: ReadonlyMap<FieldInfo, Entry>,
): Entry {
  if (info.owner === undefined || info.owner !== owner) {
    throw new TypeError(`It depends on a field that was not made by the "e" of the same struct`)
  }
  const number = made.get(info)
  if (number !== undefined) {
    checkAlone(number)
    return number
  }
  const later = placed.find((other) => other.info === info)
  if (later === undefined) throw new TypeError("It depends on a field that is not in its struct")
  throw new TypeError(`It must be after ${labelOf(later)}, which is read first`)
}

function leadOf(
  layout: Layout<number>,
  before: readonly number[],
  entries: readonly Entry[],
): StructPlan["lead"] {
  const items = layout instanceof Seq ? layout.items : [layout]
  const parts: Part[] = []
  // They have their places in this order
  for (const item of [...before, ...items]) {
    const extent = typeof item === "number" ? entries[item]!.extent : undefined
    if (extent === undefined) break
    parts.push(extent)
  }
  const count = Math.max(0, parts.length - before.length)
  const end = count === 0 ? 0 : parts.at(-1)!.end
  const reach = Math.max(0, ...parts.map((part) => part.end))
  return {
    parts,
    after: { end, there: end },
    reach,
    before: before.slice(parts.length),
    rest: new Seq(items.slice(count)),
  }
}

/** @param end Where it ends, or the least that can be */
function checkField(e: Entry, end: number, struct: StructPlan): void {
  const { plan, at, size, to, extent, choose, isRest, isOptional, isInPar } = e
  const saysSize = (size ?? to) !== undefined
  if (isRest) {
    if (isOptional) throw new TypeError("It is the rest, so it is always there")
    if (choose === undefined && !plan.takesRest) {
      throw new TypeError(`${nameOf(plan)} says itself where it ends, so it is not the rest`)
    }
  } else if (plan.takesRest && !saysSize && choose === undefined) {
    throw new TypeError(`${nameOf(plan)} does not say where it ends: give it a size`)
  }
  if (isOptional && (choose !== undefined || typeof at === "object" || to !== undefined)) {
    throw new TypeError("It is optional, so other fields cannot say what or where it is")
  }
  if (isInPar && choose !== undefined) {
    throw new TypeError(
      "It is in parallel with others, so other fields cannot say what it is. One that is none takes no bytes, so it can be in sequence.",
    )
  }
  if ((isOptional || (isInPar && !isRest)) && !saysSize) {
    // Whatever the numbers that it goes by are
    const shape = plan.shape(undefined, undefined, { number: () => 0 })
    if (shape.size === undefined) throwUnsized(e)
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
/** Nothing says whether a number that is in parallel with others is there */
function checkAlone(number: Placed): void {
  if (!number.isInPar) return
  throw new TypeError(
    `It depends on ${labelOf(number)}, which is in parallel with others, so may not be there`,
  )
}
function throwUnsized({ isOptional }: Entry): never {
  const what = isOptional ? "optional" : "in parallel with others"
  throw new TypeError(`It is ${what}, so its size must be known before what it holds is read`)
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

/** Where something is whose content has not been looked at */
function unread(plan: Plan, at: number, size: number, most: number): Part {
  if (most < size) throwTooShort(plan, size, most)
  return { at, size, end: at + size }
}

/** A struct whose fields are given their places, one after another */
class Placing implements StructFrame {
  readonly plan: StructPlan
  readonly dataView: DataView
  readonly byteOffset: number
  /** Until all its fields have a place, the most that it can be */
  byteLength: number
  readonly parts: (Part | undefined)[]
  readonly #size: number | undefined
  readonly #filling: Filling | undefined
  /** Which numbers something went by, in one that is being made, so that they cannot change */
  readonly #settled: Set<number> | undefined
  readonly #most: number
  /** Where the last of what is there ends */
  #reach = 0
  /** Which field is given its place, for errors */
  #now: Entry | undefined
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
      // Now that it is known how large it is, so is which fields are there
      const { dataView, byteOffset } = this
      return new Placing(struct, dataView, byteOffset, this.#reach, this.#most, this.#filling).run()
    }
    this.byteLength = this.#size ?? this.#reach
    for (const e of this.byteLength < this.#reach && extents === undefined ? entries : []) {
      const part = parts[e.index]
      if (part === undefined || part.end <= this.byteLength) continue
      this.#throwOf(e, `It ends at ${part.end}, but ${nameOf(struct)} at ${this.byteLength}`)
    }
    if (this.#filling !== undefined && struct.canMove) this.#checkPlaces()
    for (const [e, value] of this.#held) {
      const part = this.parts[e.index]!
      if (isSame(this.#holds(part.plan ?? e.plan, part), value)) continue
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
      const [made, read] = [this.parts[e.index], parts[e.index]]
      if (made?.at !== read?.at || made?.end !== read?.end) {
        this.#throwOf(
          e,
          "It is not where it is read, since another field has some of the same bytes",
        )
      }
      // What is in it can be written over too
      const plan = read?.plan ?? e.plan
      if (read === undefined || e.isInPar || plan instanceof BasicPlan) continue
      about(this.#pathOf(e), () => plan.get(frame, read))
    }
  }

  /** Give all of them their places */
  #placeFields(): void {
    const { layout, before, after, lead } = this.plan
    const start = { end: 0, there: 0 }
    try {
      // One that does not fit is an error, which that finds
      if (this.#filling !== undefined || this.byteLength < lead.reach) {
        for (const index of before) this.#placeAll(index, start)
        this.#placeAll(layout, start)
      } else {
        for (let i = 0; i < lead.parts.length; i++) this.parts[i] = lead.parts[i]
        this.#reach = lead.reach
        for (const index of lead.before) this.#placeAll(index, start)
        this.#placeAll(lead.rest, lead.after)
      }
      // One whose place is not said is after all that is there
      for (const index of after) this.#placeAll(index, { end: this.#reach, there: this.#reach })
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
   * @param after What it starts after
   */
  #placeAll(layout: Layout<number>, after: End): End {
    if (layout instanceof Seq) {
      return layout.items.reduce<End>((end, item) => this.#placeAll(item, end), after)
    }
    if (layout instanceof Par) {
      // Those that are given first, since a number that they are the size of can say that of others
      const isLater = layout.items.map((item) => !this.#hasGiven(item))
      const items = [false, true].flatMap((later) =>
        layout.items.filter((_, i) => isLater[i] === later),
      )
      return lastOf([after, ...items.map((item) => this.#placeAll(item, after))])
    }
    const e = this.plan.entries[layout]!
    this.#now = e
    const { end, there } = after
    const { extent } = e
    // Not worked out again, unless it is written, or does not fit
    if (this.#filling === undefined && extent !== undefined && extent.end <= this.byteLength) {
      this.parts[layout] = extent
      this.#reach = Math.max(this.#reach, extent.end)
      return { end: extent.end, there: extent.end }
    }
    const plan = e.choose === undefined ? e.plan : this.#choose(e)
    const isAway = e.isOptional && !this.#isGiven(e) ? this.#endIfAway(e, plan, end) : undefined
    if (isAway !== undefined) return { end: isAway, there }
    // The rest starts before a field that is not there, so that nothing of that is lost
    const isCut = this.#size === undefined || this.#size < end
    const part = this.#place(e, plan, e.isRest && isCut ? there : end)
    this.parts[layout] = e.choose === undefined ? part : { ...part, plan }
    if (!this.#held.has(e)) this.#hold(e, plan, part)
    this.#reach = Math.max(this.#reach, part.end)
    return { end: part.end, there: part.end }
  }
  /** Whether anything in a layout is given a value */
  #hasGiven(layout: Layout<number>): boolean {
    if (typeof layout !== "number") return layout.items.some((item) => this.#hasGiven(item))
    return this.#isGiven(this.plan.entries[layout]!)
  }
  /** Where an optional field would end, if that is after the struct does: so it is not there */
  #endIfAway(e: Entry, plan: Plan, start: number): number | undefined {
    const { size: own, at } = e
    const read = (says: Says, from: Entry, of: Plan) => {
      const value = this.#valueOf(from)
      return value === undefined ? undefined : sizeOf(value, says, of)
    }
    const number: Scope["number"] = (says, from, of) => read(says, this.plan.entryOf(from)!, of)
    const size =
      typeof own === "object"
        ? read("size", own, plan)
        : (own ?? plan.shape(undefined, undefined, { number }).size)
    if (size === undefined) throwUnsized(e)
    const end = ((at as number | undefined) ?? start) + size
    return this.#size === undefined || this.#size < end ? end : undefined
  }
  /** Keep what a field is given, if another could change that */
  #hold(e: Entry, plan: Plan, part: Part): void {
    if (this.plan.canOverlap && this.#isGiven(e)) this.#held.set(e, this.#holds(plan, part))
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

  /** What a field holds that has its place already: `undefined` if it is not there */
  #valueOf({ index, plan }: Entry): unknown {
    const part = this.parts[index]
    if (part === undefined) return undefined
    const own = part.plan ?? plan
    if (!(own instanceof BasicPlan))
      throw new TypeError(`It depends on ${nameOf(own)}, not a value`)
    const end = this.byteOffset + part.end
    if (this.dataView.byteLength < end) throw new NeedsBytes(end)
    return own.get(this, part)
  }

  /** The type of a field that is chosen for each struct */
  #choose(e: Entry): Plan {
    const type = e.choose!((field: { readonly [FIELD]: FieldInfo }) =>
      this.#ask(e, field[FIELD]),
    ) as { readonly [TYPE]?: unknown; readonly [FIELD]: { readonly plan: Plan } } | undefined
    if (type?.[TYPE] !== true) throw new TypeError("It was not given a type")
    return type[FIELD].plan
  }
  /** The number that something in `e` means, which is only checked here if its type is chosen */
  #before(e: Entry, info: FieldInfo): Entry {
    const number = this.plan.entryOf(info)
    if (number === undefined) {
      throw new TypeError("It depends on a field that is not in its struct")
    }
    if (e.index <= number.index) {
      throw new TypeError(`It depends on ${labelOf(number)}, which is not before it`)
    }
    checkAlone(number)
    return number
  }
  /** What a field holds, that `e` or something in it depends on */
  #ask(e: Entry, info: FieldInfo): unknown {
    const number = this.#before(e, info)
    const { index } = number
    const name = labelOf(number)
    // It is written with what it is said of, so that must be there
    const isWaiting = (other: Entry) => e.index < other.index && other.numbers.has(number)
    if (
      this.#filling !== undefined &&
      !this.#isKnown(number) &&
      this.plan.entries.some(isWaiting)
    ) {
      throw new TypeError(`It depends on ${name}, which is not known before what it is said of`)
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
  #number(
    e: Entry,
    says: Says,
    number: Entry,
    plan: Plan,
    made?: number | null,
  ): number | undefined {
    const { index } = number
    const value = this.#valueOf(number) as number | undefined
    // It is `none`
    if (value === undefined) return undefined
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
      const own = part.plan ?? number.plan
      placeSized(own, this, at, size, size, { values: known, path: this.#pathOf(e) })
      if (this.#held.has(number)) this.#hold(number, own, part)
    }
    settled.add(index)
    return known
  }

  #left(at: number): number {
    return Math.max(this.byteLength - at, 0)
  }

  /** A field, with what others say of it: those are read, or if it is being made, written */
  #place(e: Entry, plan: Plan, end: number): Part {
    /** What it is made from: without that, it is read, as it is in what is there */
    const own =
      this.#filling && e.name !== undefined ? fillingFor(this.#filling, e.name) : undefined
    const { at: start, size: said, to } = e
    let at = typeof start === "number" ? start : end
    // If its size is known without what is in it, that is not looked at before it is asked for. In
    // one that is being made it is, or no one could read that, unless others may be there instead.
    const isAlone = this.#filling !== undefined && !e.isInPar
    const isUnread = own === undefined && !isAlone && plan.numbers.length === 0
    const scope: Scope | undefined =
      plan.numbers.length === 0
        ? undefined
        : {
            number: (says, from, of, made) =>
              this.#number(e, says, this.#before(e, from), of, made),
          }
    if (e.isRest) {
      const left = this.#left(at)
      if (this.#size !== undefined) {
        if (isUnread) return unread(plan, at, left, left)
        return placeSized(plan, this, at, left, left, own, scope)
      }
      return plan.place(this, at, left, plan.shape(FITTING, own, scope), own)
    }
    if (typeof start === "object") {
      at = this.#number(e, "at", start, plan, own && at) ?? at
    }
    const left = this.#left(at)
    /** The number that says how large it is, or where it ends */
    const number = to ?? (typeof said === "object" ? said : undefined)
    if (number === undefined || this.#valueOf(number) === undefined) {
      const size = typeof said === "number" ? said : undefined
      const known = size ?? plan.fixedSize
      if (isUnread && known !== undefined) return unread(plan, at, known, left)
      return placeSized(plan, this, at, left, size, own, scope)
    }
    const says = to === undefined ? "size" : "to"
    // What has optional fields can be larger than what is known of it
    const canBeMore = plan instanceof StructPlan && plan.hasOptional
    /** Whether that is written, from how large it is */
    const isMade = !this.#isKnown(number) || !canBeMore
    const from = to === undefined ? at : 0
    const fitted = own && isMade ? plan.shape(FITTING, own, scope) : undefined
    if (fitted === undefined || fitted.takesRest) {
      const size = this.#number(e, says, number, plan, fitted && null)! + from - at
      sizeOf(size, "size", plan)
      if (isUnread) return unread(plan, at, size, left)
      return placeSized(plan, this, at, left, size, own, scope)
    }
    let part = plan.place(this, at, left, fitted, own)
    const whole = roundUp(part.end - from, e.align ?? 1)
    if (whole !== part.end - from) {
      part = placeSized(plan, this, at, left, from + whole - at, own, scope)
    }
    // Before that is written, which can be over it
    this.#hold(e, plan, part)
    this.#number(e, says, number, plan, whole)
    return part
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

/** A member: a getter, and a setter if it can be set, which read and write the bytes */
function memberOf(e: Entry): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  const { name, index, extent, isOptional, choose, plan } = e
  if (extent !== undefined && !isOptional && plan instanceof BasicPlan) {
    return fixedMember(plan.type, plan.isSettable, extent, DATAVIEW, OFFSET)
  }
  return {
    get() {
      const frame = this[FRAME]
      const part = frame.parts[index]
      try {
        return part && (part.plan ?? plan).get(frame, part)
      } catch (error) {
        throw tell(error, () => frame.plan.labelOf(e))
      }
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
