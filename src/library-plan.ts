/**
 * @file What a type is when a program runs: a `Plan`. This says what every one can be asked, and
 *   nothing of which there are. Each is in a file of its own: `library-basic.ts`,
 *   `library-list.ts`, `library-struct.ts` and `library-union.ts`. One that is made of others asks
 *   them the same. Where things are is found in two steps, on the way down and on the way up.
 *   Something is told how large it is to be, if anything says, and gives its `Shape`; then it is
 *   given a place, and says where it ends. Making one is the same, over bytes that are 0, where
 *   each value is written as soon as it has a place: so what depends on a field reads what was
 *   written there, and making a struct cannot disagree with reading it.
 */

/** What a field has; and a type, which can be a field that says no more */
export const FIELD: unique symbol = Symbol("structview.field")
/** What a type has, and a field does not */
export const TYPE: unique symbol = Symbol("structview.type")

/** @template D What its type is */
export interface FieldInfo<D> {
  readonly plan: Plan
  /** Where it starts in its struct. Without one, where the field before it ends. */
  readonly at?: number | undefined
  /** What other fields say of it: its place, or how large it is */
  readonly links?: readonly Link[] | undefined
  /** What its size is a multiple of, when a field that says it is written */
  readonly align?: number | undefined
  /** The struct that it was made for, and is only for: a type's `at` gives none */
  readonly owner?: object | undefined
  /** Whether it takes all that its struct has after the field before it */
  readonly isRest?: boolean | undefined
  /** Gives its type, in place of `plan`, from the fields before it */
  readonly choose?: Hook | undefined
  /** For TypeScript alone: it is not there */
  readonly known?: D
}
export type Hook = (...args: any[]) => unknown

/** A number that a field, or something in its type, takes from another field */
export interface Link {
  readonly says: "at" | "to" | "size" | "length" | "stride"
  readonly number: FieldInfo<unknown>
}

/** What can be said of a type. Each takes some of it. */
export interface Params {
  readonly size?: number | undefined
  /** This and `stride` can be another field, of the struct that the list is for */
  readonly length?: number | FieldInfo<unknown> | undefined
  readonly stride?: number | FieldInfo<unknown> | undefined
  /** What the stride is a multiple of, if that is not said */
  readonly align?: number | undefined
}

// ---------------------------------------------------------------------------------------------
// In some bytes

export interface Region {
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
}
/** Where something is, from the start of what it is in */
export interface Extent {
  readonly at: number
  readonly size: number
  readonly end: number
}
/** A field, or an item: where its value is, or what is known of the struct or list that it is */
export interface Part extends Extent {
  /** Of a struct or a list, unless where it is is the same in every struct */
  readonly frame?: Frame | undefined
  /** What it is, if that is not the same in every struct */
  readonly plan?: Plan | undefined
}
/** Something that there is a view of, in some bytes */
export interface Frame extends Region {
  readonly plan: Plan
  readonly byteLength: number
}

/** What is known of something before it has a place */
export interface Shape {
  /** `undefined` if only its bytes say, or it `takesRest` */
  readonly size: number | undefined
  /** Whether it ends where its place does, so that something must say how large that is */
  readonly takesRest: boolean
}
/** In place of a size: as large as what it is made from, for what that says the size of */
export const FITTING: number = Infinity

/** What something is being made from */
export interface Filling {
  /** What it is to hold: `undefined`, if nothing says */
  readonly values: unknown
  /** Where that is, for errors, such as `points.2` */
  readonly path: string
}
/** The struct that something is in, for the numbers that it takes from fields of that */
export interface Scope {
  /**
   * @param made What the number is, going by what is being made: it is written, unless it is given
   *   itself and is not for that to say. `null` if that does not say, so it must be given itself.
   * @returns `undefined`, if the field that would say it is not there
   */
  number(link: Link, plan: Plan, made?: number | null): number | undefined
  /** What a field holds, for one whose type is chosen by that */
  ask(field: FieldInfo<unknown>): unknown
  /** What a field holds, and whether that is not to be worked out from anything else */
  find(field: FieldInfo<unknown>): Found
}
export interface Found {
  readonly value: unknown
  readonly isKnown: boolean
}
/** A field that was made for a struct, and the name that it has where it is */
export interface Held {
  readonly name: string
  readonly info: FieldInfo<unknown>
}
/** @throws {TypeError} If one field has two places */
export function checkHeld(holds: readonly Held[]): void {
  for (const [i, { name, info }] of holds.entries()) {
    const first = holds.findIndex((other) => other.info === info)
    if (first === i) continue
    const other = holds[first]!.name
    throw new TypeError(
      other === name
        ? `${name} is one field, but it has two places`
        : `${name} is the same field as ${other}`,
    )
  }
}

/** Something that should hold in a struct or a list */
export interface Expected {
  readonly path: string
  readonly isMet: () => boolean
  readonly write: () => void
}

/** For something that depends on bytes past the end of those there are */
export class NeedsBytes extends Error {
  readonly count: number

  constructor(count: number) {
    super(`Where things are depends on what is before byte ${count}, which is not there`)
    this.count = count
  }
}

