/**
 * @file A draft of libraries (docs/design/combinators.md): a format as plain data, bound to an
 *   environment, which gives a class of views for each struct in it.
 */
import { toObject, assign, Struct, structByteLength, structBytes, type Plain } from "#src/mod.ts"
import { bind, extend, type ValueReader, type ValueWriter } from "#src/library-bind.ts"
import { standard, type FieldsOf, type LayoutContext } from "#src/library-standard.ts"
import { remainder } from "#src/library-shapes.ts"
import { check, update } from "#src/library-write.ts"
import type { ArrayView, Library, SequenceView, SettableItems } from "#src/library.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { bmp, bmpEnvironment as bmpOwn } from "./formats/bmp.schema.ts"
import { ipv4, ipv4Environment as ipv4Own } from "./formats/ipv4.schema.ts"

// ---- a packet with a bit of everything ----------------------------------------------------------

const packets = {
  types: {
    Magic: { type: "u16le", value: 21058 },
    Point: {
      type: "struct",
      size: 2,
      fields: {
        x: { at: 0, type: "u8" },
        y: { at: 1, type: "u8" },
      },
    },
    Name: {
      type: "struct",
      onLayout: "name_text",
      fields: {
        n: { at: 0, type: "u8", readonly: true },
        text: { type: "utf8" },
      },
    },
    Info: {
      type: "struct",
      size: 3,
      fields: {
        count: { at: 0, type: "u8", readonly: true },
        width: { at: 1, type: "u8", readonly: true },
        names_size: { at: 2, type: "u8", readonly: true },
      },
    },
    Packet: {
      type: "struct",
      onLayout: "packet_layout",
      onFinish: "packet_values",
      fields: {
        start: { at: 0, type: "Magic" },
        version: { at: 2, type: "u8" },
        info: { at: 3, type: "Info" },
        origin: { at: 6, type: "Point" },
        points: { type: "array", of: "Point", stride: 2 },
        tags: { type: "array", of: "u16le", stride: 2 },
        names: { type: "sequence", of: "Name" },
        id: { type: "u64le" },
        sum: { type: "u8" },
        extra: { type: "u8", optional: true },
      },
    },
  },
} as const

const environment = {
  types: {
    ...standard.types,
  },
  hooks: {
    name_text({ fields: { n, text } }: LayoutContext<typeof packets, "Name">) {
      return { end: text.place({ at: n.end, size: n.value }).end }
    },
    /** Each part after the one before, with two tags for each unit of width */
    packet_layout({ fields, space }: LayoutContext<typeof packets, "Packet">) {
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
      return { end: end < space ? fields.extra.place({ at: end }).end : end }
    },
    /** How many bytes come before the sum, and a version from 1 to 3 */
    packet_values: (
      { version, extra }: { readonly version: number; readonly extra: number | undefined },
      bytes: Uint8Array,
    ): { sum: number; version: number | undefined } => ({
      sum: bytes.length - (extra === undefined ? 1 : 2),
      version: 1 <= version && version <= 3 ? version : undefined,
    }),
  },
}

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

// ---- IPv4 and BMP, whose libraries are in modules of their own ----------------------------------------------------------

const ipv4Environment = extend(standard, ipv4Own)
const ipv4Bytes = new Uint8Array(28)
ipv4Bytes.set([0x46, 0, 0, 28])
ipv4Bytes.set([9, 8, 7, 6, 1, 2, 3, 4], 20)

const bmpEnvironment = extend(standard, bmpOwn)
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

// ---- laws ----

