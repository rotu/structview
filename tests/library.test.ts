/**
 * @file A draft of libraries (docs/design/combinators.md): a format as plain data, bound to an
 *   environment, and read through an interpretation, which says what a struct and an array become.
 *   The walk that finds where everything is is the same for every interpretation, so they must
 *   agree: the laws below say how.
 */
import { decode, encode, Struct, structByteLength, structBytes, type Plain } from "#src/mod.ts"
import { bind } from "#src/library-bind.ts"
import type { Interpretation } from "#src/library-interpret.ts"
import { json, object, structView } from "#src/library-shapes.ts"
import { standard, standardTypes } from "#src/library-standard.ts"
import { check, update } from "#src/library-write.ts"
import type { Library } from "#src/library.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { bmp, bmpHooks } from "./formats/bmp.schema.ts"
import { ipv4, ipv4Hooks } from "./formats/ipv4.schema.ts"

// ---- a packet with a bit of everything ----------------------------------------------------------

const packets = {
  types: {
    u8: { size: 1 },
    u16le: { size: 2 },
    u64le: { size: 8 },
    utf8: {},
    bytes: {},
    Magic: { type: "u16le", value: 21058 },
    Point: {
      type: "struct",
      fields: {
        x: { at: 0, type: "u8" },
        y: { at: 1, type: "u8" },
      },
    },
    Name: {
      type: "struct",
      vars: ["$n"],
      fields: {
        n: { at: 0, type: "u8", value: "$n" },
        text: { at: 1, type: "utf8", size: "$n" },
      },
    },
    Packet: {
      type: "struct",
      vars: [
        "$count",
        "$width",
        "$names_size",
        "$space",
        "$tag_count",
        "$tags_at",
        "$names_at",
        "$id_at",
        "$sum_at",
        "$extra_at",
      ],
      onLayout: "packet_layout",
      onFinish: "packet_values",
      fields: {
        start: { at: 0, type: "Magic" },
        version: { at: 2, type: "u8" },
        info: {
          at: 3,
          type: "struct",
          fields: {
            count: { at: 0, type: "u8", value: "$count" },
            width: { at: 1, type: "u8", value: "$width" },
            names_size: { at: 2, type: "u8", value: "$names_size" },
          },
        },
        origin: { at: 6, type: "Point" },
        points: { at: 8, type: "array", of: "Point", length: "$count" },
        tags: { at: "$tags_at", type: "array", of: "u16le", length: "$tag_count" },
        names: {
          at: "$names_at",
          size: "$names_size",
          type: "array",
          of: "Name",
          length: "$count",
        },
        id: { at: "$id_at", type: "u64le" },
        sum: { at: "$sum_at", type: "u8", readonly: true },
        extra: { at: "$extra_at", type: "u8", optional: true },
      },
    },
  },
} as const

