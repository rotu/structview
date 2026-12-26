/** @file A draft of types that are values: see docs/design/combinators.md */

import { check, remainder, update } from "#src/library-views.ts"
import { be, le, type Tools } from "#src/library-tools.ts"
import { field, namespace, type ValueReader, type ValueWriter, type Viewer } from "#src/library.ts"
import type {
  AnyField,
  AnyType,
  BasicOf,
  Field,
  FieldMaker,
  ArrayView,
  SequenceView,
  SettableItems,
} from "#src/library.ts"
import { assign, Struct, structByteLength, structBytes, toObject, type Plain } from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const bytesOf = (...bytes: number[]) => new Uint8Array(bytes)
const sum = (bytes: Iterable<number>) => [...bytes].reduce((a, b) => (a + b) & 0xff, 0)

const { Point, Text } = namespace(le, ({ struct, u8, utf8 }) => ({
  Point: struct({ size: 2, fields: { x: u8.at(0), y: u8.at(1) } }),
  Text: struct({
    fields: { n: u8.at(0), text: utf8 },
    layout: ({ fields: { n, text } }) => text.place({ at: n.end, size: n.value }),
  }),
}))

/** A bit of everything, whose layout depends on fields in a struct in it */
const { Packet } = namespace(le, ({ struct, array, sequence, u8, u16, u64 }) => ({
  Packet: struct({
    fields: {
      // Listed in another order than they are in
      sum: u8,
      id: u64,
      names: sequence(Text),
      tags: array(u16),
      points: array(Point),
      info: struct({ size: 2, fields: { count: u8.at(0), size: u8.at(1) } }).at(3),
      version: u8.at(2),
      start: u16.at(0, { value: 0x5242 }),
    },
    layout({ fields: { info, points, tags, names, id, sum } }) {
      const { count, size } = info.fields
      const f1 = points.place({ at: info.end, length: count.value })
      const f2 = tags.place({ at: f1.end, length: 2 })
      const f3 = names.place({ at: f2.end, size: size.value, length: count.value })
      return sum.place({ at: id.place({ at: f3.end }).end })
    },
    finish: ({ version }, bytes) => ({
      sum: sum(bytes.subarray(0, -1)),
      version: 1 <= version && version <= 3 ? version : undefined,
    }),
  }),
}))
const packetBytes = new Uint8Array([
  0x42, 0x52, 2, 2, 7, 1, 2, 3, 4, 5, 0, 6, 0, 2, 72, 105, 3, 68, 97, 110, 7, 0, 0, 0, 0, 0, 0, 0,
  132,
])
const packetValue = {
  sum: 132,
  id: 7n,
  names: [
    { n: 2, text: "Hi" },
    { n: 3, text: "Dan" },
  ],
  tags: [5, 6],
  points: [
    { x: 1, y: 2 },
    { x: 3, y: 4 },
  ],
  info: { count: 2, size: 7 },
  version: 2,
  start: 0x5242,
}

// ---- laws: what holds for every type ----

/** A type that says where it ends, the bytes of one, and its value */
type Case = readonly [
  type: Viewer<Struct> & ValueReader<unknown> & ValueWriter<never>,
  bytes: Uint8Array,
  value: unknown,
]
const cases = namespaceOfCases()

function namespaceOfCases(): { readonly [name: string]: Case } {
  const { struct, array, sequence, sized, counted, u8, u16, utf8, bytes } = be
  const names = [
    { n: 1, text: "A" },
    { n: 2, text: "BC" },
  ]
  /** Two lists, whose count and size are in a header, or before each */
  const lists = <N extends AnyField, M extends AnyField>(names: N, numbers: M) => ({
    count: u8.at(0),
    size: u8.at(1),
    names,
    numbers,
  })
  const Names = sequence(Text)
  const Numbers = array(u16)
  const inLists = (before_names: number[], before_numbers: number[]) =>
    bytesOf(2, 5, ...before_names, 1, 65, 2, 66, 67, ...before_numbers, 0, 1, 0, 2)
  const listed = { count: 2, size: 5, names, numbers: [1, 2] }

  return {
    "a packet": [Packet as never, packetBytes, packetValue],
    "an array of arrays, whose sizes a field gives": [
      struct({
        fields: { width: u8.at(0), planes: array(array(array(u8), { length: 2 })) },
        layout({ fields: { width, planes } }) {
          // Each row is padded to an even number of bytes
          const stride = width.value + (width.value % 2)
          return planes.place({ at: 1, length: 2, of: { of: { length: width.value }, stride } })
        },
      }),
      bytesOf(1, 1, 0, 2, 0, 3, 0, 4, 0),
      {
        width: 1,
        planes: [
          [[1], [2]],
          [[3], [4]],
        ],
      },
    ],
    "an array of items that differ in size, each in a stride": [
      array(counted(u8, sequence(sized(u8, utf8))), { length: 3, stride: 5 }),
      bytesOf(1, 1, 97, 0, 0, 0, 0, 0, 0, 0, 2, 2, 98, 99, 0),
      [["a"], [], ["bc", ""]],
    ],
    "a sequence that says where its items start, and which is the last": [
      struct({
        fields: {
          items: sequence(Text, {
            next: ({ end, fields: { n } }) => (n.value === 0 ? undefined : { at: end + (end % 2) }),
          }).at(0),
        },
        layout: ({ fields: { items } }) => items,
      }),
      bytesOf(1, 65, 2, 66, 67, 0, 0),
      { items: [...names, { n: 0, text: "" }] },
    ],
    "fields that overlap, with a hole": [
      struct({
        size: 4,
        fields: { high: u8.at(0), word: u16.at(0), later: u8.at(3) },
      }),
      bytesOf(2, 1, 0, 3),
      { high: 2, word: 0x201, later: 3 },
    ],
    "things with their size before them": [
      struct({
        fields: {
          raw: sized(u16, bytes).at(0),
          point: sized(u8, Point),
          texts: sized(u8, sequence(Text)),
        },
        layout: ({ fields: { raw, point, texts } }) =>
          texts.place({ at: point.place({ at: raw.end }).end }),
      }),
      bytesOf(0, 1, 9, 2, 3, 4, 5, 1, 65, 2, 66, 67),
      { raw: bytesOf(9), point: { x: 3, y: 4 }, texts: names },
    ],
    "an optional field that is there, and one that is not": [
      sequence(
        struct({
          fields: { more: field(Text, { optional: true }), has_more: u8.at(0) },
          layout: ({ fields: { more, has_more } }) =>
            has_more.value === 0 ? has_more : more.place({ at: has_more.end }),
        }),
        { length: 2 },
      ),
      bytesOf(0, 1, 1, 65),
      [
        { has_more: 0, more: undefined },
        { has_more: 1, more: { n: 1, text: "A" } },
      ],
    ],

    "lists: count before": [
      struct({
        fields: lists(counted(u8, Names).at(2), counted(u8, Numbers)),
        layout: ({ fields: { names, numbers } }) => numbers.place({ at: names.end }),
      }),
      inLists([2], [2]),
      listed,
    ],
    "lists: size, then count before": [
      struct({
        fields: lists(sized(u8, counted(u8, Names)).at(2), sized(u8, counted(u8, Numbers))),
        layout: ({ fields: { names, numbers } }) => numbers.place({ at: names.end }),
      }),
      inLists([6, 2], [5, 2]),
      listed,
    ],
    "lists: count, then size before": [
      struct({
        fields: lists(counted(u8, sized(u8, Names)).at(2), counted(u8, sized(u8, Numbers))),
        layout: ({ fields: { names, numbers } }) => numbers.place({ at: names.end }),
      }),
      inLists([2, 5], [2, 4]),
      listed,
    ],
    "lists: size from the layout, alone or with the count": [
      struct({
        fields: lists(Names, Numbers),
        layout({ fields: { count, size, names, numbers } }) {
          const { end } = names.place({ at: 2, size: size.value })
          return numbers.place({ at: end, to: end + 4, length: count.value })
        },
      }),
      inLists([], []),
      listed,
    ],
    "lists: count before, size from the layout": [
      struct({
        fields: lists(counted(u8, Names), counted(u8, Numbers)),
        layout({ fields: { size, names, numbers } }) {
          // Its place has the count in it too
          const { end } = names.place({ at: 2, size: 1 + size.value })
          return numbers.place({ at: end, to: end + 5 })
        },
      }),
      inLists([2], [2]),
      listed,
    ],
    "lists: size before, count from the layout": [
      struct({
        fields: lists(sized(u8, Names), sized(u8, Numbers)),
        layout({ fields: { count, names, numbers } }) {
          const { end } = names.place({ at: 2, length: count.value })
          return numbers.place({ at: end, length: count.value })
        },
      }),
      inLists([5], [4]),
      listed,
    ],
  }
}

