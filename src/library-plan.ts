/**
 * @file What a type, and a field, is when a program runs. A type is a plan. A field has one too,
 *   and maybe a place. `say` gives a plan of which more is said: how large something is, or what it
 *   should hold.
 */

import type { BasicType } from "./library.ts"

/** What a field has; and a type, which can be a field that says no more */
export const FIELD: unique symbol = Symbol("structview.field")
/** What a type has, and a field does not */
export const TYPE: unique symbol = Symbol("structview.type")

/**
 * @template D What its type is
 * @template P What it says as a field: `at`, `optional`, `value`
 */
export interface FieldInfo<D, P> {
  readonly plan: Plan
  /** Where it starts in its struct. Without one, the layout says. */
  readonly at?: number | undefined
  readonly optional?: boolean | undefined
  /** What it belongs with, if it is a number or what that says the size or the count of */
  readonly pair?: Pair | undefined
  /** For TypeScript alone: it is not there */
  readonly known?: readonly [D, P]
}

/** Two fields of which one says how large the other is */
export interface Pair {
  /** What the number is: `end` is a size that is counted from the start of the struct */
  readonly says: "size" | "count" | "end"
  readonly number: FieldInfo<unknown, unknown>
  readonly content: FieldInfo<unknown, unknown>
}

/** What can be said of a type. Each kind takes some of it: see `TAKES`. */
export interface Params {
  readonly value?: unknown
  readonly size?: number | undefined
  readonly length?: number | undefined
  readonly stride?: number | undefined
  /** The same of each item, if those are lists */
  readonly of?: Params | undefined
}
/** What can be said of a field */
export type FieldParams = Params & Pick<FieldInfo<unknown, unknown>, "at" | "optional">
const TAKES: { readonly [K in Plan["kind"]]: readonly string[] } = {
  basic: ["size", "value"],
  struct: ["size"],
  array: ["size", "length", "stride", "of"],
  sequence: ["size", "length", "of"],
  prefixed: ["size", "length", "stride", "of"],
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
  /** Whether a field without an `at` starts where the one before it ends, as the struct does */
  readonly isRow: boolean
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
export interface Entry extends FieldInfo<unknown, unknown> {
  readonly name: string
  readonly index: number
  /** Which field says its size or its count, if one does */
  readonly number: number | undefined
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
  const { kind, id: content } = contentOf(plan)
  const name = id.name ?? content.name
  return name ?? (kind === "basic" ? "a value" : kind === "array" ? "an array" : `a ${kind}`)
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

/**
 * The plan of the same type with more said of it
 *
 * @throws {TypeError} If it does not take that, or something else is said already
 */
export function say(plan: Plan, more: Params): Plan {
  const old = plan.said
  let isNews = false
  for (const key in more) {
    const value = more[key as keyof Params]
    if (value === undefined) continue
    if (!TAKES[plan.kind].includes(key)) {
      throw new TypeError(`${nameOf(plan)} does not take ${key}`)
    }
    const before = old[key as keyof Params]
    if (before !== undefined && before !== value && key !== "of") {
      throw new TypeError(`The ${key} of ${nameOf(plan)} is something else already`)
    }
    isNews = true
  }
  if (!isNews) return plan
  // By name, since layouts do this each time they place a field: a spread is several times slower
  const said: Params = {
    value: more.value === undefined ? old.value : more.value,
    size: more.size ?? old.size,
    length: more.length ?? old.length,
    stride: more.stride ?? old.stride,
    of: more.of ?? old.of,
  }
  return settle({ ...plan, said })
}

/** @param more What a field says beside its type */
export function fieldOf(plan: Plan, more: FieldParams): FieldInfo<unknown, unknown> {
  const { at, optional } = more
  return {
    plan: say(plan, { ...more, at: undefined, optional: undefined } as Params),
    at,
    optional,
  }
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
  if (prefix.kind !== "basic" || prefix.fixedSize === undefined) {
    throw new TypeError(
      `What is before something is its ${says}: a number, of a size that is always the same`,
    )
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

/** Fields, by name: each a type, or a field */
export interface FieldsInfo {
  readonly [name: string]: { readonly [FIELD]: FieldInfo<unknown, unknown> }
}
/** What declares a struct */
export interface StructOptions {
  readonly fields: FieldsInfo
  readonly size?: number | undefined
  readonly open?: boolean | undefined
  readonly layout?: Hook | undefined
  readonly finish?: Hook | undefined
}

/** @param places For fields in order: where each one is, if that is always the same */
export function structPlan(
  { fields, size, open, layout, finish }: StructOptions,
  places?: readonly (number | undefined)[],
): StructPlan {
  const isOpen = open === true
  const isRow = places !== undefined && size === undefined
  if (!isRow && ((isOpen && size !== undefined) || (!isOpen && (size ?? layout) === undefined))) {
    throw new TypeError(
      'Something must say where a struct ends: its "size", its "layout", or its place, if it is "open"',
    )
  }
  const id = {}
  const names = Object.keys(fields)
  const infos = names.map((name) => infoOf(name, fields[name]))
  const entries = infos.map((info, index): Entry => {
    const { plan, optional, pair } = info
    const at = places === undefined ? info.at : places[index]
    const name = names[index]!
    if (pair !== undefined && places === undefined) {
      throw new TypeError(
        `${name} belongs with another field, in a struct that is given a function`,
      )
    }
    const number = pair?.content === info ? infos.indexOf(pair.number) : undefined
    return { name, index, at, optional, pair, number, plan: asField(plan, { name, struct: id }) }
  })
  const extents = entries.flatMap(({ at, optional, plan: { fixedSize } }) => {
    if (at === undefined || fixedSize === undefined || optional === true) return []
    return { start: at, at, size: fixedSize, end: at + fixedSize }
  })
  const plan: StructPlan = {
    kind: "struct",
    id,
    said: {},
    entries,
    extents: extents.length === entries.length ? extents : undefined,
    fixedSize: size,
    isOpen,
    isRow,
    layout,
    finish,
    expects: finish !== undefined || entries.some((e) => e.plan.expects),
  }
  if (size !== undefined) sizeOf(size, "size", plan)
  for (const e of entries) checkField(e, plan)
  return plan
}

function infoOf(name: string, field: FieldsInfo[string] | undefined): FieldInfo<unknown, unknown> {
  if (field?.[FIELD] === undefined) throw new TypeError(`The field ${name} has no type`)
  return field[FIELD]
}

interface Row {
  /** Where each field is, if that is always the same */
  readonly places: readonly (number | undefined)[]
  /** Where the last one ends, if that is */
  readonly size: number | undefined
}

/** Where fields are that each start where the one before them ends, unless they have an `at` */
function inOrder(fields: FieldsInfo): Row {
  let size: number | undefined = 0
  const places = Object.entries(fields).map(([name, field]) => {
    // JavaScript puts these first, wherever they are written
    if (/^(0|[1-9]\d*)$/.test(name))
      throw new TypeError(`${name} is a number, so its order is lost`)
    const info = infoOf(name, field)
    // What another field says the size of is not placed before that is read
    const at = info.pair?.content === info ? undefined : (info.at ?? size)
    const { fixedSize } = info.plan
    size = at === undefined || fixedSize === undefined ? undefined : at + fixedSize
    return at
  })
  return { places, size }
}

/** Fields one after another, and where the last one ends */
export function packedFields(fields: FieldsInfo): {
  readonly size: number | undefined
  readonly fields: FieldsInfo
} {
  const { places, size } = inOrder(fields)
  const placed = Object.entries(fields).map(([name, field], i) => {
    const info = infoOf(name, field)
    if (info.plan.fixedSize === undefined || info.pair !== undefined) {
      throw new TypeError(
        `The size of ${name} is not always the same, so what is after it has no fixed place`,
      )
    }
    return [name, { [FIELD]: { ...info, at: places[i] } }] as const
  })
  return { size, fields: Object.fromEntries(placed) }
}

/** A struct whose fields are one after another */
export function rowPlan(
  { fields, ...others }: StructOptions,
  finish: Hook | undefined,
): StructPlan {
  const [other] = Object.keys(others)
  if (other !== undefined) {
    throw new TypeError(`A struct whose fields are in order does not take ${other}`)
  }
  const names = Object.keys(fields)
  const infos = names.map((name) => infoOf(name, fields[name]))
  for (const [i, { pair }] of infos.entries()) {
    if (pair === undefined) continue
    const [number, content] = [infos.indexOf(pair.number), infos.indexOf(pair.content)]
    if (number < 0 || content < 0) {
      throw new TypeError(`${names[i]} is one of two fields that belong together: use both`)
    }
    if (i !== number && i !== content) throw new TypeError(`${names[i]} is another field too`)
    if (content < number) {
      throw new TypeError(`${names[content]} must be after ${names[number]}, which is read first`)
    }
  }
  const { size, places } = inOrder(fields)
  return structPlan({ fields, size, finish }, places)
}

/** Two fields that belong together: a number, and what it says the size or the count of */
export function pairOf(says: Pair["says"], number: Plan, content: Plan): Pair {
  // It checks that they can be
  prefixedPlan(says === "count" ? says : "size", number, content)
  const pair: { -readonly [K in keyof Pair]: Pair[K] } = {
    says,
    number: { plan: number },
    content: { plan: content },
  }
  pair.number = { plan: number, pair }
  pair.content = { plan: content, pair }
  return pair
}

/** A struct of one thing alone, whose name is empty, so that errors say no more than its own does */
export function structOf(plan: Plan): StructPlan {
  return {
    ...nothingSaid(),
    kind: "struct",
    id: plan.id,
    entries: [{ name: "", index: 0, number: undefined, plan }],
    extents: undefined,
    isOpen: false,
    isRow: true,
    layout: undefined,
    finish: undefined,
    expects: plan.expects,
  }
}

/** Name a type, and what is after its size or its count. Basic types there can be anyone's. */
export function nameType(plan: Plan, name: string): void {
  plan.id.name ??= name
  const content = contentOf(plan)
  if (content.kind !== "basic") content.id.name ??= name
}

/** What is after a prefix is called what the field is too */
const asField = (plan: Plan, field: NonNullable<Base["field"]>): Plan =>
  plan.kind === "prefixed"
    ? { ...plan, field, item: asField(plan.item, field) }
    : { ...plan, field }

function checkField({ plan, at, optional, number }: Entry, struct: StructPlan): void {
  if (at === undefined) {
    if (struct.layout !== undefined) return
    if (struct.isRow) {
      if (takesRest(plan) && number === undefined) throwNoSize(plan)
      if (optional !== true) return
      throw new TypeError(`${nameOf(plan)} is optional, so a layout must say whether it is there`)
    }
    throw new TypeError(
      `${nameOf(plan)} does not say where it is: use "at", or have a layout place it`,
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
