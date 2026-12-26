/**
 * @file What a type is when a program runs: a plan. `say` gives a plan of which more is said, which
 *   is all that calling a type does, and all that a layout does to a field as it places it.
 */

import type { BasicType } from "./library.ts"

export const TYPE: unique symbol = Symbol("structview.type")

/**
 * @template D What the type is
 * @template P What was said of it as a field: `at`, `optional`, `value`
 */
export interface TypeInfo<D, P> {
  readonly plan: Plan
  /** For TypeScript alone: it is not there */
  readonly known: readonly [D, P]
}

/** What can be said of a type. Each kind takes some of it: see `TAKES`. */
export interface Params {
  readonly at?: number | undefined
  readonly optional?: boolean | undefined
  readonly value?: unknown
  readonly size?: number | undefined
  readonly length?: number | undefined
  readonly stride?: number | undefined
  /** The same of each item, if those are lists */
  readonly of?: Params | undefined
}
const TAKES: { readonly [K in Plan["kind"]]: readonly string[] } = {
  basic: ["at", "optional", "size", "value"],
  struct: ["at", "optional", "size"],
  array: ["at", "optional", "size", "length", "stride", "of"],
  sequence: ["at", "optional", "size", "length", "of"],
  prefixed: ["at", "optional", "size", "length", "stride", "of"],
}

interface Base {
  /** The same for every plan of one type, whatever more is said of it */
  readonly id: { name?: string }
  /** The field that it is, for errors */
  readonly field?: { readonly name: string; readonly struct: { readonly name?: string } }
  readonly said: Params
  /** Its size, if it is always that */
  readonly fixedSize: number | undefined
  /** Whether something in it should hold some value */
  readonly expects: boolean
}
/** A type that has a value */
export interface BasicPlan extends Base {
  readonly kind: "basic"
  readonly type: BasicType<any>
}
export interface StructPlan extends Base {
  readonly kind: "struct"
  readonly entries: readonly Entry[]
  /** Where each field is, if that is the same in every struct */
  readonly extents: readonly Extent[] | undefined
  /** Whether it ends where its place does, whatever its fields take of that */
  readonly isOpen: boolean
  readonly layout: Hook | undefined
  readonly finish: Hook | undefined
}
/** Items at equal distances, so that where each one is follows from its index */
export interface ArrayPlan extends Base {
  readonly kind: "array"
  readonly item: Plan
  /** The item, with the stride as its size if nothing else says that */
  readonly each: Plan
  readonly length: number | undefined
  readonly stride: number | undefined
}
/** Items one after another, each of its own size */
export interface SequencePlan extends Base {
  readonly kind: "sequence"
  readonly item: Plan
  readonly each: Plan
  readonly length: number | undefined
  /** Says where the item after another starts, or that there is none */
  readonly next: Hook | undefined
}
/** Something after its size, or a list after its count. In its place is that: the number is not. */
export interface PrefixedPlan extends Base {
  readonly kind: "prefixed"
  readonly says: "size" | "count"
  readonly prefix: BasicPlan
  readonly item: Plan
}
export type ListPlan = ArrayPlan | SequencePlan
/** What there is a view of */
export type ViewedPlan = StructPlan | ListPlan
export type Plan = BasicPlan | ViewedPlan | PrefixedPlan

type Hook = (...args: any[]) => unknown

/** A field of a struct */
export interface Entry {
  readonly name: string
  readonly index: number
  readonly plan: Plan
}
/** Where something is, from the start of what it is in */
export interface Extent {
  /** Where it starts, and what is before it, if it has its size or its count there */
  readonly start: number
  readonly at: number
  readonly size: number
  readonly end: number
}

/** What something is called in errors. It is not worth working out before there is one. */
export function nameOf(plan: Plan): string {
  const { field, id } = plan
  if (field !== undefined) {
    return field.struct.name === undefined ? field.name : `${field.struct.name}.${field.name}`
  }
  const { kind } = contentOf(plan)
  return id.name ?? (kind === "basic" ? "a value" : kind === "array" ? "an array" : `a ${kind}`)
}

/** What is after the prefix, of something with one */
export function contentOf(plan: Plan): Exclude<Plan, PrefixedPlan> {
  return plan.kind === "prefixed" ? contentOf(plan.item) : plan
}

/** Whether something ends where its place does, so that something must say how large that is */
export function takesRest(plan: Plan): boolean {
  if (plan.fixedSize !== undefined || plan.kind === "prefixed") return false
  if (plan.kind === "basic") return true
  if (plan.kind === "struct") return plan.isOpen
  return plan.length === undefined && !(plan.kind === "sequence" && plan.next !== undefined)
}

export function canWrite(plan: Plan): boolean {
  if (plan.kind === "basic") return plan.type.set !== undefined
  if (plan.kind === "struct") return plan.entries.every((e) => canWrite(e.plan))
  return canWrite(plan.item)
}

/**
 * Check a size or a position
 *
 * @param what What it is, of the `plan`
 */