describe.each(Object.entries(cases))("%s", (_name, [type, bytes, value]) => {
  test("reading and writing are inverses", () => {
    expect(type.read(bytes)).toEqual(value)
    expect(type.encode(value as never)).toEqual(bytes)
    const target = new Uint8Array(bytes.length).fill(255)
    type.write(target, value as never)
    expect(target).toEqual(bytes)
    expect(check(type.view(bytes))).toEqual([])
  })

  test("what is around it does not matter", () => {
    const longer = bytesOf(1, 2, 3, ...bytes, 4)
    const view = type.viewPrefix(longer.subarray(3))
    expect(toObject(view)).toEqual(value)
    expect(structByteLength(view)).toBe(bytes.length)
    expect(type.measure(longer.subarray(3))).toBe(bytes.length)
  })

  test("cut off anywhere it is a RangeError, and measure asks for more, but never too much", () => {
    for (let i = 0; i < bytes.length; i++) {
      // In a buffer that goes on
      const cut = bytes.subarray(0, i)
      expect(() => type.read(cut)).toThrow(RangeError)
      const needed = type.measure(cut)
      expect(i < needed && needed <= bytes.length).toBe(true)
    }
  })
})

// ---- types ----

describe("a type", () => {
  const { struct, array, sequence, sized, counted, u8, u16, utf8, bytes } = le

  test("is not a field, which has a place in a struct", () => {
    const field = u8.at(1)
    const S = struct({ size: 3, fields: { a: field, b: u8.at(2) } })
    expect(S.encode({ a: 1, b: 2 })).toEqual(bytesOf(0, 1, 2))
    for (const wrong of [
      // @ts-expect-error the place of an item would mean nothing
      () => array(field),
      // @ts-expect-error
      () => sequence(field),
      // @ts-expect-error
      () => sized(u8, field),
      // @ts-expect-error
      () => counted(field, array(u8)),
      // @ts-expect-error
      () => namespace(le, () => ({ field })),
    ]) {
      expect(wrong).toThrow(/not a field/)
    }
    // @ts-expect-error a struct is a class, and only that
    expect(() => S({ at: 2 })).toThrow(/use "new"/)
  })

  test("takes only what makes sense for it", () => {
    for (const wrong of [
      // @ts-expect-error misspelled
      () => array(u16).at(2, { lenght: 2 }),
      // @ts-expect-error not a list
      () => u16.at(0, { length: 2 }),
      // @ts-expect-error its items do not start at equal distances
      () => sequence(Text, { stride: 2 }),
      // @ts-expect-error not a number
      () => u16.at(0, { value: "x" }),
      // @ts-expect-error not a list
      () => counted(u8, bytes),
      () => u16.at(0, { value: -1 }),
      () => u16.at(0, { size: 1 }),
      () => Text.at(0, { size: 3 }),
      () => utf8.at(0, { size: 2, value: "abc" }),
      () => array(u8, { length: 2 }).at(0, { length: 3 }),
      () => array(u8, { length: 0.5 }),
      () => array(u16, { length: 2, stride: 1 }),
      () => array(u16).at(0, { size: 4, length: 1 }),
      () => sized(u8, bytes).at(0, { size: 2 }),
      () => counted(u8, array(u8, { length: 2 })),
    ]) {
      expect(wrong).toThrow(/./)
    }
  })

  test("integers hold what they are given, or throw", () => {
    const limits = {
      u8: [0, 255],
      i8: [-128, 127],
      u16: [0, 65535],
      i16: [-32768, 32767],
      u32: [0, 2 ** 32 - 1],
      i32: [-(2 ** 31), 2 ** 31 - 1],
      u64: [0n, 2n ** 64n - 1n],
      i64: [-(2n ** 63n), 2n ** 63n - 1n],
    } as const
    for (const tools of [le, be]) {
      for (const [name, [min, max]] of Object.entries(limits)) {
        const One = array(tools[name as "u8"], { length: 1 })
        const one = typeof min === "bigint" ? 1n : 1
        for (const value of [min, max] as number[]) {
          expect(One.read(One.encode([value]))).toEqual([value])
        }
        for (const value of [
          (min as number) - (one as number),
          (max as number) + (one as number),
        ]) {
          expect(() => One.encode([value])).toThrow(RangeError)
        }
      }
    }
    expect(() => array(u8).encode([1.5])).toThrow(RangeError)
  })

  test("text does not hold what reads as its end", () => {
    const One = (type: typeof utf8) => array(type, { length: 1, stride: 4 })
    expect(One(utf8).encode(["é"])).toEqual(bytesOf(0xc3, 0xa9, 0, 0))
    expect(One(utf8).read(One(utf8).encode(["a\0b"]))).toEqual(["a\0b"])
    expect(() => One(utf8).encode(["a\0"])).toThrow(RangeError)
    expect(() => One(le.cstring).encode(["a\0b"])).toThrow(RangeError)
    expect(One(le.cstring).read(bytesOf(97, 0, 98, 0))).toEqual(["a"])
  })

  test("a type of your own can share a byte with others, and need not be writable", () => {
    const bits = (shift: number) =>
      le.basic<number>({
        size: 1,
        get: (dv, at) => (dv.getUint8(at) >> shift) & 15,
        set: (dv, at, value) =>
          dv.setUint8(at, (dv.getUint8(at) & ~(15 << shift)) | (value << shift)),
      })
    const S = struct({
      size: 1,
      fields: { version: bits(4).at(0, { value: 4 }), size: bits(0).at(0) },
    })
    expect(S.encode({ size: 5 })).toEqual(bytesOf(0x45))
    const s = new S(bytesOf(0x15))
    expect(check(s)).toEqual(["version"])
    expect(structBytes(update(s))).toEqual(bytesOf(0x45))

    const hex = le.basic({ size: 1, get: (dv, at) => dv.getUint8(at).toString(16) })
    const Hex = struct({ size: 1, fields: { a: hex.at(0) } })
    expect(Hex.read(bytesOf(255))).toEqual({ a: "ff" })
    const h = Hex.alloc()
    // @ts-expect-error it has no set
    expect(() => (h.a = "0")).toThrow(TypeError)
    // Nor can what it is in be written
    expect("write" in Hex).toBe(false)
    expectTypeOf(Hex).not.toHaveProperty("write")
    expectTypeOf(array(Hex)).not.toHaveProperty("write")
  })
})

