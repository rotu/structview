import {
  bigintbe,
  bigintle,
  biguintbe,
  biguintle,
  bool,
  defineArray,
  defineStruct,
  f32,
  f64,
  fromDataView,
  i16,
  i32,
  i32be,
  i64,
  i64be,
  i8,
  type ScalarType,
  Struct,
  structByteOffset,
  structBytes,
  substruct,
  u16,
  u16be,
  u32,
  u64,
  u64be,
  u8,
} from "#src/mod.ts"
import { expect, test } from "vitest"

/** A new array of `type` over `arg`, as `new (defineArray({ of: type }))(arg)` */
function arrayOf<T>(type: ScalarType<T>, arg: ConstructorParameters<typeof Struct>[0]) {
  return new (defineArray({ of: type }))(arg)
}

test("scalar array items", () => {
  const buffer = new ArrayBuffer(10)
  const view = arrayOf(u16, { buffer }) // 5 items, little-endian
  expect(view.length).toBe(5)

  view.setItem(0, 0xffff)
  view.setItem(1, 0x1234)
  expect([view.item(0), view.item(1), view.item(2)]).toEqual([0xffff, 0x1234, 0])
  expect([...new Uint8Array(buffer, 2, 2)]).toEqual([0x34, 0x12])

  for (const index of [-1, 5]) {
    expect(() => view.item(index)).toThrow(RangeError)
    expect(() => view.setItem(index, 0)).toThrow(RangeError)
  }

  // set takes any iterable with a length, such as a TypedArray, starting at an item index
  view.set(new Uint16Array([10, 20]), 3)
  expect([...view]).toEqual([0xffff, 0x1234, 0, 10, 20])
  expect(() => view.set([1, 2], 4)).toThrow(RangeError) // would overflow
})

test("scalar array at an odd byteOffset", () => {
  const buffer = new ArrayBuffer(20)
  const bytes = new Uint8Array(buffer)

  // A native typed array refuses this offset outright
  expect(() => new Uint32Array(buffer, 1, 4)).toThrow(RangeError)

  const words = arrayOf(u16, { buffer, byteOffset: 1, byteLength: 8 })
  expect(words.length).toBe(4)
  words.setItem(0, 0x1234)
  words.setItem(3, 0xabcd)
  expect(words.item(0)).toBe(0x1234)
  expect(words.item(3)).toBe(0xabcd)
  // Little-endian, starting at byte 1
  expect([...bytes.subarray(0, 3)]).toEqual([0, 0x34, 0x12])
  expect([...bytes.subarray(7, 10)]).toEqual([0xcd, 0xab, 0])

  bytes.fill(0)
  const dwords = arrayOf(u32, { buffer, byteOffset: 3, byteLength: 16 })
  expect(dwords.length).toBe(4)
  dwords.set(new Uint32Array([1, 0xdeadbeef]), 1)
  expect([...dwords]).toEqual([0, 1, 0xdeadbeef, 0])
  expect([...bytes.subarray(11, 15)]).toEqual([0xef, 0xbe, 0xad, 0xde])

  const doubles = arrayOf(f64, { buffer, byteOffset: 1, byteLength: 16 })
  doubles.setItem(1, Math.PI)
  expect(doubles.item(1)).toBe(Math.PI)
  expect([...doubles]).toEqual([doubles.item(0), Math.PI])
})

test("scalar array length ignores trailing partial elements", () => {
  const view = arrayOf(u32, { buffer: new ArrayBuffer(10) })
  expect(view.length).toBe(2)
  expect(() => view.item(2)).toThrow(RangeError)
})

test("scalar array rejects non-integer indices and offsets", () => {
  const view = arrayOf(u16, { buffer: new ArrayBuffer(8) })
  expect(() => view.item(0.5)).toThrow(RangeError)
  expect(() => view.setItem(1.5, 0)).toThrow(RangeError)
  expect(() => view.item(NaN)).toThrow(RangeError)
  expect(() => view.set([1], 0.5)).toThrow(RangeError)
  expect(() => view.set([1], -1)).toThrow(RangeError)
})

