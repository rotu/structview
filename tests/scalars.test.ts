import { scalars, type ScalarCodec } from "#src/scalars.ts"
import { expect, test } from "vitest"

const hasFloat16 = typeof DataView.prototype.getFloat16 === "function"

// [name, size, sample value, little-endian bytes of the sample]
type Case = [name: keyof typeof scalars, size: number, value: number, le: number[]]
const f16Case: Case = ["f16", 2, 1.5, [0, 0x3e]]
const numeric: Case[] = [
  ["u8", 1, 0xfe, [0xfe]],
  ["i8", 1, -2, [0xfe]],
  ["u16", 2, 0x1234, [0x34, 0x12]],
  ["i16", 2, -2, [0xfe, 0xff]],
  ["u32", 4, 0x12345678, [0x78, 0x56, 0x34, 0x12]],
  ["i32", 4, -2, [0xfe, 0xff, 0xff, 0xff]],
  ["f32", 4, 1.5, [0, 0, 0xc0, 0x3f]],
  ["f64", 8, 1.5, [0, 0, 0, 0, 0, 0, 0xf8, 0x3f]],
  ...(hasFloat16 ? [f16Case] : []),
]

test.each(numeric)("%s codec (little-endian) at an odd offset", (name, size, value, le) => {
  const codec = scalars[name] as ScalarCodec<number>
  expect(codec.byteLength).toBe(size)
  const dv = new DataView(new ArrayBuffer(size + 2))
  codec.encode(dv, 1, value)
  expect([...new Uint8Array(dv.buffer, 1, size)]).toEqual(le)
  expect(codec.decode(dv, 1)).toBe(value)
})

test("64-bit codecs use bigint", () => {
  const dv = new DataView(new ArrayBuffer(9))
  scalars.u64.encode(dv, 1, 0x0102030405060708n)
  expect([...new Uint8Array(dv.buffer, 1)]).toEqual([8, 7, 6, 5, 4, 3, 2, 1])
  expect(scalars.u64.decode(dv, 1)).toBe(0x0102030405060708n)

  scalars.i64.encode(dv, 1, -2n)
  expect([...new Uint8Array(dv.buffer, 1)]).toEqual([
    0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ])
  expect(scalars.i64.decode(dv, 1)).toBe(-2n)
  expect(scalars.u64.decode(dv, 1)).toBe(0xfffffffffffffffen)
})

test("codecs are frozen", () => {
  expect(Object.isFrozen(scalars)).toBe(true)
  expect(Object.isFrozen(scalars.u32)).toBe(true)
})
