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
  Frame,
  frameOf,
  itemSpace,
  itemStart,
  type ArrayPlan,
  type Entry,
  type Plan,
  type StructPlan,
} from "./library-plan.ts"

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

export interface Allocated {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly vars: object
}

/** Where the bytes of a struct come from */
export interface Source {
  /**
   * Where everything is in the bytes it is read from, which it must fill if `exact`
   *
   * @param vars Those that a struct around it would give
   */
  readonly locate: (source: StructSource, exact: boolean, vars?: object) => Frame
  /** The bytes of a new one, and the vars to read it with, which are not in them */
  readonly allocate: (params?: object) => Allocated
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

function memberOf(e: Entry, interpretation: Interpretation, made: Map<Plan, Make>): Member {
  const member = presentMember(e, interpretation, made)
  if (!e.optional) return member
  const { index, name, path } = e
  const { isStatic } = member
  const { get, set } = member
  const isThere = (struct: Frame) => 0 <= struct.sizes![index]!
  return {
    name,
    isStatic,
    get: (struct) => (isThere(struct) ? get(struct) : undefined),
    ...(set && {
      set(struct, value) {
        if (!isThere(struct)) throw new RangeError(`${path} is not in this struct: it is too short`)
        set(struct, value)
      },
    }),
  }
}

/** A member that is there */
function presentMember(e: Entry, interpretation: Interpretation, made: Map<Plan, Make>): Member {
  const { name, index, plan, isStatic, constOffset, constSize } = e
  const startOf: (struct: Frame) => number =
    constOffset === undefined
      ? (struct) => struct.byteOffset + struct.offsets![index]!
      : (struct) => struct.byteOffset + constOffset
  const sizeOf: (struct: Frame) => number =
    constSize === undefined ? (struct) => struct.sizes![index]! : () => constSize
  if (plan.kind !== "basic") {
    const make = interpret(plan, interpretation, made)
    return {
      name,
      isStatic,
      get: (struct) =>
        make(
          struct.children?.[index] ??
            frameOf(plan, struct.dataView, startOf(struct), sizeOf(struct), struct.scope),
        ),
    }
  }
  const { type } = plan
  const get = (struct: Frame) => type.read(struct.dataView, startOf(struct), sizeOf(struct))
  // One that the layout read keeps the value it had then
  if (isStatic) {
    return {
      name,
      isStatic,
      get(struct) {
        const known = struct.values?.[index]
        return known === undefined ? get(struct) : known
      },
    }
  }
  if (e.readOnly) return { name, isStatic, get }
  return {
    name,
    isStatic,
    get,
    set: (struct, value) => type.write!(struct.dataView, startOf(struct), value, sizeOf(struct)),
  }
}

function itemsOf(plan: ArrayPlan, interpretation: Interpretation, made: Map<Plan, Make>): Items {
  const { item } = plan
  const count = (array: Frame) => array.count
  if (item.kind !== "basic") {
    const make = interpret(item, interpretation, made)
    return {
      count,
      get: (array, i) =>
        make(frameOf(item, array.dataView, itemStart(array, i), itemSpace(array, i), array.scope)),
    }
  }
  const { type } = item
  const size = item.fixedSize!
  const get = (array: Frame, i: number) => type.read(array.dataView, itemStart(array, i), size)
  if (item.readOnly) return { count, get }
  return {
    count,
    get,
    set: (array, i, value) => type.write!(array.dataView, itemStart(array, i), value, size),
  }
}
