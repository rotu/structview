/** @file A draft of types that are values: see docs/design/combinators.md */

import { remainder } from "#src/library-list.ts"
import { check } from "#src/library-views.ts"
import { be, le, type Tools } from "#src/library-tools.ts"
import {
  namespace,
  type ValueReader,
  type ValueWriter,
  type Viewer,
  type Whole,
} from "#src/library.ts"
import type {
  AnyField,
  AnyType,
  ArrayType,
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

const { Point, Text } = namespace(le, ({ struct, u8, utf8 }) => ({
  Point: struct({ size: 2, fields: { x: u8.at(0), y: u8.at(1) } }),
  Text: struct(
    (e) => {
      const n = e.field(u8)
      return { fields: { n, ...e.par({ size: n }, { text: utf8 }) } }
    },
    { init: ({ text = "" }) => ({ n: utf8.sizeOf(text) }) },
  ),
}))

/** Something after its size in bytes */
const Sized = <T extends AnyType>(Type: T) =>
  le.struct((e) => {
    const size = e.field(le.u8)
    return { fields: { size, ...e.par({ size }, { data: Type }) } }
  })

/** A bit of everything */
const { Packet } = namespace(le, ({ struct, array, sequence, u8, u16, u64 }) => {
  const Packet = struct(
    (e) => {
      const [count, size] = [e.field(u8), e.field(u8)]
      const points = e.field(array(Point, { length: count }))
      const tags = e.field(array(u16, { length: 2 }))
      const { names } = e.par({ size }, { names: sequence(Text, { length: count }) })
      return {
        fields: { start: u16, version: u8, count, size, points, tags, names, id: u64, sum: u8 },
      }
    },
    {
      init: ({ names = [] }) => ({
        start: 0x5242,
        size: [...names].reduce((sum, name) => sum + Text.encode(name).length, 0),
      }),
      check: ({ start }) => ({ start: start === 0x5242 }),
    },
  )
  return { Packet }
})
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
  count: 2,
  size: 7,
  version: 2,
  start: 0x5242,
}

// ---- laws: what holds for every type ----

/** A type that says where it ends, the bytes of one, and its value */
type Case = readonly [
  type: Viewer<Struct> & ValueReader<unknown> & ValueWriter<never> & Whole<Struct>,
  bytes: Uint8Array,
  value: unknown,
]
const cases = namespaceOfCases()

function namespaceOfCases(): { readonly [name: string]: Case } {
  const { struct, array, sequence, u8, u16, bytes } = be
  const names = [
    { n: 1, text: "A" },
    { n: 2, text: "BC" },
  ]
  const Names = sequence(Text)
  const Numbers = array(u16)
  const encodedLists = bytesOf(2, 5, 1, 65, 2, 66, 67, 0, 1, 0, 2)
  const listed = { count: 2, size: 5, names, numbers: [1, 2] }

  return {
    "a packet": [Packet as never, packetBytes, packetValue],
    "an array of arrays, whose sizes a field gives, each row padded to an even size": [
      struct((e) => {
        const width = e.field(u8)
        const row = array(u8, { length: width })
        return {
          fields: { width, planes: array(array(row, { length: 2, align: 2 }), { length: 2 }) },
        }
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
      array(
        struct((e) => {
          const count = e.field(u8)
          return { fields: { count, texts: e.field(sequence(Text, { length: count })) } }
        }),
        { length: 3, stride: 5 },
      ),
      bytesOf(1, 1, 97, 0, 0, 0, 0, 0, 0, 0, 2, 2, 98, 99, 0),
      [
        { count: 1, texts: [{ n: 1, text: "a" }] },
        { count: 0, texts: [] },
        {
          count: 2,
          texts: [
            { n: 2, text: "bc" },
            { n: 0, text: "" },
          ],
        },
      ],
    ],
    "a sequence that says which item is the last": [
      struct({ fields: { items: sequence(Text, { until: ({ n }) => n === 0 }), end: u8 } }),
      bytesOf(1, 65, 2, 66, 67, 0, 9),
      { items: [...names, { n: 0, text: "" }], end: 9 },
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
      struct((e) => {
        const [a, b, c] = [e.field(u16), e.field(u8), e.field(u8)]
        return {
          fields: {
            a,
            ...e.par({ size: a }, { raw: bytes }),
            b,
            ...e.par({ size: b }, { point: Point }),
            c,
            ...e.par({ size: c }, { texts: sequence(Text) }),
          },
        }
      }),
      bytesOf(0, 1, 9, 2, 3, 4, 5, 1, 65, 2, 66, 67),
      { a: 1, raw: bytesOf(9), b: 2, point: { x: 3, y: 4 }, c: 5, texts: names },
    ],
    "lists: count from a field, or size, or both": [
      struct((e) => {
        const [count, size] = [e.field(u8), e.field(u8)]
        const names = sequence(Text, { length: count })
        const numbers = array(u16, { length: count })
        return { fields: { count, size, ...e.par({ size }, { names }), numbers } }
      }),
      encodedLists,
      listed,
    ],
    "lists: size from a field, and where the struct ends": [
      struct((e) => {
        const [end, size] = [e.field(u8), e.field(u8)]
        const [inner, outer] = [e.par({ size }, { names: Names }), { numbers: Numbers }]
        return { fields: { end, size, ...inner, ...e.par({ end }, outer) } }
      }),
      bytesOf(11, ...encodedLists.subarray(1)),
      { end: 11, size: 5, names, numbers: [1, 2] },
    ],
    "some together, whose size is before them, with others in it": [
      struct((e) => {
        const [size, n] = [e.field(u8), e.field(u8)]
        const name = e.par({ size: n }, { name: le.utf8 })
        return {
          fields: { size, ...e.par({ size }, e.seq({ n, ...name, id: u16, raw: bytes })), end: u8 },
        }
      }),
      bytesOf(7, 2, 104, 105, 1, 2, 8, 9, 3),
      { size: 7, n: 2, name: "hi", id: 0x102, raw: bytesOf(8, 9), end: 3 },
    ],
    "some that end where numbers before them say": [
      struct((e) => {
        const [w, h] = [e.field(u8), e.field(u8)]
        const pixels = e.par({ size: [w, h, (w, h) => w * h] }, { pixels: bytes })
        return { fields: { w, h, ...pixels, ...e.par({ end: 9 }, { rest: bytes }), end: u8 } }
      }),
      bytesOf(3, 2, 1, 2, 3, 4, 5, 6, 7, 8),
      { w: 3, h: 2, pixels: bytesOf(1, 2, 3, 4, 5, 6), rest: bytesOf(7), end: 8 },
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
  const { struct, array, sequence, u8, u16, utf8 } = le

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
      // @ts-expect-error its size is for its field to say
      () => array(u8, { size: 2 }),
      () => u16.at(0, { size: 1 }),
      () => array(u8, { length: 2 }).at(0, { size: 3 }),
      () => array(u8, { length: 0.5 }),
      () => array(u16, { length: 2, stride: 1 }),
      () => array(u16, { length: 1 }).at(0, { size: 4 }),
    ]) {
      expect(wrong).toThrow(/./)
    }
  })

  test("a struct that says itself where it ends can be given the size that has to be", () => {
    const S = struct({ fields: { text: Text.at(0, { size: 3 }), end: u8.at(3) } })
    expect(S.encode({ text: { text: "AB" }, end: 9 })).toEqual(bytesOf(2, 65, 66, 9))
    expect(S.read(bytesOf(2, 65, 66, 9))).toMatchObject({ text: { text: "AB" }, end: 9 })
    expect(() => S.view(bytesOf(1, 65, 66, 9)).text).toThrow(
      /^text: Text is 2 bytes, but should be 3/,
    )
    expect(() => S.encode({ text: { text: "A" } })).toThrow(/^text: Text is 2 bytes, but/)
  })

  test("a list can leave space after it, if something says where its last item is", () => {
    const Padded = array(sequence(Text, { length: 1 }), { length: 2, stride: 4 })
    const value = [[{ n: 1, text: "A" }], [{ n: 2, text: "BC" }]]
    const bytes = bytesOf(1, 65, 0, 0, 2, 66, 67, 0)
    expect(Padded.read(bytes)).toEqual(value)
    expect(Padded.encode(value)).toEqual(bytes)
    expect(check(Padded.view(bytes))).toEqual([])
    const Ended = sequence(u8, { length: 3, until: (n) => n === 0 })
    expect(check(Ended.view(bytesOf(1, 0, 9)))).toEqual([])
    expect(check(sequence(u8, { length: 2 }).view(bytesOf(1, 0, 9)))).toEqual([""])
  })

  test("a number that two lists go by cannot change after the first", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      return { fields: { n, xs: array(u8, { length: n }), ys: array(u8, { length: n }) } }
    })
    expect(S.encode({ xs: [1, 2] })).toEqual(bytesOf(2, 1, 2, 0, 0))
    // There is space for three in the first by then
    expect(() => S.encode({ n: 3, ys: [1, 2] })).toThrow(/ys: It needs n to be 2, but it is 3/)
    expect(() => S.encode({ ys: [1, 2] })).toThrow(/ys: It needs n to be 2, but it is 0/)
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
    expect(() => array(u8, { length: 1 }).encode([1.5])).toThrow(RangeError)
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
    const nibble = (from: number) => le.bits(1, { from, count: 4 })
    const S = struct({
      size: 1,
      fields: { version: nibble(4).at(0), size: nibble(0).at(0) },
    })
    expect(S.encode({ version: 4, size: 5 })).toEqual(bytesOf(0x45))
    const s = new S(bytesOf(0x15))
    s.version = 4
    expect(structBytes(s)).toEqual(bytesOf(0x45))

    const hex = le.basic({ size: 1, get: (dv, at) => dv.getUint8(at).toString(16) })
    const Hex = struct({ size: 1, fields: { a: hex.at(0) } })
    expect(Hex.read(bytesOf(255))).toEqual({ a: "ff" })
    const h = Hex.alloc()
    // @ts-expect-error it has no set
    expect(() => (h.a = "0")).toThrow(TypeError)
    // What it is in can be written, but for that
    expect(Hex.encode({})).toEqual(bytesOf(0))
    expect(() => Hex.encode({ a: "ff" })).toThrow(/^a: .* cannot be written/)
    expect(() => array(Hex, { length: 1 }).encode([{ a: "ff" }])).toThrow(
      /^0\.a: .* cannot be written/,
    )
  })
})

