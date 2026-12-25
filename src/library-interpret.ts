/**
 * @file What a struct and an array become. An interpretation says that, and nothing else: it is
 *   given each struct's members, and each array's items, which can get and set themselves, wherever
 *   they are in the bytes. `interpret` puts it together with a plan (library-plan.ts), from the
 *   inside out: a member that is a struct gets what the interpretation made of that struct. In
 *   other words, it is a fold over the type, and an interpretation is what the fold does at each
 *   struct and array.
 */

import type { StructSource } from "./library.ts"
import { fieldFrame, itemFrame, itemStart, sizeIn, startIn, type Frame } from "./library-frame.ts"
import type { ArrayPlan, BasicPlan, Entry, Plan, StructPlan } from "./library-plan.ts"

/** A member of a struct, as an interpretation is given it */
export interface Member {
  readonly name: string
  /** Whether it is decided when the struct is made: it is read-only, and nothing writes it later */
  readonly isStatic: boolean
  /** Its value in a struct: `undefined` for an optional member that is not there */
  readonly get: (struct: Frame) => unknown
  /** Without one, it is read-only */
  readonly set?: (struct: Frame, value: unknown) => void
}

/** The items of an array, as an interpretation is given them. Indices are not checked. */
export interface Items {
  readonly count: (array: Frame) => number
  readonly get: (array: Frame, index: number) => unknown
  /** Without one, they are read-only: structs, for example, which are changed through themselves */
  readonly set?: (array: Frame, index: number, value: unknown) => void
}

/**
 * What a struct and an array become. Each function is called once for each type, with what it is
 * made of, and gives what makes one from where it is in some bytes.
 *
 * @example
 *   // Ordinary objects and arrays
 *   const eager: Interpretation = {
 *     struct: (members) => (frame) =>
 *       Object.fromEntries(members.map((m) => [m.name, m.get(frame)])),
 *     array: (items) => (frame) =>
 *       Array.from({ length: items.count(frame) }, (_, i) => items.get(frame, i)),
 *   }
 */
export interface Interpretation {
  struct(members: readonly Member[]): (struct: Frame) => unknown
  array(items: Items): (array: Frame) => unknown
  /**
   * What `bind` gives for a struct type, if not an object with `read` and `readPrefix`
   *
   * @param name The type's name
   * @param make What `struct` gave for it
   */
  entry?(name: string, make: (struct: Frame) => unknown, source: Source): unknown
}

/** Where the bytes of a struct come from */
export interface Source {
  /** Where everything is in the bytes it is read from, which it must fill if `exact` */
  readonly locate: (source: StructSource, exact: boolean) => Frame
  /** The bytes of a new one */
  readonly allocate: (params?: object, size?: number) => Uint8Array<ArrayBuffer>
}

/** What makes a struct or an array of a plan, from its frame */
export type Make = (frame: Frame) => unknown

/**
 * Interpret a plan
 *
 * @param made What is made of each type already: a named type is interpreted once
 */
export function interpret(
  plan: StructPlan | ArrayPlan,
  interpretation: Interpretation,
  made: Map<Plan, Make>,
): Make {
  let make = made.get(plan)
  if (make === undefined) {
    make =
      plan.kind === "struct"
        ? interpretation.struct(plan.entries.map((e) => memberOf(e, interpretation, made)))
        : interpretation.array(itemsOf(plan, interpretation, made))
    made.set(plan, make)
  }
  return make
}

/** Whether a field or an item of a basic type can be written by itself */
const canWrite = ({ type, fixed }: BasicPlan): boolean =>
  fixed === undefined && type.write !== undefined

function memberOf(e: Entry, interpretation: Interpretation, made: Map<Plan, Make>): Member {
  const { name, plan, isStatic, index } = e
  const isThere = (struct: Frame) => !e.optional || 0 <= sizeIn(struct, e)
  if (plan.kind !== "basic") {
    const make = interpret(plan, interpretation, made)
    return {
      name,
      isStatic,
      get: (struct) => (isThere(struct) ? make(fieldFrame(struct, e)) : undefined),
    }
  }
  const { type } = plan
  return {
    name,
    isStatic,
    get(struct) {
      if (!isThere(struct)) return undefined
      // One that the layout read keeps the value it had then
      const known = isStatic ? struct.values?.[index] : undefined
      return known ?? type.read(struct.dataView, startIn(struct, e), sizeIn(struct, e))
    },
    ...(!isStatic &&
      canWrite(plan) && {
        set(struct, value) {
          if (!isThere(struct)) throw new RangeError(`${name} is not in this struct`)
          type.write!(struct.dataView, startIn(struct, e), value, sizeIn(struct, e))
        },
      }),
  }
}

function itemsOf(plan: ArrayPlan, interpretation: Interpretation, made: Map<Plan, Make>): Items {
  const { item } = plan
  const count = (array: Frame) => array.count
  if (item.kind !== "basic") {
    const make = interpret(item, interpretation, made)
    return { count, get: (array, i) => make(itemFrame(array, i)) }
  }
  const { type } = item
  const size = item.fixedSize!
  return {
    count,
    get: (array, i) => type.read(array.dataView, itemStart(array, i), size),
    ...(canWrite(item) && {
      set: (array, i, value) => type.write!(array.dataView, itemStart(array, i), value, size),
    }),
  }
}
