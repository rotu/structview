import {
  cLayout,
  decodeRecord,
  defineRecord,
  defineStruct,
  encodeRecord,
  structDataView,
  structDocs,
  u8,
  wgslLayout,
  type ScalarArray,
  type StructArray,
} from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

describe("cLayout", () => {
  const { uint8_t, uint16_t, uint32_t, int64_t, double, bool, arrayOf, struct } = cLayout({
    endian: "little",
  })

  test("gives the same namespace for the same options", () => {
    expect(cLayout()).toBe(cLayout({ endian: "little" }))
    expect(cLayout({ endian: "big" })).not.toBe(cLayout())
    expect(Object.isFrozen(cLayout())).toBe(true)
    expect(uint32_t.name).toBe("uint32_t")
    expect([uint16_t.BYTE_LENGTH, uint16_t.ALIGNMENT]).toEqual([2, 2])
    expect([int64_t.BYTE_LENGTH, int64_t.ALIGNMENT]).toEqual([8, 8])
  })

  test("pads each field to its alignment, and the size to the largest", () => {
    class Sample extends struct({
      tag: uint8_t,
      value: double,
      flag: bool,
      counts: arrayOf(uint32_t, 3),
    }) {}
    expect(Sample.FIELD_OFFSETS).toEqual({ tag: 0, value: 8, flag: 16, counts: 20 })
    expect(Sample.ALIGNMENT).toBe(8)
    expect(Sample.BYTE_LENGTH).toBe(32)

    const s = Sample.alloc()
    s.tag = 7
    s.value = 1.5
    s.flag = true
    s.counts.set([1, 2, 3])
    const dv = structDataView(s)
    expect(dv.getUint8(0)).toBe(7)
    expect(dv.getFloat64(8, true)).toBe(1.5)
    expect(dv.getUint8(16)).toBe(1)
    expect(dv.getUint32(28, true)).toBe(3)

    expectTypeOf(s.tag).toBeNumber()
    expectTypeOf(s.flag).toBeBoolean()
    expectTypeOf(s.counts).toEqualTypeOf<ScalarArray<number>>()
    expectTypeOf(Sample.BYTE_LENGTH).toBeNumber()
    // @ts-expect-error: an array field is a view, changed through what it gives
    expect(() => (s.counts = Sample.alloc().counts)).toThrow(TypeError)
  })

  test("writes the byte order it was asked for", () => {
    const big = cLayout({ endian: "big" })
    class Pair extends big.struct({ a: big.uint16_t, b: big.uint32_t }) {}
    const p = Pair.alloc()
    p.a = 0x0102
    p.b = 0x03040506
    expect([...new Uint8Array(structDataView(p).buffer)]).toEqual([1, 2, 0, 0, 3, 4, 5, 6])
  })

  test("nests structs, and arrays of them, at the struct's alignment and size", () => {
    class Inner extends struct({ x: uint32_t, y: uint8_t }) {}
    expect([Inner.BYTE_LENGTH, Inner.ALIGNMENT]).toEqual([8, 4])
    class Outer extends struct({ a: uint8_t, inner: Inner, list: arrayOf(Inner, 2), b: uint8_t }) {}
    expect(Outer.FIELD_OFFSETS).toEqual({ a: 0, inner: 4, list: 12, b: 28 })
    expect(Outer.BYTE_LENGTH).toBe(32)
    const o = Outer.alloc()
    o.list.item(1).x = 9
    expect(structDataView(o).getUint32(20, true)).toBe(9)
    expectTypeOf(o.inner).toEqualTypeOf<Inner>()
    expectTypeOf(o.list).toEqualTypeOf<StructArray<Inner>>()
  })

  test("a struct's endian decides how its fields, and nested structs', read", () => {
    class Header extends struct({ kind: uint16_t, length: uint32_t }) {
      total(): number {
        return this.kind + this.length
      }
    }
    class Packet extends struct({ head: Header, tail: uint16_t }, { endian: "big" }) {}
    const p = Packet.alloc()
    p.head.kind = 0x0102
    p.tail = 0x0304
    const bytes = new Uint8Array(structDataView(p).buffer)
    expect(bytes.slice(0, 2)).toEqual(new Uint8Array([1, 2]))
    expect(bytes.slice(8, 10)).toEqual(new Uint8Array([3, 4]))
    expect(p.head).toBeInstanceOf(Header)
    expect(p.head.total()).toBe(0x0102)
    // Header itself stays little-endian, and so does a struct that pins it
    class Little extends struct({ kind: uint16_t }, { endian: "little" }) {}
    class Mixed extends struct({ little: Little }, { endian: "big" }) {}
    const m = Mixed.alloc()
    m.little.kind = 1
    expect([...new Uint8Array(structDataView(m).buffer)]).toEqual([1, 0])
    expect(() => struct({ a: uint8_t }, { endian: "middle" as never })).toThrow(TypeError)
  })

  test("the big-endian namespace's types are the little-endian ones, remade", () => {
    const big = cLayout({ endian: "big" })
    expect(big.uint32_t).not.toBe(uint32_t)
    expect(big.uint32_t.name).toBe("uint32_t")
    expect(big.uint8_t.BYTE_LENGTH).toBe(1)
    class InBig extends big.struct({ x: uint32_t }) {}
    const v = InBig.alloc()
    v.x = 1
    expect([...new Uint8Array(structDataView(v).buffer)]).toEqual([0, 0, 0, 1])
  })

  test("packed puts no padding between fields; align raises the alignment", () => {
    class Packed extends struct({ a: uint8_t, b: uint32_t, c: uint16_t }, { packed: true }) {}
    expect(Packed.FIELD_OFFSETS).toEqual({ a: 0, b: 1, c: 5 })
    expect([Packed.BYTE_LENGTH, Packed.ALIGNMENT]).toEqual([7, 1])
    class Wide extends struct({ a: uint8_t }, { align: 16 }) {}
    expect([Wide.BYTE_LENGTH, Wide.ALIGNMENT]).toEqual([16, 16])
    expect(() => struct({ a: uint8_t }, { align: 3 })).toThrow(RangeError)
  })

  test("rejects layouts C has no struct for", () => {
    expect(() => struct({})).toThrow(TypeError)
    expect(() => arrayOf(uint8_t, 0)).toThrow(RangeError)
    class Plain extends defineStruct({ x: u8(0) }) {
      static BYTE_LENGTH = 1
    }
    // @ts-expect-error: a struct class needs an ALIGNMENT to be laid out
    expect(() => struct({ p: Plain })).toThrow(/ALIGNMENT/)
    class Unsized extends defineStruct({ x: u8(0) }) {
      static ALIGNMENT = 1
    }
    // @ts-expect-error: nor can a struct class without a fixed BYTE_LENGTH be a field
    expect(() => struct({ u: Unsized })).toThrow(/BYTE_LENGTH/)
    expect(() => struct({ 0: uint8_t })).toThrow(/index/)
  })

  test("keeps docs", () => {
    class Doc extends struct({ a: uint8_t }, { doc: "A doc", fieldDocs: { a: "The a" } }) {}
    expect(structDocs(Doc)).toEqual({ doc: "A doc", fields: { a: "The a" } })
  })

  test("a laid-out struct is a step of a record", () => {
    class Header extends struct({ kind: uint8_t, length: uint32_t }) {}
    const Packet = defineRecord({ head: Header, body: arrayOf(uint8_t, 2) })
    const bytes = encodeRecord(Packet, { head: { kind: 1, length: 2 } })
    expect(bytes.length).toBe(10)
    expect(decodeRecord(Packet, bytes).head.length).toBe(2)
  })
})

