/**
 * @file Struct classes laid out by a language's rules: each type has a size and an alignment, and
 *   `layoutStruct` places each field at the next offset its alignment allows, as a C compiler or a
 *   WGSL shader does. `cLayout` (c.ts), `wgslLayout` (wgsl.ts), and `kaitaiLayout`
 *   (kaitai-layout.ts) give the types and rules of each language. What a layout decides is kept on
 *   the class, as `BYTE_LENGTH`, `ALIGNMENT`, and `FIELD_OFFSETS`. A type can depend on its meta
 *   (`LayoutMeta`): the byte order and text encoding of where it is used, as a Kaitai Struct type's
 *   `u4` and `str` depend on its `meta`. Such a type is made with its language's defaults, so it
 *   can be used on its own, and is remade, once per meta, when it is a field of a struct with other
 *   meta (`inMeta`). A struct class is remade as a subclass of itself, with the accessors for that
 *   meta, so its methods and `instanceof` still apply. Byte order and encoding never change a
 *   type's size, so offsets stay the same.
 */

import { defineArray, type ScalarArray, type StructArray, type StructClass } from "./arrays.ts"
import { defineStruct, Struct } from "./core.ts"
import { fromDataView, substruct } from "./fields.ts"
import type {
  ReadOnlyAccessorDescriptor,
  ScalarField,
  ScalarType,
  StructPropertyDescriptor,
  SubclassWithProperties,
} from "./types.ts"

// -----------------------------------------------------------------------------------------------
// Meta

/** What a type's encoding depends on, besides its own definition */
export type LayoutMeta = {
  /** Byte order of multi-byte numbers */
  readonly endian: "little" | "big"
  /** Character encoding of text, as Kaitai Struct names it: `"UTF-8"` or `"ASCII"` */
  readonly encoding: string
}

/** How a meta-dependent type is remade for other meta */
interface MetaEntry {
  /** The meta the type was made with */
  readonly meta: LayoutMeta
  /** The meta the type sets itself, which no other meta overrides */
  readonly pinned: Partial<LayoutMeta>
  /** Make the type again for `meta`. `self` is the type in use: a subclass, for a struct class. */
  readonly remake: (meta: LayoutMeta, self: object) => object
  /** The type this one was remade from, if it was */
  readonly origin?: object
}

const entries = new WeakMap<object, MetaEntry>()
/** Each type's remade versions, by meta */
const remade = new WeakMap<object, Map<string, object>>()

function metaKey(meta: LayoutMeta): string {
  return `${meta.endian}/${meta.encoding}`
}

/**
 * Register `type` as made with `meta`, to be remade with `remake` for other meta. `pinned` is the
 * meta it sets itself. Returns `type`.
 */
export function dependsOnMeta<T extends object>(
  type: T,
  meta: LayoutMeta,
  pinned: Partial<LayoutMeta>,
  remake: (meta: LayoutMeta, self: object) => object,
): T {
  entries.set(type, { meta, pinned, remake })
  return type
}

/** The meta entry of `type`, or of the class it extends, if it depends on meta */
function entryOf(type: unknown): MetaEntry | undefined {
  if (typeof type !== "object" && typeof type !== "function") return undefined
  for (let t = type as object | null; t !== null; t = Object.getPrototypeOf(t) as object | null) {
    const entry = entries.get(t)
    if (entry !== undefined) return entry
    // Only classes inherit an entry, from the class they extend
    if (typeof t !== "function") return undefined
  }
  return undefined
}

/** Whether `type` depends on meta */
export function isMetaDependent(type: unknown): boolean {
  return entryOf(type) !== undefined
}

/** The meta that `type` sets itself, if it depends on meta */
export function pinnedMetaOf(type: unknown): Partial<LayoutMeta> {
  return entryOf(type)?.pinned ?? {}
}

/**
 * `type` for use where the meta is `meta`: `type` itself if it does not depend on meta or was made
 * with the same, else a version remade for it (with the meta `type` sets itself kept), made once
 */
export function inMeta<T>(type: T, meta: LayoutMeta): T {
  const entry = entryOf(type)
  if (entry === undefined) return type
  const target: LayoutMeta = { ...meta, ...entry.pinned }
  if (metaKey(target) === metaKey(entry.meta)) return type
  // Remake from the type this one was remade from, so versions of versions are not made
  const own = entries.get(type as object)
  const origin = (own?.origin ?? type) as object
  if (metaKey(target) === metaKey((entryOf(origin) ?? entry).meta)) return origin as T
  let byMeta = remade.get(origin)
  if (byMeta === undefined) {
    byMeta = new Map()
    remade.set(origin, byMeta)
  }
  const key = metaKey(target)
  let result = byMeta.get(key)
  if (result === undefined) {
    result = entry.remake(target, origin)
    entries.set(result, { ...entry, meta: target, origin })
    byMeta.set(key, result)
  }
  return result as T
}

