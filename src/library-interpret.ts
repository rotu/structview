/**
 * @file What a struct and an array become. An interpretation says that, and nothing else: it is
 *   given each struct's members, and each array's items, which can get and set themselves, wherever
 *   they are in the bytes. `interpret` puts it together with a plan (library-plan.ts), from the
 *   inside out: a member that is a struct gets what the interpretation made of that struct. In
 *   other words, it is a fold over the type, and an interpretation is what the fold does at each
 *   struct and array.
 */

import type { StructSource } from "./library.ts"
import {
  countOf,
  fieldFrame,
  itemFrame,
  itemStart,
  type ArrayFrame,
  type Frame,
  type ListFrame,
  type StructFrame,
} from "./library-frame.ts"
import type { BasicPlan, Entry, ListPlan, Plan, StructPlan } from "./library-plan.ts"

/** A member of a struct, as an interpretation is given it */
export interface Member {
  readonly name: string
  /** Whether it is decided when the struct is made: it is read-only, and nothing writes it later */
  readonly isStatic: boolean
  /** Its value in a struct: `undefined` for an optional member that is not there */
  readonly get: (struct: StructFrame) => unknown
  /** Without one, it is read-only */
  readonly set?: (struct: StructFrame, value: unknown) => void
}

/** The items of an array or a sequence, as an interpretation is given them. Indices are not checked. */
export interface Items {
  readonly count: (array: ListFrame) => number
  readonly get: (array: ListFrame, index: number) => unknown
  /** Without one, they are read-only: structs, for example, which are changed through themselves */
  readonly set?: (array: ListFrame, index: number, value: unknown) => void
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
  struct(members: readonly Member[]): (struct: StructFrame) => unknown
  /** Of a sequence too: that differs only in how its items are found */
  array(items: Items): (array: ListFrame) => unknown
  /**
   * What `bind` gives for a struct type, if not an object with `read` and `readPrefix`
   *
   * @param name The type's name
   * @param make What `struct` gave for it
   */
  entry?(name: string, make: Make, source: Source): unknown
}

/** Where the bytes of a struct come from */
export interface Source {
  /** Where everything is in the bytes it is read from, which it must fill if `exact` */
  readonly locate: (source: StructSource, exact: boolean) => Frame
  /** How many bytes the struct at the start of it takes, as far as they tell */
  readonly measure: (source: StructSource) => number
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
  plan: StructPlan | ListPlan,
  interpretation: Interpretation,
  made: Map<Plan, Make>,
): Make {
  let make = made.get(plan)
  if (make === undefined) {
    make = (
      plan.kind === "struct"
        ? interpretation.struct(plan.entries.map((e) => memberOf(e, interpretation, made)))
        : interpretation.array(itemsOf(plan, interpretation, made))
    ) as Make
    made.set(plan, make)
  }
  return make
}

/** Whether a field or an item of a basic type can be written by itself */
const canWrite = ({ type, fixed }: BasicPlan): boolean =>
  fixed === undefined && type.write !== undefined

function memberOf(e: Entry, interpretation: Interpretation, made: Map<Plan, Make>): Member {
  const { name, plan, isStatic, index } = e
  if (plan.kind !== "basic") {
    const make = interpret(plan, interpretation, made)
    return {
      name,
      isStatic,
      get(struct) {
        const part = struct.parts[index]
        return part && make(fieldFrame(struct, e, part))
      },
    }
  }
  const { type } = plan
  return {
    name,
    isStatic,
    get(struct) {
      const part = struct.parts[index]
      if (part === undefined) return undefined
      // One that the layout read keeps the value it had then
      const known = isStatic ? part.value : undefined
      return known ?? type.read(struct.dataView, struct.byteOffset + part.at, part.size)
    },
    ...(!isStatic &&
      canWrite(plan) && {
        set(struct, value) {
          const part = struct.parts[index]
          if (part === undefined) throw new RangeError(`${name} is not in this struct`)
          type.write!(struct.dataView, struct.byteOffset + part.at, value, part.size)
        },
      }),
  }
}

function itemsOf(plan: ListPlan, interpretation: Interpretation, made: Map<Plan, Make>): Items {
  const { item } = plan
  if (item.kind !== "basic") {
    const make = interpret(item, interpretation, made)
    return { count: countOf, get: (array, i) => make(itemFrame(array, i)) }
  }
  const { type } = item
  const size = item.fixedSize!
  return {
    count: countOf,
    get: (array, i) => type.read(array.dataView, itemStart(array as ArrayFrame, i), size),
    ...(canWrite(item) && {
      set: (array, i, value) =>
        type.write!(array.dataView, itemStart(array as ArrayFrame, i), value, size),
    }),
  }
}
