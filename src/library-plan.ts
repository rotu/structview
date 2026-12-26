/**
 * @file What a type is, for the code: a plan, which is made when the type is declared, and holds
 *   everything that can be known, and is checked, without bytes. Finding where things are in some
 *   bytes is library-frame.ts.
 */

import { isWritable, sizeOfValue, writeValue } from "./library-values.ts"
import type { AnyType, BasicType } from "./library.ts"

/** The key of what a type is, in the type */
export const TYPE: unique symbol = Symbol("structview.type")

/**
 * @template D What the type is
 * @template P What was said of it
 */
export interface TypeInfo<D, P> {
  /** With what was said of it */
  readonly plan: Plan
  readonly params: Params
  /** The plan without what was said of it, to say something else of */
  readonly base: Plan
  /** For TypeScript alone: it is not there */
  readonly known: readonly [D, P]
}

/** What can be said of a type, by calling it, or as a field is placed */
export interface Params {
  readonly at?: number | undefined
  readonly optional?: boolean | undefined
  readonly value?: unknown
  readonly size?: number | undefined
  readonly length?: number | undefined
  readonly stride?: number | undefined
}

/**
 * Which type a plan is of, for errors, and for the views of it. `library` gives it a name: that it
 * has there, or else where it is used, such as `Packet.points`.
 */
export interface Identity {
  path: string | undefined
}

/** A type that has a value */
export interface BasicPlan {
  readonly kind: "basic"
  readonly type: BasicType
  /** Without one, its place gives it one */
  readonly fixedSize: number | undefined
  /** The value that it always holds, if something says */
  readonly fixed: unknown
}

/** A field of a struct */
export interface Entry {
  readonly name: string
  readonly index: number
  readonly plan: Plan
  /** Where it starts: `undefined` if the layout says */
  readonly at: number | undefined
  readonly optional: boolean
  /** Where it is, if that is the same in every struct */
  readonly extent: Extent | undefined
}

/** Where a value, a struct or a list is, from the start of what it is in */
export interface Extent {
  readonly at: number
  readonly size: number
  /** Where the field or item that it is starts: before `at`, if it has a prefix */
  readonly start: number
  readonly end: number
}

type Hook = (...args: any[]) => unknown

export interface StructPlan {
  readonly kind: "struct"
  readonly id: Identity
  readonly entries: readonly Entry[]
  /** Its size, if it is always that */
  readonly fixedSize: number | undefined
  /** Where each field is, if that is the same in every struct */
  readonly extents: readonly Extent[] | undefined
  /** Whether it ends where its place does, whatever its fields take of that */
  readonly isOpen: boolean
  /** Places the fields without an `at`, and says where the struct ends, if nothing else does */
  readonly layout: Hook | undefined
  /** Gives what fields should hold, from a view of the struct and its bytes */
  readonly finish: Hook | undefined
  /** Whether something in it should have some value */
  readonly expects: boolean
}

/** Items at equal distances, so that where each one is follows from its index */
export interface ArrayPlan {
  readonly kind: "array"
  readonly id: Identity
  readonly item: Plan
  /** Without one, they fill the array's place */
  readonly length: number | undefined
  /** Bytes from the start of one item to the start of the next */
  readonly stride: number | undefined
  readonly fixedSize: number | undefined
  readonly expects: boolean
}

/**
 * Items one after another, each of its own size, so that finding one is going through those before:
 * see library-step.ts
 */
export interface SequencePlan {
  readonly kind: "sequence"
  readonly id: Identity
  readonly item: Plan
  /** Without one, and without `next`, they fill the sequence's place */
  readonly length: number | undefined
  /** Says where the item after another starts, or that there is none */
  readonly next: Hook | undefined
  readonly fixedSize: number | undefined
  readonly expects: boolean
}

/** Something after its size, or a list after its count. In its place is that: the number is not. */
export interface PrefixedPlan {
  readonly kind: "prefixed"
  /** What the prefix says of the item: its size in bytes, or how many items are in it */
  readonly says: "size" | "count"
  readonly prefix: BasicPlan
  readonly item: Plan
  readonly fixedSize: undefined
  readonly expects: boolean
}

