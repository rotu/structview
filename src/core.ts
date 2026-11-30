/** @file Tools for declaring a binary struct as a class with properties */

import type { AnyStruct, Constructor, MixinFromProps, SubclassWithProperties } from "./types.ts"
import { DataViewGetters as importedDataViewGetters } from "./dataview-fns.ts"
import { defineInspect, fieldValues } from "./inspect.ts"

// Every struct is a DataView internally: `Struct` extends `DataView`, so field accessors can call
// DataView methods on the struct itself, e.g. `DataViewFns.getFloat32(struct, 0, true)`. That avoids
// reading a separate DataView out of the struct, a property load that V8 12 (Node 22) makes slow
// once a field getter has seen more than four struct classes. `Struct.prototype` does not inherit
// from `DataView.prototype` (or anything else), so every property name stays free for fields.

// A module-local alias, not the import itself: see the note on imported bindings in fields.ts
const DataViewGetters = importedDataViewGetters

/**
 * `DataView`, typed as a constructor of objects with none of DataView's methods. `Struct` extends
 * it to get a DataView's internal slots, without inheriting its API.
 */
const DataViewInternals: new (
  buffer: ArrayBufferLike,
  byteOffset?: number,
  byteLength?: number,
) => object = DataView

/** The buffer of a struct, like `DataView.prototype.buffer` */
export function structBuffer(struct: AnyStruct): ArrayBufferLike {
  return DataViewGetters.buffer(struct)
}
/** Where a struct starts in its buffer, like `DataView.prototype.byteOffset` */
export function structByteOffset(struct: AnyStruct): number {
  return DataViewGetters.byteOffset(struct)
}
/** The length in bytes of a struct, like `DataView.prototype.byteLength` */
export function structByteLength(struct: AnyStruct): number {
  return DataViewGetters.byteLength(struct)
}

/**
 * DataViews with methods, over the same memory as each struct, for `structDataView`. Kept here
 * rather than in a field of the struct: an extra field makes every struct slower to construct.
 */
const dataViews = new WeakMap<AnyStruct, DataView>()

/**
 * Get a DataView of a struct's memory. It is created on first use and then reused.
 *
 * @param struct
 * @returns
 */
export function structDataView(struct: AnyStruct): DataView {
  let dv = dataViews.get(struct)
  if (dv === undefined) {
    // Throws a TypeError if `struct` is not a struct
    dv = new DataView(structBuffer(struct), structByteOffset(struct), structByteLength(struct))
    dataViews.set(struct, dv)
  }
  return dv
}
/**
 * Helper method to create a view of a contiguous subregion of a Struct's memory
 *
 * @param struct
 * @param start Byte offset to start
 * @param end Byte offset of the end of the subrange
 * @returns Region of the given struct.
 */
export function structBytes(struct: AnyStruct, start?: number, end?: number): Uint8Array {
  start ??= 0
  end ??= structByteLength(struct)
  return new Uint8Array(structBuffer(struct), structByteOffset(struct) + start, end - start)
}

/**
 * Base class for a structured binary object Note there are no predeclared string-keyed properties -
 * all property names are reserved for user-defined fields
 */
export class Struct extends DataViewInternals {
  static {
    Object.setPrototypeOf(this.prototype, null)
    // A data property, like `DataView.prototype[Symbol.toStringTag]`. A string literal, not
    // `Struct.name`, which changes when an app's bundler renames classes.
    Object.defineProperty(this.prototype, Symbol.toStringTag, {
      value: "Struct",
      configurable: true,
    })
    // `util.inspect(struct)` and `console.log(struct)` show its fields. Without this, Node's inspect
    // sees a DataView's internal slots, then shows buffer, byteOffset and byteLength as undefined.
    defineInspect(this.prototype, (self) => ({ kind: "fields", fields: fieldValues(self) }))
  }

  /** `"Struct"`, for `Object.prototype.toString`. Defined in the static block above. */
  declare readonly [Symbol.toStringTag]: string

  /**
   * Size in bytes of a struct of this class, if it has a fixed size. A subclass declares it, as in
   * `static BYTE_LENGTH = 16`: `defineStruct` does not work it out from the fields. `alloc` uses it
   * as the default size, `defineArray` as the default `byteStride`, and `substruct` as the default
   * length of the field.
   */
  declare static readonly BYTE_LENGTH?: number
  /** Default `maxByteLength` for `alloc`, if a subclass declares one */
  declare static readonly MAX_BYTE_LENGTH?: number

