/** @file The bytes of one value of a basic type */

import type { BasicType } from "./library.ts"

/**
 * The bytes that a type writes for a value: whether it can hold that is for its `write` to say. The
 * values of a type without one are bytes already.
 */
export function encodeValue(
  type: BasicType,
  value: unknown,
  size: number,
  what: string,
): Uint8Array {
  if (type.write !== undefined) {
    const bytes = new Uint8Array(size)
    try {
      type.write(new DataView(bytes.buffer), 0, value, size)
    } catch (error) {
      throw errorAbout(what, error)
    }
    return bytes
  }
  if (!(value instanceof Uint8Array)) {
    throw new TypeError(`${what} is of a type that cannot be written, so its value must be bytes`)
  }
  if (value.length !== size) {
    throw new RangeError(`${what} is ${size} bytes, but its value is ${value.length}`)
  }
  return value
}

/** What a basic type reads as: what it shows, if it has no value of its own */
export const readValue = (type: BasicType, dataView: DataView, start: number, size: number) =>
  type.read === undefined ? type.view!(dataView, start, size) : type.read(dataView, start, size)

/** An error from a `write`, which does not know what it writes, with that in its message */
function errorAbout(what: string, error: unknown): unknown {
  if (error instanceof RangeError)
    return new RangeError(`${what}: ${error.message}`, { cause: error })
  if (error instanceof TypeError)
    return new TypeError(`${what}: ${error.message}`, { cause: error })
  return error
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