export type ListPlan = ArrayPlan | SequencePlan
export type Plan = BasicPlan | StructPlan | ListPlan | PrefixedPlan
/** What there is a view of */
export type ViewedPlan = StructPlan | ListPlan

/** What a layout says of an array or a sequence */
export interface ListOptions {
  readonly length?: number | undefined
  /** For an array */
  readonly stride?: number | undefined
  /** If the items are arrays or sequences, the same of each of those */
  readonly of?: ListOptions | undefined
}

/** What a type is called in errors */
export function nameOf(plan: Plan): string {
  if (plan.kind === "prefixed") return nameOf(plan.item)
  if (plan.kind === "basic") return "a value"
  return plan.id.path ?? `${plan.kind === "array" ? "an" : "a"} ${plan.kind}`
}
/** What a field is called in errors */
export const fieldName = ({ id }: StructPlan, { name }: Entry): string =>
  id.path === undefined ? name : `${id.path}.${name}`

/** Name everything in a type that has no name, after where it is */
export function nameInner(plan: Plan): void {
  if (plan.kind === "basic") return
  if (plan.kind === "prefixed") return nameInner(plan.item)
  const inner: [Plan, string][] =
    plan.kind === "struct"
      ? plan.entries.map((e) => [e.plan, fieldName(plan, e)])
      : [[plan.item, `${nameOf(plan)}[]`]]
  for (const [each, path] of inner) {
    const seen = contentOf(each)
    if (seen.kind === "basic" || seen.id.path !== undefined) continue
    seen.id.path = path
    nameInner(seen)
  }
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
  if (plan.kind === "array") return plan.length === undefined
  return (plan.length ?? plan.next) === undefined
}

/** Whether all of a type can be written: whether each basic type in it can, or is fixed */
export function canWrite(plan: Plan): boolean {
  if (plan.kind === "basic") return plan.fixed !== undefined || isWritable(plan.type)
  if (plan.kind === "struct") return plan.entries.every((e) => canWrite(e.plan))
  return canWrite(plan.item)
}

/** @throws {TypeError} If nothing gives an array its stride: it, or one in it */
export function checkArrays(plan: Plan): void {
  if (plan.kind === "basic" || plan.kind === "struct") return
  if (plan.kind === "array" && plan.stride === undefined) {
    throw new TypeError(
      `${nameOf(plan)} is an array of items without a size, so something must say its stride`,
    )
  }
  checkArrays(plan.item)
}

export function expectsSomething(plan: Plan): boolean {
  return plan.kind === "basic" ? plan.fixed !== undefined : plan.expects
}

export function sizeOf(value: unknown, what: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && 0 <= value) return value
  const given = typeof value === "string" ? JSON.stringify(value) : String(value)
  throw new RangeError(`${what} is ${given}, which is not a non-negative integer`)
}

// ---------------------------------------------------------------------------------------------
// Declaring

export function basicPlan(type: BasicType): BasicPlan {
  if (typeof type.get !== "function") throw new TypeError("A basic type must have a get function")
  const { size } = type
  if (size !== undefined) sizeOf(size, "The size of a basic type")
  return { kind: "basic", type, fixedSize: size, fixed: undefined }
}

export function arrayPlan(
  item: Plan,
  { length, stride: given }: ListOptions = {},
  id: Identity = { path: undefined },
): ArrayPlan {
  const stride = given ?? item.fixedSize
  const plan: ArrayPlan = {
    kind: "array",
    id,
    item,
    length,
    stride,
    fixedSize: length === undefined || stride === undefined ? undefined : length * stride,
    expects: expectsSomething(item),
  }
  if (length !== undefined) sizeOf(length, `The length of ${nameOf(plan)}`)
  const least = item.fixedSize || 1
  if (stride !== undefined && sizeOf(stride, `The stride of ${nameOf(plan)}`) < least) {
    throw new RangeError(`The stride of ${nameOf(plan)} must be at least ${least}, not ${stride}`)
  }
  return plan
}

export function sequencePlan(
  item: Plan,
  next: Hook | undefined,
  { length }: ListOptions = {},
  fixedSize?: number,
  id: Identity = { path: undefined },
): SequencePlan {
  // That its items fill its place is something to expect too, if both say how long it is
  const expects = true
  const plan: SequencePlan = { kind: "sequence", id, item, length, next, fixedSize, expects }
  if (length !== undefined) sizeOf(length, `The length of ${nameOf(plan)}`)
  return plan
}