  /**
   * Create a new instance of this Struct in a newly allocated buffer
   *
   * @param args Options for allocation. Note that if the class does not have a static BYTE_LENGTH
   *   property, you _must_ provide a byteLength here.
   * @returns
   */
  static alloc<T extends Struct>(
    this: { new ({ buffer }: { readonly buffer: ArrayBufferLike }): T },
    args?: { byteLength?: number; maxByteLength?: number },
  ): T {
    const byteLength = args?.byteLength ?? Reflect.get(this, "BYTE_LENGTH")
    const maxByteLength = args?.maxByteLength ?? Reflect.get(this, "MAX_BYTE_LENGTH")

    if (typeof byteLength !== "number") {
      throw new TypeError(
        "Cannot allocate struct - its class must have a static BYTE_LENGTH property",
      )
    }
    const buffer = new ArrayBuffer(byteLength, { maxByteLength })
    return new this({ buffer })
  }

  static toDataView(o: Struct): DataView {
    return structDataView(o)
  }

  /**
   * Create a new Struct
   *
   * @remarks
   *   The reason we don't use a positional argument for `byteLength` is because it's confusing -
   *   TypedArray constructors take a `length` argument that is in elements, not bytes. Another
   *   reason is because this allows you to pass in a `DataView` or a `TypedArray` directly to
   *   reinterpret its memory as a struct. Instead of passing an undefined `buffer` property,
   *   consider using the `.alloc` static method.
   * @param arg Options for creating the struct. If options has a `.buffer` property, we will use
   *   that as the backing memory (e.g. any TypedArray or DataView). If options has no `.buffer`
   *   property but has a `.byteLength`, we will allocate a new buffer for the object.
   */
  constructor(
    arg:
      | {
          readonly buffer: ArrayBufferLike
          readonly byteOffset?: number
          readonly byteLength?: number
        }
      | { readonly buffer?: undefined; readonly byteOffset?: number; readonly byteLength: number },
  ) {
    if (typeof arg !== "object" || arg === null) {
      throw new TypeError("Expected argument to be an object")
    }
    const { byteOffset, byteLength } = arg
    let buffer: ArrayBufferLike
    if (arg.buffer) {
      buffer = arg.buffer
    } else if (typeof byteLength === "number") {
      buffer = new ArrayBuffer(byteLength + (byteOffset ?? 0))
    } else {
      throw new TypeError("Must provide either {buffer} or {byteLength}")
    }
    super(buffer, byteOffset, byteLength)
    // Without a byteLength, a struct over a resizable or growable buffer tracks the buffer's length.
    // A DataView made later from the struct's current byteLength would not, so make it now.
    if (byteLength === undefined && isResizable(buffer)) {
      dataViews.set(this, new DataView(buffer, byteOffset))
    }
  }
}

function isResizable(buffer: ArrayBufferLike): boolean {
  return Boolean(
    (buffer as { resizable?: boolean }).resizable || (buffer as { growable?: boolean }).growable,
  )
}

/**
 * Subclass a type by adding the given property descriptors
 *
 * @param ctor Constructor for the base class
 * @param propertyDescriptors Properties to add to subclass instances
 * @returns A new class, inheriting from the base class, with the new property descriptors added
 */
function subclassWithProperties<
  const Ctor extends Constructor<object>,
  const Props extends PropertyDescriptorMap,
>(ctor: Ctor, propertyDescriptors: Props): SubclassWithProperties<Ctor, MixinFromProps<Props>> {
  return class extends ctor {
    static {
      Object.defineProperties(this.prototype, propertyDescriptors)
    }
  } as SubclassWithProperties<Ctor, MixinFromProps<Props>>
}

/**
 * Subclass struct by adding the given property descriptors
 *
 * @param propertyDescriptors Properties to add to subclass instances. If enumerable is not
 *   specified, it will default to true.
 * @returns A new class, inheriting from `Struct`, with the new property descriptors added
 */
export function defineStruct<const Props extends PropertyDescriptorMap>(
  propertyDescriptors: Props,
): SubclassWithProperties<typeof Struct, MixinFromProps<Props>> {
  function defaultEnumerable(descriptor: PropertyDescriptor) {
    return Object.create(descriptor, { enumerable: { value: descriptor.enumerable ?? true } })
  }
  const newDescriptorEntries = Object.entries(propertyDescriptors).map(([name, value]) => [
    name,
    defaultEnumerable(value),
  ])
  const newDescriptors = Object.fromEntries(newDescriptorEntries) as Props

  return subclassWithProperties(Struct, newDescriptors)
}
