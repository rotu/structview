/**
 * @file Internal: read and write 16-bit floats (IEEE 754 binary16) in a DataView. Uses
 *   `DataView.prototype.getFloat16` and `setFloat16` where they exist, and a pure-JS version where
 *   they don't (older browsers, for example).
 */

const hasNative = typeof (DataView.prototype as Partial<Float16Methods>).getFloat16 === "function"

/**
 * DataView's float16 methods, declared here so this file's types do not depend on them being in
 * TypeScript's `lib` (es2025 and later), just as its code does not depend on them being there.
 */
interface Float16Methods {
  getFloat16(byteOffset: number, littleEndian?: boolean): number
  setFloat16(byteOffset: number, value: number, littleEndian?: boolean): void
}

/** Like `dataView.getFloat16(byteOffset, littleEndian)`. Native where it exists. */
export const getFloat16: (
  dataView: DataView,
  byteOffset: number,
  littleEndian?: boolean,
) => number = hasNative
  ? (dataView, byteOffset, littleEndian) =>
      (dataView as DataView & Float16Methods).getFloat16(byteOffset, littleEndian)
  : (dataView, byteOffset, littleEndian) =>
      decodeFloat16(dataView.getUint16(byteOffset, littleEndian))

/** Like `dataView.setFloat16(byteOffset, value, littleEndian)`. Native where it exists. */
export const setFloat16: (
  dataView: DataView,
  byteOffset: number,
  value: number,
  littleEndian?: boolean,
) => void = hasNative
  ? (dataView, byteOffset, value, littleEndian) => {
      ;(dataView as DataView & Float16Methods).setFloat16(byteOffset, value, littleEndian)
    }
  : (dataView, byteOffset, value, littleEndian) => {
      // Unary plus, like setFloat16's ToNumber: it throws for a bigint
      dataView.setUint16(byteOffset, encodeFloat16(+value), littleEndian)
    }

// Conversions go through the bits of a float32: one scratch value, seen as both a float and its bits
const scratchFloat = new Float32Array(1)
const scratchBits = new Uint32Array(scratchFloat.buffer)

/** The number whose binary16 encoding is `bits` (a 16-bit unsigned integer). Exact. */
export function decodeFloat16(bits: number): number {
  const magnitude = bits & 0x7fff // exponent and fraction
  if ((magnitude - 0x400) >>> 0 < 0x7800) {
    // Normal (exponent 1 to 30), the common case, first. As a float32: the same sign, and the
    // exponent and fraction moved up 13 bits, re-biasing the exponent from 15 to 127 (+112 << 23).
    scratchBits[0] = ((bits & 0x8000) << 16) | ((magnitude << 13) + 0x38000000)
    return scratchFloat[0]!
  }
  if (magnitude < 0x400) {
    // Zero or subnormal: fraction × 2^-24
    return (bits & 0x8000 ? -magnitude : magnitude) * 2 ** -24
  }
  // Infinity or NaN: float32's maximum exponent, with the same fraction
  scratchBits[0] = ((bits & 0x8000) << 16) | 0x7f800000 | ((magnitude & 0x3ff) << 13)
  return scratchFloat[0]!
}

/**
 * The binary16 encoding of `value`, rounded to nearest, ties to even, as `setFloat16` and
 * `Math.f16round` round. Values too large for a finite binary16 become ±Infinity; NaN becomes the
 * quiet NaN 0x7e00.
 *
 * Normal values are rounded to a float32 first, and then the float32's bits to binary16. Rounding
 * twice is not always the same as rounding once: a value just past a binary16 tie can round to
 * exactly the tie as a float32. So at an apparent tie, compare `value` with the float32 to see
 * which side it was on. Subnormals are rounded once, from `value` itself.
 */
export function encodeFloat16(value: number): number {
  scratchFloat[0] = value
  const x = scratchBits[0]!
  const sign = (x >>> 16) & 0x8000
  const magnitude = x & 0x7fffffff // the float32's exponent and fraction
  if ((magnitude - 0x38800000) >>> 0 < 0x0f000000) {
    // Normal in binary16 (float32 exponent 113 to 142, so 2^-14 to below 2^16), the common case,
    // first. Shifting out the 13 low fraction bits leaves the exponent and the 10 kept fraction bits;
    // subtracting 112 << 10 re-biases the exponent from 127 to 15.
    if ((magnitude & 0x1fff) !== 0x1000) {
      // Not a tie. Add just under half, plus the lowest kept bit, so a tie would round to even. A
      // carry out of the fraction bumps the exponent, and from 65504 gives Infinity (0x7c00).
      return sign | (((magnitude + 0xfff + ((magnitude >>> 13) & 1)) >>> 13) - 0x1c000)
    }
    // An apparent tie: round up if `value` was above the float32, down if below, to even if equal
    const kept = magnitude >>> 13
    const exact = Math.abs(value)
    const rounded = Math.abs(scratchFloat[0]!)
    const up = exact > rounded || (exact === rounded && (kept & 1) === 1)
    return sign | ((up ? kept + 1 : kept) - 0x1c000)
  }
  if (magnitude < 0x38800000) {
    // Zero or subnormal (below 2^-14): the value in units of 2^-24, rounded to an integer, ties to
    // even, by adding and subtracting 2^52 in float64. One rounding, from `value` itself.
    return sign | (Math.abs(value) * 2 ** 24 + 2 ** 52 - 2 ** 52)
  }
  // At least 2^16, or Infinity, becomes ±Infinity. NaN becomes 0x7e00.
  return magnitude > 0x7f800000 ? 0x7e00 : sign | 0x7c00
}
