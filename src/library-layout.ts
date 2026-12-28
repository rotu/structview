/**
 * @file Fields, and where they are in a struct. A type says what bytes mean, and a field is a type
 *   in a struct. A layout says where fields are, and knows nothing of types. What a view has is
 *   said apart from that, by the names that a struct gives its fields.
 */

import { BasicPlan } from "./library-basic.ts"
import {
  FIELD,
  nameOf,
  sizeOf,
  throwMisfit,
  TYPE,
  type Called,
  type Count,
  type FieldInfo,
  type Says,
} from "./library-plan.ts"

// ---------------------------------------------------------------------------------------------
// Fields

/** What can be said of a field */
export interface FieldParams {
  readonly at?: unknown
  /** Where it ends, which only another field says */
  readonly to?: unknown
  readonly size?: unknown
}

/** What is given where a number is: that, or a field that holds one */
export function countOf(value: unknown, what: Says, plan?: Called): Count | undefined {
  if (typeof value !== "object" && typeof value !== "function") return value as number | undefined
  const of = plan === undefined ? "a list" : nameOf(plan)
  const field = value as FieldsInfo[string] & { readonly [TYPE]?: unknown }
  if (field?.[FIELD] === undefined || TYPE in field) {
    throw new TypeError(`The ${what} of ${of} is a number, or a field that holds one`)
  }
  const number = field[FIELD]
  if (!(number.plan instanceof BasicPlan)) {
    throw new TypeError(`The ${what} of ${of} is a field that does not hold a number`)
  }
  return number
}

/** One that is misspelled, or that is for something else, would be ignored */
export function rejectOthers(what: string, others: object): void {
  for (const key of Object.keys(others)) throw new TypeError(`${what} does not take ${key}`)
}

/** @param options What a field says beside its type */
export function fieldOf(
  { plan, owner }: FieldInfo,
  { at, to, size, ...others }: FieldParams,
): FieldInfo {
  rejectOthers("A field", others)
  const info = {
    plan,
    owner,
    at: countOf(at, "at", plan),
    size: countOf(size, "size", plan),
    to: countOf(to, "to", plan),
  }
  if (typeof info.to === "number") throw new TypeError("Where a field ends is another field")
  if (info.to !== undefined && info.size !== undefined) {
    throw new TypeError(`${nameOf(plan)} takes a size or where it ends, and not both`)
  }
  if (typeof info.size === "number") {
    sizeOf(info.size, "size", plan)
    // One that takes numbers from others is found when it has its place
    const own = plan.numbers.length === 0 ? plan.shape(info.size).size : undefined
    if (own !== undefined && own !== info.size) {
      throwMisfit(plan, own, info.size)
    }
  }
  return { ...info, to: info.to }
}

