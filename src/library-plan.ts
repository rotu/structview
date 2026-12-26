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
  /** Where it starts in its struct. Without one, where the field before it ends. */
  readonly at?: number | undefined
  readonly optional?: boolean | undefined
  /** What other fields say of it: its place, or how large something is */
  readonly links?: readonly Link[] | undefined
  /** What its size is a multiple of, when a field that says it is written */
  readonly align?: number | undefined
  /** What stands for the struct that it was made for, and is only for: a type's `at` gives none */
  readonly owner?: object | undefined
  /** Whether it stands for the size of that struct */
  readonly isSpace?: boolean | undefined
  /** Gives its type, in place of `plan`, from the fields before it */
  readonly choose?: Hook | undefined
  /** For TypeScript alone: it is not there */
  readonly known?: readonly [D, P]
}

/** An option of a field that is another field, whose number it is */
export interface Link {
  readonly says: "at" | "to" | "size" | "length"
  readonly number: FieldInfo<unknown, unknown>
  /** What it is said of: 0 for the field, 1 for each of its items, 2 for each of theirs */
  readonly depth: number
}

/** What can be said of a type. Each kind takes some of it: see `TAKES`. */
export interface Params {
  readonly value?: unknown
  readonly size?: number | undefined
  readonly length?: number | undefined
  readonly stride?: number | undefined
  /** Of an item of an array, what its stride is a multiple of */
  readonly align?: number | undefined
  /** The same of each item, if those are lists */
  readonly of?: Params | undefined
}
/** What can be said of a field */
export interface FieldParams
  extends Params, Pick<FieldInfo<unknown, unknown>, "at" | "align" | "optional"> {
  /** Where it ends, which only another field says */
  readonly to?: unknown
}
const TAKES: { readonly [K in Plan["kind"]]: readonly string[] } = {
  basic: ["size", "value"],
  struct: ["size"],
  array: ["size", "length", "stride", "of"],
  sequence: ["size", "length", "of"],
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
  /** Whether an item is the last */
  readonly until: Until | undefined
}
export type ListPlan = ArrayPlan | SequencePlan
/** What there is a view of */
export type ViewedPlan = StructPlan | ListPlan
export type Plan = BasicPlan | ViewedPlan

/** Given where the list is, and the item in it */
export type Until = (list: never, item: never) => boolean
type Hook = (...args: any[]) => unknown

/** A field of a struct */
export interface Entry extends Omit<FieldInfo<unknown, unknown>, "links"> {
  readonly name: string
  readonly index: number
  /** What it was declared as, which others mean it by */
  readonly info: FieldInfo<unknown, unknown>
  /** What other fields say of it, or of its items: where it is comes first */
  readonly links: readonly EntryLink[]
}
export interface EntryLink extends Pick<Link, "says" | "depth"> {
  /** The index of the field that says it: `undefined` for the size of the struct */
  readonly number: number | undefined
}
/** Where something is, from the start of what it is in */
export interface Extent {
  readonly at: number
  readonly size: number
  readonly end: number
}

/** What something is called in errors. It is not worth working out before there is one. */
export function nameOf(plan: Plan): string {
  const { field, id, kind } = plan
  if (field !== undefined) {
    return field.struct.name === undefined ? field.name : `${field.struct.name}.${field.name}`
  }
  return id.name ?? (kind === "basic" ? "a value" : kind === "array" ? "an array" : `a ${kind}`)
}

/** Whether something ends where its place does, so that something must say how large that is */
export function takesRest(plan: Plan): boolean {
  if (plan.fixedSize !== undefined) return false
  if (plan.kind === "basic") return true
  if (plan.kind === "struct") return plan.isOpen
  return plan.length === undefined && !(plan.kind === "sequence" && plan.until !== undefined)
}

/** The items of a list, or of those in them */
export function itemPlan(plan: Plan, depth: number): Plan {
  return depth === 0 ? plan : itemPlan((plan as ListPlan).item, depth - 1)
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
  const said = merge(old, more)
  return settle({ ...plan, said })
}

/**
 * By name, since this is done each time that another field says a size: a spread is several times
 * slower
 */
const merge = (old: Params, more: Params): Params => ({
  value: more.value === undefined ? old.value : more.value,
  size: more.size ?? old.size,
  length: more.length ?? old.length,
  stride: more.stride ?? old.stride,
  align: more.align ?? old.align,
  of: more.of && old.of ? merge(old.of, more.of) : (more.of ?? old.of),
})

