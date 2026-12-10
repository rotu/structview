/**
 * @file `wgslLayout`: WGSL's host-shareable types, and struct classes laid out as WGSL lays out a
 *   struct in the `storage` address space (https://www.w3.org/TR/WGSL/#memory-layouts). The
 *   `uniform` address space's extra rules are not checked.
 */

import type { ScalarArray, StructArray } from "./arrays.ts"
import { f16, f32, i32, u32 } from "./fields.ts"
import {
  alignedScalar,
  arrayOf,
  layoutStruct,
  type AlignedClass,
  type AlignedScalar,
  type LayoutArrayClass,
  type LayoutFields,
  type LayoutStructClass,
  type LayoutStructOptions,
  type LayoutType,
} from "./layout.ts"

/** A vector type such as `vec3f`: a live view of its components */
export type WgslVector = AlignedClass<ScalarArray<number>>

/** A matrix type such as `mat3x3f`: a live view of its columns, each a vector */
export type WgslMatrix = AlignedClass<StructArray<ScalarArray<number>>>

type Size = 2 | 3 | 4
type ComponentSuffix = "i" | "u" | "f" | "h"
type FloatSuffix = "f" | "h"

/** WGSL's types, `arrayOf`, and `struct`, from `wgslLayout` */
export type WgslLayout = {
  readonly i32: AlignedScalar<number>
  readonly u32: AlignedScalar<number>
  readonly f32: AlignedScalar<number>
  readonly f16: AlignedScalar<number>
  /**
   * WGSL's `array<T, n>`, each item at a multiple of `T`'s alignment (`vec3f` items are 16 bytes
   * apart): a type, for a field or for an item of another array
   */
  readonly arrayOf: <const Of extends LayoutType>(of: Of, n: number) => LayoutArrayClass<Of>
  /**
   * Define a struct class with these fields, in order, laid out as WGSL lays out a struct: each
   * field at the next multiple of its alignment, and the size rounded up to the largest alignment.
   *
   * @example
   *   const { u32, vec3f, mat2x2f, struct } = wgslLayout()
   *   class Light extends struct({ position: vec3f, kind: u32, transform: mat2x2f }) {}
   *   Light.FIELD_OFFSETS // { position: 0, kind: 12, transform: 16 }
   *   Light.BYTE_LENGTH // 32
   */
  readonly struct: <const Fields extends LayoutFields>(
    fields: Fields,
    options?: LayoutStructOptions<Fields>,
  ) => LayoutStructClass<Fields>
} & {
  /** A vector: `vec3f` is `vec3<f32>`, `vec2h` is `vec2<f16>`, `vec4i` and `vec4u` hold integers */
  readonly [K in `vec${Size}${ComponentSuffix}`]: WgslVector
} & {
  /**
   * A matrix with C columns and R rows (`matCxR`), each column a vector `vecR`: read
   * `m.item(column).item(row)`
   */
  readonly [K in `mat${Size}x${Size}${FloatSuffix}`]: WgslMatrix
}

/** WGSL's memory is little-endian, and has no text */
const WGSL_META = { endian: "little", encoding: "UTF-8" } as const

let cached: WgslLayout | undefined

/**
 * WGSL's host-shareable types (`i32`, `u32`, `f32`, `f16`, vectors such as `vec3f`, and matrices
 * such as `mat4x4f`), and `struct`, which lays out a struct class as WGSL does in the `storage`
 * address space. WGSL's memory is little-endian. Vectors and matrices read as live views: a vector
 * is an array of its components, and a matrix an array of its column vectors. Every call gives the
 * same object, and the same types.
 *
 * @example
 *   const { f32, vec3f, mat4x4f, struct } = wgslLayout()
 *   class Instance extends struct({ model: mat4x4f, color: vec3f, scale: f32 }) {}
 *   const instance = Instance.alloc()
 *   instance.color.set([1, 0.5, 0])
 *   instance.model.item(3).setItem(0, 10) // column 3, row 0: a translation in x
 */
export function wgslLayout(): WgslLayout {
  if (cached !== undefined) return cached
  const scalars = {
    i: alignedScalar("i32", i32, 4),
    u: alignedScalar("u32", u32, 4),
    f: alignedScalar("f32", f32, 4),
    h: alignedScalar("f16", f16, 2),
  } as const
  const layout: Record<string, unknown> = {
    i32: scalars.i,
    u32: scalars.u,
    f32: scalars.f,
    f16: scalars.h,
    arrayOf: <const Of extends LayoutType>(of: Of, n: number): LayoutArrayClass<Of> =>
      arrayOf(of, n),
    struct: <const Fields extends LayoutFields>(
      fields: Fields,
      options?: LayoutStructOptions<Fields>,
    ): LayoutStructClass<Fields> => layoutStruct(fields, {}, WGSL_META, {}, options),
  }
  const sizes = [2, 3, 4] as const
  for (const suffix of ["i", "u", "f", "h"] as const) {
    const scalar = scalars[suffix]
    for (const n of sizes) {
      // vec2 aligns to twice its component, vec3 and vec4 to four times
      layout[`vec${n}${suffix}`] = arrayOf(scalar, n, (n === 2 ? 2 : 4) * scalar.BYTE_LENGTH)
    }
  }
  for (const suffix of ["f", "h"] as const) {
    for (const columns of sizes) {
      for (const rows of sizes) {
        // Columns of vecR, each at a multiple of vecR's alignment
        layout[`mat${columns}x${rows}${suffix}`] = arrayOf(
          layout[`vec${rows}${suffix}`] as WgslVector,
          columns,
        )
      }
    }
  }
  cached = Object.freeze(layout) as WgslLayout
  return cached
}
