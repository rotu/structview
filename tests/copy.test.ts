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
import { bind } from "#src/library-bind.ts"
import { standard } from "#src/library-standard.ts"
import { check, update } from "#src/library-write.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const library = {
  types: {
    Point: {
      type: "struct",
      size: 2,
      fields: {
        x: { at: 0, type: "u8" },
        y: { at: 1, type: "u8" },
      },
    },
    Points: { type: "array", of: "Point", stride: 2, length: 2 },
    Wide: {
      type: "struct",
      size: 16,
      fields: {
        y: { at: 0, type: "f64le" },
        x: { at: 8, type: "f64le" },
      },
    },
    Shape: {
      type: "struct",
      onLayout: "after_points",
      fields: {
        count: { at: 0, type: "u8", readonly: true },
        origin: { at: 1, type: "Point" },
        points: { type: "array", of: "Point", stride: 2 },
        big: { type: "u64le" },
        tags: { type: "array", of: "u16le", stride: 2, length: 2 },
        name: { type: "cstring", size: 4 },
        raw: { type: "bytes", size: 2 },
        more: { type: "u8", optional: true },
      },
    },
    Packet: {
      type: "struct",
      size: 3,
      onFinish: "sum",
      fields: {
        start: { at: 0, type: "u8", value: 0x7e },
        id: { at: 1, type: "u8" },
        sum: { at: 2, type: "u8" },
      },
    },
  },
} as const
const { Point, Points, Wide, Shape, Packet } = bind(library, {
  types: standard.types,
  hooks: {
    after_points(c) {
      const { count, origin, points, big, tags, name, raw, more } = c.fields
      const f1 = points.place({ at: origin.end, length: count.value })
      const f2 = big.place({ at: f1.end })
      const f3 = tags.place({ at: f2.end })
      const f4 = name.place({ at: f3.end })
      const { end } = raw.place({ at: f4.end })
      return { end: end < c.space ? more.place({ at: end }).end : end }
    },
    sum: (_view, bytes) => ({ sum: bytes.subarray(0, 2).reduce((s, x) => (s + x) & 0xff, 0) }),
  },
})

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
    const fields = {
      ["__proto__"]: { at: 0, type: "u8" },
      a: { at: 1, type: "u8" },
    } as const
    const { S } = bind({ types: { S: { type: "struct", size: 2, fields } } }, standard)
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

  test("a field that sets the layout must have the value the struct has", () => {
    const shape = new Shape(bytes.slice())
    assign(shape, { count: 2 })
    expect(() => assign(shape, { count: 3 })).toThrow(/count is 2 in this struct, not 3/)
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