/** Check what a list is declared to be of */
export function checkItem(kind: ListPlan["kind"], item: Plan): Plan {
  if (item.fixedSize === 0) throw new TypeError("The items of a list must take some bytes")
  if (kind === "array" && item.kind === "basic" && takesRest(item)) {
    throw new TypeError("The items of an array must have a size")
  }
  if (kind === "sequence" && takesRest(item)) {
    throw new TypeError("The items of a sequence must say where they end")
  }
  return item
}

export function prefixedPlan(says: PrefixedPlan["says"], prefix: Plan, item: Plan): PrefixedPlan {
  if (prefix.kind !== "basic" || prefix.fixedSize === undefined || prefix.fixed !== undefined) {
    throw new TypeError(`What is before something is its ${says}: a number, that is not fixed`)
  }
  if (says === "count") {
    const list = item.kind === "prefixed" && item.says === "size" ? contentOf(item) : item
    if (list.kind !== "array" && list.kind !== "sequence") {
      throw new TypeError("Only an array or a sequence can have its count before it")
    }
    if (list.length !== undefined) {
      throw new TypeError(`${nameOf(list)} says how many items it has, so it takes no count`)
    }
  }
  return {
    kind: "prefixed",
    says,
    prefix,
    item: ownLists(item),
    fixedSize: undefined,
    expects: expectsSomething(item),
  }
}

/** What declares a struct */
export interface StructOptions {
  readonly fields: { readonly [name: string]: AnyType }
  readonly size?: number | undefined
  readonly open?: boolean | undefined
  readonly layout?: Hook | undefined
  readonly finish?: Hook | undefined
}

export function structPlan({ fields, size, open, layout, finish }: StructOptions): StructPlan {
  if (size !== undefined) sizeOf(size, "The size of a struct")
  const isOpen = open === true
  if (size !== undefined && isOpen) {
    throw new TypeError("An open struct ends where its place does: say its size there")
  }
  if (size === undefined && !isOpen && layout === undefined) {
    throw new TypeError(
      "Something must say where a struct ends: its size, its layout, or its place, if it is open",
    )
  }
  const entries = Object.entries(fields).map(([name, type], index): Entry => {
    if (type?.[TYPE] === undefined) throw new TypeError(`The field ${name} has no type`)
    const { plan, params } = type[TYPE]
    const { at, optional = false } = params
    const entry: Entry = {
      name,
      index,
      plan: ownLists(plan),
      at,
      optional,
      extent: optional ? undefined : extentOf(at, plan.fixedSize),
    }
    checkEntry(entry, { size, isOpen, layout })
    return entry
  })
  const extents = entries.flatMap(({ extent }) => extent ?? [])
  return {
    kind: "struct",
    id: { path: undefined },
    entries,
    extents: extents.length === entries.length ? extents : undefined,
    fixedSize: size,
    isOpen,
    layout,
    finish,
    expects: finish !== undefined || entries.some((e) => expectsSomething(e.plan)),
  }
}

function extentOf(at: number | undefined, size: number | undefined): Extent | undefined {
  if (at === undefined || size === undefined) return undefined
  return { at, size, start: at, end: at + size }
}

function checkEntry(
  { name, plan, at, optional }: Entry,
  {
    size: end,
    isOpen,
    layout,
  }: { size: number | undefined; isOpen: boolean; layout: Hook | undefined },
): void {
  // JavaScript puts such keys before the others, whatever order they were written in
  if (/^\d+$/.test(name)) throw new TypeError(`The name of the field ${name} is a number`)
  if (at === undefined) {
    if (layout !== undefined) return
    throw new TypeError(
      `${name} does not say where it is: it needs an "at", or its struct a layout that places it`,
    )
  }
  sizeOf(at, `The offset of ${name}`)
  checkArrays(plan)
  if (takesRest(plan)) {
    throw new TypeError(`${name} does not say where it ends: give it a size, or have it placed`)
  }
  const { fixedSize } = plan
  if (optional && !isOpen) {
    throw new TypeError(
      `${name} is optional, so its "at" is for the layout to give: only an open struct can end before it`,
    )
  }
  if (optional && fixedSize === undefined) {
    throw new TypeError(
      `${name} is optional, and has no fixed size to tell if it is there: have it placed`,
    )
  }
  if (end !== undefined && fixedSize !== undefined && end < at + fixedSize) {
    throw new RangeError(`${name} ends at ${at + fixedSize}, but its struct at ${end}`)
  }
}

