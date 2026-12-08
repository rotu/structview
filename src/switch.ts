/**
 * @file The `switchOn` field: a field whose type depends on the value of another field, like Kaitai
 *   Struct's `switch-on` or a tagged union in C
 */

import type { StructClass } from "./arrays.ts"
import { structBytes as importedStructBytes } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  OFFSET as importedOFFSET,
  byteLengthOf as importedByteLengthOf,
  viewMaker,
  type StructInternals,
  type ViewMaker,
} from "./internals.ts"
import type { ReadOnlyAccessorDescriptor, ScalarType, StructPropertyDescriptor } from "./types.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const byteLengthOf = importedByteLengthOf
const structBytes = importedStructBytes

/** What a `switchOn` case can be: a struct class (the field gives a view) or a scalar type */
export type SwitchCase = StructClass<object> | ScalarType<unknown>

/** The value a `switchOn` field gives for a case */
export type SwitchCaseValue<Case> =
  Case extends StructClass<infer Item> ? Item : Case extends ScalarType<infer T> ? T : never

/** The cases of a `switchOn` field: by the value of the field it switches on */
export type SwitchCases =
  | ReadonlyMap<unknown, SwitchCase>
  | { readonly [key: string | number]: SwitchCase }

/** The value of a `switchOn` field: one of the cases, or, if none matches, the bytes as they are */
export type SwitchValue<Cases, Default = undefined> =
  | (Cases extends ReadonlyMap<unknown, infer Case>
      ? SwitchCaseValue<Case>
      : SwitchCaseValue<Cases[keyof Cases]>)
  | (Default extends SwitchCase ? SwitchCaseValue<Default> : Uint8Array)

/** A value the struct gives: a number, or a field of the struct such as `u32(0)` */
export type FieldOrValue<T> = T | { readonly get?: () => T }

/** Options for a `switchOn` field */
export type SwitchOnOptions = {
  /**
   * Size of the field in bytes: a number, or a numeric field of the struct (such as `u32(0)`, or
   * one from `fromStruct`). Defaults to the case's own size (`BYTE_LENGTH`) if it has one, else to
   * the rest of the struct.
   */
  readonly byteLength?: FieldOrValue<number>
  /** The case when no other case matches. Without one, the field gives its bytes. */
  readonly default?: SwitchCase
}

/**
 * Field whose type depends on another field. Reading it reads `on` (a field of the struct, such as
 * `u32(4)`), looks that value up in `cases`, and reads the field as that case: a view of a struct
 * class, or the value of a scalar type, starting at `byteOffset`. If no case matches, it gives the
 * field's bytes as a `Uint8Array` sharing the struct's memory. The field is read-only; write
 * through the view, or with the field the case came from.
 *
 * The case is chosen each time the field is read, so read it again after changing `on`.
 *
 * @example
 *   const length = u32(0)
 *   const type = u32(4)
 *   class Chunk extends defineStruct({
 *     length,
 *     type,
 *     data: switchOn(type, { 0x4e4f534a: JsonChunk, 0x004e4942: BinChunk }, 8, {
 *       byteLength: length,
 *     }),
 *   }) {}
 *
 * @param on The field to switch on: the same descriptor you give that field, or one from
 *   `fromStruct`
 * @param cases The case for each value of `on`: a `Map`, or an object whose keys are the values (a
 *   number key matches the number). A case is a struct class or a scalar type such as `u32`.
 * @param byteOffset Where the field starts in the struct
 * @param options `byteLength`, the size of the field; `default`, the case when none matches
 * @throws {RangeError} When the field is read, if its byte length is not a non-negative integer or
 *   the field does not fit in the struct
 */
export function switchOn<
  const Cases extends SwitchCases,
  const Options extends SwitchOnOptions = {},
