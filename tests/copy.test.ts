/**
 * @file `toObject` and `assign`: values copied between a struct and an ordinary JavaScript object,
 *   recursively. They work through a struct's properties, so on any struct: an instance of a class
 *   from `defineStruct` or `defineArray`, or a view of a library's struct.
 */
import {
  array,
  toObject,
  defineArray,
  defineStruct,
  assign,
  f32,
  fromStruct,
  string,
  structBytes,
  substruct,
  u16,
  u8,
  type Plain,
} from "#src/mod.ts"
import { le } from "#src/library-tools.ts"
import { library } from "#src/library-types.ts"
import { check, update } from "#src/library-write.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const { Point, Points, Wide, Shape, Packet } = library(
  le,
  ({ struct, array, u8, u16, u64, f64, cstring, bytes }) => {
    const Point = struct({ size: 2, fields: { x: u8({ at: 0 }), y: u8({ at: 1 }) } })
    const Points = array(Point)({ length: 2 })
    const Wide = struct({ size: 16, fields: { y: f64({ at: 0 }), x: f64({ at: 8 }) } })
    const Shape = struct({
      open: true,
      fields: {
        count: u8({ at: 0 }),
        origin: Point({ at: 1 }),
        points: array(Point),
        big: u64,
        tags: array(u16)({ length: 2 }),
        name: cstring({ size: 4 }),
        raw: bytes({ size: 2 }),
        more: u8({ optional: true }),
      },
      layout({ fields: { count, origin, points, big, tags, name, raw, more }, space }) {
        const f1 = points.place({ at: origin.end, length: count.value })
        const f2 = big.place({ at: f1.end })
        const f3 = tags.place({ at: f2.end })
        const f4 = name.place({ at: f3.end })
        const { end } = raw.place({ at: f4.end })
        if (end < space) more.place({ at: end })
      },
    })
    const Packet = struct({
      size: 3,
      fields: { start: u8({ at: 0, value: 0x7e }), id: u8({ at: 1 }), sum: u8({ at: 2 }) },
      finish: (_view, bytes) => ({
        sum: bytes.subarray(0, 2).reduce((s, x) => (s + x) & 0xff, 0),
      }),
    })
    return { Point, Points, Wide, Shape, Packet }
  },
)

const bytes = new Uint8Array([
  2, 9, 8, 1, 2, 3, 4, 5, 0, 0, 0, 0, 0, 0, 0, 6, 0, 7, 0, 0x68, 0x69, 0, 0, 0xaa, 0xbb,
])
const values = {
  count: 2,
  origin: { x: 9, y: 8 },
  points: [
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ],
  big: 5n,
  tags: [6, 7],
  name: "hi",
  raw: new Uint8Array([0xaa, 0xbb]),
  more: undefined,
}

/** A class with a length that stays writable, a nested struct, a computed field, and a getter */
class Vec2 extends defineStruct({
  x: f32(0),
  y: f32(4),
  sum: fromStruct((v: { x: number; y: number }) => v.x + v.y),
}) {
  static BYTE_LENGTH = 8
  get norm(): number {
    return Math.hypot(this.x, this.y)
  }
  scaled(k: number): number {
    return this.norm * k
  }
}
const count = u8(0)
class Mesh extends defineStruct({
  count,
  name: string(1, 3),
  at: substruct(Vec2, 4),
  ids: array(u16, 12, { length: count }),
}) {
  static BYTE_LENGTH = 20
}

describe("toObject", () => {
  test("gives plain values, typed from the struct", () => {
    const shape = toObject(new Shape(bytes))
    expect(shape).toStrictEqual(values)
    expect(Object.keys(shape)).toEqual(Object.keys(values))
    expectTypeOf(shape).toEqualTypeOf<{
      count: number
      origin: { x: number; y: number }
      points: { x: number; y: number }[]
      big: bigint
      tags: number[]
      name: string
      raw: Uint8Array
      more: number | undefined
    }>()
    expectTypeOf(shape).toEqualTypeOf<Plain<InstanceType<typeof Shape>>>()
  })

  test("copies: the struct's bytes can be reused", () => {
    const source = bytes.slice()
    const shape = toObject(new Shape(source))
    source.fill(0)
    expect(shape).toStrictEqual(values)
    shape.raw[0] = 1
    expect(source[bytes.length - 2]).toBe(0)
  })

  test("an array gives a JavaScript array", () => {
    expect(toObject(Points.view(new Uint8Array([1, 2, 3, 4])))).toEqual(values.points)
    class Samples extends defineArray({ of: u16 }) {}
    const samples = toObject(new Samples(new Uint16Array([5, 6])))
    expect(samples).toEqual([5, 6])
    expectTypeOf(samples).toEqualTypeOf<number[]>()
  })

  test("a class from defineStruct gives its fields and getters, not its methods", () => {
    const v = new Vec2(new Float32Array([3, 4]))
    expect(toObject(v)).toStrictEqual({ x: 3, y: 4, sum: 7, norm: 5 })
    expectTypeOf(toObject(v)).toEqualTypeOf<{ x: number; y: number; sum: number; norm: number }>()
  })

  test("a member named __proto__ is a value like any other", () => {
    const S = le.struct({
      size: 2,
      fields: { ["__proto__"]: le.u8({ at: 0 }), a: le.u8({ at: 1 }) },
    })
    const s = toObject(new S(new Uint8Array([1, 2])))
    expect(Object.entries(s)).toEqual([
      ["__proto__", 1],
      ["a", 2],
    ])
    expect(Object.getPrototypeOf(s)).toBe(Object.prototype)
    const copy = assign(S.alloc(), s)
    expect([...structBytes(copy)]).toEqual([1, 2])
  })

  test("takes a struct", () => {
    // @ts-expect-error bytes are not a struct
    expect(() => toObject(bytes)).toThrow(TypeError)
  })
})

