/**
 * @file A draft of types that are values (docs/design/combinators.md): each is called to say more
 *   of it, and a library names those of a format. A struct type is a class of views.
 */
import { toObject, assign, Struct, structByteLength, structBytes, type Plain } from "#src/mod.ts"
import { remainder } from "#src/library-shapes.ts"
import { be, le, type Tools } from "#src/library-tools.ts"
import { library, type ValueReader, type ValueWriter } from "#src/library-types.ts"
import { check, update } from "#src/library-write.ts"
import type { AnyType, ArrayView, SequenceView, SettableItems } from "#src/library.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { Bitmap } from "./formats/bmp.schema.ts"
import { Ipv4 } from "./formats/ipv4.schema.ts"

// ---- a packet with a bit of everything ----------------------------------------------------------

const declarePacket = ({ struct, array, sequence, u8, u16, u64, utf8 }: Tools) => {
  const Point = struct({ size: 2, fields: { x: u8({ at: 0 }), y: u8({ at: 1 }) } })
  const Name = struct({
    fields: { n: u8({ at: 0 }), text: utf8 },
    layout: ({ fields: { n, text } }) => text.place({ at: n.end, size: n.value }),
  })
  const Info = struct({
    size: 3,
    fields: { count: u8({ at: 0 }), width: u8({ at: 1 }), names_size: u8({ at: 2 }) },
  })
  const Packet = struct({
    open: true,
    fields: {
      start: u16({ at: 0, value: 21058 }),
      version: u8({ at: 2 }),
      info: Info({ at: 3 }),
      origin: Point({ at: 6 }),
      points: array(Point),
      tags: array(u16),
      names: sequence(Name),
      id: u64,
      sum: u8,
      extra: u8({ optional: true }),
    },
    /** Each part after the one before, with two tags for each unit of width */
    layout({ fields, space }) {
      const { count, width, names_size } = fields.info.fields
      const points = fields.points.place({ at: fields.origin.end, length: count.value })
      const tags = fields.tags.place({ at: points.end, length: width.value * 2 })
      const names = fields.names.place({
        at: tags.end,
        size: names_size.value,
        length: count.value,
      })
      const id = fields.id.place({ at: names.end })
      const { end } = fields.sum.place({ at: id.end })
      if (end < space) fields.extra.place({ at: end })
    },
    /** How many bytes come before the sum, and a version from 1 to 3 */
    finish: ({ version, extra }, bytes) => ({
      sum: bytes.length - (extra === undefined ? 1 : 2),
      version: 1 <= version && version <= 3 ? version : undefined,
    }),
  })
  return { Packet, Point, Name, Info }
}
const { Packet, Point, Name } = library(le, declarePacket)

const packetBytes = new Uint8Array([
  0x42, 0x52, 2, 2, 1, 7, 9, 8, 1, 2, 3, 4, 5, 0, 6, 0, 2, 0x48, 0x69, 3, 0x44, 0x61, 0x6e, 7, 0, 0,
  0, 0, 0, 0, 0, 99,
])
const packetValues = {
  start: 0x5242,
  version: 2,
  info: { count: 2, width: 1, names_size: 7 },
  origin: { x: 9, y: 8 },
  points: [
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ],
  tags: [5, 6],
  names: [
    { n: 2, text: "Hi" },
    { n: 3, text: "Dan" },
  ],
  id: 7n,
  sum: 99,
  extra: undefined,
}

const ipv4Bytes = new Uint8Array(28)
ipv4Bytes.set([0x46, 0, 0, 28])
ipv4Bytes.set([9, 8, 7, 6, 1, 2, 3, 4], 20)

const bmpBytes = new Uint8Array(54 + 24).map((_, i) => (54 <= i ? i - 54 : 0))
{
  const dv = new DataView(bmpBytes.buffer)
  dv.setUint16(0, 0x4d42, true)
  dv.setUint32(10, 54, true)
  dv.setInt32(18, 3, true)
  dv.setInt32(22, 2, true)
  dv.setUint16(26, 1, true)
  dv.setUint16(28, 24, true)
}

// ---- types ----

describe("a type is called to say more of it", () => {
  const { struct, array, sequence, sized, u8, u16, utf8, bytes } = le

  test("which gives another type, and does not change it", () => {
    const first = u8({ at: 1 })
    const S = struct({ size: 4, fields: { a: first, b: first({ at: 2 }), c: first({ value: 7 }) } })
    const s = S.alloc()
    s.a = 1
    s.b = 2
    expect([...structBytes(s)]).toEqual([0, 1, 2, 0])
    // @ts-expect-error a fixed value
    expect(() => (s.c = 3)).toThrow(TypeError)
  })

  test("a list can be used by itself, whatever was said of it", () => {
    const items = array(u8)({ length: 3, stride: 2 })
    expect([...items.encode([1, 2, 3])]).toEqual([1, 0, 2, 0, 3, 0])
    // Of what is said twice, the last holds
    expect([...items({ length: 2 }).encode([1, 2])]).toEqual([1, 0, 2, 0])
    expect([...items({ stride: 1 }).encode([1, 2, 3])]).toEqual([1, 2, 3])
    expect(array(u16)({ size: 4 }).read(new Uint8Array([1, 0, 2, 0]))).toEqual([1, 2])
  })

  test("only with what it takes", () => {
    const calls: [() => unknown, RegExp][] = [
      // @ts-expect-error misspelled
      [() => u16({ att: 2 }), /does not take att/],
      // @ts-expect-error misspelled, with something that is not
      [() => array(u16)({ at: 2, lenght: 2 }), /an array does not take lenght/],
      // @ts-expect-error it is not an array
      [() => u16({ length: 2 }), /does not take length/],
      // @ts-expect-error it has a size
      [() => u16({ size: 1 }), /The size of a value is 2, not 1/],
      // @ts-expect-error it has a size
      [() => Point({ size: 3 }), /The size of Point is 2, not 3/],
      // @ts-expect-error it says itself where it ends
      [() => Name({ size: 3 }), /Name says itself where it ends/],
      // @ts-expect-error its items do not start at equal distances
      [() => sequence(Name)({ stride: 2 }), /a sequence does not take stride/],
      // @ts-expect-error that is before it
      [() => sized(u8, bytes)({ size: 2 }), /does not take size/],
      // @ts-expect-error not a number
      [() => u16({ value: "x" }), /A fixed value: u16 cannot hold x/],
      [() => u16({ value: 1.5 }), /u16 cannot hold 1.5/],
      [() => utf8({ size: 2, value: "abc" }), /too long for 2/],
      [() => bytes({ size: -1 }), /size of a value is -1, which is not a non-negative/],
      [() => array(u8)({ length: 0.5 }), /The length of an array is 0\.5/],
      [() => array(u16)({ length: 2, stride: 1 }), /stride of an array must be at least 2, not 1/],
      [() => array(u16)({ size: 3 }), /The length of an array is 1\.5/],
      [() => array(u16)({ size: 4, length: 1 }), /an array is 2 bytes, but its place is 4/],
      [() => sequence(Name)({ length: -1 }), /The length of a sequence is -1/],
    ]
    for (const [call, error] of calls) expect(call).toThrow(error)
  })

  test("a fixed value is a value of the type", () => {
    const bytesOf = (value: AnyType, size: number) => {
      const S = struct({ size, fields: { value } }) as unknown as { alloc(): Struct }
      return [...structBytes(S.alloc())]
    }
    // It says the size, of a type without one
    expect(bytesOf(bytes({ at: 0, value: new Uint8Array([0x89, 0x50]) }), 2)).toEqual([0x89, 0x50])
    expect(bytesOf(utf8({ at: 0, value: "RIFF" }), 4)).toEqual([0x52, 0x49, 0x46, 0x46])
    expect(bytesOf(utf8({ at: 0, value: "BIN", size: 4 }), 4)).toEqual([0x42, 0x49, 0x4e, 0])
    expect(bytesOf(le.u64({ at: 0, value: 2n ** 64n - 1n }), 8)).toEqual(Array(8).fill(255))
    expect(bytesOf(be.f32({ at: 0, value: 0.1 }), 4)).toEqual([0x3d, 0xcc, 0xcc, 0xcd])
    expect(bytesOf(le.bool({ at: 0, value: true }), 1)).toEqual([1])
  })
})

describe("a library", () => {
  test("can be made with either byte order", () => {
    const declare = ({ struct, u16 }: Tools) => ({
      S: struct({ size: 2, fields: { a: u16({ at: 0 }) } }),
    })
    const read = (tools: Tools) => library(tools, declare).S.read(new Uint8Array([1, 2]))
    expect([read(le), read(be)]).toEqual([{ a: 0x201 }, { a: 0x102 }])
    // And one can have both
    const Both = le.struct({ size: 4, fields: { a: le.u16({ at: 0 }), b: be.u16({ at: 2 }) } })
    expect(Both.read(new Uint8Array([1, 2, 1, 2]))).toEqual({ a: 0x201, b: 0x102 })
  })

  test("names its types, and what is in them", () => {
    const { Outer, Names } = library(le, ({ struct, array, sequence, u8 }) => {
      const Inner = struct({ size: 2, fields: { n: u8({ at: 0 }) } })
      const Outer = struct({
        open: true,
        fields: {
          named: Name({ at: 0 }),
          inner: Inner({ at: 1 }),
          list: array(array(Inner)),
        },
        layout: ({ fields: { list } }) => list.place({ at: 3, length: 1, of: { length: 2 } }),
      })
      return { Outer, Names: sequence(Name) }
    })
    expect([Outer.name, Point.name]).toEqual(["Outer", "Point"])
    const read = (size: number) => () => new Outer(new Uint8Array(size))
    expect(read(0)).toThrow(/^Name\.n needs 1 bytes, but only 0 are left/)
    expect(read(2)).toThrow(/^Outer\.inner needs 2 bytes, but only 1 are left/)
    expect(read(6)).toThrow(/^Outer\.list needs 4 bytes, but only 3 are left/)
    // One that has a name already keeps it
    expect(() => [...Names.view(new Uint8Array([2, 65]))]).toThrow(/^Name\.text needs 2 bytes/)
    expect(() => Names.viewPrefix(new Uint8Array(2))).toThrow(/^Names does not say/)
    // Without one, it still says what it is
    const S = le.struct({ size: 2, fields: {} })
    expect(() => new S(new Uint8Array(1))).toThrow(/^a struct needs 2 bytes/)
  })
})

// ---- laws ----