export function sizeOf(value: unknown, what: string, plan: Plan): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && 0 <= value) return value
  throw new RangeError(
    `The ${what} of ${nameOf(plan)} is ${String(value)}, which is not a non-negative integer`,
  )
}

// ---------------------------------------------------------------------------------------------
// Saying more of a type

/** The plan of the same type with more said of it. Of what is said twice, the last holds. */
export function say(plan: Plan, more: Params): Plan {
  let isNews = false
  let isSettled = true
  for (const key in more) {
    if (more[key as keyof Params] === undefined) continue
    if (!TAKES[plan.kind].includes(key)) {
      throw new TypeError(`${nameOf(plan)} does not take ${key}`)
    }
    isNews = true
    if (key !== "at" && key !== "optional") isSettled = false
  }
  if (!isNews) return plan
  // By name, since layouts do this each time they place a field: a spread is several times slower
  const old = plan.said
  const said: Params = {
    at: more.at ?? old.at,
    optional: more.optional ?? old.optional,
    value: more.value === undefined ? old.value : more.value,
    size: more.size ?? old.size,
    length: more.length ?? old.length,
    stride: more.stride ?? old.stride,
    of: more.of ?? old.of,
  }
  return isSettled ? { ...plan, said } : settle({ ...plan, said })
}

/** Work out what follows from what is said */
function settle(plan: Plan): Plan {
  const { size, length, stride, of } = plan.said
  if (size !== undefined) sizeOf(size, "size", plan)
  if (length !== undefined) sizeOf(length, "length", plan)
  switch (plan.kind) {
    case "basic":
      return settleBasic(plan)
    case "struct":
      if (size === undefined || size === plan.fixedSize) return plan
      if (plan.isOpen) return { ...plan, fixedSize: size }
      throw new TypeError(`${nameOf(plan)} says itself where it ends, so it does not take a size`)
    case "prefixed": {
      const { says } = plan
      if ((says === "size" ? size : length) !== undefined) {
        throw new TypeError(`${nameOf(plan)} has its ${says} before it: nothing else can say that`)
      }
      return { ...plan, item: say(plan.item, { length, stride, of }), fixedSize: size }
    }
    case "sequence": {
      const item = of === undefined ? plan.item : say(plan.item, of)
      return { ...plan, item, each: item, length, fixedSize: size }
    }
    case "array": {
      const item = of === undefined ? plan.item : say(plan.item, of)
      return settleArray({ ...plan, item, stride: stride ?? item.fixedSize })
    }
  }
}

function settleBasic(plan: BasicPlan): BasicPlan {
  const { type, said } = plan
  const { size = type.size, value } = said
  if (type.size !== undefined && type.size !== size) {
    throw new RangeError(`The size of ${nameOf(plan)} is ${type.size}, not ${size}`)
  }
  if (value === undefined) return { ...plan, fixedSize: size }
  const fixedSize = size ?? sizeOfValue(type, value, "A fixed value")
  // An error now, if it cannot be written
  writeValue(type, new DataView(new ArrayBuffer(fixedSize)), value, "A fixed value")
  return { ...plan, fixedSize, expects: true }
}

function settleArray(plan: ArrayPlan): ArrayPlan {
  const { item, stride, said } = plan
  if (stride === undefined) return plan
  const least = item.fixedSize || 1
  if (sizeOf(stride, "stride", plan) < least) {
    throw new RangeError(`The stride of ${nameOf(plan)} must be at least ${least}, not ${stride}`)
  }
  const each = takesRest(item) ? say(item, { size: stride }) : item
  // As many as fill its place, if nothing says how many
  const count = said.length ?? (said.size === undefined ? undefined : said.size / stride)
  if (count === undefined) return { ...plan, each, length: undefined, fixedSize: undefined }
  const length = sizeOf(count, "length", plan)
  const fixedSize = length * stride
  if (said.size !== undefined && said.size !== fixedSize) {
    throw new RangeError(`${nameOf(plan)} is ${fixedSize} bytes, but its place is ${said.size}`)
  }
  return { ...plan, each, length, fixedSize }
}

/** Something that is to take `size` bytes, if it does not say itself how many it takes */
export function fit(plan: Plan, size: number): Plan {
  const isList = plan.kind === "sequence" || (plan.kind === "prefixed" && plan.says === "count")
  return takesRest(plan) || (isList && plan.fixedSize === undefined) ? say(plan, { size }) : plan
}

// ---------------------------------------------------------------------------------------------
// Declaring

const nothingSaid = () => ({ id: {}, said: {}, fixedSize: undefined, expects: false })

export function basicPlan(type: BasicType<any>): Plan {
  return settle({ ...nothingSaid(), kind: "basic", type })
}

export function arrayPlan(item: Plan): Plan {
  const { expects } = item
  const list = { length: undefined, stride: undefined, item, each: item }
  return settle({ ...nothingSaid(), ...list, kind: "array", expects })
}

