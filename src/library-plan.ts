/**
 * @file What a type is when a program runs: a `Plan`. This says what every one can be asked, and
 *   nothing of which there are. Each is in a file of its own: `library-basic.ts`, `library-list.ts`
 *   and `library-struct.ts`. One that is made of others asks them the same. Where things are is
 *   found in two steps, on the way down and on the way up. Something is told how large it is to be,
 *   if anything says, and gives its `Shape`; then it is given a place, and says where it ends.
 *   Making one is the same, over bytes that are 0, where each value is written as soon as it has a
 *   place: so what depends on a field reads what was written there, and making a struct cannot
 *   disagree with reading it.
 */

/** What a field has; and a type, which can be a field that says no more */
export const FIELD: unique symbol = Symbol("structview.field")
/** What a type has, and a field does not */
export const TYPE: unique symbol = Symbol("structview.type")

export interface FieldInfo {
  readonly plan: Plan
  /** Where it starts in its struct. Without one, where the field before it ends. */
  readonly at?: Count | undefined
  /** How many bytes it takes, if its type does not say */
  readonly size?: Count | undefined
  /** What says where it ends, in place of that */
  readonly to?: FieldInfo | undefined
  /** What its size is a multiple of, when a field that says it is written */
  readonly align?: number | undefined
  /** The struct that it was made for, and is only for: a type's `at` gives none */
  readonly owner?: object | undefined
  /** Gives its type, in place of `plan`, from the fields before it */
  readonly choose?: Hook | undefined
}
export type Hook = (...args: any[]) => unknown

/** A number, or a field that holds it, which is before what takes it in the same struct */
export type Count = number | FieldInfo
/** What a number says of the field that takes it, or of a list in that */
export type Says = "at" | "to" | "size" | "length" | "stride"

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
  /**
   * Of a struct or a list. `undefined` if it is found when it is asked for, since only how large it
   * is has been looked at.
   */
  readonly frame?: Frame | undefined
  /** What its type knows of it there, if that is the same in every struct */
  readonly shape?: Shape | undefined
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
   * What a field holds that says something of a list
   *
   * @param made What the number is, going by what is being made: it is written, unless it is given
   *   itself and is not for that to say. `null` if that does not say, so it must be given itself.
   * @returns `undefined`, if the field that would say it is not there
   */
  number(says: Says, from: FieldInfo, plan: Plan, made?: number | null): number | undefined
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

/** What a type is. It is made once, and does not change: what a field says of itself is not here. */
export abstract class Plan {
  name?: string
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
  /** The fields that it takes numbers from, which make it a type for their struct alone */
  readonly numbers: readonly FieldInfo[] = []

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
  /** The paths of what in it does not hold what it should */
  abstract failing(region: Region, part: Part, path: string): Iterable<string>
}

/** What something is called in errors. It is not worth working out before there is one. */
export const nameOf = ({ name, kind }: Plan): string =>
  name ?? `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}`

export function nameType(plan: Plan, name: string): void {
  plan.name ??= name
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
  throwMisfit(plan, part.size, size)
}
export function throwMisfit(plan: Plan, size: number, given: number): never {
  throw new RangeError(`${nameOf(plan)} is ${size} bytes, but should be ${given}`)
}

// ---------------------------------------------------------------------------------------------
// What something is made from

export const inside = (path: string, key: string | number): string =>
  path === "" ? `${key}` : `${path}.${key}`
export const whatIs = (path: string): string => (path === "" ? "The value" : path)

/** What a field or an item is made from, if it is given */
export const fillingFor = ({ values, path }: Filling, key: string | number): Filling | undefined =>
  fillingOf((values as { readonly [key: PropertyKey]: unknown })[key], inside(path, key))
export const fillingOf = (values: unknown, path: string): Filling | undefined =>
  values === undefined ? undefined : { values, path }

export function throwNoEnd(plan: Plan): never {
  throw new RangeError(`${nameOf(plan)} does not say where it ends, so something must say its size`)
}
export function throwTooShort(plan: Plan, needed: number, given: number): never {
  throw new RangeError(`${nameOf(plan)} needs ${needed} bytes, but only ${given} are left`)
}

// ---------------------------------------------------------------------------------------------
// Errors

/** Those that say what they are of already */
const told = new WeakSet<Error>()

/**
 * An error that says what it is of. A type does not know which field or item it is of, so whoever
 * asked it something adds that, and what is around those leaves it as it is.
 */
export function tell(error: unknown, what: () => string): unknown {
  const Kind = [RangeError, TypeError].find((E) => error instanceof E)
  if (Kind === undefined || told.has(error as Error)) return error
  const more = new Kind(`${what()}: ${(error as Error).message}`, { cause: error })
  told.add(more)
  return more
}
export function about<T>(what: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    throw tell(error, () => what)
  }
}
