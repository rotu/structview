/**
 * @file One layout, read in more than one way: `measure`, for how much of a stream a struct takes,
 *   and `decode`, for its values copied out of the bytes. (`view`, `viewPrefix` and `alloc` are in
 *   binary.test.ts.)
 */
import {
  alloc,
  binary,
  decode,
  defineStruct,
  f32,
  fromStruct,
  measure,
  structBytes,
  update,
  view,
  type Plain,
  type View,
} from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })
const be = binary({ endian: "big" })

const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)

/** A payload whose length is in the header, and a checksum after it */
const Packet = le.obj((d) => {
  const start = d.const(d.u16, 0x5242)
  const length = d.static(d.u16)
  const id = d.u8()
  const payload = d.bytes({ length })
  return {
    params: { length },
    fields: {
      start,
      length,
      id,
      payload,
      sum: d.checksum(d.u8, sum8, d.span(0, d.end(payload))),
    },
  }
})

function packet(id: number, payload: number[]): Uint8Array {
  const p = alloc(Packet, { length: payload.length })
  p.id = id
  p.payload.set(payload)
  return structBytes(update(p))
}

function concat(...parts: Uint8Array[]): Uint8Array {
  return new Uint8Array(parts.flatMap((part) => [...part]))
}

describe("measure", () => {
  test("gives a struct's size, whatever follows it", () => {
    const bytes = packet(1, [1, 2, 3])
    expect(measure(Packet, bytes)).toBe(9)
    expect(measure(Packet, concat(bytes, bytes))).toBe(9)
  })

  test("gives more than the bytes there while some are missing", () => {
    const bytes = packet(1, [1, 2, 3])
    // before the length is there, the least any packet takes; from then on, this packet's size
    const measured = Array.from(bytes, (_, i) => measure(Packet, bytes.subarray(0, i)))
    expect(measured).toEqual([6, 6, 6, 6, 9, 9, 9, 9, 9])
  })

  test("reads only the bytes given, not what follows them in the buffer", () => {
    const buffer = concat(packet(1, [1, 2, 3]), packet(2, []))
    expect(measure(Packet, buffer.subarray(9, 11))).toBe(6)
    expect(measure(Packet, buffer.subarray(9))).toBe(6)
    expect(measure(Packet, buffer.subarray(0, 3))).toBe(6)
  })

  test("splits a stream into its packets, in chunks of any size", () => {
    const packets = [packet(1, [1, 2, 3]), packet(2, []), packet(3, Array(300).fill(7))]
    const stream = concat(...packets)
    for (const chunk of [1, 2, 5, 64, stream.length]) {
      const found: Uint8Array[] = []
      let pending = new Uint8Array()
      for (let at = 0; at < stream.length; at += chunk) {
        pending = concat(pending, stream.subarray(at, at + chunk)) as Uint8Array<ArrayBuffer>
        let n: number
        while (0 < pending.length && (n = measure(Packet, pending)) <= pending.length) {
          found.push(pending.slice(0, n))
          pending = pending.slice(n)
        }
      }
      expect(pending.length).toBe(0)
      expect(found).toEqual(packets)
    }
  })

  test("a fixed struct has its size before any of its bytes", () => {
    expect(measure(le.struct({ x: le.f32, y: le.f32 }), new Uint8Array())).toBe(8)
    const Kind = le.obj((d) => ({ fields: { kind: d.static(d.u8), value: d.u32() } }))
    expect(measure(Kind, new Uint8Array())).toBe(5)
  })

  test("follows lengths in nested structs, and positions", () => {
    const Name = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, text: d.bytes({ length: n }) } }
    })
    const Entry = le.struct({ first: Name, last: Name })
    const bytes = new Uint8Array([2, 65, 66, 3, 67, 68, 69])
    const measured = Array.from({ length: 8 }, (_, i) => measure(Entry, bytes.subarray(0, i)))
    expect(measured).toEqual([2, 4, 4, 4, 7, 7, 7, 7])
    const File = be.obj((d) => {
      const at = d.static(d.u16)
      return { params: { at }, fields: { at, value: d.abs(at, d.u32) } }
    })
    expect(measure(File, new Uint8Array([1, 0]))).toBe(260)
  })

  test("a struct that gives its own size: its members that take the rest are bounded by it", () => {
    const Chunk = le.obj((d) => {
      const size = d.static(d.u8)
      return {
        params: { size },
        byteLength: size,
        fields: { size, more: le.optional(le.u8), body: d.abs(2, d.bytes()) },
      }
    })
    expect(measure(Chunk, new Uint8Array([5]))).toBe(5)
    // a size too small for its members is an error, not a wait for more bytes
    expect(() => measure(Chunk, new Uint8Array([1]))).toThrow(RangeError)
  })

  test("takes the params a view takes", () => {
    const Frame = le.obj((d) => {
      const channels = d.param()
      return { params: { channels }, fields: { samples: d.array(d.i16, { length: channels }) } }
    })
    expect(measure(Frame, new Uint8Array(1), { channels: 3 })).toBe(6)
    // @ts-expect-error needs channels
    expect(() => measure(Frame, new Uint8Array(1))).toThrow(/needs the param channels/)
  })

  test("a struct whose size is its space has none of its own to measure", () => {
    const Rest = le.obj((d) => ({
      params: { size: d.space },
      fields: { kind: d.u8(), body: d.bytes() },
    }))
    // @ts-expect-error its size is where it is placed
    expect(() => measure(Rest, new Uint8Array(4))).toThrow(/space/)
    // in a region of a known size, it does
    const Outer = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, rest: d.as(d.bytes({ length: n }), Rest) } }
    })
    expect(measure(Outer, new Uint8Array([9]))).toBe(10)
  })

  test("a size that is not one is an error, however few bytes there are", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, data: d.bytes({ length: d.calc([n], (x) => x - 4) }) } }
    })
    expect(() => measure(S, new Uint8Array([1]))).toThrow(RangeError)
  })
})

