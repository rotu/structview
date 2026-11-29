import { scalars, type ScalarCodec } from "#src/scalars.ts"
import { ArrayView } from "#src/views.ts"
import { expect, test } from "vitest"

test("ArrayView u8", () => {
  const buffer = new ArrayBuffer(10)
  const view = new ArrayView(scalars.u8, { buffer })

  // Test basic properties
  expect(view.length).toBe(10)
  expect(view.BYTES_PER_ELEMENT).toBe(1)
  expect(view.codec).toBe(scalars.u8)

  // Test get/set operations
  view.setAt(0, 255)
  view.setAt(1, 128)
  view.setAt(2, 0)
  expect(view.getAt(0)).toBe(255)
  expect(view.getAt(1)).toBe(128)
  expect(view.getAt(2)).toBe(0)

  // Test bounds checking
  expect(() => view.getAt(-1)).toThrow(RangeError)
  expect(() => view.getAt(10)).toThrow(RangeError)
  expect(() => view.setAt(-1, 0)).toThrow(RangeError)
  expect(() => view.setAt(10, 0)).toThrow(RangeError)

  // Test set method with Uint8Array
  const sourceU8 = new Uint8Array([10, 20, 30])
  view.set(sourceU8, 3)
  expect(view.getAt(3)).toBe(10)
  expect(view.getAt(4)).toBe(20)
  expect(view.getAt(5)).toBe(30)

  // Test set method bounds checking
  expect(() => view.set(sourceU8, 8)).toThrow(RangeError) // Would overflow

  // Test iteration
  expect([...view]).toEqual([255, 128, 0, 10, 20, 30, 0, 0, 0, 0])
})

test("ArrayView i8", () => {
  const buffer = new ArrayBuffer(8)
  const view = new ArrayView(scalars.i8, { buffer })

  // Test basic properties
  expect(view.length).toBe(8)
  expect(view.BYTES_PER_ELEMENT).toBe(1)

  // Test signed values
  view.setAt(0, -128)
  view.setAt(1, 127)
  view.setAt(2, -1)
  expect(view.getAt(0)).toBe(-128)
  expect(view.getAt(1)).toBe(127)
  expect(view.getAt(2)).toBe(-1)

  // Test set method with Int8Array
  const sourceI8 = new Int8Array([-50, 0, 50])
  view.set(sourceI8, 2)
  expect(view.getAt(2)).toBe(-50)
  expect(view.getAt(3)).toBe(0)
  expect(view.getAt(4)).toBe(50)

  expect([...view]).toEqual([-128, 127, -50, 0, 50, 0, 0, 0])
})

test("ArrayView u16", () => {
  const buffer = new ArrayBuffer(20) // 10 uint16 values
  const view = new ArrayView(scalars.u16, { buffer })

  // Test basic properties
  expect(view.length).toBe(10)
  expect(view.BYTES_PER_ELEMENT).toBe(2)

  // Test get/set operations
  view.setAt(0, 0xffff)
  view.setAt(1, 0x1234)
  view.setAt(2, 0)
  expect(view.getAt(0)).toBe(0xffff)
  expect(view.getAt(1)).toBe(0x1234)
  expect(view.getAt(2)).toBe(0)

  // Test set method with Uint16Array
  const sourceU16 = new Uint16Array([0xaaaa, 0xbbbb, 0xcccc])
  view.set(sourceU16, 3)
  expect(view.getAt(3)).toBe(0xaaaa)
  expect(view.getAt(4)).toBe(0xbbbb)
  expect(view.getAt(5)).toBe(0xcccc)

  // Little-endian on the wire
  expect([...new Uint8Array(buffer, 2, 2)]).toEqual([0x34, 0x12])
})

test("ArrayView i16", () => {
  const buffer = new ArrayBuffer(16) // 8 int16 values
  const view = new ArrayView(scalars.i16, { buffer })

  // Test basic properties
  expect(view.length).toBe(8)
  expect(view.BYTES_PER_ELEMENT).toBe(2)

  // Test signed values
  view.setAt(0, -32768)
  view.setAt(1, 32767)
  view.setAt(2, -1)
  expect(view.getAt(0)).toBe(-32768)
  expect(view.getAt(1)).toBe(32767)
  expect(view.getAt(2)).toBe(-1)

  // Test set method with Int16Array
  const sourceI16 = new Int16Array([-1000, 0, 1000])
  view.set(sourceI16, 3)
  expect(view.getAt(3)).toBe(-1000)
  expect(view.getAt(4)).toBe(0)
  expect(view.getAt(5)).toBe(1000)
})