// -----------------------------------------------------------------------------------------------
// Types

/** A type's layout: its size in bytes, and the alignment its offset must be a multiple of */
export type Aligned = {
  /** Size in bytes */
  readonly BYTE_LENGTH: number
  /** Alignment in bytes: a power of two. A field of this type starts at a multiple of it. */
  readonly ALIGNMENT: number
}

/**
 * A field factory of fixed size with an alignment: called with a byte offset, it gives the field's
 * property descriptor. A scalar type such as `uint32_t` is one; so is a Kaitai `str(8)`.
 */
export type AlignedField<T> = ((fieldOffset: number) => StructPropertyDescriptor<T>) & Aligned

/** A scalar type with an alignment, such as `uint32_t` or `f32`: a field factory and a scalar type */
export type AlignedScalar<T> = ScalarField<T> & { readonly ALIGNMENT: number }

/**
 * A struct class with an alignment and a fixed size, such as a vector, a matrix, an array from
 * `arrayOf`, or a class from `struct`
 */
export type AlignedClass<Instance extends object> = (new (
  arg: ConstructorParameters<typeof Struct>[0],
) => Instance) &
  Aligned & { readonly prototype: Struct }

/** What a field of a laid-out struct, or an item of a laid-out array, can be */
export type LayoutType = AlignedField<any> | AlignedClass<object>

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

/** Whether a field of type `F` can be assigned: a scalar or text, not a view */
type IsWritable<F> = F extends (fieldOffset: number) => infer D
  ? D extends ReadOnlyAccessorDescriptor<any>
    ? false
    : true
  : false

/** The value of a field of type `F`: a value for a scalar, else a live view */
type FieldValue<F> = F extends (fieldOffset: number) => StructPropertyDescriptor<infer T>
  ? T
  : F extends new (arg: never) => infer Item
    ? Item
    : never

/**
 * The fields of a laid-out struct's instances: scalars and text can be read and written; the rest
 * (struct, vector, matrix, array, and bytes fields) are read-only views, changed through what they
 * give
 */
