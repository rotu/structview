/** @file `bind`: a library and an environment, put together to read bytes */

import { Struct, structByteLength, structBytes } from "./core.ts"
import { DATAVIEW, OFFSET, type StructInternals } from "./internals.ts"
import { itemReader, SOURCE, viewsOf, type Source } from "./library-shapes.ts"
import type {
  Environment,
  EnvironmentFor,
  KindOf,
  Lacks,
  Library,
  ParamArguments,
  ParamsFor,
  Reads,
  SequenceView,
  StructSource,
  TypesFor,
  ValueOf,
  Written,
} from "./library.ts"
import { exactly, frameOf, measure, type Frame } from "./library-frame.ts"
import { canRead, canWrite, planLibrary, type ListPlan, type Plan } from "./library-plan.ts"
import { allocate, encodeAll, readAll } from "./library-write.ts"

// What can be done with a type, each apart from the others: a type has those that make sense for it.
// A function that takes one should ask for no more than it uses.

/** Gives a value of a type */
export interface ValueReader<Value> {
  /**
   * The value that `source` holds, which must be exactly one: plain objects and arrays, that
   * nothing that happens to the bytes changes
   *
   * @throws {RangeError} As viewing it does
   */
  read(source: StructSource): Value
}

/** Takes a value of a type */
export interface ValueWriter<Written> {
  /**
   * Write a whole value over all of `target`, whatever it held. Fields that `value` leaves out are
   * 0, but for those whose value is fixed or given by an `onFinish` hook: those are written
   * whatever `value` has for them. To change some fields of what is there, use a view, or
   * `assign`.
   *
   * @throws {TypeError} If `value` lacks a field that the layout needs, or has one there is not
   * @throws {RangeError} If something cannot hold what it is given, or it does not take all of
   *   `target`. Then nothing is written.
   */
  write(target: StructSource, value: Written): void
  /**
   * The bytes of a value: as `write` does, but new
   *
   * @param size Its size, for one that takes the space it is given
   */
  encode(value: Written, size?: number): Uint8Array<ArrayBuffer>
}

/** Makes views of a type: they show the bytes as they are, and change them */
export interface Viewer<T> {
  /**
   * A view of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  view(source: StructSource): T
  /**
   * As `view`, for the start of a `source` that may hold more
   *
   * @throws {RangeError} Also if it takes all the space it is given
   */
  viewPrefix(source: StructSource): T
  /**
   * How many bytes the one at the start of `source` takes. They need not all be there: if there are
   * too few to tell, this is more than there are, and with that many it can tell more.
   *
   * @throws {RangeError} If it takes all the space it is given, or a size or an offset read from
   *   `source` is not a non-negative integer
   */
  measure(source: StructSource): number
}

/**
 * The class of a struct type, which `bind` gives for struct views. It can be extended, with methods
 * and getters of your own: views it makes are instances of the class you extend it with. Structs
 * nested in others are not: they are plain views.
 *
 * @example
 *   class Point extends bind(library, standard).Point {
 *     get norm(): number {
 *       return Math.hypot(this.x, this.y)
 *     }
 *   }
 *   new Point(bytes).norm
 */
export interface StructClass<View, Params> {
  /**
   * A view of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  new (source: StructSource): View
  readonly prototype: View
  /** The same as `new` */
  view<T>(this: new (source: StructSource) => T, source: StructSource): T
  /**
   * As `new`, for the start of a `source` that may hold more
   *
   * @throws {RangeError} Also if the struct takes all the space it is given
   */
  viewPrefix<T>(this: new (source: StructSource) => T, source: StructSource): T
  /**
   * How many bytes the struct at the start of `source` takes. They need not all be there: if there
   * are too few to tell, this is more than there are, and with that many it can tell more.
   *
   * @throws {RangeError} If the struct takes all the space it is given, or a size or an offset read
   *   from `source` is not a non-negative integer
   */
  measure(source: StructSource): number
  /**
   * A view of a new struct, with the fields given here and those whose value is fixed written, and
   * the rest 0. Fill those in on the view, and then `update` it.
   *
   * @param params Its read-only fields, by name; what the structs and arrays in it need, by the
   *   member's name: for an array, a list with that of each item
   * @param size Its size, for one that takes the space it is given
   * @throws {TypeError} If one is missing, or is not one that it takes
   * @throws {RangeError} If a field cannot hold what it is given, or they do not fit together
   */
  alloc<T>(
    this: new (source: StructSource) => T,
    ...params: [...ParamArguments<Params>, size?: number]
  ): T
}

/** What `StreamReader.readItems` goes through a sequence with */
export interface ItemSource<Item> {
  readonly plan: ListPlan
  /** An item that is all of `bytes`: a view of it, or its value */
  readonly read: (bytes: Uint8Array) => Item
}
export const ITEMS: unique symbol = Symbol("structview.items")
/** Makes views of the sequences or arrays of one type */
export interface ListViewer<List extends SequenceView<unknown>> extends Viewer<List> {
  readonly [ITEMS]: ItemSource<List extends SequenceView<infer Item> ? Item : never>
}

/** What a type offers for its values: nothing for one that has a part without that */
type Values<L, E, T> = ([Lacks<L, E, T, "read">] extends [never]
  ? ValueReader<ValueOf<L, E, T>>
  : unknown) &
  ([Lacks<L, E, T, "write">] extends [never] ? ValueWriter<Written<L, E, T>> : unknown)

/**
 * What `bind` gives for a library: for each type in it that is not basic, what makes views of it,
 * and what reads and writes its values, if it can. For a struct type that is a class.
 */
