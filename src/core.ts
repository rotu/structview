/** @file Tools for declaring a binary struct as a class with properties */

import type { Constructor, MixinFromProps, SubclassWithProperties } from "./types.ts"
import { defineInspect, fieldValues } from "./inspect.ts"
import {
  DATAVIEW as importedDATAVIEW,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
  bufferDataView as importedBufferDataView,
  byteLengthOf as importedByteLengthOf,
  type StructInternals,
} from "./internals.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const LENGTH: typeof importedLENGTH = importedLENGTH
const bufferDataView = importedBufferDataView
const byteLengthOf = importedByteLengthOf

// A struct is a plain object holding a DataView of its whole buffer, where it starts in that
// DataView, and its length (see internals.ts). Field accessors call the DataView's methods. The
// DataView is shared by every struct over the same buffer, so making a struct makes no DataView:
// creating a DataView is far slower than creating a small object, and V8 can often skip creating
// a struct altogether. `Struct.prototype` inherits from nothing, so every property name stays free
// for fields; the library's own properties have symbol keys.

/** The buffer of a struct, like `DataView.prototype.buffer` */
export function structBuffer(struct: Struct): ArrayBufferLike {
  return (struct as unknown as StructInternals)[DATAVIEW].buffer
}
/** Where a struct starts in its buffer, like `DataView.prototype.byteOffset` */
export function structByteOffset(struct: Struct): number {
  return (struct as unknown as StructInternals)[OFFSET]
}
/** The length in bytes of a struct, like `DataView.prototype.byteLength` */
export function structByteLength(struct: Struct): number {
  return byteLengthOf(struct as unknown as StructInternals)
}

/** DataViews of exactly each struct's memory, for `structDataView` */
const dataViews = new WeakMap<Struct, DataView>()

/**
 * Get a DataView of exactly a struct's memory: offset 0 of the DataView is the start of the struct.
 * It is created on first use and then reused. Without a fixed length, over a resizable buffer, it
 * follows the buffer's length, as the struct does.
 *
 * @param struct
 * @returns
 */