describe("a type by itself", () => {
  const { struct, array, u8, u16, utf8 } = le
  const { Texts } = namespace(le, () => ({
    Texts: struct((e) => {
      const count = e.field(u16)
      return { fields: { count, texts: e.field(le.sequence(Text, { length: count })) } }
    }),
  }))

  test("says how many bytes it takes, and takes no others", () => {
    expect(Texts.measure(bytesOf(1))).toBeGreaterThan(1)
    expect(Texts.measure(bytesOf(1, 0, 2, 97, 98, 99))).toBe(5)
    expect(() => Texts.read(bytesOf(1, 0, 2, 97))).toThrow(/text: .* needs 2 bytes, but only 1/)
    expect(() => Texts.read(bytesOf(0, 0, 9))).toThrow(/Texts is 2 bytes, but it is given 3/)
    const Name = Sized(utf8)
    expect(() => Name.write(bytesOf(0, 0), { data: "abc" })).toThrow(RangeError)
    expect(() => Name.encode({ data: "a".repeat(256) })).toThrow(RangeError)
  })

  test("does not give its name to the types it is made of", () => {
    expect(() => u8.at(0, { size: 2 })).toThrow(/u8 is 1 bytes, but should be 2/)
    const byte = le.basic({ size: 1, get: (dv, at) => dv.getUint8(at) })
    namespace(le, () => ({ Bytes: array(byte) }))
    expect(() => byte.at(0, { size: 2 })).toThrow(/a value is 1 bytes, but should be 2/)
    // @ts-expect-error
    expect(() => utf8.at(0, { length: 2 })).toThrow(/A field does not take length/)
  })
})

