/** @file The value of a basic type, in its place: a DataView of that alone */

import type { BasicType } from "./library.ts"

/** Its value, that nothing done to the bytes changes */
export const readValue = (type: BasicType, dataView: DataView, start: number, size: number) =>
  type.read === undefined ? type.get(dataView, start, size) : type.read(dataView, start, size)

export const isWritable = (type: BasicType): boolean => (type.write ?? type.set) !== undefined

/** How many bytes a value of a type without a size takes */
export function sizeOfValue(type: BasicType, value: unknown, what: string): number {
  try {
    if (type.sizeOf !== undefined) return type.sizeOf(value)
    if (!isWritable(type) && value instanceof Uint8Array) return value.length
    throw new TypeError("Its type has no sizeOf function, so something must say its size")
  } catch (error) {
    throw errorAbout(what, error)
  }
}

/**
 * Write a value: whether its type can hold that is for the type to say. The values of one that
 * cannot be written are bytes already.
 */
export function writeValue(type: BasicType, place: DataView, value: unknown, what: string): void {
  const size = place.byteLength
  try {
    if (type.write !== undefined) type.write(place, 0, value, size)
    else if (type.set !== undefined) type.set(place, 0, value, size)
    else if (!(value instanceof Uint8Array)) {
      throw new TypeError("It is of a type that cannot be written, so its value must be bytes")
    } else if (value.length !== size) {
      throw new RangeError(`It is ${size} bytes, but its value is ${value.length}`)
    } else bytesOf(place).set(value)
  } catch (error) {
    throw errorAbout(what, error)
  }
}

/** Whether a place holds a value: whether writing it would change nothing */
export function holds(type: BasicType, place: DataView, value: unknown, what: string): boolean {
  const bytes = bytesOf(place)
  const written = bytes.slice()
  writeValue(type, new DataView(written.buffer), value, what)
  return written.every((x, i) => x === bytes[i])
}

const bytesOf = ({ buffer, byteOffset, byteLength }: DataView) =>
  new Uint8Array(buffer, byteOffset, byteLength)

/** An error from a basic type, which does not know what it writes, with that in its message */
function errorAbout(what: string, error: unknown): unknown {
  if (error instanceof RangeError)
    return new RangeError(`${what}: ${error.message}`, { cause: error })
  if (error instanceof TypeError)
    return new TypeError(`${what}: ${error.message}`, { cause: error })
  return error
}
