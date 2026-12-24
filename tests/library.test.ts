/**
 * @file A draft of libraries (docs/design/combinators.md): a format as plain data, bound to an
 *   environment, and read through an interpretation, which says what a struct and an array become.
 *   The walk that finds where everything is is the same for every interpretation, so they must
 *   agree: the laws below say how.
 */
import {
  binary,
  decode,
  encode,
  Struct,
  structByteLength,
  structBytes,
  view,
  type Plain,
} from "#src/mod.ts"
import { bind } from "#src/library-bind.ts"
import type { Interpretation } from "#src/library-interpret.ts"
import { json, object, structView } from "#src/library-shapes.ts"
import { standard, standardTypes } from "#src/library-standard.ts"
import type { Library } from "#src/library.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

// ---- a packet with a bit of everything ----------------------------------------------------------

const packets = {
  types: {
    u8: { size: 1 },
    u16le: { size: 2 },
    u64le: { size: 8 },
    utf8: {},
    bytes: {},
    Magic: { base: "u16le", value: 21058 },
    Sum: { base: "u8", args: ["bytes"] },
    Version: { base: "u8" },
    Point: {
      fields: [
        { name: "x", type: "u8" },
        { name: "y", type: "u8" },
      ],
    },
    Name: {
      fields: [
        { name: "n", type: "u8", role: "static" },
        { name: "text", type: "utf8", size: { ref: "n" } },
      ],
    },
    Packet: {
      fields: [
        { name: "start", type: "Magic" },
        { name: "version", type: "Version" },
        {
          name: "info",
          type: {
            fields: [
              { name: "count", type: "u8", role: "static" },
              { name: "width", type: "u8", role: "static" },
            ],
          },
        },
        { name: "origin", type: "Point" },
        { name: "points", type: { array: "Point", length: { ref: "info.count" } } },
        {
          name: "tags",
          type: { array: "u16le", length: { calc: "twice", args: [{ ref: "info.width" }] } },
        },
        { name: "names", type: { array: "Name", length: { ref: "info.count" } } },
        { name: "id", type: "u64le" },
        { name: "sum", type: "Sum" },
        { name: "extra", type: "u8", optional: true },
      ],
    },
  },
  calcs: { twice: { args: ["number"] } },
} as const

const environment = {
  types: {
    ...standard.types,
    Sum: { value: (covered: Uint8Array) => covered.length },
    Version: { accepts: (v: number) => 1 <= v && v <= 3 },
  },
  calcs: { twice: (n: number) => n * 2 },
}