test("scalar arrays reject a scalar type with a bad BYTE_LENGTH", () => {
  const withByteLength = (BYTE_LENGTH: number): ScalarType<number> => ({
    BYTE_LENGTH,
    decode: (view, o) => u8.decode(view, o),
    encode: (view, o, v) => u8.encode(view, o, v),
  })
  expect(() => defineArray({ of: withByteLength(0) })).toThrow(RangeError)
  expect(() => defineArray({ of: withByteLength(1.5) })).toThrow(RangeError)
})

// Big-endian 24-bit unsigned integers, through DataView methods
const u24be = fromDataView({
  BYTE_LENGTH: 3,
  decode: (dv, o) => (dv.getUint16(o) << 8) | dv.getUint8(o + 2),
  encode: (dv, o, v: number) => {
    dv.setUint16(o, v >>> 8)
    dv.setUint8(o + 2, v & 0xff)
  },
})

test("scalar array with a scalar type from fromDataView", () => {
  const buffer = new ArrayBuffer(10)
  const view = arrayOf(u24be, { buffer, byteOffset: 1 })
  expect(view.length).toBe(3)

  view.set([0x010203, 0xabcdef, 0xffffff])
  expect([...view]).toEqual([0x010203, 0xabcdef, 0xffffff])
  expect([...new Uint8Array(buffer)]).toEqual([0, 1, 2, 3, 0xab, 0xcd, 0xef, 0xff, 0xff, 0xff])
  view.setItem(1, 0x123456)
  expect(view.item(1)).toBe(0x123456)
})

test("a scalar type from fromDataView is also a field factory", () => {
  expect(u24be.BYTE_LENGTH).toBe(3)
  expect(Object.isFrozen(u24be)).toBe(true)
  class Header extends defineStruct({ tag: u8(0), size: u24be(1) }) {}
  const bytes = new Uint8Array(4)
  const header = new Header(bytes)
  header.size = 0x010203
  expect([...bytes]).toEqual([0, 1, 2, 3])
  expect(header.size).toBe(0x010203)

  // decode and encode take a plain DataView too, and give it to your functions as it is
  const dv = new DataView(new ArrayBuffer(4))
  u24be.encode(dv, 1, 0xabcdef)
  expect([dv.getUint8(1), u24be.decode(dv, 1)]).toEqual([0xab, 0xabcdef])
})

test("fromDataView checks a scalar type", () => {
  const decode = (dv: DataView, o: number) => dv.getUint8(o)
  const encode = (dv: DataView, o: number, v: number) => dv.setUint8(o, v)
  expect(() => fromDataView({ BYTE_LENGTH: 0, decode, encode })).toThrow(RangeError)
  expect(() => fromDataView({ BYTE_LENGTH: 2.5, decode, encode })).toThrow(RangeError)
  // @ts-expect-error encode is required
  expect(() => fromDataView({ BYTE_LENGTH: 1, decode })).toThrow(TypeError)
})

test("a scalar type's decode and encode are called without this, and its type is exact", () => {
  // Pulled out of an object, as a field and an array do
  const { decode, encode } = u24be
  const dv = new DataView(new ArrayBuffer(3))
  encode(dv, 0, 0x010203)
  expect(decode(dv, 0)).toBe(0x010203)

  const digit: ScalarType<0 | 1> = {
    BYTE_LENGTH: 1,
    decode: (view, o) => (view.getUint8(o) ? 1 : 0),
    encode: (view, o, v) => view.setUint8(o, v),
  }
  // Its encode takes only 0 or 1, so it is not a scalar type of every number
  // @ts-expect-error
  const anyNumber: ScalarType<number> = digit
  expect(anyNumber).toBe(digit)
})