describe("assign", () => {
  test("writes what toObject gives, and gives back the struct", () => {
    const shape = Shape.alloc({ count: 2 }, bytes.length)
    expect(assign(shape, values)).toBe(shape)
    expect(structBytes(shape)).toEqual(bytes)
    assign(shape, toObject(shape))
    expect(structBytes(shape)).toEqual(bytes)
  })

  test("members left out, or undefined, stay as they are", () => {
    const shape = new Shape(bytes.slice())
    assign(shape, { origin: { y: 1 }, name: undefined })
    expect(toObject(shape)).toStrictEqual({ ...values, origin: { x: 9, y: 1 } })
  })

  test("copies from another struct with the same members, whatever its layout", () => {
    const wide = assign(Wide.alloc(), new Point(new Uint8Array([3, 4])))
    expect(toObject(wide)).toEqual({ y: 4, x: 3 })
    const point = assign(Point.alloc(), wide)
    expect([...structBytes(point)]).toEqual([3, 4])
  })

  test("arrays and bytes keep their length", () => {
    const shape = new Shape(bytes.slice())
    assign(shape, { tags: new Uint16Array([8, 9]), points: [{ x: 5 }, {}] })
    expect([...shape.tags]).toEqual([8, 9])
    expect(toObject(shape).points).toEqual([
      { x: 5, y: 2 },
      { x: 3, y: 4 },
    ])
    expect(() => assign(shape, { points: [{ x: 1 }] })).toThrow(
      /^points has 2 items in this struct, but is given 1$/,
    )
    expect(() => assign(shape, { tags: [1, 2, 3] })).toThrow(RangeError)
    expect(() => assign(shape, { raw: new Uint8Array(3) })).toThrow(/raw has 2 bytes/)
    // @ts-expect-error not an array
    expect(() => assign(shape, { points: 3 })).toThrow(/^points must be an array/)
    expect(() => assign(shape, { points: "ab" })).toThrow(/^points must be an array/)
  })

  test("a field that the layout came from is written, and the layout stays", () => {
    const shape = new Shape(bytes.slice())
    assign(shape, { count: 1 })
    expect([shape.count, shape.points.length]).toEqual([1, 2])
  })

  test("constants and checksums are skipped: update writes them", () => {
    const p = update(assign(Packet.alloc(), { start: 0, id: 1, sum: 99 }))
    expect(toObject(p)).toEqual({ start: 0x7e, id: 1, sum: 0x7f })
    expect(check(p)).toEqual([])
  })

  test("a member the struct does not have is an error", () => {
    const shape = new Shape(bytes.slice())
    // @ts-expect-error misspelled
    expect(() => assign(shape, { orgin: { x: 1 } })).toThrow(/orgin is not a member/)
    // @ts-expect-error a nested one is named by its path
    expect(() => assign(shape, { points: [{}, { z: 1 }] })).toThrow(/^points\.1\.z is not a member/)
    // more is optional, and the bytes are too short for it
    expect(() => assign(shape, { more: 1 })).toThrow(RangeError)
    // @ts-expect-error not an object
    expect(() => assign(shape, 3)).toThrow(TypeError)
  })

  test("a class from defineStruct: a length is written before the array it gives", () => {
    const mesh = new Mesh({ byteLength: 20 })
    // in the class's order, not the object's
    assign(mesh, { ids: [7, 8, 9], at: { x: 3, y: 4 }, name: "abc", count: 3 })
    expect(toObject(mesh)).toStrictEqual({
      count: 3,
      name: "abc",
      at: { x: 3, y: 4, sum: 7, norm: 5 },
      ids: [7, 8, 9],
    })
    // its computed fields and getters cannot be set, so they are skipped
    const copy = assign(new Mesh({ byteLength: 20 }), toObject(mesh))
    expect(structBytes(copy)).toEqual(structBytes(mesh))
  })

  test("an array", () => {
    const points = Points.view(new Uint8Array(4))
    assign(points, values.points)
    expect([...structBytes(points)]).toEqual([1, 2, 3, 4])
    expect(() => assign(points, [])).toThrow(/^The array has 2 items/)
  })
})