const packetBytes = new Uint8Array([
  0x42, 0x52, 2, 2, 1, 9, 8, 1, 2, 3, 4, 5, 0, 6, 0, 2, 0x48, 0x69, 3, 0x44, 0x61, 0x6e, 7, 0, 0, 0,
  0, 0, 0, 0, 99,
])
const packetValues = {
  start: 0x5242,
  version: 2,
  info: { count: 2, width: 1 },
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

// ---- IPv4 and BMP, as in tests/formats ----------------------------------------------------------

const ipv4 = {
  types: {
    ...standardTypes,
    Ipv4: {
      size: { ref: "total_length" },
      fields: [
        { name: "version_ihl", type: "u8", role: "static" },
        { name: "dscp_ecn", type: "u8" },
        { name: "total_length", type: "u16be", role: "static" },
        { name: "rest_of_header", type: "bytes", size: 16 },
        {
          name: "options",
          type: "bytes",
          size: { calc: "ihl_options", args: [{ ref: "version_ihl" }] },
        },
        { name: "payload", type: "bytes" },
      ],
    },
  },
  calcs: { ihl_options: { args: ["number"] } },
} as const
const ipv4Environment = {
  ...standard,
  calcs: { ihl_options: (version_ihl: number) => (version_ihl & 0xf) * 4 - 20 },
}
const ipv4Bytes = new Uint8Array(28)
ipv4Bytes.set([0x46, 0, 0, 28])
ipv4Bytes.set([9, 8, 7, 6, 1, 2, 3, 4], 20)

const bmp = {
  types: {
    ...standardTypes,
    Bgr: {
      fields: [
        { name: "b", type: "u8" },
        { name: "g", type: "u8" },
        { name: "r", type: "u8" },
      ],
    },
    Bitmap: {
      fields: [
        {
          name: "file",
          type: {
            fields: [
              { name: "magic", type: { base: "u16le", value: 0x4d42 } },
              { name: "file_size", type: "u32le" },
              { name: "reserved", type: "u32le" },
              { name: "pixel_offset", type: "u32le", role: "static" },
            ],
          },
        },
        {
          name: "info",
          type: {
            fields: [
              { name: "header_size", type: "u32le" },
              { name: "width", type: "i32le", role: "static" },
              { name: "height", type: "i32le", role: "static" },
              { name: "planes", type: { base: "u16le", value: 1 } },
              { name: "bits_per_pixel", type: "u16le", role: "static" },
              { name: "more", type: "bytes", size: 24 },
            ],
          },
        },
        {
          name: "rows",
          at: { ref: "file.pixel_offset" },
          type: {
            array: {
              fields: [{ name: "pixels", type: { array: "Bgr", length: { ref: "info.width" } } }],
            },
            length: { ref: "info.height" },
            stride: {
              calc: "row_stride",
              args: [{ ref: "info.width" }, { ref: "info.bits_per_pixel" }],
            },
          },
        },
      ],
    },
  },
  calcs: { row_stride: { args: ["number", "number"] } },
} as const
const bmpEnvironment = {
  ...standard,
  calcs: { row_stride: (w: number, bpp: number) => Math.floor((w * bpp + 31) / 32) * 4 },
}
const bmpBytes = new Uint8Array(54 + 24).map((_, i) => (54 <= i ? i - 54 : 0))
{
  const dv = new DataView(bmpBytes.buffer)
  dv.setUint16(0, 0x4d42, true)
  dv.setUint32(10, 54, true)
  dv.setInt32(18, 3, true)
  dv.setInt32(22, 2, true)
  dv.setUint16(28, 24, true)
}

const formats = [
  ["a packet", packets, environment, "Packet", packetBytes],
  ["IPv4", ipv4, ipv4Environment, "Ipv4", ipv4Bytes],
  ["BMP", bmp, bmpEnvironment, "Bitmap", bmpBytes],
] as const

/** A format read in one interpretation: `any`, since the tests go through formats of every type */
function read(
  [, library, env, name]: (typeof formats)[number],
  interpretation: Interpretation,
  bytes: Uint8Array,
): any {
  const readers = bind(library as Library, env as never, interpretation) as Record<
    string,
    { read(source: Uint8Array): unknown }
  >
  return readers[name]!.read(bytes)
}

// ---- laws ---------------------------------------------------------------------------------------

describe("the interpretations agree", () => {
  test.each(formats.map((f) => [f[0], f] as const))(
    "%s: copying a view out is reading an object",
    (_name, format) => {
      const bytes = format[4]
      expect(decode(read(format, structView, bytes) as Struct)).toEqual(read(format, object, bytes))
    },
  )

  test.each(formats.map((f) => [f[0], f] as const))(
    "%s: a json one looks the same as an object",
    (_name, format) => {
      const [, , , , bytes] = format
      const plain = read(format, object, bytes)
      const live = read(format, json, bytes)
      expect(live).toEqual(plain)
      expect(Object.keys(live)).toEqual(Object.keys(plain))
      const text = (x: unknown) =>
        JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))
      expect(text(live)).toBe(text(plain))
    },
  )

  test("a write through one is seen by the others", () => {
    const bytes = packetBytes.slice()
    const v = bind(packets, environment).Packet.read(bytes)
    const j = bind(packets, environment, json).Packet.read(bytes)
    j.points[0]!.x = 50
    j.tags[1] = 600
    v.points.item(1).y = 7
    expect(v.points.item(0).x).toBe(50)
    expect([...v.tags]).toEqual([5, 600])
    expect(j.points[1]).toEqual({ x: 3, y: 7 })
    const copy = decode(v)
    expectTypeOf(copy).toEqualTypeOf<Plain<typeof v>>()
    expectTypeOf(copy.points).toEqualTypeOf<{ x: number; y: number }[]>()
    expect(bind(packets, environment, object).Packet.read(bytes)).toEqual(copy)
  })

  test("mapping what a basic type reads as maps the result, and nothing else", () => {
    // Reading is a functor in the basic types: read with f after each is f applied to the result
    const double = (x: number) => x * 2
    const { u8, u16le } = standard.types
    const doubled = {
      ...environment,
      types: {
        ...environment.types,
        u16le: { ...u16le, read: (dv: DataView, at: number) => double(u16le.read(dv, at)) },
      },
    }
    expect(bind(packets, doubled, object).Packet.read(packetBytes)).toEqual({
      ...packetValues,
      start: double(packetValues.start),
      tags: packetValues.tags.map(double),
    })
    // and what is not a number can be read as one
    const named = {
      types: { u8: { ...u8, read: (dv: DataView, at: number) => `#${u8.read(dv, at)}` } },
    }
    const points = { types: { u8: { size: 1 }, Point: packets.types.Point } } as const
    const p = bind(points, named, object).Point.read(new Uint8Array([1, 2]))
    expect(p).toEqual({ x: "#1", y: "#2" })
    expectTypeOf(p).toEqualTypeOf<{ x: string; y: string }>()
  })
})