test("scalar array with a hand-written scalar type", () => {
  // Big-endian 24-bit unsigned integers, built from built-in scalar types
  const handWritten: ScalarType<number> = {
    BYTE_LENGTH: 3,
    decode: (view, o) => (u16be.decode(view, o) << 8) | u8.decode(view, o + 2),
    encode: (view, o, v) => {
      u16be.encode(view, o, v >>> 8)
      u8.encode(view, o + 2, v & 0xff)
    },
  }
  const buffer = new ArrayBuffer(10)
  const view = arrayOf(handWritten, { buffer, byteOffset: 1 })
  expect(view.length).toBe(3)

  view.set([0x010203, 0xabcdef, 0xffffff])
  expect([...view]).toEqual([0x010203, 0xabcdef, 0xffffff])
  expect([...new Uint8Array(buffer)]).toEqual([0, 1, 2, 3, 0xab, 0xcd, 0xef, 0xff, 0xff, 0xff])
})

test("scalar array set from another array of the same scalar type", () => {
  const buffer = new ArrayBuffer(16)
  const src = arrayOf(u16, { buffer, byteOffset: 1, byteLength: 6 })
  src.set([0x1111, 0x2222, 0x3333])

  const dst = arrayOf(u16, { byteLength: 10 })
  dst.set(src, 1)
  expect([...dst]).toEqual([0, 0x1111, 0x2222, 0x3333, 0])
})

test("scalar array set handles overlapping views", () => {
  const buffer = new ArrayBuffer(12)
  const all = arrayOf(u16, { buffer })
  all.set([1, 2, 3, 4, 5, 6])

  // Shift elements 0..3 right by one, within the same buffer
  const head = arrayOf(u16, { buffer, byteLength: 8 })
  all.set(head, 1)
  expect([...all]).toEqual([1, 1, 2, 3, 4, 6])
})

test("scalar array set converts between scalar types by value", () => {
  // Same element size, different encoding: must not be copied bytewise.
  const floats = arrayOf(f32, { byteLength: 8 })
  floats.set([1, -2])

  const ints = arrayOf(i32, { byteLength: 8 })
  ints.set(floats)
  expect([...ints]).toEqual([1, -2])

  // Unlike a typed array's, a value the type cannot hold throws, rather than being truncated
  floats.set([1.5, -2])
  expect(() => ints.set(floats)).toThrow(RangeError)
  const bytes = arrayOf(u8, { byteLength: 3 })
  expect(() => bytes.set(new Int8Array([-1, -2, -3]))).toThrow(RangeError)

  bytes.set([10, 20, 30])
  expect([...bytes]).toEqual([10, 20, 30])
})

test("an integer type throws for a value it cannot hold", () => {
  const cases: [ScalarType<any>, unknown[], unknown[]][] = [
    [u8, [0, 255], [-1, 256, 1.5, NaN, Infinity, "1", 1n]],
    [i8, [-128, 127], [-129, 128, 0.5]],
    [u16, [0, 0xffff], [-1, 0x10000]],
    [i16, [-0x8000, 0x7fff], [-0x8001, 0x8000]],
    [u32, [0, 0xffff_ffff], [-1, 2 ** 32]],
    [i32, [-(2 ** 31), 2 ** 31 - 1], [-(2 ** 31) - 1, 2 ** 31]],
    [u16be, [0xffff], [0x10000]],
    [i32be, [-(2 ** 31)], [2 ** 31]],
    [u64, [0n, 2n ** 64n - 1n], [-1n, 2n ** 64n, 1]],
    [i64, [-(2n ** 63n), 2n ** 63n - 1n], [-(2n ** 63n) - 1n, 2n ** 63n]],
    [u64be, [2n ** 64n - 1n], [2n ** 64n]],
    [i64be, [-(2n ** 63n)], [2n ** 63n]],
  ]
  const dv = new DataView(new ArrayBuffer(8))
  for (const [type, good, bad] of cases) {
    for (const value of good) {
      type.encode(dv, 0, value)
      expect(type.decode(dv, 0)).toBe(value)
    }
    for (const value of bad) expect(() => type.encode(dv, 0, value), String(value)).toThrow()
  }
  // As fields, too
  class S extends defineStruct({ a: u8(0), b: biguintle(1, 3) }) {}
  const s = new S(new Uint8Array(4))
  expect(() => (s.a = 300)).toThrow(/300 is not a u8/)
  expect(() => (s.b = 2n ** 24n)).toThrow(RangeError)
  s.b = 2n ** 24n - 1n
  expect(s.b).toBe(2n ** 24n - 1n)
  // Integer fields of any byte length, in either byte order, signed or not
  class Wide extends defineStruct({
    ule: biguintle(0, 2),
    ile: bigintle(0, 2),
    ube: biguintbe(2, 2),
    ibe: bigintbe(2, 2),
  }) {}
  const w = new Wide(new Uint8Array(4))
  for (const [field, type, good, bad] of [
    ["ule", "biguintle", [0n, 0xffffn], [-1n, 0x10000n]],
    ["ube", "biguintbe", [0n, 0xffffn], [-1n, 0x10000n]],
    ["ile", "bigintle", [-0x8000n, 0x7fffn], [-0x8001n, 0x8000n, 0xffffn]],
    ["ibe", "bigintbe", [-0x8000n, 0x7fffn], [-0x8001n, 0x8000n, 0xffffn]],
  ] as const) {
    for (const value of good) {
      w[field] = value
      expect(w[field]).toBe(value)
    }
    for (const value of bad) {
      expect(() => (w[field] = value), `${field} = ${value}`).toThrow(`is not a ${type}`)
    }
  }
})