const environment = {
  types: {
    ...standard.types,
  },
  hooks: {
    /** Two tags for each unit of width, and each part after the one before */
    packet_layout({
      $count,
      $width,
      $names_size,
    }: {
      readonly $count: number
      readonly $width: number
      readonly $names_size: number
    }) {
      const $tag_count = $width * 2
      const $tags_at = 8 + 2 * $count
      const $names_at = $tags_at + 2 * $tag_count
      const $id_at = $names_at + $names_size
      return { $tag_count, $tags_at, $names_at, $id_at, $sum_at: $id_at + 8, $extra_at: $id_at + 9 }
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

const ipv4Environment = { ...standard, hooks: ipv4Hooks }
const ipv4Bytes = new Uint8Array(28)
ipv4Bytes.set([0x46, 0, 0, 28])
ipv4Bytes.set([9, 8, 7, 6, 1, 2, 3, 4], 20)

const bmpEnvironment = { ...standard, hooks: bmpHooks }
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
        u16le: {
          size: 2,
          read: (dv: DataView, at: number) => double(u16le.read(dv, at)),
          // What it writes reads back the same, and a fixed value is mapped as others are
          write: (dv: DataView, at: number, value: number) => u16le.write(dv, at, value / 2),
          parse: (value: unknown) => double(u16le.parse(value)),
        },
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
        Row: {
          type: "struct",
          fields: { cells: { at: 0, type: "array", of: "u16le", length: 2 } },
        },
        Table: { type: "struct", fields: { rows: { at: 0, type: "array", of: "Row", length: 2 } } },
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

  test("members that hold a var or have an expected value are read-only", () => {
    const p = Packet.read(packetBytes.slice())
    // @ts-expect-error it holds a var
    expect(() => (p.info.count = 3)).toThrow(TypeError)
    // @ts-expect-error a fixed value
    expect(() => (p.start = 3)).toThrow(TypeError)
    // @ts-expect-error read-only, since the environment works it out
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

/**
 * Read a struct of these fields, over the basic types. Its vars are those that its fields hold, its
 * space, and what `layout` gives.
 */
function readFields(
  fields: {
    readonly [name: string]: { readonly value?: unknown; readonly [more: string]: unknown }
  },
  bytes: readonly number[],
  { size, layout }: { size?: string; layout?: (vars: any) => { [name: string]: number } } = {},
): unknown {
  const held = Object.values(fields).flatMap(({ value }) =>
    typeof value === "string" && value.startsWith("$") ? [value] : [],
  )
  // Run it for the names alone
  const given = layout === undefined ? [] : Object.keys(layout({}))
  const S = {
    type: "struct",
    vars: ["$space", ...held, ...given],
    fields,
    ...(size !== undefined && { size }),
    ...(layout !== undefined && { onLayout: "layout" }),
  }
  const library = { types: { ...standardTypes, S } } as unknown as Library & {
    types: { S: { type: "struct"; fields: {} } }
  }
  const bound = bind(library, { ...standard, hooks: { layout } } as never, object)
  return (bound.S as { read(source: Uint8Array): unknown }).read(new Uint8Array(bytes))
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
    expectTypeOf(bitmap.rows.item(0).pixels.item(0).g).toBeNumber()
    expect(bitmap.rows.item(1).pixels.item(0).b).toBe(12)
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
    expect(() => Packet.read(evenLonger)).toThrow(/is 33 bytes, but it is given 34/)
    expect(Packet.readPrefix(evenLonger)).toEqual({ ...packetValues, extra: 5 })
  })

  test("any cut-off packet is a RangeError", () => {
    const { Packet } = bind(packets, environment, object)
    for (let n = 0; n < packetBytes.length; n++) {
      expect(() => Packet.read(packetBytes.subarray(0, n))).toThrow(RangeError)
    }
  })

  test("a member can be placed by a var: one that a field holds, or that the hook gives", () => {
    const n = { at: 0, type: "u8", value: "$n" }
    expect(readFields({ n, a: { at: "$n", type: "u8" } }, [2, 9, 3])).toEqual({ n: 2, a: 3 })
    // so a hook can align one
    const text = { at: 1, type: "utf8", size: "$n" }
    const word = { at: "$word_at", type: "u16le" }
    const layout = ({ $n }: { $n: number }) => ({ $word_at: Math.ceil((1 + $n) / 4) * 4 })
    expect(readFields({ n, text, word }, [2, 72, 105, 9, 1, 2], { layout })).toEqual({
      n: 2,
      text: "Hi",
      word: 0x201,
    })
  })

  test("members whose places depend on the bytes must not turn out to overlap", () => {
    const n = { at: 0, type: "u8", value: "$n" }
    const fields = { n, a: { at: "$n", type: "u16le" }, b: { at: 3, type: "u8" } }
    expect(readFields(fields, [1, 5, 0, 7])).toEqual({ n: 1, a: 5, b: 7 })
    expect(() => readFields(fields, [0, 5, 0, 7])).toThrow(
      /S\.a is at 0, which is in n, which ends/,
    )
    expect(() => readFields(fields, [2, 5, 0, 7])).toThrow(
      /S\.b is at 3, which is in a, which ends/,
    )
    // one with no bytes is in nothing
    const text = { at: 1, type: "utf8", size: "$n" }
    const z = { at: "$z_at", type: "u8" }
    const layout = () => ({ $z_at: 1 })
    expect(readFields({ n, text, z }, [0, 7], { layout })).toEqual({ n: 0, text: "", z: 7 })
    expect(() => readFields({ n, text, z }, [1, 7], { layout })).toThrow(RangeError)
  })

  test("a struct can give its own size, which a member that takes the rest fills", () => {
    const fields = {
      n: { at: 0, type: "u8", value: "$n" },
      rest: { at: 1, type: "array", of: "u8" },
    }
    const size = "$n"
    expect(readFields(fields, [3, 7, 8], { size })).toEqual({ n: 3, rest: [7, 8] })
    expect(() => readFields(fields, [4, 7, 8], { size })).toThrow(/needs 4 bytes/)
    expect(() => readFields(fields, [0], { size })).toThrow(RangeError)
  })

  test("a field can say where it ends, in place of its size", () => {
    const head = {
      from: { at: 0, type: "u8", value: "$from" },
      to: { at: 1, type: "u8", value: "$to" },
    }
    const some = { at: "$from", to: "$to", type: "array", of: "u8" }
    const fields = { ...head, some, rest: { at: "$to", type: "bytes" } }
    expect(readFields(fields, [2, 4, 7, 8, 9])).toEqual({
      from: 2,
      to: 4,
      some: [7, 8],
      rest: new Uint8Array([9]),
    })
    expect(() => readFields(fields, [4, 2, 7, 8, 9])).toThrow(
      /some ends at 2, before it starts, at 4/,
    )
    expect(() => readFields(fields, [2, 6, 7, 8, 9])).toThrow(/needs 4 bytes, but only 3/)
    // a fixed place gives a fixed size, so a fixed value's bytes are known
    const tag = { at: 0, to: 4, type: "utf8", value: "RIFF" }
    expect(readFields({ tag, z: { at: 4, type: "u8" } }, [82, 73, 70, 70, 5])).toEqual({
      tag: "RIFF",
      z: 5,
    })
    // and a struct written in place can fill one
    const inner = { a: { at: 0, type: "u8" }, more: { at: 1, type: "bytes" } }
    expect(
      readFields(
        { ...head, in: { at: 2, to: "$to", type: "struct", fields: inner } },
        [0, 4, 7, 8],
      ),
    ).toMatchObject({ in: { a: 7, more: new Uint8Array([8]) } })
    const fails = (field: object, error: RegExp) =>
      expect(() => readFields({ x: { at: 0, ...field } }, [])).toThrow(error)
    fails({ type: "utf8", to: 4, size: 4 }, /says both its size and where it ends/)
    fails({ type: "u8", to: 1 }, /says where it ends, but its type has a size/)
    fails({ type: "utf8", value: "RIFF", to: 2 }, /RIFF|too long/)
  })

  test("a place of a given size holds a struct that fills it", () => {
    const library = {
      types: {
        u8: { size: 1 },
        Pair: {
          type: "struct",
          vars: ["$space"],
          fields: {
            a: { at: 0, type: "u8" },
            b: { at: 1, type: "u8", optional: true },
          },
        },
        S: {
          type: "struct",
          vars: ["$z_at"],
          fields: {
            z_at: { at: 0, type: "u8", value: "$z_at" },
            pair: { at: 1, to: "$z_at", type: "Pair" },
            z: { at: "$z_at", type: "u8" },
          },
        },
      },
    } as const
    const { S } = bind(library, standard, object)
    const read = (...bytes: number[]) => S.read(new Uint8Array(bytes))
    expect(read(2, 5, 9)).toEqual({ z_at: 2, pair: { a: 5 }, z: 9 })
    expect(read(3, 5, 6, 9)).toEqual({ z_at: 3, pair: { a: 5, b: 6 }, z: 9 })
    expect(() => read(4, 5, 6, 7, 9)).toThrow(/pair is 2 bytes, but its place is 3/)
  })

  test("a struct written in place has the size it says, which can be more than its fields", () => {
    const fields = {
      pair: {
        at: 0,
        type: "struct",
        size: "$n",
        fields: { n: { at: 0, type: "u8", value: "$n" }, a: { at: 1, type: "u8" } },
      },
      z: { at: "$n", type: "u8" },
    }
    const library = {
      types: {
        ...standardTypes,
        S: { type: "struct", vars: ["$n"], fields },
      },
    } as unknown as Library & { types: { S: { type: "struct"; fields: {} } } }
    const { S } = bind(library, standard as never, object)
    const read = (...bytes: number[]) => S.read(new Uint8Array(bytes))
    expect(read(2, 5, 9)).toEqual({ pair: { n: 2, a: 5 }, z: 9 })
    expect(read(4, 5, 0, 0, 9)).toEqual({ pair: { n: 4, a: 5 }, z: 9 })
    expect(() => read(1, 5, 9)).toThrow(/pair.a needs 1 bytes, but only 0/)
  })

  test("an array of structs whose size a field outside them gives", () => {
    const row = { type: "struct", fields: { cells: { at: 0, type: "bytes", size: "$w" } } }
    const fields = {
      w: { at: 0, type: "u8", value: "$w" },
      rows: { at: 1, type: "array", of: row },
    }
    expect(readFields(fields, [2, 1, 2, 3, 4])).toEqual({
      w: 2,
      rows: [{ cells: new Uint8Array([1, 2]) }, { cells: new Uint8Array([3, 4]) }],
    })
    expect(() => readFields(fields, [2, 1, 2, 3])).toThrow(RangeError)
    // items of no bytes would never fill the space
    expect(() => readFields(fields, [0, 1])).toThrow(/takes no bytes/)
  })

  test("a count too large for the bytes is an error before anything is read", () => {
    const fields = {
      n: { at: 0, type: "u32le", value: "$n" },
      xs: { at: 4, type: "array", of: "u16le", length: "$n" },
    }
    expect(() => readFields(fields, [255, 255, 255, 255])).toThrow(/needs 8589934590 bytes/)
  })
})

// ---- hooks ----

describe("a hook", () => {
  const library = {
    types: {
      u8: { size: 1 },
      bytes: {},
      S: {
        type: "struct",
        vars: ["$n", "$half", "$space"],
        onLayout: "halve",
        fields: {
          head: { at: 0, type: "struct", fields: { n: { at: 0, type: "u8", value: "$n" } } },
          low: { at: 1, to: "$half", type: "bytes" },
          high: { at: "$half", to: "$n", type: "bytes" },
        },
      },
      Two: {
        type: "struct",
        fields: { a: { at: 0, type: "S", size: 5 }, b: { at: 5, type: "u8" } },
      },
    },
  } as const
  const { types } = standard

  test("gives the vars that no field holds, from those that have a value", () => {
    const { S, Two } = bind(library, {
      types,
      hooks: {
        halve(vars) {
          expectTypeOf(vars).toEqualTypeOf<{
            readonly $n: number
            readonly $space: number
            readonly $half?: number
          }>()
          expect(vars).toEqual({ $n: 5, $space: 5 })
          return { $half: Math.ceil(vars.$n / 2) }
        },
      },
    })
    const s = new S(new Uint8Array([5, 1, 2, 3, 4]))
    expect([s.low, s.high]).toEqual([new Uint8Array([1, 2]), new Uint8Array([3, 4])])
    expect(Object.keys(decode(s))).toEqual(["head", "low", "high"])
    const made = S.alloc({ $n: 5, $space: 5 })
    expect([made.head.n, made.low.length, made.high.length]).toEqual([5, 2, 2])
    // a member's space comes from its place
    const two = Two.alloc({ a: { $n: 5 } })
    expect([two.a.high.length, two.b]).toEqual([2, 0])
    // @ts-expect-error so it is not given
    expect(() => Two.alloc({ a: { $n: 5, $space: 5 } })).toThrow(/its place gives it/)
    // @ts-expect-error nor may what it needs be left out
    expect(() => S.alloc({ $space: 5 })).toThrow(/S needs \$n/)
    // @ts-expect-error the space too
    expect(() => S.alloc({ $n: 5 })).toThrow(/S needs \$space/)
  })

  test("must give what nothing else does, and only that", () => {
    const read = (given: unknown) =>
      bind(library, { types, hooks: { halve: () => given as { $half: number } } }).S.read(
        new Uint8Array([5, 1, 2, 3, 4]),
      )
    expect(() => read(undefined)).toThrow(/hook halve must give an object for S, not undefined/)
    expect(() => read({})).toThrow(/hook halve must give \$half of S, since nothing else does/)
    expect(() => read({ $half: "2" })).toThrow(/must give a number for \$half of S, not 2/)
    expect(() => read({ $half: -1 })).toThrow(/-1, which is not a non-negative integer/)
    expect(() => read({ $half: 1.5 })).toThrow(/1.5, which is not a non-negative/)
    expect(() => read({ $half: 1, $n: 4 })).toThrow(/gives \$n, which is not a var of S for it/)
    expect(() => read({ $half: 1, $space: 4 })).toThrow(/gives \$space, which is not a var of S/)
    // @ts-expect-error a misspelled one is a type error too
    expect(() => bind(library, { types, hooks: { halve: () => ({ $haf: 1 }) } })).not.toThrow()
  })

  test("can read the bytes, so it can go through parts that each give their size", () => {
    const Text = {
      type: "struct",
      vars: ["$n"],
      fields: {
        n: { at: 0, type: "u8", value: "$n" },
        text: { at: 1, type: "utf8", size: "$n" },
      },
    } as const
    const people = {
      types: {
        u8: { size: 1 },
        utf8: {},
        Text,
        Person: {
          type: "struct",
          vars: ["$city_at", "$email_at"],
          onLayout: "one_after_another",
          fields: {
            name: { at: 0, type: "Text" },
            city: { at: "$city_at", type: "Text" },
            email: { at: "$email_at", type: "Text" },
          },
        },
        Two: {
          type: "struct",
          fields: { people: { at: 0, type: "array", of: "Person", length: 2 } },
        },
      },
    } as const
    const { Person, Two } = bind(people, {
      types,
      hooks: {
        one_after_another(_vars, data) {
          expectTypeOf(data).toEqualTypeOf<DataView>()
          const $city_at = 1 + data.getUint8(0)
          return { $city_at, $email_at: $city_at + 1 + data.getUint8($city_at) }
        },
      },
    })
    const texts = ({ name, city, email }: InstanceType<typeof Person>) => [
      name.text,
      city.text,
      email.text,
    ]
    const bytes = new Uint8Array([2, 72, 105, 3, 68, 97, 110, 1, 33])
    expect(texts(new Person(bytes))).toEqual(["Hi", "Dan", "!"])
    for (let n = 0; n < bytes.length; n++) {
      expect(() => new Person(bytes.subarray(0, n))).toThrow(RangeError)
    }
    // Each is given bytes that start where it does
    const two = new Two(new Uint8Array([0, 1, 65, 0, ...bytes]))
    expect([...two.people].map(texts)).toEqual([
      ["", "A", ""],
      ["Hi", "Dan", "!"],
    ])

    // There are no bytes to read when one is made: what is placed first says where the next goes
    const sizes = (name: number, city: number, email: number) => ({
      name: { $n: name },
      city: { $n: city },
      email: { $n: email },
    })
    const person = Person.alloc(sizes(2, 3, 1))
    encode(person, decode(new Person(bytes)))
    expect(structBytes(person)).toEqual(bytes)
    const made = Two.alloc({ people: [sizes(200, 0, 255), sizes(0, 7, 1)] })
    expect(structByteLength(made)).toBe(3 + 455 + 3 + 8)
    expect(made.people.item(1).city.n).toBe(7)
    expect(() => Person.alloc(sizes(2, 300, 1))).toThrow(/cannot hold 300/)
    // @ts-expect-error each needs its size
    expect(() => Person.alloc({ name: { $n: 1 }, city: { $n: 1 } })).toThrow(/Text needs \$n/)
  })

  test("that reads the place it gives, or never finds what it looks for, is an error", () => {
    const seeking = {
      types: {
        u8: { size: 1 },
        S: {
          type: "struct",
          vars: ["$n", "$at"],
          onLayout: "seek",
          fields: {
            n: { at: 0, type: "u8", value: "$n" },
            in: { at: "$at", type: "Inner" },
          },
        },
        Inner: {
          type: "struct",
          vars: ["$m"],
          fields: { m: { at: 0, type: "u8", value: "$m" } },
        },
      },
    } as const
    const alloc = (seek: (data: DataView) => number) =>
      bind(seeking, {
        types,
        hooks: { seek: (_vars, data) => ({ $at: seek(data) }) },
      }).S.alloc({ $n: 1, in: { $m: 9 } })
    expect(alloc((data) => data.getUint8(0) + 1).in.m).toBe(9)
    expect(() => alloc((data) => (data.getUint8(1) === 0 ? 1 : 2))).toThrow(
      /The layout of S depends on itself/,
    )
    const endless = (data: DataView) => {
      let at = 1
      while (data.getUint8(at) !== 77) at += 1
      return at
    }
    expect(() => alloc(endless)).toThrow(RangeError)
  })

  test("cannot change what it is given", () => {
    const halve = (vars: { $n: number }) => {
      vars.$n = 2
      return { $half: 3 }
    }
    const s = new (bind(library, { types, hooks: { halve } }).S)(new Uint8Array([5, 1, 2, 3, 4]))
    expect([s.head.n, s.high.length]).toEqual([5, 2])
  })

  test("is named by the struct, and given by the environment", () => {
    // @ts-expect-error it is missing
    expect(() => bind(library, { types })).toThrow(/no hook halve, which S names/)
    const wrong = {
      halve: (vars: { readonly $nope: number }) => ({ $half: vars.$nope }),
    }
    // @ts-expect-error it reads a var there is not
    expect(() => bind(library, { types, hooks: wrong })).not.toThrow()
    const fails = (S: object, error: RegExp) => {
      const other = { types: { ...standardTypes, S: { type: "struct", ...S } } }
      const hooks = { halve: () => undefined }
      expect(() => bind(other as unknown as Library, { types, hooks } as never)).toThrow(error)
    }
    fails({ onLayout: "halve", fields: {} }, /names an onLayout hook, halve, but has no vars/)
    fails({ onFinish: "nope", fields: {} }, /no hook nope, which S names/)
    const inner = { at: 0, type: "struct", onFinish: "halve", fields: {} }
    fails({ fields: { in: inner } }, /S\.in names a hook, but it has no name/)
  })

  test("can be used by several structs", () => {
    const shared = {
      types: {
        u8: { size: 1 },
        A: { type: "struct", onFinish: "zero", fields: { n: { at: 0, type: "u8" } } },
        B: {
          type: "struct",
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
})

// ---- vars and the structs around them ----

describe("a var starts with its value in the struct around it", () => {
  const { types } = standard
  const u8 = { size: 1 }

  test("if both list it, and by itself its caller gives it", () => {
    const library = {
      types: {
        u8,
        Row: {
          type: "struct",
          vars: ["$width"],
          fields: { cells: { at: 0, type: "array", of: "u8", length: "$width" } },
        },
        Table: {
          type: "struct",
          vars: ["$width", "$height"],
          fields: {
            width: { at: 0, type: "u8", value: "$width" },
            height: { at: 1, type: "u8", value: "$height" },
            rows: { at: 2, type: "array", of: "Row", length: "$height" },
          },
        },
      },
    } as const
    const bytes = new Uint8Array([2, 2, 1, 2, 3, 4])
    const { Table, Row } = bind(library, standard)
    const table = { width: 2, height: 2, rows: [{ cells: [1, 2] }, { cells: [3, 4] }] }
    expect(decode(new Table(bytes))).toEqual(table)
    for (const shape of [object, json] as const) {
      expect(bind(library, standard, shape).Table.read(bytes)).toEqual(table)
    }
    // What a row takes from its table is not given again
    expect(structBytes(Table.alloc({ $width: 2, $height: 1 })).length).toBe(4)
    // @ts-expect-error the table takes no rows
    expect(() => Table.alloc({ $width: 2, $height: 1, rows: [{ $width: 1 }] })).toThrow(
      /Table does not take rows/,
    )

    const three = bytes.subarray(0, 3)
    expect([...new Row(three, { $width: 3 }).cells]).toEqual([2, 2, 1])
    expect([...Row.read(three, { $width: 3 }).cells]).toEqual([2, 2, 1])
    expect([...Row.readPrefix(bytes, { $width: 1 }).cells]).toEqual([2])
    expect(bind(library, standard, object).Row.read(three, { $width: 3 })).toEqual({
      cells: [2, 2, 1],
    })
    expect(Row.alloc({ $width: 3 }).cells.length).toBe(3)
    class Sum extends Row {
      get sum(): number {
        return [...this.cells].reduce((a, b) => a + b, 0)
      }
    }
    expect([new Sum(three, { $width: 3 }).sum, Sum.alloc({ $width: 3 }).sum]).toEqual([5, 0])
    // @ts-expect-error it needs it
    expect(() => new Row(three)).toThrow(/Row needs \$width/)
    // @ts-expect-error and nothing else
    expect(() => new Row(three, { $width: 3, $height: 1 })).toThrow(/Row does not take \$height/)
    // @ts-expect-error a table has its own
    expect(() => new Table(bytes, { $width: 2 })).toThrow(/Table does not take \$width/)
    // @ts-expect-error a number
    expect(() => new Row(three, { $width: "3" })).toThrow(/given 3 as \$width, not a number/)
  })

  test("and its own field or hook replaces that, only for itself and what is in it", () => {
    const Leaf = {
      type: "struct",
      vars: ["$n"],
      fields: { data: { at: 0, type: "array", of: "u8", length: "$n" } },
    } as const
    const library = {
      types: {
        u8,
        Leaf,
        Field: {
          type: "struct",
          vars: ["$n"],
          fields: { n: { at: 0, type: "u8", value: "$n" }, leaf: { at: 1, type: "Leaf" } },
        },
        Hook: {
          type: "struct",
          vars: ["$n"],
          onLayout: "one_less",
          fields: { leaf: { at: 0, type: "Leaf" } },
        },
        S: {
          type: "struct",
          vars: ["$n"],
          fields: {
            n: { at: 0, type: "u8", value: "$n" },
            field: { at: 1, type: "Field", size: 2 },
            hook: { at: 3, type: "Hook", size: 2 },
            leaf: { at: 5, type: "Leaf" },
          },
        },
      },
    } as const
    const hooks = {
      one_less: ({ $n = 2 }: { readonly $n?: number }): { $n: number } => ({ $n: $n - 1 }),
    }
    const { S, Hook } = bind(library, { types, hooks })
    const s = new S(new Uint8Array([3, 1, 10, 20, 21, 30, 31, 32]))
    expect(decode(s)).toEqual({
      n: 3,
      field: { n: 1, leaf: { data: [10] } },
      hook: { leaf: { data: [20, 21] } },
      leaf: { data: [30, 31, 32] },
    })
    // With a hook, a struct may do without
    expect(new Hook(new Uint8Array([7])).leaf.data.length).toBe(1)
    expect(new Hook(new Uint8Array([7, 8]), { $n: 3 }).leaf.data.length).toBe(2)
    // A field's is not what the struct around it has: leaving it out would hide a mistake
    expect(decode(S.alloc({ $n: 3, field: { $n: 1 } })).field.n).toBe(1)
    // @ts-expect-error a type error too
    expect(() => S.alloc({ $n: 3 })).toThrow(/Field needs \$n/)
    // @ts-expect-error a leaf takes it from the struct
    expect(() => S.alloc({ $n: 3, field: { $n: 1, leaf: { $n: 1 } } })).toThrow(
      /does not take leaf|takes from what it is in/,
    )
  })

  test("so each struct in between lists it", () => {
    const Leaf = {
      type: "struct",
      vars: ["$n"],
      fields: { data: { at: 0, type: "bytes", size: "$n" } },
    }
    const n = { at: 0, type: "u8", value: "$n" }
    const fails = (more: object, error: RegExp) => {
      const library = { types: { ...standardTypes, Leaf, ...more } } as unknown as Library
      expect(() => bind(library, standard as never, object)).toThrow(error)
    }
    fails(
      { S: { type: "struct", fields: { leaf: { at: 0, type: "Leaf" } } } },
      /S\.leaf is a Leaf, which needs \$n, so S must list that in its vars too/,
    )
    const Middle = { type: "struct", fields: { leaf: { at: 0, type: "Leaf" } } }
    const S = { type: "struct", vars: ["$n"], fields: { n, middle: { at: 1, type: "Middle" } } }
    fails({ Middle, S }, /Middle\.leaf is a Leaf, which needs \$n, so Middle must list/)
    fails({ All: { type: "array", of: "Leaf" } }, /an array with a name has no vars/)
    // another name for one is not a use of it
    const again = { ...standardTypes, Leaf, Again: { type: "Leaf" } } as unknown as Library["types"]
    expect(() => bind({ types: again }, standard as never)).not.toThrow()
  })
})

// ---- writing ------------------------------------------------------------------------------------

describe("alloc", () => {
  const { Packet } = bind(packets, environment)
  const params = {
    $count: 2,
    $width: 1,
    $names_size: 7,
    $space: 32,
    names: [{ $n: 2 }, { $n: 3 }],
  }

  test("makes a struct from the vars that its fields hold, and the caller fills in the rest", () => {
    const p = Packet.alloc(params)
    expect(p).toBeInstanceOf(Packet)
    expect(structByteLength(p)).toBe(32)
    // Those and the fixed value are written, and nothing else
    expect(decode(p)).toMatchObject({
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
    encode(p, { ...packetValues, sum: undefined } as never)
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
    // What the hook gives can come from a struct around it, so it may be given
    expectTypeOf<Pick<Params, "$count" | "$width" | "$space" | "names">>().toEqualTypeOf<{
      readonly $count: number
      readonly $width: number
      readonly $space: number
      readonly names: readonly { readonly $n: number }[]
    }>()
    expectTypeOf<Params["$tags_at"]>().toEqualTypeOf<number | undefined>()
    const { Point, Name } = bind(packets, environment)
    expect(structByteLength(Point.alloc())).toBe(2)
    expectTypeOf(Name.alloc({ $n: 1 }).text).toBeString()
    // @ts-expect-error a param is missing
    expect(() => Name.alloc({})).toThrow(/Name needs \$n/)
    // @ts-expect-error it takes none
    expect(() => Name.alloc()).toThrow(/Name needs \$n/)
    // @ts-expect-error not a param: other fields are set on the view
    expect(() => Name.alloc({ $n: 1, text: "a" })).toThrow(/Name does not take text/)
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

  test("what does not fit is an error", () => {
    expect(() => Packet.alloc({ ...params, $space: 40 })).toThrow(
      /is 33 bytes, but its \$space is 40/,
    )
    expect(() => Packet.alloc({ ...params, $space: 20 })).toThrow(RangeError)
    expect(() => Packet.alloc({ ...params, $space: -1 })).toThrow(/not a non-negative integer/)
    expect(() => Packet.alloc({ ...params, names: [{ $n: 2 }] })).toThrow(
      /names has 2 items|Name needs \$n/,
    )
    // more than its field can hold
    const { Name } = bind(packets, environment)
    expect(() => Name.alloc({ $n: 300 })).toThrow(/n cannot hold 300/)
    expect(() => Name.alloc({ $n: 1.5 })).toThrow(RangeError)
  })

  test("IPv4 and BMP", () => {
    const { Ipv4 } = bind(ipv4, ipv4Environment)
    const packet = Ipv4.alloc({ $version_ihl: 0x46, $total_length: 28 })
    expect([packet.options.length, packet.payload.length]).toEqual([4, 4])
    packet.options.set([9, 8, 7, 6])
    packet.payload.set([1, 2, 3, 4])
    expect(structBytes(packet)).toEqual(ipv4Bytes)
    expect(() => Ipv4.alloc({ $version_ihl: 0x46, $total_length: 20 })).toThrow(RangeError)

    const { Bitmap } = bind(bmp, bmpEnvironment)
    const image = Bitmap.alloc({ $pixel_offset: 54, $width: 3, $height: 2 })
    expect([image.file.magic, image.info.planes]).toEqual([0x4d42, 1])
    encode(image, decode(new Bitmap(bmpBytes)) as never)
    // the padding of a row is not in any field
    expect(decode(image)).toEqual(decode(new Bitmap(bmpBytes)))
    expect(check(image)).toEqual([])
  })
})

describe("check and update", () => {
  const { types } = standard
  const u8 = { size: 1 }
  const sum = (covered: Uint8Array) => covered.reduce((a, b) => (a + b) & 0xff, 0)

  test("list what does not hold by path, in items and nested structs too", () => {
    const library = {
      types: {
        u8,
        Item: {
          type: "struct",
          onFinish: "item",
          fields: {
            tag: { at: 0, type: "u8", value: 7 },
            even: { at: 1, type: "u8" },
          },
        },
        S: {
          type: "struct",
          onFinish: "sum",
          fields: {
            items: { at: 0, type: "array", of: "Item", length: 2 },
            zeros: { at: 4, type: "array", of: { type: "u8", value: 0 }, length: 2 },
            in: { at: 6, type: "struct", fields: { tag: { at: 0, type: "u8", value: 9 } } },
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
    // and reading them is no error
    expect(s.items.item(1).tag).toBe(6)
    update(s)
    // It writes what it knows. Nothing says which even number it should be.
    expect(structBytes(s)).toEqual(new Uint8Array([7, 2, 7, 3, 0, 0, 9, 28]))
    expect(check(s)).toEqual(["items.1.even"])
    expect(check(s.items.item(1))).toEqual(["even"])
    // The fields of a struct written in place can depend on what is around it
    expect(() => check(s.in)).toThrow(/in is a part of a struct/)
    expect(structBytes(S.alloc())).toEqual(new Uint8Array([7, 0, 7, 0, 0, 0, 9, 0]))
  })

  test("what a hook gives can depend on something else it gives", () => {
    const library = {
      types: {
        u8,
        Inner: {
          type: "struct",
          onFinish: "inner",
          fields: { a: { at: 0, type: "u8" }, sum: { at: 1, type: "u8" } },
        },
        S: {
          type: "struct",
          onFinish: "outer",
          fields: {
            all: { at: 0, type: "u8" },
            of_n: { at: 1, type: "u8" },
            more: { at: 2, type: "struct", fields: { n: { at: 0, type: "u8" } } },
            m: { at: 3, type: "u8" },
            inner: { at: 4, type: "Inner" },
          },
        },
      },
    } as const
    const { S } = bind(library, {
      types,
      hooks: {
        inner: ({ a }) => ({ sum: a }),
        // `all` is of what `of_n` gives, which is of what `more.n` does
        outer: ({ m, more }, bytes) => ({
          all: sum(bytes.subarray(1)),
          of_n: more.n * 2,
          more: { n: m * 2 },
        }),
      },
    })
    const s = S.alloc()
    s.m = 3
    s.inner.a = 1
    update(s)
    expect(structBytes(s)).toEqual(new Uint8Array([12 + 6 + 3 + 1 + 1, 12, 6, 3, 1, 1]))
    expect(check(s)).toEqual([])
    s.more.n = 1
    expect(check(s)).toEqual(["all", "of_n", "more.n"])
  })

  test("a value that depends on itself is an error", () => {
    const S = {
      type: "struct",
      onFinish: "sum",
      fields: { sum: { at: 0, type: "u8" }, a: { at: 1, type: "u8" } },
    } as const
    const hooks = { sum: (_view: object, bytes: Uint8Array) => ({ sum: sum(bytes) }) }
    const view = new (bind({ types: { u8, S } }, { types, hooks }).S)(new Uint8Array([0, 1]))
    expect(() => update(view)).toThrow(/hook sum gives another value for sum each time/)
  })

  test("a field that the layout reads is checked, but not written", () => {
    const S = {
      type: "struct",
      vars: ["$n"],
      onFinish: "four",
      fields: {
        n: { at: 0, type: "u8", value: "$n" },
        data: { at: 1, type: "utf8", size: "$n" },
      },
    } as const
    const library = { types: { u8, utf8: {}, S } } as const
    const s = bind(library, { types, hooks: { four: () => ({ n: 4 }) } }).S.alloc({ $n: 2 })
    expect(check(update(s))).toEqual(["n"])
    expect([s.n, s.data.length]).toEqual([2, 0])
  })

  test("a hook gives values of the struct's own fields", () => {
    const Inner = { type: "struct", fields: { a: { at: 0, type: "u8" } } } as const
    const S = {
      type: "struct",
      onFinish: "give",
      fields: {
        a: { at: 0, type: "u8" },
        inner: { at: 1, type: "Inner" },
        list: { at: 2, type: "array", of: "u8", length: 1 },
      },
    } as const
    const checked = (given: unknown) => {
      const { S: Bound } = bind({ types: { u8, Inner, S } } as const, {
        types,
        hooks: { give: () => given as { a: number } },
      })
      return () => check(new Bound(new Uint8Array(3)))
    }
    expect(checked({ a: 0 })()).toEqual([])
    expect(checked({})()).toEqual([])
    expect(checked(undefined)).toThrow(/hook give must give an object for S, not undefined/)
    expect(checked({ b: 0 })).toThrow(/hook give gives b, which is not a value in S/)
    // a struct with a name says what is in it itself
    expect(checked({ inner: { a: 0 } })).toThrow(/gives inner, which is not a value/)
    expect(checked({ list: [0] })).toThrow(/gives list, which is not a value/)
    const wrong = { give: () => ({ inner: { a: 0 } }) }
    // @ts-expect-error a type error too
    expect(() => bind({ types: { u8, Inner, S } } as const, { types, hooks: wrong })).not.toThrow()
  })

  test("fixed values are written as JSON can", () => {
    const fixed = (base: string, value: unknown, more: object = {}) => ({
      types: {
        ...standardTypes,
        S: { type: "struct", fields: { a: { at: 0, type: base, value, ...more } } },
      },
    })
    const bytesOf = (library: object) => {
      const { S } = bind(
        library as { types: { S: { type: "struct"; fields: {} } } },
        standard as never,
      )
      return [...structBytes((S as unknown as { alloc(): Struct }).alloc())]
    }
    expect(bytesOf(fixed("bytes", "89504e47", { size: 4 }))).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(bytesOf(fixed("utf8", "RIFF", { size: 4 }))).toEqual([0x52, 0x49, 0x46, 0x46])
    // One `$` is for a var
    expect(bytesOf(fixed("utf8", "$$x", { size: 2 }))).toEqual([0x24, 0x78])
    expect(bytesOf(fixed("u64le", "18446744073709551615"))).toEqual(Array(8).fill(255))
    expect(bytesOf(fixed("i64le", -2))).toEqual([254, ...Array<number>(7).fill(255)])
    expect(bytesOf(fixed("f32be", 0.1))).toEqual([0x3d, 0xcc, 0xcc, 0xcd])
    expect(bytesOf(fixed("f32be", "-Infinity"))).toEqual([0xff, 0x80, 0, 0])
    expect(bytesOf(fixed("bool", true))).toEqual([1])
    // What the type cannot hold, or is not in that form, is an error when it is bound
    expect(() => bytesOf(fixed("u8", 300))).toThrow(/cannot hold 300/)
    expect(() => bytesOf(fixed("i8", 200))).toThrow(/cannot hold 200/)
    expect(() => bytesOf(fixed("u64le", "18446744073709551616"))).toThrow(/cannot hold/)
    expect(() => bytesOf(fixed("u8", "7"))).toThrow(/"7", not an integer/)
    expect(() => bytesOf(fixed("bytes", "89504e4", { size: 4 }))).toThrow(/hexadecimal/)
    expect(() => bytesOf(fixed("bytes", "8950", { size: 4 }))).toThrow(/is 4 bytes/)
  })

  test("take only views that bind makes", () => {
    expect(() => check(new Struct(new Uint8Array(1)))).toThrow(TypeError)
  })
})

describe("binding checks a library", () => {
  const fails = (types: object, error: RegExp, more: object = {}) => {
    const library = { types: { ...standardTypes, ...types }, ...more } as unknown as Library
    expect(() => bind(library, standard as never, object)).toThrow(error)
  }

  test("everything it uses is declared, and given", () => {
    fails(
      { S: { type: "struct", fields: { a: { at: 0, type: "u24" } } } },
      /The library has no type u24/,
    )
    fails({ angle: { size: 2 } }, /The environment has no basic type angle/)
    fails({ u8: { size: 2 } }, /u8 has 2 bytes in the library, but 1 bytes in the environment/)
    const { u8: _, ...types } = environment.types
    // @ts-expect-error u8 is missing
    expect(() => bind(packets, { ...environment, types })).toThrow(/no basic type u8/)
    // @ts-expect-error a hook is missing
    expect(() => bind(packets, { types: environment.types, hooks: {} })).toThrow(
      /no hook packet_layout, which Packet names/,
    )
  })

  test("a misspelled type is a type error too, wherever it is", () => {
    const u8 = { size: 1 }
    const field = {
      types: { u8, S: { type: "struct", fields: { a: { at: 0, type: "u9" } } } },
    } as const
    // @ts-expect-error no type u9
    expect(() => bind(field, standard)).toThrow(/no type u9/)
    const item = {
      types: {
        u8,
        S: {
          type: "struct",
          fields: { a: { at: 0, type: "array", of: { type: "u9", value: 1 }, length: 1 } },
        },
      },
    } as const
    // @ts-expect-error no type u9
    expect(() => bind(item, standard, object)).toThrow(/no type u9/)
    const inCall = () =>
      // @ts-expect-error a library written in the call
      bind({ types: { u8, S: { type: "struct", fields: { a: { at: 0, type: "S2" } } } } }, standard)
    expect(inCall).toThrow(/no type S2/)
  })

  test("sizes and positions are numbers or the vars that a struct lists", () => {
    const n = { at: 0, type: "u8", value: "$n" }
    const S = (fields: object, vars?: unknown) => ({ S: { type: "struct", fields, vars } })
    const data = (size: unknown) => ({ at: 1, type: "bytes", size })
    fails(S({ data: data("$n") }), /data reads \$n, which is not one of the vars of S/)
    fails(S({ n, data: data("n") }, ["$n"]), /data reads n, which is not one of the vars of S/)
    fails(
      S({ n, data: data({ end: "n" }) }, ["$n"]),
      /is {"end":"n"}, not a number or the name of a var/,
    )
    fails(S({ n }, ["$n", "$n"]), /two vars named \$n/)
    for (const name of ["n", "$", "$a.b", { space: "$n" }]) {
      fails(S({ n }, [name]), /which is not a name that starts with \$/)
    }
    const misspelled = {
      types: { u8: { size: 1 }, S: { type: "struct", vars: ["n"], fields: {} } },
    } as const
    // @ts-expect-error a type error too
    expect(() => bind(misspelled, standard)).toThrow(/starts with \$/)
  })

  test("a var is held by one field, in a fixed place", () => {
    const n = { at: 0, type: "u8", value: "$n" }
    const failsWith = (fields: object, error: RegExp) =>
      fails({ S: { type: "struct", fields, vars: ["$n", "$space"] } }, error)
    fails({ S: { type: "struct", fields: { n } } }, /S\.n holds \$n, which is not one of the vars/)
    failsWith({ n, m: { ...n, at: 1 } }, /S\.m holds \$n, but n does already/)
    failsWith({ n: { ...n, value: "$space" } }, /holds \$space, which a struct's place gives/)
    failsWith({ n: { ...n, optional: true } }, /S\.n holds \$n, but where it is depends on/)
    failsWith({ n: { ...n, type: "utf8" } }, /depends on the bytes/)
    failsWith({ n: { ...n, at: "$space" } }, /depends on the bytes/)
    // in a struct written in place too, but not in an item, which has one for each
    const part = { at: 0, type: "struct", fields: { n } }
    failsWith({ in: part, n: { ...n, at: 1 } }, /S\.n holds \$n, but in\.n does already/)
    failsWith({ in: { ...part, at: "$space" } }, /S\.in\.n holds \$n, but where it is/)
    const items = { type: "struct", fields: { n } }
    failsWith({ all: { at: 0, type: "array", of: items } }, /each would have one/)
    failsWith(
      { all: { at: 0, type: "array", of: { type: "u8", value: "$n" } } },
      /only a field can/,
    )
    fails({ N: { type: "u8", value: "$n" } }, /N holds \$n, which only a field can/)
    const inner = { ...part, vars: ["$n"] }
    fails({ S: { type: "struct", fields: { in: inner } } }, /S\.in lists vars, but it has no name/)
    const all = { at: 0, type: "array", of: { ...items, vars: ["$n"] } }
    fails({ S: { type: "struct", fields: { all } } }, /S\.all\[\] lists vars, .* give it one/)
    const plain = { at: 0, type: "struct", readonly: true, fields: {} }
    fails({ S: { type: "struct", fields: { plain } } }, /only a value can/)
  })

  test("a struct whose layout depends on its space lists it", () => {
    fails(
      { S: { type: "struct", fields: { all: { at: 0, type: "bytes" } } } },
      /its vars must list "\$space"/,
    )
    fails(
      { S: { type: "struct", fields: { a: { at: 0, type: "u8", optional: true } } } },
      /depends on the space/,
    )
    // so does one that holds such a struct
    const Rest = { type: "struct", fields: { all: { at: 0, type: "bytes" } }, vars: ["$space"] }
    fails(
      { Rest, S: { type: "struct", fields: { rest: { at: 0, type: "Rest" } } } },
      /The layout of S depends/,
    )
    // but not one that gives it its size
    const sized = { type: "struct", fields: { rest: { at: 0, type: "Rest", size: 4 } } }
    expect(() =>
      bind({ types: { bytes: {}, Rest, S: sized } } as unknown as Library, standard as never),
    ).not.toThrow()
  })

  test("a type that contains itself is not supported yet", () => {
    const kids = { type: "array", of: "Node", length: 1 }
    fails({ Node: { type: "struct", fields: { kids: { at: 0, ...kids } } } }, /Node > Node/)
    fails(
      {
        A: { type: "struct", fields: { b: { at: 0, type: "B" } } },
        B: { type: "struct", fields: { a: { at: 0, type: "A" } } },
      },
      /A > B > A/,
    )
  })

  test("a struct's size must hold its members", () => {
    const a = { at: 0, type: "u8" }
    fails(
      { S: { type: "struct", fields: { a, b: { at: 1, type: "u8" } }, size: 1 } },
      /need 2 bytes, but its size/,
    )
  })

  test("every field says where it starts", () => {
    const a = { at: 0, type: "u16le" }
    const S = (fields: object, vars?: string[]) => ({ S: { type: "struct", fields, vars } })
    fails(S({ a: { type: "u8" } }), /S\.a does not say where it starts.* "at": 0$/)
    fails(S({ a, b: { type: "u8" } }), /S\.b does not say .* Right after a is "at": 2$/)
    const n = { at: 0, type: "u8", value: "$n" }
    const text = { at: 1, type: "utf8", size: "$n" }
    fails(S({ n, text, b: { type: "u8" } }, ["$n"]), /S\.b .* a var, which the onLayout hook/)
    const inner = { type: "struct", fields: { a, b: { type: "u8" } } }
    fails(S({ in: { at: 0, ...inner } }), /S\.in\.b does not say/)
    fails(S({ all: { at: 0, type: "array", of: inner } }), /S\.all\[\]\.b does not say/)
    // JavaScript would put it first
    fails(S({ a, 1: { at: 2, type: "u8" } }), /a field named 1, a number/)
    const library = {
      types: { u8: { size: 1 }, S: { type: "struct", fields: { a: { type: "u8" } } } },
    } as const
    // @ts-expect-error it is a type error too
    expect(() => bind(library, standard)).toThrow(/does not say where/)
  })

  test("a type takes only what its kind does", () => {
    const S = (a: object) => ({ S: { type: "struct", fields: { a: { at: 0, ...a } } } })
    fails(S({ type: "u8", length: 2 }), /S\.a has length, which the type u8 does not take/)
    fails(S({ type: "array", of: "u8", lenght: 2 }), /has lenght, which the type array/)
    fails(S({ type: "u8", size: 1 }), /is given a size, but its type has one/)
    fails(S({}), /S\.a has no type/)
    fails(S({ type: { base: "u8", value: 1 } }), /S\.a has no type/)
    // only a field has a place
    fails({ A: { type: "u8", at: 0 } }, /A has at, which/)
    fails({ A: { type: "array", of: "u8", size: 4 } }, /A has size, which/)
    fails({ A: { type: "bytes", size: "$n" } }, /only a field's can depend on the bytes/)
    fails({ A: { value: 1 } }, /A has value, which a declaration without a type/)
    fails({ A: { fields: {} } }, /A has fields, which a declaration without a type/)
    fails({ struct: { size: 1 } }, /it is a kind of type/)
    fails({ A: { type: "A" } }, /A > A/)
  })

  test("a type can be another one, with a size and a value of its own", () => {
    const library = {
      types: {
        u8: { size: 1 },
        utf8: {},
        Tag: { type: "utf8", size: 4 },
        Riff: { type: "Tag", value: "RIFF" },
        Point: { type: "struct", fields: { x: { at: 0, type: "u8" } } },
        Place: { type: "Point" },
        Tags: { type: "array", of: "Tag", length: 2 },
        S: {
          type: "struct",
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
    expectTypeOf(decode(s)).toEqualTypeOf<{ riff: string; tags: string[]; place: { x: number } }>()
    expect(decode(s)).toEqual({ riff: "RIFF", tags: ["", "abc"], place: { x: 7 } })
  })

  test("so where they are does not depend on the order they are listed in", () => {
    const { b, g, r } = bmp.types.Bgr.fields
    const Bgr = { type: "struct", fields: { r, g, b } } as const
    const library = { types: { u8: { size: 1 }, Bgr } } as const
    const pixel = bind(library, standard, object).Bgr.read(new Uint8Array([1, 2, 3]))
    expect(pixel).toEqual({ b: 1, g: 2, r: 3 })
  })

  test("fields do not overlap, and a gap between them is not an error", () => {
    const a = { at: 0, type: "u16le" }
    const u8 = (at: unknown) => ({ at, type: "u8" })
    fails(
      { S: { type: "struct", fields: { a, b: u8(1) } } },
      /S\.b is at 1, which is in a, which ends at 2/,
    )
    // in whichever order they are listed
    fails({ S: { type: "struct", fields: { b: u8(1), a } } }, /S\.b is at 1, which is in a/)
    const n = { ...u8(0), value: "$n" }
    const text = { at: 1, type: "utf8", size: "$n" }
    fails(
      { S: { type: "struct", vars: ["$n"], fields: { n, text, z: u8(4) } } },
      /z is at 4, which is in text, whose size is not fixed/,
    )
    expect(readFields({ a, b: u8(3) }, [1, 0, 9, 2])).toEqual({ a: 1, b: 2 })
  })
})