describe("an interpretation says only what a struct and an array become", () => {
  test("one of your own", () => {
    // How deep the structs and arrays go: no offsets, no sizes, and no types
    const depth: Interpretation = {
      struct: (members) => (frame) => 1 + Math.max(0, ...members.map((m) => levels(m.get(frame)))),
      array: (items) => (frame) =>
        1 +
        Math.max(
          0,
          ...Array.from({ length: items.count(frame) }, (_, i) => levels(items.get(frame, i))),
        ),
    }
    // Its own results are what it is given for structs and arrays; other members are values
    const levels = (value: unknown) => (typeof value === "number" && value < 10 ? value : 0)
    const nested = {
      types: {
        u16le: { size: 2 },
        Row: { fields: [{ name: "cells", type: { array: "u16le", length: 2 } }] },
        Table: { fields: [{ name: "rows", type: { array: "Row", length: 2 } }] },
      },
    } as const
    const bytes = new Uint8Array(8).fill(0xff)
    expect(bind(nested, standard, depth).Table.read(bytes)).toBe(4)
  })

  test("is asked about each type once, however often it is used", () => {
    let structs = 0
    const counting: Interpretation = {
      struct(members) {
        structs += 1
        return object.struct(members)
      },
      array: (items) => object.array(items),
    }
    const { Packet } = bind(packets, environment, counting)
    expect(structs).toBe(4) // Point, Name, Packet, and the struct written in place in it
    Packet.read(packetBytes)
    expect(structs).toBe(4)
  })
})

// ---- each interpretation ------------------------------------------------------------------------