describe("decode", () => {
  const Point = le.struct({ x: le.u8, y: le.u8 })
  const Shape = le.obj((d) => {
    const count = d.static(d.u8)
    return {
      params: { count, size: d.space },
      fields: {
        count,
        origin: Point,
        points: d.array(Point, { length: count }),
        big: d.u64(),
        tags: d.array(d.u16, { length: 2 }),
        name: d.as(d.bytes({ length: 4 }), binary.cstring),
        raw: d.bytes({ length: 2 }),
        more: le.optional(le.u8),
      },
    }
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

  test("gives plain values, typed from the layout", () => {
    const shape = decode(Shape, bytes)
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
    expectTypeOf(shape).toEqualTypeOf<Plain<typeof Shape>>()
    // the same layout's view is live, over the bytes
    expectTypeOf<View<typeof Shape>["points"]>().not.toBeArray()
  })

  test("copies: the source's bytes can be reused", () => {
    const source = bytes.slice()
    const shape = decode(Shape, source)
    source.fill(0)
    expect(shape).toStrictEqual(values)
    shape.raw[0] = 1
    expect(source[bytes.length - 2]).toBe(0)
  })

  test("must fill its bytes, as a view must, and takes the same params", () => {
    expect(() => decode(Point, new Uint8Array(3))).toThrow(RangeError)
    const Row = le.obj((d) => {
      const n = d.param()
      return { params: { n }, fields: { cells: d.array(d.u8, { length: n }) } }
    })
    expect(decode(Row, new Uint8Array([1, 2]), { n: 2 })).toEqual({ cells: [1, 2] })
  })

  test("an array's layout gives a JavaScript array", () => {
    expect(decode(le.array(Point), new Uint8Array([1, 2, 3, 4]))).toEqual(values.points)
    expect(decode(le.array(le.u16), new Uint8Array([1, 0, 2, 0]))).toEqual([1, 2])
  })

  test("a member of a class from defineStruct gives its fields and getters, not its methods", () => {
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
    const S = le.struct({ at: Vec2 })
    const s = decode(S, new Float32Array([3, 4]))
    expect(s).toStrictEqual({ at: { x: 3, y: 4, sum: 7, norm: 5 } })
    expectTypeOf(s.at).toEqualTypeOf<{ x: number; y: number; sum: number; norm: number }>()
  })

  test("a member named __proto__ is a value like any other", () => {
    const S = le.struct({ ["__proto__"]: le.u8, a: le.u8 })
    const s = decode(S, new Uint8Array([1, 2]))
    expect(Object.entries(s)).toEqual([
      ["__proto__", 1],
      ["a", 2],
    ])
    expect(Object.getPrototypeOf(s)).toBe(Object.prototype)
  })
})

test("measure, then view: reading packets as they arrive", () => {
  const bytes = concat(packet(1, [5]), packet(2, [6, 7]))
  const ids: number[] = []
  for (let at = 0; at < bytes.length;) {
    const n = measure(Packet, bytes.subarray(at))
    ids.push(view(Packet, bytes.subarray(at, at + n)).id)
    at += n
  }
  expect(ids).toEqual([1, 2])
})
