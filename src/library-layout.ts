/**
 * @file Fields, and where they are in a struct. A type says what bytes mean, and a field is a type
 *   in a struct. A layout says where fields are, and knows nothing of types. Each field knows which
 *   containers it was put in, so the order of the fields of a struct says all of its layout.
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
  readonly size?: unknown
}

/** What is given where a number is: that, or a field that holds one */
export function countOf(value: unknown, what: Says, of: Called): Count | undefined {
  if (typeof value !== "object" && typeof value !== "function") return value as number | undefined
  const field = value as FieldsInfo[string] & { readonly [TYPE]?: unknown }
  if (field?.[FIELD] === undefined || TYPE in field) {
    throw new TypeError(`The ${what} of ${nameOf(of)} is a number, or a field that holds one`)
  }
  const number = field[FIELD]
  if (!(number.plan instanceof BasicPlan)) {
    throw new TypeError(`The ${what} of ${nameOf(of)} is a field that does not hold a number`)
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
  { at, size, ...others }: FieldParams,
): FieldInfo {
  rejectOthers("A field", others)
  const numberOf = (value: unknown, what: string): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== "object") return sizeOf(value, what, plan)
    throw new TypeError(
      `The ${what} of a field is a number: what another field says is the size or the end of an e.seq that it is in`,
    )
  }
  const info = { plan, owner, at: numberOf(at, "offset"), size: numberOf(size, "size") }
  // One that takes numbers from others is found when it has its place
  if (info.size !== undefined && plan.numbers.length === 0) {
    const own = plan.shape(info.size).size
    if (own !== undefined && own !== info.size) throwMisfit(plan, own, info.size)
  }
  return info
}

/** Fields, by name: each a type, or a field */
export interface FieldsInfo {
  readonly [name: string]: {
    readonly [FIELD]: FieldInfo
    /** Whether it takes all that its struct has after the field before it */
    readonly isRest?: boolean
    /** What it was put in, from the outside in */
    readonly containers?: readonly Container[]
  }
}
function infoOf(name: string, field: FieldsInfo[string] | undefined): FieldInfo {
  if (field?.[FIELD] === undefined) throw new TypeError(`The field ${name} has no type`)
  return field[FIELD]
}

// ---------------------------------------------------------------------------------------------
// Containers

/** One after another, or each from the same place */
type Kind = "seq" | "par"
/** What `e.seq` or `e.par` was given fields for */
interface Container {
  readonly kind: Kind
  readonly bound: Bound | undefined
  readonly fields: readonly FieldInfo[]
}
/** What says how large a container is, or where it ends */
export interface Bound {
  readonly says: "size" | "end"
  readonly count: Count | Computed
}
/** What is worked out from numbers that fields hold. Nothing works those out from it. */
export class Computed {
  readonly from: readonly FieldInfo[]
  readonly get: (...numbers: number[]) => number
  constructor(from: readonly FieldInfo[], get: (...numbers: number[]) => number) {
    this.from = from
    this.get = get
  }
}
/** What errors call one */
export const calledOf = (kind: Kind): Called => ({ name: `e.${kind}`, kind })

function boundOf(kind: Kind, given: object): Bound {
  const { size, end, ...others } = given as { readonly size?: unknown; readonly end?: unknown }
  const called = calledOf(kind)
  rejectOthers(called.name!, others)
  if ((size === undefined) === (end === undefined)) {
    throw new TypeError(`${called.name} is given its size, or where it ends, before its fields`)
  }
  const says = size === undefined ? "end" : "size"
  const value = size ?? end
  if (!Array.isArray(value)) {
    const count = countOf(value, says, called)!
    return { says, count: typeof count === "object" ? count : sizeOf(count, says, called) }
  }
  const get: unknown = value.at(-1)
  if (typeof get !== "function") {
    throw new TypeError(`The ${says} of ${called.name} is fields, and then what works it out`)
  }
  const from = value.slice(0, -1).map((number) => {
    if (typeof number === "object") return countOf(number, says, called) as FieldInfo
    throw new TypeError(`The ${says} of ${called.name} is worked out from fields`)
  })
  return { says, count: new Computed(from, get as Computed["get"]) }
}

/** Fields as they are in a container: they are fields of `owner`, and know that they are in it */
export function contain(
  kind: Kind,
  bound: object | undefined,
  fields: FieldsInfo,
  owner: object,
): FieldsInfo {
  const what = `e.${kind}`
  const own = Object.entries(fields).map(([name, field]) => {
    const info = infoOf(name, field)
    if (field.isRest === true) {
      throw new TypeError(
        `${name} is the rest of its struct, and not of ${what}: a field without a size takes what is left of that`,
      )
    }
    if (info.at !== undefined) {
      throw new TypeError(`${name} has a place of its own, so it cannot be in ${what}`)
    }
    return { name, field, info: info.owner === undefined ? { ...info, owner } : info }
  })
  if (own.length === 0) throw new TypeError(`${what} is given fields, by name`)
  const container: Container = {
    kind,
    bound: kind === "seq" && bound === undefined ? undefined : boundOf(kind, bound ?? {}),
    fields: own.map(({ info }) => info),
  }
  return Object.fromEntries(
    own.map(({ name, field, info }) => [
      name,
      { [FIELD]: info, containers: [container, ...(field.containers ?? [])] },
    ]),
  )
}

