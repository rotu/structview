/**
 * @file Types that are some of the bits of an integer. They are counted from its least significant
 *   bit, so that its type says all there is about the order of its bytes, and bits have none of
 *   their own.
 */
import { BasicPlan } from "./library-basic.ts"
import { rejectOthers } from "./library-layout.ts"
import { nameOf } from "./library-plan.ts"
import {
  basic,
  planOf,
  struct,
  type Basic,
  type BasicOf,
  type Field,
  type StructType,
} from "./library.ts"

/** Some bits in a row: `{ from: 0, count: 4 }` are the 4 least significant */
export interface BitRange {
  readonly from: number
  readonly count: number
}

/**
 * An unsigned integer that is some of the bits of another, which leaves the rest as they are.
 * Others can be in the same bytes, with an `at` or in an `e.par`.
 *
 * @example
 *   const version = bits(u8, { from: 4, count: 4 })
 *   const headerLength = bits(u8, { from: 0, count: 4 })
 *
 * @param type An integer of up to 32 bits
 */
export function bits(type: Basic<number>, range: BitRange): Basic<number> {
  const { from, count, ...others } = range
  rejectOthers("bits", others)
  const { size, isSigned } = integerOf(type)
  const isRange = Number.isInteger(from) && Number.isInteger(count) && 0 <= from && 0 < count
  if (!isRange || 8 * size < from + count) {
    throw new RangeError(`${count} bits from bit ${from} are not in the ${8 * size} of its type`)
  }
  const most = 2 ** count - 1
  const rest = ~(most << from)
  const unused = 32 - 8 * size
  return basic<number>({
    size,
    get: (dataView, at) => ((type.get(dataView, at, size) >>> from) & most) >>> 0,
    set: (dataView, at, value) => {
      if (!Number.isInteger(value) || value < 0 || most < value) {
        throw new RangeError(`${count === 1 ? "1 bit" : `${count} bits`} cannot hold ${value}`)
      }
      const all = (type.get(dataView, at, size) & rest) | (value << from)
      type.set(dataView, at, isSigned ? (all << unused) >> unused : all >>> 0, size)
    },
  })
}

/**
 * One bit of an integer, as a boolean
 *
 * @example
 *   const compressed = flag(u8, 7) // 0x80
 */
export function flag(type: Basic<number>, bit: number): Basic<boolean> {
  const one = bits(type, { from: bit, count: 1 })
  const { size } = one
  return basic<boolean>({
    ...(size !== undefined && { size }),
    get: (dataView, at, byteLength) => one.get(dataView, at, byteLength) === 1,
    set: (dataView, at, value, byteLength) => {
      if (typeof value !== "boolean") {
        throw new TypeError(`A flag is true or false, not ${String(value)}`)
      }
      one.set(dataView, at, value ? 1 : 0, byteLength)
    },
  })
}

/** The bits of an integer, by name: a number is which bit a flag is */
type BitGroup = { readonly [name: string]: number | BitRange }
type BitFields<B> = {
  readonly [K in keyof B]: Field<BasicOf<B[K] extends number ? boolean : number, true>>
}
/**
 * A struct whose fields are the bits of one integer. A number is one bit, which is a boolean, and
 * the others are as in `bits`. Those without a name are left as they are.
 *
 * @example
 *   const Fragment = bitfields(u16, {
 *     offset: { from: 0, count: 13 },
 *     more_fragments: 13,
 *     dont_fragment: 14,
 *   })
 */
export function bitfields<const B extends BitGroup>(
  type: Basic<number>,
  group: B,
): StructType<BitFields<B>> {
  const { size } = integerOf(type)
  const fields = Object.entries(group).map(([name, part]) => [
    name,
    (typeof part === "number" ? flag(type, part) : bits(type, part)).at(0),
  ])
  return struct({ size, fields: Object.fromEntries(fields) }) as never
}

/** Its bits are those of its bytes, as they are if it is all of them when all of those are set */
function integerOf(type: Basic<number>): { size: number; isSigned: boolean } {
  const plan = planOf(type)
  if (plan instanceof BasicPlan && plan.isSettable && plan.fixedSize !== undefined) {
    const size = plan.fixedSize
    const ones = new DataView(new Uint8Array(size).fill(0xff).buffer)
    const all: unknown = 0 < size && size <= 4 ? plan.type.get(ones, 0, size) : undefined
    if (all === -1 || all === 2 ** (8 * size) - 1) return { size, isSigned: all === -1 }
  }
  throw new TypeError(`Bits are of an integer of up to 32 bits, and not ${nameOf(plan)}`)
}
