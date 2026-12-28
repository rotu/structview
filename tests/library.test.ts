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
  Text: struct((e) => {
    const n = e.field(u8)
    return { fields: { n, text: e.field(utf8, { size: n }) } }
  }),
}))

/** Something after its size in bytes */
const Sized = <T extends AnyType>(Type: T) =>
  le.struct((e) => {
    const size = e.field(le.u8)
    return { fields: { size, data: e.field(Type, { size }) } }
  })

/** A bit of everything */
const { Packet } = namespace(le, ({ struct, array, sequence, constant, u8, u16, u64 }) => {
  const Packet = struct((e) => {
    const [count, size] = [e.field(u8), e.field(u8)]
    const points = e.field(array(Point, { length: count }))
    const tags = e.field(array(u16, { length: 2 }))
    const names = e.field(sequence(Text, { length: count }), { size })
    const start = e.field(constant(u16, 0x5242))
    return { fields: { start, version: u8, count, size, points, tags, names, id: u64, sum: u8 } }
  })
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
        const raw = e.field(bytes, { size: a })
        const point = e.field(Point, { size: b })
        const texts = e.field(sequence(Text), { size: c })
        return { fields: { a, raw, b, point, c, texts } }
      }),
      bytesOf(0, 1, 9, 2, 3, 4, 5, 1, 65, 2, 66, 67),
      { a: 1, raw: bytesOf(9), b: 2, point: { x: 3, y: 4 }, c: 5, texts: names },
    ],
    "lists: count from a field, or size, or both": [
      struct((e) => {
        const [count, size] = [e.field(u8), e.field(u8)]
        const names = e.field(sequence(Text, { length: count }), { size })
        return { fields: { count, size, names, numbers: e.field(array(u16, { length: count })) } }
      }),
      encodedLists,
      listed,
    ],
    "lists: size from a field, and where the struct ends": [
      struct((e) => {
        const [end, size] = [e.field(u8), e.field(u8)]
        const names = e.field(Names, { size })
        return { fields: { end, size, names, numbers: e.field(Numbers, { to: end }) } }
      }),
      bytesOf(11, ...encodedLists.subarray(1)),
      { end: 11, size: 5, names, numbers: [1, 2] },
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
  const { struct, constant, array, sequence, u8, u16, utf8 } = le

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
      // @ts-expect-error not a number
      () => constant(u16, "x"),
      () => constant(u16, -1),
      () => u16.at(0, { size: 1 }),
      () => constant(utf8, "abc").at(0, { size: 2 }),
      () => array(u8, { length: 2 }).at(0, { size: 3 }),
      () => array(u8, { length: 0.5 }),
      () => array(u16, { length: 2, stride: 1 }),
      () => array(u16, { length: 1 }).at(0, { size: 4 }),
    ]) {
      expect(wrong).toThrow(/./)
    }
  })

  test("can be a constant, wherever a type can be", () => {
    const { constant, basic } = le
    const Mark = constant(u8, 7)
    // It is one in each place, and not only in a field
    const S = struct((e) => {
      const kind = e.field(u8)
      return {
        fields: {
          kind,
          marks: array(Mark, { length: 2 }),
          more: e.field((get) => (get(kind) === 0 ? le.none : get(kind) === 1 ? Mark : u8)),
        },
      }
    })
    // It is written if it is given, as anything is, and cannot be something else
    expect(S.encode({ kind: 0 })).toEqual(bytesOf(0, 0, 0))
    expect(S.encode({ kind: 1, marks: [7, 7], more: 7 })).toEqual(bytesOf(1, 7, 7, 7))
    expect(S.encode({ kind: 2, more: 3 })).toEqual(bytesOf(2, 0, 0, 3))
    expect(() => S.encode({ marks: [7, 2] })).toThrow(/^marks\.1: It always holds 7, not 2/)
    const view = S.view(bytesOf(1, 7, 8, 9))
    expect(S.read(bytesOf(1, 7, 8, 9))).toEqual({ kind: 1, marks: [7, 8], more: 9 })
    expect(check(view)).toEqual(["marks.1", "more"])
    expect(() => (view.more = 1)).toThrow(/always holds 7, not 1/)
    expect(() => view.marks.setItem(0, 1)).toThrow(/always holds 7, not 1/)
    assign(view, { marks: [7, 7], more: 7 })
    expect(structBytes(view)).toEqual(bytesOf(1, 7, 7, 7))

    // The type that it is made of is as it was, and it has a name of its own
    const { Magic } = namespace(le, () => ({ Magic: constant(utf8, "abc") }))
    expect(() => array(Magic, { length: 1, stride: 2 })).toThrow(/./)
    expect(() => Magic.at(0, { size: 2 })).toThrow(RangeError)
    expect(() => Magic.at(0, { length: 1 } as {})).toThrow(/A field does not take length/)
    // @ts-expect-error a struct is not one value
    expect(() => constant(Text, {})).toThrow(/Text cannot be a constant/)
    const readOnly = basic({ size: 1, get: () => 1 })
    // @ts-expect-error there is nothing to write it with
    expect(() => constant(readOnly, 1)).toThrow(/cannot be written/)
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

  test("a number that is a constant can only be what it always is", () => {
    const S = struct((e) => {
      const kind = e.field(u8)
      const n = e.field((get) => (get(kind) === 1 ? le.constant(u8, 2) : u8))
      return { fields: { kind, n, data: e.field(le.bytes, { size: n }) } }
    })
    expect(S.encode({ kind: 0, data: bytesOf(5) })).toEqual(bytesOf(0, 1, 5))
    expect(S.encode({ kind: 1, data: bytesOf(5, 6) })).toEqual(bytesOf(1, 2, 5, 6))
    expect(() => S.encode({ kind: 1, data: bytesOf(5) })).toThrow(/always holds 2, not 1/)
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
    const bits = (shift: number) =>
      le.basic<number>({
        size: 1,
        get: (dv, at) => (dv.getUint8(at) >> shift) & 15,
        set: (dv, at, value) =>
          dv.setUint8(at, (dv.getUint8(at) & ~(15 << shift)) | (value << shift)),
      })
    const S = struct({
      size: 1,
      fields: { version: constant(bits(4), 4).at(0), size: bits(0).at(0) },
    })
    expect(S.encode({ version: 4, size: 5 })).toEqual(bytesOf(0x45))
    const s = new S(bytesOf(0x15))
    expect(check(s)).toEqual(["version"])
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
  const { struct, constant, array, u8, u16, utf8 } = le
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
    expect(() => constant(utf8, "abc").at(0, { size: 1 })).toThrow(RangeError)
    const byte = le.basic({ size: 1, get: (dv, at) => dv.getUint8(at) })
    namespace(le, () => ({ Bytes: array(byte) }))
    expect(() => byte.at(0, { size: 2 })).toThrow(/a value is 1 bytes, but should be 2/)
    // @ts-expect-error
    expect(() => utf8.at(0, { length: 2 })).toThrow(/A field does not take length/)
  })
})