describe("a struct", () => {
  const { struct, array, sequence, u8, u16, u32, utf8, bytes, i16 } = le
  const Chunk = struct((e) => {
    const length = e.field(u32)
    const type = e.field(utf8, { size: 4 })
    return { fields: { length, type, ...e.par({ size: length }, { items: utf8 }) } }
  })
  const encoded = bytesOf(4, 0, 0, 0, 84, 69, 88, 84, 104, 0xc3, 0xa9, 121)

  test("has its fields in order, but for those that say where they are, and ends where the last of all does", () => {
    const Header = struct({
      fields: { Point: Point.at(6), kind: u8, length: u16, name: utf8.at(3, { size: 3 }) },
    })
    const bytes = bytesOf(1, 2, 0, 97, 98, 99, 3, 4)
    const value = { kind: 1, length: 2, name: "abc", Point: { x: 3, y: 4 } }
    expect(Header.encode(value)).toEqual(bytes)
    expect(Header.read(bytes)).toEqual(value)
    expectTypeOf(new Header(bytes).length).toEqualTypeOf<number>()
    // It always has that size, so it can be an item
    expect(array(Header).view(new Uint8Array(16)).length).toBe(2)
    // There can be holes, and fields that overlap; and a size can leave one at the end
    const S = struct({ size: 9, fields: { a: u32, low: u8.at(0), b: u8.at(6), c: u8 } })
    const read = S.read(bytesOf(1, 2, 0, 0, 5, 0, 3, 4, 5))
    expect(read).toEqual({ a: 513, low: 1, b: 3, c: 5 })
    expect(Object.keys(read)).toEqual(["a", "low", "b", "c"])
  })

  test("a number with a place can be of any other field, wherever each is declared", () => {
    const S = struct((e) => {
      const size = e.field(u8, { at: 1 })
      return { fields: { word: u16, ...e.par({ size }, { data: bytes }), size } }
    })
    const encoded = bytesOf(7, 2, 5, 6)
    expect(S.encode({ size: 2, data: bytesOf(5, 6) })).toEqual(bytesOf(0, 2, 5, 6))
    expect(S.read(encoded)).toEqual({ data: bytesOf(5, 6), word: 0x207, size: 2 })
    // One whose type takes a number has its place after those that have none of their own
    const Late = struct((e) => {
      const n = e.field(u8)
      const items = e.field(array(u8, { length: n }), { at: 2 })
      return { fields: { items, mark: u8, n } }
    })
    expect(Late.encode({ items: [5, 6], mark: 1 })).toEqual(bytesOf(1, 2, 5, 6))
    expect(Late.read(bytesOf(1, 1, 5))).toEqual({ items: [5], mark: 1, n: 1 })
    expect(() => Late.view(bytesOf(1, 2, 5))).toThrow(/items: .* needs 2 bytes, but only 1/)
  })

  test("a number that says a size can have others between them", () => {
    expect(Chunk.encode({ length: 4, type: "TEXT", items: "héy" })).toEqual(encoded)
    const value = Chunk.read(encoded)
    expect(value).toEqual({ length: 4, type: "TEXT", items: "héy" })
    expectTypeOf(value.length).toEqualTypeOf<number>()
    expectTypeOf(value.items).toEqualTypeOf<string>()
    // It is of the size that it was read with, whatever is there now
    expect(Chunk.encode({ ...value, items: "x" })).toEqual(
      bytesOf(...encoded.subarray(0, 8), 120, 0, 0, 0),
    )
    expect(Chunk.measure(encoded.subarray(0, 4))).toBe(12)
    expect(() => Chunk.read(encoded.subarray(0, 11))).toThrow(
      /items: e\.par needs 4 bytes, but only 3/,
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
      const names = e.field(sequence(Text, { length: count }))
      const size = e.field(u8)
      const { data } = e.par({ size }, { data: array(i16) })
      const total = e.field(u8)
      const points = e.field(array(Point, { length: total }))
      return { fields: { size, count, names, total, data, points } }
    })
    const texts = [
      { n: 1, text: "a" },
      { n: 2, text: "bc" },
    ]
    const value = { size: 4, names: texts, data: [1, -1], points: [{ x: 1, y: 2 }] }
    const all = bytesOf(4, 2, 0, 1, 97, 2, 98, 99, 1, 1, 0, 255, 255, 1, 2)
    expect(S.encode(value)).toEqual(all)
    expect(S.read(all)).toEqual({ ...value, count: 2, total: 1 })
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
      return { fields: { kind: u8, end, ...e.par({ end }, { data: bytes }), tail: u8 } }
    })
    expect(S.encode({ kind: 1, end: 4, data: bytesOf(5, 6), tail: 9 })).toEqual(
      bytesOf(1, 4, 5, 6, 9),
    )
    expect(S.read(bytesOf(1, 3, 5, 9))).toEqual({ kind: 1, end: 3, data: bytesOf(5), tail: 9 })
    expect(() => S.read(bytesOf(1, 1, 5, 9))).toThrow(/data: The size of .* is -1/)
    // The struct ends where the last of them does, if that has a place too
    const Over = struct(() => ({ fields: { wide: u32.at(0), text: Text } }))
    expect(Over.read(bytesOf(1, 65, 2, 3))).toMatchObject({ text: { text: "A" } })
    expect(Over.measure(bytesOf(1, 65))).toBe(4)
    expect(Over.measure(bytesOf(4, 65))).toBe(5)
    const Mixed = struct({ fields: { word: u16, text: Text.at(3), low: u8.at(1), next: u8 } })
    expect(Mixed.read(bytesOf(1, 2, 9, 1, 65))).toEqual({
      word: 0x201,
      text: { n: 1, text: "A" },
      low: 2,
      next: 9,
    })
  })

  test("is a type like any other, with the same size if its fields have", () => {
    const Fixed = struct(() => ({ fields: { a: u8, b: u16 } }))
    expect(array(Fixed).view(new Uint8Array(6)).length).toBe(2)
    const Of = <T extends AnyType>(Item: T) =>
      struct((e) => {
        const n = e.field(u8)
        const items = e.field(array(Item, { length: n }))
        return { fields: { n, kind: u8, items } }
      })
    const read = Of(u16).read(bytesOf(1, 1, 5, 0))
    expectTypeOf(read.items).toEqualTypeOf<number[]>()
    expect(read).toEqual({ n: 1, kind: 1, items: [5] })
  })

  test("a number can say where a field starts, by where what is before it ends", () => {
    const S = struct((e) => {
      const start = e.field(u8)
      return { fields: { start, ...e.par({ end: start }, { gap: bytes }), value: u16 } }
    })
    const read = { start: 3, gap: bytesOf(0, 0), value: 0x107 }
    expect(S.read(bytesOf(3, 0, 0, 7, 1))).toEqual(read)
    expect(S.encode({ start: 3, value: 0x107 })).toEqual(bytesOf(3, 0, 0, 7, 1))
    // It is not worked out, even if there is nothing before that
    expect(() => S.encode({ value: 5 })).toThrow(/^gap: The size of e\.par is -1/)
    expect(() => S.view(bytesOf(0, 5, 0))).toThrow(/^gap: The size of e\.par is -1/)
  })

  test("a number can say the count, or the size, of each item of a list", () => {
    const S = struct((e) => {
      const size = e.field(u8)
      const count = e.field(u8)
      const names = array(utf8, { length: count, stride: size })
      const width = e.field(u8)
      const total = e.field(u8)
      const { rows } = e.par({ size: total }, { rows: sequence(sequence(Text, { length: width })) })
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
    expect(S.encode({ total: 7, names, rows })).toEqual(encoded)
    expect(S.read(encoded)).toEqual({ size: 2, count: 3, width: 2, total: 7, names, rows })
    expect(() => S.encode({ names: ["ab", "abc"] })).toThrow(/names.1/)
  })

  test("a number can say how far apart the items of a list are, which can be more than they take", () => {
    const S = struct((e) => {
      const [stride, width] = [e.field(u8), e.field(u8)]
      const rows = array(array(u8, { length: width }), { length: 2, stride })
      return { fields: { stride, width, rows } }
    })
    const rows = [[1, 2], [3, 4]] // prettier-ignore
    expect(S.encode({ rows })).toEqual(bytesOf(2, 2, 1, 2, 3, 4))
    // One that is given is used, so what is read is written the same
    const padded = bytesOf(3, 2, 1, 2, 0, 3, 4, 0)
    expect(S.read(padded)).toEqual({ stride: 3, width: 2, rows })
    expect(S.encode(S.read(padded))).toEqual(padded)
    expect(() => S.read(bytesOf(1, 2, 1, 2, 3, 4))).toThrow(
      /rows: The stride of an array must be at least 2/,
    )
    // One whose items do not say how large they are has to be given
    const Block = struct((e) => ({ fields: { kind: u8, data: e.rest(bytes) } }))
    const Blocks = struct((e) => {
      const stride = e.field(u8)
      return { fields: { stride, blocks: array(Block, { length: 1, stride }) } }
    })
    expect(Blocks.encode({ stride: 3, blocks: [{ kind: 1 }] })).toEqual(bytesOf(3, 1, 0, 0))
    expect(() => Blocks.encode({ blocks: [{ kind: 1 }] })).toThrow(
      /blocks: stride must be given, since the stride of an array depends on it/,
    )
  })

  test("only a list that says where it ends can be made, or found, without being given its size", () => {
    const isLast = (n: number) => n === 0
    const whole = [
      array(u8, { length: 2 }),
      sequence(u8, { length: 2 }),
      sequence(u8, { until: isLast }),
    ]
    for (const list of whole) {
      expect(list.encode([1, 0])).toEqual(bytesOf(1, 0))
      expect([...list.viewPrefix(bytesOf(1, 0, 3))]).toEqual([1, 0])
      expect(list.measure(bytesOf(1, 0, 3))).toBe(2)
    }
    for (const list of [array(u8), array(u8, { stride: 1 }), sequence(u8)]) {
      for (const name of ["encode", "viewPrefix", "measure"]) expect(name in list).toBe(false)
      const bytes = new Uint8Array(2)
      list.write(bytes, [1, 0])
      expect(list.read(bytes)).toEqual([1, 0])
    }
    // @ts-expect-error it does not say how many
    expect(() => array(u8, { stride: 1 }).encode([1])).toThrow(TypeError)
    // @ts-expect-error nor does this
    expect(() => sequence(u8).encode([1])).toThrow(TypeError)
    // A field that says how many there are is written from it, and not one that says a size
    const Counted = struct((e) => {
      const [count, size] = [e.field(u8), e.field(u8)]
      const items = array(u8, { length: count })
      return { fields: { count, size, items, ...e.par({ size }, { rest: array(u8) }) } }
    })
    expect(Counted.encode({ size: 2, items: [5], rest: [6, 7] })).toEqual(bytesOf(1, 2, 5, 6, 7))
  })

  test("a list of what has no size needs no stride if it is empty", () => {
    expect(array(utf8).read(bytesOf())).toEqual([])
    expect(array(utf8, { length: 0 }).encode([])).toEqual(bytesOf())
    expect(() => array(utf8).read(bytesOf(65))).toThrow(/does not say where it ends/)
  })

  test("a list that takes a number from a field is only for the struct of that field", () => {
    let list: ArrayType<typeof u8> | undefined
    const S = struct((e) => {
      const n = e.field(u8)
      list = array(u8, { length: n })
      // It can be more than one field
      return { fields: { n, a: list, b: list } }
    })
    expect(S.read(bytesOf(2, 3, 4, 5, 6))).toEqual({ n: 2, a: [3, 4], b: [5, 6] })
    expect(S.encode({ n: 2, a: [3, 4], b: [5, 6] })).toEqual(bytesOf(2, 3, 4, 5, 6))
    expect(S.encode({ n: 1, a: [3] })).toEqual(bytesOf(1, 3, 0))

    const alone = /depends on a field of a struct/
    const items = list!
    expect(() => items.view(bytesOf(1, 2))).toThrow(alone)
    expect(() => items.read(bytesOf(1, 2))).toThrow(alone)
    expect(() => items.encode([1, 2])).toThrow(alone)
    expect(() => array(items, { length: 2 }).view(bytesOf(1, 2))).toThrow(alone)
    const other = /a: It depends on a field that was not made by the "e" of the same struct/
    expect(() => struct({ fields: { a: items } })).toThrow(other)
    expect(() => struct((e) => ({ fields: { n: u8, a: e.field(items) } }))).toThrow(other)
    expect(() => struct((e) => ({ fields: { a: array(u8, { length: e.field(u8) }) } }))).toThrow(
      /a: It depends on a field that is not in its struct/,
    )
  })

  test("a number can be of more than one field, which must agree", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      const xs = e.field(array(u8, { length: n }))
      const grid = array(array(u8, { length: n }), { length: n })
      return { fields: { n, xs, grid } }
    })
    const value = { n: 2, xs: [1, 2], grid: [[3, 4], [5, 6]] } // prettier-ignore
    expect(S.encode(value)).toEqual(bytesOf(2, 1, 2, 3, 4, 5, 6))
    expect(S.read(bytesOf(2, 1, 2, 3, 4, 5, 6))).toEqual(value)
    // What nothing is given for is room for as many
    expect(S.encode({ xs: [1, 2] })).toEqual(bytesOf(2, 1, 2, 0, 0, 0, 0))
    expect(() => S.encode({ xs: [1], grid: value.grid })).toThrow(
      /grid: It needs n to be 2, but it is 1/,
    )
    expect(() => S.encode({ xs: [1, 2], grid: [[1], [2]] })).toThrow(/n to be 1, but it is 2/)
  })

  test("some fields can take less than what is there for them", () => {
    const Far = struct((e) => {
      const n = e.field(u8)
      return { fields: { ...e.par({ size: 3 }, { n }), ...e.par({ size: n }, { data: bytes }) } }
    })
    expect(Far.encode({ n: 2, data: bytesOf(7, 8) })).toEqual(bytesOf(2, 0, 0, 7, 8))
    expect(Far.read(bytesOf(1, 0, 0, 7)).data).toEqual(bytesOf(7))
    // Such as those of a later version, whose size is written again as it was
    const Header = struct((e) => {
      const size = e.field(u8)
      return { fields: { size, ...e.par({ size }, e.seq({ a: u8, b: u8 })), next: u8 } }
    })
    const longer = bytesOf(4, 1, 2, 3, 4, 9)
    expect(Header.read(longer)).toEqual({ size: 4, a: 1, b: 2, next: 9 })
    expect(Header.encode(Header.read(longer))).toEqual(bytesOf(4, 1, 2, 0, 0, 9))
    expect(Header.encode({ size: 2, a: 1 })).toEqual(bytesOf(2, 1, 0, 0))
    // The size of what is in it is not a guess at that
    expect(() => Header.encode({ next: 9 })).toThrow(/^a: u8 needs 1 bytes, but only 0 are left/)
    expect(() => Header.view(bytesOf(1, 1, 9))).toThrow(/^b: u8 needs 1 bytes, but only 0 are left/)
    expect(() => Header.encode({ size: 1, b: 1 })).toThrow(/^b: u8 needs 1 bytes, but only 0/)
  })

  test("a size is not worked out from what has it, whether a number says it or a function does", () => {
    const S = struct((e) => {
      const words = e.field(u8)
      return { fields: { words, ...e.par({ size: [words, (n) => n * 2] }, { data: bytes }) } }
    })
    expect(S.encode({ words: 1, data: bytesOf(5, 6) })).toEqual(bytesOf(1, 5, 6))
    expect(S.encode({ words: 1 })).toEqual(bytesOf(1, 0, 0))
    expect(() => S.encode({ data: bytesOf(5, 6) })).toThrow(
      /^data: words must be given, since the size of e\.par depends on it/,
    )
    expect(() => S.encode({ words: 2, data: bytesOf(5, 6) })).toThrow(
      /^data: It is 4 bytes, but its value is 2/,
    )
    // An `init` can say it: that of `Text` asks its type how many bytes the text takes
    expect(Text.encode({ text: "é" })).toEqual(bytesOf(2, 0xc3, 0xa9))
    const Data = Sized(bytes)
    expect(() => Data.encode({ data: bytesOf(5) })).toThrow(
      /^data: size must be given, since the size of e\.par depends on it/,
    )
    expect(() => Data.encode({ size: 1, data: bytesOf(5, 6) })).toThrow(/^data: It is 1 bytes, but/)
    const half = struct((e) => {
      const n = e.field(u8)
      return { fields: { n, ...e.par({ size: [n, (n) => n / 2] }, { data: bytes }) } }
    })
    expect(() => half.view(bytesOf(1, 0))).toThrow(/^data: The size of e\.par is 0\.5/)
  })

  test("the fields made for it are not for another", () => {
    let kept!: Field<BasicOf<number, true>>
    const S = struct((e) => {
      kept = e.field(u8)
      return { size: 1, fields: { kept } }
    })
    expect(S.read(bytesOf(1))).toEqual({ kept: 1 })
    const message = /made for another struct/
    expect(() => struct({ fields: { kept } })).toThrow(message)
    expect(() => struct(() => ({ fields: { kept } }))).toThrow(message)
    // One in another has an "e" of its own
    const outer = (use: (outer: FieldMaker, n: typeof kept, inner: FieldMaker) => AnyField) => () =>
      struct((e) => {
        const n = e.field(u8)
        const Inner = struct((inner) => ({ fields: { data: use(e, n, inner) } }))
        return { fields: { n, inner: e.field(Inner, { size: 1 }) } }
      }).read(bytesOf(1, 1))
    expect(outer((_, n) => n)).toThrow(message)
    expect(outer((_, n, inner) => inner.par({ size: n }, { data: bytes }).data)).toThrow(
      /"e" of the same/,
    )
    expect(outer((e) => e.rest(bytes))).toThrow(message)
    expect(outer((_, _n, inner) => inner.rest(bytes))()).toEqual({
      n: 1,
      inner: { data: bytesOf(1) },
    })
  })

  test("what is wrong with it is found as it is declared", () => {
    let made!: FieldMaker
    struct((maker) => ({ fields: { a: (made = maker).field(u8) } }))
    const e = ((type: any, options: any) => made.field(type, options)) as FieldMaker["field"]
    const kept = e(u8)
    for (const [wrong, message] of [
      [
        () => struct((e) => ({ fields: e.par({ size: e.field(u8) }, { text: utf8 }) })),
        /text: It depends on a field that is not in its struct/,
      ],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { ...e.par({ size: n }, { text: utf8 }), n } }
          }),
        /text: It must be after n/,
      ],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { n, m: n } }
          }),
        /m is the same field as n/,
      ],
      [() => struct((e) => ({ fields: e.par({ size: u8 }, { text: utf8 }) })), /or a field that/],
      // A field made apart is in no struct, so it is not known which it is of
      [
        () => struct((e) => ({ fields: e.par({ size: u8.at(0) }, { text: utf8 }) })),
        /the same struct/,
      ],
      [() => struct((e) => ({ fields: { a: e.rest(bytes), b: u8 } })), /must be last/],
      [
        () => struct((e) => ({ size: 4, fields: { a: e.rest(bytes) } })),
        /A struct with a size has no/,
      ],
      [() => struct((e) => ({ fields: { a: e.rest(u8) } })), /a: .* says itself where it ends/],
      [() => struct(() => ({ fields: { text: utf8 } })), /text: .* does not say where it ends/],
      [
        () => struct(() => ({ fields: { t: Text, text: utf8 } })),
        /text: .* does not say where it ends/,
      ],
      // @ts-expect-error a list has a length, and not a field
      [() => e(array(u8), { length: kept }), /A field does not take length/],
      // @ts-expect-error it is a struct, and not a number
      [() => made.par({ size: e(Point) }, { a: u8 }), /does not hold a number/],
      // @ts-expect-error a container has that, and not a field
      [() => e(utf8, { size: kept }), /The size of a field is a number: .* of an e\.par/],
      // @ts-expect-error a list has an align, and not a field
      [() => e(utf8, { size: 4, align: 4 }), /A field does not take align/],
      [() => array(u8, { stride: 2, align: 2 }), /a stride or an align, and not both/],
      [() => array(u8, { align: 0 }), /multiple of 0/],
      [() => array(u8, { length: u8 }), /or a field that holds one/],
      [() => struct({ fields: { b: u8, 1: u8 } }), /its order is lost/],
      [() => struct({ size: 2, fields: { a: u8.at(-1) } }), /^The offset of u8 is -1/],
      [() => struct({ size: 2, fields: { a: u8.at(0.5) } }), /^The offset of u8 is 0.5/],
      [
        () => struct({ fields: { a: array(array(u8), { length: 2 }) } }),
        /a: .* does not say where it/,
      ],
      [() => struct({ size: 1, fields: { a: u16 } }), /a: It ends at 2, but its struct at 1/],
      // Whatever its bytes hold
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { size: 2, fields: { n, ...e.par({ size: n }, { text: utf8 }), end: u16 } }
          }),
        /end: It ends at 3 or after, but its struct at 2/,
      ],
      [() => struct({ size: 4, fields: { a: bytes.at(0) } }), /a: .* does not say where it ends/],
      // @ts-expect-error not a type
      [() => struct({ fields: { a: "u8" } }), /a has no type/],
      // @ts-expect-error a field is not a type: it has its place in one struct
      [() => array(kept), /not a field/],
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
  expect(() => Text.read(bytesOf(2, 65))).toThrow(/^Text\.text: .* needs 2 bytes, but only 1/)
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
  })

  test("keeps its fields where they were when it was made", () => {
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
  })

  test("a sequence can end before its place does", () => {
    const Ended = sequence(u8, {
      until: (n) => {
        expectTypeOf(n).toEqualTypeOf<number>()
        return n === 0
      },
    })
    const view = Ended.view(bytesOf(5, 9, 0, 7, 8))
    expect([...view]).toEqual([5, 9, 0])
    expect(remainder(view)).toEqual(bytesOf(7, 8))
    // or with it
    expect(Ended.read(bytesOf(5, 9))).toEqual([5, 9])
    expect(Ended.measure(bytesOf(5, 9))).toBeGreaterThan(2)
  })

  test("a count and a size must agree: check reports it for a sequence", () => {
    const S = Sized(sequence(Text, { length: 1 }))
    const s = S.view(bytesOf(3, 1, 65, 9))
    expect([check(s), [...s.data].length, remainder(s.data)]).toEqual([["data"], 1, bytesOf(9)])
    expect(() => array(u8, { length: 1 }).read(bytesOf(1, 1))).toThrow(RangeError)
  })

  test("a count can be anything: it is an error before anything is read", () => {
    const Many = struct((e) => {
      const count = e.field(le.i32)
      return { fields: { count, all: e.field(array(le.u16, { length: count })) } }
    })
    const read =
      (...count: number[]) =>
      () =>
        sequence(Many, { length: 1 }).read(bytesOf(...count))
    expect(read(255, 255, 255, 127)).toThrow(/needs 4294967294 bytes/)
    expect(read(255, 255, 255, 255)).toThrow(/is -1, which is not a non-negative integer/)
  })
})

