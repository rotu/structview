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
  checkHeld,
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
  type Found,
  type Held,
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

/** A field of a struct */
interface Entry extends FieldInfo<unknown> {
  readonly name: string
  readonly index: number
  /** What it was declared as, which others mean it by */
  readonly info: FieldInfo<unknown>
  /** What other fields say of it, or of what is in it */
  readonly links: readonly Link[]
}

/** Fields, by name: each a type, or a field */
export interface FieldsInfo {
  readonly [name: string]: { readonly [FIELD]: FieldInfo<unknown> }
}
/** What declares a struct */
export interface StructOptions {
  readonly fields: FieldsInfo
  readonly size?: number | undefined
  readonly finish?: Hook | undefined
}

// ---------------------------------------------------------------------------------------------
// Structs

export interface StructFrame extends Frame {
  readonly plan: StructPlan
  /** Its fields */
  readonly parts: readonly Part[]
}
export interface StructShape extends Shape {
  /** The struct that a branch of a union is in */
  readonly scope: Scope | undefined
}

export class StructPlan extends ViewedPlan {
  readonly kind = "struct"
  readonly entries: readonly Entry[]
  /** Where each field is, if that is the same in every struct */
  readonly extents: readonly Extent[] | undefined
  /** The last field, if it takes what the others leave, so that something must say how much */
  readonly rest: Entry | undefined
  readonly finish: Hook | undefined
  /** What its fields were made for */
  readonly owner: object | undefined
  /** Whether it is a branch of a union, whose fields can be those of the struct that is in */
  readonly isBranch: boolean
  readonly expects: boolean
  override readonly links: readonly Link[]
  override readonly holds: readonly Held[]
  fixedSize: number | undefined
  protected get takes(): readonly (keyof Params)[] {
    return ["size"]
  }

  /** @param owner For one that is given a function: what its fields were made for */
  constructor({ fields, size, finish }: StructOptions, owner?: object, isBranch: boolean = false) {
    super()
    const declared = Object.entries(fields).map(([name, field]) => ({
      name,
      info: infoOf(name, field),
    }))
    const holds = declared.flatMap(({ name, info }): readonly Held[] => [
      ...(info.owner === undefined ? [] : [{ name, info }]),
      ...info.plan.holds,
    ])
    for (const { name, info } of holds) {
      if (!isBranch && info.owner !== owner) {
        throw new TypeError(`${name} is a field that was made for another struct`)
      }
    }
    checkHeld(holds)
    /** Where the last field ends, if that is always the same */
    let last: number | undefined = 0
    const outer: Link[] = []
    const entries = declared.map(({ name, info }, index): Entry => {
      const { choose, align, isRest } = info
      // JavaScript puts these first, wherever they are written
      if (info.at === undefined && /^(0|[1-9]\d*)$/.test(name)) {
        throw new TypeError(`${name} is a number, so its order is lost`)
      }
      if (isRest === true && (size !== undefined || index < declared.length - 1)) {
        throw new TypeError(
          `${name} is the rest of its struct, so it must be last, and the struct has no size of its own`,
        )
      }
      // It would not be plain what it is from the start of: the struct that it is for, or the branch
      const isPlaced = info.at !== undefined || info.links?.some(({ says }) => says !== "size")
      if (isBranch && info.owner !== undefined && isPlaced === true) {
        throw new TypeError(`${name} is in a union, so it cannot say where it is`)
      }
      // What depends on another field is not placed before that is read
      const links = [...(info.links ?? []), ...info.plan.links]
      for (const link of links) {
        if (indexIn(declared, index, link, owner, isBranch) === undefined) outer.push(link)
      }
      const isFree = choose !== undefined || links.length > 0 || info.plan.isLocal
      const at: number | undefined = isFree ? undefined : (info.at ?? last)
      const { fixedSize } = info.plan
      const isKnown = at !== undefined && fixedSize !== undefined
      last = isKnown ? at + fixedSize : undefined
      const plan = info.plan.as({ name, struct: this.id })
      return { name, index, at, choose, align, isRest, info, plan, links }
    })
    const extents = entries.flatMap(({ at, plan: { fixedSize } }) => {
      if (at === undefined || fixedSize === undefined) return []
      return { at, size: fixedSize, end: at + fixedSize }
    })
    const rest = entries.find((e) => e.isRest)
    this.entries = entries
    this.extents = extents.length === entries.length ? extents : undefined
    this.rest = rest
    this.finish = finish
    this.owner = owner
    this.isBranch = isBranch
    this.links = outer
    this.holds = isBranch ? holds : []
    this.expects = finish !== undefined || entries.some((e) => e.plan.expects)
    this.fixedSize = rest === undefined ? (size ?? last) : undefined
    if (size !== undefined) sizeOf(size, "size", this)
    for (const e of entries) checkField(e, this)
  }