export function structDataView(struct: Struct): DataView {
  let dv = dataViews.get(struct)
  if (dv === undefined) {
    const s = struct as unknown as StructInternals
    // Throws a TypeError if `struct` is not a struct
    dv = new DataView(s[DATAVIEW].buffer, s[OFFSET], s[LENGTH])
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
export function structBytes(struct: Struct, start?: number, end?: number): Uint8Array {
  const s = struct as unknown as StructInternals
  start ??= 0
  end ??= byteLengthOf(s)
  return new Uint8Array(s[DATAVIEW].buffer, s[OFFSET] + start, end - start)
}

/**
 * Base class for a structured binary object Note there are no predeclared string-keyed properties -
 * all property names are reserved for user-defined fields
 */
export class Struct {
  static {
    Object.setPrototypeOf(this.prototype, null)
    // A data property, like `DataView.prototype[Symbol.toStringTag]`. A string literal, not
    // `Struct.name`, which changes when an app's bundler renames classes.
    Object.defineProperty(this.prototype, Symbol.toStringTag, {
      value: "Struct",
      configurable: true,
    })
    // `util.inspect(struct)` and `console.log(struct)` show its fields, which are getters on the
    // prototype. Without this, Node's inspect would show only the library's symbol-keyed properties.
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
    // Throws a TypeError if `buffer` is not an ArrayBuffer or SharedArrayBuffer
    const dataView = bufferDataView(buffer)
    const offset = byteOffset ?? 0
    // The same checks as the DataView constructor
    if (!(Number.isSafeInteger(offset) && offset >= 0)) {
      throw new RangeError("byteOffset must be a non-negative integer")
    }
    const bufferLength = dataView.byteLength
    if (offset > bufferLength) {
      throw new RangeError("byteOffset is past the end of the buffer")
    }
    if (byteLength !== undefined) {
      if (!(Number.isSafeInteger(byteLength) && byteLength >= 0)) {
        throw new RangeError("byteLength must be a non-negative integer")
      }
      if (offset + byteLength > bufferLength) {
        throw new RangeError("byteOffset + byteLength is past the end of the buffer")
      }
    }
    const self = this as unknown as StructInternals
    self[DATAVIEW] = dataView
    self[OFFSET] = offset
    // Without a byteLength, the struct runs to the end of the buffer. Only a resizable or growable
    // buffer can change length, so only there is the length left to be read on each use.
    self[LENGTH] = byteLength ?? (isResizable(buffer) ? undefined : bufferLength - offset)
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
 * The key of a class's decorator metadata: `Symbol.metadata` where the engine has it (or a polyfill
 * defined it before this module loaded), otherwise the registered symbol
 * `Symbol.for("Symbol.metadata")`. Read when a struct class is defined.
 */
function metadataKey(): symbol {
  return (Symbol as { readonly metadata?: symbol }).metadata ?? Symbol.for("Symbol.metadata")
}

/** Where a struct class's metadata object keeps its docs */
const DOCS: unique symbol = Symbol("structview.docs")

/** Documentation of a struct class and its fields, from `defineStruct` */
export type StructDocs = {
  /** The class's documentation, from `defineStruct`'s `doc` option */
  readonly doc?: string
  /** Each documented field's documentation, from the `doc` of its descriptor */
  readonly fields: Readonly<Record<string, string>>
}

/** Options for `defineStruct` */
export type DefineStructOptions = {
  /** Documentation of the struct as a whole. See `structDocs`. */
  readonly doc?: string
}

/**
 * The documentation of a struct class: its own `doc`, and the `doc` of each field descriptor given
 * to `defineStruct`. A subclass, such as `class Foo extends defineStruct(...) {}`, has the docs of
 * the class it extends.
 *
 * The docs are kept in the class's decorator metadata (`Foo[Symbol.metadata]`), which decorators on
 * a subclass inherit through `context.metadata`. Where the engine has no `Symbol.metadata`, the key
 * is `Symbol.for("Symbol.metadata")`.
 *
 * @example
 *   class Header extends defineStruct(
 *     { version: { ...u32(4), doc: "Container format version: 2" } },
 *     { doc: "Binary glTF header" },
 *   ) {}
 *   structDocs(Header) // { doc: "Binary glTF header", fields: { version: "Container format version: 2" } }
 *
 * @returns The docs, or `undefined` if the class (and every class it extends) has none
 */
export function structDocs(
  ctor: abstract new (...args: never[]) => unknown,
): StructDocs | undefined {
  const metadata = (ctor as unknown as Record<symbol, Record<symbol, unknown> | null | undefined>)[
    metadataKey()
  ]
  return (metadata?.[DOCS] as StructDocs | undefined) ?? undefined
}

/**
 * Subclass struct by adding the given property descriptors
 *
 * @param propertyDescriptors Properties to add to subclass instances. If enumerable is not
 *   specified, it will default to true. A descriptor may have a `doc` string documenting its field;
 *   see `structDocs`.
 * @param options `doc`: documentation of the struct as a whole
 * @returns A new class, inheriting from `Struct`, with the new property descriptors added
 */
export function defineStruct<const Props extends PropertyDescriptorMap>(
  propertyDescriptors: Props,
  options?: DefineStructOptions,
): SubclassWithProperties<typeof Struct, MixinFromProps<Props>> {
  function defaultEnumerable(descriptor: PropertyDescriptor) {
    return Object.create(descriptor, { enumerable: { value: descriptor.enumerable ?? true } })
  }
  const fieldDocs: Record<string, string> = {}
  const newDescriptorEntries = Object.entries(propertyDescriptors).map(([name, value]) => {
    const doc = (value as { readonly doc?: unknown }).doc
    if (doc !== undefined) {
      if (typeof doc !== "string") throw new TypeError(`doc of field ${name} must be a string`)
      fieldDocs[name] = doc
    }
    return [name, defaultEnumerable(value)]
  })
  const newDescriptors = Object.fromEntries(newDescriptorEntries) as Props

  const result = subclassWithProperties(Struct, newDescriptors)
  const doc = options?.doc
  if (doc !== undefined && typeof doc !== "string") throw new TypeError("doc must be a string")
  if (doc !== undefined || Object.keys(fieldDocs).length > 0) {
    const key = metadataKey()
    const inherited = (Struct as unknown as Record<symbol, object | undefined>)[key] ?? null
    const metadata = Object.create(inherited) as Record<symbol, unknown>
    metadata[DOCS] = Object.freeze({
      ...(doc === undefined ? {} : { doc }),
      fields: Object.freeze(fieldDocs),
    })
    Object.defineProperty(result, key, { value: metadata, configurable: true, writable: true })
  }
  return result
}