test("ArrayView u32", () => {
  const buffer = new ArrayBuffer(40) // 10 uint32 values
  const view = new ArrayView(scalars.u32, { buffer })

  // Test basic properties
  expect(view.length).toBe(10)
  expect(view.BYTES_PER_ELEMENT).toBe(4)

  // Test get/set operations
  view.setAt(0, 0xffffffff)
  view.setAt(1, 0x12345678)
  view.setAt(2, 0)
  expect(view.getAt(0)).toBe(0xffffffff)
  expect(view.getAt(1)).toBe(0x12345678)
  expect(view.getAt(2)).toBe(0)

  // Test set method with Uint32Array
  const sourceU32 = new Uint32Array([0xaaaaaaaa, 0xbbbbbbbb])
  view.set(sourceU32, 3)
  expect(view.getAt(3)).toBe(0xaaaaaaaa)
  expect(view.getAt(4)).toBe(0xbbbbbbbb)
})

test("ArrayView i32", () => {
  const buffer = new ArrayBuffer(32) // 8 int32 values
  const view = new ArrayView(scalars.i32, { buffer })

  // Test basic properties
  expect(view.length).toBe(8)
  expect(view.BYTES_PER_ELEMENT).toBe(4)

  // Test signed values
  view.setAt(0, -2147483648)
  view.setAt(1, 2147483647)
  view.setAt(2, -1)
  expect(view.getAt(0)).toBe(-2147483648)
  expect(view.getAt(1)).toBe(2147483647)
  expect(view.getAt(2)).toBe(-1)

  // Test set method with Int32Array
  const sourceI32 = new Int32Array([-100000, 0, 100000])
  view.set(sourceI32, 3)
  expect(view.getAt(3)).toBe(-100000)
  expect(view.getAt(4)).toBe(0)
  expect(view.getAt(5)).toBe(100000)
})

test("ArrayView f32", () => {
  const buffer = new ArrayBuffer(32) // 8 float32 values
  const view = new ArrayView(scalars.f32, { buffer })

  // Test basic properties
  expect(view.length).toBe(8)
  expect(view.BYTES_PER_ELEMENT).toBe(4)

  // Test get/set operations
  view.setAt(0, 3.14159)
  view.setAt(1, -2.71828)
  view.setAt(2, 0.0)

  // Values are rounded to float32
  expect(view.getAt(0)).toBe(Math.fround(3.14159))
  expect(view.getAt(1)).toBe(Math.fround(-2.71828))
  expect(view.getAt(2)).toBe(0.0)

  // Test special values
  view.setAt(3, Infinity)
  view.setAt(4, -Infinity)
  view.setAt(5, NaN)
  expect(view.getAt(3)).toBe(Infinity)
  expect(view.getAt(4)).toBe(-Infinity)
  expect(view.getAt(5)).toBeNaN()

  // Test set method with Float32Array
  const sourceF32 = new Float32Array([1.5, 2.5, 3.5])
  view.set(sourceF32, 0)
  expect(view.getAt(0)).toBe(1.5)
  expect(view.getAt(1)).toBe(2.5)
  expect(view.getAt(2)).toBe(3.5)
})

test("ArrayView f64", () => {
  const buffer = new ArrayBuffer(64) // 8 float64 values
  const view = new ArrayView(scalars.f64, { buffer })

  // Test basic properties
  expect(view.length).toBe(8)
  expect(view.BYTES_PER_ELEMENT).toBe(8)

  // Test get/set operations with high precision values
  view.setAt(0, Math.PI)
  view.setAt(1, Math.E)
  view.setAt(2, 0.0)

  expect(view.getAt(0)).toBe(Math.PI)
  expect(view.getAt(1)).toBe(Math.E)
  expect(view.getAt(2)).toBe(0.0)

  // Test special values
  view.setAt(3, Infinity)
  view.setAt(4, -Infinity)
  view.setAt(5, NaN)
  expect(view.getAt(3)).toBe(Infinity)
  expect(view.getAt(4)).toBe(-Infinity)
  expect(view.getAt(5)).toBeNaN()

  // Test set method with Float64Array
  const sourceF64 = new Float64Array([1.23456789, -9.87654321])
  view.set(sourceF64, 6)
  expect(view.getAt(6)).toBe(1.23456789)
  expect(view.getAt(7)).toBe(-9.87654321)
})