export type LayoutStructInstance<Fields> = {
  -readonly [K in keyof Fields as IsWritable<Fields[K]> extends true ? K : never]: FieldValue<
    Fields[K]
  >
} & {
  readonly [K in keyof Fields as IsWritable<Fields[K]> extends true ? never : K]: FieldValue<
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

/**
 * The size and alignment of a layout type, or `undefined` if it is not one: a field factory, a
 * scalar type, or a struct class, with a fixed `BYTE_LENGTH` and an `ALIGNMENT`
 */
export function layoutOf(type: unknown): { size: number; alignment: number } | undefined {
  const isField =
    (typeof type === "function" && !isStructClass(type)) ||
    (typeof type === "object" &&
      type !== null &&
      typeof Reflect.get(type, "decode") === "function" &&
      typeof Reflect.get(type, "encode") === "function")
  if (!isField && !isStructClass(type)) return undefined
  const size = Reflect.get(type, "BYTE_LENGTH") as unknown
  const alignment = Reflect.get(type, "ALIGNMENT") as unknown
  if (!(typeof size === "number" && Number.isSafeInteger(size) && size > 0)) return undefined
  if (!isPowerOfTwo(alignment)) return undefined
  return { size, alignment }
}

/** The size and alignment of a layout type, checked, or a `TypeError` naming `what` */
function checkedLayoutOf(type: unknown, what: string): { size: number; alignment: number } {
  const layout = layoutOf(type)
  if (layout !== undefined) return layout
  if (!(typeof type === "function" || (typeof type === "object" && type !== null))) {
    throw new TypeError(`${what} must be a field type such as f32, or a struct class`)
  }
  const size = Reflect.get(type, "BYTE_LENGTH") as unknown
  throw new TypeError(
    typeof size === "number" && size > 0
      ? `${what} has no ALIGNMENT, or it is not a power of two`
      : `${what} has no fixed BYTE_LENGTH`,
  )
}

/** The property descriptor of a field of `type` at `offset` */
function fieldDescriptor(type: unknown, offset: number, size: number): PropertyDescriptor {
  if (isStructClass(type)) return substruct(type, offset, size)
  if (typeof type === "function") return (type as AlignedField<unknown>)(offset)
  return fromDataView(type as ScalarType<unknown>)(offset)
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
 * A scalar type whose byte order is its meta's: `little` or `big`, made for `meta` and remade for
 * other meta, as Kaitai's `u4` is `u4le` or `u4be` by the type it is in
 */
export function endianScalar<T>(
  name: string,
  little: ScalarType<T>,
  big: ScalarType<T>,
  alignment: number,
  meta: LayoutMeta,
): AlignedScalar<T> {
  const make = (m: LayoutMeta): AlignedScalar<T> =>
    alignedScalar(name, m.endian === "big" ? big : little, alignment)
  return dependsOnMeta(make(meta), meta, {}, make)
}

/**
 * The class of an array of `length` items of `of`, each at a multiple of its alignment: the items
 * are `of`'s size rounded up to its alignment apart, and the array's size is a whole number of
 * those strides. `alignment` overrides the array's own alignment, as a WGSL vector's is. If `of`
 * depends on meta, so does the array.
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
  const item = checkedLayoutOf(of, "An array's item type")
  if (!isStructClass(of) && typeof Reflect.get(of, "decode") !== "function") {
    throw new TypeError("An array's item type must be a scalar type or a struct class")
  }
  const byteStride = roundUp(item.size, item.alignment)
  const make = (itemType: LayoutType): LayoutArrayClass<Of> => {
    const ArrayClass = defineArray({
      of: itemType as unknown as ScalarType<unknown>,
      length,
      byteStride,
    }) as unknown as LayoutArrayClass<Of>
    defineStatic(ArrayClass, "ALIGNMENT", alignment ?? item.alignment)
    return ArrayClass
  }
  const ArrayClass = make(of)
  const itemEntry = entryOf(of)
  if (itemEntry === undefined) return ArrayClass
  return dependsOnMeta(ArrayClass, itemEntry.meta, itemEntry.pinned, (m) => make(inMeta(of, m)))
}

/** A struct class's fields: each one's type and offset, for remaking it for other meta */
type PlacedField = { readonly name: string; readonly type: unknown; readonly offset: number }

function fieldDescriptors(
  placed: readonly PlacedField[],
  meta: LayoutMeta,
  fieldDocs: Readonly<Record<string, string | undefined>>,
): Record<string, PropertyDescriptor & { readonly doc?: string }> {
  const descriptors: Record<string, PropertyDescriptor & { readonly doc?: string }> = {}
  for (const { name, type, offset } of placed) {
    const own = inMeta(type, meta)
    const descriptor = fieldDescriptor(own, offset, checkedLayoutOf(own, name).size)
    const doc = fieldDocs[name]
    descriptors[name] = doc === undefined ? descriptor : { ...descriptor, doc }
  }
  return descriptors
}

/**
 * Define a struct class from its fields' types, each at the next offset its alignment allows, by
 * the rules of C and WGSL: the struct is aligned to the largest alignment of its fields, and its
 * size is rounded up to that alignment, so that arrays of it line up.
 *
 * `meta` is the meta its fields are made for: the language's defaults, overridden by `pinned`, the
 * meta the struct sets itself. If a field depends on meta, so does the struct: used as a field of a
 * struct with other meta (except what it pins), it is remade as a subclass with fields for that.
 */
export function layoutStruct<const Fields extends LayoutFields>(
  fields: Fields,
  rules: LayoutRules,
  meta: LayoutMeta,
  pinned: Partial<LayoutMeta>,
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
  const own: LayoutMeta = { ...meta, ...pinned }

  const placed: PlacedField[] = []
  const offsets: Record<string, number> = {}
  let position = 0
  let alignment = align
  let dependent = false
  for (const name of names) {
    if (/^(0|[1-9]\d*)$/.test(name)) {
      throw new TypeError(`Field name ${name} looks like an index, which objects put first`)
    }
    const type = fields[name] as unknown
    const { size, alignment: fieldAlignment } = checkedLayoutOf(type, name)
    const offset = packed ? position : roundUp(position, fieldAlignment)
    if (!packed) alignment = Math.max(alignment, fieldAlignment)
    placed.push({ name, type, offset })
    offsets[name] = offset
    position = offset + size
    dependent ||= isMetaDependent(type)
  }

  const StructClass = defineStruct(
    fieldDescriptors(placed, own, fieldDocs),
    options.doc === undefined ? undefined : { doc: options.doc },
  )
  defineStatic(StructClass, "ALIGNMENT", alignment)
  defineStatic(StructClass, "BYTE_LENGTH", roundUp(position, alignment))
  defineStatic(StructClass, "FIELD_OFFSETS", Object.freeze(offsets))
  if (dependent) {
    dependsOnMeta(StructClass, own, pinned, (m, self) => {
      // A subclass of the class in use, with the fields remade for `m`: offsets, statics, docs,
      // and methods are inherited
      const Self = self as new (...args: never[]) => object
      const Remade = class extends Self {}
      Object.defineProperty(Remade, "name", { value: Self.name })
      const descriptors = fieldDescriptors(placed, m, {})
      for (const descriptor of Object.values(descriptors)) descriptor.enumerable ??= true
      Object.defineProperties(Remade.prototype, descriptors)
      return Remade
    })
  }
  return StructClass as unknown as LayoutStructClass<Fields>
}