describe("copying a view out", () => {
  test("has what was written to it", () => {
    const bytes = packetBytes.slice()
    const v = Packet.view(bytes)
    v.points.item(0).x = 50
    v.tags.setItem(1, 600)
    v.points.item(1).y = 7
    const copy = toObject(v)
    expectTypeOf(copy).toEqualTypeOf<Plain<typeof v>>()
    expectTypeOf(copy.points).toEqualTypeOf<{ x: number; y: number }[]>()
    expect(copy).toMatchObject({
      points: [
        { x: 50, y: 2 },
        { x: 3, y: 7 },
      ],
      tags: [5, 600],
    })
    expect(toObject(Packet.view(bytes))).toEqual(copy)
  })

  test("maps with what a basic type reads as, and nothing else changes", () => {
    // Reading is a functor in the basic types: read with f after each is f applied to the result
    const double = (x: number) => x * 2
    const { u8, u16 } = le
    const doubled = le.basic({
      size: 2,
      get: (dv: DataView, at: number) => double(u16.get(dv, at)),
      // What it writes reads back the same
      set: (dv: DataView, at: number, value: number) => u16.set(dv, at, value / 2),
    })
    const twice = library({ ...le, u16: doubled as never as typeof u16 }, declarePacket)
    expect(toObject(twice.Packet.view(packetBytes))).toEqual({
      ...packetValues,
      start: double(packetValues.start),
      tags: packetValues.tags.map(double),
    })
    // and what is not a number can be read as one
    const named = le.basic({ size: 1, get: (dv: DataView, at: number) => `#${u8.get(dv, at)}` })
    const Pair = le.struct({ size: 2, fields: { x: named({ at: 0 }), y: named({ at: 1 }) } })
    const p = toObject(Pair.view(new Uint8Array([1, 2])))
    expect(p).toEqual({ x: "#1", y: "#2" })
    expectTypeOf(p).toEqualTypeOf<{ x: string; y: string }>()
  })

  test("gives plain values, typed from the declaration", () => {
    const packet = toObject(Packet.view(packetBytes))
    expect(packet).toEqual(packetValues)
    expectTypeOf(packet).toEqualTypeOf<{
      start: number
      version: number
      info: { count: number; width: number; names_size: number }
      origin: { x: number; y: number }
      points: { x: number; y: number }[]
      tags: number[]
      names: { n: number; text: string }[]
      id: bigint
      sum: number
      extra: number | undefined
    }>()
    expect(structuredClone(packet)).toEqual(packetValues)
  })
})

describe("a view", () => {
  test("is a Struct: what takes one takes it", () => {
    const p = Packet.view(packetBytes)
    expect(p).toBeInstanceOf(Struct)
    expect(structByteLength(p)).toBe(packetBytes.length)
    expect(structBytes(p.points)).toEqual(new Uint8Array([1, 2, 3, 4]))
    const point = Point.view(new Uint8Array(2))
    assign(point, { x: 3, y: 4 })
    expect([point.x, point.y]).toEqual([3, 4])
  })

  test("members are set, but for a fixed value", () => {
    const p = Packet.view(packetBytes.slice())
    // @ts-expect-error a fixed value
    expect(() => (p.start = 3)).toThrow(TypeError)
    // one that `finish` has a value for, or only accepts or not, can be set
    p.sum = 3
    p.version = 3
    expect(p.version).toBe(3)
  })

  test("keeps the layout it was made with, whatever is written to the fields that it came from", () => {
    const bytes = new Uint8Array([2, 65, 66, 67])
    const name = Name.viewPrefix(bytes)
    name.n = 3
    expect([name.n, name.text]).toEqual([3, "AB"])
    name.text = "YZ"
    expect(Name.view(bytes).text).toBe("YZC")
    // The bytes can be written in other ways too
    const other = Name.view(bytes)
    bytes[0] = 1
    expect([other.n, other.text, Name.viewPrefix(bytes).text]).toEqual([1, "YZC", "Y"])
  })

  test("array items are checked, and set only if they are values", () => {
    const p = Packet.view(packetBytes.slice())
    expect(() => p.tags.item(2)).toThrow(RangeError)
    p.tags.set([1, 2])
    expect([...p.tags]).toEqual([1, 2])
    expect(() => p.tags.set([1])).toThrow(RangeError)
    // @ts-expect-error structs are changed through themselves
    expect(() => p.points.setItem(0, {})).toThrow(TypeError)
  })
})

describe("a struct type is a class", () => {
  test("new makes a view, as view does", () => {
    const p = new Packet(packetBytes)
    expect(p).toBeInstanceOf(Packet)
    expect(p.constructor).toBe(Packet)
    expect(toObject(p)).toEqual(packetValues)
    expectTypeOf(p.points.item(0).x).toBeNumber()
    expect(() => new Point(packetBytes.subarray(0, 1))).toThrow(RangeError)
  })

  test("it can be extended, with members inferred in the methods", () => {
    class Vector extends Point {
      /** Set by each instance, so it shows that the constructor runs */
      readonly scale = 2
      get norm(): number {
        expectTypeOf(this.x).toBeNumber()
        return Math.hypot(this.x, this.y) * this.scale
      }
    }
    const bytes = new Uint8Array([3, 4, 5])
    for (const v of [
      new Vector(bytes.subarray(0, 2)),
      Vector.view(bytes.subarray(0, 2)),
      Vector.viewPrefix(bytes),
    ]) {
      expectTypeOf(v).toEqualTypeOf<Vector>()
      expect(v).toBeInstanceOf(Vector)
      expect(v.norm).toBe(10)
      expect(structByteLength(v)).toBe(2)
    }
    const v = new Vector(bytes.subarray(0, 2))
    v.x = 0
    expect([bytes[0], v.norm]).toEqual([0, 8])
    const made = Vector.alloc({ x: 3, y: 4 })
    expectTypeOf(made).toEqualTypeOf<Vector>()
    expect(made.norm).toBe(10)
  })

  test("a struct in another is a plain view: extending its class does not reach it", () => {
    class Vector extends Point {
      get norm(): number {
        return Math.hypot(this.x, this.y)
      }
    }
    const { origin } = new Packet(packetBytes)
    expect(origin).toBeInstanceOf(Point)
    expect(origin).not.toBeInstanceOf(Vector)
    // but one can be made of it
    expect(new Vector(structBytes(origin)).norm).toBe(Math.hypot(9, 8))
  })
})

// ---- where things are ---------------------------------------------------------------------------

describe("the walk", () => {
  const { struct, array, u8, u16, bytes } = le

  test("a type from another module has its members inferred", () => {
    const packet = new Ipv4(ipv4Bytes)
    expectTypeOf(packet.ttl).toBeNumber()
    expectTypeOf(packet.payload).toEqualTypeOf<Uint8Array>()
    expect([packet.options, packet.payload]).toEqual([
      new Uint8Array([9, 8, 7, 6]),
      new Uint8Array([1, 2, 3, 4]),
    ])
    const bitmap = new Bitmap(bmpBytes)
    expectTypeOf(bitmap.rows.item(0).item(0).g).toBeNumber()
    expect(bitmap.rows.item(1).item(0).b).toBe(12)
  })

  test("a source is filled, unless it is read by prefix; and may start anywhere in a buffer", () => {
    const longer = new Uint8Array([0, 0, 0, ...packetBytes, 5])
    expect(toObject(Packet.view(longer.subarray(3)))).toEqual({ ...packetValues, extra: 5 })
    expect(() => Name.view(new Uint8Array([1, 65, 66]))).toThrow(
      /Name is 2 bytes, but it is given 3/,
    )
    expect(toObject(Name.viewPrefix(new Uint8Array([1, 65, 66])))).toEqual({ n: 1, text: "A" })
  })

  test("any cut-off packet is a RangeError", () => {
    for (let i = 0; i < packetBytes.length; i++) {
      expect(() => Packet.view(packetBytes.subarray(0, i))).toThrow(RangeError)
    }
  })

  test("a struct can say its size, which its fields need not fill", () => {
    const Padded = struct({ size: 4, fields: { a: u8({ at: 1 }) } })
    const Both = struct({
      size: 12,
      fields: { all: array(Padded)({ at: 0, length: 2 }), last: Padded({ at: 8 }) },
    })
    expect([Padded.alloc(), Both.alloc()].map(structByteLength)).toEqual([4, 12])
    expect(structByteLength(Padded.viewPrefix(new Uint8Array(5)))).toBe(4)
    expect(() => new Padded(new Uint8Array(3))).toThrow(/needs 4 bytes, but only 3 are left/)
    const both = new Both(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 0]))
    expect(toObject(both)).toEqual({ all: [{ a: 1 }, { a: 5 }], last: { a: 9 } })
  })

  test("a layout can say where a field ends, in place of its size", () => {
    const S = struct({
      open: true,
      fields: { from: u8({ at: 0 }), to: u8({ at: 1 }), some: bytes, rest: bytes },
      layout({ fields: { from, to, some, rest }, space }) {
        some.place({ at: from.value, to: to.value })
        rest.place({ at: to.value, to: space })
      },
    })
    expect(S.read(new Uint8Array([2, 4, 7, 8, 9]))).toEqual({
      from: 2,
      to: 4,
      some: new Uint8Array([7, 8]),
      rest: new Uint8Array([9]),
    })
    expect(() => S.read(new Uint8Array([4, 2, 7, 8, 9]))).toThrow(
      /The size of some is -2, which is not a non-negative integer/,
    )
    expect(() => S.read(new Uint8Array([2, 6, 7, 8, 9]))).toThrow(/needs 4 bytes, but only 3/)
  })

  test("an array of arrays whose length a field outside them gives", () => {
    const S = struct({
      open: true,
      fields: { n: u8({ at: 0 }), rows: array(array(u8)) },
      layout: ({ fields: { n, rows }, space }) =>
        rows.place({ at: n.end, to: space, of: { length: n.value } }),
    })
    const read = (...bytes: number[]) => S.read(new Uint8Array(bytes))
    expect(read(2, 1, 2, 3, 4)).toEqual({
      n: 2,
      rows: [
        [1, 2],
        [3, 4],
      ],
    })
    expect(() => read(2, 1, 2, 3)).toThrow(/The length of an array is 1\.5, which is not a non-neg/)
    expect(() => read(0, 1)).toThrow(/The stride of an array must be at least 1, not 0/)
  })

  test("a count too large for the bytes is an error before anything is read", () => {
    const { S, Signed } = library(le, ({ struct, array, u16, u32, i32 }) => ({
      S: struct({
        fields: { n: u32({ at: 0 }), xs: array(u16) },
        layout: ({ fields: { n, xs } }) => xs.place({ at: 4, length: n.value }),
      }),
      Signed: struct({
        fields: { n: i32({ at: 0 }), xs: array(u16) },
        layout: ({ fields: { n, xs } }) => xs.place({ at: 4, length: n.value }),
      }),
    }))
    const source = new Uint8Array([255, 255, 255, 255])
    expect(() => S.read(source)).toThrow(/S\.xs needs 8589934590 bytes/)
    expect(() => Signed.read(source)).toThrow(
      /The length of Signed\.xs is -1, which is not a non-negative integer/,
    )
  })

  test("where fields are does not depend on the order they are listed in", () => {
    const Rgb = struct({
      size: 3,
      fields: { r: u8({ at: 2 }), g: u8({ at: 1 }), b: u8({ at: 0 }) },
    })
    expect(Rgb.read(new Uint8Array([1, 2, 3]))).toEqual({ b: 1, g: 2, r: 3 })
  })

  test("fields can overlap, and can have a gap between them", () => {
    const S = struct({
      size: 4,
      fields: { word: u16({ at: 0 }), high: u8({ at: 1 }), later: u8({ at: 3 }) },
    })
    expect(S.read(new Uint8Array([1, 2, 9, 3]))).toEqual({ word: 0x201, high: 2, later: 3 })
  })
})

// ---- layouts ----

