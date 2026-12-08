import { describe, expect, expectTypeOf, test } from "vitest"
import {
  defineStruct,
  fromStruct,
  structDocs,
  switchOn,
  u16,
  u32,
  u8,
  structByteLength,
} from "#src/mod.ts"

class Point extends defineStruct({ x: u16(0), y: u16(2) }) {
  static BYTE_LENGTH = 4
}
class Label extends defineStruct({ size: u8(0) }) {}

const kind = u8(0)
const length = u8(1)

describe("switchOn", () => {
  class Shape extends defineStruct({
    kind,
    length,
    body: switchOn(kind, { 1: Point, 2: u32, 3: Label }, 2, { byteLength: length }),
  }) {}

  function shape(bytes: number[]) {
    return new Shape({ buffer: new Uint8Array(bytes).buffer })
  }

  test("gives a view of a struct case", () => {
    const s = shape([1, 4, 5, 0, 6, 0, 0xff])
    const body = s.body as Point
    expect(body).toBeInstanceOf(Point)
    expect([body.x, body.y]).toEqual([5, 6])
    body.y = 7
    expect((s.body as Point).y).toBe(7)
    expect(s.length).toBe(4)
  })

  test("gives the value of a scalar case", () => {
    expect(shape([2, 4, 1, 2, 0, 0]).body).toBe(0x0201)
  })

  test("gives a struct case byteLength bytes, from a field", () => {
    const s = shape([3, 3, 9, 9, 9, 9, 9])
    const body = s.body as Label
    expect(body).toBeInstanceOf(Label)
    expect(structByteLength(body)).toBe(3)
  })

  test("gives the bytes when no case matches", () => {
    const s = shape([9, 2, 0xaa, 0xbb, 0xcc])
    expect(s.body).toEqual(new Uint8Array([0xaa, 0xbb]))
  })

  test("follows changes to the field it switches on", () => {
    const s = shape([1, 4, 1, 0, 2, 0])
    expect(s.body).toBeInstanceOf(Point)
    s.kind = 2
    expect(s.body).toBe(0x00020001)
  })

  test("takes a default case, a Map, and a computed field", () => {
    class Tagged extends defineStruct({
      tag: u8(0),
      value: switchOn(
        fromStruct((t: { tag: number }) => (t.tag & 0x80 ? "big" : "small")),
        new Map([["big", u32]]),
        1,
        { default: u8 },
      ),
    }) {}
    const t = new Tagged({ buffer: new Uint8Array([0x80, 1, 2, 0, 0]).buffer })
    expect(t.value).toBe(0x0201)
    t.tag = 0
    expect(t.value).toBe(1)
    expectTypeOf(t.value).toEqualTypeOf<number>()
  })

  test("throws if the field does not fit", () => {
    expect(() => shape([1, 9, 0, 0]).body).toThrow(RangeError)
  })

  test("types the field as a union of its cases and bytes", () => {
    expectTypeOf<Shape["body"]>().toEqualTypeOf<Point | number | Label | Uint8Array>()
  })
})

describe("docs", () => {
  class Header extends defineStruct(
    {
      magic: u32(0),
      version: { ...u32(4), doc: "Container format version: 2" },
      length: { ...u32(8), doc: "Total length in bytes" },
    },
    { doc: "Binary glTF header" },
  ) {}

  test("keeps the class and field docs", () => {
    expect(structDocs(Header)).toEqual({
      doc: "Binary glTF header",
      fields: { version: "Container format version: 2", length: "Total length in bytes" },
    })
  })

  test("keeps them in the class's decorator metadata", () => {
    const key = (Symbol as { metadata?: symbol }).metadata ?? Symbol.for("Symbol.metadata")
    const metadata = (Header as unknown as Record<symbol, object>)[key]
    expect(metadata).toBeTypeOf("object")
    // A subclass with decorators gets `Object.create(Header[Symbol.metadata])`
    expect(structDocs(class extends Header {})).toBe(structDocs(Header))
  })

  test("leaves the fields working, and documented fields typed as before", () => {
    const h = Header.alloc({ byteLength: 12 })
    h.version = 2
    expect(h.version).toBe(2)
    expectTypeOf(h.version).toEqualTypeOf<number>()
  })

  test("gives undefined for an undocumented class", () => {
    expect(structDocs(Point)).toBeUndefined()
  })

  test("rejects a doc that is not a string", () => {
    expect(() => defineStruct({ x: { ...u8(0), doc: 1 } })).toThrow(TypeError)
  })
})
