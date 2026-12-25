/** @file `bind`: a library and an environment, put together to read bytes */

import { Struct, structByteLength } from "./core.ts"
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
  VarsFor,
} from "./library.ts"
import { frameOf, planLibrary, type Frame, type Plan } from "./library-plan.ts"
import { allocate } from "./library-write.ts"

/**
 * What reads the structs and arrays of one type of a library
 *
 * @template Vars What it takes from a struct that it is in: by itself, the caller gives it
 */
export interface Reader<T, Vars = {}> {
  /**
   * What the interpretation makes of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   * @throws {TypeError} If a var is missing, or is not one that it takes
   */
  read(source: StructSource, ...vars: ParamArguments<Vars>): T
  /** As `read`, for the start of a `source` that may hold more */
  readPrefix(source: StructSource, ...vars: ParamArguments<Vars>): T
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
export interface StructClass<View, Params, Vars = {}> {
  /**
   * A view of `source`, which must hold exactly one
   *
   * @param vars What it takes from a struct that it is in, which the caller gives here
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  new (source: StructSource, ...vars: ParamArguments<Vars>): View
  readonly prototype: View
  /** The same as `new` */
  read<T>(
    this: new (source: StructSource, ...vars: ParamArguments<Vars>) => T,
    source: StructSource,
    ...vars: ParamArguments<Vars>
  ): T
  /** As `new`, for the start of a `source` that may hold more */
  readPrefix<T>(
    this: new (source: StructSource, ...vars: ParamArguments<Vars>) => T,
    source: StructSource,
    ...vars: ParamArguments<Vars>
  ): T
  /**
   * A view of a new struct, with the fields given here and those whose value is fixed written, and
   * the rest 0. Fill those in on the view, and then `update` it.
   *
   * @param params Its read-only fields, by name; what the structs and arrays in it need, by the
   *   member's name: for an array, a list with that of each item; and its vars
   * @param size Its size, for one that takes the space it is given
   * @throws {TypeError} If one is missing, or is not one that it takes
   * @throws {RangeError} If a field cannot hold what it is given, or they do not fit together
   */
  alloc<T>(
    this: new (source: StructSource, ...vars: ParamArguments<Vars>) => T,
    ...params: [...ParamArguments<Params>, size?: number]
  ): T
}

/** What `bind` gives for a library: a class or a reader for each struct and array type in it */
export type Bound<L, E, S extends Shape> = L extends { readonly types: infer T }
  ? {
      readonly [
        K in keyof T as KindOf<L, T[K]> extends "struct" | "array" ? K : never
      ]: S extends "view"
        ? KindOf<L, T[K]> extends "struct"
          ? StructClass<Reads<L, E, K, S>, ParamsFor<L, E, K>, VarsFor<L, K>>
          : Reader<Reads<L, E, K, S>>
        : Reader<Reads<L, E, K, S>, VarsFor<L, K>>
    }
  : never

/** What `bind` gives with an interpretation of your own, whose results TypeScript cannot infer */
export type BoundUnknown<L> = L extends { readonly types: infer T }
  ? {
      readonly [K in keyof T as KindOf<L, T[K]> extends "struct" | "array" ? K : never]: Reader<
        unknown,
        VarsFor<L, K>
      >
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
 * @param interpretation What structs and arrays become: `structView`, `object`, `json`, or one of
 *   your own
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
    const locate: Source["locate"] = (source, exact, vars): Frame => {
      // Checks the source, as other structs do
      if (typeof source !== "object" || source === null) {
        throw new TypeError("Expected a buffer, or a region of one such as a Uint8Array")
      }
      const region = new Struct("buffer" in source ? source : { buffer: source })
      const { [DATAVIEW]: dataView, [OFFSET]: start } = region as unknown as StructInternals
      const space = structByteLength(region)
      const frame = frameOf(plan, dataView, start, space, { ...vars })
      if (exact && frame.byteLength !== space) {
        throw new RangeError(
          `${name} is ${frame.byteLength} bytes, but it is given ${space}. Use readPrefix to read the start of the bytes.`,
        )
      }
      return frame
    }
    bound[name] =
      plan.kind === "struct" && interpretation.entry !== undefined
        ? interpretation.entry(name, make, {
            locate,
            allocate: (params, size) => allocate(plan, params, size),
          })
        : Object.freeze({
            read: (source: StructSource, vars?: object) => make(locate(source, true, vars)),
            readPrefix: (source: StructSource, vars?: object) => make(locate(source, false, vars)),
          })
    known.set(plan, bound[name])
  }
  // For the hooks that take one
  if (interpretation === structView) rememberViews(made)
  return Object.freeze(bound)
}