describe("a layout", () => {
  const { Person, Two } = library(le, ({ struct, sequence, u8, utf8 }) => {
    const Text = struct({
      fields: { length: u8({ at: 0 }), data: utf8 },
      layout: ({ fields: { length, data } }) => data.place({ at: length.end, size: length.value }),
    })
    const Person = struct({
      fields: { name: Text({ at: 0 }), city: Text, email: Text },
      layout({ fields: { name, city, email } }) {
        const f1 = city.place({ at: name.end })
        return email.place({ at: f1.end })
      },
    })
    const Two = struct({
      fields: { people: sequence(Person)({ at: 0, length: 2 }) },
      layout: ({ fields: { people } }) => people,
    })
    return { Text, Person, Two }
  })
  const bytes = new Uint8Array([2, 72, 105, 3, 68, 97, 110, 1, 33])
  const texts = ({ name, city, email }: InstanceType<typeof Person>) => [
    name.data,
    city.data,
    email.data,
  ]

  test("places the fields that do not say where they are, each after the one before", () => {
    expect(texts(new Person(bytes))).toEqual(["Hi", "Dan", "!"])
    for (let i = 0; i < bytes.length; i++) {
      expect(() => new Person(bytes.subarray(0, i))).toThrow(RangeError)
    }
    // Positions are from the start of the struct, wherever that is
    const two = new Two(new Uint8Array([0, 1, 65, 0, ...bytes]))
    expect([...two.people].map(texts)).toEqual([
      ["", "A", ""],
      ["Hi", "Dan", "!"],
    ])
  })

  test("is the same when a struct is made: a field is written once it has a place", () => {
    const lengths = (name: number, city: number, email: number) => ({
      name: { length: name },
      city: { length: city },
      email: { length: email },
    })
    const person = Person.alloc(lengths(2, 3, 1))
    assign(person, toObject(new Person(bytes)))
    expect(structBytes(person)).toEqual(bytes)
    const made = Two.alloc({ people: [lengths(200, 0, 255), lengths(0, 7, 1)] })
    expect(structByteLength(made)).toBe(3 + 455 + 3 + 8)
    expect([...made.people][1]!.city.length).toBe(7)
    expect(() => Person.alloc(lengths(2, 300, 1))).toThrow(/cannot hold 300/)
    // One that is left out is 0, for the layout too
    expect(structByteLength(Person.alloc({ name: { length: 1 } }))).toBe(1 + 3)
  })

  test("can go through the fields without their names", () => {
    const S = le.struct({
      fields: { a: le.u16, b: le.u16 },
      layout({ fields }) {
        let end = 0
        for (const field of Object.values(fields)) ({ end } = field.place({ at: end }))
        return { end }
      },
    })
    expect(S.read(new Uint8Array([1, 0, 2, 0]))).toEqual({ a: 1, b: 2 })
  })

  test("reads what is in the structs that are in its own", () => {
    const { struct, u8, bytes } = le
    const Header = struct({ size: 2, fields: { size: u8({ at: 1 }) } })
    const Outer = struct({ size: 3, fields: { header: Header({ at: 1 }) } })
    const S = struct({
      fields: { header: Header({ at: 0 }), outer: Outer({ at: 2 }), data: bytes },
      layout({ fields: { header, outer, data } }) {
        const { size } = header.fields
        const inner = outer.fields.header
        expect([header.at, header.end, size.at, inner.at, outer.end]).toEqual([0, 2, 1, 1, 5])
        return data.place({ at: outer.end, size: size.value + inner.fields.size.value })
      },
    })
    const s = new S(new Uint8Array([0, 1, 0, 0, 2, 7, 8, 9]))
    expect(s.data).toEqual(new Uint8Array([7, 8, 9]))
    const made = S.alloc({ header: { size: 1 }, outer: { header: { size: 2 } } })
    expect([made.header.size, made.outer.header.size, made.data.length]).toEqual([1, 2, 3])
  })

  test("is typed: a field has a value if it is one, and is placed once", () => {
    const { struct, array, u8, u64, utf8 } = le
    const S = struct({
      fields: {
        tag: utf8({ at: 0, value: "TAG " }),
        size: u64({ at: 4 }),
        other: u8({ at: 12 }),
        text: utf8,
        list: array(u8)({ length: 2 }),
      },
      layout({ fields: { tag, size, other, text, list } }) {
        expectTypeOf(size.value).toEqualTypeOf<bigint>()
        expect(tag.value).toBe("TAG ")
        expect(other.value).toBe(0)
        // @ts-expect-error it has a place
        expect(() => other.place({ at: 12 })).toThrow(/other has a place already/)
        // @ts-expect-error it has none yet
        expect(() => text.end).toThrow(/text has no place yet/)
        // @ts-expect-error nothing says how long it is
        expect(() => text.place({ at: 13 })).toThrow(
          /text does not say where it ends: give it a size, or "to"/,
        )
        const typed = () => [
          // @ts-expect-error misspelled
          text.place({ at: 13, sise: 1 }),
          // @ts-expect-error one or the other
          text.place({ at: 13, size: 1, to: 14 }),
          // @ts-expect-error it is not an array
          text.place({ at: 13, size: 1, length: 1 }),
          // @ts-expect-error its type says it
          list.place({ at: 14, length: 1 }),
          // @ts-expect-error its items are not arrays
          list.place({ at: 14, of: { length: 1 } }),
        ]
        expect(typed).toBeTypeOf("function")
        expect(() => text.place({ at: -1, size: 1 })).toThrow(/-1, which is not a non-negative/)
        expect(() => text.place({ at: 13, size: 0.5 })).toThrow(/0.5, which is not a non-neg/)
        expect(() => text.place({ at: 13, to: 0 })).toThrow(/The size of text is -13, which is not/)
        const placed = text.place({ at: 13, size: Number(size.value) })
        expect([placed.at, placed.end]).toEqual([13, 14])
        // @ts-expect-error what a place gives is not to place again
        expect(() => placed.place({ at: 13, size: 1 })).toThrow(/text has a place already/)
        expect(placed.value).toBe("")
        const { end } = list.place({ at: placed.end })
        // @ts-expect-error an array has none
        expect(() => list.value).toThrow(/list is an array, not a value/)
        // @ts-expect-error nor fields
        expect(() => list.fields).toThrow(/list has no fields/)
        return { end }
      },
    })
    const source = new Uint8Array(16)
    source.set([84, 65, 71, 32, 1])
    expect(new S(source).list.length).toBe(2)
  })

  test("must place every field, and say where the struct ends", () => {
    const { struct, u8, utf8 } = le
    const read = (given: unknown, place = true) => {
      const { S } = library(le, () => ({
        S: struct({
          fields: { n: u8({ at: 0 }), text: utf8 },
          layout({ fields: { n, text } }) {
            if (place) text.place({ at: 1, size: n.value })
            return given as { end: number }
          },
        }),
      }))
      return S.read(new Uint8Array([2, 65, 66]))
    }
    expect(read({ end: 3 })).toEqual({ n: 2, text: "AB" })
    expect(() => read(undefined)).toThrow(/layout must give where S ends, as .*, not undefined/)
    expect(() => read({ end: "3" })).toThrow(/must give where S ends/)
    expect(() => read({ end: -1 })).toThrow(/The end of S is -1, which is not a non-negative/)
    expect(() => read({ end: 4 })).toThrow(/S needs 4 bytes, but only 3 are left/)
    expect(() => read({ end: 2 })).toThrow(/S\.text ends at 3, but S at 2/)
    expect(() => read({ end: 3 }, false)).toThrow(/The layout must place S\.text/)
    // An optional one is there if it does
    const Maybe = struct({
      fields: { n: u8({ at: 0 }), more: u8({ optional: true }) },
      layout: ({ fields: { n, more } }) => (n.value === 0 ? n : more.place({ at: n.end })),
    })
    expect(Maybe.read(new Uint8Array([0]))).toEqual({ n: 0, more: undefined })
    expect(Maybe.read(new Uint8Array([1, 7]))).toEqual({ n: 1, more: 7 })
  })

  test("can leave where a struct ends to its size", () => {
    const { struct, u8, bytes } = le
    const S = struct({
      size: 4,
      fields: { n: u8({ at: 0 }), data: bytes },
      layout({ fields: { n, data }, space }) {
        expect(space).toBe(4)
        data.place({ at: 1, size: n.value })
      },
    })
    expect(S.read(new Uint8Array([2, 7, 8, 9]))).toEqual({ n: 2, data: new Uint8Array([7, 8]) })
    expect(() => S.read(new Uint8Array([4, 7, 8, 9]))).toThrow(/data needs 4 bytes, but only 3/)
    expect(structByteLength(S.alloc())).toBe(4)
    // What it gives is not used, so it can be one expression
    const One = struct({
      size: 4,
      fields: { data: bytes },
      layout: ({ fields: { data } }) => data.place({ at: 1, size: 1 }),
    })
    expect(structByteLength(One.alloc())).toBe(4)
  })

  test("lays out the items of an array of arrays, however deep", () => {
    const { struct, array, u8 } = le
    const S = struct({
      fields: { width: u8({ at: 0 }), planes: array(array(array(u8))({ length: 2 })) },
      layout({ fields: { width, planes } }) {
        const wrong = () => [
          // @ts-expect-error its type says how many rows a plane has
          planes.place({ at: 1, length: 2, stride: 2, of: { length: 3 } }),
          // @ts-expect-error the items of a row are not arrays
          planes.place({ at: 1, length: 2, stride: 2, of: { of: { of: { length: 1 } } } }),
        ]
        expect(wrong).toBeTypeOf("function")
        expect(() => planes.place({ at: 1, length: 2, of: { of: { length: -1 } } })).toThrow(
          /The length of .* is -1, which is not a non-negative integer/,
        )
        // Each row is padded to an even number of bytes
        const stride = width.value + (width.value % 2)
        return planes.place({ at: 1, length: 2, of: { of: { length: width.value }, stride } })
      },
    })
    const s = new S(new Uint8Array([1, 1, 0, 2, 0, 3, 0, 4, 0]))
    const values = {
      width: 1,
      planes: [
        [[1], [2]],
        [[3], [4]],
      ],
    }
    expect(toObject(s)).toEqual(values)
    expect(structBytes(assign(S.alloc({ width: 1 }), values))).toEqual(structBytes(s))
  })

  test("says how far apart the items of an array are, in place of its type", () => {
    const { struct, array, u8 } = le
    const read = (options: { stride?: number; of?: { stride: number } }) =>
      struct({
        open: true,
        fields: { pairs: array(array(u8)({ length: 1 }))({ length: 2 }) },
        layout: ({ fields: { pairs } }) => pairs.place({ at: 0, ...options }),
      }).read(new Uint8Array([1, 2, 3, 4]))
    expect(read({})).toEqual({ pairs: [[1], [2]] })
    expect(read({ stride: 2 })).toEqual({ pairs: [[1], [3]] })
    // An item with a stride of its own is as long as that makes it
    expect(read({ stride: 2, of: { stride: 2 } })).toEqual({ pairs: [[1], [3]] })
    expect(() => read({ stride: 1, of: { stride: 2 } })).toThrow(/must be at least 2, not 1/)
  })

  test("runs for each item of a sequence, each time that is found", () => {
    let runs = 0
    const { struct, sequence, u8, bytes } = le
    const Item = struct({
      fields: { n: u8({ at: 0 }), data: bytes },
      layout({ fields: { n, data } }) {
        runs += 1
        return data.place({ at: 1, size: n.value })
      },
    })
    const All = struct({
      fields: { items: sequence(Item)({ at: 0, length: 3 }) },
      layout: ({ fields: { items } }) => items,
    })
    const all = new All(new Uint8Array(3))
    // Only the number of items is said, so where they end is found by going through them
    expect(runs).toBe(3)
    expect([...all.items].length).toBe(3)
    expect(runs).toBe(6)
  })

  test("can depend on a field through another one over the same bytes", () => {
    const { struct, array, u8, u16 } = be
    const S = struct({
      fields: { count: u16({ at: 0 }), low: u8({ at: 1 }), items: array(u8) },
      layout: ({ fields: { low, items } }) => items.place({ at: 2, length: low.value }),
    })
    expect([...S.encode({ count: 3, items: [7, 8, 9] })]).toEqual([0, 3, 7, 8, 9])
    expect(S.alloc({ low: 300 - 256 }).items.length).toBe(44)
    // However many bytes it takes, and even if its values can be gone through only once
    const many = Array.from({ length: 255 }, (_, i) => i)
    const once = { count: 255, items: many.values() }
    expect(S.read(S.encode(once)).items).toEqual(many)
  })

  test("a struct must say enough when it is declared", () => {
    const { struct, array, sequence, u8, u16, bytes } = le
    const a = u8({ at: 0 })
    const Open = struct({ open: true, fields: { a } })
    const layout = () => ({ end: 4 })
    const calls: [() => unknown, RegExp][] = [
      // @ts-expect-error nothing works it out from the fields
      [() => struct({ fields: { a } }), /Something must say where a struct ends/],
      // @ts-expect-error nor from the layout, if that does not give it
      [() => struct({ fields: { a }, layout: () => {} }).alloc(), /must give where a struct ends/],
      // @ts-expect-error its place says it
      [() => struct({ open: true, size: 4, fields: { a } }), /An open struct ends where its/],
      [
        () => struct({ size: -1, fields: {} }),
        /The size of a struct is -1, which is not a non-neg/,
      ],
      [
        () => struct({ size: 1, fields: { b: u16({ at: 0 }) } }),
        /b ends at 2, but its struct at 1/,
      ],
      [
        () => struct({ size: 1, fields: { b: u8 } }),
        /b does not say where it is: it needs an "at"/,
      ],
      [() => struct({ size: 4, fields: { b: bytes({ at: 0 }) } }), /b does not say where it ends/],
      [() => struct({ fields: { b: Open({ at: 0 }) }, layout }), /b does not say where it ends/],
      [() => struct({ size: 4, fields: { b: array(u8)({ at: 0 }) } }), /b does not say where it/],
      [() => struct({ size: 4, fields: { b: u8({ at: -1 }) } }), /The offset of b is -1, which/],
      [
        () => struct({ fields: { b: u8({ at: 0, optional: true }) }, layout }),
        /b is optional, so its "at" is for the layout to give/,
      ],
      [
        () => struct({ open: true, fields: { b: Name({ at: 0, optional: true }) } }),
        /b is optional, and has no fixed size/,
      ],
      // JavaScript would put it first
      [() => struct({ size: 4, fields: { a, 1: u8({ at: 1 }) } }), /name of the field 1 is a numb/],
      // @ts-expect-error not a type
      [() => struct({ size: 4, fields: { b: "u8" } }), /The field b has no type/],
      [() => sequence(Open), /The items of a sequence must say where they end/],
      [() => sequence(bytes), /The items of a sequence must say where they end/],
      [() => array(bytes), /The items of an array must have a size/],
      [() => array(struct({ size: 0, fields: {} })), /The items of a list must take some bytes/],
      // @ts-expect-error it has no get
      [() => le.basic({ size: 1 }), /A basic type must have a get function/],
    ]
    for (const [call, error] of calls) expect(call).toThrow(error)
  })
})