test("ArrayView at an odd byteOffset", () => {
  const buffer = new ArrayBuffer(20)
  const bytes = new Uint8Array(buffer)

  // A native typed array refuses this offset outright. Match by name rather than class: under
  // jsdom, the global RangeError comes from a different realm than the one the engine throws.
  expect(() => new Uint32Array(buffer, 1, 4)).toThrow(
    expect.objectContaining({ name: "RangeError" }),
  )

  const u16 = new ArrayView(scalars.u16, { buffer, byteOffset: 1, byteLength: 8 })
  expect(u16.length).toBe(4)
  u16.setAt(0, 0x1234)
  u16.setAt(3, 0xabcd)
  expect(u16.getAt(0)).toBe(0x1234)
  expect(u16.getAt(3)).toBe(0xabcd)
  // Little-endian, starting at byte 1
  expect([...bytes.subarray(0, 3)]).toEqual([0, 0x34, 0x12])
  expect([...bytes.subarray(7, 10)]).toEqual([0xcd, 0xab, 0])

  bytes.fill(0)
  const u32 = new ArrayView(scalars.u32, { buffer, byteOffset: 3, byteLength: 16 })
  expect(u32.length).toBe(4)
  u32.set(new Uint32Array([1, 0xdeadbeef]), 1)
  expect([...u32]).toEqual([0, 1, 0xdeadbeef, 0])
  expect([...bytes.subarray(11, 15)]).toEqual([0xef, 0xbe, 0xad, 0xde])

  const f64 = new ArrayView(scalars.f64, { buffer, byteOffset: 1, byteLength: 16 })
  f64.setAt(1, Math.PI)
  expect(f64.getAt(1)).toBe(Math.PI)
  expect([...f64]).toEqual([f64.getAt(0), Math.PI])
})

test("ArrayView length ignores trailing partial elements", () => {
  const view = new ArrayView(scalars.u32, { buffer: new ArrayBuffer(10) })
  expect(view.length).toBe(2)
  expect(() => view.getAt(2)).toThrow(RangeError)
})

test("ArrayView rejects non-integer indices and offsets", () => {
  const view = new ArrayView(scalars.u16, { buffer: new ArrayBuffer(8) })
  expect(() => view.getAt(0.5)).toThrow(RangeError)
  expect(() => view.setAt(1.5, 0)).toThrow(RangeError)
  expect(() => view.getAt(NaN)).toThrow(RangeError)
  expect(() => view.set([1], 0.5)).toThrow(RangeError)
  expect(() => view.set([1], -1)).toThrow(RangeError)
})

test("ArrayView rejects a codec with a bad byteLength", () => {
  const bad = { ...scalars.u8, byteLength: 0 }
  expect(() => new ArrayView(bad, { byteLength: 4 })).toThrow(RangeError)
  expect(() => new ArrayView({ ...bad, byteLength: 1.5 }, { byteLength: 4 })).toThrow(RangeError)
})

test("ArrayView with a custom codec", () => {
  // Big-endian 24-bit unsigned integers
  const u24be: ScalarCodec<number> = {
    byteLength: 3,
    decode: (dv, o) => (dv.getUint16(o) << 8) | dv.getUint8(o + 2),
    encode: (dv, o, v) => {
      dv.setUint16(o, v >>> 8)
      dv.setUint8(o + 2, v & 0xff)
    },
  }
  const buffer = new ArrayBuffer(10)
  const view = new ArrayView(u24be, { buffer, byteOffset: 1 })
  expect(view.length).toBe(3)
  expect(view.BYTES_PER_ELEMENT).toBe(3)

  view.set([0x010203, 0xabcdef, 0xffffff])
  expect([...view]).toEqual([0x010203, 0xabcdef, 0xffffff])
  expect([...new Uint8Array(buffer)]).toEqual([0, 1, 2, 3, 0xab, 0xcd, 0xef, 0xff, 0xff, 0xff])
})