const write = <V>(type: ValueWriter<V>, size: number, value: NoInfer<V>) => {
  const bytes = new Uint8Array(size)
  type.write(bytes, value)
  return bytes
}

describe("the rest of a struct", () => {
  const { struct, array, sequence, u8, u16, bytes } = le
  const Block = struct((e) => ({ fields: { kind: u8, data: e.rest(bytes) } }))

  test("is what the other fields leave of its place", () => {
    for (const data of [bytesOf(), bytesOf(2, 3)]) {
      const all = bytesOf(1, ...data)
      expect(Block.read(all)).toEqual({ kind: 1, data })
      expect(write(Block, all.length, { kind: 1, data })).toEqual(all)
      const framed = bytesOf(all.length, ...all)
      expect(Sized(Block).read(framed)).toEqual({ size: all.length, data: { kind: 1, data } })
      expect(Sized(Block).encode({ size: all.length, data: { kind: 1, data } })).toEqual(framed)
    }
    expect(() => Block.view(bytesOf())).toThrow(RangeError)
    expect(() => write(Block, 3, { kind: 1, data: bytesOf(1) })).toThrow(/2 bytes, but its value/)
    expect(structBytes(Block.alloc({ kind: 1 }, 3))).toEqual(bytesOf(1, 0, 0))
    expectTypeOf(Block.view(bytesOf(1)).data).toEqualTypeOf<Uint8Array>()
  })

  test("leaves it to something else to say where the struct ends", () => {
    for (const name of ["encode", "measure", "viewPrefix"]) expect(name in Block).toBe(false)
    // @ts-expect-error nothing says its size
    expect(() => Block.encode({ kind: 1 })).toThrow(TypeError)
    // @ts-expect-error so it needs one
    expect(() => Block.alloc()).toThrow(/does not say where it ends/)
    expect(Sized(Block).encode({ size: 3, data: { kind: 1 } })).toEqual(bytesOf(3, 1, 0, 0))
    expect(() => sequence(Block, { length: 1 }).encode([{ kind: 1 }])).toThrow(
      /does not say where it ends/,
    )
    const Blocks = array(Block, { length: 2, stride: 2 })
    const blocks = [1, 2].map((kind) => ({ kind, data: bytesOf(9) }))
    expect(Blocks.encode(blocks)).toEqual(bytesOf(1, 9, 2, 9))
    expect(Blocks.read(bytesOf(1, 9, 2, 9))).toEqual(blocks)
  })

  test("can be a list whose items take a number from before it", () => {
    const S = struct((e) => {
      const width = e.field(u8)
      return { fields: { width, rows: e.rest(array(array(u8, { length: width }))) } }
    })
    const rows = [
      [1, 2],
      [3, 4],
    ]
    expect(Sized(S).encode({ size: 5, data: { rows } })).toEqual(bytesOf(5, 2, 1, 2, 3, 4))
    expect(S.read(bytesOf(2, 1, 2, 3, 4)).rows).toEqual(rows)
  })

  test("can be a list, whose items fill it", () => {
    const List = struct((e) => ({ fields: { kind: u8, items: e.rest(array(u16)) } }))
    expect(List.read(bytesOf(1, 2, 0, 3, 0))).toEqual({ kind: 1, items: [2, 3] })
    expect(Sized(List).encode({ size: 5, data: { kind: 1, items: [2, 3] } })).toEqual(
      bytesOf(5, 1, 2, 0, 3, 0),
    )
    expect(List.read(bytesOf(0))).toEqual({ kind: 0, items: [] })
    expect(() => List.read(bytesOf(1, 1))).toThrow(RangeError)
  })

  test("is not looked into before it is asked for, nor is any whose size another says", () => {
    const S = struct((e) => {
      const size = e.field(u8)
      return { fields: { size, ...e.par({ size }, { text: Text }), sum: u8 } }
    })
    const good = bytesOf(2, 1, 65, 9)
    expect(S.read(good)).toEqual({ size: 2, text: { n: 1, text: "A" }, sum: 9 })
    expect(check(S.view(good))).toEqual([])
    // Its text does not fit in it, or does not fill it, and the others are there still
    for (const n of [7, 0]) {
      const view = S.view(bytesOf(2, n, 65, 9))
      expect([view.size, view.sum]).toEqual([2, 9])
      expect(() => view.text).toThrow(RangeError)
      expect(check(view)).toEqual(["text"])
    }
    // Nothing is made that cannot be read
    expect(() => S.encode({ size: 3 })).toThrow(/^text: Text is 1 bytes, but should be 3/)
    // Where it ends is looked at, since that is where the next one starts
    expect(() => S.view(bytesOf(9, 1, 65))).toThrow(/^text: .* needs 9 bytes, but only 2 are left/)
  })

  test("is reported by check if it cannot be read, as are the items of a list", () => {
    const wrong = bytesOf(1, 65, 7, 65)
    expect(check(array(Text, { length: 2, stride: 2 }).view(wrong))).toEqual(["1"])
    expect(check(sequence(Text).view(wrong))).toEqual(["1"])
    expect(check(Sized(Sized(Text)).view(bytesOf(3, 2, 7, 65)))).toEqual(["data.data"])
    const Rest = struct((e) => ({ fields: { items: e.rest(array(u16)) } }))
    expect(check(Rest.view(bytesOf(1, 0, 2)))).toEqual(["items"])
  })

  test("ends where it says itself, if that is always the same, and there can be more after it", () => {
    const Fixed = struct({ fields: { mark: u8 } })
    expect(Sized(Fixed).encode({ size: 1, data: { mark: 7 } })).toEqual(bytesOf(1, 7))
    expect(Sized(Fixed).read(bytesOf(2, 7, 0))).toEqual({ size: 2, data: { mark: 7 } })
  })
})

