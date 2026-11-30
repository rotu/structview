import { decodeFloat16, encodeFloat16 } from "#src/float16.ts"
import { expect, test, vi } from "vitest"

const native = typeof DataView.prototype.getFloat16 === "function"
const scratch = new DataView(new ArrayBuffer(2))
function nativeDecode(bits: number): number {
  scratch.setUint16(0, bits)
  return scratch.getFloat16(0)
}
function nativeEncode(value: number): number {
  scratch.setFloat16(0, value)
  return scratch.getUint16(0)
}

const ALL_BITS = Array.from({ length: 0x10000 }, (_, bits) => bits)
const isNaNBits = (bits: number) => (bits & 0x7c00) === 0x7c00 && (bits & 0x3ff) !== 0
/** Every bit pattern except NaNs, in increasing order of value for each sign */
const FINITE_OR_INFINITE = ALL_BITS.filter((bits) => !isNaNBits(bits))

test("decodeFloat16 known values", () => {
  expect(decodeFloat16(0x0000)).toBe(0)
  expect(decodeFloat16(0x8000)).toBe(-0)
  expect(decodeFloat16(0x0001)).toBe(2 ** -24) // smallest subnormal
  expect(decodeFloat16(0x03ff)).toBe(1023 * 2 ** -24) // largest subnormal
  expect(decodeFloat16(0x0400)).toBe(2 ** -14) // smallest normal
  expect(decodeFloat16(0x3c00)).toBe(1)
  expect(decodeFloat16(0x3e00)).toBe(1.5)
  expect(decodeFloat16(0xc000)).toBe(-2)
  expect(decodeFloat16(0x7bff)).toBe(65504) // largest finite
  expect(decodeFloat16(0x7c00)).toBe(Infinity)
  expect(decodeFloat16(0xfc00)).toBe(-Infinity)
  expect(decodeFloat16(0x7e00)).toBeNaN()
  expect(decodeFloat16(0xfc01)).toBeNaN()
})

test.skipIf(!native)("decodeFloat16 matches getFloat16 for every bit pattern", () => {
  for (const bits of ALL_BITS) {
    expect(decodeFloat16(bits)).toBe(nativeDecode(bits))
  }
})

test("encodeFloat16 round-trips every bit pattern but NaN", () => {
  for (const bits of FINITE_OR_INFINITE) {
    expect(encodeFloat16(decodeFloat16(bits))).toBe(bits)
  }
  expect(isNaNBits(encodeFloat16(NaN))).toBe(true)
})

test("encodeFloat16 rounds to nearest, ties to even", () => {
  expect(encodeFloat16(1 + 2 ** -11)).toBe(0x3c00) // tie between 0x3c00 and 0x3c01: even
  expect(encodeFloat16(1 + 3 * 2 ** -11)).toBe(0x3c02) // tie between 0x3c01 and 0x3c02: even
  expect(encodeFloat16(1 + 2 ** -11 + 2 ** -30)).toBe(0x3c01) // just past the tie
  expect(encodeFloat16(2 ** -25)).toBe(0x0000) // tie between 0 and the smallest subnormal
  expect(encodeFloat16(3 * 2 ** -25)).toBe(0x0002)
  expect(encodeFloat16(2 ** -26)).toBe(0x0000)
  expect(encodeFloat16(-(2 ** -26))).toBe(0x8000) // -0
  expect(encodeFloat16(2 ** -14 - 2 ** -25)).toBe(0x0400) // rounds up from subnormal to normal
  expect(encodeFloat16(2047.5)).toBe(0x6800) // rounds up to the next power of 2, 2048
  expect(encodeFloat16(65519.99)).toBe(0x7bff)
  expect(encodeFloat16(65520)).toBe(0x7c00) // tie between 65504 and 65536 (Infinity): even
  expect(encodeFloat16(-1e10)).toBe(0xfc00)
  expect(encodeFloat16(Number.MIN_VALUE)).toBe(0x0000)
  expect(encodeFloat16(Number.MAX_VALUE)).toBe(0x7c00)
})