describe("something with its size or its count before it", () => {
  const { struct, sequence, array, sized, counted, u8, u16, utf8, bytes } = le
  const { Name, Names, Points } = namespace(le, () => ({
    Name: sized(u8, utf8),
    Names: counted(u16, sequence(sized(u8, utf8))),
    Points: sized(u8, counted(u8, array(Point))),
  }))

  test("can be read and written by itself", () => {
    expect(Name.encode("hé")).toEqual(bytesOf(3, 104, 0xc3, 0xa9))
    expectTypeOf(Name.read(bytesOf(1, 65))).toEqualTypeOf<string>()
    const encoded = bytesOf(2, 0, 1, 97, 2, 98, 99)
    expect(Names.encode(["a", "bc"])).toEqual(encoded)
    expect(Names.read(encoded)).toEqual(["a", "bc"])
    expect(Names.encode([])).toEqual(bytesOf(0, 0))
    expect(Points.encode([{ x: 1, y: 2 }])).toEqual(bytesOf(3, 1, 1, 2))
    expect(Points.read(bytesOf(3, 1, 1, 2))).toEqual([{ x: 1, y: 2 }])
    const target = bytesOf(9, 9, 9)
    Name.write(target, "ab")
    expect(target).toEqual(bytesOf(2, 97, 98))
    // What is read has bytes of its own
    const source = bytesOf(1, 5)
    const value = sized(u8, bytes).read(source)
    source[1] = 6
    expect(value).toEqual(bytesOf(5))
  })

  test("holds fixed values, and what finish gives, as in a struct", () => {
    const Item = struct({
      size: 3,
      fields: { tag: u8.at(0, { value: 7 }), n: u8.at(1), sum: u8.at(2) },
      finish: ({ n }) => ({ sum: 7 + n }),
    })
    expect(counted(u8, array(Item)).encode([{ n: 1 }])).toEqual(bytesOf(1, 7, 1, 8))
  })

  test("says how many bytes it takes, and takes no others", () => {
    expect(Names.measure(bytesOf(1))).toBeGreaterThan(1)
    expect(Names.measure(bytesOf(1, 0, 2, 97, 98, 99))).toBe(5)
    expect(() => Names.read(bytesOf(1, 0, 2, 97))).toThrow(/utf8 needs 2 bytes, but only 1/)
    expect(() => Names.read(bytesOf(0, 0, 9))).toThrow(/Names is 2 bytes, but it is given 3/)
    expect(() => Name.write(bytesOf(0, 0), "abc")).toThrow(RangeError)
    expect(() => Name.encode("a".repeat(256))).toThrow(RangeError)
  })

  test("is not written if what it holds cannot be", () => {
    const readOnly = le.basic({ size: 1, get: (dv, at) => dv.getInt8(at) })
    const List = counted(u8, array(readOnly))
    expect(List.read(bytesOf(1, 255))).toEqual([-1])
    // @ts-expect-error
    expect(List.encode).toBeUndefined()
  })

  test("does not give its name to the types it is made of", () => {
    expect(() => u8.at(0, { size: 2 })).toThrow(/size of u8 is 1/)
    expect(() => utf8.at(0, { size: 1, value: "abc" })).toThrow(RangeError)
    const byte = le.basic({ size: 1, get: (dv, at) => dv.getUint8(at) })
    namespace(le, () => ({ Bytes: sized(u8, byte) }))
    expect(() => byte.at(0, { size: 2 })).toThrow(/size of a value is 1/)
    // @ts-expect-error
    expect(() => utf8.at(0, { length: 2 })).toThrow(/utf8 does not take length/)
  })
})

describe("packed", () => {
  const { struct, packed, array, sized, u8, u16, u32, utf8, bytes } = le

  test("gives each field a place, where the one before it ends", () => {
    const Header = struct(
      packed({ kind: u8, length: u16, name: utf8.at(3, { size: 3 }), p: Point }),
    )
    const value = { kind: 1, length: 2, name: "abc", p: { x: 3, y: 4 } }
    expect(Header.encode(value)).toEqual(bytesOf(1, 2, 0, 97, 98, 99, 3, 4))
    expectTypeOf(new Header(bytesOf(1, 2, 0, 97, 98, 99, 3, 4)).length).toEqualTypeOf<number>()
    // It always has that size, so it can be an item
    expect(array(Header).view(new Uint8Array(16)).length).toBe(2)
  })

  test("can be the start of a struct whose layout places the rest", () => {
    const head = packed({ magic: u8.at(0, { value: 7 }), length: u16 })
    const Message = struct({
      fields: { ...head.fields, data: bytes },
      layout({ fields: { length, data } }) {
        expectTypeOf(length.value).toEqualTypeOf<number>()
        return data.place({ at: head.size, size: length.value })
      },
    })
    const encoded = bytesOf(7, 2, 0, 8, 9)
    expect(Message.encode({ length: 2, data: bytesOf(8, 9) })).toEqual(encoded)
    expect(Message.read(encoded)).toEqual({ magic: 7, length: 2, data: bytesOf(8, 9) })
  })

  test("goes on from a field that says where it is, so there can be holes, and fields that overlap", () => {
    const { size, fields } = packed({ a: u32, low: u8.at(0), b: u8.at(6), c: u8 })
    expect(size).toBe(8)
    const S = struct({ size, fields })
    expect(S.read(bytesOf(1, 2, 0, 0, 0, 0, 3, 4))).toEqual({ a: 513, low: 1, b: 3, c: 4 })
  })

  test("keeps what else a field says", () => {
    const { fields } = packed({ a: u8, b: u16.at(1, { optional: true }) })
    const S = struct({ open: true, fields })
    expect(S.read(bytesOf(1))).toEqual({ a: 1, b: undefined })
    expect(S.read(bytesOf(1, 2, 0))).toEqual({ a: 1, b: 2 })
    expectTypeOf(S.view(bytesOf(1)).b).toEqualTypeOf<number | undefined>()
  })

  test("takes only fields that it can place", () => {
    expect(() => packed({ a: sized(u8, utf8) })).toThrow(/size of a is not always the same/)
    expect(() => packed({ a: utf8, b: u8 })).toThrow(/size of a is not always the same/)
    expect(() => packed({ b: u8, 1: u8 })).toThrow(/its order is lost/)
  })
})

