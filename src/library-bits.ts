/**
 * @file Types that are some of the bits of an integer of some bytes. They are counted from its
 *   least significant bit, so that the order of its bytes says all there is, and bits have none of
 *   their own.
 */
import { rejectOthers } from "./library-layout.ts"
import { basic, constant, type AnyType, type Basic, type BasicOf, type Field } from "./library.ts"

/** Some bits in a row: `{ from: 0, count: 4 }` are the 4 least significant */
export interface BitRange {
  readonly from: number
  readonly count: number
}

/** Some of the bits of an integer, by name: a number is which bit a flag is */
export type BitGroup = {
  /** @param value What they always hold, as a `constant` does */
  readonly [name: string]: number | (BitRange & { readonly value?: number })
}
/** A field for each: a flag is a boolean, and the others are numbers */
export type BitFields<B> = {
  readonly [K in keyof B]: Field<BasicOf<B[K] extends number ? boolean : number, true>>
}

/** The types that are bits of integers with an order of bytes */
export interface BitTypes {
  /**
   * An unsigned integer that is some of the bits of a larger one, which leaves the rest as they
   * are. For several of the same integer, see `bitfields`.
   *
   * @example
   *   const high = bits(1, { from: 4, count: 4 })
   *
   * @param size How many bytes the integer has, up to 4
   */
  bits(this: void, size: number, range: BitRange): Basic<number>
  /**
   * One bit of an integer, as a boolean
   *
   * @example
   *   const compressed = flag(1, 7) // 0x80
   */
  flag(this: void, size: number, bit: number): Basic<boolean>
  /** The types of some that are of one integer, by name */
  each(this: void, size: number, group: BitGroup): { readonly [name: string]: AnyType }
}

export function bitTypes(isLittle: boolean): BitTypes {
  const bits = (size: number, range: BitRange): Basic<number> => {
    const { from, count, ...others } = range
    rejectOthers("bits", others)
    if (!(Number.isInteger(size) && 0 < size && size <= 4)) {
      throw new RangeError(`Bits are of an integer of 1 to 4 bytes, not ${size}`)
    }
    const isRange = Number.isInteger(from) && Number.isInteger(count) && 0 <= from && 0 < count
    if (!isRange || 8 * size < from + count) {
      throw new RangeError(`${count} bits from bit ${from} are not in the ${8 * size} there are`)
    }
    /** Where a byte is, counted from the least significant */
    const byteAt = (at: number, i: number) => at + (isLittle ? i : size - 1 - i)
    const read = (dataView: DataView, at: number) => {
      let all = 0
      for (let i = 0; i < size; i++) all |= dataView.getUint8(byteAt(at, i)) << (8 * i)
      return all
    }
    const most = 2 ** count - 1
    const rest = ~(most << from)
    return basic<number>({
      size,
      get: (dataView, at) => ((read(dataView, at) >>> from) & most) >>> 0,
      set: (dataView, at, value) => {
        if (!Number.isInteger(value) || value < 0 || most < value) {
          throw new RangeError(`${count === 1 ? "1 bit" : `${count} bits`} cannot hold ${value}`)
        }
        const all = (read(dataView, at) & rest) | (value << from)
        for (let i = 0; i < size; i++) dataView.setUint8(byteAt(at, i), all >>> (8 * i))
      },
    })
  }
  const flag = (size: number, bit: number): Basic<boolean> => {
    const one = bits(size, { from: bit, count: 1 })
    return basic<boolean>({
      size,
      get: (dataView, at) => one.get(dataView, at, size) === 1,
      set: (dataView, at, value) => {
        if (typeof value !== "boolean") {
          throw new TypeError(`A flag is true or false, not ${String(value)}`)
        }
        one.set(dataView, at, value ? 1 : 0, size)
      },
    })
  }
  const typeOf = (size: number, part: BitGroup[string]): AnyType => {
    if (typeof part === "number") return flag(size, part)
    const { value, ...range } = part
    const type = bits(size, range)
    return value === undefined ? type : constant(type, value)
  }
  const each = (size: number, group: BitGroup) =>
    Object.fromEntries(Object.entries(group).map(([name, part]) => [name, typeOf(size, part)]))
  return { bits, flag, each }
}