test("encodeFloat16 is not fooled by a value that rounds to a tie as a float32", () => {
  // Each value is just off a binary16 tie, and Math.fround rounds it onto the tie
  const cases: [value: number, bits: number][] = [
    [2 ** -25 + 2 ** -60, 0x0001], // just above the tie between 0 and the smallest subnormal
    [3 * 2 ** -25 - 2 ** -60, 0x0001], // just below the tie between 0x0001 and 0x0002
    [1 + 2 ** -11 + 2 ** -40, 0x3c01], // just above the tie between 0x3c00 and 0x3c01
    [1 + 3 * 2 ** -11 - 2 ** -40, 0x3c01], // just below the tie between 0x3c01 and 0x3c02
    [65520 - 2 ** -20, 0x7bff], // just below the tie between 65504 and Infinity
    [-(1 + 2 ** -11 + 2 ** -40), 0xbc01],
  ]
  for (const [value, bits] of cases) {
    expect(Math.fround(value) === value).toBe(false)
    expect([value, encodeFloat16(value)]).toEqual([value, bits])
  }
})

test.skipIf(!native)("encodeFloat16 matches setFloat16 at and around every midpoint", () => {
  const values = [0, -0, Number.MIN_VALUE, Number.MAX_VALUE, 1 / 3, Math.PI, 1e-10, 1e10]
  for (const sign of [1, -1]) {
    const run = FINITE_OR_INFINITE.filter((bits) => (bits & 0x8000) === (sign < 0 ? 0x8000 : 0))
    for (let i = 0; i + 1 < run.length; i++) {
      const lo = decodeFloat16(run[i])
      const hi = decodeFloat16(run[i + 1])
      const mid = (lo + hi) / 2 // exact: binary16 values have at most 11 significant bits
      if (Number.isFinite(mid)) {
        const ulp = Math.abs(mid) * Number.EPSILON
        values.push(lo, mid, mid - ulp, mid + ulp)
      }
    }
  }
  for (const value of values) {
    expect([value, encodeFloat16(value)]).toEqual([value, nativeEncode(value)])
  }
})

test("f16 fields and f16 arrays work without native float16 methods", async () => {
  const descriptors = {
    get: Object.getOwnPropertyDescriptor(DataView.prototype, "getFloat16"),
    set: Object.getOwnPropertyDescriptor(DataView.prototype, "setFloat16"),
  }
  for (const name of ["getFloat16", "setFloat16"]) delete (DataView.prototype as any)[name]
  try {
    vi.resetModules()
    const { defineArray, defineStruct, f16, f16be } = await import("#src/mod.ts")
    const S = defineStruct({ le: f16(0), be: f16be(2) })
    const bytes = new Uint8Array(4)
    const s = new S(bytes)
    s.le = 1.5
    s.be = -2
    expect([...bytes]).toEqual([0x00, 0x3e, 0xc0, 0x00])
    expect([s.le, s.be]).toEqual([1.5, -2])
    s.le = 1 / 3
    expect(s.le).toBe(0.333251953125)

    const dv = new DataView(new ArrayBuffer(3))
    f16.encode(dv, 1, 1.5)
    expect([f16.decode(dv, 1), dv.getUint16(1, true)]).toEqual([1.5, 0x3e00])
    expect(() => f16.encode(dv, 2, 1)).toThrow(RangeError)

    const halves = new (defineArray({ of: f16be }))({ buffer: dv.buffer, byteOffset: 1 })
    halves.setItem(0, -2)
    expect([halves.item(0), dv.getUint16(1)]).toEqual([-2, 0xc000])
  } finally {
    if (descriptors.get) Object.defineProperty(DataView.prototype, "getFloat16", descriptors.get)
    if (descriptors.set) Object.defineProperty(DataView.prototype, "setFloat16", descriptors.set)
    vi.resetModules()
  }
})