describe("a struct whose fields are in order", () => {
  const { struct, array, sequence, sized, counted, none, u8, u16, u32, utf8, bytes, i16 } = le
  const Chunk = struct((e) => {
    const length = e.field(u32)
    const items = e.field(utf8, { size: length })
    return { fields: { length, type: e.field(utf8, { size: 4 }), items } }
  })
  const encoded = bytesOf(4, 0, 0, 0, 84, 69, 88, 84, 104, 0xc3, 0xa9, 121)

  test("a number that says a size can have others between them, and is written from what it is of", () => {
    expect(Chunk.encode({ type: "TEXT", items: "héy" })).toEqual(encoded)
    const value = Chunk.read(encoded)
    expect(value).toEqual({ length: 4, type: "TEXT", items: "héy" })
    expectTypeOf(value.length).toEqualTypeOf<number>()
    expectTypeOf(value.items).toEqualTypeOf<string>()
    // What it was read with gives way to what is there now
    expect(Chunk.read(Chunk.encode({ ...value, items: "x" })).length).toBe(1)
    expect(Chunk.measure(encoded.subarray(0, 4))).toBe(12)
    expect(() => Chunk.read(encoded.subarray(0, 11))).toThrow(
      /Chunk|items needs 4 bytes, but only 3/,
    )
  })

  test("a number that is given alone is room to fill in", () => {
    const chunk = Chunk.alloc({ length: 2 })
    chunk.items = "ab"
    expect(structBytes(chunk)).toEqual(bytesOf(2, 0, 0, 0, 0, 0, 0, 0, 97, 98))
    expect(structBytes(Chunk.alloc()).length).toBe(8)
  })

  test("numbers and what they are of can cross, and be of what has its own size too", () => {
    const S = struct((e) => {
      const count = e.field(u16)
      const names = e.field(sequence(sized(u8, utf8)), { length: count })
      const size = e.field(u8)
      const data = e.field(array(i16), { size: size })
      const total = e.field(u8)
      const points = e.field(sized(u8, array(Point)), { length: total })
      return { fields: { size, count, names, total, data, points } }
    })
    const value = { names: ["a", "bc"], data: [1, -1], points: [{ x: 1, y: 2 }] }
    const all = bytesOf(4, 2, 0, 1, 97, 2, 98, 99, 1, 1, 0, 255, 255, 2, 1, 2)
    expect(S.encode(value)).toEqual(all)
    expect(S.read(all)).toEqual({ ...value, size: 4, count: 2, total: 1 })
    // In a stream, and as items
    for (let i = 0; i < all.length; i++) {
      const needed = S.measure(all.subarray(0, i))
      expect(i < needed && needed <= all.length).toBe(true)
    }
    expect(sequence(S).read(new Uint8Array([...all, ...all])).length).toBe(2)
  })

  test("a size can be counted from the start of the struct", () => {
    const S = struct((e) => {
      const end = e.field(u8)
      const data = e.field(bytes, { to: end })
      return { fields: { kind: u8, end, data, tail: u8 } }
    })
    expect(S.encode({ kind: 1, data: bytesOf(5, 6), tail: 9 })).toEqual(bytesOf(1, 4, 5, 6, 9))
    expect(S.read(bytesOf(1, 3, 5, 9))).toEqual({ kind: 1, end: 3, data: bytesOf(5), tail: 9 })
    expect(() => S.read(bytesOf(1, 1, 5, 9))).toThrow(/size of data is -1/)
    // The struct ends where the last one does, and another cannot be past that
    const Over = struct(() => ({ fields: { wide: u32.at(0), low: u8.at(0), text: Text } }))
    expect(() => Over.view(bytesOf(1, 0, 2, 3))).toThrow(/wide ends at 4, but .* at 2/)
  })

  test("finish sees the fields, and has the last word", () => {
    const S = struct(
      (e) => {
        const n = e.field(u8)
        const data = e.field(bytes, { size: n })
        return { fields: { n, sum: u8, data } }
      },
      {
        finish({ n, data }) {
          expectTypeOf(data).toEqualTypeOf<Uint8Array>()
          return { sum: n + sum(data) }
        },
      },
    )
    expect(S.encode({ data: bytesOf(3, 4) })).toEqual(bytesOf(2, 9, 3, 4))
  })

  test("finish can be declared elsewhere, and must fit the fields", () => {
    const even = ({ n }: { readonly n: number }) => ({ n: n % 2 === 0 ? n : undefined })
    const S = struct(() => ({ fields: { n: u8 } }), { finish: even })
    expect(check(new S(bytesOf(3)))).toEqual(["n"])
    expectTypeOf(new S(bytesOf(3)).n).toEqualTypeOf<number>()
    // @ts-expect-error there is no n
    struct(() => ({ fields: { m: u8 } }), { finish: even })
    // @ts-expect-error it is not text
    struct(() => ({ fields: { m: u8 } }), { finish: ({ m }) => ({ m: `${m}` }) })
  })

  test("is a type like any other, with the same size if its fields have", () => {
    const Fixed = struct(() => ({ fields: { a: u8, b: u16 } }))
    expect(array(Fixed).view(new Uint8Array(6)).length).toBe(2)
    const Of = <T extends AnyType>(Item: T) =>
      struct((e) => {
        const n = e.field(u8)
        const items = e.field(array(Item), { length: n })
        return { fields: { n, kind: u8, items } }
      })
    const read = Of(u16).read(bytesOf(1, 1, 5, 0))
    expectTypeOf(read.items).toEqualTypeOf<number[]>()
    expect(read).toEqual({ n: 1, kind: 1, items: [5] })
  })

  test("a field can have a type that depends on another", () => {
    const Tagged = struct((e) => {
      const tag = e.field(u8)
      const value = e.field((get) => {
        const n = get(tag)
        expectTypeOf(n).toEqualTypeOf<number>()
        return n === 0
          ? none
          : n === 1
            ? u16
            : n === 2
              ? Text
              : n === 3
                ? array(u8)
                : sized(u8, utf8)
      })
      const twice = e.field((get) => (get(tag) === 0 ? none : u8))
      // @ts-expect-error it can be a struct or a list, which have no value to go by
      const wrong = e.field((get) => (get(value) === undefined ? none : u8))
      return { fields: { tag, value, twice, wrong, end: u8 } }
    })
    const Simple = struct((e) => {
      const tag = e.field(u8)
      const value = e.field((get) => (get(tag) === 1 ? u16 : get(tag) === 2 ? Point : none))
      return { fields: { tag, value, end: u8 } }
    })
    for (const [value, bytes] of [
      [{ tag: 0, value: undefined, end: 9 }, bytesOf(0, 9)],
      [{ tag: 1, value: 5, end: 9 }, bytesOf(1, 5, 0, 9)],
      [{ tag: 2, value: { x: 3, y: 4 }, end: 9 }, bytesOf(2, 3, 4, 9)],
    ] as const) {
      expect(Simple.encode(value)).toEqual(bytes)
      expect(Simple.read(bytes)).toEqual(value)
      // Its size is known once there are enough bytes to choose
      expect(Simple.measure(bytes)).toBe(bytes.length)
      expect(Simple.measure(bytes.subarray(0, 0))).toBeGreaterThan(0)
      const view = Simple.view(bytes.slice().fill(0, 1))
      assign(view, value)
      expect(structBytes(view)).toEqual(bytes)
    }
    expectTypeOf(Simple.read(bytesOf(0, 9)).value).toEqualTypeOf<
      number | { x: number; y: number } | undefined
    >()
    // What is outside sees what it is too
    const Maybe = struct((e) => {
      const tag = e.field(u8)
      return { fields: { tag, value: e.field((get) => (get(tag) === 1 ? u16 : none)) } }
    })
    const All = sequence(Maybe, {
      next: ({ end, fields: { value } }) => (value.value === undefined ? undefined : { at: end }),
    })
    expect(All.read(bytesOf(1, 5, 0, 0, 7))).toEqual([
      { tag: 1, value: 5 },
      { tag: 0, value: undefined },
    ])
    expect(() => Simple.encode({ tag: 0, value: 1 })).toThrow(/^value: It is not in this struct/)
    expect(() => Tagged.view(bytesOf(2, 1, 65, 9))).toThrow(/value is not a value/)
    expect(() => Tagged.view(bytesOf(3, 1, 65, 9))).toThrow(/does not say where it ends/)
  })

  test("a value that its type fixes is written, whichever type that is", () => {
    const One = struct({ size: 1, fields: { mark: u8.at(0, { value: 7 }) } })
    const S = struct(
      (e) => {
        const tag = e.field(u8)
        const body = e.field((get) => (get(tag) === 1 ? One : none))
        const sum = e.field((get) => (get(tag) === 1 ? u8 : none))
        return { fields: { tag, body, sum } }
      },
      { finish: ({ tag }) => ({ sum: tag + 1 }) },
    )
    expect(S.encode({ tag: 1 })).toEqual(bytesOf(1, 7, 2))
    expect(check(S.view(bytesOf(1, 8, 9)))).toEqual(["body.mark", "sum"])
    expect(S.encode({ tag: 0 })).toEqual(bytesOf(0))
    expect(check(S.view(bytesOf(0)))).toEqual([])
  })

  test("a number can say the count, or the size, of each item of a list", () => {
    const S = struct((e) => {
      const size = e.field(u8)
      const count = e.field(u8)
      const names = e.field(array(utf8), { length: count, of: { size } })
      const width = e.field(u8)
      const total = e.field(u8)
      const rows = e.field(sequence(sequence(Text)), { size: total, of: { length: width } })
      return { fields: { size, count, width, total, names, rows } }
    })
    const names = ["ab", "cd", "ef"]
    const rows = [
      [
        { n: 1, text: "x" },
        { n: 0, text: "" },
      ],
      [
        { n: 0, text: "" },
        { n: 2, text: "yz" },
      ],
    ]
    const encoded = bytesOf(2, 3, 2, 7, 97, 98, 99, 100, 101, 102, 1, 120, 0, 0, 2, 121, 122)
    expect(S.encode({ names, rows })).toEqual(encoded)
    expect(S.read(encoded)).toEqual({ size: 2, count: 3, width: 2, total: 7, names, rows })
    expect(() => S.encode({ names: ["ab", "abc"] })).toThrow(/names.1/)
  })

  test("a number can say where something starts, and be rounded up", () => {
    const S = struct((e) => {
      const size = e.field(u8)
      const at = e.field(u8)
      const next = () => undefined
      const placed = e.field(sequence(Text, { next }), { size, at, align: 4 })
      return { fields: { at, size, placed, tail: u8 } }
    })
    const placed = [{ n: 1, text: "A" }]
    expect(S.encode({ placed, tail: 9 })).toEqual(bytesOf(2, 4, 1, 65, 0, 0, 9))
    expect(S.encode({ at: 3, placed, tail: 9 })).toEqual(bytesOf(3, 4, 0, 1, 65, 0, 0, 9))
    expect(S.read(bytesOf(3, 4, 0, 1, 65, 0, 0, 9))).toEqual({ at: 3, size: 4, placed, tail: 9 })
    expect(() => S.read(bytesOf(9, 4, 0, 1))).toThrow(/only 0 are left/)
    // Both from the start, whichever is said first
    const T = struct((e) => {
      const [at, end] = [e.field(u8), e.field(u8)]
      const placed = e.field(bytes, { to: end, at })
      return { fields: { at, end, placed } }
    })
    expect(T.read(bytesOf(3, 5, 0, 7, 8))).toEqual({ at: 3, end: 5, placed: bytesOf(7, 8) })
    expect(T.encode({ at: 3, placed: bytesOf(7, 8) })).toEqual(bytesOf(3, 5, 0, 7, 8))
    // What has a size of its own cannot be padded
    const Fixed = struct((e) => {
      const n = e.field(u8)
      const p = e.field(Point, { size: n, align: 4 })
      return { fields: { n, p } }
    })
    expect(() => Fixed.encode({})).toThrow(/p is 2 bytes, but should be 4/)
    expect(array(array(u8)).at(0, { length: 2, of: { length: 3, align: 4 } })).toBeDefined()
  })

  test("a field that others depend on has to be before them", () => {
    const by = (declare: (e: FieldMaker) => { readonly [name: string]: AnyField }) => () =>
      struct((e) => ({ fields: declare(e) })).view(bytesOf(1, 1, 1, 1))
    const late = by((e) => {
      const n = e.field(u8)
      return { a: e.field((get) => (get(n) ? u8 : none)), n }
    })
    expect(late).toThrow(/a depends on n, which is not a field before it/)
    expect(by((e) => ({ a: e.field((get) => (get(e.field(u8)) ? u8 : none)) }))).toThrow(
      /a depends on something, which is not/,
    )
    // @ts-expect-error a value, and not a type
    expect(by((e) => ({ a: e.field(() => 1) }))).toThrow(/a was not given a type/)
    const twice = by((e) => {
      const n = e.field(u8)
      return { n, m: n, a: e.field((get) => (get(n) ? u8 : none)) }
    })
    expect(twice).toThrow(/a depends on something, which is not a field/)
    // A size is written with what has it, so nothing before that can be chosen by it
    const S = struct((e) => {
      const n = e.field(u8)
      const data = e.field(bytes, { size: n })
      return { fields: { n, more: e.field((get) => (get(n) ? u8 : none)), data } }
    })
    expect(S.read(bytesOf(1, 5, 6))).toEqual({ n: 1, more: 5, data: bytesOf(6) })
    expect(() => S.encode({ data: bytesOf(6) })).toThrow(/more depends on n, which is not known/)
  })

  test("a number can be of more than one field, which must agree", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      const xs = e.field(array(u8), { length: n })
      const grid = e.field(array(array(u8)), { length: n, of: { length: n } })
      return { fields: { n, xs, grid } }
    })
    const value = { n: 2, xs: [1, 2], grid: [[3, 4], [5, 6]] } // prettier-ignore
    expect(S.encode(value)).toEqual(bytesOf(2, 1, 2, 3, 4, 5, 6))
    expect(S.read(bytesOf(2, 1, 2, 3, 4, 5, 6))).toEqual(value)
    // What nothing is given for is room for as many
    expect(S.encode({ xs: [1, 2] })).toEqual(bytesOf(2, 1, 2, 0, 0, 0, 0))
    expect(() => S.encode({ xs: [1], grid: value.grid })).toThrow(
      /grid needs .*n to be 2, but it is 1/,
    )
    expect(() => S.encode({ xs: [1, 2], grid: [[1], [2]] })).toThrow(/n to be 1, but it is 2/)
  })

  test("a field can depend on a number that is written with one before it", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      const xs = e.field(array(u8), { length: n })
      const more = e.field((get) => (1 < get(n) ? u8 : none))
      const ys = e.field(array(u8), { length: n })
      return { fields: { n, xs, more, ys } }
    })
    const value = { n: 2, xs: [1, 2], more: 3, ys: [4, 5] }
    expect(S.encode(value)).toEqual(bytesOf(2, 1, 2, 3, 4, 5))
    expect(S.read(bytesOf(2, 1, 2, 3, 4, 5))).toEqual(value)
    // One whose place is always the same, though its size is not
    const Far = struct((e) => {
      const n = e.field(u8)
      return { fields: { n, data: e.field(bytes, { at: 3, size: n }) } }
    })
    expect(Far.encode({ data: bytesOf(7, 8) })).toEqual(bytesOf(2, 0, 0, 7, 8))
    expect(Far.read(bytesOf(1, 0, 0, 7)).data).toEqual(bytesOf(7))
  })

  test("what is wrong with it is found as it is declared", () => {
    let made!: FieldMaker
    struct((maker) => ({ fields: { a: (made = maker).field(u8) } }))
    const e = ((type: any, options: any) => made.field(type, options)) as FieldMaker["field"]
    let kept: Field<BasicOf<number, true>, {}> | undefined
    for (const [wrong, message] of [
      [
        () => struct((e) => ({ fields: { text: e.field(utf8, { size: (kept = e.field(u8)) }) } })),
        /The size of text is not one field of its struct/,
      ],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { text: e.field(utf8, { size: n }), n } }
          }),
        /text must be after n/,
      ],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { n, m: n, text: e.field(utf8, { size: n }) } }
          }),
        /The size of text is not one field/,
      ],
      [() => struct((e) => ({ fields: { text: e.field(utf8, { size: u8 }) } })), /or a field that/],
      [() => struct({ size: 9, fields: { a: e(utf8, { size: kept! }) } }), /a depends on another/],
      [() => struct(() => ({ fields: { text: utf8 } })), /text does not say where it ends/],
      [
        () => struct(() => ({ fields: { t: Text, text: utf8 } })),
        /text does not say where it ends/,
      ],
      [
        () => struct((e) => ({ fields: { t: Text, n: e.field(u8, { optional: true }) } })),
        /n is optional/,
      ],
      [
        () => struct((e) => ({ fields: { t: e.field(sized(u8, utf8), { optional: true }) } })),
        /optional/,
      ],
      // @ts-expect-error text has no length
      [() => e(utf8, { length: kept! }), /utf8 does not take length/],
      // @ts-expect-error it is a struct, and not a number
      [() => e(utf8, { size: e(Point) }), /does not hold a number/],
      [() => e(array(u8, { length: 2 }), { length: kept! }), /length .* something else already/],
      [() => e(counted(u8, array(u8)), { length: kept! }), /has its count before it/],
      [() => e(utf8, { size: kept!, to: kept! }), /not both/],
      [() => e(utf8, { size: 2, to: kept! }), /size of utf8 is something else already/],
      [() => e(utf8, { size: 2, align: 4 }), /An align is for a size/],
      [() => e(utf8, { size: kept!, align: 0 }), /multiple of 0/],
      [() => e(array(array(u8)), { size: kept!, of: { size: kept! } }), /Of the items of a list/],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { n, text: e.field(utf8, { at: n }) } }
          }),
        /text does not say where it ends/,
      ],
      // @ts-expect-error
      [() => struct(() => ({ fields: { a: u8 }, size: 4 })), /does not take size/],
      // @ts-expect-error a field is not a type: it has its place in one struct
      [() => array(kept!), /not a field/],
    ] as const) {
      expect(wrong).toThrow(message)
    }
  })
})

