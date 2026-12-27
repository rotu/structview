/**
 * @file What a type, and a field, is when a program runs. A type is a plan. A field has one too,
 *   and maybe a place. `say` gives a plan of which more is said, such as how large something is.
 */

import type { BasicType } from "./library.ts"

/** What a field has; and a type, which can be a field that says no more */
export const FIELD: unique symbol = Symbol("structview.field")
/** What a type has, and a field does not */
export const TYPE: unique symbol = Symbol("structview.type")

/** @template D What its type is */
export interface FieldInfo<D> {
  readonly plan: Plan
  /** Where it starts in its struct. Without one, where the field before it ends. */
  readonly at?: number | undefined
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
  readonly known?: D
}

/** A number that a field, or a list in it, takes from another field */
export interface Link {
  readonly says: "at" | "to" | "size" | "length" | "stride"
  readonly number: FieldInfo<unknown>
  /** What it is said of: 0 for the field, 1 for each of its items, 2 for each of theirs */
  readonly depth: number
}

/** What can be said of a type. Each kind takes some of it: see `TAKES`. */
export interface Params {
  readonly size?: number | undefined
  /** This and `stride` can be another field, of the struct that the list is for */
  readonly length?: number | FieldInfo<unknown> | undefined
  readonly stride?: number | FieldInfo<unknown> | undefined
  /** What the stride is a multiple of, if that is not said */
  readonly align?: number | undefined
}
/** What can be said of a field */
export interface FieldParams extends Pick<FieldInfo<unknown>, "align"> {
  readonly at?: unknown
  /** Where it ends, which only another field says */
  readonly to?: unknown
  readonly size?: unknown
  readonly length?: unknown
  readonly stride?: unknown
}
const TAKES: { readonly [K in Plan["kind"]]: readonly string[] } = {
  basic: ["size"],
  struct: ["size"],
  array: ["size", "length", "stride", "align"],
  sequence: ["size", "length"],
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
  /** What it should always hold, for a constant */
  readonly value?: unknown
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
/**
 * Items one after another. Those of an array are at equal distances, so that where each one is
 * follows from its index; those of a sequence are each of its own size.
 */
export interface ListPlan extends Base {
  readonly kind: "array" | "sequence"
  readonly item: Plan
  /**
   * Its numbers, if nothing is given: `undefined` for one that takes a number from a field, as does
   * one whose items do. That is only for the struct of that field.
   */
  readonly shape: Shape | undefined
  /** Whether an item is the last */
  readonly until?: Until | undefined
}
/** What is known of something only in some bytes, from other fields or from what it is in */
export interface Given {
  readonly size: number | undefined
  /** This and `stride` are `null` if the field that would say them is `none` */
  readonly length: number | null | undefined
  readonly stride: number | null | undefined
  /** The same of each item of a list */
  readonly item: Given | undefined
}
/** The numbers of a list: `undefined` for each that is not known */
export interface Shape extends Given {
  readonly length: number | undefined
  readonly stride: number | undefined
}
/** What there is a view of */
export type ViewedPlan = StructPlan | ListPlan
export type Plan = BasicPlan | ViewedPlan

/** Given where the list is, and the item in it */
export type Until = (list: never, item: never) => boolean
type Hook = (...args: any[]) => unknown

/** A field of a struct */
export interface Entry extends Omit<FieldInfo<unknown>, "links"> {
  readonly name: string
  readonly index: number
  /** Whether the struct can end before it */
  readonly isOptional: boolean
  /** What it was declared as, which others mean it by */
  readonly info: FieldInfo<unknown>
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

const NOTHING: Given = { size: undefined, length: undefined, stride: undefined, item: undefined }
/**
 * What is given of something, and one number more, of the lists that are `depth` lists in. It is by
 * name, as this is done for each view: a spread is several times slower.
 */
export function give(
  { size, length, stride, item }: Given = NOTHING,
  says: "size" | "length" | "stride",
  value: number | null,
  depth: number = 0,
): Given {
  if (depth > 0) return { size, length, stride, item: give(item, says, value, depth - 1) }
  if (says === "size") return { size: value!, length, stride, item }
  if (says === "length") return { size, length: value, stride, item }
  return { size, length, stride: value, item }
}

/** A number of a list, or the field that holds it, if that is not given yet */
const numberIn = ({ said }: Plan, given: Given | undefined, says: "length" | "stride") => {
  const number = says === "length" ? given?.length : given?.stride
  return number === undefined ? said[says] : (number ?? undefined)
}

/** Whether something ends where its place does, so that something must say how large that is */
export function takesRest(plan: Plan, given?: Given): boolean {
  if (plan.fixedSize !== undefined) return false
  const size = given?.size ?? plan.said.size
  if (plan.kind === "basic") return size === undefined
  if (plan.kind === "struct") return size === undefined && plan.isOpen
  // Its place does not say how far apart they are
  const isLoose = plan.kind === "array" && numberIn(plan, given, "stride") === undefined
  if (isLoose && takesRest(plan.item, given?.item)) return true
  return (numberIn(plan, given, "length") ?? size ?? plan.until) === undefined
}

/** The size of something, if it is known before its bytes are read */
export const sizeIn = (plan: Plan, given: Given | undefined): number | undefined =>
  plan.kind === "basic" || plan.kind === "struct"
    ? (plan.fixedSize ?? given?.size)
    : shapeOf(plan, given).size

/**
 * The numbers of a list
 *
 * @throws {TypeError} If it takes one from a field, and that is not given
 * @throws {RangeError} If they do not agree
 */
export function shapeOf(plan: ListPlan, given: Given | undefined): Shape {
  if (given === undefined && plan.shape !== undefined) return plan.shape
  const known = (says: "length" | "stride") => {
    const number = numberIn(plan, given, says)
    if (typeof number !== "object") return number
    throw new TypeError(
      `${nameOf(plan)} depends on a field of a struct, so it is only for that struct`,
    )
  }
  const size = given?.size ?? plan.said.size
  const item = given?.item
  const count = known("length")
  if (plan.kind === "sequence") return { size, length: count, stride: undefined, item }
  const itemSize = sizeIn(plan.item, item)
  const least = itemSize && roundUp(itemSize, plan.said.align ?? 1)
  const stride = known("stride") ?? least
  // One with nothing in it needs no stride, such as rows whose length is 0 too
  if (!stride && (count ?? size) === 0 && !size) return { size: 0, length: 0, stride: 1, item }
  if (stride === undefined) return { size: undefined, length: undefined, stride, item }
  if (sizeOf(stride, "stride", plan) < (itemSize || 1)) {
    throw new RangeError(
      `The stride of ${nameOf(plan)} must be at least ${itemSize || 1}, not ${stride}`,
    )
  }
  const each = takesRest(plan.item, item) ? give(item, "size", stride) : item
  // As many as fill its place, if nothing says how many
  const total = count ?? (size === undefined ? undefined : size / stride)
  if (total === undefined) return { size, length: undefined, stride, item: each }
  const length = sizeOf(total, "length", plan)
  if (size !== undefined && size !== length * stride) {
    throw new RangeError(`${nameOf(plan)} is ${length * stride} bytes, but its place is ${size}`)
  }
  return { size: length * stride, length, stride, item: each }
}

/** The items of a list, or of those in them */
export function itemPlan(plan: Plan, depth: number): Plan {
  return depth === 0 ? plan : itemPlan((plan as ListPlan).item, depth - 1)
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
  const said: { -readonly [K in keyof Params]: unknown } = { ...plan.said }
  let isNews = false
  for (const [name, value] of Object.entries(more)) {
    if (value === undefined) continue
    const key = name as keyof Params
    if (!TAKES[plan.kind].includes(key)) {
      throw new TypeError(`${nameOf(plan)} does not take ${key}`)
    }
    if (said[key] !== undefined && said[key] !== value) {
      throw new TypeError(`The ${key} of ${nameOf(plan)} is something else already`)
    }
    said[key] = value
    isNews = true
  }
  return isNews ? settle({ ...plan, said: said as Params }) : plan
}

/** What is given where a number is: that, or a field that holds one */
function numberOf(value: unknown, what: Link["says"], plan: Plan): Params["length"] {
  if (typeof value !== "object" && typeof value !== "function") return value as number | undefined
  const field = value as FieldsInfo[string] & { readonly [TYPE]?: unknown }
  if (field?.[FIELD] === undefined || TYPE in field) {
    throw new TypeError(`The ${what} of ${nameOf(plan)} is a number, or a field that holds one`)
  }
  const number = field[FIELD]
  if (number.choose === undefined && number.plan.kind !== "basic") {
    throw new TypeError(`The ${what} of ${nameOf(plan)} is a field that does not hold a number`)
  }
  return number
}

/** The same as `say`, where what a list takes can be a field */
export const sayFields = (
  plan: Plan,
  { length, stride, ...others }: { readonly [K in keyof Params]: unknown },
): Plan =>
  say(plan, {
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
    links.push({ says, number, depth: 0 })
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

function checkAlign(align: number, plan: Plan): void {
  if (sizeOf(align, "align", plan) === 0) throw new RangeError("Nothing is a multiple of 0")
}

/** Work out what follows from what is said */
function settle(plan: Plan): Plan {
  const { size, length, stride, align } = plan.said
  if (size !== undefined) sizeOf(size, "size", plan)
  if (typeof length === "number") sizeOf(length, "length", plan)
  switch (plan.kind) {
    case "basic":
      return settleBasic(plan)
    case "struct":
      if (size === undefined || size === plan.fixedSize) return plan
      if (plan.isOpen) return { ...plan, fixedSize: size }
      throw new TypeError(`${nameOf(plan)} says itself where it ends, so it does not take a size`)
    case "sequence":
    case "array": {
      if (align !== undefined) checkAlign(align, plan)
      if (align !== undefined && stride !== undefined) {
        throw new TypeError(`${nameOf(plan)} takes a stride or an align, and not both`)
      }
      const isFree = typeof length === "object" || typeof stride === "object" || isLinked(plan.item)
      const shape = isFree ? undefined : shapeOf(plan, NOTHING)
      return { ...plan, shape, fixedSize: shape?.size }
    }
  }
}

/** Whether something is a list that takes a number from a field */
export const isLinked = (plan: Plan): boolean =>
  (plan.kind === "array" || plan.kind === "sequence") && plan.shape === undefined

function settleBasic(plan: BasicPlan): BasicPlan {
  const { type, said, value } = plan
  const { size = type.size } = said
  if (type.size !== undefined && type.size !== size) {
    throw new RangeError(`The size of ${nameOf(plan)} is ${type.size}, not ${size}`)
  }
  if (value === undefined) return { ...plan, fixedSize: size }
  const fixedSize = size ?? sizeOfValue(type, value, "A constant")
  // An error now, if it cannot be written
  writeValue(type, new DataView(new ArrayBuffer(fixedSize)), value, "A constant")
  return { ...plan, fixedSize, expects: true }
}

export const roundUp = (n: number, multiple: number): number => Math.ceil(n / multiple) * multiple

/** What is given of something that is to take `size` bytes, if it does not say itself how many */
export function fit(plan: Plan, size: number, given?: Given): Given | undefined {
  const isOpen =
    takesRest(plan, given) || (plan.kind === "sequence" && plan.said.size === undefined)
  return isOpen ? give(given, "size", size) : given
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
export const isConstant = (plan: Plan): boolean => plan.kind === "basic" && plan.value !== undefined
export const isNone = (plan: Plan): boolean => plan.kind === "basic" && plan.type === NONE

const nothingSaid = () => ({ id: {}, said: {}, fixedSize: undefined, expects: false })

export function basicPlan(type: BasicType<any>): Plan {
  return settle({ ...nothingSaid(), kind: "basic", type })
}

/** The same type, but one that should always hold `value` */
export function constantPlan(plan: Plan, value: unknown): Plan {
  if (plan.kind !== "basic") throw new TypeError(`${nameOf(plan)} cannot be a constant`)
  // It can have a name of its own
  return settle({ ...plan, id: {}, value })
}

export function listPlan(kind: ListPlan["kind"], item: Plan, until?: Until): Plan {
  // That its items fill its place is something to expect too, if both say how long it is
  const expects = kind === "sequence" || item.expects
  return settle({ ...nothingSaid(), kind, item, until, shape: undefined, expects })
}

/** Fields, by name: each a type, or a field */
export interface FieldsInfo {
  readonly [name: string]: { readonly [FIELD]: FieldInfo<unknown> }
}
/** What declares a struct */
export interface StructOptions {
  readonly fields: FieldsInfo
  readonly optional?: FieldsInfo | undefined
  readonly size?: number | undefined
  readonly open?: boolean | undefined
  readonly finish?: Hook | undefined
}

/** @param owner For one that is given a function: what its fields were made for */
export function structPlan(
  { fields, optional, size, open, finish }: StructOptions,
  owner?: object,
): StructPlan {
  const isOpen = open === true || optional !== undefined
  if (isOpen && size !== undefined) throw new TypeError("A struct with a size is not open")
  const id = {}
  const declare = (group: FieldsInfo, isOptional: boolean) =>
    Object.entries(group).map(([name, field]) => ({ name, info: infoOf(name, field), isOptional }))
  const declared = [...declare(fields, false), ...declare(optional ?? {}, true)]
  for (const { name, info, isOptional } of declared) {
    if (isOptional && name in fields) throw new TypeError(`There are two fields ${name}`)
    if (info.owner === undefined) continue
    if (info.owner !== owner || info.isSpace === true) {
      throw new TypeError(`${name} is a field that was made for another struct`)
    }
    const first = declared.find((other) => other.info === info)!
    if (first.name !== name) throw new TypeError(`${name} is the same field as ${first.name}`)
  }
  /** Where the last field ends, if that is always the same */
  let last: number | undefined = 0
  const entries = declared.map(({ name, info, isOptional }, index): Entry => {
    const { choose, align } = info
    // JavaScript puts these first, wherever they are written
    if (info.at === undefined && /^(0|[1-9]\d*)$/.test(name)) {
      throw new TypeError(`${name} is a number, so its order is lost`)
    }
    // What depends on another field is not placed before that is read
    const links = linksIn(declared, index, info.plan, owner)
    const isFree = choose !== undefined || links.length > 0
    const at: number | undefined = isFree ? undefined : (info.at ?? last)
    const { fixedSize } = info.plan
    const isKnown = at !== undefined && fixedSize !== undefined
    last = isKnown ? at + fixedSize : undefined
    const plan = asField(info.plan, { name, struct: id })
    if (!isOpen && size === undefined && links.some(({ number }) => number === undefined)) {
      throw new TypeError(`${name} depends on the size of its struct, which must be open`)
    }
    return { name, index, isOptional, at, choose, align, info, plan, links }
  })
  const extents = entries.flatMap(({ at, plan: { fixedSize } }) => {
    if (at === undefined || fixedSize === undefined) return []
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

function infoOf(name: string, field: FieldsInfo[string] | undefined): FieldInfo<unknown> {
  if (field?.[FIELD] === undefined) throw new TypeError(`The field ${name} has no type`)
  return field[FIELD]
}

/** The numbers that a list and those in it take from fields: those of its items first */
function linksOf(plan: Plan, depth = 0): readonly Link[] {
  if (!isLinked(plan)) return []
  const { said, item } = plan as ListPlan
  const own = (["length", "stride"] as const).flatMap((says) => {
    const number = said[says]
    return typeof number === "object" ? { says, number, depth } : []
  })
  return [...linksOf(item, depth + 1), ...own]
}

/**
 * What a field takes from others, which must be before it in the same struct
 *
 * @param plan Its type
 * @param owner What the fields of that struct were made for
 */
export function linksIn(
  fields: readonly Pick<Entry, "name" | "info">[],
  index: number,
  plan: Plan,
  owner: object | undefined,
): readonly EntryLink[] {
  const { name, info } = fields[index]!
  return [...(info.links ?? []), ...linksOf(plan)].map(({ says, number, depth }): EntryLink => {
    if (number.owner === undefined || number.owner !== owner) {
      throw new TypeError(
        `The ${says} of ${name} is a field that was not made by the "e" of the same struct`,
      )
    }
    if (number.isSpace === true) return { says, number: undefined, depth }
    const from = fields.findIndex((other) => other.info === number)
    if (from < 0) throw new TypeError(`The ${says} of ${name} is a field that is not in its struct`)
    if (index < from) {
      throw new TypeError(`${name} must be after ${fields[from]!.name}, which is read first`)
    }
    return { says, number: from, depth }
  })
}

/** Stands for the size of a struct, where a field of it can */
export const spaceInfo = (owner: object): FieldInfo<number> => ({
  plan: basicPlan(NONE),
  owner,
  isSpace: true,
})

/** A field whose type the fields before it say */
export const chosenInfo = (choose: Hook, owner: object): FieldInfo<unknown> => ({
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

function checkField({ plan, at, isOptional, links, choose }: Entry, struct: StructPlan): void {
  const saysSize = links.some(({ says }) => says === "size" || says === "to")
  if (takesRest(plan) && !saysSize && choose === undefined) throwNoSize(plan)
  if (isOptional && (links.length > 0 || plan.fixedSize === undefined)) {
    throw new TypeError(`${nameOf(plan)} is optional, so its size must always be the same`)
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