  protected settle(): void {
    const { size } = this.said
    if (size === this.fixedSize) return
    if (this.rest === undefined) {
      throw new TypeError(`${nameOf(this)} says itself where it ends, so it does not take a size`)
    }
    this.fixedSize = size
  }

  get takesRest(): boolean {
    return this.rest !== undefined && this.fixedSize === undefined
  }

  shape(given?: number, filling?: Filling, scope?: Scope): StructShape {
    const { rest } = this
    const size = this.fixedSize ?? (given === FITTING || rest === undefined ? undefined : given)
    const isFitting = given === FITTING && filling !== undefined && this.saysRest(filling)
    return {
      size,
      takesRest: this.takesRest && size === undefined && !isFitting,
      scope: this.isBranch ? scope : undefined,
    }
  }
  /** Whether what it is made from says how large its last field is */
  private saysRest(filling: Filling): boolean {
    if (this.rest === undefined) return true
    const { name, plan, choose, links } = this.rest
    const own = fillingFor(filling, name)
    if (own.values === undefined) return false
    // If other fields say what it is, that is found when it has its place
    return choose !== undefined || links.length > 0 || !plan.shape(FITTING, own).takesRest
  }

  protected frame(
    dataView: DataView,
    byteOffset: number,
    most: number,
    { size, takesRest, scope }: StructShape,
    filling?: Filling,
  ): StructFrame {
    if (takesRest) throwNoEnd(this)
    if (size !== undefined && most < size) throwTooShort(this, size, most)
    const { extents } = this
    if (extents !== undefined && filling === undefined) {
      return { plan: this, dataView, byteOffset, byteLength: size!, parts: extents }
    }
    return new Layout(this, dataView, byteOffset, size, most, scope, filling).run()
  }