test("ArrayView set from another ArrayView with the same codec", () => {
  const buffer = new ArrayBuffer(16)
  const src = new ArrayView(scalars.u16, { buffer, byteOffset: 1, byteLength: 6 })
  src.set([0x1111, 0x2222, 0x3333])

  const dst = new ArrayView(scalars.u16, { byteLength: 10 })
  dst.set(src, 1)
  expect([...dst]).toEqual([0, 0x1111, 0x2222, 0x3333, 0])
})

test("ArrayView set handles overlapping views", () => {
  const buffer = new ArrayBuffer(12)
  const all = new ArrayView(scalars.u16, { buffer })
  all.set([1, 2, 3, 4, 5, 6])

  // Shift elements 0..3 right by one, within the same buffer
  const head = new ArrayView(scalars.u16, { buffer, byteLength: 8 })
  all.set(head, 1)
  expect([...all]).toEqual([1, 1, 2, 3, 4, 6])
})

test("ArrayView set converts between codecs by value", () => {
  // Same element size, different encoding: must not be copied bytewise. (Struct's
  // Symbol.hasInstance is structural, so `f32 instanceof ArrayView` alone can't tell them apart.)
  const f32 = new ArrayView(scalars.f32, { byteLength: 8 })
  f32.set([1.5, -2])

  const i32 = new ArrayView(scalars.i32, { byteLength: 8 })
  i32.set(f32)
  expect([...i32]).toEqual([1, -2])

  const u8 = new ArrayView(scalars.u8, { byteLength: 3 })
  u8.set(new Int8Array([-1, -2, -3]))
  expect([...u8]).toEqual([255, 254, 253])

  u8.set([10, 20, 30])
  expect([...u8]).toEqual([10, 20, 30])
})

test("ArrayView toStringTag", () => {
  const view = new ArrayView(scalars.u8, { byteLength: 1 })
  expect(Object.prototype.toString.call(view)).toBe("[object ArrayView]")
})

test("ArrayView iterator", () => {
  const view = new ArrayView(scalars.u16, { buffer: new ArrayBuffer(9), byteOffset: 1 })
  view.set([10, 20, 30, 40])

  // An iterator is itself iterable, and separate iterators are independent
  const it = view[Symbol.iterator]()
  expect(it[Symbol.iterator]()).toBe(it)
  expect(it.next()).toEqual({ value: 10, done: false })
  expect([...view]).toEqual([10, 20, 30, 40])
  expect([...it]).toEqual([20, 30, 40])
  expect(it.next()).toEqual({ value: undefined, done: true })

  // Stopping early is fine
  for (const x of view) {
    expect(x).toBe(10)
    break
  }

  // Values written after iteration starts are seen; the length is fixed at the start
  const it2 = view[Symbol.iterator]()
  it2.next()
  view.setAt(1, 99)
  expect([...it2]).toEqual([99, 30, 40])

  expect([...new ArrayView(scalars.f64, { byteLength: 0 })]).toEqual([])
})

test("ArrayView iterator over a resizable buffer", () => {
  const buffer = new ArrayBuffer(8, { maxByteLength: 16 })
  const view = new ArrayView(scalars.u32, { buffer })
  view.set([1, 2])
  buffer.resize(12)
  expect([...view]).toEqual([1, 2, 0])

  // Shrinking during iteration: the length was read at the start, so the next read is out of range
  const it = view[Symbol.iterator]()
  it.next()
  buffer.resize(4)
  expect(() => it.next()).toThrow(RangeError)
})

test("ArrayView subarray", () => {
  const buffer = new ArrayBuffer(13)
  const view = new ArrayView(scalars.u16, { buffer, byteOffset: 1 }) // 6 elements, unaligned
  view.set([0, 1, 2, 3, 4, 5])

  const sub = view.subarray(1, 4)
  expect(sub).toBeInstanceOf(ArrayView)
  expect(sub.codec).toBe(scalars.u16)
  expect(sub.length).toBe(3)
  expect([...sub]).toEqual([1, 2, 3])

  // Shares memory both ways
  sub.setAt(0, 100)
  expect(view.getAt(1)).toBe(100)
  view.setAt(3, 300)
  expect(sub.getAt(2)).toBe(300)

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
  const fresh = new ArrayView(scalars.u16, { byteLength: 12 })
  fresh.set(native)
  for (const args of argSets) {
    expect([...fresh.subarray(...args)]).toEqual([...native.subarray(...args)])
  }

  // Nested subarrays keep the right offset
  expect([...view.subarray(1).subarray(2, 4)]).toEqual([300, 4])
})