/** Fields, by name: each a type, or a field */
export interface FieldsInfo {
  readonly [name: string]: {
    readonly [FIELD]: FieldInfo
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
export type Layout<F> = F | Seq<F> | Par<F> | Same<F>
/** Each starts where the one before it ends */
export class Seq<F> {
  readonly items: readonly Layout<F>[]
  constructor(items: readonly Layout<F>[]) {
    this.items = items
  }
}
/** Each starts at the same place, and has no more than `size`. What is after them is after that. */
export class Par<F> {
  readonly items: readonly Layout<F>[]
  readonly size: Count
  /** How many fields have their places before it, which `size` can be one of */
  readonly after: number
  constructor(items: readonly Layout<F>[], size: Count, after = 0) {
    this.items = items
    this.size = size
    this.after = after
  }
}
/** All of them are in the same bytes: they are bits of one integer */
export class Same<F> {
  readonly items: readonly F[]
  constructor(items: readonly F[]) {
    this.items = items
  }
}
/** What errors call one */
export const PAR: Called = { name: "e.par", kind: "layout" }

export function parOf<F>(
  options: { readonly size?: unknown },
  items: readonly Layout<F>[],
): Par<F> {
  const { size, ...others } = options
  const count = FIELD in options || "items" in options ? undefined : countOf(size, "size", PAR)
  if (count === undefined)
    throw new TypeError("e.par is given its size first: e.par({ size: 4 }, …)")
  rejectOthers("e.par", others)
  if (typeof count === "number") sizeOf(count, "size", PAR)
  return new Par(items, count)
}

export const fieldsOf = <F>(layout: Layout<F>): readonly F[] =>
  layout instanceof Seq || layout instanceof Par || layout instanceof Same
    ? layout.items.flatMap((item) => fieldsOf<F>(item))
    : [layout as F]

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
  readonly isRest: boolean
  /** Whether it is in parallel with others, so that its bytes may not be its own */
  readonly isInPar: boolean
  /** Whether nothing comes after it in its struct; or if it `isInPar`, in its branch of that */
  readonly isLast: boolean
  /** What it was declared as, which others mean it by */
  readonly info: FieldInfo
}
/** What a field is called in errors */
export const labelOf = ({ name, info }: Placed): string => name ?? nameOf(info.plan)

/** Whether other fields say where something is, or how large */
export const isSaid = ({ at, size, to, plan }: FieldInfo): boolean =>
  [at, size, to].some((from) => typeof from === "object") || plan.numbers.length > 0

/** Where the fields of a struct are, each of which is its index in `placed` */
export interface Places {
  /** In the order that they have their places */
  readonly placed: readonly Placed[]
  readonly layout: Layout<number>
  /** Those with an `at` that nothing else is said of, so they can be read before the layout */
  readonly before: readonly number[]
  /** The others with an `at`: they can go by any field that is in the layout */
  readonly after: readonly number[]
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
    isRest: field.isRest === true,
    isInPar: false,
    isLast: false,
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
  const isEarly = ({ info }: Placed) => typeof info.at === "number" && !isSaid(info)
  const placed: Placed[] = views.filter(isEarly)
  const before = placed.map((_, i) => i)
  const put = (field: Placed): number => {
    if (field.isRest && field.isInPar) {
      throw new TypeError(
        `${labelOf(field)} is the rest of its struct, which e.par does not give: a field without a size takes what is left of that`,
      )
    }
    if (field.isRest && !field.isLast) {
      throw new TypeError(`${labelOf(field)} is the rest of its struct, so it must be last`)
    }
    return placed.push(field) - 1
  }
  /** One after another, but for those that are bits of the same integer */
  const inOrder = (items: readonly Layout<number>[]): Seq<number> => {
    const each: Layout<number>[] = []
    let last: { integer: object; items: number[] } | undefined
    for (const item of items) {
      const integer = typeof item === "number" ? placed[item]!.info.integer : undefined
      if (integer !== undefined && integer === last?.integer) {
        last.items.push(item as number)
        continue
      }
      last = integer && { integer, items: [item as number] }
      each.push(last === undefined ? item : new Same(last.items))
    }
    return new Seq(each)
  }
  const take = (
    item: Layout<FieldsInfo[string]>,
    isInPar: boolean,
    isLast: boolean,
  ): Layout<number> => {
    if (item instanceof Seq) {
      const last = item.items.length - 1
      return inOrder(item.items.map((each, i) => take(each, isInPar, isLast && i === last)))
    }
    if (item instanceof Par) {
      const after = placed.length
      return new Par(
        item.items.map((each) => take(each, true, true)),
        item.size,
        after,
      )
    }
    if (item instanceof Same) throw new TypeError("e.bitfields gives fields, and not a layout")
    const info = item?.[FIELD]
    if (info?.owner === undefined) {
      throw new TypeError(`A layout is of fields that were made by the "e" of its struct`)
    }
    const view = views.find((other) => other.info === info)
    const name = view?.name ?? nameOf(info.plan)
    checkOwner(info, name)
    if (info.at !== undefined) {
      throw new TypeError(`${name} has a place of its own, so it cannot be in the layout`)
    }
    if (placed.some((other) => other.info === info)) {
      throw new TypeError(`${name} is one field, but it has two places in the layout`)
    }
    const isRest = item.isRest === true
    if (isRest && view === undefined) {
      throw new TypeError(`The rest of a struct must be one of its fields, or it would be lost`)
    }
    return put({ name: view?.name, info, isRest, isInPar, isLast })
  }
  const flow = views.filter(({ info }) => info.at === undefined)
  let layout: Layout<number>
  if (owner?.layout === undefined) {
    // JavaScript puts these first, wherever they are written
    const lost = flow.find(({ name }) => /^(0|[1-9]\d*)$/.test(name))
    if (lost !== undefined) throw new TypeError(`${lost.name} is a number, so its order is lost`)
    const last = flow.at(-1)
    layout = inOrder(flow.map((field) => put({ ...field, isLast: field === last })))
  } else {
    layout = take(owner.layout, false, true)
    const missing = flow.find(({ info }) => !placed.some((other) => other.info === info))
    if (missing !== undefined) throw new TypeError(`${missing.name} is not in the layout`)
  }
  for (const [i, { info }] of placed.entries()) {
    const { integer } = info
    if (integer === undefined || placed[i - 1]?.info.integer === integer) continue
    const other = placed.slice(0, i).find((each) => each.info.integer === integer)
    if (other === undefined) continue
    throw new TypeError(
      `${labelOf(placed[i]!)} has bits of the same integer as ${labelOf(other)}, so it must be next to that`,
    )
  }
  const late = views.filter((field) => field.info.at !== undefined && !isEarly(field))
  return { placed, layout, before, after: late.map((field) => placed.push(field) - 1) }
}
