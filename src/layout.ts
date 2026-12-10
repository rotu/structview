/**
 * @file Struct classes laid out by a language's rules: each type has a size and an alignment, and
 *   `layoutStruct` places each field at the next offset its alignment allows, as a C compiler or a
 *   WGSL shader does. `cLayout` (c.ts) and `wgslLayout` (wgsl.ts) give the types and rules of each
 *   language. Every type here has a fixed size: what a layout decides is kept on the class, as
 *   `BYTE_LENGTH`, `ALIGNMENT`, and `FIELD_OFFSETS`.
 */

import { defineArray, type ScalarArray, type StructArray, type StructClass } from "./arrays.ts"
import { defineStruct, Struct } from "./core.ts"
import { fromDataView, substruct } from "./fields.ts"
import type {
  ScalarField,
  ScalarType,
  StructPropertyDescriptor,
  SubclassWithProperties,
} from "./types.ts"

/** A type's layout: its size in bytes, and the alignment its offset must be a multiple of */
export type Aligned = {
  /** Size in bytes */
  readonly BYTE_LENGTH: number
  /** Alignment in bytes: a power of two. A field of this type starts at a multiple of it. */
  readonly ALIGNMENT: number
}

/** A scalar type with an alignment, such as `uint32_t` or `f32`: a field factory and a scalar type */
export type AlignedScalar<T> = ScalarField<T> & { readonly ALIGNMENT: number }

/**
 * A struct class with an alignment and a fixed size, such as a vector, a matrix, an array from
 * `arrayOf`, or a class from `struct`
 */
export type AlignedClass<Instance extends object> = (new (
  arg: ConstructorParameters<typeof Struct>[0],
) => Instance) &
  Aligned

/** What a field of a laid-out struct, or an item of a laid-out array, can be */
export type LayoutType = AlignedScalar<any> | AlignedClass<object>

/** The fields of a laid-out struct, by name, in order */
export type LayoutFields = { readonly [name: string]: LayoutType }

/** The array that an `arrayOf(of, n)` type gives: values for a scalar `of`, else views */
export type LayoutArray<Of> =
  Of extends ScalarType<infer T>
    ? ScalarArray<T>
    : Of extends (new (arg: never) => infer Item extends object)
      ? StructArray<Item>
      : never

/** The class of an array from `arrayOf(of, n)` */
export type LayoutArrayClass<Of extends LayoutType> = AlignedClass<LayoutArray<Of>> & {
  /**
   * Create an array in a newly allocated buffer, `BYTE_LENGTH` long unless `byteLength` is given.
   * See `Struct.alloc`.
   */
  alloc<T>(
    this: new (arg: { readonly buffer: ArrayBufferLike }) => T,
    args?: { byteLength?: number; maxByteLength?: number },
  ): T
}

/** The value of a field of type `F`: a value for a scalar, else a live view */
type FieldValue<F> =
  F extends ScalarType<infer T> ? T : F extends new (arg: never) => infer Item ? Item : never

/**
 * The fields of a laid-out struct's instances: scalars can be read and written; the rest (struct,
 * vector, matrix, and array fields) are read-only views, changed through what they give
 */
export type LayoutStructInstance<Fields> = {
  -readonly [K in keyof Fields as Fields[K] extends ScalarType<any> ? K : never]: FieldValue<
    Fields[K]
  >
} & {
  readonly [K in keyof Fields as Fields[K] extends ScalarType<any> ? never : K]: FieldValue<
    Fields[K]
  >
}

/** A struct class from a layout's `struct` */
export type LayoutStructClass<Fields> = SubclassWithProperties<
  typeof Struct,
  LayoutStructInstance<Fields>
> & {
  /** Alignment in bytes: the largest of its fields', unless packed or raised with `align` */
  readonly ALIGNMENT: number
  /** Size in bytes, a multiple of `ALIGNMENT`, like C's `sizeof` and WGSL's `SizeOf` */
  readonly BYTE_LENGTH: number
  /** Where each field starts, in bytes from the start of the struct */
  readonly FIELD_OFFSETS: { readonly [K in keyof Fields]: number }
}

/** Options for a laid-out struct, in any language */
export type LayoutStructOptions<Fields> = {
  /** Documentation of the struct as a whole. See `structDocs`. */
  readonly doc?: string
  /** Each field's documentation, by name. See `structDocs`. */
  readonly fieldDocs?: { readonly [K in keyof Fields]?: string }
}

/** How a language lays out a struct */
export type LayoutRules = {
  /** Whether to ignore every field's alignment, so that no padding goes between fields */
  readonly packed?: boolean
  /** The least alignment of the struct itself: a power of two */
  readonly align?: number
}

function isPowerOfTwo(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0
}

function roundUp(n: number, alignment: number): number {
  return Math.ceil(n / alignment) * alignment
}

function isStructClass(type: unknown): type is StructClass<object> {
  return typeof type === "function" && type.prototype instanceof Struct
}