describe("wgslLayout", () => {
  const wgsl = wgslLayout()
  const { f32, i32, u32, vec2f, vec3f, mat2x2f, mat3x3f, arrayOf, struct } = wgsl

  test("gives the same namespace every time", () => {
    expect(wgslLayout()).toBe(wgsl)
    expect(Object.isFrozen(wgsl)).toBe(true)
  })

  // https://www.w3.org/TR/WGSL/#alignment-and-size
  test.each([
    ["vec2i", 8, 8],
    ["vec3u", 12, 16],
    ["vec4f", 16, 16],
    ["vec2h", 4, 4],
    ["vec3h", 6, 8],
    ["vec4h", 8, 8],
    ["mat2x2f", 16, 8],
    ["mat3x2f", 24, 8],
    ["mat4x2f", 32, 8],
    ["mat2x3f", 32, 16],
    ["mat3x3f", 48, 16],
    ["mat4x3f", 64, 16],
    ["mat2x4f", 32, 16],
    ["mat3x4f", 48, 16],
    ["mat4x4f", 64, 16],
    ["mat2x2h", 8, 4],
    ["mat3x2h", 12, 4],
    ["mat4x2h", 16, 4],
    ["mat2x3h", 16, 8],
    ["mat3x3h", 24, 8],
    ["mat4x3h", 32, 8],
    ["mat2x4h", 16, 8],
    ["mat3x4h", 24, 8],
    ["mat4x4h", 32, 8],
  ] as const)("%s has size %i and alignment %i", (name, size, alignment) => {
    const type = wgsl[name]
    expect([type.BYTE_LENGTH, type.ALIGNMENT]).toEqual([size, alignment])
  })

  // The example in https://www.w3.org/TR/WGSL/#structure-member-layout
  test("lays out the spec's example structs", () => {
    class A extends struct({ u: f32, v: f32, w: vec2f, x: f32 }) {}
    expect(A.FIELD_OFFSETS).toEqual({ u: 0, v: 4, w: 8, x: 16 })
    expect([A.BYTE_LENGTH, A.ALIGNMENT]).toEqual([24, 8])
    class B extends struct({
      a: vec2f,
      b: vec3f,
      c: f32,
      d: f32,
      e: A,
      f: vec3f,
      g: arrayOf(A, 3),
      h: i32,
    }) {}
    expect(B.FIELD_OFFSETS).toEqual({ a: 0, b: 16, c: 28, d: 32, e: 40, f: 64, g: 80, h: 152 })
    expect([B.BYTE_LENGTH, B.ALIGNMENT]).toEqual([160, 16])
  })

  test("arrays of vectors put each at a multiple of its alignment", () => {
    const Points = arrayOf(vec3f, 2)
    expect([Points.BYTE_LENGTH, Points.ALIGNMENT]).toEqual([32, 16])
    const points = Points.alloc()
    points.item(1).set([1, 2, 3])
    expect(structDataView(points).getFloat32(16 + 8, true)).toBe(3)
  })

  test("vectors and matrices are live views; a matrix is its columns", () => {
    class Transform extends struct({ scale: f32, offset: vec3f, rotation: mat3x3f, m2: mat2x2f }) {}
    expect(Transform.FIELD_OFFSETS).toEqual({ scale: 0, offset: 16, rotation: 32, m2: 80 })
    expect(Transform.BYTE_LENGTH).toBe(96)
    const t = Transform.alloc()
    t.offset.set([1, 2, 3])
    t.rotation.item(2).setItem(1, 5) // column 2, row 1
    t.m2.item(1).setItem(0, 7)
    const dv = structDataView(t)
    expect(dv.getFloat32(16 + 8, true)).toBe(3)
    expect(dv.getFloat32(32 + 2 * 16 + 4, true)).toBe(5)
    expect(dv.getFloat32(80 + 8, true)).toBe(7)
    expectTypeOf(t.offset).toEqualTypeOf<ScalarArray<number>>()
    expectTypeOf(t.rotation.item(0).item(0)).toBeNumber()
  })

  test("an array of structs takes each struct's size, a multiple of its alignment", () => {
    class Particle extends struct({ position: vec3f, mass: f32 }) {}
    class Particles extends struct({ count: u32, items: arrayOf(Particle, 2) }) {}
    expect(Particles.FIELD_OFFSETS).toEqual({ count: 0, items: 16 })
    expect(Particles.BYTE_LENGTH).toBe(48)
    const p = Particles.alloc()
    p.items.item(1).mass = 4
    expect(structDataView(p).getFloat32(16 + 16 + 12, true)).toBe(4)
  })
})
