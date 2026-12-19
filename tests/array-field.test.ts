import {
  array,
  defineStruct,
  f32,
  fromStruct,
  i32,
  structByteLength,
  u16,
  u32,
  u8,
} from "#src/mod.ts"
import { expect, expectTypeOf, test } from "vitest"

class Vec3 extends defineStruct({ x: f32(0), y: f32(4), z: f32(8) }) {
  static BYTE_LENGTH = 12
}

test("an array field's length can come from another field", () => {
  const count = u32(0)
  class Mesh extends defineStruct({ count, vertices: array(Vec3, 4, { length: count }) }) {}
  const mesh = new Mesh({ byteLength: 4 + 3 * 12 })
  mesh.count = 3
  expectTypeOf(mesh.vertices.item(0).x).toBeNumber()
  expect(mesh.vertices.length).toBe(3)
  mesh.vertices.item(2).z = 7.5
  expect(mesh.vertices.item(2).z).toBe(7.5)
  expect([...mesh.vertices].map((v) => v.z)).toEqual([0, 0, 7.5])
  expect(() => mesh.vertices.item(3)).toThrow(RangeError)
})

test("an array field holds scalars too, written with setItem and set", () => {
  const count = u8(0)
  class Words extends defineStruct({ count, words: array(u16, 2, { length: count }) }) {}
  const s = new Words({ byteLength: 10 })
  s.count = 4
  s.words.set([10, 20, 30, 40])
  s.words.setItem(1, 21)
  expectTypeOf(s.words.item(0)).toBeNumber()
  expect([...s.words]).toEqual([10, 21, 30, 40])
})

test("the length is a snapshot: read the field again after the count changes", () => {
  const count = u8(0)
  class S extends defineStruct({ count, items: array(u8, 1, { length: count }) }) {}
  const s = new S({ byteLength: 8 })
  s.count = 2
  const before = s.items
  s.count = 5
  expect(before.length).toBe(2)
  expect(s.items.length).toBe(5)
})

test("an array field's length can be a number, or computed with fromStruct", () => {
  const rows = u8(0)
  const columns = u8(1)
  class Grid extends defineStruct({
    rows,
    columns,
    cells: array(u8, 2, {
      length: fromStruct((grid: { rows: number; columns: number }) => grid.rows * grid.columns),
    }),
    fixed: array(u8, 2, { length: 3 }),
  }) {}
  const g = new Grid({ byteLength: 2 + 6 })
  g.rows = 2
  g.columns = 3
  expect(g.cells.length).toBe(6)
  expect(g.fixed.length).toBe(3)
})

test("an array field's length can be given in bytes, a whole number of strides", () => {
  const size = u16(0)
  class S extends defineStruct({ size, values: array(u16, 2, { byteLength: size }) }) {}
  const s = new S({ byteLength: 2 + 8 })
  s.size = 8
  expect(s.values.length).toBe(4)
  s.size = 7
  expect(() => s.values).toThrow(/not a multiple of byteStride 2/)
})

test("without a length, an array field runs to the end of the struct", () => {
  class S extends defineStruct({ tag: u8(0), rest: array(u16, 2) }) {}
  expect(new S({ byteLength: 2 + 6 }).rest.length).toBe(3)
  // A last item that fits counts, even where a whole stride would not
  class Interleaved extends defineStruct({ normals: array(Vec3, 12, { byteStride: 24 }) }) {}
  const n = new Interleaved({ byteLength: 3 * 24 })
  expect(n.normals.length).toBe(3)
  expect(structByteLength(n.normals)).toBe(2 * 24 + 12)
})

test("interleaved items: the last one may end before a whole stride would", () => {
  const count = u32(0)
  class Vertices extends defineStruct({
    count,
    positions: array(Vec3, 4, { byteStride: 24, length: count }),
    normals: array(Vec3, 16, { byteStride: 24, length: count }),
  }) {}
  const v = new Vertices({ byteLength: 4 + 3 * 24 })
  v.count = 3
  expect(v.positions.length).toBe(3)
  expect(v.normals.length).toBe(3)
  v.normals.item(2).z = 1
  expect(v.normals.item(2).z).toBe(1)
})

test("reading an array field throws if its length is invalid or does not fit", () => {
  const count = i32(0)
  class S extends defineStruct({ count, items: array(u16, 4, { length: count }) }) {}
  const s = new S({ byteLength: 4 + 6 })
  s.count = -1
  expect(() => s.items).toThrow(/Invalid array length -1/)
  s.count = 4
  expect(() => s.items).toThrow(/does not fit/)
  s.count = 3
  expect(s.items.length).toBe(3)
  class Fractional extends defineStruct({
    items: array(u8, 0, { length: fromStruct(() => 1.5) }),
  }) {}
  expect(() => new Fractional({ byteLength: 4 }).items).toThrow(RangeError)
})

test("defining an array field checks its options", () => {
  expect(() => array(u8, -1)).toThrow(RangeError)
  expect(() => array(u8, "1" as never)).toThrow(TypeError)
  // A fixed length or byteLength is checked now, not when the field is read
  expect(() => array(u8, 0, { length: -1 })).toThrow(RangeError)
  expect(() => array(u8, 0, { length: 1.5 })).toThrow(RangeError)
  expect(() => array(u16, 0, { byteLength: 3 })).toThrow(/not a multiple of byteStride 2/)
  expect(() => array(u8, 0, { byteStride: 0 })).toThrow(RangeError)
  expect(() => array(u8, 0, { byteStride: "1" as never })).toThrow(TypeError)
  expect(() => array(Vec3, 0, { byteStride: 8 })).toThrow(/at least of.BYTE_LENGTH/)
  // @ts-expect-error -- not an item type
  expect(() => array({}, 0)).toThrow(TypeError)
  // @ts-expect-error -- not a length
  expect(() => array(u8, 0, { length: "count" })).toThrow(TypeError)
  // A bare function is not taken: say that it reads the struct with `fromStruct`
  // @ts-expect-error -- not a length
  expect(() => array(u8, 0, { length: () => 1 })).toThrow(TypeError)
})

test("fromStruct defines a field computed from other fields", () => {
  type Fields = { low: number; high: number }
  class S extends defineStruct({
    low: u16(0),
    high: u16(2),
    value: fromStruct(
      (s: Fields) => s.high * 0x10000 + s.low,
      (s: Fields, v) => {
        s.low = v % 0x10000
        s.high = Math.floor(v / 0x10000)
      },
    ),
    doubled: fromStruct((s: Fields) => s.low * 2),
  }) {}
  const s = new S({ byteLength: 4 })
  s.value = 0x12345678
  expect([s.high, s.low]).toEqual([0x1234, 0x5678])
  expect(s.value).toBe(0x12345678)
  expectTypeOf(s.doubled).toBeNumber()
  // @ts-expect-error -- read-only without a setter
  expect(() => (s.doubled = 1)).toThrow(TypeError)
})