describe("containers", () => {
  const { struct, array, u8, u16, utf8, bytes } = le

  test("have the fields that they are given, as the struct has them", () => {
    let other!: { readonly n: Field<BasicOf<number, true>> }
    struct((e) => ({ fields: (other = e.seq({ n: u8 })) }))
    const by = (declare: (e: FieldMaker, n: Field<BasicOf<number, true>>) => object) => () =>
      struct((e) => ({ fields: declare(e, e.field(u8)) as {} }))
    const together = /a is in e\.(seq|par), whose fields the struct must have together/
    for (const [wrong, message] of [
      [by((e) => ({ a: e.par({ size: 2 }, { a: u8, b: u8 }).a })), together],
      [
        by((e) => {
          const { a, b } = e.par({ size: 2 }, { a: u8, b: u8 })
          return { a, n: u8, b }
        }),
        together,
      ],
      [
        by((e) => {
          const { a, b } = e.par({ size: 2 }, { a: u8, b: u8 })
          return { b, a }
        }),
        /b is in e\.par, .* in the same order/,
      ],
      [by((e, n) => ({ n, ...e.seq({ m: n }) })), /m is the same field as n/],
      [by((e) => e.seq({ a: other.n })), /a is a field that was made for another struct/],
      [by((e) => e.seq({ a: u8.at(1) })), /a has a place of its own, so it cannot be in e\.seq/],
      [
        by((e) => e.par({ size: 4 }, { a: e.rest(bytes) })),
        /a is the rest of its struct, and not of e\.par/,
      ],
      [by((e) => e.par({ size: 4 }, {})), /e\.par is given fields, by name/],
      // @ts-expect-error they have no names
      [by((e, n) => e.par({ size: 1 }, n)), /e\.par is given fields, by name/],
      // @ts-expect-error it has none
      [by((e) => e.par({ a: u8 })), /e\.par is given fields, by name/],
      // @ts-expect-error not a type
      [by((e) => e.seq({ a: "u8" })), /a has no type/],
    ] as const) {
      expect(wrong).toThrow(message)
    }
  })

  test("have one bound, from what is before them and always there", () => {
    const by = (declare: (e: FieldMaker, n: Field<BasicOf<number, true>>) => object) => () =>
      struct((e) => ({ fields: declare(e, e.field(u16)) as {} }))
    const inPar = /^a: It depends on n, which is in parallel with others/
    const a = { a: u16 }
    for (const [wrong, message] of [
      // @ts-expect-error it has no bound
      [by((e) => e.par({}, a)), /e\.par is given its size, or where it ends/],
      // @ts-expect-error nor has this
      [by((e) => e.par(undefined, a)), /e\.par is given its size, or where it ends/],
      // @ts-expect-error it has two
      [by((e) => e.par({ size: 1, end: 2 }, a)), /e\.par is given its size, or where it ends/],
      [by((e) => e.par({ size: 2, to: 1 } as never, a)), /e\.par does not take to/],
      [by((e) => e.par({ size: -1 }, a)), /The size of e\.par is -1/],
      [by((e) => e.par({ size: 1 }, a)), /^a: It ends at 2, but the e\.par that it is in at 1/],
      [by((e) => e.par({ size: 1 }, e.bitfields(2, { a: 0, b: 1 }))), /^a: It ends at 2, but the/],
      [
        by((e) => ({ n: u16, ...e.par({ end: 1 }, { a: bytes }) })),
        /What is before it: It ends at 2, but the e\.par that it is in at 1/,
      ],
      [
        by((e) => e.par({ size: 2 }, e.par({ size: 3 }, a))),
        /e\.par: It ends at 3, but the e\.par that it is in at 2/,
      ],
      [by((e, n) => ({ ...e.par({ size: n }, a), n })), /^a: It must be after n, which is read/],
      [by((e, n) => e.par({ size: n }, { n })), /^n: It must be after n, which is read first/],
      [
        by((e, n) => ({ ...e.par({ size: [n, (n) => n] }, a), n })),
        /^a: It must be after n, which is read/,
      ],
      [by((e, n) => e.par({ size: n }, a)), /^a: It depends on a field that is not in its struct/],
      [by((e, n) => e.par({ size: 4 }, { n, ...e.par({ size: n }, a) })), inPar],
      [by((e, n) => ({ ...e.par({ size: 2 }, { n, m: u16 }), ...e.par({ end: n }, a) })), inPar],
      [
        // @ts-expect-error it does not hold a number
        by((e) => e.par({ size: [e.field(Point), (n) => n] }, a)),
        /The size of e\.par is a field that/,
      ],
      // @ts-expect-error a number is there already
      [by((e) => e.par({ size: [1, (n: number) => n] }, a)), /is worked out from fields/],
      // @ts-expect-error nothing works it out
      [by((e, n) => e.par({ size: [n, n] }, a)), /is fields, and then what works it out/],
      [
        by((e) => e.par({ size: 4 }, { n: u8, ...e.seq({ a: Sized(utf8), b: u8 }) })),
        /a: Something is after it in e\.par, so its size must be known before/,
      ],
      [
        by((e, n) => ({ n, ...e.par({ size: n }, e.seq({ a: bytes, b: u8 })) })),
        /^a: bytes does not say where it ends/,
      ],
      [by((e) => e.par({ size: 5 }, { a: array(u16) })), /The length of an array is 2\.5/],
      [
        () => struct((e) => ({ size: 3, fields: e.par({ size: 4 }, a) })),
        /What it holds ends at 4, but its struct at 3/,
      ],
    ] as const) {
      expect(wrong).toThrow(message)
    }
  })

  test("in each other go by their own bounds", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      const both = e.seq({ ...e.par({ size: 3 }, { id: bytes }), raw: bytes })
      return { fields: { n, ...e.par({ size: n }, both) } }
    })
    expect(S.encode({ n: 4, id: bytesOf(1, 2, 3), raw: bytesOf(9) })).toEqual(
      bytesOf(4, 1, 2, 3, 9),
    )
    expect(() => S.encode({ n: 4, id: bytesOf(1, 2) })).toThrow(
      /^id: It is 3 bytes, but its value is 2/,
    )
    // One at the end can end before the one around it does
    const End = struct((e) => {
      const n = e.field(u8)
      return { fields: { n, ...e.par({ size: n }, e.par({ size: 2 }, { data: bytes })) } }
    })
    expect(End.encode({ n: 4, data: bytesOf(5, 6) })).toEqual(bytesOf(4, 5, 6, 0, 0))
  })

  test("can go by the same number", () => {
    const Both = struct((e) => {
      const n = e.field(u8)
      return {
        fields: { n, ...e.par({ size: n }, { a: bytes }), ...e.par({ size: n }, { b: bytes }) },
      }
    })
    expect(Both.encode({ n: 1, a: bytesOf(5), b: bytesOf(6) })).toEqual(bytesOf(1, 5, 6))
    expect(() => Both.encode({ b: bytesOf(6) })).toThrow(/^b: It is 0 bytes, but its value is 1/)
    const Either = struct((e) => {
      const n = e.field(u8)
      const any = { code: u8, ...e.par({ size: n }, { word: u16 }) }
      return { fields: { n, ...e.par({ size: 2 }, any) } }
    })
    expect(Either.encode({ n: 2, word: 5 })).toEqual(bytesOf(2, 5, 0))
    expect(Either.encode({ code: 5 })).toEqual(bytesOf(0, 5, 0))
  })

  test("have to fit in a struct that has a size, whatever the bytes hold", () => {
    const of = <const G extends { word: typeof u16; code?: typeof u8 }>(fields: G) =>
      struct((e) => {
        const n = e.field(u8)
        return { size: 3, fields: { n, ...e.par({ size: n }, fields), end: u8 } }
      })
    expect(() => of({ word: u16 })).toThrow(/end: It ends at 4 or after, but its struct at 3/)
    // If there is more than one, any of them may not be there
    const S = of({ word: u16, code: u8 })
    expect(S.view(bytesOf(0, 9, 0)).end).toBe(9)
    expect(() => S.view(bytesOf(2, 9, 0))).toThrow(/^end: /)
  })

  test("know what their fields hold", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      const end = [n, (n: number) => 2 * n] as const
      return { fields: { n, ...e.par({ end }, { code: u16, ...e.seq({ text: utf8 }) }) } }
    })
    const read = S.read(bytesOf(2, 104, 105, 33))
    expect(read).toEqual({ n: 2, code: 0x6968, text: "hi!" })
    expectTypeOf(read).toEqualTypeOf<{ n: number; code: number; text: string }>()
  })
})