>(
  on: { readonly get?: () => unknown },
  cases: Cases,
  byteOffset: number,
  options?: Options,
): StructPropertyDescriptor<SwitchValue<Cases, Options["default"]>> &
  ReadOnlyAccessorDescriptor<SwitchValue<Cases, Options["default"]>> {
  if (!(Number.isInteger(byteOffset) && byteOffset >= 0)) {
    throw new RangeError("byteOffset must be a non-negative integer")
  }
  const getKey = on?.get
  if (typeof getKey !== "function") {
    throw new TypeError("on must be a field of the struct, such as u32(0) or fromStruct(...)")
  }
  const lookup = caseLookup(cases)
  const lengthOf = sizeFunction(options?.byteLength)
  const fallback =
    options?.default === undefined ? undefined : describeCase("default", options.default)

  return {
    enumerable: true,
    get(this: StructInternals) {
      const found = lookup(getKey.call(this)) ?? fallback
      const available = byteLengthOf(this) - byteOffset
      const ownLength =
        found === undefined
          ? undefined
          : found.isStruct
            ? (Reflect.get(found.of, "BYTE_LENGTH") as number | undefined)
            : (found.of as ScalarType<unknown>).BYTE_LENGTH
      const byteLength = lengthOf?.(this) ?? ownLength ?? available
      if (!(Number.isSafeInteger(byteLength) && byteLength >= 0)) {
        throw new RangeError(`Invalid byteLength ${String(byteLength)}`)
      }
      if (byteLength > available) {
        throw new RangeError(
          `Field of ${byteLength} bytes at byte ${byteOffset} does not fit in the struct`,
        )
      }
      if (found === undefined) {
        return structBytes(this as never, byteOffset, byteOffset + byteLength)
      }
      if (found.isStruct) {
        return new found.Maker(this[DATAVIEW], this[OFFSET] + byteOffset, byteLength)
      }
      return (found.of as ScalarType<unknown>).decode(this[DATAVIEW], this[OFFSET] + byteOffset)
    },
  } as StructPropertyDescriptor<SwitchValue<Cases, Options["default"]>> &
    ReadOnlyAccessorDescriptor<SwitchValue<Cases, Options["default"]>>
}

type FoundCase = {
  readonly of: SwitchCase
  readonly isStruct: boolean
  readonly Maker: ViewMaker<object>
}

/** A function that finds the case for a value of the field switched on */
function caseLookup(cases: SwitchCases): (key: unknown) => FoundCase | undefined {
  if (typeof cases !== "object" || cases === null) {
    throw new TypeError("cases must be a Map or an object")
  }
  const found = new Map<unknown, FoundCase>()
  const entries: Iterable<readonly [unknown, SwitchCase]> =
    cases instanceof Map ? cases : Object.entries(cases)
  for (const [key, of] of entries) found.set(key, describeCase(key, of))
  if (cases instanceof Map) return (key) => found.get(key)
  // An object's keys are strings, so look up numbers and bigints by their string form
  return (key) => found.get(typeof key === "number" || typeof key === "bigint" ? String(key) : key)
}

function describeCase(key: unknown, of: SwitchCase): FoundCase {
  if (typeof of === "function" && of.prototype !== undefined && !("decode" in of)) {
    return { of, isStruct: true, Maker: viewMaker<object>(of) }
  }
  if (
    (typeof of === "function" || typeof of === "object") &&
    of !== null &&
    typeof (of as ScalarType<unknown>).decode === "function"
  ) {
    return { of, isStruct: false, Maker: undefined as never }
  }
  throw new TypeError(`Case ${String(key)} must be a struct class or a scalar type`)
}

function sizeFunction(
  size: FieldOrValue<number> | undefined,
): ((struct: object) => number) | undefined {
  if (size === undefined) return undefined
  if (typeof size === "number") return () => size
  if (typeof size === "object" && size !== null && typeof size.get === "function") {
    const get = size.get
    return (struct) => get.call(struct)
  }
  throw new TypeError(
    "byteLength must be a number or a numeric field, such as u32(0) or fromStruct(...)",
  )
}