test("scalar array iterator", () => {
  const view = arrayOf(u16, { buffer: new ArrayBuffer(9), byteOffset: 1 })
  view.set([10, 20, 30, 40])

  // An iterator is itself iterable, and separate iterators are independent
  const it = view[Symbol.iterator]()
  expect(it[Symbol.iterator]()).toBe(it)
  expect(it.next()).toEqual({ value: 10, done: false })
  expect([...view]).toEqual([10, 20, 30, 40])
  expect([...it]).toEqual([20, 30, 40])
  // Once done, the value is what the type reads from zeroed bytes, so it is always a number here
  expect(it.next()).toEqual({ value: 0, done: true })
  expect(arrayOf(u64, { byteLength: 0 })[Symbol.iterator]().next()).toEqual({
    value: 0n,
    done: true,
  })
  expect(arrayOf(bool, { byteLength: 0 })[Symbol.iterator]().next()).toEqual({
    value: false,
    done: true,
  })

  // Stopping early is fine
  for (const x of view) {
    expect(x).toBe(10)
    break
  }

  // Values written after iteration starts are seen; the length is fixed at the start
  const it2 = view[Symbol.iterator]()
  it2.next()
  view.setItem(1, 99)
  expect([...it2]).toEqual([99, 30, 40])

  expect([...arrayOf(f64, { byteLength: 0 })]).toEqual([])
})

test("scalar array iterator over a resizable buffer", () => {
  const buffer = new ArrayBuffer(8, { maxByteLength: 16 })
  const view = arrayOf(u32, { buffer })
  view.set([1, 2])
  buffer.resize(12)
  expect([...view]).toEqual([1, 2, 0])

  // Shrinking during iteration: the length was read at the start, so the next read is out of range
  const it = view[Symbol.iterator]()
  it.next()
  buffer.resize(4)
  expect(() => it.next()).toThrow(RangeError)
})

test("scalar array subarray", () => {
  const buffer = new ArrayBuffer(13)
  const view = arrayOf(u16, { buffer, byteOffset: 1 }) // 6 elements, unaligned
  view.set([0, 1, 2, 3, 4, 5])

  const sub = view.subarray(1, 4)
  expect(sub).toBeInstanceOf(Struct)
  expect(sub.length).toBe(3)
  expect([...sub]).toEqual([1, 2, 3])

  // Shares memory both ways
  sub.setItem(0, 100)
  expect(view.item(1)).toBe(100)
  view.setItem(3, 300)
  expect(sub.item(2)).toBe(300)

  // Defaults, negative indices, clamping, truncation and empty ranges, as for TypedArray
  expect([...view.subarray()]).toEqual([...view])
  expect([...view.subarray(4)]).toEqual([4, 5])
  expect([...view.subarray(-2)]).toEqual([4, 5])
  expect([...view.subarray(-100, 2)]).toEqual([0, 100])
  expect([...view.subarray(5, 100)]).toEqual([5])
  expect([...view.subarray(1.9, 3.9)]).toEqual([100, 2])
  expect([...view.subarray(Number.NaN, 1)]).toEqual([0])
  expect(view.subarray(4, 2).length).toBe(0)
  expect(view.subarray(6).length).toBe(0)

  // Matches TypedArray.prototype.subarray for the same arguments
  const native = new Uint16Array([0, 1, 2, 3, 4, 5])
  const argSets: [number?, number?][] = [[], [2], [-3], [1, -1], [-4, -2], [3, 1], [0, 0], [-7, 7]]
  const fresh = arrayOf(u16, { byteLength: 12 })
  fresh.set(native)
  for (const args of argSets) {
    expect([...fresh.subarray(...args)]).toEqual([...native.subarray(...args)])
  }

  // Nested subarrays keep the right offset
  expect([...view.subarray(1).subarray(2, 4)]).toEqual([300, 4])
})

