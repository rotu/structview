/**
 * @file Structs: what places their fields, by their order, their `at`, and each other; and what the
 *   types of those fields take from it (`Scope`)
 */

import { Struct, structBytes } from "./core.ts"
import type { BasicType } from "./library.ts"
import { DATAVIEW as importedDATAVIEW, OFFSET as importedOFFSET } from "./internals.ts"
import { BasicPlan, NONE } from "./library-basic.ts"
import {
  checkAlign,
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
import { FRAME, framedMaker, ViewedPlan, type Framed, type ViewType } from "./library-views.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET

// ---------------------------------------------------------------------------------------------
// Fields

/** What can be said of a field */
export interface FieldParams extends Pick<FieldInfo<unknown>, "align"> {
  readonly at?: unknown
  /** Where it ends, which only another field says */
  readonly to?: unknown
  readonly size?: unknown
  readonly length?: unknown
  readonly stride?: unknown
}

/** What is given where a number is: that, or a field that holds one */
function numberOf(value: unknown, what: Link["says"], plan: Plan): Params["length"] {
  if (typeof value !== "object" && typeof value !== "function") return value as number | undefined
  const field = value as FieldsInfo[string] & { readonly [TYPE]?: unknown }
  if (field?.[FIELD] === undefined || TYPE in field) {
    throw new TypeError(`The ${what} of ${nameOf(plan)} is a number, or a field that holds one`)
  }
  const number = field[FIELD]
  if (number.choose === undefined && !(number.plan instanceof BasicPlan)) {
    throw new TypeError(`The ${what} of ${nameOf(plan)} is a field that does not hold a number`)
  }
  return number
}

/** The same as `say`, where what a list takes can be a field */
export const sayFields = <P extends Plan>(
  plan: P,
  { length, stride, ...others }: { readonly [K in keyof Params]: unknown },
): P =>
  plan.say({
    ...(others as Params),
    length: numberOf(length, "length", plan),
    stride: numberOf(stride, "stride", plan),
  })

/** @param options What a field says beside its type */
export function fieldOf(
  { plan, choose, owner }: FieldInfo<unknown>,
  { at, to, size, align, ...others }: FieldParams,
): FieldInfo<unknown> {
  const links: Link[] = []
  /** Whatever is another field is a link, and `undefined` in what is given back */
  const unlink = (says: Link["says"], value: unknown): number | undefined => {
    const number = numberOf(value, says, plan)
    if (typeof number !== "object") return number
    links.push({ says, number })
    return undefined
  }
  // First, since where it ends says its size only once that is known
  const place = unlink("at", at)
  const before = links.length
  if (unlink("to", to) !== undefined) throw new TypeError("Where a field ends is another field")
  const said = sayFields(plan, { ...others, size: unlink("size", size) })
  const sizes = links.length - before
  if (sizes > 1) throw new TypeError(`${nameOf(plan)} takes a size or where it ends, and not both`)
  if (sizes > 0 && said.said.size !== undefined) {
    throw new TypeError(`The size of ${nameOf(plan)} is something else already`)
  }
  if (align !== undefined) {
    if (sizes === 0) throw new TypeError(`An align is for a size that another field says`)
    checkAlign(align, plan)
  }
  return {
    plan: said,
    choose,
    owner,
    at: place,
    align,
    links: links.length > 0 ? links : undefined,
  }
}

/** In place of a type that is chosen: nothing is known of it */
class UnknownPlan extends BasicPlan {
  override settle(): void {}
  override get takesRest(): boolean {
    return false
  }
  override get expects(): boolean {
    return true
  }
}
/** A field whose type the fields before it say */
export const chosenInfo = (choose: Hook, owner: object): FieldInfo<unknown> => ({
  plan: new UnknownPlan(NONE),
  choose,
  owner,
})

/** Fields, by name: each a type, or a field */
export interface FieldsInfo {
  readonly [name: string]: {
    readonly [FIELD]: FieldInfo<unknown>
    /** Whether the struct can end before it does */
    readonly isOptional?: boolean
  }
}
/** What declares a struct */
export interface StructOptions {
  readonly fields: FieldsInfo
  readonly size?: number | undefined
  readonly finish?: Hook | undefined
}

/** Fields that are to be placed one after another, and those that have the same place */
export type LayoutItem = FieldsInfo[string] | Overlap
/** Groups of fields that all start at the same place */
export class Overlap {
  readonly branches: readonly (readonly LayoutItem[])[]
  constructor(branches: readonly (readonly LayoutItem[])[]) {
    this.branches = branches
  }
}
/** Stands for a struct that is given a function: its fields are made for this */
export interface Owner {
  /** What places its fields, if that is not their order */
  layout?: readonly LayoutItem[]
  /** Whether that can no longer be said */
  isDeclared?: boolean
}

/** A field that has a place in a struct */
interface Placed {
  /** `undefined` if a view does not have it */
  readonly name: string | undefined
  readonly isOptional: boolean
  /** Whether another can have the same place, so that its bytes may not be its own */
  readonly isInUnion: boolean
  /** What it was declared as, which others mean it by */
  readonly info: FieldInfo<unknown>
}
interface Entry extends FieldInfo<unknown>, Placed {
  /** In the order that they have their places */
  readonly index: number
  /** What other fields say of it, or of what is in it */
  readonly links: readonly Link[]
}
/** What has a place after another: a field, by its index, or branches that start at one place */
type Steps = readonly (number | readonly Steps[])[]

/** What a field is called in errors */
const labelOf = ({ name, info }: Placed): string => name ?? nameOf(info.plan)

// ---------------------------------------------------------------------------------------------
// Structs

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
  readonly steps: Steps
  /** Those that say themselves where they are, and are not in the layout */
  readonly apart: Steps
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
    const placed: Placed[] = []
    const { steps, apart } = stepsOf(fields, owner, placed)
    const links = placed.map(({ info }) => [...(info.links ?? []), ...info.plan.links])
    // What depends on another field is not placed before that is read
    const ats: (number | undefined)[] = []
    /** Where each is, if that is always the same, and where the last ends */
    const place = (items: Steps, start: number | undefined): number | undefined => {
      let end = start
      for (const item of items) {
        if (typeof item === "number") {
          const { info } = placed[item]!
          const isFree = info.choose !== undefined || links[item]!.length > 0
          const at = isFree ? undefined : (info.at ?? end)
          ats[item] = at
          end = at === undefined ? undefined : endOf(at, info.plan.fixedSize)
        } else {
          const ends = [end, ...item.map((branch) => place(branch, end))]
          end = ends.some((e) => e === undefined) ? undefined : Math.max(...(ends as number[]))
        }
      }
      return end
    }
    const last = place(steps, 0)
    place(apart, 0)
    const entries = placed.map((field, index): Entry => {
      const { name, info } = field
      const { choose, align, isRest } = info
      for (const link of links[index]!) indexIn(placed, index, link, owner)
      const plan = name === undefined ? info.plan : info.plan.as({ name, struct: this.id })
      return { ...field, index, at: ats[index], choose, align, isRest, plan, links: links[index]! }
    })
    const extents = entries.flatMap(({ at, plan: { fixedSize } }) => {
      if (at === undefined || fixedSize === undefined) return []
      return { at, size: fixedSize, end: at + fixedSize }
    })
    this.entries = entries
    this.steps = steps
    this.apart = apart
    this.extents = extents.length === entries.length ? extents : undefined
    this.hasOptional = entries.some((e) => e.isOptional)
    this.isOpen = this.hasOptional || entries.some((e) => e.isRest)
    this.canOverlap = entries.some(
      ({ isInUnion, info }) =>
        isInUnion || info.at !== undefined || info.links?.some(({ says }) => says === "at"),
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
    return this.entries.every(({ isRest, isInUnion, name, plan, choose, links }) => {
      if (isRest !== true) return true
      const own = fillingFor(filling, name!)
      if (own.values === undefined) return isInUnion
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
    return new Layout(this, dataView, byteOffset, size, most, filling).run()
  }

  protected *expectedIn(frame: StructFrame, prefix: string): Generator<Expected> {
    const { parts, byteLength, isMade } = frame
    const own = prefix.slice(0, -1)
    if (this.hasOptional) {
      const isMet = () => Math.max(0, ...parts.map((part) => part?.end ?? 0)) === byteLength
      yield { path: own, isMet, write: () => {} }
    }
    for (const { name, index, plan, choose, isInUnion } of this.entries) {
      const part = parts[index]
      if (part === undefined) continue
      // Nothing says that its bytes are its own
      if (isInUnion && choose === undefined && !isMade) continue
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

function infoOf(name: string, field: FieldsInfo[string] | undefined): FieldInfo<unknown> {
  if (field?.[FIELD] === undefined) throw new TypeError(`The field ${name} has no type`)
  return field[FIELD]
}
const endOf = (at: number, size: number | undefined) => (size === undefined ? undefined : at + size)

/**
 * What places the fields of a struct: its layout, or the order in which they are written
 *
 * @param placed Where to put the fields, in the order that they have their places
 */
function stepsOf(
  fields: FieldsInfo,
  owner: Owner | undefined,
  placed: Placed[],
): { readonly steps: Steps; readonly apart: Steps } {
  const views = Object.entries(fields).map(([name, field]) => ({
    name,
    info: infoOf(name, field),
    isOptional: field.isOptional === true,
  }))
  const checkOwner = (info: FieldInfo<unknown>, name: string) => {
    if (info.owner === owner) return
    throw new TypeError(`${name} is a field that was made for another struct`)
  }
  for (const { name, info } of views) {
    if (info.owner === undefined) continue
    checkOwner(info, name)
    const first = views.find((other) => other.info === info)!
    if (first.name !== name) throw new TypeError(`${name} is the same field as ${first.name}`)
  }
  const add = (field: Omit<Placed, "isInUnion">, isInUnion = false) =>
    placed.push({ ...field, isInUnion }) - 1
  const layout = owner?.layout
  if (layout === undefined) {
    for (const { name, info } of views) {
      // JavaScript puts these first, wherever they are written
      if (info.at === undefined && /^(0|[1-9]\d*)$/.test(name)) {
        throw new TypeError(`${name} is a number, so its order is lost`)
      }
    }
    const steps = views.map((field) => add(field))
    checkRest(steps, placed, true)
    return { steps, apart: [] }
  }
  const take = (items: readonly LayoutItem[], isInUnion: boolean): Steps =>
    items.map((item) => {
      if (item instanceof Overlap) return item.branches.map((branch) => take(branch, true))
      const info = item?.[FIELD]
      if (info?.owner === undefined) {
        throw new TypeError(`A layout is of fields that were made by the "e" of its struct`)
      }
      const view = views.find((other) => other.info === info)
      const field = { name: view?.name, info, isOptional: view?.isOptional === true }
      const name = view?.name ?? nameOf(info.plan)
      checkOwner(info, name)
      if (placed.some((other) => other.info === info)) {
        throw new TypeError(`${name} is one field, but it has two places in the layout`)
      }
      if (info.isRest === true && view === undefined) {
        throw new TypeError(`The rest of a struct must be one of its fields, or it would be lost`)
      }
      return add(field, isInUnion)
    })
  const steps = take(layout, false)
  checkRest(steps, placed, true)
  const apart = views.flatMap((field) => {
    if (placed.some(({ info, name }) => info === field.info && name === field.name)) return []
    if (field.info.at === undefined) throw new TypeError(`${field.name} is not in the layout`)
    return add(field)
  })
  return { steps, apart }
}

/** @param isLast Whether nothing comes after these */
function checkRest(steps: Steps, placed: readonly Placed[], isLast: boolean): void {
  for (const [i, step] of steps.entries()) {
    const isEnd = isLast && i === steps.length - 1
    if (typeof step !== "number") for (const branch of step) checkRest(branch, placed, isEnd)
    else if (placed[step]!.info.isRest === true && !isEnd) {
      throw new TypeError(`${labelOf(placed[step]!)} is the rest of its struct, so it must be last`)
    }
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

function checkField(e: Entry, struct: StructPlan): void {
  const { plan, at, links, choose, isRest, isOptional, info } = e
  const saysSize = links.some(({ says }) => says === "size" || says === "to")
  if (isRest === true) {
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
  if (at === undefined) return
  sizeOf(at, "offset", plan)
  const end = at + (plan.fixedSize ?? 0)
  if (struct.fixedSize !== undefined && struct.fixedSize < end) {
    throw new RangeError(`${nameOf(plan)} ends at ${end}, but its struct at ${struct.fixedSize}`)
  }
}

// ---------------------------------------------------------------------------------------------
// Where the fields are

/** A struct whose fields are given their places, one after another */
class Layout implements StructFrame {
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
    const { end } = this.#placeAll(struct.steps, 0)
    this.#placeAll(struct.apart, 0)
    if (this.#size === undefined && struct.isOpen) {
      // Now that it is known how large it is, so is which fields are there
      const { dataView, byteOffset } = this
      return new Layout(struct, dataView, byteOffset, this.#reach, this.#most, this.#filling).run()
    }
    this.byteLength = this.#size ?? end
    for (const e of entries) {
      const part = parts[e.index]
      if (extents !== undefined || part === undefined || part.end <= this.byteLength) continue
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

  /**
   * Give fields their places, one after another
   *
   * @returns Where the last ends, and where the last that is there does
   */
  #placeAll(steps: Steps, start: number): { readonly end: number; readonly there: number } {
    let end = start
    let there = start
    for (const step of steps) {
      if (typeof step !== "number") {
        const ends = step.map((branch) =>
          this.#isIdle(branch) ? this.#skip(branch, end) : this.#placeAll(branch, end),
        )
        there = Math.max(there, ...ends.map((branch) => branch.there))
        end = Math.max(end, ...ends.map((branch) => branch.end))
        continue
      }
      const e = this.plan.entries[step]!
      const plan = e.choose === undefined ? e.plan : this.#choose(e)
      const isAway = e.isOptional && !this.#isGiven(e) ? this.#endIfAway(e, plan, end) : undefined
      if (isAway !== undefined) {
        end = isAway
        continue
      }
      // The rest starts before a field that is not there, so that nothing of that is lost
      const isCut = this.#size === undefined || this.#size < end
      const part = this.#place(e, plan, e.isRest && isCut ? there : end)
      this.parts[step] = e.choose === undefined ? part : { ...part, plan }
      // One that is always the same is not for what it is said of to change
      if (plan.expects) this.#settled?.add(step)
      if (this.plan.canOverlap && this.#isGiven(e)) this.#held.set(e, this.#holds(e))
      ;({ end } = part)
      there = end
      this.#reach = Math.max(this.#reach, end)
    }
    return { end, there }
  }
  /** Whether nothing says that one that is made has a branch of a union, so it is left alone */
  #isIdle(steps: Steps): boolean {
    if (this.#filling === undefined) return false
    return steps.every((step) => {
      if (typeof step !== "number") return step.every((branch) => this.#isIdle(branch))
      const e = this.plan.entries[step]!
      return e.choose === undefined && !this.#isGiven(e)
    })
  }
  /** As `placeAll`, of what is always there in a branch that is left alone */
  #skip(steps: Steps, start: number): { readonly end: number; readonly there: number } {
    let end = start
    for (const step of steps) {
      if (typeof step === "number") {
        const { isOptional, plan, info } = this.plan.entries[step]!
        if (isOptional || plan.fixedSize === undefined) break
        end = (info.at ?? end) + plan.fixedSize
      } else {
        end = Math.max(end, ...step.map((branch) => this.#skip(branch, end).end))
      }
    }
    this.#reach = Math.max(this.#reach, end)
    return { end, there: end }
  }
  /** Where an optional field would end, if that is after the struct does: so it is not there */
  #endIfAway(e: Entry, plan: Plan, start: number): number | undefined {
    const at = e.info.at ?? start
    const number: Scope["number"] = (link, of) => {
      const value = this.#valueOf(
        this.plan.entries[indexIn(this.plan.entries, e.index, link, this.plan.owner)]!,
      )
      return value === undefined ? undefined : sizeOf(value, link.says, of)
    }
    const link = e.info.links?.find(({ says }) => says === "size")
    const size = (link && number(link, plan)) ?? plan.shape(undefined, undefined, { number }).size
    if (size === undefined) {
      throw new TypeError(
        `${nameOf(plan)} is optional, so its size must be known before what it holds is read`,
      )
    }
    const end = at + size
    return this.#size === undefined || this.#size < end ? end : undefined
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
    const type = e.choose!((field: { readonly [FIELD]: FieldInfo<unknown> }) =>
      this.#ask(e, field[FIELD]),
    ) as { readonly [TYPE]?: unknown; readonly [FIELD]: { readonly plan: Plan } } | undefined
    if (type?.[TYPE] !== true) throw new TypeError(`${nameOf(e.plan)} was not given a type`)
    return type[FIELD].plan.as(e.plan.field!)
  }
  /** What a field holds, that `e` or something in it depends on */
  #ask(e: Entry, info: FieldInfo<unknown>): unknown {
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
