import {
  bigendian,
  bool,
  defineArray,
  defineStruct,
  f16,
  f32,
  f64,
  i16,
  i32,
  i64,
  i8,
  type ScalarField,
  structBytes,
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

  // And as the one item of an array of the type, at offset 1
  const array = new (defineArray({ of: type }))({
    buffer: dv.buffer,
    byteOffset: 1,
    byteLength: size,
  })
  array.setItem(0, value)
  expect([...new Uint8Array(dv.buffer, 1, size)]).toEqual(le)
  expect(array.item(0)).toBe(value)
})

// [little-endian type, big-endian type, sample value]: the big-endian bytes are the little-endian
// ones reversed
const BIG_ENDIAN: [le: ScalarField<any>, be: ScalarField<any>, value: number | bigint][] = [
  [u16, bigendian.u16be, 0x1234],
  [i16, bigendian.i16be, -2],
  [u32, bigendian.u32be, 0x12345678],
  [i32, bigendian.i32be, -2],
  [u64, bigendian.u64be, 0x0102030405060708n],
  [i64, bigendian.i64be, -2n],
  [f16, bigendian.f16be, 1.5],
  [f32, bigendian.f32be, 1.5],
  [f64, bigendian.f64be, 1.5],
]

test.each(BIG_ENDIAN)("%o and its big-endian form", (le, be, value) => {
  expect(be.BYTE_LENGTH).toBe(le.BYTE_LENGTH)
  const leView = new DataView(new ArrayBuffer(le.BYTE_LENGTH))
  const beView = new DataView(new ArrayBuffer(be.BYTE_LENGTH))
  le.encode(leView, 0, value)
  be.encode(beView, 0, value)
  expect([...new Uint8Array(beView.buffer)]).toEqual([...new Uint8Array(leView.buffer)].reverse())
  expect(be.decode(beView, 0)).toBe(value)

  // And as fields: the same value written through each, stored in mirrored byte order
  const size = le.BYTE_LENGTH
  const S = defineStruct({ le: le(0), be: be(size) })
  const fields = new S({ byteLength: 2 * size })
  fields.le = value
  fields.be = value
  const stored = structBytes(fields)
  expect([...stored.subarray(size)]).toEqual([...stored.subarray(0, size)].reverse())
  expect([fields.le, fields.be]).toEqual([value, value])
})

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
  expect(bool.decode(dv, 0)).toBe(false)

  // As a field: any non-zero byte reads as true, and writing stores 1 or 0
  const S = defineStruct({ a: bool(0), b: bool(1) })
  const bytes = new Uint8Array([0, 0xff])
  const s = new S(bytes)
  expect([s.a, s.b]).toEqual([false, true])
  s.a = true
  s.b = false
  expect([...bytes]).toEqual([1, 0])
})