describe("bits", () => {
  const { struct, array, bits, flag, u8, bytes } = le

  test.each([
    [1, "le"],
    [2, "le"],
    [3, "le"],
    [4, "le"],
    [2, "be"],
    [3, "be"],
    [4, "be"],
  ] as const)("are part of an integer of %i bytes (%s), and leave the others", (size, order) => {
    const { bits } = { le, be }[order]
    const most = 8 * size
    const all = new Uint8Array(size)
    const dataView = new DataView(all.buffer)
    const whole = () =>
      (order === "be" ? [...all] : [...all].reverse()).reduce((sum, byte) => sum * 256 + byte, 0)
    for (let from = 0; from < most; from++) {
      for (let count = 1; from + count <= most; count++) {
        const part = bits(size, { from, count })
        const ones = 2 ** count - 1
        all.fill(0)
        part.set(dataView, 0, ones, size)
        expect([from, count, whole(), part.get(dataView, 0, size)]).toEqual([
          from,
          count,
          ones * 2 ** from,
          ones,
        ])
        all.fill(0xff)
        part.set(dataView, 0, 0, size)
        expect([whole(), part.get(dataView, 0, size)]).toEqual([
          2 ** most - 1 - ones * 2 ** from,
          0,
        ])
      }
    }
  })

  test("do not take what they cannot hold", () => {
    const Nibbles = array(bits(1, { from: 4, count: 4 }), { length: 1 })
    for (const wrong of [16, -1, 1.5, NaN, "1" as never]) {
      expect(() => Nibbles.encode([wrong])).toThrow(/^0: 4 bits cannot hold/)
    }
  })

  test("can say the size of another field", () => {
    const S = struct((e) => {
      const size = e.field(bits(1, { from: 0, count: 4 }))
      return { fields: { size, last: flag(1, 7).at(0), ...e.par({ size }, { data: bytes }) } }
    })
    const all = bytesOf(0x82, 5, 6)
    expect(S.encode({ size: 2, last: true, data: bytesOf(5, 6) })).toEqual(all)
    expect(S.read(all)).toEqual({ size: 2, last: true, data: bytesOf(5, 6) })
    expect(() => S.encode({ size: 16 })).toThrow(/4 bits cannot hold 16/)
  })

  test("are an error that are not in it", () => {
    for (const [wrong, message] of [
      [() => bits(1, { from: 4, count: 5 }), /5 bits from bit 4 are not in the 8/],
      [() => bits(1, { from: -1, count: 1 }), /not in the 8/],
      [() => bits(1, { from: 0, count: 0 }), /not in the 8/],
      [() => bits(1, { from: 0, count: 1.5 }), /not in the 8/],
      [() => flag(2, 16), /from bit 16 are not in the 16/],
      [() => bits(1, { from: 0, count: 1, to: 2 } as never), /bits does not take to/],
      [() => flag(0, 0), /an integer of 1 to 4 bytes, not 0/],
      [() => flag(1.5, 0), /not 1.5/],
      [() => flag(5, 0), /not 5/],
      // @ts-expect-error it is how many bytes
      [() => flag(u8, 0), /1 to 4 bytes, not/],
    ] as const) {
      expect(wrong).toThrow(message)
    }
  })

  test("have names together, and a number is a flag", () => {
    const Mode = be.bitfields(2, { on: 0, level: { from: 4, count: 8 }, last: 15 })
    const value = { on: true, level: 0xab, last: true }
    expect(Mode.encode(value)).toEqual(bytesOf(0x8a, 0xb1))
    expect(Mode.read(bytesOf(0x8a, 0xb1))).toEqual(value)
    expectTypeOf(Mode.view(bytesOf(0, 0)).on).toEqualTypeOf<boolean>()
    expectTypeOf(Mode.view(bytesOf(0, 0)).level).toEqualTypeOf<number>()
    // Those that have no name stay as they are
    const view = Mode.view(bytesOf(0xff, 0xff))
    assign(view, { on: false, level: 0, last: false })
    expect(structBytes(view)).toEqual(bytesOf(0x70, 0x0e))
    const S = struct({ fields: { modes: array(Mode, { length: 2 }), after: u8 } })
    expect(S.encode({ modes: [{}, { on: true }], after: 9 })).toEqual(bytesOf(0, 0, 0, 1, 9))
    // @ts-expect-error it is true or false
    expect(() => Mode.encode({ on: 1 })).toThrow(/on: A flag is true or false, not 1/)
    expect(() => Mode.encode({ level: 256 })).toThrow(/level: 8 bits cannot hold 256/)
  })

  test("can be fields of a struct, beside each other", () => {
    const S = struct((e) => {
      const first = e.bitfields(2, {
        size: { from: 0, count: 4 },
        kind: { from: 4, count: 3 },
        last: 15,
      })
      const data = e.par({ size: first.size }, { data: bytes })
      return { fields: { id: u8, ...first, after: u8, ...data } }
    })
    const value = { id: 1, size: 2, kind: 5, last: true, after: 9, data: bytesOf(7, 8) }
    const all = bytesOf(1, 0x52, 0x80, 9, 7, 8)
    expect(S.encode(value)).toEqual(all)
    expect(S.read(all)).toEqual(value)
    expectTypeOf(S.read(all).last).toEqualTypeOf<boolean>()
    expect(() => S.view(all.subarray(0, 2))).toThrow(/needs 2 bytes, but only 1 /)
    expect(() => S.encode({ size: 16 })).toThrow(/^size: 4 bits cannot hold 16/)
  })

  test("of one integer are next to each other", () => {
    const by = (fields: (a: { lo: Field<any>; hi: Field<any> }, e: FieldMaker) => object) =>
      struct((e) => {
        const nibble = { count: 4 }
        const lo = { from: 0, ...nibble }
        return { fields: fields(e.bitfields(1, { lo, hi: { from: 4, ...nibble } }), e) as {} }
      })
    // One is enough for it to take its bytes
    expect(by(({ hi }) => ({ hi, n: u8 })).measure(bytesOf(0, 0, 0))).toBe(2)
    const Placed = by(({ lo, hi }, e) => ({ n: u8, ...e.par({ size: 1 }, { all: u8, lo, hi }) }))
    expect(Placed.read(bytesOf(1, 0x21))).toEqual({ n: 1, all: 0x21, lo: 1, hi: 2 })
    // Each integer has its own bytes
    const Two = by(({ lo, hi }, e) => ({ lo, hi, ...e.bitfields(1, { on: 0 }) }))
    expect(Two.read(bytesOf(0x21, 1))).toEqual({ lo: 1, hi: 2, on: true })
    for (const wrong of [
      () => by(({ lo, hi }) => ({ lo, n: u8, hi })),
      () => by(({ lo, hi }, e) => ({ ...e.par({ size: 1 }, { lo }), hi })),
    ]) {
      expect(wrong).toThrow(/hi has bits of the same integer as lo, so it must be next to that/)
    }
  })

  test("that are some of the same must agree", () => {
    const S = struct((e) => ({
      fields: e.bitfields(1, { all: { from: 0, count: 8 }, low: { from: 0, count: 4 } }),
    }))
    expect(S.encode({ all: 0x21, low: 1 })).toEqual(bytesOf(0x21))
    expect(() => S.encode({ all: 0x21, low: 2 })).toThrow(/^all: It does not hold/)
  })
})