// ---- arrays of structs, and what every array shares ---------------------------------------------

class Pair extends defineStruct({ a: u8(0), b: u8(1) }) {
  static BYTE_LENGTH = 2
}

test("byteStride defaults to of.BYTE_LENGTH", () => {
  const Pairs = defineArray({ of: Pair })
  const pairs = new Pairs({ buffer: new Uint8Array([1, 2, 3, 4, 5, 6]).buffer })
  expect(pairs.length).toBe(3)
  expect([...pairs].map((p) => [p.a, p.b])).toEqual([
    [1, 2],
    [3, 4],
    [5, 6],
  ])
  // A scalar type's BYTE_LENGTH too
  expect(arrayOf(u32, { byteLength: 12 }).length).toBe(3)
  // A larger stride leaves gaps between items
  const Padded = defineArray({ of: Pair, byteStride: 3 })
  const padded = new Padded({ buffer: new Uint8Array([1, 2, 0, 3, 4, 0]).buffer })
  expect([...padded].map((p) => p.b)).toEqual([2, 4])
})

test("defineArray requires byteStride when of has no BYTE_LENGTH", () => {
  const Unsized = defineStruct({ a: u8(0) })
  // @ts-expect-error byteStride is required
  expect(() => defineArray({ of: Unsized })).toThrow(TypeError)
  expect(defineArray({ of: Unsized, byteStride: 1 }).BYTE_LENGTH).toBeUndefined()
})

test("defineArray checks its options", () => {
  expect(() => defineArray({ of: u8, length: -1 })).toThrow(RangeError)
  expect(() => defineArray({ of: u8, length: 1.5 })).toThrow(RangeError)
  expect(() => defineArray({ of: u8, byteStride: 0 })).toThrow(RangeError)
  expect(() => defineArray({ of: u8, byteStride: 1.5 })).toThrow(RangeError)
  // Items may not overlap
  expect(() => defineArray({ of: u32, byteStride: 2 })).toThrow(RangeError)
  expect(() => defineArray({ of: Pair, byteStride: 1 })).toThrow(RangeError)
  // @ts-expect-error not a struct class or scalar type
  expect(() => defineArray({ of: {}, byteStride: 1 })).toThrow(TypeError)
  // A class that does not make structs. TypeScript does not catch this one: a Uint8Array has
  // everything the Struct type declares.
  expect(() => defineArray({ of: Uint8Array, byteStride: 1 })).toThrow(TypeError)
})

test("defineArray still takes a struct class as struct, as in 0.16", () => {
  const Pairs = defineArray({ struct: Pair, byteStride: 2, length: 2 })
  const pairs = new Pairs({ buffer: new Uint8Array([1, 2, 3, 4]).buffer })
  expect([...pairs].map((p) => [p.a, p.b])).toEqual([
    [1, 2],
    [3, 4],
  ])
  expect(Pairs.BYTE_LENGTH).toBe(4)
  // byteStride defaults to BYTE_LENGTH, as with of
  expect(new (defineArray({ struct: Pair }))({ byteLength: 6 }).length).toBe(3)
  // @ts-expect-error of or struct, not both
  expect(() => defineArray({ of: Pair, struct: Pair })).toThrow(TypeError)
  // @ts-expect-error struct takes only a struct class
  expect(() => defineArray({ struct: u8 })).toThrow(TypeError)
})