describe("a struct", () => {
  const { struct, array, sequence, none, u8, u16, u32, utf8, bytes, i16 } = le
  const Chunk = struct((e) => {
    const length = e.field(u32)
    const items = e.field(utf8, { size: length })
    return { fields: { length, type: e.field(utf8, { size: 4 }), items } }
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
      const data = e.field(bytes, { size })
      const word = e.field(u16)
      e.layout(e.seq(word, data))
      return { fields: { data, word, size } }
    })
    const encoded = bytesOf(7, 2, 5, 6)
    expect(S.encode({ data: bytesOf(5, 6) })).toEqual(bytesOf(0, 2, 5, 6))
    expect(S.read(encoded)).toEqual({ data: bytesOf(5, 6), word: 0x207, size: 2 })
    // One whose place is in the bytes is found after those that follow each other
    const by = (isLater: boolean) =>
      struct((e) => {
        const [at, first] = [e.field(u8), e.field(u8)]
        const size = e.field(u8, { at })
        const data = e.field(bytes, isLater ? { at: 2, size } : { size })
        return { fields: { at, first, size, data } }
      })
    const data = bytesOf(8, 9)
    expect(by(true).read(bytesOf(4, 0, 8, 9, 2))).toEqual({ at: 4, first: 0, size: 2, data })
    expect(by(true).encode({ at: 4, data })).toEqual(bytesOf(4, 0, 8, 9, 2))
    expect(() => by(false)).toThrow(/^data: It must be after size, which is read first/)
  })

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
      /items: utf8 needs 4 bytes, but only 3/,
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
      const data = e.field(array(i16), { size: size })
      const total = e.field(u8)
      const points = e.field(array(Point, { length: total }))
      return { fields: { size, count, names, total, data, points } }
    })
    const texts = [
      { n: 1, text: "a" },
      { n: 2, text: "bc" },
    ]
    const value = { names: texts, data: [1, -1], points: [{ x: 1, y: 2 }] }
    const all = bytesOf(4, 2, 0, 1, 97, 2, 98, 99, 1, 1, 0, 255, 255, 1, 2)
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
    const Short = struct((e) => {
      const at = e.field(u8)
      return { size: 2, fields: { at, far: e.field(u8, { at }) } }
    })
    expect(() => Short.view(bytesOf(2, 0, 3))).toThrow(/far: .* needs 1 bytes, but only 0/)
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

  test("a number can have a place that another field says", () => {
    const S = struct((e) => {
      const start = e.field(u8)
      return { fields: { start, value: e.field(u16, { at: start }) } }
    })
    expect(S.read(bytesOf(3, 0, 0, 7, 1))).toEqual({ start: 3, value: 0x107 })
    expect(S.read(bytesOf(1, 5, 0))).toEqual({ start: 1, value: 5 })
  })

  test("a field can have a type that depends on another", () => {
    const Tagged = struct((e) => {
      const tag = e.field(u8)
      const value = e.field((get) => {
        const n = get(tag)
        expectTypeOf(n).toEqualTypeOf<number>()
        return n === 0 ? none : n === 1 ? u16 : n === 2 ? Text : n === 3 ? array(u8) : Sized(utf8)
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
    const All = sequence(Maybe, { until: ({ value }) => value === undefined })
    expect(All.read(bytesOf(1, 5, 0, 0))).toEqual([
      { tag: 1, value: 5 },
      { tag: 0, value: undefined },
    ])
    expect(() => Simple.encode({ tag: 0, value: 1 })).toThrow(/^value: It is not in this struct/)
    expect(() => Tagged.view(bytesOf(2, 1, 65, 9))).toThrow(
      /wrong: It depends on Text, not a value/,
    )
    expect(() => Tagged.view(bytesOf(3, 1, 65, 9))).toThrow(/does not say where it ends/)
  })

  test("a type can go by a field that is not given, unless something else says what that is", () => {
    const by = (isAfter: boolean) =>
      struct((e) => {
        const n = e.field(u8)
        const a = e.field((get) => (get(n) === 1 ? u16 : none))
        const data = e.field(bytes, { size: isAfter ? n : 1 })
        return { fields: { n, a, data } }
      })
    expect(by(false).encode({ data: bytesOf(9) })).toEqual(bytesOf(0, 9))
    expect(() => by(true).encode({ data: bytesOf(9) })).toThrow(/^a: It depends on n, which is not/)
    // A type is not a field, though it is one of the types that there are
    const wrong = struct((e) => ({
      fields: { n: u8, a: e.field((get) => (get(u8) ? u16 : none)) },
    }))
    expect(() => wrong.view(bytesOf(0))).toThrow(/^a: It depends on a field that is not in its/)
  })

  test("a number can say the count, or the size, of each item of a list", () => {
    const S = struct((e) => {
      const size = e.field(u8)
      const count = e.field(u8)
      const names = array(utf8, { length: count, stride: size })
      const width = e.field(u8)
      const total = e.field(u8)
      const rows = e.field(sequence(sequence(Text, { length: width })), { size: total })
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
      const placed = e.field(sequence(Text, { until: () => true }), { size, at, align: 4 })
      return { fields: { at, size, placed, next: u8 } }
    })
    const placed = [{ n: 1, text: "A" }]
    // If nothing says where it is, that is after all the others
    expect(S.encode({ placed, next: 9 })).toEqual(bytesOf(3, 4, 9, 1, 65, 0, 0))
    expect(S.encode({ at: 4, placed, next: 9 })).toEqual(bytesOf(4, 4, 9, 0, 1, 65, 0, 0))
    expect(S.read(bytesOf(4, 4, 9, 0, 1, 65, 0, 0))).toEqual({ at: 4, size: 4, placed, next: 9 })
    expect(() => S.read(bytesOf(9, 4, 0, 1))).toThrow(/only 0 are left/)
    const Two = struct((e) => {
      const [a, b] = [e.field(u8), e.field(u8)]
      return { fields: { a, x: e.field(u16, { at: a }), b, y: e.field(u8, { at: b }) } }
    })
    expect(Two.encode({ x: 1, y: 2 })).toEqual(bytesOf(2, 4, 1, 0, 2))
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
    expect(() => Fixed.encode({ p: {} })).toThrow(/p: .* is 2 bytes, but should be 4/)
  })

  test("a field that others depend on has to be before them", () => {
    const by = (declare: (e: FieldMaker) => { readonly [name: string]: AnyField }) => () =>
      struct((e) => ({ fields: declare(e) })).view(bytesOf(1, 1, 1, 1))
    const late = by((e) => {
      const n = e.field(u8)
      return { a: e.field((get) => (get(n) ? u8 : none)), n }
    })
    expect(late).toThrow(/a: It depends on n, which is not before it/)
    expect(by((e) => ({ a: e.field((get) => (get(e.field(u8)) ? u8 : none)) }))).toThrow(
      /a: It depends on a field that is not in its struct/,
    )
    // @ts-expect-error a value, and not a type
    expect(by((e) => ({ a: e.field(() => 1) }))).toThrow(/a: It was not given a type/)
    // A size is written with what has it, so nothing before that can be chosen by it
    const S = struct((e) => {
      const n = e.field(u8)
      const data = e.field(bytes, { size: n })
      return { fields: { n, more: e.field((get) => (get(n) ? u8 : none)), data } }
    })
    expect(S.read(bytesOf(1, 5, 6))).toEqual({ n: 1, more: 5, data: bytesOf(6) })
    expect(() => S.encode({ data: bytesOf(6) })).toThrow(
      /more: It depends on n, which is not known/,
    )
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
    // A field that says how large it is, or how many, is written from it
    const Counted = struct((e) => {
      const [count, size] = [e.field(u8), e.field(u8)]
      const rest = e.field(array(u8), { size })
      return { fields: { count, size, items: array(u8, { length: count }), rest } }
    })
    expect(Counted.encode({ items: [5], rest: [6, 7] })).toEqual(bytesOf(1, 2, 5, 6, 7))
  })

  test("a list of what has no size needs no stride if it is empty", () => {
    expect(array(utf8).read(bytesOf())).toEqual([])
    expect(array(utf8, { length: 0 }).encode([])).toEqual(bytesOf())
    expect(() => array(utf8).read(bytesOf(65))).toThrow(/does not say where it ends/)
  })

  test("a list whose number is not there fills its place", () => {
    const S = struct((e) => {
      const has = e.field(u8)
      const n = e.field((get) => (get(has) ? u8 : none))
      return { fields: { has, n, items: e.field(array(u8, { length: n }), { size: 2 }) } }
    })
    expect(S.read(bytesOf(0, 5, 6))).toEqual({ has: 0, n: undefined, items: [5, 6] })
    expect(S.read(bytesOf(1, 2, 5, 6))).toEqual({ has: 1, n: 2, items: [5, 6] })
  })

  test("a list that takes a number from a field is only for the struct of that field", () => {
    let list: ArrayType<typeof u8> | undefined
    const S = struct((e) => {
      const n = e.field(u8)
      list = array(u8, { length: n })
      // It can be more than one field, and be of a type that is chosen
      return { fields: { n, a: list, b: e.field((get) => (get(n) === 1 ? none : list!)) } }
    })
    expect(S.read(bytesOf(2, 3, 4, 5, 6))).toEqual({ n: 2, a: [3, 4], b: [5, 6] })
    expect(S.encode({ n: 2, a: [3, 4], b: [5, 6] })).toEqual(bytesOf(2, 3, 4, 5, 6))
    expect(S.encode({ n: 1, a: [3] })).toEqual(bytesOf(1, 3))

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

  test("a field can depend on a number that is written with one before it", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      const xs = e.field(array(u8, { length: n }))
      const more = e.field((get) => (1 < get(n) ? u8 : none))
      const ys = e.field(array(u8, { length: n }))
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

  test("what a field goes by when it is chosen cannot be something else later", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      const more = e.field((get) => (1 < get(n) ? u8 : none))
      return { fields: { n, more, data: e.field(bytes, { size: n }) } }
    })
    expect(S.encode({ n: 2, more: 9, data: bytesOf(7, 8) })).toEqual(bytesOf(2, 9, 7, 8))
    expect(() => S.encode({ n: 1, data: bytesOf(7, 8) })).toThrow(/n to be 2, but it is 1/)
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
    expect(outer((_, n, inner) => inner.field(bytes, { size: n }))).toThrow(/"e" of the same/)
    expect(outer((_, n, inner) => inner.rest((get) => (get(n) ? u8 : none)))).toThrow(
      /data: It depends on a field that is not in its struct/,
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
        () => struct((e) => ({ fields: { text: e.field(utf8, { size: e.field(u8) }) } })),
        /text: It depends on a field that is not in its struct/,
      ],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { text: e.field(utf8, { size: n }), n } }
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
      [() => struct((e) => ({ fields: { text: e.field(utf8, { size: u8 }) } })), /or a field that/],
      // A field made apart is in no struct, so it is not known which it is of
      [
        () => struct((e) => ({ fields: { text: e.field(utf8, { size: u8.at(0) }) } })),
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
      [() => e(utf8, { size: e(Point) }), /does not hold a number/],
      [() => e(utf8, { size: kept, to: kept }), /not both/],
      [() => e(utf8, { size: 2, to: kept }), /not both/],
      [() => e(utf8, { size: 2, align: 4 }), /An align is for a size/],
      [() => e(utf8, { size: kept, align: 0 }), /multiple of 0/],
      [() => array(u8, { stride: 2, align: 2 }), /a stride or an align, and not both/],
      [() => array(u8, { align: 0 }), /multiple of 0/],
      [() => array(u8, { length: u8 }), /or a field that holds one/],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { n, text: e.field(utf8, { at: n }) } }
          }),
        /text: .* does not say where it ends/,
      ],
      [() => struct({ fields: { b: u8, 1: u8 } }), /its order is lost/],
      [() => struct({ size: 2, fields: { a: u8.at(-1) } }), /a: The offset of u8 is -1/],
      [() => struct({ size: 2, fields: { a: u8.at(0.5) } }), /a: The offset of u8 is 0.5/],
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
            const text = e.field(utf8, { size: n })
            const more = e.field((get) => (get(n) ? u8 : none))
            return { size: 2, fields: { n, text, more, end: u16 } }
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
    expect(() => (view.start = 3)).toThrow(/It always holds 21058, not 3/)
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
    // and so must what has a size of its own, after another
    expect(Sized(Point).read(bytesOf(2, 3, 4)).data).toEqual({ x: 3, y: 4 })
    expect(() => Sized(Point).read(bytesOf(3, 3, 4, 5))).toThrow(/is 2 bytes, but should be 3/)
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
  const { struct, constant, array, sequence, none, u8, u16, bytes } = le
  const Block = struct((e) => ({ fields: { kind: u8, data: e.rest(bytes) } }))

  test("is what the other fields leave of its place", () => {
    for (const data of [bytesOf(), bytesOf(2, 3)]) {
      const all = bytesOf(1, ...data)
      expect(Block.read(all)).toEqual({ kind: 1, data })
      expect(write(Block, all.length, { kind: 1, data })).toEqual(all)
      const framed = bytesOf(all.length, ...all)
      expect(Sized(Block).read(framed)).toEqual({ size: all.length, data: { kind: 1, data } })
      expect(Sized(Block).encode({ data: { kind: 1, data } })).toEqual(framed)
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
    // It says that only if it has a value
    expect(() => Sized(Block).encode({ data: { kind: 1 } })).toThrow(
      /data: .* does not say its size, so size must be given/,
    )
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
    expect(Sized(S).encode({ data: { rows } })).toEqual(bytesOf(5, 2, 1, 2, 3, 4))
    expect(S.read(bytesOf(2, 1, 2, 3, 4)).rows).toEqual(rows)
  })

  test("can be a list, whose items fill it, or have a type that another field says", () => {
    const List = struct((e) => {
      const kind = e.field(u8)
      return {
        fields: { kind, items: e.rest((get) => (get(kind) === 0 ? none : array(u16))) },
      }
    })
    expect(List.read(bytesOf(1, 2, 0, 3, 0))).toEqual({ kind: 1, items: [2, 3] })
    expect(Sized(List).encode({ data: { kind: 1, items: [2, 3] } })).toEqual(
      bytesOf(5, 1, 2, 0, 3, 0),
    )
    expect(List.read(bytesOf(0))).toEqual({ kind: 0, items: undefined })
    expect(() => List.read(bytesOf(0, 1))).toThrow(/items: .* is 0 bytes, but should be 1/)
    expect(() => List.read(bytesOf(1, 1))).toThrow(RangeError)
  })

  test("is not looked into before it is asked for, nor is any field whose size another says", () => {
    const S = struct((e) => {
      const size = e.field(u8)
      return { fields: { size, text: e.field(Text, { size }), n: e.field(u16, { size }), sum: u8 } }
    })
    const good = bytesOf(2, 1, 65, 5, 0, 9)
    expect(S.read(good)).toEqual({ size: 2, text: { n: 1, text: "A" }, n: 5, sum: 9 })
    expect(check(S.view(good))).toEqual([])
    // Its text does not fit in it, or does not fill it, and the others are there still
    for (const n of [7, 0]) {
      const view = S.view(bytesOf(2, n, 65, 5, 0, 9))
      expect([view.size, view.n, view.sum]).toEqual([2, 5, 9])
      expect(() => view.text).toThrow(RangeError)
      expect(check(view)).toEqual(["text"])
    }
    const larger = S.view(bytesOf(3, 2, 65, 66, 5, 0, 0, 9))
    expect([larger.text.text, larger.sum]).toEqual(["AB", 9])
    expect(() => larger.n).toThrow(/^n: u16 is 2 bytes, but should be 3/)
    expect(check(larger)).toEqual(["n"])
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
    // A mistake in a type is not one in the bytes
    const Wrong = struct((e) => ({ fields: { a: e.field(() => u8.at(0) as never) } }))
    expect(() => check(Sized(Wrong).view(bytesOf(1, 1)))).toThrow(TypeError)
  })

  test("is not told where it ends twice, or by a struct that says it already", () => {
    const Fixed = struct({ fields: { mark: constant(u8, 7) } })
    expect(Sized(Fixed).encode({ data: { mark: 7 } })).toEqual(bytesOf(1, 7))
    expect(() => Sized(Fixed).read(bytesOf(2, 7, 0))).toThrow(/is 1 bytes, but should be 2/)
  })
})

describe("a layout", () => {
  const { struct, array, constant, none, u8, u16, bytes, utf8 } = le

  test("says where fields are, apart from which of them a view has", () => {
    const Text = struct((e) => {
      const n = e.field(u8)
      const text = e.field(utf8, { size: n })
      const mark = e.field(constant(u8, 7))
      e.layout(e.seq(mark, n, text))
      return { fields: { text } }
    })
    // The number is written from the text. Nothing can give the other, so that is 0.
    expect(Text.encode({ text: "hi" })).toEqual(bytesOf(0, 2, 104, 105))
    expect(Text.read(bytesOf(7, 2, 104, 105))).toEqual({ text: "hi" })
    expectTypeOf(Text.read(bytesOf(7, 0))).toEqualTypeOf<{ text: string }>()
    expect(() => Text.encode({ n: 2 } as never)).toThrow(/n: It is not a member/)
    // Something in it is wrong that has no name
    expect(check(Text.view(bytesOf(9, 0)))).toEqual([""])
    // Those with a place of their own are not in it, and can be past it
    const Apart = struct((e) => {
      const a = e.field(u8)
      const b = e.field(u16)
      e.layout(e.seq(b, a))
      return { fields: { 1: a, b, low: u8.at(0) } }
    })
    expect(Apart.read(bytesOf(1, 2, 3))).toEqual({ 1: 3, b: 0x201, low: 1 })
    expect(() =>
      struct((e) => {
        const [a, b] = [e.field(u8), e.field(u8, { at: 4 })]
        e.layout(e.seq(a, b))
        return { fields: { a, b } }
      }),
    ).toThrow(/b has a place of its own, so it cannot be in the layout/)
  })

  test("has each field in one place, and is said once", () => {
    let late!: FieldMaker
    const by = (declare: (e: FieldMaker, n: Field<BasicOf<number, true>>) => any) => () =>
      struct((e) => ({ fields: declare(e, e.field(u8)) }))
    for (const [wrong, message] of [
      [
        by((e, n) => {
          const data = e.field(bytes, { size: n })
          e.layout(e.par(n, e.seq(e.field(u8), data)))
          return { n, data }
        }),
        /data: It depends on n, which is in parallel with others/,
      ],
      [
        by((e, n) => {
          const data = e.field(bytes, { size: n })
          e.layout(e.seq(e.par(n, e.field(u16)), data))
          return { n, data }
        }),
        /data: It depends on n, which is in parallel with others/,
      ],
      [
        by((e, n) => {
          const text = e.field(Sized(utf8))
          e.layout(e.par(n, text))
          return { n, text }
        }),
        /text: It is in parallel with others, so its size must be known before/,
      ],
      [
        by((e, n) => {
          const some = e.field((get) => (get(n) === 1 ? u16 : none))
          e.layout(e.seq(n, e.par(some, e.field(u8))))
          return { n, some }
        }),
        /some: It is in parallel with others, so other fields cannot say what it is/,
      ],
      [
        () =>
          by((e, n) => {
            const some = e.field((get) => (get(n) === 1 ? u16 : none))
            e.layout(e.seq(e.par(n, e.field(u8)), some))
            return { n, some }
          })().view(bytesOf(1, 1, 1)),
        /some: It depends on n, which is in parallel with others/,
      ],
      [by((e, n) => (e.layout(e.seq(n, n)), { n })), /n is one field, but it has two places/],
      [by((e, n) => (e.layout(e.par(n, n)), { n })), /n is one field, but it has two places/],
      [by((e, n) => (e.layout(e.seq()), { n })), /n is not in the layout/],
      [by((e, n) => (e.layout(n), { n, a: u8 })), /a is not in the layout/],
      [by((e, n) => (e.layout(n), e.layout(n), { n })), /has one layout/],
      [by((e, n) => (by((inner) => (inner.layout(n), {}))(), { n })), /made for another struct/],
      // @ts-expect-error a layout is not a type
      [by((e, n) => ({ n, a: array(e.seq(n)) })), /Expected a type, and not a field or a layout/],
      // @ts-expect-error nor is a type a layout: it has no place in the struct
      [by((e, n) => (e.layout(e.seq(n, u8)), { n })), /made by the "e"/],
      [by((e, n) => ((late = e), e.layout(n), { u: e.par(n) })), /u has no type/],
      [
        by((e, n) => (e.layout(e.seq(e.rest(bytes), n)), { n })),
        /rest of a struct must be one of its/,
      ],
      [by((e, n) => (e.layout(e.seq(n, e.rest(bytes))), { n })), /or it would be lost/],
    ] as const) {
      expect(wrong).toThrow(message)
    }
    expect(() => late.layout(late.seq())).toThrow(/declared already/)
    const rest = (isLast: boolean) => () =>
      struct((e) => {
        const data = e.rest(bytes)
        const n = e.field(u8)
        const after = e.field(u8)
        e.layout(isLast ? e.seq(after, e.par(data, n)) : e.seq(e.par(data, n), after))
        return { fields: { data, n, after } }
      })
    expect(rest(false)).toThrow(/data is the rest of its struct, so it must be last/)
    expect(rest(true)().read(bytesOf(1, 2, 3))).toEqual({ data: bytesOf(2, 3), n: 2, after: 1 })
  })
})

describe("fields in parallel", () => {
  const { struct, basic, constant, array, sequence, none, u8, u16, u32, f32, utf8, bytes } = le
  const Any = struct((e) => {
    const kind = e.field(u8)
    const x = e.field(u16)
    const y = e.field(f32)
    const pair = e.field(array(u8, { length: 2 }))
    const end = e.field(u8)
    e.layout(e.seq(kind, e.par(x, y, pair), end))
    return { fields: { kind, x, y, pair, end } }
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
    const bits = (shift: number) =>
      basic({
        size: 1,
        get: (view: DataView, at: number) => (view.getUint8(at) >> shift) & 15,
        set: (view: DataView, at: number, n: number) => {
          view.setUint8(at, (view.getUint8(at) & (240 >> shift)) | (n << shift))
        },
      })
    const Halves = struct({ fields: { low: bits(0).at(0), high: bits(4).at(0) } })
    expect(Halves.encode({ low: 1, high: 2 })).toEqual(bytesOf(0x21))
  })

  test("are not needed for types that a tag says: one that is not there takes no bytes", () => {
    const Tagged = struct((e) => {
      const kind = e.field(u8)
      const x = e.field((get) => (get(kind) === 1 ? u16 : none))
      const n = e.field((get) => (get(kind) === 2 ? u8 : none))
      const text = e.field((get) => (get(kind) === 2 ? utf8 : none), { size: n })
      const mark = e.field((get) => (get(kind) === 3 ? constant(u8, 9) : none))
      const end = e.field(u8)
      return { fields: { kind, x, n, text, mark, end } }
    })
    const no = { x: undefined, n: undefined, text: undefined, mark: undefined, end: 7 }
    for (const [value, all] of [
      [{ ...no, kind: 0 }, bytesOf(0, 7)],
      [{ ...no, kind: 1, x: 5 }, bytesOf(1, 5, 0, 7)],
      [{ ...no, kind: 2, n: 2, text: "hi" }, bytesOf(2, 2, 104, 105, 7)],
      [{ ...no, kind: 3, mark: 9 }, bytesOf(3, 9, 7)],
    ] as const) {
      expect(Tagged.read(all)).toEqual(value)
      expect(Tagged.encode(value)).toEqual(all)
      for (let i = 0; i < all.length; i++) {
        expect(Tagged.measure(all.subarray(0, i))).toBeGreaterThan(i)
      }
      expect(Tagged.measure(all)).toBe(all.length)
      expect(check(Tagged.view(all))).toEqual([])
    }
    expect(Tagged.encode({ kind: 2, text: "hi", end: 7 })).toEqual(bytesOf(2, 2, 104, 105, 7))
    expect(Tagged.encode({ kind: 3, end: 7 })).toEqual(bytesOf(3, 0, 7))
    expect(check(Tagged.view(bytesOf(3, 8, 7)))).toEqual(["mark"])
  })

  const Pair = struct({ fields: { a: u16, b: u16 } })
  /** What is in it is one of these, whose size is before it */
  const Tagged = struct((e) => {
    const kind = e.field(u8)
    const size = e.field(u8)
    const code = e.field(u32, { size })
    const pair = e.field(Pair, { size })
    const text = e.field(Sized(utf8), { size })
    const items = e.field(array(u16), { size })
    const port = e.field(u8)
    e.layout(e.seq(kind, size, e.par(code, pair, text, items), port))
    return { fields: { kind, size, code, pair, text, items, port } }
  })

  test("are only looked into when they are asked for, so it does not matter which are not there", () => {
    const text = bytesOf(1, 3, 2, 104, 105, 9)
    expect(Tagged.encode({ kind: 1, text: { data: "hi" }, port: 9 })).toEqual(text)
    const view = Tagged.view(text)
    expect([view.text.data, view.port]).toEqual(["hi", 9])
    expect(() => view.code).toThrow(/code: .* is 4 bytes, but should be 3/)
    expect(() => (view.code = 1)).toThrow(/u32 is 4 bytes, but should be 3/)
    expect(() => view.pair).toThrow(/pair: .* needs 4 bytes, but only 3 are left/)
    expect(() => view.items).toThrow(/items: The length of an array is 1.5/)
    expect(structBytes(view)).toEqual(text)
    // Its value has all of them, so there is none if one is not there
    expect(() => Tagged.read(text)).toThrow(RangeError)
    const pair = bytesOf(2, 4, 255, 0, 1, 0, 9)
    expect(Tagged.encode({ kind: 2, pair: { a: 255, b: 1 }, port: 9 })).toEqual(pair)
    expect(Tagged.view(pair)).toMatchObject({ code: 0x100ff, pair: { a: 255, b: 1 }, port: 9 })
    expect(() => Tagged.view(pair).text).toThrow(RangeError)
    expect(Tagged.measure(pair)).toBe(pair.length)
    expect(() => Tagged.view(bytesOf(2, 200, 0))).toThrow(/needs 200 bytes, but only 1 are left/)
    expect(() => Tagged.view(bytesOf(2, 5, 0, 0, 0, 0, 0, 9)).pair).toThrow(/should be 5/)
    expect(check(Tagged.view(text))).toEqual([])
  })

  test("can be lists whose items take a number from before them", () => {
    const S = struct((e) => {
      const width = e.field(u8)
      const size = e.field(u8)
      const rows = e.field(array(array(u8, { length: width })), { size })
      const raw = e.field(bytes, { size })
      e.layout(e.seq(width, size, e.par(rows, raw)))
      return { fields: { width, size, rows, raw } }
    })
    const all = bytesOf(2, 4, 1, 2, 3, 4)
    expect(S.read(all).rows).toEqual([
      [1, 2],
      [3, 4],
    ])
    expect(S.encode({ width: 2, raw: bytesOf(1, 2, 3, 4) })).toEqual(all)
  })

  test("can have the rest, whatever that is read as, and a struct that has a size", () => {
    const Text = struct((e) => {
      const n = e.field(u8)
      return { size: 4, fields: { n, data: e.field(utf8, { size: n }) } }
    })
    const S = struct((e) => {
      const text = e.field(Text)
      const items = e.rest(array(u16))
      const raw = e.rest(bytes)
      e.layout(e.par(text, items, raw))
      return { fields: { text, items, raw } }
    })
    const view = S.view(bytesOf(9, 8, 7, 6, 5))
    expect(view.raw).toEqual(bytesOf(9, 8, 7, 6, 5))
    expect(() => view.items).toThrow(/items: The length of an array is 2.5/)
    expect(() => view.text).toThrow(/data: .* needs 9 bytes, but only 3 are left/)
    expect(Sized(S).encode({ data: { raw: bytesOf(9, 8, 7, 6) } })).toEqual(bytesOf(4, 9, 8, 7, 6))
  })

  test("are not written unless they are given, or checked, since nothing says which is there", () => {
    const S = struct((e) => {
      const code = e.field(u16)
      const mark = e.field(constant(u8, 9))
      const id = e.field(u8)
      e.layout(e.par(code, e.seq(mark, id)))
      return { fields: { code, mark, id } }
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
      return { fields: { n, a: u8.at(0), data: e.field(utf8, { size: n }) } }
    })
    expect(() => Over.encode({ data: "AB" })).toThrow(/^data: It does not hold what it is given/)
    const Moved = struct((e) => {
      const [a, b] = [e.field(u8), e.field(u8)]
      return { fields: { a, b, x: e.field(u16, { at: a }), y: e.field(u8, { at: b }) } }
    })
    expect(Moved.encode({ x: 1, y: 9 })).toEqual(bytesOf(2, 4, 1, 0, 9))
    expect(() => Moved.encode({ x: 1, b: 0, y: 1 })).toThrow(/x: It is not where it is read/)
    // Nor over what is in one that is not given, unless that need not be there
    const by = (isInPar: boolean) =>
      struct((e) => {
        const [size, at] = [e.field(u8), e.field(u8)]
        const [text, raw] = [e.field(Text, { size }), e.field(bytes, { size })]
        e.layout(e.seq(size, at, isInPar ? e.par(text, raw) : e.seq(text, raw)))
        return { fields: { size, at, text, raw, over: e.field(u8, { at }) } }
      })
    const over = { size: 1, at: 2, over: 5 }
    expect(() => by(false).encode(over)).toThrow(/text: utf8 needs 5 bytes/)
    expect(by(true).encode(over)).toEqual(bytesOf(1, 2, 5))
    const Large = struct((e) => {
      const size = e.field(u16)
      return { fields: { size, data: e.field(bytes, { size }), first: u8.at(0) } }
    })
    expect(Large.encode({ size: 5000 }).length).toBe(5002)
  })

  test("can be groups of others, and lists by a number outside", () => {
    const S = struct((e) => {
      const count = e.field(u8)
      const a = e.field(u8)
      const b = e.field(u16)
      const c = e.field(u8)
      const items = e.field(array(u8, { length: count }))
      const end = e.field(u8)
      e.layout(e.seq(count, e.par(e.seq(a, e.par(b, c)), items), end))
      return { fields: { count, a, b, c, items, end } }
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
    expect(S.encode({ items: [1], end: 5 })).toEqual(bytesOf(1, 1, 0, 0, 5))
    expect(S.encode({ c: 2, end: 5 })).toEqual(bytesOf(0, 0, 2, 0, 5))
    const both = bytesOf(1, 1, 0, 0, 5, 4, 1, 2, 3, 4, 5)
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
    const a = e.field(array(u8, { length: count }))
    const b = e.field(array(u16, { length: count }))
    const raw = e.field(bytes, { size: count })
    const end = e.field(u8)
    const late = e.field(array(u8, { length: count }))
    e.layout(e.seq(count, e.par(b, a, raw), end, late))
    return { fields: { count, a, b, raw, end, late } }
  })
  const all = Counted.encode({ a: [1, 2], end: 9 })
  expect(all).toEqual(bytesOf(2, 1, 2, 0, 0, 9, 0, 0))
  expect(Counted.read(all)).toMatchObject({ a: [1, 2], b: [0x201, 0], end: 9 })
  // Those went by it, so it cannot change after that
  expect(() => Counted.encode({ end: 9, late: [1] })).toThrow(/late: It needs count to be 1/)
})

describe("an optional field", () => {
  const { struct, array, sequence, u8, u16, f32, bytes } = le
  const Info = struct((e) => ({
    fields: { id: u8, a: e.optional(u16), b: e.optional(u8) },
  }))

  test("is there if its place is in the struct", () => {
    const all = bytesOf(1, 2, 0, 3, 9)
    const read = (size: number) => Info.read(all.subarray(0, size))
    expect([1, 2].map(read)).toEqual(Array(2).fill({ id: 1, a: undefined, b: undefined }))
    expect(read(3)).toEqual({ id: 1, a: 2, b: undefined })
    expect([4, 5].map(read)).toEqual(Array(2).fill({ id: 1, a: 2, b: 3 }))
    expect(() => read(0)).toThrow(RangeError)
    expectTypeOf(Info.view(all).a).toEqualTypeOf<number | undefined>()
    // It does not say so, but this does: some are cut off, or it has more than is known
    const failing = [1, 2, 3, 4, 5].map((size) => check(Info.view(all.slice(0, size))))
    expect(failing).toEqual([[], [""], [], [], [""]])
    const short = Info.view(bytesOf(1))
    expect(() => (short.a = 1)).toThrow(/a is not in this struct/)
    const view = Info.view(bytesOf(1, 2, 0))
    view.a = 5
    expect(structBytes(view)).toEqual(bytesOf(1, 5, 0))
  })

  test("leaves it to something else to say where the struct ends", () => {
    for (const name of ["encode", "measure", "viewPrefix"]) expect(name in Info).toBe(false)
    // @ts-expect-error nothing says its size
    expect(() => Info.alloc()).toThrow(/does not say where it ends/)
    expect(structBytes(Info.alloc({ id: 1 }, 3))).toEqual(bytesOf(1, 0, 0))
    expect(write(Info, 3, { id: 1 })).toEqual(bytesOf(1, 0, 0))
    expect(() => write(Info, 3, { b: 1 })).toThrow(/^b/)

    const Framed = Sized(Info)
    // What it is given says it, and those before that are there too
    expect(Framed.encode({ data: { id: 1 } })).toEqual(bytesOf(1, 1))
    expect(Framed.encode({ data: { id: 1, a: 2 } })).toEqual(bytesOf(3, 1, 2, 0))
    expect(Framed.encode({ data: { id: 1, b: 3 } })).toEqual(bytesOf(4, 1, 0, 0, 3))
    // A size that is given is used, as there can be more than what is known
    for (const size of [1, 2, 3, 4, 6]) {
      const bytes = Framed.encode({ size, data: { id: 1 } })
      expect(bytes).toEqual(bytesOf(size, 1, ...Array<number>(size - 1).fill(0)))
      expect(Framed.encode(Framed.read(bytes))).toEqual(bytes)
    }
    expect(sequence(Framed).read(bytesOf(1, 7, 3, 7, 1, 0))).toEqual([
      { size: 1, data: { id: 7, a: undefined, b: undefined } },
      { size: 3, data: { id: 7, a: 1, b: undefined } },
    ])
    expect(array(Info, { stride: 3 }).read(bytesOf(1, 2, 0))[0]).toMatchObject({ a: 2 })
  })

  test("before the rest: what is not known, or is cut off, is in that", () => {
    const S = struct((e) => ({
      fields: { id: u8, a: e.optional(u16), more: e.rest(bytes) },
    }))
    for (const [all, value] of [
      [bytesOf(1), { id: 1, a: undefined, more: bytesOf() }],
      [bytesOf(1, 2), { id: 1, a: undefined, more: bytesOf(2) }],
      [bytesOf(1, 2, 0), { id: 1, a: 2, more: bytesOf() }],
      [bytesOf(1, 2, 0, 8, 9), { id: 1, a: 2, more: bytesOf(8, 9) }],
    ] as const) {
      expect(S.read(all)).toEqual(value)
      expect(Sized(S).encode({ data: value })).toEqual(bytesOf(all.length, ...all))
      expect(check(S.view(all))).toEqual([])
    }
    // There is space for the one that is left out
    expect(() => Sized(S).encode({ data: { id: 1, more: bytesOf(8, 9) } })).toThrow(RangeError)
  })

  test("can have a size that another says, and be in parallel", () => {
    /** There is a heading if there is space for one before the results */
    const Profile = struct((e) => {
      const count = e.field(u16)
      const plain = e.field(array(u16, { length: count }))
      const heading = e.field(f32)
      const results = e.field(array(u16, { length: count }))
      e.layout(e.seq(count, e.par(plain, e.seq(heading, results))))
      return {
        fields: { count, plain, heading: e.optional(heading), results: e.optional(results) },
      }
    })
    const short = bytesOf(2, 0, 1, 0, 2, 0)
    const long = bytesOf(2, 0, 0, 0, 0, 63, 1, 0, 2, 0)
    expect(Profile.read(short)).toMatchObject({ count: 2, plain: [1, 2], results: undefined })
    expect(Profile.read(long)).toMatchObject({ count: 2, heading: 0.5, results: [1, 2] })
    expect(Sized(Profile).encode({ data: { plain: [1, 2] } })).toEqual(bytesOf(6, ...short))
    // There need not be space for a heading
    expect(Sized(Profile).encode({ data: { plain: [1] } })).toEqual(bytesOf(4, 1, 0, 1, 0))
    expect(Sized(Profile).encode({ data: { heading: 0.5, results: [1, 2] } })).toEqual(
      bytesOf(10, ...long),
    )
    for (const all of [short, long])
      expect(write(Profile, all.length, Profile.read(all))).toEqual(all)
  })

  test("can be some bytes that another says the size of", () => {
    const S = struct((e) => {
      const n = e.field(u8)
      return { fields: { n, data: e.optional(e.field(bytes, { size: n })) } }
    })
    expect(S.read(bytesOf(2, 3, 4))).toEqual({ n: 2, data: bytesOf(3, 4) })
    expect(S.read(bytesOf(2, 3))).toEqual({ n: 2, data: undefined })
  })

  test("has a place that no other field says", () => {
    for (const [wrong, message] of [
      [
        () => struct((e) => ({ fields: { a: e.optional(e.field((_get) => u8)) } })),
        /a: It is optional, so other fields cannot say/,
      ],
      [
        () =>
          struct((e) => {
            const to = e.field(u8)
            return { fields: { to, a: e.optional(e.field(bytes, { to })) } }
          }),
        /a: It is optional, so other fields cannot say/,
      ],
      [() => struct((e) => ({ fields: { a: e.optional(e.rest(bytes)) } })), /it is always there/],
      [() => struct((e) => ({ size: 1, fields: { a: e.optional(u8) } })), /has no optional fields/],
      [
        () =>
          struct((e) => {
            const n = e.field(u8)
            return { fields: { n, a: e.optional(e.field(u8, { at: n })) } }
          }),
        /a: It is optional, so other fields cannot say/,
      ],
      [
        () => struct((e) => ({ fields: { a: e.optional(sequence(u8, { length: 1 })) } })),
        /its size must be known before/,
      ],
    ] as const) {
      expect(wrong).toThrow(message)
    }
    // A class can be optional too, though it is a function
    const Point = struct({ fields: { x: u8, y: u8 } })
    const Maybe = struct((e) => ({ fields: { id: u8, at: e.optional(Point) } }))
    expect(Maybe.read(bytesOf(1))).toEqual({ id: 1, at: undefined })
    expect(Maybe.read(bytesOf(1, 2, 3))).toEqual({ id: 1, at: { x: 2, y: 3 } })
  })
})

// ---- making and checking ----

describe("write", () => {
  test("puts a whole value over whatever was there: what is left out is 0", () => {
    const target = new Uint8Array(18).fill(255)
    Packet.write(target, { count: 0, sum: 9 })
    expect(target).toEqual(bytesOf(...Array<number>(17).fill(0), 9))
  })

  test("changes nothing if there is an error, which says where it is", () => {
    const target = packetBytes.slice()
    const wrong = (given: object) => () => Packet.write(target, { ...packetValue, ...given })
    expect(wrong({ points: [{ x: 1 }, { x: 300 }] })).toThrow(/^points\.1\.x: u8 cannot hold 300/)
    expect(wrong({ points: [{ x: 1 }] })).toThrow(/names: It needs count to be 2, but it is 1/)
    expect(wrong({ points: 3 })).toThrow(/^points: It must be an array/)
    expect(wrong({ names: [] })).toThrow(/names: It needs count to be 0, but it is 2/)
    expect(wrong({ other: 1 })).toThrow(/^other: It is not a member/)
    expect(wrong({ count: 0, points: [], names: [] })).toThrow(/is 18 bytes, not 29/)
    expect(target).toEqual(packetBytes)
  })
})

describe("alloc", () => {
  test("makes a struct with room for as many as it is told, to fill in", () => {
    const p = Packet.alloc({ count: 2, size: 7, names: [{ n: 2 }, { n: 3 }] })
    expect(p).toBeInstanceOf(Packet)
    expect(toObject(p)).toMatchObject({ start: 0, version: 0, sum: 0, tags: [0, 0] })
    expect(check(p)).toEqual(["start"])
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
  const { struct, constant, array, u8, bytes } = le

  test("goes through all that is in a struct, by path; and that is read whatever it holds", () => {
    const Item = struct({ fields: { tag: constant(u8, 7), n: u8 } })
    const S = struct({
      fields: { items: array(Item, { length: 2 }), zeros: constant(bytes, new Uint8Array(2)) },
    })
    const s = new S(bytesOf(7, 2, 6, 3, 0, 5))
    expect(check(s)).toEqual(["items.1.tag", "zeros"])
    expect(s.items.item(1).tag).toBe(6)
    expect(check(s.items.item(1))).toEqual(["tag"])
    expect(check(s.items.item(0))).toEqual([])
  })
})