export type Bound<L, E> = L extends { readonly types: infer T }
  ? {
      readonly [K in keyof T as KindOf<L, T[K]> extends "struct" | "array" ? K : never]: (KindOf<
        L,
        T[K]
      > extends "struct"
        ? StructClass<Reads<L, E, K>, ParamsFor<L, E, K>>
        : Reads<L, E, K> extends infer List extends SequenceView<unknown>
          ? ListViewer<List>
          : never) &
        Values<L, E, K>
    }
  : never

/** Those of `A` and `B`: of two with the same name, that of `B` */
type Both<A, B> = Omit<A, keyof B> & B
type Part<E, Name extends string> = E extends { readonly [K in Name]: infer P } ? P : {}

/**
 * An environment with the types and hooks of two: the ready-made one, say, and what a format adds.
 * Of two with the same name, it has the second. Neither is changed.
 *
 * @example
 *   const { ClientHello } = bind(tls, extend(standard, tlsEnvironment))
 */
export function extend<A extends Partial<Environment>, B extends Partial<Environment>>(
  environment: A,
  more: B,
): {
  readonly types: Both<Part<A, "types">, Part<B, "types">>
  readonly hooks: Both<Part<A, "hooks">, Part<B, "hooks">>
}
export function extend(environment: Partial<Environment>, more: Partial<Environment>): unknown {
  return {
    types: { ...environment.types, ...more.types },
    hooks: { ...environment.hooks, ...more.hooks },
  }
}

/**
 * Put a library together with the environment that gives its names their meaning, for reading
 * bytes. Everything that can be checked without bytes is checked now.
 *
 * @example
 *   const library = {
 *     types: {
 *       Point: {
 *         type: "struct",
 *         size: 4,
 *         fields: {
 *           x: { at: 0, type: "u16le" },
 *           y: { at: 2, type: "u16le" },
 *         },
 *       },
 *     },
 *   } as const
 *   const { Point } = bind(library, standard)
 *   const p = new Point(bytes)
 *   p.x += 1
 *
 * @throws {TypeError} If the library uses a type that neither it nor the environment has, the
 *   environment lacks something the library needs, a field does not say where it starts, or a
 *   struct does not say its size
 * @throws {RangeError} If a field goes past the end of its struct
 */
export function bind<const L extends Library, const T extends TypesFor<L>>(
  library: L,
  environment: EnvironmentFor<L, T>,
): Bound<L, { readonly types: T }>
export function bind(library: Library, environment: unknown): unknown {
  const bound: Record<string, unknown> = {}
  /** What is bound to each plan already: a type can be another name for one */
  const known = new Map<Plan, unknown>()
  for (const [name, plan] of planLibrary(library, environment as Environment)) {
    if (plan.kind === "basic") continue
    if (known.has(plan)) {
      bound[name] = known.get(plan)
      continue
    }
    const { View, make } = viewsOf(plan)
    const locate: Source["locate"] = (source, exact): Frame => {
      const region = regionOf(source)
      const { [DATAVIEW]: dataView, [OFFSET]: start } = region as unknown as StructInternals
      const space = structByteLength(region)
      const frame = frameOf(plan, dataView, start, { size: space, exact })
      if (exact && frame.byteLength !== space) {
        throw new RangeError(
          `${name} is ${frame.byteLength} bytes, but it is given ${space}. Use viewPrefix to view the start of the bytes.`,
        )
      }
      return frame
    }
    // A DataView of these bytes alone, so that it ends where they do
    const measured = (source: StructSource): number => {
      const { buffer, byteOffset, byteLength } = structBytes(regionOf(source))
      return measure(plan, new DataView(buffer, byteOffset, byteLength))
    }
    const values = {
      ...(canRead(plan) && { read: (source: StructSource) => readAll(locate(source, true)) }),
      ...(canWrite(plan) && {
        write(target: StructSource, value: unknown) {
          const bytes = structBytes(regionOf(target))
          bytes.set(encodeAll(plan, value, bytes.length))
        },
        encode: (value: unknown, size?: number) => encodeAll(plan, value, size),
      }),
    }
    if (plan.kind === "struct") {
      View[SOURCE] = {
        locate,
        measure: measured,
        allocate: (params, size) => allocate(plan, params, size),
      }
      bound[name] = Object.assign(View, values)
    } else {
      bound[name] = Object.freeze({
        view: (source: StructSource) => make(locate(source, true)),
        viewPrefix: (source: StructSource) => make(locate(source, false)),
        measure: measured,
        ...values,
        [ITEMS]: itemSource(plan),
      })
    }
    known.set(plan, bound[name])
  }
  return Object.freeze(bound)
}

function itemSource(plan: ListPlan): ItemSource<unknown> {
  const { item } = plan
  const readItem = itemReader(item)
  return {
    plan,
    read({ buffer, byteOffset, byteLength }) {
      const dataView = new DataView(buffer, byteOffset, byteLength)
      if (item.kind === "basic") return readItem(dataView, 0, item.fixedSize!, undefined)
      return readItem(dataView, 0, byteLength, frameOf(item, dataView, 0, exactly(byteLength)))
    },
  }
}

/** Checked as the sources of other structs are */
function regionOf(source: StructSource): Struct {
  if (typeof source !== "object" || source === null) {
    throw new TypeError("Expected a buffer, or a region of one such as a Uint8Array")
  }
  return new Struct("buffer" in source ? source : { buffer: source })
}