test("a namespace has a byte order, and names its types in errors", () => {
  const declare = ({ struct, u16 }: Tools) => ({
    S: struct({ size: 2, fields: { a: u16.at(0) } }),
  })
  const [little, big] = [namespace(le, declare).S, namespace(be, declare).S]
  expect([little.read(bytesOf(1, 2)), big.read(bytesOf(1, 2))]).toEqual([
    { a: 0x201 },
    { a: 0x102 },
  ])
  expect(little.name).toBe("S")
  expect(() => little.read(bytesOf(1))).toThrow(/^S needs 2 bytes, but only 1 are left/)
  expect(() => Text.read(bytesOf(2, 65))).toThrow(/^Text\.text needs 2 bytes, but only 1/)
})

// ---- views ----

describe("a view", () => {
  test("is typed from the declaration, as its value is", () => {
    const value = Packet.read(packetBytes)
    expectTypeOf(value).toEqualTypeOf<typeof packetValue>()
    const view = Packet.view(packetBytes)
    expectTypeOf(value).toEqualTypeOf<Plain<typeof view>>()
    expectTypeOf(view.points.item(0).x).toBeNumber()
    expectTypeOf(view.names).toExtend<SequenceView<InstanceType<typeof Text>>>()
    expect(view).toBeInstanceOf(Struct)
    expect(structBytes(view.points)).toEqual(bytesOf(1, 2, 3, 4))
  })

  test("shows the bytes as they are, and changes them; a value that was read stays", () => {
    const bytes = packetBytes.slice()
    const view = Packet.view(bytes)
    const read = Packet.read(bytes)
    view.version = 3
    view.points.item(1).x = 9
    view.tags.setItem(1, 600)
    for (const name of view.names) name.text = "Z"
    expect(read).toEqual(packetValue)
    expect(Packet.read(bytes)).toEqual({
      ...packetValue,
      version: 3,
      points: [
        { x: 1, y: 2 },
        { x: 9, y: 4 },
      ],
      tags: [5, 600],
      names: [
        { n: 2, text: "Z" },
        { n: 3, text: "Z" },
      ],
    })
    // @ts-expect-error a fixed value
    expect(() => (view.start = 3)).toThrow(TypeError)
  })

  test("keeps the layout it was made with", () => {
    const bytes = bytesOf(2, 65, 66, 67)
    const view = Text.viewPrefix(bytes)
    view.n = 3
    view.text = "YZ"
    expect([view.n, view.text, Text.view(bytes).text]).toEqual([3, "YZ", "YZC"])
    // One that is not to have more after it fills its bytes
    expect(() => Text.view(bytesOf(1, 65, 66))).toThrow(RangeError)
    expect(() => (view.text = "YZC")).toThrow(RangeError)
  })

  test("is an instance of the class of its type, which can be extended", () => {
    class Vector extends Point {
      readonly scale = 2
      get norm(): number {
        expectTypeOf(this.x).toBeNumber()
        return Math.hypot(this.x, this.y) * this.scale
      }
    }
    const bytes = bytesOf(3, 4, 5)
    const made = [
      new Vector(bytes.subarray(0, 2)),
      Vector.view(bytes.subarray(0, 2)),
      Vector.viewPrefix(bytes),
      Vector.alloc({ x: 3, y: 4 }),
    ]
    expectTypeOf(made).toEqualTypeOf<Vector[]>()
    expect(made.map((v) => v.norm)).toEqual([10, 10, 10, 10])
    const nested = Packet.view(packetBytes).points.item(0)
    expect(nested).toBeInstanceOf(Point)
    expect(nested).not.toBeInstanceOf(Vector)
  })
})

