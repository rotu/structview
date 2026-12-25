/** @file `bind`: a library and an environment, put together to read bytes */

import { Struct, structByteLength, structBytes } from "./core.ts"
import { DATAVIEW, OFFSET, type StructInternals } from "./internals.ts"
import { interpret, type Interpretation, type Make, type Source } from "./library-interpret.ts"
import { rememberViews, structView, type ShapedInterpretation } from "./library-shapes.ts"
import type {
  Environment,
  EnvironmentFor,
  KindOf,
  Library,
  ParamArguments,
  ParamsFor,
  Reads,
  Shape,
  StructSource,
  TypesFor,
} from "./library.ts"
import { frameOf, measure, type Frame } from "./library-frame.ts"
import { planLibrary, type Plan } from "./library-plan.ts"
import { allocate } from "./library-write.ts"

/** What reads the structs, arrays or sequences of one type of a library */
export interface Reader<T> {
  /**
   * What the interpretation makes of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  read(source: StructSource): T
  /**
   * As `read`, for the start of a `source` that may hold more
   *
   * @throws {RangeError} Also if it takes all the space it is given
   */
  readPrefix(source: StructSource): T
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
  read<T>(this: new (source: StructSource) => T, source: StructSource): T
  /**
   * As `new`, for the start of a `source` that may hold more
   *
   * @throws {RangeError} Also if the struct takes all the space it is given
   */
  readPrefix<T>(this: new (source: StructSource) => T, source: StructSource): T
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

/** What `bind` gives for a library: a class or a reader for each type in it that is not basic */
export type Bound<L, E, S extends Shape> = L extends { readonly types: infer T }
  ? {
      readonly [
        K in keyof T as KindOf<L, T[K]> extends "struct" | "array" ? K : never
      ]: S extends "view"
        ? KindOf<L, T[K]> extends "struct"
          ? StructClass<Reads<L, E, K, S>, ParamsFor<L, E, K>>
          : Reader<Reads<L, E, K, S>>
        : Reader<Reads<L, E, K, S>>
    }
  : never

/** What `bind` gives with an interpretation of your own, whose results TypeScript cannot infer */
export type BoundUnknown<L> = L extends { readonly types: infer T }
  ? {
      readonly [
        K in keyof T as KindOf<L, T[K]> extends "struct" | "array" ? K : never
      ]: Reader<unknown>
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
 *   bind(library, standard, object).Point.read(bytes) // { x: 2, y: 3 }
 *
 * @param interpretation What structs and arrays become: `structView`, `object`, or one of your own
 * @throws {TypeError} If the library uses a type that neither it nor the environment has, the
 *   environment lacks something the library needs, or a field does not say where it starts
 */
export function bind<const L extends Library, const T extends TypesFor<L>>(
  library: L,
  environment: EnvironmentFor<L, T>,
): Bound<L, { readonly types: T }, "view">
export function bind<const L extends Library, const T extends TypesFor<L>, const S extends Shape>(
  library: L,
  environment: EnvironmentFor<L, T>,
  interpretation: ShapedInterpretation<S>,
): Shape extends S ? BoundUnknown<L> : Bound<L, { readonly types: T }, S>
export function bind<const L extends Library, const T extends TypesFor<L>>(
  library: L,
  environment: EnvironmentFor<L, T>,
  interpretation: Interpretation,
): BoundUnknown<L>
export function bind(
  library: Library,
  environment: unknown,
  interpretation: Interpretation = structView,
): unknown {
  const plans = planLibrary(library, environment as Environment)
  const made = new Map<Plan, Make>()
  const bound: Record<string, unknown> = {}
  /** What is bound to each plan already: a type can be another name for one */
  const known = new Map<Plan, unknown>()
  for (const [name, plan] of plans) {
    if (plan.kind === "basic") continue
    if (known.has(plan)) {
      bound[name] = known.get(plan)
      continue
    }
    const make = interpret(plan, interpretation, made)
    const locate: Source["locate"] = (source, exact): Frame => {
      const region = regionOf(source)
      const { [DATAVIEW]: dataView, [OFFSET]: start } = region as unknown as StructInternals
      const space = structByteLength(region)
      const frame = frameOf(plan, dataView, start, { size: space, exact })
      if (exact && frame.byteLength !== space) {
        throw new RangeError(
          `${name} is ${frame.byteLength} bytes, but it is given ${space}. Use readPrefix to read the start of the bytes.`,
        )
      }
      return frame
    }
    // A DataView of these bytes alone, so that it ends where they do
    const measured = (source: StructSource): number => {
      const { buffer, byteOffset, byteLength } = structBytes(regionOf(source))
      return measure(plan, new DataView(buffer, byteOffset, byteLength))
    }
    bound[name] =
      plan.kind === "struct" && interpretation.entry !== undefined
        ? interpretation.entry(name, make, {
            locate,
            measure: measured,
            allocate: (params, size) => allocate(plan, params, size),
          })
        : Object.freeze({
            read: (source: StructSource) => make(locate(source, true)),
            readPrefix: (source: StructSource) => make(locate(source, false)),
            measure: measured,
          })
    known.set(plan, bound[name])
  }
  // For the hooks that take one
  if (interpretation === structView) rememberViews(made)
  return Object.freeze(bound)
}

/** Checked as the sources of other structs are */
function regionOf(source: StructSource): Struct {
  if (typeof source !== "object" || source === null) {
    throw new TypeError("Expected a buffer, or a region of one such as a Uint8Array")
  }
  return new Struct("buffer" in source ? source : { buffer: source })
}