describe("fields in parallel", () => {
  const { struct, array, sequence, u8, u16, u32, f32, utf8, bytes } = le
  const Any = struct((e) => {
    const any = e.par({ size: 4 }, { x: u16, y: f32, pair: array(u8, { length: 2 }) })
    return { fields: { kind: u8, ...any, end: u8 } }
  })

  test("are all in a view, at the same place", () => {
    const all = bytesOf(1, 0, 0, 128, 63, 9)
    const value = { kind: 1, x: 0, y: 1, pair: [0, 0], end: 9 }
    expect(Any.read(all)).toEqual(value)
    expectTypeOf(Any.view(all).x).toEqualTypeOf<number>()
    expect(Any.measure(all)).toBe(6)
    expect(array(Any, { length: 2 }).view(new Uint8Array(12)).length).toBe(2)
    const view = Any.view(all)
    view.x = 0x201
    expect([...view.pair]).toEqual([1, 2])
    expect(Any.encode(Any.read(all))).toEqual(all)
    expect(() => Any.view(all.subarray(0, 4))).toThrow(RangeError)
  })

  test("are written from what they are given, and are an error if that does not agree", () => {
    // What is after it is after the longest, whichever that is
    expect(Any.encode({ x: 0x201, end: 9 })).toEqual(bytesOf(0, 1, 2, 0, 0, 9))
    expect(Any.encode({ end: 9 })).toEqual(bytesOf(0, 0, 0, 0, 0, 9))
    expect(Any.encode({ x: 0x201, pair: [1, 2] })).toEqual(bytesOf(0, 1, 2, 0, 0, 0))
    expect(() => Any.encode({ x: 5, pair: [1, 2] })).toThrow(
      /^x: It does not hold what it is given/,
    )
    expect(() => Any.encode({ ...Any.read(new Uint8Array(6)), x: 6 })).toThrow(
      /^x: It does not hold/,
    )
    // It is so for any fields that overlap, but not if each has its own bits
    const Low = struct({ size: 2, fields: { all: u16.at(0), low: u8.at(0) } })
    expect(Low.encode({ all: 0x201, low: 1 })).toEqual(bytesOf(1, 2))
    expect(() => Low.encode({ all: 0x201, low: 2 })).toThrow(/^all: It does not hold/)
    const nibble = (from: number) => le.bits(1, { from, count: 4 }).at(0)
    const Halves = struct({ fields: { low: nibble(0), high: nibble(4) } })
    expect(Halves.encode({ low: 1, high: 2 })).toEqual(bytesOf(0x21))
  })

  const Pair = struct({ fields: { a: u16, b: u16 } })
  /** What is in it is one of these, whose size is before it */
  const Tagged = struct((e) => {
    const size = e.field(u8)
    const any = { code: u32, pair: Pair, text: Sized(utf8), items: array(u16) }
    return { fields: { kind: u8, size, ...e.par({ size }, any), port: u8 } }
  })

  test("are only looked into when they are asked for, so it does not matter which are not there", () => {
    const text = bytesOf(1, 3, 2, 104, 105, 9)
    expect(Tagged.encode({ kind: 1, size: 3, text: { size: 2, data: "hi" }, port: 9 })).toEqual(
      text,
    )
    const view = Tagged.view(text)
    expect([view.text.data, view.port]).toEqual(["hi", 9])
    expect(() => view.code).toThrow(/code: u32 needs 4 bytes, but only 3 are left/)
    expect(() => (view.code = 1)).toThrow(/u32 needs 4 bytes, but only 3 are left/)
    expect(() => view.pair).toThrow(/pair: .* needs 4 bytes, but only 3 are left/)
    expect(() => view.items).toThrow(/items: The length of an array is 1.5/)
    expect(structBytes(view)).toEqual(text)
    // Its value has all of them, so there is none if one is not there
    expect(() => Tagged.read(text)).toThrow(RangeError)
    const pair = bytesOf(2, 4, 255, 0, 1, 0, 9)
    expect(Tagged.encode({ kind: 2, size: 4, pair: { a: 255, b: 1 }, port: 9 })).toEqual(pair)
    expect(Tagged.view(pair)).toMatchObject({ code: 0x100ff, pair: { a: 255, b: 1 }, port: 9 })
    expect(() => Tagged.view(pair).text).toThrow(RangeError)
    expect(Tagged.measure(pair)).toBe(pair.length)
    expect(() => Tagged.view(bytesOf(2, 200, 0))).toThrow(/needs 200 bytes, but only 1 are left/)
    // The last in it that says no size takes all of it, so it has to be that large
    expect(() => Tagged.view(bytesOf(1, 3, 1, 65, 0, 9)).text).toThrow(/is 2 bytes, .* be 3/)
    expect(check(Tagged.view(text))).toEqual([])
  })

  test("can be lists whose items take a number from before them", () => {
    const S = struct((e) => {
      const width = e.field(u8)
      const size = e.field(u8)
      const rows = array(array(u8, { length: width }))
      return { fields: { width, size, ...e.par({ size }, { rows, raw: bytes }) } }
    })
    const all = bytesOf(2, 4, 1, 2, 3, 4)
    expect(S.read(all).rows).toEqual([
      [1, 2],
      [3, 4],
    ])
    expect(S.encode({ width: 2, size: 4, raw: bytesOf(1, 2, 3, 4) })).toEqual(all)
    // They are looked at when the view is made, but are an error only for who asks for them
    const other = S.view(bytesOf(3, 4, 1, 2, 3, 4))
    expect(other.raw).toEqual(bytesOf(1, 2, 3, 4))
    expect(() => other.rows).toThrow(/rows: The length of an array is 1\.3/)
  })

  test("have a size of their own, which is not worked out from what they hold", () => {
    const S = struct((e) => {
      const size = e.field(u8)
      const any = e.par({ size }, { code: u16, ...e.seq({ mark: u8, text: utf8 }) })
      return { fields: { size, ...any, end: u8 } }
    })
    // One can take less, and the last in it takes what is left if it says no size
    const all = bytesOf(4, 1, 104, 105, 33, 9)
    expect(S.read(all)).toEqual({ size: 4, code: 0x6801, mark: 1, text: "hi!", end: 9 })
    expect(S.encode({ size: 4, mark: 1, text: "hi!", end: 9 })).toEqual(all)
    expect(S.encode({ size: 4, code: 1, end: 9 })).toEqual(bytesOf(4, 1, 0, 0, 0, 9))
    expect(S.encode({ size: 2, end: 9 })).toEqual(bytesOf(2, 0, 0, 9))
    expect(S.encode({ end: 9 })).toEqual(bytesOf(0, 9))
    expect(() => S.encode({ code: 1 })).toThrow(
      /^code: size must be given, since the size of e\.par depends on it/,
    )
    expect(() => S.encode({ size: 1, code: 1 })).toThrow(/^code: u16 needs 2 bytes, but only 1/)
    expect(() => S.encode({ size: 3, mark: 1, text: "hi!" })).toThrow(/^text: /)
    // What cannot be there is an error for whoever asks for it, and so is all that is after it
    const none = S.view(bytesOf(0, 9))
    expect(none.end).toBe(9)
    expect(() => none.mark).toThrow(/mark: u8 needs 1 bytes, but only 0 are left/)
    expect(() => (none.code = 1)).toThrow(/needs 2 bytes, but only 0/)
    expect(() => S.view(bytesOf(3, 1, 1))).toThrow(/^code: e\.par needs 3 bytes, but only 2/)

    const Last = struct((e) => {
      const size = e.field(u8)
      const any = {
        ...e.seq({ a: u8, b: u16, c: bytes }),
        ...e.seq({ d: u8, text: Sized(utf8) }),
        ...e.seq({ f: u16, ...e.par({ size: 0 }, { g: bytes }) }),
      }
      return { fields: { size, ...e.par({ size }, any) } }
    })
    const last = Last.view(bytesOf(1, 7))
    expect([last.a, last.d, structBytes(last).length]).toEqual([7, 7, 2])
    expect(() => last.b).toThrow(/b: u16 needs 2 bytes, but only 0 are left/)
    expect(() => last.c).toThrow(/c: There is no space for what is before it/)
    expect(() => last.g).toThrow(/g: There is no space for what is before it/)
    expect(Last.measure(bytesOf(1))).toBe(2)

    // What is before that is there, and so is what is around it
    const Lists = struct((e) => {
      const [size, n] = [e.field(u8), e.field(u8)]
      const any = {
        raw: bytes,
        ...e.seq({ mark: u8, items: array(u8, { length: n }), after: u8 }),
        ...e.seq({ spread: array(u16, { length: 2, stride: n }), next: u8 }),
      }
      return { size: 8, fields: { size, n, ...e.par({ size }, any), end: u8 } }
    })
    const lists = Lists.view(bytesOf(3, 7, 5, 6, 7, 8, 0, 4))
    expect([lists.mark, lists.end]).toEqual([5, 8])
    expect(() => lists.items).toThrow(/items: an array needs 7 bytes, but only 2 are left/)
    expect(() => Lists.view(bytesOf(6, 1, 0, 0, 0, 0, 0, 0))).toThrow(/^end: /)
    const Alone = struct((e) => {
      const size = e.field(u8)
      return { fields: { size, ...e.par({ size }, { n: u8 }) } }
    })
    expect(Alone.encode({ size: 3, n: 1 })).toEqual(bytesOf(3, 1, 0, 0))

    // If it is a number, all of them are where they always are
    const Fixed = struct((e) => {
      const inner = e.par({ size: 4 }, { raw: bytes, inner: array(u16) })
      return {
        fields: { ...e.par({ size: 5 }, { b: u16, ...e.seq({ a: u8, ...inner }) }), end: u8 },
      }
    })
    expect(array(Fixed, { length: 2 }).measure(bytesOf())).toBe(12)
    expect(Fixed.read(bytesOf(1, 2, 3, 4, 5, 6))).toEqual({
      a: 1,
      raw: bytesOf(2, 3, 4, 5),
      b: 0x201,
      inner: [0x302, 0x504],
      end: 6,
    })
    expect(Fixed.encode({ a: 1, inner: [2, 3] })).toEqual(bytesOf(1, 2, 0, 3, 0, 0))
  })

  test("are not written unless they are given, or checked, since nothing says which is there", () => {
    const S = struct((e) => {
      return { fields: e.par({ size: 2 }, { code: u16, ...e.seq({ mark: u8, id: u8 }) }) }
    })
    expect(S.encode({ code: 0x101 })).toEqual(bytesOf(1, 1))
    expect(S.encode({ id: 1 })).toEqual(bytesOf(0, 1))
    expect(S.encode({})).toEqual(bytesOf(0, 0))
    // So it is in a list: each item can have another
    const List = sequence(S, { length: 2 })
    expect(List.encode([{ code: 0x201 }, { mark: 9, id: 3 }])).toEqual(bytesOf(1, 2, 9, 3))
    expect(check(S.view(bytesOf(1, 0)))).toEqual([])
  })

  test("and others that overlap cannot be written over what says where fields are", () => {
    const Over = struct((e) => {
      const n = e.field(u8, { at: 1 })
      return { fields: { n, a: u8.at(0), ...e.par({ size: n }, { data: utf8 }) } }
    })
    expect(() => Over.encode({ n: 2, data: "AB" })).toThrow(/^n: It does not hold what it is given/)
    // Nor over what is in one that is not given, unless that need not be there
    const by = (fields: { [name: string]: AnyType }) =>
      struct((e) => ({ fields: { ...e.par({ size: 1 }, fields), n: u8.at(0) } }))
    const Late = struct((e) => {
      const n = e.field(u8, { at: 4 })
      return { fields: { n, over: e.field(array(u8, { length: n }), { at: 0 }), text: Text } }
    })
    expect(() => Late.encode({ over: [5] })).toThrow(/text: .* needs 5 bytes/)
    expect(() => by({ text: Text }).encode({ n: 5 })).toThrow(/text: .* needs 5 bytes, but only 0/)
    expect(by({ text: Text, raw: bytes }).encode({ n: 5 })).toEqual(bytesOf(5))
  })

  test("can be groups of others, and lists by a number outside", () => {
    const S = struct((e) => {
      const count = e.field(u8)
      const any = {
        ...e.seq({ a: u8, ...e.par({ size: 2 }, { b: u16, c: u8 }) }),
        items: array(u8, { length: count }),
      }
      return { fields: { count, ...e.par({ size: 4 }, any), end: u8 } }
    })
    expect(S.read(bytesOf(4, 1, 2, 3, 4, 5))).toEqual({
      count: 4,
      a: 1,
      b: 0x302,
      c: 2,
      items: [1, 2, 3, 4],
      end: 5,
    })
    expect(S.encode({ items: [1, 2, 3, 4], end: 5 })).toEqual(bytesOf(4, 1, 2, 3, 4, 5))
    expect(S.encode({ items: [1], end: 5 })).toEqual(bytesOf(1, 1, 0, 0, 0, 5))
    expect(S.encode({ c: 2, end: 5 })).toEqual(bytesOf(0, 0, 2, 0, 0, 5))
    const both = bytesOf(1, 1, 0, 0, 0, 5, 4, 1, 2, 3, 4, 5)
    expect(
      sequence(S)
        .read(both)
        .map(({ end }) => end),
    ).toEqual([5, 5])
  })
})