describe("a list", () => {
  const { struct, array, sequence, u8 } = le

  test("an array is a sequence that knows its length, and finds an item by its index", () => {
    const first = (items: SequenceView<number>) => [...items][0]
    const numbers = array(u8, { stride: 2 }).view(bytesOf(1, 0, 2, 0))
    expect([first(numbers), numbers.length, numbers.item(1)]).toEqual([1, 2, 2])
    for (const index of [-1, 2, 0.5]) {
      expect(() => numbers.item(index)).toThrow(RangeError)
      expect(() => numbers.setItem(index, 1)).toThrow(RangeError)
    }
    numbers.set([3, 4])
    expect(structBytes(numbers)).toEqual(bytesOf(3, 0, 4, 0))
    expect(() => numbers.set([1])).toThrow(RangeError)
    expect("item" in sequence(u8).view(bytesOf(1))).toBe(false)
  })

  test("items can be set if they are values, and not always the same", () => {
    const two = bytesOf(1, 2)
    expectTypeOf(array(u8).view(two)).toExtend<ArrayView<number> & SettableItems<number>>()
    const others = [
      array(Point).view(two),
      array(array(u8), { stride: 2 }).view(two),
      sequence(u8).view(two),
    ] as const
    expectTypeOf<Extract<(typeof others)[number], SettableItems<never>>>().toBeNever()
    for (const items of others) expect("setItem" in items || "set" in items).toBe(false)
  })

  test("what is wrong with a sequence is found when it is gone through", () => {
    const Texts = sequence(Text)
    const read: string[] = []
    expect(() => {
      for (const { text } of Texts.view(bytesOf(1, 65, 2, 66))) read.push(text)
    }).toThrow(RangeError)
    expect(read).toEqual(["A"])
    // Items that take no bytes would never end
    const Nothing = struct({ size: 0, fields: {} })
    expect(() => sequence(Nothing).read(bytesOf(1))).toThrow(RangeError)
    // It would take whatever follows it for its own
    expect(() => Texts.viewPrefix(bytesOf(1, 65))).toThrow(/does not say where it ends/)
  })

  test("a sequence can end before its place does", () => {
    const Ended = sequence(u8, {
      next: ({ value, end }) => (value === 0 ? undefined : { at: end + 1 }),
    })
    const view = Ended.view(bytesOf(5, 9, 0, 7, 8))
    expect([...view]).toEqual([5, 0])
    expect(remainder(view)).toEqual(bytesOf(7, 8))
    // or with it, whether or not there is padding after the last
    expect(Ended.read(bytesOf(5))).toEqual([5])
    expect(Ended.read(bytesOf(5, 9))).toEqual([5])
    for (const at of [0, 99, 1.5]) {
      const Wrong = sequence(u8, { next: () => ({ at }) })
      expect(() => [...Wrong.view(bytesOf(1, 2))]).toThrow(RangeError)
    }
  })

  test("a count and a size must agree: check reports it for a sequence", () => {
    const S = struct({
      fields: { list: le.sized(u8, sequence(Text, { length: 1 })).at(0) },
      layout: ({ fields: { list } }) => list,
    })
    const s = S.view(bytesOf(3, 1, 65, 9))
    expect([check(s), [...s.list].length, remainder(s.list)]).toEqual([["list"], 1, bytesOf(9)])
    expect(() => array(u8, { length: 1 }).read(bytesOf(1, 1))).toThrow(RangeError)
    // and so must what has a size of its own, after another
    const One = sequence(le.sized(u8, Point), { length: 1 })
    expect(One.read(bytesOf(2, 3, 4))).toEqual([{ x: 3, y: 4 }])
    expect(() => One.read(bytesOf(3, 3, 4, 5))).toThrow(/is 2 bytes, but should be 3/)
  })

  test("a count can be anything: it is an error before anything is read", () => {
    const Many = le.counted(le.i32, array(le.u16))
    const read =
      (...count: number[]) =>
      () =>
        sequence(Many, { length: 1 }).read(bytesOf(...count))
    expect(read(255, 255, 255, 127)).toThrow(/needs 4294967294 bytes/)
    expect(read(255, 255, 255, 255)).toThrow(/is -1, which is not a non-negative integer/)
  })
})

