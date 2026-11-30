import {
  bigendian,
  bool,
  defineStruct,
  f16,
  f32,
  f64,
  i16,
  i32,
  i64,
  i8,
  type ScalarField,
  u16,
  u32,
  u64,
  u8,
} from "#src/mod.ts"
import { expect, test } from "vitest"

// [field factory, size, sample value, little-endian bytes of the sample]
type Case = [type: ScalarField<number>, size: number, value: number, le: number[]]
const numeric: Case[] = [
  [u8, 1, 0xfe, [0xfe]],
  [i8, 1, -2, [0xfe]],
  [u16, 2, 0x1234, [0x34, 0x12]],
  [i16, 2, -2, [0xfe, 0xff]],
  [u32, 4, 0x12345678, [0x78, 0x56, 0x34, 0x12]],
  [i32, 4, -2, [0xfe, 0xff, 0xff, 0xff]],
  [f32, 4, 1.5, [0, 0, 0xc0, 0x3f]],
  [f64, 8, 1.5, [0, 0, 0, 0, 0, 0, 0xf8, 0x3f]],
  [f16, 2, 1.5, [0, 0x3e]],
]

test.each(numeric)("%o as a scalar type, at an odd offset", (type, size, value, le) => {
  expect(type.BYTE_LENGTH).toBe(size)
  const dv = new DataView(new ArrayBuffer(size + 2))
  type.encode(dv, 1, value)
  expect([...new Uint8Array(dv.buffer, 1, size)]).toEqual(le)
  expect(type.decode(dv, 1)).toBe(value)

  // The same bytes, read and written as a field at offset 1
  const S = defineStruct({ v: type(1) })
  const s = new S(dv)
  expect(s.v).toBe(value)
  s.v = 0
  expect(type.decode(dv, 1)).toBe(0)
})

test.each(numeric)(
  "big-endian %o matches the little-endian one reversed",
  (type, size, value, le) => {
    const be = (bigendian as unknown as Record<string, ScalarField<number> | undefined>)[
      `${type.name}be`
    ]
    if (size === 1) {
      expect(be).toBeUndefined()
      return
    }
    expect(be!.BYTE_LENGTH).toBe(size)
    const dv = new DataView(new ArrayBuffer(size))
    be!.encode(dv, 0, value)
    expect([...new Uint8Array(dv.buffer)]).toEqual(le.toReversed())
    expect(be!.decode(dv, 0)).toBe(value)
  },
)

test("64-bit scalar types use bigint", () => {
  const dv = new DataView(new ArrayBuffer(9))
  expect(u64.BYTE_LENGTH).toBe(8)
  u64.encode(dv, 1, 0x0102030405060708n)
  expect([...new Uint8Array(dv.buffer, 1)]).toEqual([8, 7, 6, 5, 4, 3, 2, 1])
  expect(u64.decode(dv, 1)).toBe(0x0102030405060708n)

  i64.encode(dv, 1, -2n)
  expect([...new Uint8Array(dv.buffer, 1)]).toEqual([
    0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ])
  expect(i64.decode(dv, 1)).toBe(-2n)
  expect(u64.decode(dv, 1)).toBe(0xfffffffffffffffen)
  bigendian.u64be.encode(dv, 1, 1n)
  expect(new Uint8Array(dv.buffer)[8]).toBe(1)
})

test("bool is a scalar type", () => {
  const dv = new DataView(new ArrayBuffer(2))
  expect(bool.BYTE_LENGTH).toBe(1)
  bool.encode(dv, 1, true)
  expect([...new Uint8Array(dv.buffer)]).toEqual([0, 1])
  expect(bool.decode(dv, 1)).toBe(true)
  dv.setUint8(1, 7)
  expect(bool.decode(dv, 1)).toBe(true)
  expect(bool.decode(dv, 0)).toBe(false)
})

test("scalar types are frozen, and keep their names", () => {
  for (const type of [u8, f32, u64, bool, bigendian.f32be]) {
    expect(Object.isFrozen(type)).toBe(true)
  }
  expect(f32.name).toBe("f32")
  expect(bigendian.u32be.name).toBe("u32be")
})

test("scalar types work on a struct as well as a DataView", () => {
  const S = defineStruct({ x: u16(1) })
  const s = new S({ byteLength: 3 })
  u16.encode(s as unknown as DataView, 1, 0xabcd)
  expect(s.x).toBe(0xabcd)
  expect(u16.decode(s as unknown as DataView, 1)).toBe(0xabcd)
})
