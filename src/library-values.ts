/** @file The bytes of one value of a basic type */

import type { BasicType } from "./library.ts"

/** The bytes that a type writes for a value. A read-only type's values are bytes already. */
export function encodeValue(
  type: BasicType,
  value: unknown,
  size: number,
  what: string,
): Uint8Array {
  if (type.write !== undefined) {
    const bytes = new Uint8Array(size)
    type.write(new DataView(bytes.buffer), 0, value, size)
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

/**
 * As `encodeValue`, for a value that must read back as it was given
 *
 * @throws {RangeError} If the type cannot hold it, such as 300 in one byte
 */
export function encodeExactly(
  type: BasicType,
  value: unknown,
  size: number,
  what: string,
): Uint8Array {
  const bytes = encodeValue(type, value, size, what)
  const back = type.read(new DataView(bytes.buffer, bytes.byteOffset, size), 0, size)
  if (!isSame(value, back)) throw new RangeError(`${what} cannot hold ${String(value)}`)
  return bytes
}

function isSame(value: unknown, back: unknown): boolean {
  if (value === back || Object.is(value, back)) return true
  if (value instanceof Uint8Array && back instanceof Uint8Array) return sameBytes(value, back)
  if (typeof value !== "number" || typeof back !== "number") return false
  // A fraction is rounded to what a float of some size can hold: 0.1 in an f32
  return !Number.isInteger(value) && Math.abs(back - value) <= Math.abs(value) * 2 ** -10
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
