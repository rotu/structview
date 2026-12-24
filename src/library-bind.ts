/** @file `bind`: a library and an environment, put together to read bytes */

import { Struct, structByteLength } from "./core.ts"
import { DATAVIEW, OFFSET, type StructInternals } from "./internals.ts"
import type { StructSource } from "./layout.ts"
import { interpret, type Interpretation, type Make } from "./library-interpret.ts"
import { structView, type ShapedInterpretation } from "./library-shapes.ts"
import type { Environment, EnvironmentFor, Library, Reads, Shape } from "./library.ts"
import { frameOf, planLibrary, type Plan } from "./library-plan.ts"

/** What reads the structs and arrays of one type of a library */
export interface Reader<T> {
  /**
   * What the interpretation makes of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  read(source: StructSource): T
  /** As `read`, for the start of a `source` that may hold more */
  readPrefix(source: StructSource): T
}

/** What `bind` gives for a library: a reader for each struct and array type in it */
export type Bound<L, E, S extends Shape> = L extends { readonly types: infer T }
  ? {
      readonly [
        K in keyof T as T[K] extends { readonly fields: unknown } | { readonly array: unknown }
          ? K
          : never
      ]: Reader<Reads<L, E, K, S>>
    }
  : never

/** What `bind` gives with an interpretation of your own, whose results TypeScript cannot infer */
export type BoundUnknown<L> = L extends { readonly types: infer T }
  ? {
      readonly [
        K in keyof T as T[K] extends { readonly fields: unknown } | { readonly array: unknown }
          ? K
          : never
      ]: Reader<unknown>
    }
  : never

/**
 * Put a library together with the environment that gives its names their meaning, for reading
 * bytes. Everything that can be checked without bytes is checked now.
 *
 * @example
 *   const library = {
 *     types: {
 *       ...standardTypes,
 *       Point: {
 *         fields: [
 *           { name: "x", type: "u16le" },
 *           { name: "y", type: "u16le" },
 *         ],
 *       },
 *     },
 *   } as const
 *   const { Point } = bind(library, standard)
 *   const p = Point.read(bytes)
 *   p.x += 1
 *   bind(library, standard, object).Point.read(bytes) // { x: 2, y: 3 }
 *
 * @param interpretation What structs and arrays become: `structView`, `object`, `json`, or one of
 *   your own
 * @throws {TypeError} If the library uses what it does not declare, or the environment lacks
 *   something the library needs
 */
export function bind<const L extends Library, const E extends EnvironmentFor<L>>(
  library: L,
  environment: E,
): Bound<L, E, "view">
export function bind<
  const L extends Library,
  const E extends EnvironmentFor<L>,
  const S extends Shape,
>(library: L, environment: E, interpretation: ShapedInterpretation<S>): Bound<L, E, S>
export function bind<const L extends Library, const E extends EnvironmentFor<L>>(
  library: L,
  environment: E,
  interpretation: Interpretation,
): BoundUnknown<L>
export function bind(
  library: Library,
  environment: unknown,
  interpretation: Interpretation = structView,
): unknown {
  const plans = planLibrary(library, environment as Environment)
  const made = new Map<Plan, Make>()
  const readers: Record<string, Reader<unknown>> = {}
  for (const [name, plan] of plans) {
    if (plan.kind === "basic") continue
    const make = interpret(plan, interpretation, made)
    const read = (source: StructSource, exact: boolean): unknown => {
      // Checks the source, as a view of a layout does
      const region = new Struct("buffer" in source ? source : { buffer: source })
      const { [DATAVIEW]: dataView, [OFFSET]: start } = region as unknown as StructInternals
      const space = structByteLength(region)
      const frame = frameOf(plan, dataView, start, space, [])
      if (exact && frame.byteLength !== space) {
        throw new RangeError(
          `${name} is ${frame.byteLength} bytes, but it is given ${space}. Use readPrefix to read the start of the bytes.`,
        )
      }
      return make(frame)
    }
    readers[name] = Object.freeze({
      read: (source: StructSource) => read(source, true),
      readPrefix: (source: StructSource) => read(source, false),
    })
  }
  return Object.freeze(readers)
}