/** Lists have an identity for each place they are used in, so that errors can say which */
function ownLists(plan: Plan): Plan {
  if (plan.kind === "basic" || plan.kind === "struct") return plan
  const item = ownLists(plan.item)
  return plan.kind === "prefixed" ? { ...plan, item } : { ...plan, item, id: { path: undefined } }
}

/** What each kind of type takes when it is called, besides what is for a field: its place */
const TAKES = {
  basic: ["value", "size"],
  struct: ["size"],
  array: ["length", "stride", "size"],
  sequence: ["length", "size"],
  prefixed: [],
} as const satisfies { [K in Plan["kind"]]: readonly (keyof Params)[] }

/** The plan of a type that more is said of */
export function withParams(base: Plan, params: Params): Plan {
  const takes: readonly string[] = TAKES[base.kind]
  let isSame = true
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || name === "at" || name === "optional") continue
    if (!takes.includes(name)) throw new TypeError(`${nameOf(base)} does not take ${name}`)
    isSame = false
  }
  if (isSame) return base
  const { size, length, stride, value } = params
  if (size !== undefined) {
    sizeOf(size, `The size of ${nameOf(base)}`)
    if (base.fixedSize !== undefined && base.fixedSize !== size) {
      throw new RangeError(`The size of ${nameOf(base)} is ${base.fixedSize}, not ${size}`)
    }
  }
  if (base.kind === "struct") {
    if (!base.isOpen && base.fixedSize === undefined) {
      throw new TypeError(`${nameOf(base)} says itself where it ends, so it does not take a size`)
    }
    return { ...base, fixedSize: size }
  }
  if (base.kind === "sequence") return sequencePlan(base.item, base.next, { length }, size)
  if (base.kind === "array") {
    const plan = arrayPlan(base.item, { length, stride })
    return size === undefined ? plan : filling(plan, size)
  }
  if (base.kind === "prefixed" || value === undefined) return { ...base, fixedSize: size } as Plan
  const fixedSize = base.fixedSize ?? size ?? sizeOfValue(base.type, value, "A fixed value")
  // An error now, if it cannot be written
  writeValue(base.type, new DataView(new ArrayBuffer(fixedSize)), value, "A fixed value")
  return { ...base, fixedSize, fixed: value }
}

/** An array of as many items as fill its place */
export function filling(plan: ArrayPlan, size: number): ArrayPlan {
  checkArrays(plan)
  const { length: given, stride } = plan
  const length = sizeOf(size / stride!, `The length of ${nameOf(plan)}`)
  if (given !== undefined && given !== length) {
    throw new RangeError(`${nameOf(plan)} is ${given * stride!} bytes, but its place is ${size}`)
  }
  return { ...plan, length, fixedSize: size }
}

/** The plan of an array or a sequence with what a layout says of it; of any other type, as it is */
export function arranged<P extends Plan>(plan: P, options: ListOptions): P
export function arranged(plan: Plan, options: ListOptions): Plan {
  const { length, stride, of } = options
  if (plan.kind === "prefixed") {
    if (plan.says === "count" && length !== undefined) {
      throw new TypeError(`${nameOf(plan)} has its count before it, so it does not take a length`)
    }
    return { ...plan, item: arranged(plan.item, options) }
  }
  if (plan.kind !== "array" && plan.kind !== "sequence") return plan
  if ((length ?? stride ?? of) === undefined) return plan
  const item = of === undefined ? plan.item : arranged(plan.item, of)
  const count = length ?? plan.length
  return plan.kind === "sequence"
    ? sequencePlan(item, plan.next, { length: count }, plan.fixedSize, plan.id)
    : arrayPlan(item, { length: count, stride: stride ?? plan.stride }, plan.id)
}