// ---------------------------------------------------------------------------------------------
// Layouts

/** Where fields are, each of which is its index in `placed`: one, or some together */
export type Layout = number | Group
export interface Group {
  /** If that is `same`, they are bits of one integer */
  readonly kind: Kind | "same"
  readonly items: readonly Layout[]
  /** An `e.par` has one, and then what is after that starts there, whatever is in it */
  readonly bound?: Bound | undefined
}
export const fieldsOf = (layout: Layout): readonly number[] =>
  typeof layout === "number" ? [layout] : layout.items.flatMap(fieldsOf)

/** A field that has a place in a struct */
export interface Placed {
  readonly name: string
  readonly isRest: boolean
  /** Whether it is in parallel with others, so that its bytes may not be its own */
  readonly isInPar: boolean
  /** Whether it is the last in a container that has a size, and can take what is left of that */
  readonly isEnd: boolean
  /** What it was declared as, which others mean it by */
  readonly info: FieldInfo
}

/** Where the fields of a struct are */
export interface Places {
  /** In the order that they have their places */
  readonly placed: readonly Placed[]
  readonly layout: Group
  /** Those with an `at`, which are not in the layout: these are read before that */
  readonly before: readonly number[]
  /** These go by numbers that can be in it */
  readonly after: readonly number[]
}

/** @param owner What the fields of this struct were made for */
export function placesOf(fields: FieldsInfo, owner: object | undefined): Places {
  const views = Object.entries(fields).map(([name, field]) => ({
    name,
    info: infoOf(name, field),
    isRest: field.isRest === true,
    isInPar: false,
    isEnd: false,
    containers: field.containers ?? [],
  }))
  type View = (typeof views)[number]
  for (const { name, info } of views) {
    if (info.owner === undefined) continue
    if (info.owner !== owner) {
      throw new TypeError(`${name} is a field that was made for another struct`)
    }
    const first = views.find((other) => other.info === info)!
    if (first.name !== name) throw new TypeError(`${name} is the same field as ${first.name}`)
  }
  const [early, late] = [true, false].map((isEarly) =>
    views.filter(({ info: { at, plan } }) => {
      return at !== undefined && (plan.numbers.length === 0) === isEarly
    }),
  ) as [View[], View[]]
  const placed: Placed[] = []
  const put = (view: View): number => placed.push(view) - 1
  const before = early.map(put)

  const integers = new Map<object, string>()
  /**
   * @param depth How many containers all of them are in, the last of which is `container`
   * @param isEnd Whether that ends where one with a size does
   */
  const take = (
    some: readonly View[],
    depth: number,
    { kind, bound }: Pick<Container, "kind" | "bound">,
    isInPar: boolean,
    isEnd: boolean,
  ): Group => {
    const items: Layout[] = []
    /** What a field is in with those next to it: a container, or an integer */
    const partOf = (view: View | undefined) => view?.containers[depth] ?? view?.info.integer
    for (let from = 0, to; from < some.length; from = to) {
      const field = some[from]!
      const part = partOf(field)
      to = from + 1
      while (part !== undefined && partOf(some[to]) === part) to++
      const inIt = some.slice(from, to)
      const own = {
        isInPar: isInPar || kind === "par",
        isEnd: (isEnd || bound !== undefined) && (kind === "par" || to === some.length),
      }
      const container = field.containers[depth]
      if (container !== undefined) {
        const { fields: all } = container
        if (all.length !== inIt.length || all.some((info, i) => info !== inIt[i]!.info)) {
          throw new TypeError(
            `${field.name} is in e.${container.kind}, whose fields the struct must have together, and in the same order`,
          )
        }
        items.push(take(inIt, depth + 1, container, own.isInPar, own.isEnd))
        continue
      }
      if (field.isRest && to !== some.length) {
        throw new TypeError(`${field.name} is the rest of its struct, so it must be last`)
      }
      const indices = inIt.map((view) => put({ ...view, ...own }))
      const { integer } = field.info
      if (integer !== undefined) {
        const other = integers.get(integer)
        if (other !== undefined) {
          throw new TypeError(
            `${field.name} has bits of the same integer as ${other}, so it must be next to that`,
          )
        }
        integers.set(integer, field.name)
      }
      items.push(indices.length === 1 ? indices[0]! : { kind: "same", items: indices })
    }
    return { kind, bound, items }
  }
  const flow = views.filter(({ info }) => info.at === undefined)
  // JavaScript puts these first, wherever they are written
  const lost = flow.find(({ name }) => /^(0|[1-9]\d*)$/.test(name))
  if (lost !== undefined) throw new TypeError(`${lost.name} is a number, so its order is lost`)
  const layout = take(flow, 0, { kind: "seq", bound: undefined }, false, false)
  return { placed, layout, before, after: late.map(put) }
}
