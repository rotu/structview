/**
 * @file Fields, and where they are in a struct. A type says what bytes mean, and a field is a type
 *   in a struct. A layout says where fields are, and knows nothing of types. What a view has is
 *   said apart from that, by the names that a struct gives its fields.
 */

import { BasicPlan, NONE } from "./library-basic.ts"
import {
  checkAlign,
  FIELD,
  nameOf,
  TYPE,
  type FieldInfo,
  type Hook,
  type Link,
  type Params,
  type Plan,
} from "./library-plan.ts"

// ---------------------------------------------------------------------------------------------
// Fields

/** What can be said of a field */
export interface FieldParams extends Pick<FieldInfo, "align"> {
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
  { plan, choose, owner }: FieldInfo,
  { at, to, size, align, ...others }: FieldParams,
): FieldInfo {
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
export const chosenInfo = (choose: Hook, owner: object): FieldInfo => ({
  plan: new UnknownPlan(NONE),
  choose,
  owner,
})

/** Fields, by name: each a type, or a field */
export interface FieldsInfo {
  readonly [name: string]: {
    readonly [FIELD]: FieldInfo
    /** Whether the struct can end before it does */
    readonly isOptional?: boolean
    /** Whether it takes all that its struct has after the field before it */
    readonly isRest?: boolean
  }
}
// ---------------------------------------------------------------------------------------------
// Layouts

/**
 * Says where fields are, and nothing of what they hold, or of which of them a view has: one field,
 * or some in sequence, or in parallel
 *
 * @template F What stands for a field
 */
export type Layout<F> = F | Seq<F> | Par<F>
/** Each starts where the one before it ends */
export class Seq<F> {
  readonly items: readonly Layout<F>[]
  constructor(items: readonly Layout<F>[]) {
    this.items = items
  }
}
/** Each starts at the same place, and what is after them where the longest ends */
export class Par<F> {
  readonly items: readonly Layout<F>[]
  constructor(items: readonly Layout<F>[]) {
    this.items = items
  }
}

const has = (layout: Layout<number>, index: number): boolean =>
  typeof layout === "number" ? layout === index : layout.items.some((item) => has(item, index))
/** Whether two fields are in parallel, so that where one is there, the other may not be */
export function isBeside(layout: Layout<number>, a: number, b: number): boolean {
  if (typeof layout === "number") return false
  const [inA, inB] = [a, b].map((index) => layout.items.find((item) => has(item, index)))
  if (inA === undefined || inB === undefined) return false
  return inA === inB ? isBeside(inA, a, b) : layout instanceof Par
}

/** Stands for a struct that is given a function: its fields are made for this */
export interface Owner {
  /** Where its fields are, if that is not their order */
  layout?: Layout<FieldsInfo[string]>
  /** Whether that can no longer be said */
  isDeclared?: boolean
}

/** A field that has a place in a struct */
export interface Placed {
  /** `undefined` if a view does not have it */
  readonly name: string | undefined
  readonly isOptional: boolean
  readonly isRest: boolean
  /** Whether it is in parallel with others, so that its bytes may not be its own */
  readonly isInPar: boolean
  /** What it was declared as, which others mean it by */
  readonly info: FieldInfo
}
/** What a field is called in errors */
export const labelOf = ({ name, info }: Placed): string => name ?? nameOf(info.plan)

/** Where the fields of a struct are, each of which is its index in `placed` */
export interface Places {
  readonly placed: readonly Placed[]
  readonly layout: Layout<number>
  /** Those that say themselves where they are, and are not in the layout */
  readonly apart: readonly number[]
}

function infoOf(name: string, field: FieldsInfo[string] | undefined): FieldInfo {
  if (field?.[FIELD] === undefined) throw new TypeError(`The field ${name} has no type`)
  return field[FIELD]
}

/** What places the fields of a struct: its layout, or the order in which they are written */
export function placesOf(fields: FieldsInfo, owner: Owner | undefined): Places {
  const views = Object.entries(fields).map(([name, field]) => ({
    name,
    info: infoOf(name, field),
    isOptional: field.isOptional === true,
    isRest: field.isRest === true,
    isInPar: false,
  }))
  const checkOwner = (info: FieldInfo, name: string) => {
    if (info.owner === owner) return
    throw new TypeError(`${name} is a field that was made for another struct`)
  }
  for (const { name, info } of views) {
    if (info.owner === undefined) continue
    checkOwner(info, name)
    const first = views.find((other) => other.info === info)!
    if (first.name !== name) throw new TypeError(`${name} is the same field as ${first.name}`)
  }
  const declared = owner?.layout
  if (declared === undefined) {
    for (const { name, info } of views) {
      // JavaScript puts these first, wherever they are written
      if (info.at === undefined && /^(0|[1-9]\d*)$/.test(name)) {
        throw new TypeError(`${name} is a number, so its order is lost`)
      }
    }
    const layout = new Seq(views.map((_, i) => i))
    checkRest(layout, views, true)
    return { placed: views, layout, apart: [] }
  }
  const placed: Placed[] = []
  const take = (item: Layout<FieldsInfo[string]>, isInPar: boolean): Layout<number> => {
    if (item instanceof Seq) return new Seq(item.items.map((each) => take(each, isInPar)))
    if (item instanceof Par) return new Par(item.items.map((each) => take(each, true)))
    const info = item?.[FIELD]
    if (info?.owner === undefined) {
      throw new TypeError(`A layout is of fields that were made by the "e" of its struct`)
    }
    const view = views.find((other) => other.info === info)
    const name = view?.name ?? nameOf(info.plan)
    checkOwner(info, name)
    if (placed.some((other) => other.info === info)) {
      throw new TypeError(`${name} is one field, but it has two places in the layout`)
    }
    const isRest = item.isRest === true
    if (isRest && view === undefined) {
      throw new TypeError(`The rest of a struct must be one of its fields, or it would be lost`)
    }
    placed.push({ name: view?.name, info, isOptional: view?.isOptional === true, isRest, isInPar })
    return placed.length - 1
  }
  const layout = take(declared, false)
  checkRest(layout, placed, true)
  const others = views.filter(({ info }) => !placed.some((other) => other.info === info))
  const apart = others.map((field) => {
    if (field.info.at === undefined) throw new TypeError(`${field.name} is not in the layout`)
    return placed.push(field) - 1
  })
  return { placed, layout, apart }
}

/** @param isLast Whether nothing comes after it */
function checkRest(layout: Layout<number>, placed: readonly Placed[], isLast: boolean): void {
  if (layout instanceof Seq) {
    const last = layout.items.length - 1
    for (const [i, item] of layout.items.entries()) checkRest(item, placed, isLast && i === last)
  } else if (layout instanceof Par) {
    for (const item of layout.items) checkRest(item, placed, isLast)
  } else if (placed[layout]!.isRest && !isLast) {
    throw new TypeError(`${labelOf(placed[layout]!)} is the rest of its struct, so it must be last`)
  }
}