describe("copying a view out", () => {
  test("has what was written to it", () => {
    const bytes = packetBytes.slice()
    const v = bind(packets, environment).Packet.view(bytes)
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
    expect(toObject(bind(packets, environment).Packet.view(bytes))).toEqual(copy)
  })

  test("maps with what a basic type reads as, and nothing else changes", () => {
    // Reading is a functor in the basic types: read with f after each is f applied to the result
    const double = (x: number) => x * 2
    const { u8, u16le } = standard.types
    const doubled = {
      ...environment,
      types: {
        ...environment.types,
        u16le: {
          size: 2,
          get: (dv: DataView, at: number) => double(u16le.get(dv, at)),
          // What it writes reads back the same, and a fixed value is mapped as others are
          set: (dv: DataView, at: number, value: number) => u16le.set(dv, at, value / 2),
          parse: (value: unknown) => double(value as number),
        },
      },
    }
    expect(toObject(bind(packets, doubled).Packet.view(packetBytes))).toEqual({
      ...packetValues,
      start: double(packetValues.start),
      tags: packetValues.tags.map(double),
    })
    // and what is not a number can be read as one
    const named = {
      types: { u8: { ...u8, get: (dv: DataView, at: number) => `#${u8.get(dv, at)}` } },
    }
    const points = { types: { Point: packets.types.Point } } as const
    const p = toObject(bind(points, named).Point.view(new Uint8Array([1, 2])))
    expect(p).toEqual({ x: "#1", y: "#2" })
    expectTypeOf(p).toEqualTypeOf<{ x: string; y: string }>()
  })

  test("gives plain values, typed from the library and the environment", () => {
    const packet = toObject(bind(packets, environment).Packet.view(packetBytes))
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
  const { Packet } = bind(packets, environment)

  test("is a Struct: what takes one takes it", () => {
    const p = Packet.view(packetBytes)
    expect(p).toBeInstanceOf(Struct)
    expect(structByteLength(p)).toBe(packetBytes.length)
    expect(structBytes(p.points)).toEqual(new Uint8Array([1, 2, 3, 4]))
    const { Point } = bind(packets, environment)
    const point = Point.view(new Uint8Array(2))
    assign(point, { x: 3, y: 4 })
    expect([point.x, point.y]).toEqual([3, 4])
  })

  test("members that are decided when a struct is made are read-only", () => {
    const p = Packet.view(packetBytes.slice())
    // @ts-expect-error the library says so
    expect(() => (p.info.count = 3)).toThrow(TypeError)
    // @ts-expect-error a fixed value
    expect(() => (p.start = 3)).toThrow(TypeError)
    // one that a hook has a value for, or only accepts or not, can be set
    p.sum = 3
    p.version = 3
    expect(p.version).toBe(3)
  })

  test("a field the layout reads keeps the value it had", () => {
    const bytes = packetBytes.slice()
    const p = Packet.view(bytes)
    bytes[3] = 1
    expect([p.info.count, p.points.length]).toEqual([2, 2])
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
  const { Packet, Point } = bind(packets, environment)

  test("new makes a view, as read does", () => {
    const p = new Packet(packetBytes)
    expect(p).toBeInstanceOf(Packet)
    expect(Packet.name).toBe("Packet")
    expect(toObject(p)).toEqual(packetValues)
    expectTypeOf(p.points.item(0).x).toBeNumber()
    expect(() => new Packet(packetBytes.subarray(1))).toThrow(RangeError)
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

const n = { at: 0, type: "u8", readonly: true } as const

/** Read a struct of these fields, over the basic types, whose `layout` places those left to it */
function readFields(
  fields: object,
  bytes: readonly number[],
  layout?: (c: any) => { end: number },
): unknown {
  const S = {
    type: "struct",
    fields,
    ...(layout === undefined ? { size: bytes.length } : { onLayout: "layout" }),
  }
  const library = { types: { S } } as unknown as Library & {
    types: { S: { type: "struct"; size: number; fields: {} } }
  }
  const bound = bind(library, { ...standard, hooks: { layout } } as never)
  return toObject((bound.S as { view(source: Uint8Array): Struct }).view(new Uint8Array(bytes)))
}

describe("the walk", () => {
  test("a library from another module has its members inferred", () => {
    const packet = new (bind(ipv4, ipv4Environment).Ipv4)(ipv4Bytes)
    expectTypeOf(packet.ttl).toBeNumber()
    expectTypeOf(packet.payload).toEqualTypeOf<Uint8Array>()
    expect([packet.options, packet.payload]).toEqual([
      new Uint8Array([9, 8, 7, 6]),
      new Uint8Array([1, 2, 3, 4]),
    ])
    const bitmap = new (bind(bmp, bmpEnvironment).Bitmap)(bmpBytes)
    expectTypeOf(bitmap.rows.item(0).item(0).g).toBeNumber()
    expect(bitmap.rows.item(1).item(0).b).toBe(12)
  })

  test("a library survives JSON", () => {
    const again = JSON.parse(JSON.stringify(packets)) as typeof packets
    expect(toObject(bind(again, environment).Packet.view(packetBytes))).toEqual(packetValues)
  })

  test("a source is filled, unless it is read by prefix; and may start anywhere in a buffer", () => {
    const { Packet, Name } = bind(packets, environment)
    const longer = new Uint8Array([0, 0, 0, ...packetBytes, 5])
    expect(toObject(Packet.view(longer.subarray(3)))).toEqual({ ...packetValues, extra: 5 })
    const evenLonger = new Uint8Array([...packetBytes, 5, 6])
    expect(() => Packet.view(evenLonger)).toThrow(/is 33 bytes, but it is given 34/)
    expect(toObject(Name.viewPrefix(new Uint8Array([1, 65, 66])))).toEqual({ n: 1, text: "A" })
  })

  test("any cut-off packet is a RangeError", () => {
    const { Packet } = bind(packets, environment)
    for (let i = 0; i < packetBytes.length; i++) {
      expect(() => Packet.view(packetBytes.subarray(0, i))).toThrow(RangeError)
    }
  })

  test("a struct without a hook has the size it says, which its fields need not fill", () => {
    const a = { at: 1, type: "u8" } as const
    const library = {
      types: {
        Padded: { type: "struct", size: 4, fields: { a } },
        Both: {
          type: "struct",
          size: 12,
          fields: {
            all: { at: 0, type: "array", of: "Padded", stride: 4, length: 2 },
            last: { at: 8, type: "Padded" },
          },
        },
      },
    } as const
    const { Padded, Both } = bind(library, standard)
    expect([Padded.alloc(), Both.alloc()].map(structByteLength)).toEqual([4, 12])
    expect(structByteLength(Padded.viewPrefix(new Uint8Array(5)))).toBe(4)
    expect(() => new Padded(new Uint8Array(3))).toThrow(/Padded needs 4 bytes, but only 3 are left/)
    const both = new Both(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 0]))
    expect(toObject(both)).toEqual({ all: [{ a: 1 }, { a: 5 }], last: { a: 9 } })

    const unsized = { types: { S: { type: "struct", fields: { a } } } } as const
    // @ts-expect-error nothing works it out from the fields
    expect(() => bind(unsized, standard)).toThrow(
      /S must say its size, or have an onSize or an onLayout hook/,
    )
    const short = { types: { S: { type: "struct", size: 1, fields: { a } } } } as const
    expect(() => bind(short, standard)).toThrow(/S\.a ends at 2, but S at 1/)
  })

  test("a hook can say where a field ends, in place of its size", () => {
    const some = { type: "bytes" }
    const fields = { from: n, to: { ...n, at: 1 }, some, rest: { type: "bytes" } }
    const layout = ({ fields: { from, to, some, rest }, space }: any) => {
      some.place({ at: from.value, to: to.value })
      return { end: rest.place({ at: to.value, to: space }).end }
    }
    expect(readFields(fields, [2, 4, 7, 8, 9], layout)).toEqual({
      from: 2,
      to: 4,
      some: new Uint8Array([7, 8]),
      rest: new Uint8Array([9]),
    })
    expect(() => readFields(fields, [4, 2, 7, 8, 9], layout)).toThrow(
      /The size of S\.some is -2, which is not a non-negative integer/,
    )
    expect(() => readFields(fields, [2, 6, 7, 8, 9], layout)).toThrow(/needs 4 bytes, but only 3/)
  })

  test("a place of a given size holds a struct that fills it", () => {
    const library = {
      types: {
        Pair: {
          type: "struct",
          onLayout: "b_if_there_is_space",
          fields: {
            a: { at: 0, type: "u8" },
            b: { type: "u8", optional: true },
          },
        },
        S: {
          type: "struct",
          onLayout: "pair_then_z",
          fields: {
            z_at: { at: 0, type: "u8", readonly: true },
            pair: { type: "Pair" },
            z: { type: "u8" },
          },
        },
      },
    } as const
    const { S } = bind(library, {
      types: standard.types,
      hooks: {
        b_if_there_is_space: ({ fields: { a, b }, space }) =>
          a.end < space ? b.place({ at: a.end }) : a,
        pair_then_z({ fields: { z_at, pair, z } }) {
          pair.place({ at: 1, to: z_at.value })
          return { end: z.place({ at: z_at.value }).end }
        },
      },
    })
    const read = (...bytes: number[]) => toObject(S.view(new Uint8Array(bytes)))
    expect(read(2, 5, 9)).toEqual({ z_at: 2, pair: { a: 5 }, z: 9 })
    expect(read(3, 5, 6, 9)).toEqual({ z_at: 3, pair: { a: 5, b: 6 }, z: 9 })
    expect(() => read(4, 5, 6, 7, 9)).toThrow(/pair is 2 bytes, but its place is 3/)
  })

  test("an array of arrays whose length a field outside them gives", () => {
    const rows = { type: "array", of: { type: "array", of: "u8", stride: 1 } }
    const layout = ({ fields: { n, rows }, space }: any) => ({
      end: rows.place({
        at: n.end,
        length: (space - n.end) / n.value,
        stride: n.value,
        of: { length: n.value },
      }).end,
    })
    const read = (...bytes: number[]) => readFields({ n, rows }, bytes, layout)
    expect(read(2, 1, 2, 3, 4)).toEqual({
      n: 2,
      rows: [
        [1, 2],
        [3, 4],
      ],
    })
    expect(() => read(2, 1, 2, 3)).toThrow(/The length of S\.rows is 1\.5, which is not a non-neg/)
    expect(() => read(0, 1)).toThrow(/The length of S\.rows is Infinity, which is not/)
  })

  test("a count too large for the bytes is an error before anything is read", () => {
    const fields = {
      n: { at: 0, type: "u32le", readonly: true },
      xs: { type: "array", of: "u16le", stride: 2 },
    }
    const layout = ({ fields: { n, xs } }: any) => ({
      end: xs.place({ at: 4, length: n.value }).end,
    })
    expect(() => readFields(fields, [255, 255, 255, 255], layout)).toThrow(/needs 8589934590 bytes/)
    const signed = { ...fields, n: { ...fields.n, type: "i32le" } }
    expect(() => readFields(signed, [255, 255, 255, 255], layout)).toThrow(
      /The length of S\.xs is -1, which is not a non-negative integer/,
    )
  })
})

// ---- hooks ----

describe("an onLayout hook", () => {
  const { types } = standard
  const Text = {
    type: "struct",
    onLayout: "length_prefixed",
    fields: {
      length: { at: 0, type: "u8", readonly: true },
      data: { type: "utf8" },
    },
  } as const
  const people = {
    types: {
      Text,
      Person: {
        type: "struct",
        onLayout: "one_after_another",
        fields: {
          name: { at: 0, type: "Text" },
          city: { type: "Text" },
          email: { type: "Text" },
        },
      },
      Two: {
        type: "struct",
        onLayout: "ends_with_people",
        fields: { people: { at: 0, type: "sequence", of: "Person", length: 2 } },
      },
    },
  } as const
  const hooks = {
    length_prefixed({ fields: { length, data } }: LayoutContext<typeof people, "Text">) {
      return { end: data.place({ at: length.end, size: length.value }).end }
    },
    one_after_another({ fields: { name, city, email } }: LayoutContext<typeof people, "Person">) {
      const f1 = city.place({ at: name.end })
      const f2 = email.place({ at: f1.end })
      return { end: f2.end }
    },
    ends_with_people: ({ fields: { people: all } }: LayoutContext<typeof people, "Two">) => all,
  }
  const { Person, Two } = bind(people, { types, hooks })
  const bytes = new Uint8Array([2, 72, 105, 3, 68, 97, 110, 1, 33])
  const texts = ({ name, city, email }: InstanceType<typeof Person>) => [
    name.data,
    city.data,
    email.data,
  ]

  test("places the fields that the library leaves to it, each after the one before", () => {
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

  test("is the same when a struct is made: a field has a value once it has a place", () => {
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
    // @ts-expect-error each needs its length
    expect(() => Person.alloc({ name: { length: 1 }, city: { length: 1 } })).toThrow(
      /Text needs length/,
    )
  })

  test("can go through the fields without their names", () => {
    const sequential = ({ fields }: { fields: object }) => {
      let end = 0
      for (const field of Object.values(fields)) ({ end } = field.place({ at: end }))
      return { end }
    }
    const word = { type: "u16le" }
    expect(readFields({ a: word, b: word }, [1, 0, 2, 0], sequential)).toEqual({ a: 1, b: 2 })
  })

  test("reads what is in the structs that are in its own", () => {
    const library = {
      types: {
        Header: {
          type: "struct",
          size: 2,
          fields: { size: { at: 1, type: "u8", readonly: true } },
        },
        Outer: { type: "struct", size: 3, fields: { header: { at: 1, type: "Header" } } },
        S: {
          type: "struct",
          onLayout: "after_headers",
          fields: {
            header: { at: 0, type: "Header" },
            outer: { at: 2, type: "Outer" },
            data: { type: "bytes" },
          },
        },
      },
    } as const
    const { S } = bind(library, {
      types,
      hooks: {
        after_headers({ fields: { header, outer, data } }) {
          const { size } = header.fields
          const inner = outer.fields.header
          expect([header.at, header.end, size.at, inner.at, outer.end]).toEqual([0, 2, 1, 1, 5])
          return data.place({ at: outer.end, size: size.value + inner.fields.size.value })
        },
      },
    })
    const source = new Uint8Array([0, 1, 0, 0, 2, 7, 8, 9])
    const s = new S(source)
    expect(s.data).toEqual(new Uint8Array([7, 8, 9]))
    // Each keeps the value that the layout has read
    source[1] = 5
    source[4] = 5
    expect([s.header.size, s.outer.header.size]).toEqual([1, 2])
    const made = S.alloc({ header: { size: 1 }, outer: { header: { size: 2 } } })
    expect([made.header.size, made.outer.header.size, made.data.length]).toEqual([1, 2, 3])
  })

  test("is typed: only a field that is read-only has a value, and one is placed once", () => {
    const library = {
      types: {
        Tag: { type: "utf8", size: 4, value: "TAG " },
        S: {
          type: "struct",
          onLayout: "look",
          fields: {
            tag: { at: 0, type: "Tag" },
            size: { at: 4, type: "u64le", readonly: true },
            other: { at: 12, type: "u8" },
            text: { type: "utf8" },
            list: { type: "array", of: "u8", stride: 1, length: 2 },
          },
        },
      },
    } as const
    const source = new Uint8Array(16)
    source.set([84, 65, 71, 32, 1])
    const { S } = bind(library, {
      types,
      hooks: {
        look({ fields: { tag, size, other, text, list } }) {
          expectTypeOf(size.value).toEqualTypeOf<bigint>()
          expect(tag.value).toBe("TAG ")
          // @ts-expect-error it can be written later
          expect(() => other.value).toThrow(
            /The layout of S depends on S\.other, so that must say "readonly": true/,
          )
          // @ts-expect-error it has a place
          expect(() => other.place({ at: 12 })).toThrow(/S\.other has a place already/)
          // @ts-expect-error it has none yet
          expect(() => text.end).toThrow(/S\.text has no place yet/)
          // @ts-expect-error nothing says how long it is
          expect(() => text.place({ at: 13 })).toThrow(
            /would take the rest of the space: give it a size, or "to"/,
          )
          const typed = () => [
            // @ts-expect-error misspelled
            text.place({ at: 13, sise: 1 }),
            // @ts-expect-error one or the other
            text.place({ at: 13, size: 1, to: 14 }),
            // @ts-expect-error it is not an array
            text.place({ at: 13, size: 1, length: 1 }),
            // @ts-expect-error the library says it
            list.place({ at: 14, length: 1 }),
            // @ts-expect-error its items are not arrays
            list.place({ at: 14, of: { length: 1 } }),
          ]
          expect(typed).toBeTypeOf("function")
          expect(() => text.place({ at: -1, size: 1 })).toThrow(/-1, which is not a non-negative/)
          expect(() => text.place({ at: 13, size: 0.5 })).toThrow(/0.5, which is not a non-neg/)
          expect(() => text.place({ at: 13, to: 0 })).toThrow(
            /The size of S\.text is -13, which is not/,
          )
          const placed = text.place({ at: 13, size: Number(size.value) })
          expect([placed.at, placed.end]).toEqual([13, 14])
          expect(() => text.place({ at: 13, size: 1 })).toThrow(/S\.text has a place already/)
          // @ts-expect-error it is text that can be written later
          expect(() => placed.value).toThrow(/must say "readonly": true/)
          const { end } = list.place({ at: placed.end })
          // @ts-expect-error an array has none
          expect(() => list.value).toThrow(/S\.list is an array, not a value/)
          // @ts-expect-error nor fields
          expect(() => list.fields).toThrow(/S\.list has no fields/)
          return { end }
        },
      },
    })
    expect(new S(source).list.length).toBe(2)
  })

  test("must place every field, and say where the struct ends", () => {
    const fields = { n, text: { type: "utf8" } }
    const read = (given: unknown, place = true) =>
      readFields(fields, [2, 65, 66], (c) => {
        if (place) c.fields.text.place({ at: 1, size: c.fields.n.value })
        return given as { end: number }
      })
    expect(read({ end: 3 })).toEqual({ n: 2, text: "AB" })
    expect(() => read(undefined)).toThrow(/hook layout must give where S ends, as .*, not undef/)
    expect(() => read({ end: "3" })).toThrow(/must give where S ends/)
    expect(() => read({ end: -1 })).toThrow(/The end of S is -1, which is not a non-negative/)
    expect(() => read({ end: 4 })).toThrow(/S needs 4 bytes, but only 3 are left/)
    expect(() => read({ end: 2 })).toThrow(/S\.text ends at 3, but S at 2/)
    expect(() => read({ end: 3 }, false)).toThrow(/hook layout must place S\.text/)
    // An optional one is there if it does
    const optional = { n, more: { type: "u8", optional: true } }
    const maybe = ({ fields: { n, more } }: any) => ({
      end: n.value === 0 ? n.end : more.place({ at: n.end }).end,
    })
    expect(readFields(optional, [0], maybe)).toEqual({ n: 0, more: undefined })
    expect(readFields(optional, [1, 7], maybe)).toEqual({ n: 1, more: 7 })
  })

  test("lays out the items of an array of arrays, however deep", () => {
    const library = {
      types: {
        S: {
          type: "struct",
          onLayout: "planes",
          fields: {
            width: { at: 0, type: "u8", readonly: true },
            planes: {
              type: "array",
              of: { type: "array", of: { type: "array", of: "u8" }, length: 2 },
            },
          },
        },
      },
    } as const
    const { S } = bind(library, {
      types,
      hooks: {
        planes({ fields: { width, planes } }) {
          const wrong = () => [
            // @ts-expect-error the library says how many rows a plane has
            planes.place({ at: 1, length: 2, stride: 2, of: { length: 3 } }),
            // @ts-expect-error the items of a row are not arrays
            planes.place({ at: 1, length: 2, stride: 2, of: { of: { of: { length: 1 } } } }),
          ]
          expect(wrong).toBeTypeOf("function")
          const row = { length: -1, stride: 1 }
          expect(() =>
            planes.place({ at: 1, length: 2, stride: 2, of: { stride: 1, of: row } }),
          ).toThrow(/The length of S\.planes\[\]\[\] is -1, which is not a non-negative integer/)
          // Each row is padded to an even number of bytes
          const stride = width.value + (width.value % 2)
          return planes.place({
            at: 1,
            length: 2,
            stride: 2 * stride,
            of: { of: { length: width.value, stride: 1 }, stride },
          })
        },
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

  test("reads its space only where something says what that is", () => {
    const library = {
      types: {
        /** The third is there if there is space for it */
        Report: {
          type: "struct",
          onLayout: "report",
          fields: {
            a: { at: 0, type: "u8" },
            b: { at: 1, type: "u8" },
            c: { type: "u8", optional: true },
          },
        },
        Sequence: { type: "sequence", of: "Report" },
        Array: { type: "array", of: "Report", stride: 2, length: 2 },
        Before: {
          type: "struct",
          onLayout: "before",
          fields: {
            size: { at: 0, type: "u8", readonly: true },
            report: { type: "Report" },
            sum: { type: "u8" },
          },
        },
      },
    } as const
    const bound = (sized: boolean) =>
      bind(library, {
        types,
        hooks: {
          report: ({ fields: { b, c }, space }) => (space === b.end ? b : c.place({ at: b.end })),
          before({ fields: { size, report, sum } }) {
            const place = sized ? { at: 1, size: size.value } : { at: 1 }
            return sum.place({ at: report.place(place).end })
          },
        },
      })
    const { Report, Sequence, Array: Pairs, Before } = bound(true)
    const two = { a: 1, b: 2 }
    expect(toObject(Report.view(new Uint8Array([1, 2])))).toEqual(two)
    expect(toObject(Report.view(new Uint8Array([1, 2, 3])))).toEqual({ ...two, c: 3 })
    expect(toObject(Pairs.view(new Uint8Array([1, 2, 1, 2])))).toEqual([two, two])
    expect(toObject(Before.view(new Uint8Array([2, 1, 2, 9])))).toEqual({
      size: 2,
      report: two,
      sum: 9,
    })
    // What follows it there is not its own, and it cannot tell
    const error = /Report takes all the space it is given, so something must say how much that is/
    expect(() => Report.viewPrefix(new Uint8Array([1, 2, 1, 2]))).toThrow(error)
    expect(() => [...Sequence.view(new Uint8Array([1, 2, 1, 2]))]).toThrow(error)
    expect(() => bound(false).Before.view(new Uint8Array([2, 1, 2, 9]))).toThrow(error)
  })

  test("says how far apart the items of an array are, in place of the data", () => {
    const pairs = {
      type: "array",
      of: { type: "array", of: "u8", stride: 1, length: 1 },
      length: 2,
      stride: 1,
    }
    const read = (options: object) =>
      readFields({ pairs }, [1, 2, 3, 4], ({ fields: { pairs }, space }: any) => {
        pairs.place({ at: 0, ...options })
        return { end: space }
      })
    expect(read({})).toEqual({ pairs: [[1], [2]] })
    expect(read({ stride: 2 })).toEqual({ pairs: [[1], [3]] })
    // An item with a stride of its own is as long as that makes it
    expect(read({ stride: 2, of: { stride: 2 } })).toEqual({ pairs: [[1], [3]] })
    expect(() => read({ stride: 1, of: { stride: 2 } })).toThrow(
      /The stride of S\.pairs must be at least 2, not 1/,
    )
  })

  test("runs for each item of a sequence, each time that is found", () => {
    let runs = 0
    const counted = {
      ...hooks,
      length_prefixed(c: LayoutContext<typeof people, "Text">) {
        runs += 1
        return hooks.length_prefixed(c)
      },
    }
    const all = new (bind(people, { types, hooks: counted }).Two)(new Uint8Array(6))
    // Only the number of people is said, so where they end is found by going through them
    expect(runs).toBe(6)
    expect([...all.people].map(texts)).toEqual([
      ["", "", ""],
      ["", "", ""],
    ])
    expect(runs).toBe(12)
  })

  test("reads the space it is given: its caller's, its place's, or its item's", () => {
    const library = {
      types: {
        Leaf: { type: "struct", onLayout: "all", fields: { data: { type: "bytes" } } },
        S: {
          type: "struct",
          onLayout: "leaves",
          fields: {
            n: { at: 0, type: "u8", readonly: true },
            one: { type: "Leaf" },
            more: { type: "array", of: "Leaf", length: 2 },
          },
        },
      },
    } as const
    const { Leaf, S } = bind(library, {
      types,
      hooks: {
        all: ({ fields: { data }, space }) => data.place({ at: 0, to: space }),
        leaves({ fields: { n, one, more } }) {
          const { end } = one.place({ at: n.end, size: 1 })
          return more.place({ at: end, stride: n.value })
        },
      },
    })
    const s = new S(new Uint8Array([2, 1, 2, 3, 4, 5]))
    expect(toObject(s)).toEqual({
      n: 2,
      one: { data: new Uint8Array([1]) },
      more: [{ data: new Uint8Array([2, 3]) }, { data: new Uint8Array([4, 5]) }],
    })
    expect(structByteLength(S.alloc({ n: 3 }))).toBe(8)
    // By itself, a struct's space is for its caller to say
    expect(new Leaf(new Uint8Array(3)).data.length).toBe(3)
    expect(Leaf.alloc({}, 3).data.length).toBe(3)
    expect(() => Leaf.alloc()).toThrow(
      /Leaf takes all the space it is given, so something must say how much/,
    )
  })

  test("is named by the struct, and given by the environment", () => {
    // @ts-expect-error it is missing
    expect(() => bind(people, { types })).toThrow(/no hook length_prefixed, which Text names/)
    const wrong = {
      ...hooks,
      length_prefixed: (c: { readonly fields: { readonly nope: { readonly end: number } } }) => ({
        end: c.fields.nope.end,
      }),
    }
    // @ts-expect-error it reads a field there is not
    expect(() => bind(people, { types, hooks: wrong })).not.toThrow()
    const fails = (S: object, error: RegExp) => {
      const other = { types: { S: { type: "struct", ...S } } }
      const given = { hook: () => ({ end: 0 }) }
      expect(() => bind(other as unknown as Library, { types, hooks: given } as never)).toThrow(
        error,
      )
    }
    const text = { type: "utf8" }
    fails({ size: 0, onFinish: "nope", fields: {} }, /no hook nope, which S names/)
    fails({ onLayout: "hook", size: 4, fields: {} }, /S says its size, but its onLayout hook/)
    fails(
      { size: 4, fields: { text } },
      /S\.text does not say where it is: it needs an "at" or an onPlace hook/,
    )
    fails(
      { onLayout: "hook", fields: { a: { at: 0, type: "bytes" } } },
      /S\.a does not say its size: leave its "at" to a hook too/,
    )
    fails(
      { onLayout: "hook", fields: { a: { at: 0, type: "u8", optional: true } } },
      /S\.a is optional, so its "at" is for a hook to give/,
    )
  })
})

describe("fields with onPlace hooks", () => {
  const { types } = standard
  const library = {
    types: {
      Text: {
        type: "struct",
        onSize: "text_size",
        fields: {
          length: { at: 0, type: "u8", readonly: true },
          data: { type: "utf8", onPlace: "text_data" },
        },
      },
      // Listed in another order than they are in
      Person: {
        type: "struct",
        onSize: "person_size",
        fields: {
          note: { type: "Text", optional: true, onPlace: "after_email" },
          email: { type: "Text", onPlace: "after_city" },
          city: { type: "Text", onPlace: "after_name" },
          name: { at: 1, type: "Text" },
          has_note: { at: 0, type: "bool", readonly: true },
        },
      },
      People: { type: "sequence", of: "Person", length: 2 },
    },
  } as const
  type TextFields = FieldsOf<typeof library, "Text">
  type PersonFields = FieldsOf<typeof library, "Person">
  const hooks = {
    text_data: ({ length }: TextFields) => ({ at: length.end, size: length.value }),
    text_size: ({ data }: TextFields) => data.end,
    after_name: ({ name }: PersonFields) => ({ at: name.end }),
    after_city: ({ city }: PersonFields) => ({ at: city.end }),
    after_email: ({ has_note, email }: PersonFields) =>
      has_note.value ? { at: email.end } : undefined,
    person_size: ({ email, note }: PersonFields) => (note ?? email).end,
  }
  const { Text, Person, People } = bind(library, { types, hooks })
  const plain = new Uint8Array([0, 2, 72, 105, 0, 1, 33])
  const noted = new Uint8Array([1, 2, 72, 105, 0, 1, 33, 2, 79, 75])

  test("are placed in the order they need, whatever order they are listed in", () => {
    const { name, city, email, note } = new Person(plain)
    expect([name.data, city.data, email.data, note]).toEqual(["Hi", "", "!", undefined])
    expect(new Person(noted).note?.data).toBe("OK")
    const two = People.view(new Uint8Array([...plain, ...noted]))
    expect([...two].map((p) => p.note?.data)).toEqual([undefined, "OK"])
  })

  test("are the same when a struct is made, measured, or cut off", () => {
    const lengths = { name: { length: 2 }, city: { length: 0 }, email: { length: 1 } }
    const made = Person.alloc({ has_note: true, ...lengths, note: { length: 2 } })
    expect(structBytes(assign(made, toObject(new Person(noted))))).toEqual(noted)
    expect(structByteLength(Person.alloc({ has_note: false, ...lengths }))).toBe(7)
    expect(() => Person.alloc({ has_note: false, ...lengths, note: { length: 2 } })).toThrow(
      /Person\.note is given, but it is not in the struct/,
    )
    for (let i = 0; i < noted.length; i++) {
      const needed = Person.measure(noted.subarray(0, i))
      expect(i < needed && needed <= noted.length).toBe(true)
      expect(() => new Person(noted.subarray(0, i))).toThrow(RangeError)
    }
    expect(Person.measure(noted)).toBe(10)
  })

  test("each runs once, however many others read the field", () => {
    let runs = 0
    const counted = {
      ...hooks,
      after_name(fields: PersonFields) {
        runs += 1
        return hooks.after_name(fields)
      },
      person_size: ({ city, email, note }: PersonFields) => Math.max(city.end, (note ?? email).end),
    }
    expect(new (bind(library, { types, hooks: counted }).Person)(noted).city.length).toBe(0)
    expect(runs).toBe(1)
  })

  test("cannot depend on each other in a circle", () => {
    const circle = { ...hooks, after_name: ({ email }: PersonFields) => ({ at: email.end }) }
    const { Person } = bind(library, { types, hooks: circle })
    expect(() => new Person(plain)).toThrow(
      /Where Person\.email is depends on itself: email > city > email/,
    )
  })

  test("can be in a struct that says its size", () => {
    const table = {
      types: {
        Table: {
          type: "struct",
          size: 6,
          fields: {
            offset: { at: 0, type: "u8", readonly: true },
            entry: { type: "u16be", onPlace: "at_offset" },
          },
        },
        Tables: { type: "array", of: "Table", length: 2, stride: 6 },
      },
    } as const
    const { Tables } = bind(table, {
      types,
      hooks: { at_offset: ({ offset }) => ({ at: offset.value }) },
    })
    const bytes = new Uint8Array([1, 0, 7, 0, 0, 0, 4, 0, 0, 0, 0, 8])
    expect([...Tables.view(bytes)].map((t) => t.entry)).toEqual([7, 8])
    bytes[0] = 5
    expect(() => Tables.view(bytes).item(0)).toThrow(RangeError)
  })

  test("are typed: each gives what the library does not say", () => {
    expectTypeOf<PersonFields["has_note"]["value"]>().toBeBoolean()
    expectTypeOf<undefined>().toExtend<PersonFields["note"]>()
    expectTypeOf<undefined>().not.toExtend<PersonFields["email"]>()
    const wrong = () => [
      // @ts-expect-error nothing says how long the text is
      bind(library, { types, hooks: { ...hooks, text_data: () => ({ at: 1 }) } }),
      // @ts-expect-error it is not optional
      bind(library, { types, hooks: { ...hooks, after_name: () => undefined } }),
      // @ts-expect-error a size is a number
      bind(library, { types, hooks: { ...hooks, text_size: () => "1" } }),
      // @ts-expect-error a field there is not
      ({ nope }: PersonFields) => nope,
      // @ts-expect-error it can be written later
      ({ data }: TextFields) => data.value,
    ]
    expect(wrong).toBeTypeOf("function")
    const text = (given: unknown) => () => {
      const other = { ...hooks, text_data: () => given }
      const { Text } = bind(library as unknown as Library, { types, hooks: other } as never) as any
      return new Text(new Uint8Array([1, 65]))
    }
    expect(text(undefined)).toThrow(/hook text_data must say where Text\.data is, as \{ at: 8 \}/)
    expect(text({ at: 1 })).toThrow(/would take the rest of the space: give it a size/)
    expect(text({ size: 1 })).toThrow(/The offset of Text\.data is undefined/)
    expect(new Text(new Uint8Array([1, 65])).data).toBe("A")
  })

  test("are checked when the library is bound", () => {
    const fails = (S: object, error: RegExp) => {
      const other = { types: { S: { type: "struct", ...S } } }
      const given = { hook: () => ({ at: 0 }) }
      expect(() => bind(other as unknown as Library, { types, hooks: given } as never)).toThrow(
        error,
      )
    }
    const at = { at: 0, type: "u8" }
    const placed = { type: "u8", onPlace: "hook" }
    fails({ size: 1, fields: { a: { type: "u8" } } }, /S\.a does not say where it is/)
    fails({ onSize: "hook", fields: { a: { type: "u8" } } }, /S\.a does not say where it is/)
    fails({ size: 1, fields: { a: { type: "u8", onPlace: "no" } } }, /no hook no, which S\.a names/)
    fails({ onSize: "no", fields: { at } }, /no hook no, which S names/)
    fails({ size: 1, fields: { a: { ...placed, at: 0 } } }, /S\.a has an onPlace hook and an "at"/)
    fails({ onLayout: "hook", fields: { a: placed } }, /S\.a has an onPlace hook and a struct with/)
    fails({ size: 1, onSize: "hook", fields: { at } }, /S says its size, but has an onSize hook/)
    fails({ onLayout: "hook", onSize: "hook", fields: { at } }, /S has an onSize hook, but its/)
    fails({ fields: { a: placed } }, /S must say its size, or have an onSize/)
  })
})

test("an onFinish hook can be used by several structs", () => {
  const { types } = standard
  const shared = {
    types: {
      A: { type: "struct", size: 1, onFinish: "zero", fields: { n: { at: 0, type: "u8" } } },
      B: {
        type: "struct",
        size: 2,
        onFinish: "zero",
        fields: { n: { at: 0, type: "u8" }, m: { at: 1, type: "u8" } },
      },
    },
  } as const
  const zero = (view: { readonly n: number }) => {
    expect(view.n).toBe(5)
    return { n: undefined }
  }
  const { A, B } = bind(shared, { types, hooks: { zero } })
  expect(check(new A(new Uint8Array([5])))).toEqual(["n"])
  expect(check(new B(new Uint8Array([5, 6])))).toEqual(["n"])
  const onlyB = (view: { readonly m: number }) => ({ n: view.m })
  // @ts-expect-error A has no m
  expect(() => bind(shared, { types, hooks: { zero: onlyB } })).not.toThrow()
})

// ---- arrays and sequences ----

describe("an array has a stride, and a sequence has none", () => {
  const { types } = standard
  const Name = packets.types.Name
  const name_text = (c: LayoutContext<typeof packets, "Name">) => environment.hooks.name_text(c)
  const bytes = new Uint8Array([1, 65, 2, 66, 67, 0])
  const names = [
    { n: 1, text: "A" },
    { n: 2, text: "BC" },
    { n: 0, text: "" },
  ]

  test("so the items of a sequence can differ in size", () => {
    const library = { types: { Name, Names: { type: "sequence", of: "Name" } } } as const
    const { Names } = bind(library, { types, hooks: { name_text } })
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
    expect(() => Names.viewPrefix(bytes)).toThrow(/Names takes all the space it is given, so/)
  })

  test("a hook can say where the next item starts, or that there is none", () => {
    // Each item starts at an even offset, and one without text is the last
    const library = {
      types: { Name, Names: { type: "sequence", of: "Name", onNext: "next_name" } },
    } as const
    const { Names } = bind(library, {
      types,
      hooks: {
        name_text,
        next_name: ({ end, fields: { n } }) =>
          n.value === 0 ? undefined : { at: end + (end % 2) },
      },
    })
    const padded = new Uint8Array([1, 65, 2, 66, 67, 9, 0, 9, 9])
    expect(toObject(Names.view(padded))).toEqual(names)
    expect([...remainder(Names.view(padded))]).toEqual([9, 9])
    // It says itself where it ends, so it can be at the start of more
    expect(structByteLength(Names.viewPrefix(padded))).toBe(7)
    expect(Names.measure(padded.subarray(0, 3))).toBe(5)
    // Or it can end with its place, padding and all
    expect(toObject(Names.view(padded.subarray(0, 6)))).toEqual(names.slice(0, 2))
    expect(toObject(Names.view(padded.subarray(0, 5)))).toEqual(names.slice(0, 2))

    const read = (next_name: () => { at: number } | undefined) => () => [
      ...bind(library, { types, hooks: { name_text, next_name } }).Names.view(padded),
    ]
    expect(read(() => ({ at: 1 }))).toThrow(/starts at 1, before the last ends at 2/)
    expect(read(() => ({ at: 99 }))).toThrow(RangeError)
    expect(read(() => ({ at: 2.5 }))).toThrow(/2\.5, which is not a non-negative integer/)
    // @ts-expect-error it is missing
    expect(() => bind(library, { types, hooks: { name_text } })).toThrow(/no hook next_name/)
  })

  test("check reports a length and a size that do not agree", () => {
    const Sized = {
      type: "struct",
      onSize: "all",
      fields: {
        size: { at: 0, type: "u8", readonly: true },
        names: { type: "sequence", of: "Name", onPlace: "two" },
      },
    } as const
    const { Sized: Both } = bind({ types: { Name, Sized } } as const, {
      types,
      hooks: {
        name_text,
        two: ({ size }) => ({ at: 1, size: size.value, length: 2 }),
        all: ({ names }) => names.end,
      },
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
    const Lines = {
      type: "struct",
      onLayout: "lines",
      fields: { lines: { type: "sequence", of: { type: "sequence", of: "Name" } } },
    } as const
    const { Lines: Bound } = bind({ types: { Name, Lines } } as const, {
      types,
      hooks: {
        name_text,
        lines({ fields: { lines }, space }) {
          const wrong = () => [
            // @ts-expect-error it has no stride
            lines.place({ at: 0, to: space, stride: 1, of: { length: 1 } }),
            // @ts-expect-error nor has any of its items
            lines.place({ at: 0, to: space, of: { length: 1, stride: 1 } }),
          ]
          expect(wrong).toBeTypeOf("function")
          return lines.place({ at: 0, to: space, of: { length: 2 } })
        },
      },
    })
    expect(toObject(new Bound(new Uint8Array([1, 65, 0, 0, 1, 66])))).toEqual({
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
    const pairs = { type: "sequence", of: { type: "array", of: "u8", stride: 1, length: 2 } }
    const all = ({ fields: { pairs }, space }: any) => pairs.place({ at: 0, to: space })
    expect(readFields({ pairs }, [1, 2, 3, 4], all)).toEqual({
      pairs: [
        [1, 2],
        [3, 4],
      ],
    })
  })

  test("nothing works out the stride of an array, even if its items have one size", () => {
    const S = {
      type: "struct",
      onLayout: "names",
      fields: { names: { type: "array", of: "Name", length: 2 } },
    } as const
    // The items can vary in size: what is left of a stride is padding
    const { S: Bound } = bind({ types: { Name, S } } as const, {
      types,
      hooks: { name_text, names: ({ fields }) => fields.names.place({ at: 0, stride: 3 }) },
    })
    const s = new Bound(new Uint8Array([1, 65, 9, 2, 66, 67]))
    expect(toObject(s)).toEqual({ names: names.slice(0, 2) })
    const error = /S\.names is an array, so something must say its stride/
    const without = bind({ types: { Name, S } } as const, {
      types,
      hooks: {
        name_text,
        // @ts-expect-error a type error too
        names: ({ fields }) => fields.names.place({ at: 0 }),
      },
    })
    expect(() => new without.S(bytes)).toThrow(error)
    for (const of of ["Name", "u8"]) {
      const placed = { type: "array", at: 0, of, length: 2 }
      const library = { types: { Name, S: { type: "struct", size: 8, fields: { names: placed } } } }
      expect(() => bind(library as unknown as Library, environment as never)).toThrow(error)
    }
  })

  test("only a sequence fills its space: something must say the length of an array", () => {
    const types = { u8: standard.types.u8 }
    const Pairs = {
      type: "array",
      stride: 2,
      of: { type: "array", of: "u8", stride: 1 },
    } as const
    const S = { type: "struct", onLayout: "all", fields: { xs: { type: "Pairs" } } } as const
    const read = (all: (c: LayoutContext<typeof library, "S">) => { end: number }) =>
      toObject(bind(library, { types, hooks: { all } }).S.view(new Uint8Array([1, 2, 3, 4])))
    const library = { types: { Pairs, S } } as const
    const given = read(({ fields: { xs } }) => xs.place({ at: 0, length: 2, of: { length: 2 } }))
    expect(given).toEqual({
      xs: [
        [1, 2],
        [3, 4],
      ],
    })
    const outer = /^Pairs is an array, so something must say its length/
    const inner = /^Pairs\[\] is an array, so something must say its length/
    // @ts-expect-error a type error too
    expect(() => read(({ fields: { xs } }) => xs.place({ at: 0 }))).toThrow(outer)
    // @ts-expect-error a size does not say it
    expect(() => read(({ fields: { xs } }) => xs.place({ at: 0, size: 4 }))).toThrow(outer)
    // @ts-expect-error nor does its own length say that of its items
    expect(() => read(({ fields: { xs } }) => xs.place({ at: 0, length: 2 }))).toThrow(inner)
    // By itself, it has no hook to say it
    const { Pairs: Bound } = bind(library, { types, hooks: { all: () => ({ end: 0 }) } })
    expect(() => Bound.view(new Uint8Array(4))).toThrow(outer)
    // and nor does a hook, for one that the library places
    const placed = { types: { Pairs, S: { ...S, fields: { xs: { at: 0, type: "Pairs" } } } } }
    const hooks = { all: () => ({ end: 4 }) }
    expect(() => bind(placed as unknown as Library, { types, hooks } as never)).toThrow(outer)
  })

  test("a sequence says only what it takes", () => {
    const fails = (names: object, error: RegExp) => {
      const S = { type: "struct", onLayout: "name_text", fields: { names } }
      const library = { types: { Name, S } } as unknown as Library
      expect(() => bind(library, environment as never)).toThrow(error)
    }
    fails({ type: "sequence", of: "Name", stride: 4 }, /has stride, which the type sequence/)
    fails({ type: "sequence", of: "u8" }, /items of S\.names are values, which only an array/)
    fails({ type: "sequence", of: "Name", length: -1 }, /The length of S\.names is -1/)
    fails({ type: "sequence" }, /S\.names\[\] has no type/)
  })
})

describe("an array is a sequence", () => {
  const { types } = standard
  const library = {
    types: {
      Magic: { type: "u8", value: 7 },
      Pair: { type: "struct", size: 2, fields: { a: { at: 0, type: "u8" } } },
      Numbers: { type: "array", of: "u8", length: 2, stride: 3 },
      Pairs: { type: "array", of: "Pair", length: 2, stride: 3 },
      Magics: { type: "array", of: "Magic", length: 2, stride: 3 },
      Chunks: { type: "array", of: { type: "bytes", size: 2 }, length: 2, stride: 3 },
      Rows: { type: "array", of: "Numbers", length: 1, stride: 6 },
      List: { type: "sequence", of: "Pair" },
    },
  } as const
  const { Numbers, Pairs, Magics, Chunks, Rows, List } = bind(library, { types })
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
    // `write` is not to be set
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

describe("a value, apart from a view", () => {
  const library = {
    types: {
      Point: {
        type: "struct",
        size: 4,
        fields: { x: { at: 0, type: "u8" }, y: { at: 2, type: "u16be" } },
      },
      Shape: {
        type: "struct",
        onSize: "shape_size",
        onFinish: "shape_sum",
        fields: {
          magic: { at: 0, type: "u8", value: 7 },
          count: { at: 1, type: "u8", readonly: true },
          sum: { at: 2, type: "u16be" },
          key: { at: 4, type: "bytes", size: 2 },
          points: { type: "array", of: "Point", stride: 4, onPlace: "shape_points" },
        },
      },
      Points: { type: "sequence", of: "Point" },
      Bytes: { type: "array", of: "u8", stride: 1, length: 3 },
    },
  } as const
  type Fields = FieldsOf<typeof library, "Shape">
  const { Shape, Point, Points, Bytes } = bind(
    library,
    extend(standard, {
      hooks: {
        shape_size: ({ points }: Fields) => points.end,
        shape_points: ({ count }: Fields) => ({ at: 6, length: count.value }),
        shape_sum: ({ points }: { points: Iterable<{ x: number }> }) => ({
          sum: [...points].reduce((sum, { x }) => sum + x, 0),
        }),
      },
    }),
  )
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
    // @ts-expect-error the layout needs the count
    expect(() => Shape.write(target, { points: [] })).toThrow(/Shape needs count/)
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
    const { u8 } = standard.types
    const types = { u8, only_get: { size: 1, get: () => 5 } }
    const one = <const T extends string>(type: T) =>
      ({ type: "struct", size: 1, fields: { a: { at: 0, type } } }) as const
    const lists = {
      All: one("u8"),
      Read: one("only_get"),
      Reads: { type: "array", of: "Read", length: 1, stride: 1 },
      // A fixed value needs no `set`
      Fixed: {
        type: "struct",
        size: 1,
        fields: { a: { at: 0, type: "only_get", value: new Uint8Array([5]) as never } },
      },
    } as const
    const bound = bind({ types: lists }, { types })
    const offers = Object.fromEntries(
      Object.entries(bound).map(([name, type]) => [
        name,
        ["view", "read", "write", "encode"].filter((what) => what in type),
      ]),
    )
    expect(offers).toEqual({
      All: ["view", "read", "write", "encode"],
      Read: ["view", "read"],
      Reads: ["view", "read"],
      Fixed: ["view", "read", "write", "encode"],
    })
    // And so do their types: what takes a type asks only for what it uses
    expectTypeOf(bound.All).toExtend<ValueReader<{ a: number }> & ValueWriter<{ a: number }>>()
    expectTypeOf(bound.Read).toExtend<ValueReader<{ a: number }>>()
    expectTypeOf(bound.Reads).toExtend<ValueReader<{ a: number }[]>>()
    expectTypeOf(bound.Read).not.toHaveProperty("write")
    expectTypeOf(bound.Reads).not.toHaveProperty("write")
    expectTypeOf(bound.Fixed).toHaveProperty("write")
  })

  test("fields can share a byte, each with its own bits", () => {
    const bits = (shift: number) => ({
      size: 1,
      get: (dv: DataView, at: number) => (dv.getUint8(at) >> shift) & 15,
      set: (dv: DataView, at: number, value: number) =>
        dv.setUint8(at, (dv.getUint8(at) & ~(15 << shift)) | (value << shift)),
    })
    const S = {
      type: "struct",
      size: 2,
      fields: {
        version: { at: 0, type: "high", value: 4 },
        size: { at: 0, type: "low", readonly: true },
        a: { at: 1, type: "high" },
        b: { at: 1, type: "low" },
      },
    } as const
    const { S: Bound } = bind({ types: { S } } as const, {
      types: { high: bits(4), low: bits(0) },
    })
    const value = { version: 4, size: 5, a: 6, b: 7 }
    expect([...Bound.encode(value)]).toEqual([0x45, 0x67])
    expect(Bound.read(new Uint8Array([0x45, 0x67]))).toEqual(value)
    const s = Bound.alloc({ size: 5 })
    s.b = 7
    s.a = 6
    expect([...structBytes(s)]).toEqual([0x45, 0x67])
    expect(check(s)).toEqual([])
    const wrong = new Bound(new Uint8Array([0x15, 0x67]))
    expect(check(wrong)).toEqual(["version"])
    expect([...structBytes(update(wrong))]).toEqual([0x45, 0x67])
  })

  test("what the layout depends on cannot be changed through a view", () => {
    const S = {
      type: "struct",
      size: 2,
      fields: { a: { at: 0, type: "bytes", size: 1, readonly: true }, b: { at: 1, type: "u8" } },
    } as const
    const { S: Bound } = bind({ types: { S } } as const, standard)
    const s = Bound.view(new Uint8Array([1, 2]))
    s.a.fill(9)
    expect([...s.a, ...structBytes(s)]).toEqual([1, 1, 2])
  })
})

// ---- writing ------------------------------------------------------------------------------------

describe("alloc", () => {
  const { Packet } = bind(packets, environment)
  const params = {
    info: { count: 2, width: 1, names_size: 7 },
    names: [{ n: 2 }, { n: 3 }],
  }

  test("makes a struct from its read-only fields, and the caller fills in the rest", () => {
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

  test("what it takes is typed from the library and the environment", () => {
    type Params = NonNullable<Parameters<typeof Packet.alloc>[0]>
    expectTypeOf<Params>().toEqualTypeOf<{
      readonly info: {
        readonly count: number
        readonly width: number
        readonly names_size: number
      }
      readonly names: readonly { readonly n: number }[]
    }>()
    const { Point, Name } = bind(packets, environment)
    expect(structByteLength(Point.alloc())).toBe(2)
    expectTypeOf(Name.alloc({ n: 1 }).text).toBeString()
    // @ts-expect-error a param is missing
    expect(() => Name.alloc({})).toThrow(/Name needs n/)
    // @ts-expect-error it takes none
    expect(() => Name.alloc()).toThrow(/Name needs n/)
    // @ts-expect-error not a param: other fields are set on the view
    expect(() => Name.alloc({ n: 1, text: "a" })).toThrow(/Name does not take text/)
  })

  test("a class that extends one makes its own", () => {
    class Vector extends bind(packets, environment).Point {
      get norm(): number {
        return Math.hypot(this.x, this.y)
      }
    }
    const v = Vector.alloc()
    expectTypeOf(v).toEqualTypeOf<Vector>()
    v.x = 3
    v.y = 4
    expect(v.norm).toBe(5)
  })

  test("a hook reads the fixed values of items that are made from nothing", () => {
    const chunks = {
      types: {
        Chunk: {
          type: "struct",
          onLayout: "chunk",
          fields: {
            n: { at: 0, type: "u8", value: 3 },
            data: { type: "bytes" },
            end: { type: "u8", value: 255 },
          },
        },
        Apart: {
          type: "struct",
          size: 12,
          fields: { items: { at: 0, type: "array", of: "Chunk", length: 2, stride: 6 } },
        },
        Together: {
          type: "struct",
          onLayout: "together",
          fields: { items: { type: "sequence", of: "Chunk", length: 2 } },
        },
      },
    } as const
    const { Apart, Together } = bind(chunks, {
      types: standard.types,
      hooks: {
        chunk({ fields: { n, data, end } }: LayoutContext<typeof chunks, "Chunk">) {
          return end.place({ at: data.place({ at: n.end, size: n.value }).end })
        },
        together: ({ fields: { items } }: LayoutContext<typeof chunks, "Together">) =>
          items.place({ at: 0 }),
      },
    })
    const apart = Apart.alloc()
    expect([...structBytes(apart)]).toEqual([3, 0, 0, 0, 255, 0, 3, 0, 0, 0, 255, 0])
    expect(check(apart)).toEqual([])
    const together = Together.alloc()
    expect([...structBytes(together)]).toEqual([3, 0, 0, 0, 255, 3, 0, 0, 0, 255])
    expect(check(together)).toEqual([])
  })

  test("what does not fit is an error", () => {
    expect(() => Packet.alloc(params)).toThrow(/so something must say how much/)
    expect(() => Packet.alloc(params, 40)).toThrow(/is 33 bytes, not 40/)
    expect(() => Packet.alloc(params, 20)).toThrow(RangeError)
    expect(() => Packet.alloc(params, -1)).toThrow(RangeError)
    expect(() => Packet.alloc({ ...params, names: [{ n: 2 }] }, 32)).toThrow(
      /names has 2 items|Name needs n/,
    )
    // more than its field can hold
    const { Name } = bind(packets, environment)
    expect(() => Name.alloc({ n: 300 })).toThrow(/n: u8 cannot hold 300/)
    expect(() => Name.alloc({ n: 1.5 })).toThrow(RangeError)
  })
})

describe("check and update", () => {
  const { types } = standard
  const sum = (covered: Uint8Array) => covered.reduce((a, b) => (a + b) & 0xff, 0)

  test("list what does not hold by path, in items and nested structs too", () => {
    const library = {
      types: {
        Item: {
          type: "struct",
          size: 2,
          onFinish: "item",
          fields: {
            tag: { at: 0, type: "u8", value: 7 },
            even: { at: 1, type: "u8" },
          },
        },
        Tagged: { type: "struct", size: 1, fields: { tag: { at: 0, type: "u8", value: 9 } } },
        S: {
          type: "struct",
          size: 8,
          onFinish: "sum",
          fields: {
            items: { at: 0, type: "array", of: "Item", stride: 2, length: 2 },
            zeros: { at: 4, type: "array", of: { type: "u8", value: 0 }, length: 2, stride: 1 },
            in: { at: 6, type: "Tagged" },
            sum: { at: 7, type: "u8" },
          },
        },
      },
    } as const
    const { S } = bind(library, {
      types,
      hooks: {
        item: ({ even }) => ({ even: even % 2 === 0 ? even : undefined }),
        sum(view, bytes) {
          expectTypeOf(view.items.item(0).even).toBeNumber()
          return { sum: sum(bytes.subarray(0, 7)) }
        },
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

  test("what a hook gives can depend on what is in a nested struct, which is written first", () => {
    const library = {
      types: {
        Inner: {
          type: "struct",
          size: 2,
          onFinish: "inner",
          fields: { a: { at: 0, type: "u8" }, sum: { at: 1, type: "u8" } },
        },
        S: {
          type: "struct",
          size: 3,
          onFinish: "outer",
          fields: {
            all: { at: 0, type: "u8" },
            inner: { at: 1, type: "Inner" },
          },
        },
      },
    } as const
    const { S } = bind(library, {
      types,
      hooks: {
        inner: ({ a }) => ({ sum: a }),
        outer: (_view, bytes) => ({ all: sum(bytes.subarray(1)) }),
      },
    })
    const s = S.alloc()
    s.inner.a = 1
    expect(structBytes(update(s))).toEqual(new Uint8Array([2, 1, 1]))
    expect(check(s)).toEqual([])
  })

  test("a hook sees nothing that it gives, and check finds what depends on that", () => {
    const S = {
      type: "struct",
      size: 3,
      onFinish: "sum",
      fields: {
        sum: { at: 0, type: "u8" },
        a: { at: 1, type: "u8" },
        twice: { at: 2, type: "u8" },
      },
    } as const
    const hooks = {
      sum: ({ a }: { readonly a: number }, bytes: Uint8Array) => ({
        sum: sum(bytes.subarray(1)),
        twice: a * 2,
      }),
    }
    const s = new (bind({ types: { S } }, { types, hooks }).S)(new Uint8Array([0, 1, 0]))
    expect(structBytes(update(s))).toEqual(new Uint8Array([1, 1, 2]))
    expect(check(s)).toEqual(["sum"])
  })

  test("a read-only field is checked, but not written", () => {
    const S = {
      type: "struct",
      size: 1,
      onFinish: "four",
      fields: { n: { at: 0, type: "u8", readonly: true } },
    } as const
    const { S: Bound } = bind({ types: { S } }, { types, hooks: { four: () => ({ n: 4 }) } })
    const s = Bound.alloc({ n: 2 })
    expect(check(update(s))).toEqual(["n"])
    expect(s.n).toBe(2)
    // @ts-expect-error so making one takes it, though no layout reads it
    expect(() => Bound.alloc()).toThrow(/S needs n/)
  })

  test("a hook gives values of the struct's own fields", () => {
    const Inner = { type: "struct", size: 1, fields: { a: { at: 0, type: "u8" } } } as const
    const S = {
      type: "struct",
      size: 3,
      onFinish: "give",
      fields: {
        a: { at: 0, type: "u8" },
        inner: { at: 1, type: "Inner" },
        list: { at: 2, type: "array", of: "u8", stride: 1, length: 1 },
      },
    } as const
    const checked = (given: unknown) => {
      const { S: Bound } = bind({ types: { Inner, S } } as const, {
        types,
        hooks: { give: () => given as { a: number } },
      })
      return () => check(new Bound(new Uint8Array(3)))
    }
    expect(checked({ a: 0 })()).toEqual([])
    expect(checked({})()).toEqual([])
    expect(checked(undefined)).toThrow(/hook give must give an object for S, not undefined/)
    expect(checked({ b: 0 })).toThrow(/hook give gives b, which is not a value in S/)
    // a struct says what is in it itself
    expect(checked({ inner: { a: 0 } })).toThrow(/gives inner, which is not a value/)
    expect(checked({ list: [0] })).toThrow(/gives list, which is not a value/)
    const wrong = { give: () => ({ inner: { a: 0 } }) }
    // @ts-expect-error a type error too
    expect(() => bind({ types: { Inner, S } } as const, { types, hooks: wrong })).not.toThrow()
  })

  test("fixed values are written as JSON can", () => {
    const fixed = (size: number, base: string, value: unknown, more: object = {}) => ({
      types: {
        S: { type: "struct", size, fields: { a: { at: 0, type: base, value, ...more } } },
      },
    })
    const bytesOf = (library: object) => {
      const { S } = bind(
        library as { types: { S: { type: "struct"; size: number; fields: {} } } },
        standard as never,
      )
      return [...structBytes((S as unknown as { alloc(): Struct }).alloc())]
    }
    expect(bytesOf(fixed(4, "bytes", "89504e47", { size: 4 }))).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(bytesOf(fixed(4, "utf8", "RIFF", { size: 4 }))).toEqual([0x52, 0x49, 0x46, 0x46])
    expect(bytesOf(fixed(8, "u64le", "18446744073709551615"))).toEqual(Array(8).fill(255))
    expect(bytesOf(fixed(8, "i64le", -2))).toEqual([254, ...Array<number>(7).fill(255)])
    expect(bytesOf(fixed(4, "f32be", 0.1))).toEqual([0x3d, 0xcc, 0xcc, 0xcd])
    expect(bytesOf(fixed(1, "bool", true))).toEqual([1])
    // What the type cannot hold, or is not in that form, is an error when it is bound
    expect(() => bytesOf(fixed(1, "u8", 300))).toThrow(/cannot hold 300/)
    expect(() => bytesOf(fixed(1, "i8", 200))).toThrow(/cannot hold 200/)
    expect(() => bytesOf(fixed(8, "u64le", "18446744073709551616"))).toThrow(/cannot hold/)
    expect(() => bytesOf(fixed(1, "u8", "7"))).toThrow(/u8 cannot hold 7/)
    expect(() => bytesOf(fixed(4, "f32be", "NaN"))).toThrow(/"NaN", not a number/)
    expect(() => bytesOf(fixed(1, "bool", 1))).toThrow(/1, not true or false/)
    expect(() => bytesOf(fixed(4, "bytes", "89504e4", { size: 4 }))).toThrow(/hexadecimal/)
    expect(() => bytesOf(fixed(4, "bytes", "8950", { size: 4 }))).toThrow(/is 4 bytes/)
  })

  test("take only views that bind makes", () => {
    expect(() => check(new Struct(new Uint8Array(1)))).toThrow(TypeError)
  })
})

describe("what a basic type's set takes", () => {
  test("is what its get gives, whatever that is; or it cannot be set", () => {
    const get = (dv: DataView, at: number) => new Date(dv.getUint32(at) * 1000)
    const types = {
      time: {
        size: 4,
        get,
        set: (dv: DataView, at: number, value: Date) => dv.setUint32(at, value.getTime() / 1000),
      },
      /** Not a Date */
      seconds: {
        size: 4,
        get,
        set: (dv: DataView, at: number, value: number) => dv.setUint32(at, value),
      },
    }
    const Log = {
      type: "struct",
      size: 8,
      fields: { a: { at: 0, type: "time" }, b: { at: 4, type: "seconds" } },
    } as const
    const log = bind({ types: { Log } }, { types }).Log.alloc()
    expectTypeOf(log.a).toEqualTypeOf<Date>()
    log.a = new Date(5000)
    assign(log, { a: new Date(6000) })
    expect(log.a).toEqual(new Date(6000))
    // @ts-expect-error it is read-only
    const set = () => (log.b = new Date(5000))
    expect(set).toBeTypeOf("function")
  })

  test("one without a set is filled with bytes", () => {
    const tag = {
      size: 2,
      get: (dv: DataView, at: number) => dv.getUint16(at).toString(16),
    }
    const S = {
      type: "struct",
      size: 4,
      fields: {
        a: { at: 0, type: "tag", readonly: true },
        list: { at: 2, type: "array", of: "tag", stride: 2, length: 1 },
      },
    } as const
    const { S: Bound } = bind({ types: { S } }, { types: { tag } })
    const s = Bound.alloc({ a: new Uint8Array([0xab, 0xcd]) })
    expectTypeOf(s.a).toEqualTypeOf<string>()
    expect(s.a).toBe("abcd")
    // @ts-expect-error its items cannot be set
    expect(s.list.setItem).toBeUndefined()
  })
})

describe("the environment says which values are valid", () => {
  const S = { type: "struct", size: 1, fields: { a: { at: 0, type: "u8" } } } as const
  const R = {
    type: "struct",
    size: 1,
    fields: { a: { at: 0, type: "u8", readonly: true } },
  } as const
  const library = { types: { S, R } } as const

  test("the standard integers hold what they are given, or throw", () => {
    const bound = bind(library, standard)
    const s = bound.S.alloc()
    for (const value of [256, -1, 1.5, Number.NaN]) {
      expect(() => (s.a = value)).toThrow(RangeError)
      expect(() => bound.R.alloc({ a: value })).toThrow(`a: u8 cannot hold ${value}`)
    }
    s.a = 255
    expect(s.a).toBe(255)
    const limits = {
      i8: [-128, 127],
      u16le: [0, 65535],
      i16be: [-32768, 32767],
      u32le: [0, 2 ** 32 - 1],
      i32be: [-(2 ** 31), 2 ** 31 - 1],
      u64le: [0n, 2n ** 64n - 1n],
      i64be: [-(2n ** 63n), 2n ** 63n - 1n],
    } as const
    const dv = new DataView(new ArrayBuffer(8))
    for (const [name, [min, max]] of Object.entries(limits)) {
      const type = standard.types[name as keyof typeof limits] as {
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
  })

  test("text does not hold what reads as its end", () => {
    const { cstring, utf8 } = standard.types
    const dv = new DataView(new ArrayBuffer(4))
    expect(() => cstring.set(dv, 0, "a\0b", 4)).toThrow(/cstring cannot hold/)
    expect(() => utf8.set(dv, 0, "a\0", 4)).toThrow(/utf8 cannot hold/)
    utf8.set(dv, 0, "a\0b", 4)
    expect(utf8.get(dv, 0, 4)).toBe("a\0b")
  })

  test("another environment's wrap", () => {
    const u8 = {
      size: 1,
      get: (dv: DataView, at: number) => dv.getUint8(at),
      set: (dv: DataView, at: number, value: number) => dv.setUint8(at, value),
    }
    const bound = bind(library, { types: { u8 } })
    const s = bound.S.alloc()
    s.a = 300
    expect(s.a).toBe(44)
    expect(bound.R.alloc({ a: 300 }).a).toBe(44)
  })
})

describe("binding checks a library", () => {
  const fails = (types: object, error: RegExp, more: object = {}) => {
    const library = { types: { ...types }, ...more } as unknown as Library
    expect(() => bind(library, standard as never)).toThrow(error)
  }

  test("everything it uses is there", () => {
    fails(
      { S: { type: "struct", size: 3, fields: { a: { at: 0, type: "u24" } } } },
      /Neither the library nor the environment has a type u24/,
    )
    fails({ u8: { size: 1 } }, /u8 has no type/)
    const broken = { types: { u8: { size: 1 } } }
    const S = { type: "struct", size: 1, fields: { a: { at: 0, type: "u8" } } } as const
    // @ts-expect-error it cannot be read
    expect(() => bind({ types: { S } }, broken)).toThrow(/type u8 has no get function/)
    const { u8: _, ...types } = environment.types
    // @ts-expect-error u8 is missing
    expect(() => bind(packets, { ...environment, types })).toThrow(/has a type u8/)
    // @ts-expect-error a hook is missing
    expect(() => bind(packets, { types: environment.types, hooks: {} })).toThrow(
      /no hook name_text, which Name names/,
    )
  })

  test("a type of the library's hides one of the environment's", () => {
    const S = { type: "struct", size: 1, fields: { a: { at: 0, type: "u16le" } } } as const
    const own = { types: { u16le: { type: "u8", value: 7 }, S } } as const
    expect(toObject(bind(own, standard).S.view(new Uint8Array(1)))).toEqual({ a: 0 })
    // A basic type is the environment's to give
    const { u16le: _, ...others } = standard.types
    // @ts-expect-error u16le is missing
    expect(() => bind({ types: { S } }, { types: others })).toThrow(/has a type u16le/)
    // @ts-expect-error and not the library's
    expect(() => bind({ types: { u16le: { size: 2 }, S } }, standard)).toThrow(/u16le has no type/)
  })

  test("an environment extended with another has the types and hooks of both", () => {
    const S = {
      type: "struct",
      size: 1,
      onFinish: "both",
      fields: { a: { at: 0, type: "u8" } },
    } as const
    const text = {
      size: 1,
      get: (dv: DataView, at: number) => `${dv.getUint8(at)}`,
      set: (dv: DataView, at: number, value: string) => dv.setUint8(at, Number(value)),
    }
    const first = { types: standard.types, hooks: { both: () => ({ a: "1" }), one: () => 1 } }
    const all = extend(first, { types: { u8: text }, hooks: { both: () => ({ a: "2" }) } })
    expect(Object.keys(all.hooks)).toEqual(["both", "one"])
    // Of two with a name, it has the second
    const s = new (bind({ types: { S } }, all).S)(new Uint8Array([2]))
    expectTypeOf(s.a).toEqualTypeOf<string>()
    expect(s.a).toBe("2")
    expect(all.hooks.both()).toEqual({ a: "2" })
    // Neither need have both, and neither is changed
    expect(extend(standard, {})).toEqual({ ...standard, hooks: {} })
    expect(first.types.u8).toBe(standard.types.u8)
  })

  test("a misspelled type is a type error too, wherever it is", () => {
    const field = {
      types: { S: { type: "struct", size: 1, fields: { a: { at: 0, type: "u9" } } } },
    } as const
    // @ts-expect-error no type u9
    expect(() => bind(field, standard)).toThrow(/environment has a type u9/)
    const item = {
      types: {
        S: {
          type: "struct",
          size: 1,
          fields: { a: { at: 0, type: "array", of: { type: "u9", value: 1 }, length: 1 } },
        },
      },
    } as const
    // @ts-expect-error no type u9
    expect(() => bind(item, standard)).toThrow(/environment has a type u9/)
    const inCall = () =>
      bind(
        { types: { S: { type: "struct", size: 1, fields: { a: { at: 0, type: "S2" } } } } },
        // @ts-expect-error a library written in the call
        standard,
      )
    expect(inCall).toThrow(/environment has a type S2/)
  })

  test("sizes and positions are numbers", () => {
    const S = (fields: object, more: object = {}) => ({
      S: { type: "struct", size: 4, fields, ...more },
    })
    fails(S({ x: { ...n, at: "n" } }), /The offset of S\.x is "n", which is not a non-negative/)
    fails(S({ x: { ...n, at: -1 } }), /The offset of S\.x is -1, which is not a non-negative/)
    fails(S({ n, x: { at: 1, type: "bytes", size: "n" } }), /The size of S\.x is "n", which is/)
    fails(
      S({ x: { at: 0, type: "array", of: "u8", stride: 1, length: 0.5 } }),
      /The length of S\.x is 0\.5/,
    )
    fails(
      S({ x: { at: 0, type: "array", of: "u16le", length: 2, stride: 1 } }),
      /The stride of S\.x must be at least 2, not 1/,
    )
    fails(S({}, { size: -1 }), /The size of S is -1, which is not a non-negative/)
    fails(
      { Point: packets.types.Point, ...S({ p: { at: 0, type: "Point", readonly: true } }) },
      /S\.p is read-only, which only a value can be/,
    )
  })

  test("every struct has a name", () => {
    const inner = { type: "struct", size: 1, fields: { a: { at: 0, type: "u8" } } } as const
    const S = (field: object) => ({
      S: { type: "struct", size: 1, fields: { in: { at: 0, ...field } } },
    })
    const error = /is a struct without a name: declare it as a type of its own/
    fails(S(inner), error)
    fails(S({ type: "array", of: inner, length: 1 }), error)
    const written = {
      types: { S: { type: "struct", size: 1, fields: { in: { at: 0, ...inner } } } },
    } as const
    // @ts-expect-error a type error too
    expect(() => bind(written, standard)).toThrow(/S\.in is a struct without a name/)
    // An array needs none
    const pairs = {
      type: "array",
      of: { type: "array", of: "u8", stride: 1, length: 2 },
      length: 2,
      stride: 2,
    }
    expect(readFields({ pairs: { at: 0, ...pairs } }, [1, 2, 3, 4])).toEqual({
      pairs: [
        [1, 2],
        [3, 4],
      ],
    })
  })

  test("a type that contains itself is not supported yet", () => {
    const kids = { type: "array", of: "Node", length: 1 }
    fails(
      { Node: { type: "struct", size: 1, fields: { kids: { at: 0, ...kids } } } },
      /Node > Node/,
    )
    fails(
      {
        A: { type: "struct", size: 2, fields: { b: { at: 0, type: "B" } } },
        B: { type: "struct", size: 2, fields: { a: { at: 0, type: "A" } } },
      },
      /A > B > A/,
    )
  })

  test("every field has a place and a size, unless its struct has a hook to give them", () => {
    const S = (fields: object) => ({ S: { type: "struct", size: 4, fields } })
    const place = /S\.b does not say where it is: it needs an "at" or an onPlace hook/
    const size = /S\.b does not say its size: leave its "at" to a hook too/
    fails(S({ n, b: { type: "u8" } }), place)
    fails(S({ n, b: { at: 1, type: "bytes" } }), size)
    fails(S({ n, b: { at: 1, type: "Rest" } }), /a type Rest/)
    const Varies = { type: "struct", onLayout: "end", fields: {} }
    const library = { types: { Varies, ...S({ b: { at: 0, type: "Varies" } }) } }
    const types = standard.types
    const hooks = { end: () => ({ end: 1 }) }
    expect(() => bind(library as unknown as Library, { types, hooks } as never)).toThrow(
      /S\.b has no fixed size, so its struct needs an onSize hook/,
    )
    fails(S({ n, b: { at: 1, type: "u8", optional: true } }), /S\.b is optional, so its "at" is/)
    // JavaScript would put it first
    fails(S({ n, 1: { at: 2, type: "u8" } }), /The name of S\.1 is a number/)
    const unplaced = {
      types: { S: { type: "struct", size: 1, fields: { a: { type: "u8" } } } },
    } as const
    // @ts-expect-error it is a type error too
    expect(() => bind(unplaced, standard)).toThrow(/S\.a does not say where it is/)
  })

  test("a type takes only what its kind does", () => {
    const S = (a: object) => ({ S: { type: "struct", size: 4, fields: { a: { at: 0, ...a } } } })
    fails(S({ type: "u8", length: 2 }), /S\.a has length, which the type u8 does not take/)
    fails(S({ type: "array", of: "u8", lenght: 2 }), /has lenght, which the type array/)
    fails(S({ type: "u8", size: 1 }), /is given a size, but its type has one/)
    fails(S({}), /S\.a has no type/)
    fails(S({ type: { base: "u8", value: 1 } }), /S\.a has no type/)
    // only a field has a place
    fails({ A: { type: "u8", at: 0 } }, /A has at, which/)
    fails({ A: { type: "array", of: "u8", stride: 1, size: 4 } }, /A has size, which/)
    fails(S({ type: "bytes", value: "00" }), /S\.a has a value, so it needs a size/)
    fails({ A: { value: 1 } }, /A has no type/)
    fails({ A: { fields: {} } }, /A has no type/)
    fails({ struct: { type: "u8" } }, /it is a kind of type/)
    fails({ A: { type: "A" } }, /A > A/)
  })

  test("a type can be another one, with a size and a value of its own", () => {
    const library = {
      types: {
        Tag: { type: "utf8", size: 4 },
        Riff: { type: "Tag", value: "RIFF" },
        Point: { type: "struct", size: 1, fields: { x: { at: 0, type: "u8" } } },
        Place: { type: "Point" },
        Tags: { type: "array", of: "Tag", stride: 4, length: 2 },
        S: {
          type: "struct",
          size: 13,
          fields: {
            riff: { at: 0, type: "Riff" },
            tags: { at: 4, type: "Tags" },
            place: { at: 12, type: "Place" },
          },
        },
      },
    } as const
    // `standard` is all it needs: a type made of others takes nothing from the environment
    const { S, Place, Point } = bind(library, standard)
    expect(Place).toBe(Point)
    expectTypeOf(new Place(new Uint8Array(1)).x).toBeNumber()
    const s = S.alloc()
    s.tags.setItem(1, "abc")
    s.place.x = 7
    // @ts-expect-error a fixed value
    expect(() => (s.riff = "RIFX")).toThrow(TypeError)
    expectTypeOf(toObject(s)).toEqualTypeOf<{
      riff: string
      tags: string[]
      place: { x: number }
    }>()
    expect(toObject(s)).toEqual({ riff: "RIFF", tags: ["", "abc"], place: { x: 7 } })
  })

  test("so where they are does not depend on the order they are listed in", () => {
    const { b, g, r } = bmp.types.Bgr.fields
    const Bgr = { type: "struct", size: 3, fields: { r, g, b } } as const
    const library = { types: { Bgr } } as const
    const pixel = toObject(bind(library, standard).Bgr.view(new Uint8Array([1, 2, 3])))
    expect(pixel).toEqual({ b: 1, g: 2, r: 3 })
  })

  test("fields can overlap, and can have a gap between them", () => {
    const fields = {
      word: { at: 0, type: "u16le" },
      high: { at: 1, type: "u8" },
      later: { at: 3, type: "u8" },
    }
    expect(readFields(fields, [1, 2, 9, 3])).toEqual({ word: 0x201, high: 2, later: 3 })
  })
})