  *expectedIn(frame: StructFrame, prefix: string): Generator<Expected> {
    const { parts } = frame
    for (const { name, index, plan } of this.entries) {
      const part = parts[index]!
      yield* (part.plan ?? plan).expected(frame, part, prefix + name)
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

/**
 * Which field a number is, that another takes, or something in its type: it must be before that in
 * the same struct. `undefined` if it is not in a branch of a union, but in what that is in.
 *
 * @param owner What the fields of that struct were made for
 */
function indexIn(
  fields: readonly Pick<Entry, "name" | "info">[],
  index: number,
  { says, number }: Link,
  owner: object | undefined,
  isBranch: boolean,
): number | undefined {
  const { name } = fields[index]!
  if (number.owner === undefined || (!isBranch && number.owner !== owner)) {
    throw new TypeError(
      `The ${says} of ${name} is a field that was not made by the "e" of the same struct`,
    )
  }
  const from = fields.findIndex((other) => other.info === number)
  if (from < 0) {
    if (isBranch) return undefined
    throw new TypeError(`The ${says} of ${name} is a field that is not in its struct`)
  }
  if (index < from) {
    throw new TypeError(`${name} must be after ${fields[from]!.name}, which is read first`)
  }
  return from
}

function checkField({ plan, at, links, choose, isRest }: Entry, struct: StructPlan): void {
  const saysSize = links.some(({ says }) => says === "size" || says === "to")
  if (isRest === true) {
    if (choose === undefined && !plan.takesRest) {
      throw new TypeError(`${nameOf(plan)} says itself where it ends, so it is not the rest`)
    }
  } else if (plan.takesRest && !saysSize && choose === undefined) {
    throw new TypeError(`${nameOf(plan)} does not say where it ends: give it a size`)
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
  readonly parts: Part[] = []
  readonly #size: number | undefined
  readonly #filling: Filling | undefined
  /** The struct that a branch of a union is in */
  readonly #outer: Scope | undefined
  /** Which numbers something went by, in one that is being made, so that they cannot change */
  readonly #settled: Set<number> | undefined

  constructor(
    plan: StructPlan,
    dataView: DataView,
    byteOffset: number,
    size: number | undefined,
    most: number,
    outer: Scope | undefined,
    filling: Filling | undefined,
  ) {
    this.plan = plan
    this.dataView = dataView
    this.byteOffset = byteOffset
    this.byteLength = size ?? most
    this.#size = size
    this.#outer = outer
    this.#filling = filling
    this.#settled = filling && new Set()
  }

  run(): StructFrame {
    const { plan: struct, parts } = this
    const { entries, extents } = struct
    if (this.#filling !== undefined) checkMembers(struct, this.#filling)
    let end = 0
    for (const e of entries) {
      const plan = e.choose === undefined ? e.plan : this.#choose(e)
      const part = this.#place(e, plan, end)
      parts.push(e.choose === undefined ? part : { ...part, plan })
      // One that is always the same is not for what it is said of to change
      if (plan.expects) this.#settled?.add(e.index)
      ;({ end } = part)
    }
    this.byteLength = this.#size ?? end
    if (extents !== undefined) return this
    for (const { plan, index } of entries) {
      const part = parts[index]!
      if (part.end <= this.byteLength) continue
      throw new RangeError(
        `${nameOf(plan)} ends at ${part.end}, but ${nameOf(struct)} at ${this.byteLength}`,
      )
    }
    return this
  }

  /** Whether what the struct is made from has a value for a field */
  #isGiven({ name }: Entry): boolean {
    return this.#filling !== undefined && fillingFor(this.#filling, name).values !== undefined
  }

  /** What a field holds that is there already */
  #valueOf({ index, plan }: Entry): unknown {
    const part = this.parts[index]!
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
      if (this.#outer !== undefined) return this.#outer.ask(info)
      throw new TypeError(`${nameOf(e.plan)} depends on a field that is not in its struct`)
    }
    const { index, name } = number
    if (this.parts[index] === undefined) {
      throw new TypeError(`${nameOf(e.plan)} depends on ${name}, which is not before it`)
    }
    // It is written with what it is said of, so that must be there
    const isWaiting = (other: Entry) =>
      this.parts[other.index] === undefined && other.links.some((link) => link.number === info)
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

  #find(info: FieldInfo<unknown>): Found {
    const number = this.plan.entries.find((other) => other.info === info)
    if (number === undefined) return this.#outer!.find(info)
    return { value: this.#valueOf(number), isKnown: this.#isKnown(number) }
  }

  /**
   * What a number says of a field, or of something in it
   *
   * @param made What it is by what the field is made from. A place, or a stride, is not known from
   *   what is there, so one that is given is used.
   */
  #number(e: Entry, link: Link, plan: Plan, made?: number | null): number | undefined {
    const { says } = link
    const { entries, owner, isBranch } = this.plan
    const index = indexIn(entries, e.index, link, owner, isBranch)
    if (index === undefined) {
      if (this.#outer !== undefined) return this.#outer.number(link, plan, made)
      throw new TypeError(
        `${nameOf(plan)} depends on a field of a struct, so it is only for that struct`,
      )
    }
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
      const path = inside(this.#filling!.path, e.name)
      placeSized(own, this, at, size, size, { values: known, path })
    }
    settled.add(index)
    return known
  }

  #left(at: number): number {
    return Math.max(this.byteLength - at, 0)
  }

  /** A field, with what others say of it: those are read, or if it is being made, written */
  #place(e: Entry, plan: Plan, end: number): Part {
    const own = this.#filling && fillingFor(this.#filling, e.name)
    let at = e.info.at ?? end
    if (e.links.length === 0 && e.choose === undefined && !e.isRest && !plan.isLocal) {
      return plan.place(this, at, this.#left(at), plan.shape(), own)
    }
    const scope: Scope = {
      number: (link, of, made) => this.#number(e, link, of, made),
      ask: (info) => this.#ask(e, info),
      find: (info) => this.#find(info),
    }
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
        const { value, isKnown } = this.#find(link.number)
        if (value === undefined) continue
        ends = link
        isMade = this.#isGiven(e) || !isKnown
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
  choose,
  plan,
}: Entry): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  if (at !== undefined && plan.fixedSize !== undefined && plan instanceof BasicPlan) {
    return fixedMember(plan.type, plan.isSettable, { at, size: plan.fixedSize }, DATAVIEW, OFFSET)
  }
  return {
    get() {
      const frame = this[FRAME]
      const part = frame.parts[index]!
      return (part.plan ?? plan).get(frame, part)
    },
    ...((plan.isSettable || choose !== undefined) && {
      set(value: unknown) {
        const frame = this[FRAME]
        const part = frame.parts[index]!
        ;(part.plan ?? plan).set(frame, part, value, name)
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