describe("an open struct", () => {
  /** Whose size alone says which fields it has */
  const { Info, Profile } = library(le, ({ struct, array, u16, u32, f32 }) => ({
    Info: struct({
      open: true,
      fields: {
        time: u32({ at: 0 }),
        start: f32({ at: 4, optional: true }),
        // What is at 8 is not known
        ping: u32({ at: 12, optional: true }),
      },
    }),
    /** Whose results are the last of it: what is before them depends on how many there are */
    Profile: struct({
      open: true,
      fields: {
        count: u16({ at: 6 }),
        mounting: f32({ optional: true }),
        heading: f32({ optional: true }),
        results: array(u16),
      },
      layout({ fields: { count, mounting, heading, results }, space }) {
        expectTypeOf(space).toBeNumber()
        const at = space - 2 * count.value
        if (12 <= at) mounting.place({ at: 8 })
        if (16 <= at) heading.place({ at: 12 })
        results.place({ at, length: count.value })
      },
    }),
  }))

  test("ends where its place does, and can hold more than its fields", () => {
    const bytes = new Uint8Array(20)
    bytes[0] = 1
    bytes[12] = 5
    const read = (size: number) => Info.read(bytes.subarray(0, size))
    expect(read(4)).toEqual({ time: 1, start: undefined, ping: undefined })
    // One that is only partly there is not there
    expect(read(7)).toEqual(read(4))
    expect(read(8)).toEqual({ time: 1, start: 0, ping: undefined })
    expect(read(15)).toEqual(read(8))
    expect(read(16)).toEqual({ time: 1, start: 0, ping: 5 })
    expect(read(20)).toEqual(read(16))
    expect(structByteLength(new Info(bytes))).toBe(20)
    // One that is not optional must be
    expect(() => read(3)).toThrow(/Info\.time needs 4 bytes, but only 3 are left/)
    expectTypeOf(Info.view(bytes).ping).toEqualTypeOf<number | undefined>()
    expectTypeOf(Info.view(bytes).time).toBeNumber()
  })

  test("gives its layout the space that there is", () => {
    for (const [header, mounting, heading] of [
      [8, undefined, undefined],
      [12, 0.5, undefined],
      [16, 0.5, 2],
    ] as const) {
      const value = { count: 3, mounting, heading, results: [1, 2, 3] }
      const bytes = Profile.encode(value, header + 6)
      expect([...bytes.subarray(header)]).toEqual([1, 0, 2, 0, 3, 0])
      expect(Profile.read(bytes)).toEqual(value)
    }
    expect(() => Profile.encode({ count: 3 }, 5)).toThrow(RangeError)
    expect(() => Profile.encode({ count: 0, mounting: 1 }, 8)).toThrow(
      /^mounting is not in this struct/,
    )
  })

  test("must have a place that says where it ends", () => {
    const { struct, array, sized, u8 } = le
    const error = /Info does not say where it ends, so something must say its size/
    expect(() => Info.viewPrefix(new Uint8Array(8))).toThrow(error)
    expect(() => Info.measure(new Uint8Array(8))).toThrow(error)
    expect(() => Info.alloc({ time: 1 })).toThrow(error)
    expect([...structBytes(Info.alloc({ time: 1 }, 6))]).toEqual([1, 0, 0, 0, 0, 0])

    // A size, a stride, a place in a layout, or a prefix each say that
    const bytes = new Uint8Array([8, 1, 0, 0, 0, 0, 0, 0, 0, 9])
    const value = { time: 1, start: 0, ping: undefined }
    const Sized = struct({ size: 10, fields: { info: Info({ at: 1, size: 8 }) } })
    expect(Sized.read(bytes)).toEqual({ info: value })
    expect(new Sized(bytes).info).toBeInstanceOf(Info)
    const Strided = array(Info)({ stride: 8 })
    expect(Strided.read(bytes.subarray(1, 9))).toEqual([value])
    const Placed = struct({
      fields: { n: u8({ at: 0 }), info: Info, last: u8 },
      layout({ fields: { n, info, last } }) {
        // @ts-expect-error it needs a size
        expect(() => info.place({ at: 1 })).toThrow(/info does not say where it ends/)
        return last.place({ at: info.place({ at: 1, size: n.value }).end })
      },
    })
    expect(Placed.read(bytes)).toEqual({ n: 8, info: value, last: 9 })
    const Prefixed = struct({
      fields: { info: sized(u8, Info)({ at: 0 }), last: u8 },
      layout: ({ fields: { info, last } }) => last.place({ at: info.end }),
    })
    expect(Prefixed.read(bytes)).toEqual({ info: value, last: 9 })
  })
})

describe("an optional field that a layout places", () => {
  const { Person, People } = library(le, ({ struct, sequence, u8, utf8, bool }) => {
    const Text = struct({
      fields: { length: u8({ at: 0 }), data: utf8 },
      layout: ({ fields: { length, data } }) => data.place({ at: length.end, size: length.value }),
    })
    // Listed in another order than they are in
    const Person = struct({
      fields: {
        note: Text({ optional: true }),
        email: Text,
        city: Text,
        name: Text({ at: 1 }),
        has_note: bool({ at: 0 }),
      },
      layout({ fields: { has_note, name, ...f } }) {
        const city = f.city.place({ at: name.end })
        const email = f.email.place({ at: city.end })
        return has_note.value ? f.note.place({ at: email.end }) : email
      },
    })
    return { Person, People: sequence(Person)({ length: 2 }) }
  })
  const plain = new Uint8Array([0, 2, 72, 105, 0, 1, 33])
  const noted = new Uint8Array([1, 2, 72, 105, 0, 1, 33, 2, 79, 75])

  test("is there if it is placed, whatever order the fields are listed in", () => {
    const { name, city, email, note } = new Person(plain)
    expect([name.data, city.data, email.data, note]).toEqual(["Hi", "", "!", undefined])
    expect(new Person(noted).note?.data).toBe("OK")
    const two = People.view(new Uint8Array([...plain, ...noted]))
    expect([...two].map((p) => p.note?.data)).toEqual([undefined, "OK"])
  })

  test("is the same when a struct is made, measured, or cut off", () => {
    const lengths = { name: { length: 2 }, city: { length: 0 }, email: { length: 1 } }
    const made = Person.alloc({ has_note: true, ...lengths, note: { length: 2 } })
    expect(structBytes(assign(made, toObject(new Person(noted))))).toEqual(noted)
    expect(structByteLength(Person.alloc({ has_note: false, ...lengths }))).toBe(7)
    expect(() => Person.alloc({ has_note: false, ...lengths, note: { length: 2 } })).toThrow(
      /^note is not in this struct/,
    )
    for (let i = 0; i < noted.length; i++) {
      const needed = Person.measure(noted.subarray(0, i))
      expect(i < needed && needed <= noted.length).toBe(true)
      expect(() => new Person(noted.subarray(0, i))).toThrow(RangeError)
    }
    expect(Person.measure(noted)).toBe(10)
  })
})

// ---- arrays and sequences ----