export function sequencePlan(item: Plan, next: Hook | undefined): Plan {
  // That its items fill its place is something to expect too, if both say how long it is
  const list = { length: undefined, item, each: item, next }
  return { ...nothingSaid(), ...list, kind: "sequence", expects: true }
}

export function prefixedPlan(says: PrefixedPlan["says"], prefix: Plan, item: Plan): Plan {
  if (prefix.kind !== "basic" || prefix.fixedSize === undefined || prefix.expects) {
    throw new TypeError(`What is before something is its ${says}: a number, that is not fixed`)
  }
  const { kind, said } = contentOf(item)
  const isCounted = item.kind === "prefixed" && item.says === "count"
  const isList = kind === "array" || kind === "sequence"
  if (says === "count" && (!isList || isCounted || said.length !== undefined)) {
    throw new TypeError("Only a list that does not say its length can have its count before it")
  }
  const { expects } = item
  return { ...nothingSaid(), kind: "prefixed", says, prefix, item, expects }
}

/** What declares a struct */
export interface StructOptions {
  readonly fields: { readonly [name: string]: { readonly [TYPE]: { readonly plan: Plan } } }
  readonly size?: number | undefined
  readonly open?: boolean | undefined
  readonly layout?: Hook | undefined
  readonly finish?: Hook | undefined
}

export function structPlan({ fields, size, open, layout, finish }: StructOptions): StructPlan {
  const isOpen = open === true
  if ((isOpen && size !== undefined) || (!isOpen && (size ?? layout) === undefined)) {
    throw new TypeError(
      'Something must say where a struct ends: its "size", its "layout", or its place, if it is "open"',
    )
  }
  const id = {}
  const entries = Object.entries(fields).map(([name, type], index): Entry => {
    if (type?.[TYPE] === undefined) throw new TypeError(`The field ${name} has no type`)
    return { name, index, plan: asField(type[TYPE].plan, { name, struct: id }) }
  })
  const extents = entries.flatMap(({ plan: { said, fixedSize } }) => {
    if (said.at === undefined || fixedSize === undefined || said.optional === true) return []
    return { start: said.at, at: said.at, size: fixedSize, end: said.at + fixedSize }
  })
  const plan: StructPlan = {
    kind: "struct",
    id,
    said: {},
    entries,
    extents: extents.length === entries.length ? extents : undefined,
    fixedSize: size,
    isOpen,
    layout,
    finish,
    expects: finish !== undefined || entries.some((e) => e.plan.expects),
  }
  if (size !== undefined) sizeOf(size, "size", plan)
  for (const e of entries) checkField(e.plan, plan)
  return plan
}

/** What is after a prefix is called what the field is too */
const asField = (plan: Plan, field: NonNullable<Base["field"]>): Plan =>
  plan.kind === "prefixed"
    ? { ...plan, field, item: asField(plan.item, field) }
    : { ...plan, field }

function checkField(plan: Plan, struct: StructPlan): void {
  const { at, optional } = plan.said
  if (at === undefined) {
    if (struct.layout !== undefined) return
    throw new TypeError(
      `${nameOf(plan)} does not say where it is: it needs an "at", or its struct a layout that places it`,
    )
  }
  sizeOf(at, "offset", plan)
  if (takesRest(plan)) throwNoSize(plan)
  if (optional === true && (!struct.isOpen || plan.fixedSize === undefined)) {
    throw new TypeError(
      `${nameOf(plan)} is optional, so its struct must be open, and its size always the same; or have it placed`,
    )
  }
  const end = at + (plan.fixedSize ?? 0)
  if (struct.fixedSize !== undefined && struct.fixedSize < end) {
    throw new RangeError(`${nameOf(plan)} ends at ${end}, but its struct at ${struct.fixedSize}`)
  }
}

export function throwNoSize(plan: Plan): never {
  throw new TypeError(
    `${nameOf(plan)} does not say where it ends: give it a size, or have it placed with one`,
  )
}

// ---------------------------------------------------------------------------------------------
// Values of basic types

/** How many bytes a value of a type without a size takes */
export function sizeOfValue(type: BasicType<any>, value: unknown, what: string): number {
  return about(what, () => {
    if (type.sizeOf !== undefined) return type.sizeOf(value)
    throw new TypeError("Its type has no sizeOf function, so something must say its size")
  })
}

/** Write a value over all of `place`: whether its type can hold that is for the type to say */
export function writeValue(
  type: BasicType<any>,
  place: DataView,
  value: unknown,
  what: string,
): void {
  about(what, () => {
    if (type.set === undefined) throw new TypeError("It is of a type that cannot be written")
    type.set(place, 0, value, place.byteLength)
  })
}

/** Errors from a basic type say what it is of, which it does not know */
function about<T>(what: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    const Kind = [RangeError, TypeError].find((E) => error instanceof E)
    throw Kind ? new Kind(`${what}: ${(error as Error).message}`, { cause: error }) : error
  }
}