// ---- layouts ----

describe("a layout", () => {
  const { struct, array, u8, u16, u64, utf8, bytes } = le

  test("is typed: what a field has, and what is left to say of it", () => {
    const S = struct({
      fields: { size: u64.at(0), point: Point.at(8), text: utf8, list: array(u8) },
      layout({ fields: { size, point, text, list } }) {
        expectTypeOf(size.value).toBeBigInt()
        expectTypeOf(point.fields.x.value).toBeNumber()
        // @ts-expect-error it has a place
        expect(() => size.place({ at: 12 })).toThrow(TypeError)
        // @ts-expect-error it has none yet
        expect(() => text.end).toThrow(TypeError)
        // @ts-expect-error misspelled
        expect(() => text.place({ at: 10, sise: 1 })).toThrow(TypeError)
        // @ts-expect-error not a list
        expect(() => text.place({ at: 10, size: 1, length: 1 })).toThrow(TypeError)
        expect(() => text.place({ at: 10 })).toThrow(/text does not say where it ends/)
        const { value, end } = text.place({ at: point.end, size: Number(size.value) })
        expectTypeOf(value).toBeString()
        const placed = list.place({ at: end, length: 1 })
        // @ts-expect-error a list is not a value
        expect(() => placed.value).toThrow(TypeError)
        return placed
      },
    })
    expect(S.read(bytesOf(1, 0, 0, 0, 0, 0, 0, 0, 1, 2, 65, 7))).toEqual({
      size: 1n,
      point: { x: 1, y: 2 },
      text: "A",
      list: [7],
    })
  })

  test("must place every field that is not optional, inside the struct, and say where that ends", () => {
    const read = (at: number, size: number, given: unknown) => () =>
      struct({
        fields: { n: u8.at(0), data: bytes },
        layout({ fields: { data } }) {
          if (0 < size) data.place({ at, size })
          return given as { end: number }
        },
      }).read(bytesOf(1, 2, 3))
    expect(read(1, 2, { end: 3 })()).toEqual({ n: 1, data: bytesOf(2, 3) })
    expect(read(1, 2, undefined)).toThrow(TypeError)
    expect(read(1, 0, { end: 3 })).toThrow(/must place data/)
    for (const wrong of [
      read(1, 3, { end: 3 }),
      read(-1, 2, { end: 3 }),
      read(1, 0.5, { end: 3 }),
    ]) {
      expect(wrong).toThrow(RangeError)
    }
    for (const end of [-1, 4]) expect(read(1, 2, { end })).toThrow(RangeError)
    expect(read(1, 2, { end: 2 })).toThrow(/data ends at 3, but a struct at 2/)
  })

  test("need not say where a struct ends that has a size", () => {
    const S = struct({
      size: 4,
      fields: { n: u8.at(0), data: bytes },
      layout: ({ fields: { n, data }, space }) => void data.place({ at: n.value, to: space }),
    })
    expect(S.read(bytesOf(3, 7, 8, 9))).toEqual({ n: 3, data: bytesOf(9) })
    expect(() => S.read(bytesOf(5, 7, 8, 9))).toThrow(RangeError)
  })

  test("reads what a struct is made from, through any field over the same bytes", () => {
    const S = struct({
      fields: { count: u16.at(0), low: u8.at(0), items: array(u8) },
      layout: ({ fields: { low, items } }) => items.place({ at: 2, length: low.value }),
    })
    // However many bytes that takes
    const items = Array.from({ length: 255 }, (_, i) => i)
    expect(S.read(S.encode({ count: 511, items })).items).toEqual(items)
  })

  test("a struct must say enough when it is declared", () => {
    const a = u8.at(0)
    for (const wrong of [
      // @ts-expect-error nothing says where it ends
      () => struct({ fields: { a } }),
      // @ts-expect-error twice
      () => struct({ open: true, size: 4, fields: { a } }),
      // @ts-expect-error not a type
      () => struct({ size: 4, fields: { a: "u8" } }),
      () => struct({ size: 1, fields: { a: u8 } }),
      () => struct({ size: 1, fields: { a: u16.at(0) } }),
      () => struct({ size: 4, fields: { a: bytes.at(0) } }),
      () => struct({ size: 4, fields: { a: u8.at(0, { optional: true }) } }),
    ]) {
      expect(wrong).toThrow(/./)
    }
  })
})