/** @param more What a field says beside its type */
export function fieldOf(
  { plan, choose, owner }: FieldInfo<unknown, unknown>,
  { at, to, align, optional, ...more }: FieldParams,
): FieldInfo<unknown, unknown> {
  const links: Link[] = []
  /** Whatever is another field is a link, and `undefined` in what is given back */
  const unlink = (says: Link["says"], value: unknown, depth: number): number | undefined => {
    if (typeof value !== "object" && typeof value !== "function") return value as number | undefined
    const type = value as FieldsInfo[string] & { readonly [TYPE]?: unknown }
    if (type?.[FIELD] === undefined || TYPE in type) {
      throw new TypeError(`The ${says} of ${nameOf(plan)} is a number, or a field that holds one`)
    }
    const number = type[FIELD]
    if (number.choose === undefined && number.plan.kind !== "basic") {
      throw new TypeError(`The ${says} of ${nameOf(plan)} is a field that does not hold a number`)
    }
    if (number.owner === undefined || number.owner !== owner) {
      throw new TypeError(
        `The ${says} of ${nameOf(plan)} is a field that was not made by the "e" of the same struct`,
      )
    }
    links.push({ says, number, depth })
    return undefined
  }
  const unlinkAll = ({ size, length, of, ...others }: Params, depth: number): Params => ({
    ...others,
    size: unlink("size", size, depth),
    length: unlink("length", length, depth),
    of: of && unlinkAll(of, depth + 1),
  })
  // First, since where it ends says its size only once that is known
  const place = unlink("at", at, 0)
  if (unlink("to", to, 0) !== undefined) throw new TypeError("Where a field ends is another field")
  const said = say(plan, unlinkAll(more, 0))
  // It is known now whether it can take each, but for one whose type is not known
  if (choose === undefined) for (const link of links) checkLink(said, link)
  if (links.filter(({ says, depth }) => depth === 0 && (says === "size" || says === "to"))[1]) {
    throw new TypeError(`${nameOf(plan)} takes a size or where it ends, and not both`)
  }
  if (align !== undefined) {
    if (!links.some(({ says, depth }) => depth === 0 && (says === "size" || says === "to"))) {
      throw new TypeError(`An align is for a size that another field says`)
    }
    if (sizeOf(align, "align", plan) === 0) throw new RangeError("Nothing is a multiple of 0")
  }
  return {
    plan: said,
    choose,
    owner,
    at: place,
    optional,
    align,
    links: links.length > 0 ? links : undefined,
  }
}