// ---------------------------------------------------------------------------------------------
// Plans

export abstract class Plan {
  /** The same for every plan of one type, whatever more is said of it */
  readonly id: { name?: string } = {}
  /** The field that it is, for errors */
  readonly field?: { readonly name: string; readonly struct: { readonly name?: string } }
  readonly said: Params = {}

  /** What it is called, if it has no name */
  abstract readonly kind: string
  /** Its size, if it is always that */
  abstract readonly fixedSize: number | undefined
  /** As that of a `Shape`, if that is the same for all */
  abstract readonly takesRest: boolean
  /** Whether something in it should hold some value */
  abstract readonly expects: boolean
  /** Whether what it reads as can be set. Others are changed through that. */
  abstract readonly isSettable: boolean
  /** The numbers that it takes from fields, which make it one for their struct alone */
  readonly links: readonly Link[] = []
  /** The fields in it that were made for the struct that it is in */
  readonly holds: readonly Held[] = []
  /** Whether it is a part of the struct that it is in, and has one place, there */
  readonly isLocal: boolean = false

  /** Which of `Params` it takes */
  protected abstract readonly takes: readonly (keyof Params)[]
  /** Work out what follows from what is said, and check it */
  protected abstract settle(): void

  /** @param size How large it is to be, which it can leave to whoever says that to check */
  abstract shape(size?: number, filling?: Filling, scope?: Scope): Shape
  /**
   * Give it a place
   *
   * @param at Where it starts in the region
   * @param most How many bytes it can take
   * @throws {RangeError} If it needs more than that, or what is there cannot be it
   * @throws {NeedsBytes} If where it ends depends on bytes that are not there
   */
  abstract place(region: Region, at: number, most: number, shape: Shape, filling?: Filling): Part
  /** What it reads as: its value, or a view */
  abstract get(region: Region, part: Part): unknown
  abstract set(region: Region, part: Part, value: unknown, name: string): void
  abstract expected(region: Region, part: Part, path: string): Iterable<Expected>

  /**
   * The same type with more said of it
   *
   * @throws {TypeError} If it does not take that, or something else is said already
   */
  say(more: Params): this {
    const said: { -readonly [K in keyof Params]: unknown } = { ...this.said }
    let isNews = false
    for (const [name, value] of Object.entries(more)) {
      if (value === undefined) continue
      const key = name as keyof Params
      if (!this.takes.includes(key)) {
        throw new TypeError(`${nameOf(this)} does not take ${key}`)
      }
      if (said[key] !== undefined && said[key] !== value) {
        throw new TypeError(`The ${key} of ${nameOf(this)} is something else already`)
      }
      said[key] = value
      isNews = true
    }
    if (!isNews) return this
    if (said.size !== undefined) sizeOf(said.size, "size", this)
    const plan = this.with({ said: said as Params })
    plan.settle()
    return plan
  }

  /** A copy, but for these */
  protected with(changes: object): this {
    return Object.assign(
      Object.create(Object.getPrototypeOf(this) as object) as this,
      this,
      changes,
    )
  }
  as(field: NonNullable<Plan["field"]>): this {
    return this.with({ field })
  }
}

/** What something is called in errors. It is not worth working out before there is one. */
export function nameOf({ field, id, kind }: Plan): string {
  if (field !== undefined) {
    return field.struct.name === undefined ? field.name : `${field.struct.name}.${field.name}`
  }
  return id.name ?? `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}`
}
export function nameType(plan: Plan, name: string): void {
  plan.id.name ??= name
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
export function checkAlign(align: number, plan: Plan): void {
  if (sizeOf(align, "align", plan) === 0) throw new RangeError("Nothing is a multiple of 0")
}
export const roundUp = (n: number, multiple: number): number => Math.ceil(n / multiple) * multiple

/** As `place`, but it must take `size` bytes, if that is said */
export function placeSized(
  plan: Plan,
  region: Region,
  at: number,
  most: number,
  size: number | undefined,
  filling?: Filling,
  scope?: Scope,
): Part {
  const part = plan.place(region, at, most, plan.shape(size, filling, scope), filling)
  if (size === undefined || part.size === size) return part
  throw new RangeError(`${nameOf(plan)} is ${part.size} bytes, but should be ${size}`)
}

// ---------------------------------------------------------------------------------------------
// What something is made from

export const inside = (path: string, key: string | number): string =>
  path === "" ? `${key}` : `${path}.${key}`
export const whatIs = (path: string): string => (path === "" ? "The value" : path)

/** What a field or an item is made from */
export const fillingFor = ({ values, path }: Filling, key: string | number): Filling => ({
  values: (values as { readonly [key: PropertyKey]: unknown } | undefined)?.[key],
  path: inside(path, key),
})

export function throwNoEnd(plan: Plan): never {
  throw new RangeError(`${nameOf(plan)} does not say where it ends, so something must say its size`)
}
export function throwTooShort(plan: Plan, needed: number, given: number): never {
  throw new RangeError(`${nameOf(plan)} needs ${needed} bytes, but only ${given} are left`)
}