describe("object", () => {
  test("gives plain values, typed from the library and the environment", () => {
    const packet = bind(packets, environment, object).Packet.read(packetBytes)
    expect(packet).toEqual(packetValues)
    expectTypeOf(packet).toEqualTypeOf<{
      start: number
      version: number
      info: { count: number; width: number }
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

describe("structView", () => {
  const { Packet } = bind(packets, environment)

  test("is a Struct: what takes one takes it", () => {
    const p = Packet.read(packetBytes)
    expect(p).toBeInstanceOf(Struct)
    expect(structByteLength(p)).toBe(packetBytes.length)
    expect(structBytes(p.points)).toEqual(new Uint8Array([1, 2, 3, 4]))
    const { Point } = bind(packets, environment)
    const point = Point.read(new Uint8Array(2))
    encode(point, { x: 3, y: 4 })
    expect([point.x, point.y]).toEqual([3, 4])
  })

  test("members that set the layout or have an expected value are read-only", () => {
    const p = Packet.read(packetBytes.slice())
    // @ts-expect-error static
    expect(() => (p.info.count = 3)).toThrow(TypeError)
    // @ts-expect-error a fixed value
    expect(() => (p.start = 3)).toThrow(TypeError)
    // @ts-expect-error a value the environment works out
    expect(() => (p.sum = 3)).toThrow(TypeError)
    // one that is only accepted or not can be set
    p.version = 3
    expect(p.version).toBe(3)
  })

  test("a field the layout reads keeps the value it had", () => {
    const bytes = packetBytes.slice()
    const p = Packet.read(bytes)
    bytes[3] = 1
    expect([p.info.count, p.points.length]).toEqual([2, 2])
  })

  test("array items are checked, and set only if they are values", () => {
    const p = Packet.read(packetBytes.slice())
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
    expect(decode(p)).toEqual(packetValues)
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
      Vector.read(bytes.subarray(0, 2)),
      Vector.readPrefix(bytes),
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

describe("json", () => {
  const { Packet } = bind(packets, environment, json)

  test("arrays are arrays", () => {
    const { points, tags, names } = Packet.read(packetBytes.slice())
    expect(Array.isArray(points)).toBe(true)
    expect(points.map((p) => p.x)).toEqual([1, 3])
    expect(names.at(-1)?.text).toBe("Dan")
    expect(tags.toSorted((a, b) => b - a)).toEqual([6, 5])
    tags.reverse() // in place, in the bytes
    expect(tags).toEqual([6, 5])
    const [, ...rest] = tags
    expect(rest).toEqual([5])
  })

  test("structs spread, and take Object.assign", () => {
    const p = Packet.read(packetBytes.slice())
    expect({ ...p.origin, x: 0 }).toEqual({ x: 0, y: 8 })
    Object.assign(p.origin, { x: 1, y: 2 })
    expect(p.origin).toEqual({ x: 1, y: 2 })
    expect("id" in p).toBe(true)
    expect("nope" in p).toBe(false)
  })

  test("what the bytes cannot do is a TypeError", () => {
    const p = Packet.read(packetBytes.slice())
    // @ts-expect-error read-only
    expect(() => (p.start = 1)).toThrow(TypeError)
    // @ts-expect-error a struct is changed through its members
    expect(() => (p.origin = { x: 1, y: 1 })).toThrow(TypeError)
    // @ts-expect-error not a member
    expect(() => (p.nope = 1)).toThrow(TypeError)
    expect(() => p.tags.push(1)).toThrow(TypeError)
    expect(() => (p.tags.length = 0)).toThrow(TypeError)
    // @ts-expect-error a member is always there
    expect(() => delete p.id).toThrow(TypeError)
    expect(() => Object.freeze(p)).toThrow(TypeError)
    expect(p.tags).toEqual([5, 6])
  })
})

// ---- where things are ---------------------------------------------------------------------------

/** Read a struct of these fields, over the basic types */
function readFields(fields: readonly object[], bytes: readonly number[], size?: unknown): unknown {
  const library = {
    types: { ...standardTypes, S: { fields, ...(size !== undefined && { size }) } },
  } as unknown as Library & { types: { S: { fields: [] } } }
  return bind(library, standard as never, object).S.read(new Uint8Array(bytes))
}

describe("the walk", () => {
  test("gives the values the combinators do for the same bytes", () => {
    const le = binary({ endian: "little" })
    const Bitmap = le.obj((d) => {
      const pixel_offset = d.static(d.u32)
      const width = d.static(d.i32)
      const height = d.static(d.i32)
      const bits_per_pixel = d.static(d.u16)
      const Bgr = le.struct({ b: le.u8, g: le.u8, r: le.u8 })
      return {
        params: { pixel_offset, width, height, bits_per_pixel },
        fields: {
          file: d.struct({
            magic: d.const(d.u16, 0x4d42),
            file_size: d.u32(),
            reserved: d.u32(),
            pixel_offset,
          }),
          info: d.struct({
            header_size: d.u32(),
            width,
            height,
            planes: d.const(d.u16, 1),
            bits_per_pixel,
            more: d.bytes({ length: 24 }),
          }),
          rows: d.abs(
            pixel_offset,
            d.array(d.struct({ pixels: d.array(Bgr, { length: width }) }), {
              length: height,
              byteStride: d.calc([width, bits_per_pixel], bmpEnvironment.calcs.row_stride),
            }),
          ),
        },
      }
    })
    expect(bind(bmp, bmpEnvironment, object).Bitmap.read(bmpBytes)).toEqual(
      decode(view(Bitmap, bmpBytes)),
    )
  })

  test("a library survives JSON", () => {
    const again = JSON.parse(JSON.stringify(packets)) as typeof packets
    expect(bind(again, environment, object).Packet.read(packetBytes)).toEqual(packetValues)
  })

  test("a source is filled, unless it is read by prefix; and may start anywhere in a buffer", () => {
    const { Packet } = bind(packets, environment, object)
    const longer = new Uint8Array([0, 0, 0, ...packetBytes, 5])
    expect(Packet.read(longer.subarray(3))).toEqual({ ...packetValues, extra: 5 })
    const evenLonger = new Uint8Array([...packetBytes, 5, 6])
    expect(() => Packet.read(evenLonger)).toThrow(/is 32 bytes, but it is given 33/)
    expect(Packet.readPrefix(evenLonger)).toEqual({ ...packetValues, extra: 5 })
  })

  test("any cut-off packet is a RangeError", () => {
    const { Packet } = bind(packets, environment, object)
    for (let n = 0; n < packetBytes.length; n++) {
      expect(() => Packet.read(packetBytes.subarray(0, n))).toThrow(RangeError)
    }
  })

  test("a member can be placed: at an offset, by where another is, or from the end", () => {
    const n = { name: "n", type: "u8", role: "static" }
    expect(
      readFields(
        [n, { name: "a", type: "u8", at: { ref: "n" } }, { name: "b", type: "u8" }],
        [2, 9, 3, 4],
      ),
    ).toEqual({ n: 2, a: 3, b: 4 })
    expect(
      readFields(
        [
          { name: "a", type: "u16le" },
          { name: "low", type: "u8", at: { offset: "a" } },
          { name: "c", type: "u8", at: { end: "a" } },
        ],
        [1, 2, 3],
      ),
    ).toEqual({ a: 0x201, low: 1, c: 3 })
  })

  test("a struct can give its own size, which a member that takes the rest fills", () => {
    const fields = [
      { name: "n", type: "u8", role: "static" },
      { name: "rest", type: { array: "u8" } },
    ]
    expect(readFields(fields, [3, 7, 8], { ref: "n" })).toEqual({ n: 3, rest: [7, 8] })
    expect(() => readFields(fields, [4, 7, 8], { ref: "n" })).toThrow(/needs 4 bytes/)
    expect(() => readFields(fields, [0], { ref: "n" })).toThrow(RangeError)
  })

  test("a place of a given size holds a struct that fills it", () => {
    const Pair = {
      fields: [
        { name: "a", type: "u8" },
        { name: "b", type: "u8", optional: true },
      ],
    }
    const fields = [
      { name: "n", type: "u8", role: "static" },
      { name: "pair", type: Pair, size: { ref: "n" } },
      { name: "z", type: "u8" },
    ]
    expect(readFields(fields, [1, 5, 9])).toEqual({ n: 1, pair: { a: 5 }, z: 9 })
    expect(readFields(fields, [2, 5, 6, 9])).toEqual({ n: 2, pair: { a: 5, b: 6 }, z: 9 })
    expect(() => readFields(fields, [3, 5, 6, 7, 9])).toThrow(/pair is 2 bytes, but its place is 3/)
  })

  test("an array of structs whose size a field outside them gives", () => {
    const row = { fields: [{ name: "cells", type: "bytes", size: { ref: "w" } }] }
    const fields = [
      { name: "w", type: "u8", role: "static" },
      { name: "rows", type: { array: row } },
    ]
    expect(readFields(fields, [2, 1, 2, 3, 4])).toEqual({
      w: 2,
      rows: [{ cells: new Uint8Array([1, 2]) }, { cells: new Uint8Array([3, 4]) }],
    })
    expect(() => readFields(fields, [2, 1, 2, 3])).toThrow(RangeError)
    // items of no bytes would never fill the space
    expect(() => readFields(fields, [0, 1])).toThrow(/takes no bytes/)
  })

  test("a count too large for the bytes is an error before anything is read", () => {
    const n = { name: "n", type: "u32le", role: "static" }
    const fields = [n, { name: "xs", type: { array: "u16le", length: { ref: "n" } } }]
    expect(() => readFields(fields, [255, 255, 255, 255])).toThrow(/needs 8589934590 bytes/)
  })
})

describe("binding checks a library", () => {
  const fails = (types: object, error: RegExp, more: object = {}) => {
    const library = { types: { ...standardTypes, ...types }, ...more } as unknown as Library
    expect(() => bind(library, standard as never, object)).toThrow(error)
  }

  test("everything it uses is declared, and given", () => {
    fails({ S: { fields: [{ name: "a", type: "u24" }] } }, /The library has no type u24/)
    fails({ angle: { size: 2 } }, /The environment has no basic type angle/)
    fails({ u8: { size: 2 } }, /u8 has 2 bytes in the library, but 1 bytes in the environment/)
    fails({ Odd: { base: "u8" } }, /Odd has a base and no value/)
    fails({}, /The environment has no calc f/, { calcs: { f: { args: [] } } })
    const { Sum: _, ...types } = environment.types
    // @ts-expect-error Sum is missing
    expect(() => bind(packets, { ...environment, types })).toThrow(/Sum/)
    // @ts-expect-error a calc is missing
    expect(() => bind(packets, { types: environment.types, calcs: {} })).toThrow(/twice/)
  })

  test("a misspelled type is a type error too, wherever it is", () => {
    const u8 = { size: 1 }
    const field = { types: { u8, S: { fields: [{ name: "a", type: "u9" }] } } } as const
    // @ts-expect-error no type u9
    expect(() => bind(field, standard)).toThrow(/no type u9/)
    const item = {
      types: {
        u8,
        S: { fields: [{ name: "a", type: { array: { base: "u9", value: 1 }, length: 1 } }] },
      },
    } as const
    // @ts-expect-error no type u9
    expect(() => bind(item, standard, object)).toThrow(/no type u9/)
    const inCall = () =>
      // @ts-expect-error a library written in the call
      bind({ types: { u8, S: { fields: [{ name: "a", type: "S2" }] } } }, standard)
    expect(inCall).toThrow(/no type S2/)
  })

  test("sizes and offsets read static fields placed before them", () => {
    const sized = (ref: string, role?: string) => ({
      S: {
        fields: [
          { name: "n", type: "u8", role },
          { name: "data", type: "bytes", size: { ref } },
          { name: "m", type: "u8", role: "static" },
        ],
      },
    })
    fails(sized("n"), /reads n, which is not a static field/)
    fails(sized("m", "static"), /reads m, which is not a field placed before it/)
    fails(sized("nope", "static"), /reads nope/)
    fails(
      { S: { fields: [{ name: "a", type: "u8", at: { end: "a" } }] } },
      /reads where a is, which is not placed before it/,
    )
  })

  test("a field of an item written in place has no one value to read", () => {
    const item = {
      fields: [
        { name: "n", type: "u8", role: "static" },
        { name: "text", type: "utf8", size: { ref: "items[].n" } },
      ],
    }
    fails(
      { S: { fields: [{ name: "items", type: { array: item } }] } },
      /give the item's type a name/,
    )
  })

  test("a type that contains itself is not supported yet", () => {
    const kids = { array: "Node", length: 1 }
    fails({ Node: { fields: [{ name: "kids", type: kids }] } }, /Node > Node/)
    fails(
      { A: { fields: [{ name: "b", type: "B" }] }, B: { fields: [{ name: "a", type: "A" }] } },
      /A > B > A/,
    )
  })

  test("nothing follows what takes the rest, and only optional members follow an optional one", () => {
    const u8 = (name: string, more: object = {}) => ({ name, type: "u8", ...more })
    fails({ S: { fields: [{ name: "a", type: "bytes" }, u8("b")] } }, /takes the rest/)
    fails({ S: { fields: [u8("a", { optional: true }), u8("b")] } }, /must be optional too/)
    fails({ S: { fields: [u8("a"), u8("a")] } }, /two fields named a/)
    fails({ S: { fields: [u8("a"), u8("b")], size: 1 } }, /need 2 bytes, but its size is 1/)
  })
})