test("an array with a fixed length has a BYTE_LENGTH, so alloc needs no arguments", () => {
  class Samples extends defineArray({ of: f32, length: 4 }) {}
  expect(Samples.BYTE_LENGTH).toBe(16)
  const samples = Samples.alloc()
  expect(samples).toBeInstanceOf(Samples)
  expect(samples.length).toBe(4)
  expect(structBytes(samples).byteLength).toBe(16)

  // length times byteStride, including any gap after the last item, like C's sizeof
  expect(defineArray({ of: u16, byteStride: 4, length: 3 }).BYTE_LENGTH).toBe(12)
  expect(defineArray({ of: Pair, length: 5 }).BYTE_LENGTH).toBe(10)
  // Without a fixed length, there is none
  expect(defineArray({ of: f32 }).BYTE_LENGTH).toBeUndefined()
  expect(() => defineArray({ of: f32 }).alloc()).toThrow(TypeError)
})

test("arrays nest, and work as substruct fields", () => {
  const Row = defineArray({ of: u8, length: 3 })
  const Grid = defineArray({ of: Row, length: 2 })
  expect(Grid.BYTE_LENGTH).toBe(6)
  const grid = Grid.alloc()
  grid.item(1).setItem(2, 9)
  expect([...structBytes(grid)]).toEqual([0, 0, 0, 0, 0, 9])
  expect([...grid].map((row) => [...row])).toEqual([
    [0, 0, 0],
    [0, 0, 9],
  ])

  // substruct sizes the field from the array's BYTE_LENGTH
  const Record = defineStruct({ tag: u8(0), grid: substruct(Grid, 1), rest: substruct(Struct, 1) })
  const record = new Record({ byteLength: 10 })
  expect(structBytes(record.grid).byteLength).toBe(6)
  expect(structBytes(record.rest).byteLength).toBe(9)
  record.grid.item(0).setItem(0, 7)
  expect(structBytes(record)[1]).toBe(7)
})

test("item checks its index", () => {
  const Pairs = defineArray({ of: Pair })
  // 5 bytes hold 2 whole pairs; the last byte is not an item
  const pairs = new Pairs({ buffer: new ArrayBuffer(8), byteOffset: 2, byteLength: 5 })
  expect(pairs.length).toBe(2)
  for (const index of [-1, 2, 0.5, NaN]) {
    expect(() => pairs.item(index)).toThrow(RangeError)
  }
  expect(pairs.item(1).a).toBe(0)
})

test("struct items are live views, and have no setItem", () => {
  const Pairs = defineArray({ of: Pair, length: 2 })
  const pairs = Pairs.alloc()
  pairs.item(1).b = 5
  expect(pairs.item(1).b).toBe(5)
  expect([...structBytes(pairs)]).toEqual([0, 0, 0, 5])
  expect("setItem" in pairs).toBe(false)
  // @ts-expect-error struct arrays have no setItem
  expect(pairs.setItem).toBeUndefined()
})

test("items and substruct fields are instances of the class, made without its constructor", () => {
  let constructed = 0
  class Counted extends Pair {
    static BYTE_LENGTH = 2
    constructor(arg: ConstructorParameters<typeof Pair>[0]) {
      super(arg)
      constructed++
    }
    sum() {
      return this.a + this.b
    }
  }
  const pairs = new (defineArray({ of: Counted }))({ buffer: new Uint8Array([1, 2, 3, 4]).buffer })
  const Holder = defineStruct({ second: substruct(Counted, 2) })
  const views = [pairs.item(1), ...pairs, new Holder({ buffer: structBytes(pairs).buffer }).second]
  expect(views.map((p) => p instanceof Counted)).toEqual([true, true, true, true])
  expect(views.map((p) => p.sum())).toEqual([7, 3, 7, 7])
  expect(constructed).toBe(0)
})

