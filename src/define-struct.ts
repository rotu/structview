/**
 * @file `defineStruct`: a struct class from property descriptors, such as the field factories'
 *   (`f32(0)`). Its fields keep their own accessors, which read each field at its offset; what the
 *   field factories say about each field also becomes the class's layout information
 *   (`Class[layout]`), as for a struct from a combinator.
 */

import { Struct } from "./core.ts"
import { fieldRecord, type FieldRecord } from "./internals.ts"
import { layout, type AnyMember, type StructInfo } from "./layout.ts"
import { utf8 } from "./members.ts"
import {
  array,
  as,
  bytes,
  classFixedSize,
  legacyArray,
  registerLegacyStruct,
  type LegacyField,
} from "./struct.ts"
import type { Constructor, MixinFromProps, SubclassWithProperties } from "./types.ts"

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
 * The class has layout information, `Class[layout]`, listing each field a field factory made (such
 * as `f32(0)`, `substruct`, or `array`) with its offset and type. Fields of other kinds, such as
 * `fromStruct` ones, are not listed. Its size is its static `BYTE_LENGTH` if it declares one, else
 * where its last field ends, if every field has a fixed size. A class from `defineStruct` can be a
 * member of a struct from a combinator, such as `binary(...).struct`.
 *
 * @param propertyDescriptors Properties to add to subclass instances. If enumerable is not
 *   specified, it will default to true.
 * @returns A new class, inheriting from `Struct`, with the new property descriptors added
 */
export function defineStruct<const Props extends PropertyDescriptorMap>(
  propertyDescriptors: Props,
): SubclassWithProperties<typeof Struct, MixinFromProps<Props>> & {
  readonly [layout]: StructInfo
} {
  function defaultEnumerable(descriptor: PropertyDescriptor) {
    return Object.create(descriptor, { enumerable: { value: descriptor.enumerable ?? true } })
  }
  const newDescriptorEntries = Object.entries(propertyDescriptors).map(([name, value]) => [
    name,
    defaultEnumerable(value),
  ])
  const newDescriptors = Object.fromEntries(newDescriptorEntries) as Props

  const StructClass = subclassWithProperties(Struct, newDescriptors)
  registerLegacyStruct(StructClass, fieldsOf(propertyDescriptors))
  return StructClass as SubclassWithProperties<typeof Struct, MixinFromProps<Props>> & {
    readonly [layout]: StructInfo
  }
}

/** The fields of a struct from `defineStruct` that a field factory describes */
function fieldsOf(descriptors: PropertyDescriptorMap): LegacyField[] {
  const names = new Map<unknown, string>()
  for (const [name, descriptor] of Object.entries(descriptors)) {
    if (!names.has(descriptor)) names.set(descriptor, name)
  }
  const fields: LegacyField[] = []
  for (const [name, descriptor] of Object.entries(descriptors)) {
    const record = fieldRecord(descriptor)
    if (record === undefined) continue
    let type: AnyMember | undefined
    try {
      type = memberOf(record, (d) => names.get(d))
    } catch {
      // A field the core cannot describe, such as a substruct of a class with no known size
      type = undefined
    }
    if (type === undefined) continue
    fields.push({
      name,
      byteOffset: record.byteOffset,
      type,
      readOnly: descriptor.set === undefined && descriptor.writable !== true,
    })
  }
  return fields
}

/**
 * The member type that describes a field, or `undefined` if none can: an array whose length is
 * computed, or a byte count from a field
 */
function memberOf(
  record: FieldRecord,
  nameOf: (descriptor: unknown) => string | undefined,
): AnyMember | undefined {
  switch (record.kind) {
    case "scalar":
      return record.type as AnyMember
    case "bytes":
      return bytes({ length: record.byteLength })
    case "string":
      return as(bytes({ length: record.byteLength }), utf8)
    case "struct": {
      const { type, byteLength } = record
      const size = classFixedSize(type)
      if (byteLength !== undefined && byteLength === size) return type as AnyMember
      return as(bytes({ length: byteLength }), type, { prefix: true })
    }
    case "array": {
      const { length, inBytes, byteStride } = record
      if (typeof length === "number") {
        return array(
          record.of,
          inBytes ? { byteLength: length, byteStride } : { length, byteStride },
        )
      }
      if (length === undefined) return array(record.of, { byteStride })
      // A length from another field of the struct, by its descriptor
      if (inBytes) return undefined
      const name = nameOf(length)
      return name === undefined ? undefined : legacyArray(record.of, name, byteStride)
    }
  }
}