test("what is after fields in parallel is after those that are not given too", () => {
  const { struct, array, u8, u16, bytes } = le
  const Counted = struct((e) => {
    const count = e.field(u8)
    const [a, b] = [array(u8, { length: count }), array(u16, { length: count })]
    return { fields: { count, ...e.par({ size: 4 }, { b, a, raw: bytes }), end: u8, late: a } }
  })
  const all = Counted.encode({ a: [1, 2], end: 9 })
  expect(all).toEqual(bytesOf(2, 1, 2, 0, 0, 9, 0, 0))
  expect(Counted.read(all)).toMatchObject({ a: [1, 2], b: [0x201, 0], end: 9 })
  // Those went by it, so it cannot change after that
  expect(() => Counted.encode({ end: 9, late: [1] })).toThrow(/late: It needs count to be 1/)
})

// ---- making and checking ----

describe("write", () => {
  test("puts a whole value over whatever was there: what is left out is 0", () => {
    const target = new Uint8Array(18).fill(255)
    Packet.write(target, { count: 0, sum: 9 })
    expect(target).toEqual(bytesOf(0x42, 0x52, ...Array<number>(15).fill(0), 9))
  })

  test("changes nothing if there is an error, which says where it is", () => {
    const target = packetBytes.slice()
    const wrong = (given: object) => () => Packet.write(target, { ...packetValue, ...given })
    expect(wrong({ points: [{ x: 1 }, { x: 300 }] })).toThrow(/^points\.1\.x: u8 cannot hold 300/)
    expect(wrong({ points: [{ x: 1 }] })).toThrow(/names: It needs count to be 2, but it is 1/)
    expect(wrong({ points: 3 })).toThrow(/^points: It must be an array/)
    expect(wrong({ names: [] })).toThrow(/names: It needs count to be 0, but it is 2/)
    expect(wrong({ other: 1 })).toThrow(/^other: It is not a member/)
    expect(wrong({ count: 0, size: 0, points: [], names: [] })).toThrow(/is 18 bytes, not 29/)
    expect(target).toEqual(packetBytes)
  })
})

describe("alloc", () => {
  test("makes a struct with room for as many as it is told, to fill in", () => {
    const p = Packet.alloc({ count: 2, size: 7, names: [{ n: 2 }, { n: 3 }] })
    expect(p).toBeInstanceOf(Packet)
    expect(toObject(p)).toMatchObject({ start: 0x5242, version: 0, sum: 0, tags: [0, 0] })
    expect(check(p)).toEqual([])
    expect(assign(p, packetValue)).toBe(p)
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
    expect(Text.alloc({ text: "a" }).n).toBe(1)
    // @ts-expect-error it says itself how large it is
    expect(() => Text.alloc({ n: 2 }, 4)).toThrow(RangeError)
  })
})

describe("check", () => {
  const { struct, array, u8 } = le

  test("goes through all that is in a struct, by path; and that is read whatever it holds", () => {
    const Item = struct(
      { fields: { tag: u8, n: u8 } },
      { check: ({ tag, n }) => ({ tag: tag === 7, n: n < 9 }) },
    )
    const S = struct(
      { fields: { items: array(Item, { length: 2 }), sum: u8 } },
      // It can go by all of it, and need not say something of each
      { check: ({ items: [a, b], sum }) => ({ sum: sum === a!.n + b!.n }) },
    )
    const s = new S(bytesOf(7, 2, 6, 3, 4))
    expect(check(s)).toEqual(["items.1.tag", "sum"])
    expect(s.items.item(1).tag).toBe(6)
    expect(check(s.items.item(1))).toEqual(["tag"])
    expect(check(s.items.item(0))).toEqual([])
    // @ts-expect-error there is no such field
    struct({ fields: { a: u8 } }, { check: ({ a }) => ({ b: a === 1 }) })
  })

  test("reports a struct whose own check asks for what cannot be read", () => {
    const S = struct(
      (e) => ({ fields: { n: u8, texts: e.field(le.sequence(Text), { size: 2 }) } }),
      { check: ({ n, texts }) => ({ n: n === [...texts].length }) },
    )
    const Two = struct({ fields: { s: S } })
    expect(check(Two.view(bytesOf(1, 1, 65)))).toEqual([])
    expect(check(Two.view(bytesOf(1, 9, 65)))).toEqual(["s.texts.0", "s"])
    // An error of another kind is for whoever wrote it
    const wrong = () => {
      throw new TypeError("mine")
    }
    expect(() => check(struct({ fields: {} }, { check: wrong }).view(bytesOf()))).toThrow("mine")
  })
})

describe("init", () => {
  const { struct, sequence, u8, bytes } = le
  const Chunk = struct(
    (e) => {
      const size = e.field(u8)
      return { fields: { kind: u8, size, ...e.par({ size }, { data: bytes }), count: u8 } }
    },
    {
      init: ({ data = bytesOf(1, 2) }) => ({
        kind: 7,
        size: data.length,
        data,
        count: data.length,
      }),
    },
  )
  const whole = bytesOf(7, 2, 1, 2, 2)

  test("gives what is not given, before anything is written", () => {
    expect(Chunk.encode({})).toEqual(whole)
    expect(structBytes(Chunk.alloc())).toEqual(whole)
    const target = new Uint8Array(5)
    Chunk.write(target, { kind: undefined })
    expect(target).toEqual(whole)
    // It can go by what is given
    expect(Chunk.encode({ data: bytesOf(9) })).toEqual(bytesOf(7, 1, 9, 1))
    // @ts-expect-error a number
    struct({ fields: { a: u8 } }, { init: () => ({ a: "b" }) })
    // @ts-expect-error it has no such field
    const Wrong = struct({ fields: { a: u8 } }, { init: () => ({ b: 1 }) })
    expect(() => Wrong.encode({})).toThrow(/^b: It is not a member/)
  })

  test("can give the rest of a struct, whose size something else gives", () => {
    const Block = struct((e) => ({ fields: { kind: u8, data: e.rest(bytes) } }), {
      init: () => ({ data: bytesOf(5, 6) }),
    })
    expect(Sized(Block).encode({ size: 3, data: { kind: 1 } })).toEqual(bytesOf(3, 1, 5, 6))
  })

  test("does not change what is given, so what is read can be written back", () => {
    const other = bytesOf(0, 1, 5, 8)
    expect(Chunk.encode(Chunk.read(other))).toEqual(other)
    expect(Chunk.encode(Chunk.view(other))).toEqual(other)
    const view = Chunk.view(other.slice())
    expect(structBytes(assign(view, { count: 3 }))).toEqual(bytesOf(0, 1, 5, 3))
  })

  test("is for each struct that is given something, wherever it is", () => {
    const chunks = [{}, { kind: 1 }]
    expect(sequence(Chunk, { length: 2 }).encode(chunks)).toEqual(
      bytesOf(7, 2, 1, 2, 2, 1, 2, 1, 2, 2),
    )
    const Mark = struct({ fields: { mark: u8 } }, { init: () => ({ mark: 9 }) })
    const S = struct((e) => {
      return { fields: { ...e.par({ size: 1 }, { code: u8, a: Mark }), b: Mark } }
    })
    // Nothing else says which of those in parallel is there
    expect(S.encode({ code: 3 })).toEqual(bytesOf(3, 0))
    expect(S.encode({ a: {}, b: {} })).toEqual(bytesOf(9, 9))
  })
})