describe("an open struct", () => {
  const { struct, array, sized, u8, u16, f32 } = le
  /** Whose size alone says which fields it has */
  const Info = struct({
    open: true,
    fields: {
      id: u8.at(0),
      a: u16.at(2, { optional: true }),
      b: u8.at(5, { optional: true }),
    },
  })

  test("ends where its place does, and has the fields that all fit", () => {
    const bytes = bytesOf(1, 2, 3, 0, 5, 6, 7, 8)
    const read = (size: number) => Info.read(bytes.subarray(0, size))
    expect([1, 3].map(read)).toEqual(Array(2).fill({ id: 1, a: undefined, b: undefined }))
    expect([4, 5].map(read)).toEqual(Array(2).fill({ id: 1, a: 3, b: undefined }))
    expect([6, 8].map(read)).toEqual(Array(2).fill({ id: 1, a: 3, b: 6 }))
    expect(() => read(0)).toThrow(RangeError)
    const Required = struct({ open: true, fields: { a: u16.at(0) } })
    expect(() => Required.view(bytesOf(1))).toThrow(RangeError)
    expectTypeOf(Info.view(bytes).a).toEqualTypeOf<number | undefined>()
  })

  test("must have a place that says where it ends", () => {
    expect(() => Info.viewPrefix(bytesOf(1, 2))).toThrow(/does not say where it ends/)
    expect(() => Info.measure(bytesOf(1, 2))).toThrow(/does not say where it ends/)
    expect(() => Info.alloc()).toThrow(RangeError)
    expect(structBytes(Info.alloc({ id: 1 }, 3))).toEqual(bytesOf(1, 0, 0))
    // A size, a stride, or a prefix: a place in a layout is one with a size
    const value = { id: 1, a: 3, b: undefined }
    const S = struct({ size: 5, fields: { info: Info.at(1, { size: 4 }) } })
    expect(S.read(bytesOf(9, 1, 0, 3, 0))).toEqual({ info: value })
    expect(array(Info, { stride: 4 }).read(bytesOf(1, 0, 3, 0))).toEqual([value])
    expect(le.sequence(sized(u8, Info)).read(bytesOf(4, 1, 0, 3, 0))).toEqual([value])
  })

  test("gives its layout the space that there is, to place fields from the end", () => {
    const Profile = struct({
      open: true,
      fields: { count: u16.at(0), heading: field(f32, { optional: true }), results: array(u16) },
      layout({ fields: { count, heading, results }, space }) {
        const at = space - 2 * count.value
        if (6 <= at) heading.place({ at: 2 })
        results.place({ at, length: count.value })
      },
    })
    for (const [header, heading] of [
      [2, undefined],
      [6, 0.5],
    ] as const) {
      const value = { count: 2, heading, results: [1, 2] }
      const bytes = Profile.encode(value, header + 4)
      expect(bytes.subarray(header)).toEqual(bytesOf(1, 0, 2, 0))
      expect(Profile.read(bytes)).toEqual(value)
    }
    expect(() => Profile.encode({ count: 0, heading: 1 }, 2)).toThrow(/^heading is not in this/)
  })
})

// ---- making and checking ----

describe("write", () => {
  test("puts a whole value over whatever was there: what is left out is 0, or as it should be", () => {
    const target = new Uint8Array(18).fill(255)
    // It is not for the value to say what is fixed, or given by finish
    Packet.write(target, { info: { count: 0 }, sum: 9, start: 1 })
    expect(target).toEqual(bytesOf(0x42, 0x52, ...Array<number>(15).fill(0), 0x94))
  })

  test("changes nothing if there is an error, which says where it is", () => {
    const target = packetBytes.slice()
    const wrong = (given: object) => () => Packet.write(target, { ...packetValue, ...given })
    expect(wrong({ points: [{ x: 1 }, { x: 300 }] })).toThrow(/^points\.1\.x: u8 cannot hold 300/)
    expect(wrong({ points: [{ x: 1 }] })).toThrow(/^points has 1 items, but there are 2/)
    expect(wrong({ points: 3 })).toThrow(/^points must be an array/)
    expect(wrong({ names: [] })).toThrow(/^names has 0 items, but there are 2/)
    expect(wrong({ other: 1 })).toThrow(/^other is not a member/)
    expect(wrong({ info: { count: 0 }, points: [], names: [] })).toThrow(/is 18 bytes, not 29/)
    expect(target).toEqual(packetBytes)
  })
})

describe("alloc", () => {
  test("makes a struct from what its layout depends on, to fill in and update", () => {
    const p = Packet.alloc({ info: packetValue.info, names: [{ n: 2 }, { n: 3 }] })
    expect(p).toBeInstanceOf(Packet)
    expect(toObject(p)).toMatchObject({ start: 0x5242, version: 0, sum: 0, tags: [0, 0] })
    assign(p, { ...packetValue, sum: 0 })
    expect(check(p)).toEqual(["sum"])
    expect(update(p)).toBe(p)
    expect(structBytes(p)).toEqual(packetBytes)
  })

  test("takes the values of its fields, and a size only if it does not say that itself", () => {
    type Values = NonNullable<Parameters<typeof Text.alloc>[0]>
    expectTypeOf<Values>().toEqualTypeOf<{
      readonly n?: number | undefined
      readonly text?: string | undefined
    }>()
    // @ts-expect-error misspelled
    expect(() => Text.alloc({ txt: "a" })).toThrow(TypeError)
    // The length is not worked out from the text
    expect(() => Text.alloc({ text: "a" })).toThrow(RangeError)
    expect(() => Text.alloc({ n: 2 }, 4)).toThrow(RangeError)
  })

  test("a layout reads the fixed values of items that are made from nothing", () => {
    const { struct, array, sequence, u8, bytes } = le
    const Chunk = struct({
      fields: { n: u8.at(0, { value: 1 }), data: bytes },
      layout: ({ fields: { n, data } }) => data.place({ at: n.end, size: n.value }),
    })
    const S = struct({
      size: 10,
      fields: {
        apart: array(Chunk).at(0, { length: 2, stride: 3 }),
        together: sequence(Chunk).at(6, { length: 2 }),
      },
    })
    expect(structBytes(S.alloc())).toEqual(bytesOf(1, 0, 0, 1, 0, 0, 1, 0, 1, 0))
  })
})

describe("check and update", () => {
  const { struct, array, u8, bytes } = le

  test("go through all that is in a struct, by path; and read it whatever it holds", () => {
    const Item = struct({
      size: 2,
      fields: { tag: u8.at(0, { value: 7 }), even: u8.at(1) },
      finish: ({ even }) => ({ even: even % 2 === 0 ? even : undefined }),
    })
    const S = struct({
      size: 7,
      fields: {
        items: array(Item).at(0, { length: 2 }),
        zeros: bytes.at(4, { value: new Uint8Array(2) }),
        sum: u8.at(6),
      },
      finish: (_view, all) => ({ sum: sum(all.subarray(0, 6)) }),
    })
    const s = new S(bytesOf(7, 2, 6, 3, 0, 5, 23))
    expect(check(s)).toEqual(["items.1.tag", "items.1.even", "zeros"])
    expect(s.items.item(1).tag).toBe(6)
    // What is in it is written first. Nothing says which even number it should be.
    expect(structBytes(update(s))).toEqual(bytesOf(7, 2, 7, 3, 0, 0, 19))
    expect(check(s)).toEqual(["items.1.even"])
    expect(check(s.items.item(1))).toEqual(["even"])
  })

  test("finish gives values of the struct's own fields", () => {
    const checked = (given: object) => () =>
      check(
        struct({
          size: 3,
          fields: { a: u8.at(0), point: Point.at(1) },
          finish: () => given as { a: number },
        }).alloc(),
      )
    expect(checked({})()).toEqual([])
    expect(checked({ a: 1 })()).toEqual(["a"])
    for (const wrong of [{ b: 0 }, { point: { x: 0 } }]) expect(checked(wrong)).toThrow(TypeError)
  })
})