describe("an array has a stride, and a sequence has none", () => {
  const { struct, array, sequence, u8, u16 } = le
  const bytes = new Uint8Array([1, 65, 2, 66, 67, 0])
  const names = [
    { n: 1, text: "A" },
    { n: 2, text: "BC" },
    { n: 0, text: "" },
  ]
  const { Names } = library(le, () => ({ Names: sequence(Name) }))

  test("so the items of a sequence can differ in size", () => {
    const view = Names.view(bytes)
    expect(toObject(view)).toEqual(names)
    expect([...view].map((name) => structByteLength(name))).toEqual([2, 3, 1])
    // They are found by going through them: there is no telling how many there are, or where one is
    expect(["length" in view, "item" in view]).toEqual([false, false])
    // Its items are structs, which are changed through themselves
    expect("setItem" in view).toBe(false)
    // and so is what is wrong with them
    const cut = Names.view(bytes.subarray(0, 4))
    const read: string[] = []
    expect(() => {
      for (const { text } of cut) read.push(text)
    }).toThrow(RangeError)
    expect(read).toEqual(["A"])
    // It would take whatever follows it for its own
    expect(() => Names.viewPrefix(bytes)).toThrow(/Names does not say where it ends/)
  })

  test("a sequence can say where the next item starts, or that there is none", () => {
    // Each item starts at an even offset, and one without text is the last
    const Padded = sequence(Name, {
      next: ({ end, fields: { n } }) => (n.value === 0 ? undefined : { at: end + (end % 2) }),
    })
    const padded = new Uint8Array([1, 65, 2, 66, 67, 9, 0, 9, 9])
    expect(toObject(Padded.view(padded))).toEqual(names)
    expect([...remainder(Padded.view(padded))]).toEqual([9, 9])
    // It says itself where it ends, so it can be at the start of more
    expect(structByteLength(Padded.viewPrefix(padded))).toBe(7)
    expect(Padded.measure(padded.subarray(0, 3))).toBe(5)
    // Or it can end with its place, padding and all
    expect(toObject(Padded.view(padded.subarray(0, 6)))).toEqual(names.slice(0, 2))
    expect(toObject(Padded.view(padded.subarray(0, 5)))).toEqual(names.slice(0, 2))

    const read = (next: () => { at: number } | undefined) => () => [
      ...sequence(Name, { next }).view(padded),
    ]
    expect(read(() => ({ at: 1 }))).toThrow(/starts at 1, before the last ends at 2/)
    expect(read(() => ({ at: 99 }))).toThrow(RangeError)
    expect(read(() => ({ at: 2.5 }))).toThrow(/2\.5, which is not a non-negative integer/)
  })

  test("the items of a sequence can be values", () => {
    const Numbers = sequence(u16)
    const view = Numbers.view(new Uint8Array([1, 0, 2, 0]))
    expectTypeOf(view).toEqualTypeOf<SequenceView<number>>()
    expect([...view]).toEqual([1, 2])
    expect([...Numbers.encode([1, 2])]).toEqual([1, 0, 2, 0])
    const Ended = sequence(u8, {
      next: ({ value, end }) => {
        expectTypeOf(value).toBeNumber()
        return value === 0 ? undefined : { at: end }
      },
    })
    expect([...Ended.viewPrefix(new Uint8Array([5, 6, 0, 7]))]).toEqual([5, 6, 0])
  })

  test("check reports a length and a size that do not agree", () => {
    const Both = struct({
      fields: { size: u8({ at: 0 }), names: sequence(Name) },
      layout: ({ fields: { size, names } }) => names.place({ at: 1, size: size.value, length: 2 }),
    })
    const s = new Both(new Uint8Array([4, 1, 65, 0, 9]))
    expect([toObject(s).names.length, [...remainder(s.names)], check(s)]).toEqual([
      2,
      [9],
      ["names"],
    ])
    expect(check(new Both(new Uint8Array([3, 1, 65, 0])))).toEqual([])
    const few = new Both(new Uint8Array([2, 1, 65]))
    expect(() => [...few.names]).toThrow(/ends after 1 items, but it has 2/)
    expect(() => Both.alloc({ size: 5, names: [{ n: 0 }, { n: 0 }] })).toThrow(
      /names is 2 bytes, but its place is 5/,
    )
  })

  test("a sequence of arrays, and of sequences", () => {
    const Lines = struct({
      open: true,
      fields: { lines: sequence(sequence(Name)({ length: 2 })) },
      layout({ fields: { lines }, space }) {
        const wrong = () => [
          // @ts-expect-error it has no stride
          lines.place({ at: 0, to: space, stride: 1 }),
          // @ts-expect-error nor has any of its items
          lines.place({ at: 0, to: space, of: { stride: 1 } }),
        ]
        expect(wrong).toBeTypeOf("function")
        lines.place({ at: 0, to: space })
      },
    })
    expect(toObject(new Lines(new Uint8Array([1, 65, 0, 0, 1, 66])))).toEqual({
      lines: [
        [
          { n: 1, text: "A" },
          { n: 0, text: "" },
        ],
        [
          { n: 0, text: "" },
          { n: 1, text: "B" },
        ],
      ],
    })
    expect(sequence(array(u8)({ length: 2 })).read(new Uint8Array([1, 2, 3, 4]))).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  test("the stride of an array is the size of its items, if they have one", () => {
    const S = struct({
      open: true,
      fields: { names: array(Name)({ length: 2 }) },
      // The items can vary in size: what is left of a stride is padding
      layout: ({ fields }) => fields.names.place({ at: 0, stride: 3 }),
    })
    const s = new S(new Uint8Array([1, 65, 9, 2, 66, 67]))
    expect(toObject(s)).toEqual({ names: names.slice(0, 2) })
    const error = /is an array of items without a size, so something must say its stride/
    const Without = struct({
      open: true,
      fields: { names: array(Name)({ length: 2 }) },
      // @ts-expect-error a type error too
      layout: ({ fields }) => fields.names.place({ at: 0 }),
    })
    expect(() => new Without(bytes)).toThrow(error)
    const at = array(Name)({ at: 0, length: 2 })
    expect(() => struct({ size: 8, fields: { names: at } })).toThrow(error)
  })

  test("a list without a length fills its place", () => {
    const Pairs = array(array(u8)({ length: 2 }))
    const source = new Uint8Array([1, 2, 3, 4])
    const pairs = [
      [1, 2],
      [3, 4],
    ]
    expect(Pairs.read(source)).toEqual(pairs)
    expect([...Pairs.encode(pairs)]).toEqual([1, 2, 3, 4])
    expect(() => Pairs.read(source.subarray(1))).toThrow(/The length of an array is 1\.5/)
    expect(() => Pairs.viewPrefix(source)).toThrow(/an array does not say where it ends/)
    // The items' stride is the place of each
    expect(array(array(u8))({ stride: 2 }).read(source)).toEqual(pairs)
    const S = struct({
      open: true,
      fields: { xs: Pairs },
      layout({ fields: { xs }, space }) {
        // @ts-expect-error nothing says where it ends
        expect(() => xs.place({ at: 0 })).toThrow(/xs does not say where it ends/)
        xs.place({ at: 0, to: space })
      },
    })
    expect(S.read(source)).toEqual({ xs: pairs })
  })
})

describe("an array is a sequence", () => {
  const { struct, array, sequence, u8, bytes: chunk } = le
  const Pair = struct({ size: 2, fields: { a: u8({ at: 0 }) } })
  const two = { length: 2, stride: 3 } as const
  const Numbers = array(u8)(two)
  const Pairs = array(Pair)(two)
  const Magics = array(u8({ value: 7 }))(two)
  const Chunks = array(chunk({ size: 2 }))(two)
  const Rows = array(Numbers)({ length: 1 })
  const List = sequence(Pair)
  const bytes = () => new Uint8Array([1, 2, 3, 4, 5, 6])

  test("that has a length, and finds an item without those before it", () => {
    const sum = (items: SequenceView<number>) => [...items].reduce((a, b) => a + b, 0)
    const numbers = Numbers.view(bytes())
    expect(sum(numbers)).toBe(5)
    expect([numbers.length, numbers.item(1)]).toEqual([2, 4])
    expect(remainder(numbers).length).toBe(0)
    const firsts = (items: SequenceView<{ readonly a: number }>) => [...items].map(({ a }) => a)
    expect(firsts(Pairs.view(bytes()))).toEqual([1, 4])
    expect(firsts(List.view(bytes()))).toEqual([1, 3, 5])
    // but a sequence is not an array
    expectTypeOf(List.view(bytes())).not.toExtend<ArrayView<unknown>>()
    expect("item" in List.view(bytes())).toBe(false)
  })

  test("whether its items can be set is apart from that, and follows from their type", () => {
    type Settable = SettableItems<never>
    const numbers = Numbers.view(bytes())
    expectTypeOf(numbers).toExtend<Settable>()
    // One whose items can be set can be used as one whose cannot
    expectTypeOf(numbers).toExtend<ArrayView<number>>()
    expectTypeOf<ArrayView<number>>().not.toExtend<Settable>()
    numbers.setItem(1, 9)
    expect([...numbers]).toEqual([1, 9])

    // Structs and arrays are changed through themselves, and a fixed value or a type without a
    // `set` is not to be set
    const others = [
      Pairs.view(bytes()),
      Magics.view(bytes()),
      Chunks.view(bytes()),
      Rows.view(bytes()),
      List.view(bytes()),
    ] as const
    expectTypeOf<(typeof others)[number]>().not.toExtend<Settable>()
    expectTypeOf<Extract<(typeof others)[number], Settable>>().toBeNever()
    for (const items of others) expect(["setItem" in items, "set" in items]).toEqual([false, false])
  })

  test("assign changes what can be changed in place, and leaves the rest", () => {
    const chunks = Chunks.view(bytes())
    assign(chunks, [new Uint8Array([8, 8]), new Uint8Array([9, 9])])
    expect([...structBytes(chunks)]).toEqual([8, 8, 3, 9, 9, 6])
    expect(() => assign(chunks, [new Uint8Array(1), new Uint8Array(2)])).toThrow(
      /0 has 2 bytes in this struct, but is given 1/,
    )
    // As a field with a fixed value is: `update` writes those
    const magics = Magics.view(bytes())
    assign(magics, [7, 7])
    expect([...magics]).toEqual([1, 4])
    expect(check(magics)).toEqual(["0", "1"])
    expect([...update(magics)]).toEqual([7, 7])
    expect(
      assign(Rows.view(bytes()), [[5, 6]])
        .item(0)
        .item(1),
    ).toBe(6)
  })
})

describe("something with its size before it", () => {
  const { S } = library(be, ({ struct, array, sequence, sized, u8, u16, utf8, bytes }) => {
    const Item = struct({
      fields: { kind: u8({ at: 0, value: 7 }), text: sized(u8, utf8)({ at: 1 }) },
      layout: ({ fields: { text } }) => text,
    })
    return {
      S: struct({
        fields: {
          name: sized(u8, utf8)({ at: 0 }),
          raw: sized(u16, bytes),
          numbers: sized(u8, array(u16)),
          point: sized(u8, Point),
          items: sized(u8, sequence(Item)),
          words: sized(u8, sequence(sized(u8, utf8))),
        },
        layout({ fields: { name, raw, numbers, point, items, words } }) {
          expectTypeOf(name.value).toBeString()
          // @ts-expect-error it says it itself
          const wrong = () => raw.place({ at: 0, size: 4 })
          expect(wrong).toBeTypeOf("function")
          // Where it starts and ends counts the size, and its value does not
          expect([name.at, name.end - name.at]).not.toEqual([1, name.value.length])
          const f1 = raw.place({ at: name.end })
          const f2 = numbers.place({ at: f1.end })
          const f3 = point.place({ at: f2.end })
          expect(f3.fields.x.value).toBeTypeOf("number")
          const f4 = items.place({ at: f3.end })
          return words.place({ at: f4.end })
        },
      }),
    }
  })
  const value = {
    name: "Hi",
    raw: new Uint8Array([9]) as Uint8Array,
    numbers: [1, 2],
    point: { x: 3, y: 4 },
    items: [
      { kind: 7, text: "a" },
      { kind: 7, text: "" },
    ],
    words: ["b", "cd"],
  }
  const bytes = new Uint8Array([
    2, 72, 105, 0, 1, 9, 4, 0, 1, 0, 2, 2, 3, 4, 5, 7, 1, 97, 7, 0, 5, 1, 98, 2, 99, 100,
  ])

  test("is that thing, and its size is written with it", () => {
    expect(S.encode(value)).toEqual(bytes)
    const read = S.read(bytes)
    expect(read).toEqual(value)
    expectTypeOf(read).toEqualTypeOf<typeof value>()
    const s = new S(bytes.slice())
    expect(toObject(s)).toEqual(value)
    expect([...s.words]).toEqual(["b", "cd"])
    expectTypeOf(s.words).toEqualTypeOf<SequenceView<string>>()
    expect(s.point).toBeInstanceOf(Point)
    // What changes in place keeps its size
    s.name = "J"
    s.numbers.setItem(0, 5)
    s.point.x = 1
    expect(S.read(structBytes(s))).toEqual({
      ...value,
      name: "J",
      numbers: [5, 2],
      point: { x: 1, y: 4 },
    })
    expect(() => (s.name = "Joe")).toThrow(/too long for 2/)
    // Nothing is of no size, but for what has one
    const none = { name: "", raw: new Uint8Array(0), numbers: [], items: [], words: [] }
    expect(S.read(S.encode({}))).toEqual({ ...none, point: { x: 0, y: 0 } })
  })

  test("must be as large as that says", () => {
    const changed = (at: number, by: number) => {
      const other = bytes.slice()
      other[at]! += by
      return () => S.read(other)
    }
    expect(changed(6, 1)).toThrow(/The length of S\.numbers is 2\.5/)
    expect(changed(11, 1)).toThrow(/Point is 2 bytes, but the size before it is 3/)
    expect(changed(0, 50)).toThrow(RangeError)
    for (let i = 0; i < bytes.length; i++) {
      const cut = bytes.subarray(0, i)
      expect(() => S.read(cut)).toThrow(RangeError)
      const needed = S.measure(cut)
      expect(i < needed && needed <= bytes.length).toBe(true)
    }
    expect(S.measure(bytes)).toBe(bytes.length)
  })

  test("is checked, and has its fixed values written", () => {
    const other = bytes.slice()
    other[18] = 1
    const s = new S(other)
    expect(check(s)).toEqual(["items.1.kind"])
    expect(structBytes(update(s))).toEqual(bytes)
  })

  test("needs a number that can hold the size, and a type that says that of a value", () => {
    const { struct, sized, basic, u8, u16, bool } = le
    const long = { ...value, name: "a".repeat(256) }
    expect(() => S.encode(long)).toThrow(/^name: u8 cannot hold 256/)
    // @ts-expect-error not a number
    expect(() => sized(bool, u16)).not.toThrow()
    expect(() => sized(u8({ value: 1 }), u16)).toThrow(/What is before something is its size/)
    const text = basic({ get: () => "", set: () => {} })
    const Odd = struct({
      fields: { a: sized(u8, text)({ at: 0 }) },
      layout: ({ fields: { a } }) => a,
    })
    expect(() => Odd.encode({ a: "x" })).toThrow(/^a: Its type has no sizeOf function/)
  })
})

describe("how many items a list has, and how many bytes", () => {
  const { struct, array, sequence, sized, counted, u8, u16, utf8, bytes } = le
  const names = [
    { n: 1, text: "A" },
    { n: 2, text: "BC" },
  ]
  const numbers = [1, 2]

  /** Each is said by what is before the list, by the layout from a header, or not at all */
  const cases = library(le, () => {
    const header = { count: u8({ at: 0 }), size: u8({ at: 1 }) }
    const Names = sequence(Name)
    const Numbers = array(u16)
    return {
      count_before: struct({
        fields: { ...header, names: counted(u8, Names)({ at: 2 }), numbers: counted(u8, Numbers) },
        layout: ({ fields: { names, numbers } }) => numbers.place({ at: names.end }),
      }),
      size_before: struct({
        fields: { ...header, names: sized(u8, Names)({ at: 2 }), numbers: sized(u8, Numbers) },
        layout: ({ fields: { names, numbers } }) => numbers.place({ at: names.end }),
      }),
      size_then_count_before: struct({
        fields: {
          ...header,
          names: sized(u8, counted(u8, Names))({ at: 2 }),
          numbers: sized(u8, counted(u8, Numbers)),
        },
        layout: ({ fields: { names, numbers } }) => numbers.place({ at: names.end }),
      }),
      count_then_size_before: struct({
        fields: {
          ...header,
          names: counted(u8, sized(u8, Names))({ at: 2 }),
          numbers: counted(u8, sized(u8, Numbers)),
        },
        layout: ({ fields: { names, numbers } }) => numbers.place({ at: names.end }),
      }),
      count_from_layout: struct({
        fields: { ...header, names: Names, numbers: Numbers },
        layout({ fields: { count, names, numbers } }) {
          const { end } = names.place({ at: 2, length: count.value })
          return numbers.place({ at: end, length: count.value })
        },
      }),
      size_from_layout: struct({
        fields: { ...header, names: Names, numbers: Numbers },
        layout({ fields: { size, names, numbers } }) {
          const { end } = names.place({ at: 2, size: size.value })
          return numbers.place({ at: end, size: 4 })
        },
      }),
      both_from_layout: struct({
        fields: { ...header, names: Names, numbers: Numbers },
        layout({ fields: { count, size, names, numbers } }) {
          const { end } = names.place({ at: 2, size: size.value, length: count.value })
          return numbers.place({ at: end, size: 4, length: count.value })
        },
      }),
      count_before_size_from_layout: struct({
        fields: { ...header, names: counted(u8, Names), numbers: counted(u8, Numbers) },
        layout({ fields: { size, names, numbers } }) {
          // Its place has the count in it too
          const { end } = names.place({ at: 2, size: 1 + size.value })
          return numbers.place({ at: end, to: end + 5 })
        },
      }),
      size_before_count_from_layout: struct({
        fields: { ...header, names: sized(u8, Names), numbers: sized(u8, Numbers) },
        layout({ fields: { count, names, numbers } }) {
          const { end } = names.place({ at: 2, length: count.value })
          return numbers.place({ at: end, length: count.value })
        },
      }),
    }
  })
  const listed = [1, 65, 2, 66, 67]
  const expected: { readonly [K in keyof typeof cases]: readonly [number[], number[]] } = {
    count_before: [[2], [2]],
    size_before: [[5], [4]],
    size_then_count_before: [
      [6, 2],
      [5, 2],
    ],
    count_then_size_before: [
      [2, 5],
      [2, 4],
    ],
    count_from_layout: [[], []],
    size_from_layout: [[], []],
    both_from_layout: [[], []],
    count_before_size_from_layout: [[2], [2]],
    size_before_count_from_layout: [[5], [4]],
  }

  test.each(Object.keys(cases) as (keyof typeof cases)[])("%s", (name) => {
    const S = cases[name]
    const [before_names, before_numbers] = expected[name]
    const value = { count: 2, size: 5, names, numbers }
    const source = [2, 5, ...before_names, ...listed, ...before_numbers, 1, 0, 2, 0]
    expect([...S.encode(value)]).toEqual(source)
    const read = S.read(new Uint8Array(source))
    expect(read).toEqual(value)
    expectTypeOf(read).toEqualTypeOf<{
      count: number
      size: number
      names: { n: number; text: string }[]
      numbers: number[]
    }>()
    const view = S.view(new Uint8Array(source))
    expect(view.numbers.item(1)).toBe(2)
    expect(check(view)).toEqual([])
    for (let i = 0; i < source.length; i++) {
      const cut = new Uint8Array(source.slice(0, i))
      expect(() => S.read(cut)).toThrow(RangeError)
      const needed = S.measure(cut)
      expect(i < needed && needed <= source.length).toBe(true)
    }
    expect(S.measure(new Uint8Array([...source, 9]))).toBe(source.length)
  })

  test("nothing is of no items", () => {
    const { count_before, count_then_size_before, size_then_count_before } = cases
    expect([...count_before.encode({})]).toEqual([0, 0, 0, 0])
    expect([...count_then_size_before.encode({})]).toEqual([0, 0, 0, 0, 0, 0])
    expect([...size_then_count_before.encode({})]).toEqual([0, 0, 1, 0, 1, 0])
    // What is iterated over only once is counted too
    const once = count_before.encode({ numbers: numbers.values() })
    expect([...once]).toEqual([0, 0, 0, 2, 1, 0, 2, 0])
  })

  test("a list can be counted in an array or a sequence, and hold ones that are", () => {
    const Words = counted(u8, sequence(sized(u8, utf8)))
    const words = [["a"], [], ["bc", ""]]
    const Lines = sequence(Words)
    expect([...Lines.encode(words)]).toEqual([1, 1, 97, 0, 2, 2, 98, 99, 0])
    expect(Lines.read(Lines.encode(words))).toEqual(words)
    // What is left of a stride is padding, whatever the list takes of it
    const Slots = array(Words)({ stride: 6 })
    const slots = Slots.encode(words)
    expect([...slots]).toEqual([1, 1, 97, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 98, 99, 0, 0])
    expect(Slots.read(slots)).toEqual(words)
    expect(check(Slots.view(slots))).toEqual([])
  })

  test("a layout can say the stride of one with something before it", () => {
    const S = struct({
      fields: { names: counted(u8, array(Name)), rows: sized(u8, array(array(u8))) },
      layout({ fields: { names, rows } }) {
        const { end } = names.place({ at: 0, stride: 3 })
        return rows.place({ at: end, length: 2, of: { length: 1 } })
      },
    })
    const source = [2, 1, 65, 0, 2, 66, 67, 2, 8, 9]
    expect([...S.encode({ names, rows: [[8], [9]] })]).toEqual(source)
    expect(S.read(new Uint8Array(source))).toEqual({ names, rows: [[8], [9]] })
  })

  test("the two must agree, for an array; and check reports it, for a sequence", () => {
    const source = (bytes: number[]) => new Uint8Array(bytes)
    const both = cases.both_from_layout
    expect(() => both.read(source([1, 2, 1, 65, 1, 0, 2, 0]))).toThrow(
      /numbers is 2 bytes, but its place is 4/,
    )
    const { Before } = library(le, () => ({
      Before: struct({
        fields: { list: sized(u8, counted(u8, sequence(Name)))({ at: 0 }) },
        layout: ({ fields: { list } }) => list,
      }),
    }))
    const wrong = Before.view(source([4, 1, 1, 65, 0]))
    expect(toObject(wrong)).toEqual({ list: names.slice(0, 1) })
    expect(check(wrong)).toEqual(["list"])
    const Numbers = struct({
      fields: { list: sized(u8, counted(u8, array(u8)))({ at: 0 }) },
      layout: ({ fields: { list } }) => list,
    })
    expect(() => Numbers.read(source([3, 1, 9, 9]))).toThrow(
      /is 2 bytes, but the size before it is 3/,
    )
  })

  test("a count must be one, and something without one", () => {
    // More than there are, before anything is read
    const Many = struct({
      fields: { list: counted(le.u32, array(u16))({ at: 0 }) },
      layout: ({ fields: { list } }) => list,
    })
    expect(() => Many.read(new Uint8Array(4).fill(255))).toThrow(/needs 8589934590 bytes/)
    const Signed = struct({
      fields: { list: counted(le.i8, array(u16))({ at: 0 }) },
      layout: ({ fields: { list } }) => list,
    })
    expect(() => Signed.read(new Uint8Array([255]))).toThrow(/The count before .* is -1, which/)
    const list = Array.from({ length: 256 }, () => 0)
    expect(() => cases.count_before.encode({ numbers: list })).toThrow(
      /^numbers: u8 cannot hold 256/,
    )
    const calls: [() => unknown, RegExp][] = [
      // @ts-expect-error not a list
      [() => counted(u8, bytes), /Only an array or a sequence can have its count/],
      // @ts-expect-error nor is that
      [() => counted(u8, sized(u8, Name)), /Only an array or a sequence can have its count/],
      // @ts-expect-error it says it itself
      [() => counted(u8, array(u16)({ length: 2 })), /says how many items it has/],
      // @ts-expect-error twice
      [() => counted(u8, counted(u8, array(u16))), /Only an array or a sequence can have its/],
      [() => counted(u8({ value: 1 }), array(u16)), /its count: a number, that is not fixed/],
    ]
    for (const [call, error] of calls) expect(call).toThrow(error)

    struct({
      open: true,
      fields: { c: counted(u8, array(u16)), s: sized(u8, array(u16)), b: sized(u8, bytes) },
      layout({ fields: { c, s, b } }) {
        // @ts-expect-error it is before it
        expect(() => c.place({ at: 0, length: 1 })).toThrow(/count before it, so it does not take/)
        const typed = () => [
          // @ts-expect-error it is before it
          s.place({ at: 0, size: 1 }),
          // @ts-expect-error it is not a list
          b.place({ at: 0, length: 1 }),
          // @ts-expect-error not both
          c.place({ at: 0, size: 1, to: 1 }),
        ]
        expect(typed).toBeTypeOf("function")
        const { end } = c.place({ at: 0 })
        b.place({ at: s.place({ at: end }).end })
      },
    }).alloc({}, 3)
  })
})

describe("a value, apart from a view", () => {
  const { struct, array, sequence, basic, u8, u16, bytes: raw } = be
  const Point = struct({ size: 4, fields: { x: u8({ at: 0 }), y: u16({ at: 2 }) } })
  const Shape = struct({
    fields: {
      magic: u8({ at: 0, value: 7 }),
      count: u8({ at: 1 }),
      sum: u16({ at: 2 }),
      key: raw({ at: 4, size: 2 }),
      points: array(Point),
    },
    layout: ({ fields: { count, points } }) => points.place({ at: 6, length: count.value }),
    finish: ({ points }) => ({ sum: [...points].reduce((sum, { x }) => sum + x, 0) }),
  })
  const Points = sequence(Point)
  const Bytes = array(u8)({ length: 3 })
  const value = {
    magic: 7,
    count: 2,
    sum: 4,
    key: new Uint8Array([8, 9]) as Uint8Array,
    points: [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ],
  }
  const bytes = () => new Uint8Array([7, 2, 0, 4, 8, 9, 1, 0, 0, 2, 3, 0, 0, 4])

  test("read gives one that the bytes do not change, and view what does", () => {
    const source = bytes()
    const read = Shape.read(source)
    const view = Shape.view(source)
    expectTypeOf(read).toEqualTypeOf<typeof value>()
    expectTypeOf(read).toEqualTypeOf<Plain<typeof view>>()
    expect(read).toEqual(value)
    source.fill(9, 4)
    expect(read).toEqual(value)
    expect([view.points.item(0).x, ...view.key]).toEqual([9, 9, 9])
    expect(Bytes.read(new Uint8Array([1, 2, 3]))).toEqual([1, 2, 3])
    expect(Points.read(bytes().subarray(6))).toEqual(value.points)
    expect(() => Shape.read(bytes().subarray(1))).toThrow(RangeError)
  })

  test("write puts one over whatever was there, or changes nothing", () => {
    const target = new Uint8Array(14).fill(255)
    Shape.write(target, value)
    expect(target).toEqual(bytes())
    // Its own fields are its to write, and what is left out is 0
    Shape.write(target, { count: 2, magic: 1, sum: 99, points: [{ x: 1 }, { x: 3 }] })
    expect([...target]).toEqual([7, 2, 0, 4, 0, 0, 1, 0, 0, 0, 3, 0, 0, 0])

    const before = target.slice()
    const wrong = (given: object) => () => Shape.write(target, { ...value, ...given })
    expect(wrong({ points: [{ x: 1 }, { x: 300 }] })).toThrow(/^points\.1\.x: u8 cannot hold 300/)
    expect(wrong({ points: [{ x: 1 }] })).toThrow(/points has 1 items, but there are 2/)
    expect(wrong({ count: 1, points: [{ x: 1 }] })).toThrow(/is 10 bytes, not 14/)
    expect(wrong({ key: new Uint8Array(3) })).toThrow(/^key: It is 2 bytes, but its value is 3/)
    expect(wrong({ other: 1 })).toThrow(/^other is not a member/)
    expect(wrong({ points: 3 })).toThrow(/^points must be an array/)
    // The count that is left out is 0
    expect(() => Shape.write(target, { points: [{ x: 1 }] })).toThrow(
      /points has 1 items, but there/,
    )
    expect(target).toEqual(before)
  })

  test("encode gives the bytes of one", () => {
    expect(Shape.encode(value)).toEqual(bytes())
    expect(Shape.encode(Shape.view(bytes()))).toEqual(bytes())
    expect([...Point.encode({ y: 258 })]).toEqual([0, 0, 1, 2])
    // One that nothing gives a length has that of its value
    expect(Points.encode(value.points)).toEqual(bytes().subarray(6))
    expect([...Bytes.encode(new Set([1, 2, 3]))]).toEqual([1, 2, 3])
    expect(() => Bytes.encode([1])).toThrow(/The value has 1 items, but there are 3/)
  })

  test("a type offers what all that is in it does", () => {
    const only_get = basic({ size: 1, get: () => 5 })
    const All = struct({ size: 1, fields: { a: u8({ at: 0 }) } })
    const Read = struct({ size: 1, fields: { a: only_get({ at: 0 }) } })
    const Reads = array(Read)
    // A fixed value needs no `set`
    const Fixed = struct({
      size: 1,
      fields: { a: only_get({ at: 0, value: new Uint8Array([5]) as never }) },
    })
    const offers = Object.entries({ All, Read, Reads, Fixed }).map(([name, type]) => [
      name,
      ...["view", "read", "write", "encode"].filter((what) => what in type),
    ])
    expect(offers).toEqual([
      ["All", "view", "read", "write", "encode"],
      ["Read", "view", "read"],
      ["Reads", "view", "read"],
      ["Fixed", "view", "read", "write", "encode"],
    ])
    // And so do their types: what takes a type asks only for what it uses
    expectTypeOf(All).toExtend<ValueReader<{ a: number }> & ValueWriter<{ a: number }>>()
    expectTypeOf(Read).toExtend<ValueReader<{ a: number }>>()
    expectTypeOf(Reads).toExtend<ValueReader<{ a: number }[]>>()
    expectTypeOf(Read).not.toHaveProperty("write")
    expectTypeOf(Reads).not.toHaveProperty("write")
    expectTypeOf(Fixed).toHaveProperty("write")
  })

  test("fields can share a byte, each with its own bits", () => {
    const bits = (shift: number) =>
      basic({
        size: 1,
        get: (dv: DataView, at: number) => (dv.getUint8(at) >> shift) & 15,
        set: (dv: DataView, at: number, value: number) =>
          dv.setUint8(at, (dv.getUint8(at) & ~(15 << shift)) | (value << shift)),
      })
    const [high, low] = [bits(4), bits(0)]
    const S = struct({
      size: 2,
      fields: {
        version: high({ at: 0, value: 4 }),
        size: low({ at: 0 }),
        a: high({ at: 1 }),
        b: low({ at: 1 }),
      },
    })
    const value = { version: 4, size: 5, a: 6, b: 7 }
    expect([...S.encode(value)]).toEqual([0x45, 0x67])
    expect(S.read(new Uint8Array([0x45, 0x67]))).toEqual(value)
    const s = S.alloc({ size: 5 })
    s.b = 7
    s.a = 6
    expect([...structBytes(s)]).toEqual([0x45, 0x67])
    expect(check(s)).toEqual([])
    const wrong = new S(new Uint8Array([0x15, 0x67]))
    expect(check(wrong)).toEqual(["version"])
    expect([...structBytes(update(wrong))]).toEqual([0x45, 0x67])
  })
})

// ---- writing ------------------------------------------------------------------------------------

describe("alloc", () => {
  const params = {
    info: { count: 2, width: 1, names_size: 7 },
    names: [{ n: 2 }, { n: 3 }],
  }

  test("makes a struct from some of its fields, and the caller fills in the rest", () => {
    const p = Packet.alloc(params, 32)
    expect(p).toBeInstanceOf(Packet)
    expect(structByteLength(p)).toBe(32)
    // Those and the fixed value are written, and nothing else
    expect(toObject(p)).toMatchObject({
      start: 0x5242,
      version: 0,
      info: { count: 2, width: 1, names_size: 7 },
      names: [
        { n: 2, text: "" },
        { n: 3, text: "" },
      ],
      sum: 0,
      extra: undefined,
    })
    assign(p, { ...packetValues, sum: undefined } as never)
    expect(check(p)).toEqual(["sum"])
    expect(update(p)).toBe(p)
    expect(p.sum).toBe(31)
    expect(check(p)).toEqual([])
    const bytes = packetBytes.slice()
    bytes[31] = 31
    expect(structBytes(p)).toEqual(bytes)
  })

  test("what it takes is typed from the declaration", () => {
    expect(structByteLength(Point.alloc())).toBe(2)
    expectTypeOf(Name.alloc({ n: 1 }).text).toBeString()
    type Values = NonNullable<Parameters<typeof Name.alloc>[0]>
    expectTypeOf<Values>().toEqualTypeOf<{
      readonly n?: number | undefined
      readonly text?: string | undefined
    }>()
    expect(toObject(Name.alloc({ n: 1, text: "a" }))).toEqual({ n: 1, text: "a" })
    expect(toObject(Name.alloc())).toEqual({ n: 0, text: "" })
    expect(() => Name.alloc({ text: "a" })).toThrow(/^text: The text is 1 bytes, too long for 0/)
    // @ts-expect-error there is none
    expect(() => Name.alloc({ size: 1 })).toThrow(/^size is not a member of the struct/)
    // @ts-expect-error it is a number
    expect(() => Name.alloc({ n: "1" })).toThrow(/^n: u8 cannot hold 1/)
  })

  test("a layout reads the fixed values of items that are made from nothing", () => {
    const { struct, array, sequence, u8, bytes } = le
    const Chunk = struct({
      fields: { n: u8({ at: 0, value: 3 }), data: bytes, end: u8({ value: 255 }) },
      layout: ({ fields: { n, data, end } }) =>
        end.place({ at: data.place({ at: n.end, size: n.value }).end }),
    })
    const Apart = struct({
      size: 12,
      fields: { items: array(Chunk)({ at: 0, length: 2, stride: 6 }) },
    })
    const Together = struct({
      fields: { items: sequence(Chunk)({ at: 0, length: 2 }) },
      layout: ({ fields: { items } }) => items,
    })
    const apart = Apart.alloc()
    expect([...structBytes(apart)]).toEqual([3, 0, 0, 0, 255, 0, 3, 0, 0, 0, 255, 0])
    expect(check(apart)).toEqual([])
    const together = Together.alloc()
    expect([...structBytes(together)]).toEqual([3, 0, 0, 0, 255, 3, 0, 0, 0, 255])
    expect(check(together)).toEqual([])
  })

  test("what does not fit is an error", () => {
    expect(() => Packet.alloc(params)).toThrow(/Packet does not say where it ends/)
    expect(() => Packet.alloc(params, 20)).toThrow(RangeError)
    expect(() => Packet.alloc(params, -1)).toThrow(RangeError)
    expect(() => Name.alloc({ n: 2 }, 4)).toThrow(/Name is 3 bytes, not 4/)
    expect(() => Packet.alloc({ ...params, names: [{ n: 2 }] }, 32)).toThrow(
      /names has 1 items, but there are more in its place/,
    )
    // more than its field can hold
    expect(() => Name.alloc({ n: 300 })).toThrow(/n: u8 cannot hold 300/)
    expect(() => Name.alloc({ n: 1.5 })).toThrow(RangeError)
  })
})

describe("check and update", () => {
  const { struct, array, u8 } = le
  const sum = (covered: Uint8Array) => covered.reduce((a, b) => (a + b) & 0xff, 0)

  test("list what does not hold by path, in items and nested structs too", () => {
    const Item = struct({
      size: 2,
      fields: { tag: u8({ at: 0, value: 7 }), even: u8({ at: 1 }) },
      finish: ({ even }) => ({ even: even % 2 === 0 ? even : undefined }),
    })
    const Tagged = struct({ size: 1, fields: { tag: u8({ at: 0, value: 9 }) } })
    const S = struct({
      size: 8,
      fields: {
        items: array(Item)({ at: 0, length: 2 }),
        zeros: array(u8({ value: 0 }))({ at: 4, length: 2 }),
        in: Tagged({ at: 6 }),
        sum: u8({ at: 7 }),
      },
      finish(view, bytes) {
        expectTypeOf(view.items.item(0).even).toBeNumber()
        return { sum: sum(bytes.subarray(0, 7)) }
      },
    })
    const s = new S(new Uint8Array([7, 2, 6, 3, 0, 5, 1, 24]))
    expect(check(s)).toEqual(["items.1.tag", "items.1.even", "zeros.1", "in.tag"])
    expect(check(s.in)).toEqual(["tag"])
    // and reading them is no error
    expect(s.items.item(1).tag).toBe(6)
    update(s)
    // It writes what it knows. Nothing says which even number it should be.
    expect(structBytes(s)).toEqual(new Uint8Array([7, 2, 7, 3, 0, 0, 9, 28]))
    expect(check(s)).toEqual(["items.1.even"])
    expect(check(s.items.item(1))).toEqual(["even"])
    expect(structBytes(S.alloc())).toEqual(new Uint8Array([7, 0, 7, 0, 0, 0, 9, 0]))
  })

  test("what finish gives can depend on what is in a nested struct, which is written first", () => {
    const Inner = struct({
      size: 2,
      fields: { a: u8({ at: 0 }), sum: u8({ at: 1 }) },
      finish: ({ a }) => ({ sum: a }),
    })
    const S = struct({
      size: 3,
      fields: { all: u8({ at: 0 }), inner: Inner({ at: 1 }) },
      finish: (_view, bytes) => ({ all: sum(bytes.subarray(1)) }),
    })
    const s = S.alloc()
    s.inner.a = 1
    expect(structBytes(update(s))).toEqual(new Uint8Array([2, 1, 1]))
    expect(check(s)).toEqual([])
  })

  test("finish sees nothing that it gives, and check finds what depends on that", () => {
    const S = struct({
      size: 3,
      fields: { sum: u8({ at: 0 }), a: u8({ at: 1 }), twice: u8({ at: 2 }) },
      finish: ({ a }, bytes) => ({ sum: sum(bytes.subarray(1)), twice: a * 2 }),
    })
    const s = new S(new Uint8Array([0, 1, 0]))
    expect(structBytes(update(s))).toEqual(new Uint8Array([1, 1, 2]))
    expect(check(s)).toEqual(["sum"])
  })

  test("a field that a layout depends on can be given by finish too", () => {
    const S = struct({ size: 1, fields: { n: u8({ at: 0 }) }, finish: () => ({ n: 4 }) })
    const s = S.alloc({ n: 2 })
    expect([check(s), check(update(s)), s.n]).toEqual([["n"], [], 4])
  })

  test("finish gives values of the struct's own fields", () => {
    const Inner = struct({ size: 1, fields: { a: u8({ at: 0 }) } })
    const fields = {
      a: u8({ at: 0 }),
      inner: Inner({ at: 1 }),
      list: array(u8)({ at: 2, length: 1 }),
    }
    const checked = (given: unknown) => () =>
      check(struct({ size: 3, fields, finish: () => given as { a: number } }).alloc())
    expect(checked({ a: 0 })()).toEqual([])
    expect(checked({})()).toEqual([])
    expect(checked(undefined)).toThrow(/finish of a struct must give an object, not undefined/)
    expect(checked({ b: 0 })).toThrow(/finish of a struct gives b, which is not a field with a val/)
    // a struct says what is in it itself
    expect(checked({ inner: { a: 0 } })).toThrow(/gives inner, which is not a field with a value/)
    expect(checked({ list: [0] })).toThrow(/gives list, which is not a field with a value/)
    // @ts-expect-error a type error too
    expect(() => struct({ size: 3, fields, finish: () => ({ a: "0" }) })).not.toThrow()
  })

  test("take only views of a library's types", () => {
    expect(() => check(new Struct(new Uint8Array(1)))).toThrow(TypeError)
  })
})

describe("a basic type", () => {
  const { struct, array, basic } = le

  test("is set with what its get gives, whatever that is; or it cannot be set", () => {
    const get = (dv: DataView, at: number) => new Date(dv.getUint32(at) * 1000)
    const time = basic({
      size: 4,
      get,
      set: (dv: DataView, at: number, value: Date) => dv.setUint32(at, value.getTime() / 1000),
    })
    /** Not a Date */
    const seconds = basic({
      size: 4,
      get,
      set: (dv: DataView, at: number, value: number) => dv.setUint32(at, value),
    })
    const log = struct({ size: 8, fields: { a: time({ at: 0 }), b: seconds({ at: 4 }) } }).alloc()
    expectTypeOf(log.a).toEqualTypeOf<Date>()
    log.a = new Date(5000)
    assign(log, { a: new Date(6000) })
    expect(log.a).toEqual(new Date(6000))
    // @ts-expect-error it is read-only
    const set = () => (log.b = new Date(5000))
    expect(set).toBeTypeOf("function")
  })

  test("without a set, it is filled with bytes", () => {
    const tag = basic({ size: 2, get: (dv: DataView, at: number) => dv.getUint16(at).toString(16) })
    const S = struct({
      size: 4,
      fields: { a: tag({ at: 0 }), list: array(tag)({ at: 2, length: 1 }) },
    })
    const s = S.alloc({ a: new Uint8Array([0xab, 0xcd]) })
    expectTypeOf(s.a).toEqualTypeOf<string>()
    expect(s.a).toBe("abcd")
    // @ts-expect-error its items cannot be set
    expect(s.list.setItem).toBeUndefined()
  })

  test("says which values are valid: the tools' integers hold what they are given, or throw", () => {
    const S = struct({ size: 1, fields: { a: le.u8({ at: 0 }) } })
    const s = S.alloc()
    for (const value of [256, -1, 1.5, Number.NaN]) {
      expect(() => (s.a = value)).toThrow(RangeError)
      expect(() => S.alloc({ a: value })).toThrow(`a: u8 cannot hold ${value}`)
    }
    s.a = 255
    expect(s.a).toBe(255)
    const limits = {
      i8: [-128, 127],
      u16: [0, 65535],
      i16: [-32768, 32767],
      u32: [0, 2 ** 32 - 1],
      i32: [-(2 ** 31), 2 ** 31 - 1],
      u64: [0n, 2n ** 64n - 1n],
      i64: [-(2n ** 63n), 2n ** 63n - 1n],
    } as const
    const dv = new DataView(new ArrayBuffer(8))
    for (const tools of [le, be]) {
      for (const [name, [min, max]] of Object.entries(limits)) {
        const type = tools[name as keyof typeof limits] as unknown as {
          get(dv: DataView, at: number): unknown
          set(dv: DataView, at: number, value: unknown): void
        }
        const one = typeof min === "bigint" ? 1n : 1
        for (const value of [min, max]) {
          type.set(dv, 0, value)
          expect(type.get(dv, 0)).toBe(value)
        }
        expect(() => type.set(dv, 0, (min as number) - (one as number))).toThrow(RangeError)
        expect(() => type.set(dv, 0, (max as number) + (one as number))).toThrow(RangeError)
      }
    }
    // and another's can wrap
    const u8 = basic({
      size: 1,
      get: (dv: DataView, at: number) => dv.getUint8(at),
      set: (dv: DataView, at: number, value: number) => dv.setUint8(at, value),
    })
    expect(struct({ size: 1, fields: { a: u8({ at: 0 }) } }).alloc({ a: 300 }).a).toBe(44)
  })

  test("of text does not hold what reads as its end", () => {
    const { cstring, utf8 } = le
    const dv = new DataView(new ArrayBuffer(4))
    expect(() => cstring.set(dv, 0, "a\0b", 4)).toThrow(/cstring cannot hold/)
    expect(() => utf8.set(dv, 0, "a\0", 4)).toThrow(/utf8 cannot hold/)
    utf8.set(dv, 0, "a\0b", 4)
    expect(utf8.get(dv, 0, 4)).toBe("a\0b")
  })
})