/** The size and alignment of a layout type, checked, or a `TypeError` naming `what` */
function layoutOf(type: unknown, what: string): { size: number; alignment: number } {
  const isScalar =
    (typeof type === "function" || (typeof type === "object" && type !== null)) &&
    typeof Reflect.get(type, "decode") === "function" &&
    typeof Reflect.get(type, "encode") === "function"
  if (!isScalar && !isStructClass(type)) {
    throw new TypeError(`${what} must be a scalar type such as f32, or a struct class`)
  }
  const size = Reflect.get(type, "BYTE_LENGTH") as unknown
  const alignment = Reflect.get(type, "ALIGNMENT") as unknown
  if (!(typeof size === "number" && Number.isSafeInteger(size) && size > 0)) {
    throw new TypeError(`${what} has no fixed BYTE_LENGTH`)
  }
  if (!isPowerOfTwo(alignment)) {
    throw new TypeError(`${what} has no ALIGNMENT, or it is not a power of two`)
  }
  return { size, alignment }
}

/** Give `ctor` a static data property, like `static key = value` in a class body */
function defineStatic(ctor: object, key: string, value: unknown): void {
  Object.defineProperty(ctor, key, { value, writable: true, enumerable: true, configurable: true })
}

/** A scalar field factory and type with an alignment, named `name`, reading and writing as `base` */
export function alignedScalar<T>(
  name: string,
  base: ScalarType<T>,
  alignment: number,
): AlignedScalar<T> {
  if (!isPowerOfTwo(alignment)) throw new RangeError("alignment must be a power of two")
  const field: (fieldOffset: number) => StructPropertyDescriptor<T> =
    typeof base === "function" ? (base as ScalarField<T>) : fromDataView(base)
  // A method of an object literal, so that the function is named after the type
  const named = {
    [name](fieldOffset: number): StructPropertyDescriptor<T> {
      return field(fieldOffset)
    },
  }[name]!
  return Object.freeze(
    Object.assign(named, {
      BYTE_LENGTH: base.BYTE_LENGTH,
      decode: base.decode,
      encode: base.encode,
      ALIGNMENT: alignment,
    }),
  )
}

/**
 * The class of an array of `length` items of `of`, each at a multiple of its alignment: the items
 * are `of`'s size rounded up to its alignment apart, and the array's size is a whole number of
 * those strides. `alignment` overrides the array's own alignment, as a WGSL vector's is.
 */
export function arrayOf<const Of extends LayoutType>(
  of: Of,
  length: number,
  alignment?: number,
): LayoutArrayClass<Of> {
  if (!(Number.isSafeInteger(length) && length > 0)) {
    throw new RangeError("An array's length must be a positive integer")
  }
  if (alignment !== undefined && !isPowerOfTwo(alignment)) {
    throw new RangeError("alignment must be a power of two")
  }
  const item = layoutOf(of, "An array's item type")
  const byteStride = roundUp(item.size, item.alignment)
  const ArrayClass = defineArray({
    of: of as unknown as ScalarType<unknown>,
    length,
    byteStride,
  }) as unknown as LayoutArrayClass<Of>
  defineStatic(ArrayClass, "ALIGNMENT", alignment ?? item.alignment)
  return ArrayClass
}

/**
 * Define a struct class from its fields' types, each at the next offset its alignment allows, by
 * the rules of C and WGSL: the struct is aligned to the largest alignment of its fields, and its
 * size is rounded up to that alignment, so that arrays of it line up.
 */
export function layoutStruct<const Fields extends LayoutFields>(
  fields: Fields,
  rules: LayoutRules,
  options: LayoutStructOptions<Fields> = {},
): LayoutStructClass<Fields> {
  if (typeof fields !== "object" || fields === null) {
    throw new TypeError("A struct's fields must be an object of types, by name")
  }
  const { packed = false, align = 1 } = rules
  if (!isPowerOfTwo(align)) throw new RangeError("align must be a power of two")
  const fieldDocs = (options.fieldDocs ?? {}) as Readonly<Record<string, string | undefined>>
  const names = Object.keys(fields)
  if (names.length === 0) throw new TypeError("A struct must have at least one field")

  const descriptors: Record<string, PropertyDescriptor & { readonly doc?: string }> = {}
  const offsets: Record<string, number> = {}
  let position = 0
  let alignment = align
  for (const name of names) {
    if (/^(0|[1-9]\d*)$/.test(name)) {
      throw new TypeError(`Field name ${name} looks like an index, which objects put first`)
    }
    const type = fields[name] as unknown
    const { size, alignment: fieldAlignment } = layoutOf(type, name)
    const offset = packed ? position : roundUp(position, fieldAlignment)
    if (!packed) alignment = Math.max(alignment, fieldAlignment)
    const descriptor = isStructClass(type)
      ? substruct(type, offset, size)
      : (typeof type === "function"
          ? (type as ScalarField<unknown>)
          : fromDataView(type as ScalarType<unknown>))(offset)
    const doc = fieldDocs[name]
    descriptors[name] = doc === undefined ? descriptor : { ...descriptor, doc }
    offsets[name] = offset
    position = offset + size
  }

  const StructClass = defineStruct(
    descriptors,
    options.doc === undefined ? undefined : { doc: options.doc },
  )
  defineStatic(StructClass, "ALIGNMENT", alignment)
  defineStatic(StructClass, "BYTE_LENGTH", roundUp(position, alignment))
  defineStatic(StructClass, "FIELD_OFFSETS", Object.freeze(offsets))
  return StructClass as unknown as LayoutStructClass<Fields>
}