function checkLink(plan: Plan, { says, depth }: Link): void {
  const what = itemPlan(plan, depth)
  // What takes it takes 0
  if (says === "length") say(what, { length: 0 })
  else if (what.said.size !== undefined) {
    throw new TypeError(`The size of ${nameOf(what)} is something else already`)
  } else if (depth > 0 && what.kind !== "basic") {
    throw new TypeError(
      "Of the items of a list, a field can say the length, or the size of a value",
    )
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
    case "sequence": {
      const item = of === undefined ? plan.item : say(plan.item, of)
      return { ...plan, item, each: item, length, fixedSize: size }
    }
    case "array": {
      const align = of?.align ?? 1
      const item = of === undefined ? plan.item : say(plan.item, { ...of, align: undefined })
      const { fixedSize } = item
      const least = fixedSize === undefined ? undefined : roundUp(fixedSize, align)
      return settleArray({ ...plan, item, stride: stride ?? least })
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
  // One with nothing in it needs no stride, such as rows whose length is 0 too
  if (!stride && (said.length ?? said.size) === 0 && !said.size) {
    return { ...plan, length: 0, stride: 1, fixedSize: 0 }
  }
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

export const roundUp = (n: number, multiple: number): number => Math.ceil(n / multiple) * multiple

/** Something that is to take `size` bytes, if it does not say itself how many it takes */
export function fit(plan: Plan, size: number): Plan {
  const isOpen = takesRest(plan) || (plan.kind === "sequence" && plan.fixedSize === undefined)
  return isOpen ? say(plan, { size }) : plan
}

// ---------------------------------------------------------------------------------------------
// Declaring

/** What a field has that is not there: no bytes, and no value */
export const NONE: BasicType<undefined> = {
  size: 0,
  get: () => undefined,
  set(_dataView, _offset, value) {
    if (value !== undefined) throw new RangeError("It is not in this struct")
  },
}
export const isNone = (plan: Plan): boolean => plan.kind === "basic" && plan.type === NONE

const nothingSaid = () => ({ id: {}, said: {}, fixedSize: undefined, expects: false })

export function basicPlan(type: BasicType<any>): Plan {
  return settle({ ...nothingSaid(), kind: "basic", type })
}

export function arrayPlan(item: Plan): Plan {
  const { expects } = item
  const list = { length: undefined, stride: undefined, item, each: item }
  return settle({ ...nothingSaid(), ...list, kind: "array", expects })
}

export function sequencePlan(item: Plan, until: Until | undefined): Plan {
  // That its items fill its place is something to expect too, if both say how long it is
  const list = { length: undefined, item, each: item, until }
  return { ...nothingSaid(), ...list, kind: "sequence", expects: true }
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
  readonly finish?: Hook | undefined
}

/** @param owner For one that is given a function: what its fields were made for */
export function structPlan(
  { fields, size, open, finish }: StructOptions,
  owner?: object,
): StructPlan {
  const isOpen = open === true
  if (isOpen && size !== undefined) throw new TypeError("A struct with a size is not open")
  const id = {}
  const names = Object.keys(fields)
  const infos = names.map((name) => infoOf(name, fields[name]))
  for (const [i, info] of infos.entries()) {
    if (info.owner === undefined) continue
    if (info.owner !== owner || info.isSpace === true) {
      throw new TypeError(`${names[i]} is a field that was made for another struct`)
    }
    if (infos.indexOf(info) !== i) {
      throw new TypeError(`${names[i]} is the same field as ${names[infos.indexOf(info)]}`)
    }
  }
  /** Where the last field ends, if that is always the same */
  let last: number | undefined = 0
  const entries = infos.map((info, index): Entry => {
    const { optional, choose, align } = info
    const name = names[index]!
    // JavaScript puts these first, wherever they are written
    if (info.at === undefined && /^(0|[1-9]\d*)$/.test(name)) {
      throw new TypeError(`${name} is a number, so its order is lost`)
    }
    // What depends on another field is not placed before that is read
    const isFree = choose !== undefined || info.links !== undefined
    const at: number | undefined = isFree ? undefined : (info.at ?? last)
    const { fixedSize } = info.plan
    const isKnown = at !== undefined && fixedSize !== undefined && optional !== true
    last = isKnown ? at + fixedSize : undefined
    const plan = asField(info.plan, { name, struct: id })
    const links = linksIn(infos, names, index)
    if (!isOpen && size === undefined && links.some(({ number }) => number === undefined)) {
      throw new TypeError(`${name} depends on the size of its struct, which must be open`)
    }
    return { name, index, at, optional, choose, align, info, plan, links }
  })
  const extents = entries.flatMap(({ at, optional, plan: { fixedSize } }) => {
    if (at === undefined || fixedSize === undefined || optional === true) return []
    return { at, size: fixedSize, end: at + fixedSize }
  })
  const plan: StructPlan = {
    kind: "struct",
    id,
    said: {},
    entries,
    extents: extents.length === entries.length ? extents : undefined,
    fixedSize: isOpen ? undefined : (size ?? last),
    isOpen,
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

/** The links of a field, which must be to fields before it */
function linksIn(
  infos: readonly FieldInfo<unknown, unknown>[],
  names: readonly string[],
  index: number,
): readonly EntryLink[] {
  return (infos[index]!.links ?? []).map(({ says, number, depth }): EntryLink => {
    if (number.isSpace === true) return { says, number: undefined, depth }
    const from = infos.indexOf(number)
    if (from < 0)
      throw new TypeError(`The ${says} of ${names[index]} is a field that is not in its struct`)
    if (index < from) {
      throw new TypeError(`${names[index]} must be after ${names[from]}, which is read first`)
    }
    return { says, number: from, depth }
  })
}

/** Stands for the size of a struct, where a field of it can */
export const spaceInfo = (owner: object): FieldInfo<number, {}> => ({
  plan: basicPlan(NONE),
  owner,
  isSpace: true,
})

/** A field whose type the fields before it say */
export const chosenInfo = (choose: Hook, owner: object): FieldInfo<unknown, unknown> => ({
  // In place of that type: nothing is known of it
  plan: { ...basicPlan(NONE), fixedSize: undefined, expects: true },
  choose,
  owner,
})

export function nameType(plan: Plan, name: string): void {
  plan.id.name ??= name
}

export const asField = (plan: Plan, field: NonNullable<Base["field"]>): Plan => ({
  ...plan,
  field,
})

function checkField({ plan, at, optional, links, choose }: Entry, struct: StructPlan): void {
  const saysSize = links.some(({ says, depth }) => depth === 0 && says !== "at")
  // One whose items say no size, until another field does
  const isLinked = links.length > 0 && plan.said.length !== undefined
  if (takesRest(plan) && !saysSize && !isLinked && choose === undefined) throwNoSize(plan)
  if (optional === true && (!struct.isOpen || plan.fixedSize === undefined)) {
    throw new TypeError(
      `${nameOf(plan)} is optional, so its struct must be open, and its size always the same`,
    )
  }
  if (at === undefined) return
  sizeOf(at, "offset", plan)
  const end = at + (plan.fixedSize ?? 0)
  if (struct.fixedSize !== undefined && struct.fixedSize < end) {
    throw new RangeError(`${nameOf(plan)} ends at ${end}, but its struct at ${struct.fixedSize}`)
  }
}

export function throwNoSize(plan: Plan): never {
  throw new TypeError(`${nameOf(plan)} does not say where it ends: give it a size`)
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