test("struct array set copies from an array with the same layout", () => {
  const Pairs = defineArray({ of: Pair })
  const all = new Pairs({ buffer: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer })
  const head = all.subarray(0, 3)
  // Overlapping: shift items 0..2 right by one
  all.set(head, 1)
  expect([...structBytes(all)]).toEqual([1, 2, 1, 2, 3, 4, 5, 6])
  expect(() => all.set(head, 2)).toThrow(RangeError)

  // Any other source is refused: a different struct class, or the same one at another stride
  const Others = defineArray({ of: defineStruct({ a: u8(0), b: u8(1) }), byteStride: 2 })
  const PaddedPairs = defineArray({ of: Pair, byteStride: 3 })
  expect(() => all.set(new Others({ byteLength: 2 }) as never)).toThrow(TypeError)
  expect(() => all.set(new PaddedPairs({ byteLength: 3 }))).toThrow(TypeError)
  // An array of the same layout from another defineArray call is fine
  const copy = new (defineArray({ of: Pair, length: 4 }))({ byteLength: 8 })
  copy.set(all)
  expect([...structBytes(copy)]).toEqual([...structBytes(all)])
})

test("struct array subarray", () => {
  const Pairs = defineArray({ of: Pair, length: 3 })
  const pairs = new Pairs({ buffer: new Uint8Array([1, 2, 3, 4, 5, 6]).buffer })
  const tail = pairs.subarray(1)
  expect(tail.length).toBe(2)
  expect(tail.item(0).a).toBe(3)
  tail.item(1).b = 60
  expect(pairs.item(2).b).toBe(60)
  // A subarray of an array with a fixed length has no fixed length of its own
  expect([pairs.subarray(1, 2).length, pairs.subarray(5).length]).toEqual([1, 0])
  expect(pairs.subarray(-1).item(0).b).toBe(60)
})

test("arrays of bigints, booleans, and big-endian values", () => {
  const big = arrayOf(u64, { byteLength: 16 })
  big.set([1n, 2n ** 64n - 1n])
  expect([...big]).toEqual([1n, 0xffffffffffffffffn])

  const flags = arrayOf(bool, { byteLength: 3 })
  flags.setItem(1, true)
  expect([...flags]).toEqual([false, true, false])

  const words = arrayOf(u16be, { byteLength: 4 })
  words.set([0x0102, 0x0304])
  expect([...structBytes(words)]).toEqual([1, 2, 3, 4])

  const shorts = arrayOf(i16, { byteLength: 4 })
  shorts.set(new Int16Array([-1, 2]))
  expect([...shorts]).toEqual([-1, 2])
  const tiny = arrayOf(i8, { byteLength: 1 })
  tiny.setItem(0, -128)
  expect(tiny.item(0)).toBe(-128)
})

test("struct array iterator", () => {
  const El = defineStruct({ x: u8(0) })
  const ElArray = defineArray({ of: El, byteStride: 2 })
  const buffer = new ArrayBuffer(6, { maxByteLength: 12 })
  new Uint8Array(buffer).set([10, 0, 20, 0, 30, 0])
  // Without a byteLength, the array tracks the buffer's length. defineArray's type requires one.
  const ar = new ElArray({ buffer } as unknown as ConstructorParameters<typeof ElArray>[0])

  // An iterator is itself iterable, and separate iterators are independent
  // defineArray's type only promises an Iterable; the iterator is also iterable
  const it = ar[Symbol.iterator]() as IterableIterator<InstanceType<typeof El>>
  expect(it[Symbol.iterator]()).toBe(it)
  expect(it.next().value?.x).toBe(10)
  expect([...ar].map((el) => el.x)).toEqual([10, 20, 30])
  expect([...it].map((el) => el.x)).toEqual([20, 30])
  // Once done, the value is a view just past the last item (so V8 can avoid allocating items)
  const end = it.next()
  expect(end.done).toBe(true)
  expect(end.value).toBeInstanceOf(El)
  expect(structByteOffset(end.value)).toBe(6)

  // The length is read when iteration starts: items added by growing the buffer are not visited
  const seen = []
  for (const el of ar) {
    seen.push(el.x)
    if (seen.length === 1) buffer.resize(12)
  }
  expect(seen).toEqual([10, 20, 30])
  expect(ar.length).toBe(6)
})
