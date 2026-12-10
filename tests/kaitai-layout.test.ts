import {
  decodeRecord,
  encodeRecord,
  KaitaiUnsupportedError,
  kaitaiLayout,
  structDataView,
} from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

function bytesOf(struct: object): number[] {
  const dv = structDataView(struct as never)
  return [...new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength)]
}

describe("kaitaiLayout", () => {
  const { u1, u2, u4, u4le, bytes, str, repeat, switchOn, seq } = kaitaiLayout()

  test("gives the same namespace for the same meta", () => {
    expect(kaitaiLayout()).toBe(kaitaiLayout({ endian: "le", encoding: "utf_8" }))
    expect(kaitaiLayout({ endian: "be" })).not.toBe(kaitaiLayout())
    expect(() => kaitaiLayout({ endian: "middle" as never })).toThrow(KaitaiUnsupportedError)
  })

  test("puts each attribute right after the last, with no padding", () => {
    class Header extends seq({ version: u1, length: u4, tag: str(3), raw: bytes(2) }) {}
    expect(Header.FIELD_OFFSETS).toEqual({ version: 0, length: 1, tag: 5, raw: 8 })
    expect([Header.BYTE_LENGTH, Header.ALIGNMENT]).toEqual([10, 1])
    const h = Header.alloc()
    h.length = 0x01020304
    h.tag = "abc"
    expect(bytesOf(h).slice(1, 8)).toEqual([4, 3, 2, 1, 97, 98, 99])
    expectTypeOf(h.tag).toBeString()
    expectTypeOf(h.raw).toEqualTypeOf<Uint8Array>()
    // @ts-expect-error: raw bytes are a view, changed through it
    expect(() => (h.raw = new Uint8Array(2))).toThrow(TypeError)
  })

  test("u2 to f8 take the byte order of the namespace's meta", () => {
    const be = kaitaiLayout({ endian: "be" })
    class Word extends be.seq({ value: be.u4 }) {}
    const w = Word.alloc()
    w.value = 0x01020304
    expect(bytesOf(w)).toEqual([1, 2, 3, 4])
  })

  describe("a type without its own meta takes that of the type it is in", () => {
    class Chunk extends seq({ kind: u2, length: u4 }) {
      describe(): string {
        return `${this.kind}:${this.length}`
      }
    }
    class BigChunk extends seq({ chunk: Chunk, payload: bytes(2) }, { meta: { endian: "be" } }) {}

    test("a nested type reads in its parent's byte order", () => {
      expect(BigChunk.FIELD_OFFSETS).toEqual({ chunk: 0, payload: 6 })
      const b = BigChunk.alloc()
      b.chunk.kind = 0x0102
      b.chunk.length = 3
      expect(bytesOf(b)).toEqual([1, 2, 0, 0, 0, 3, 0, 0])
      // A subclass of the user's class: its methods and instanceof still hold
      expect(b.chunk).toBeInstanceOf(Chunk)
      expect(b.chunk.describe()).toBe("258:3")
      expectTypeOf(b.chunk).toEqualTypeOf<Chunk>()
    })

    test("the type itself keeps its own byte order", () => {
      const c = Chunk.alloc()
      c.kind = 0x0102
      expect(bytesOf(c).slice(0, 2)).toEqual([2, 1])
    })

    test("is remade once per meta", () => {
      class Other extends seq({ chunk: Chunk }, { meta: { endian: "be" } }) {}
      expect(Object.getPrototypeOf(Other.alloc().chunk)).toBe(
        Object.getPrototypeOf(BigChunk.alloc().chunk),
      )
    })

    test("a type's own meta, and explicit le or be, are kept", () => {
      class LittleChunk extends seq({ kind: u2 }, { meta: { endian: "le" } }) {}
      class Outer extends seq(
        { little: LittleChunk, fixed: u4le, inherits: Chunk },
        { meta: { endian: "be" } },
      ) {}
      const o = Outer.alloc()
      o.little.kind = 1
      o.fixed = 2
      o.inherits.kind = 3
      expect(bytesOf(o)).toEqual([1, 0, 2, 0, 0, 0, 0, 3, 0, 0, 0, 0])
    })

    test("arrays of a type are remade with it", () => {
      const { arrayOf } = kaitaiLayout()
      class Table extends seq({ rows: arrayOf(Chunk, 2) }, { meta: { endian: "be" } }) {}
      const t = Table.alloc()
      t.rows.item(1).kind = 1
      expect(bytesOf(t).slice(6, 8)).toEqual([0, 1])
    })
  })

  test("a seq with an attribute of varying size is a record", () => {
    const be = kaitaiLayout({ endian: "be" })
    const Entry = be.seq({ length: be.u2, name: be.str(["length"]), note: be.strz() })
    const encoded = encodeRecord(Entry, { name: "hi", note: "x" })
    expect([...encoded]).toEqual([0, 2, 104, 105, 120, 0])
    const entry = decodeRecord(Entry, encoded)
    expect(entry).toEqual({ length: 2, name: "hi", note: "x" })
    expectTypeOf(entry.name).toBeString()
    expectTypeOf(entry.length).toBeNumber()
  })

  test("a record's steps, and types in them, take its meta", () => {
    class Chunk extends seq({ kind: u2, count: u4 }) {}
    const Big = seq(
      { head: Chunk, items: repeat(u2, ["head", "count"]) },
      { meta: { endian: "be" } },
    )
    const encoded = encodeRecord(Big, { head: { kind: 1 }, items: [1, 2] })
    expect([...encoded]).toEqual([0, 1, 0, 0, 0, 2, 0, 1, 0, 2])
    const read = decodeRecord(Big, encoded)
    expect(read.items).toEqual([1, 2])
    expect(read.head.count).toBe(2)
  })

  test("a record type nested in another takes its meta", () => {
    const Inner = seq({ n: u2, rest: bytes("eos") })
    const Outer = seq({ inner: Inner }, { meta: { endian: "be" } })
    expect([...encodeRecord(Outer, { inner: { n: 1, rest: new Uint8Array([9]) } })]).toEqual([
      0, 1, 9,
    ])
  })

  test("switchOn's cases take the meta of the type it is in", () => {
    const Tagged = seq(
      { tag: u1, body: switchOn(["tag"], { 1: u2, 2: u4 }) },
      { meta: { endian: "be" } },
    )
    expect(decodeRecord(Tagged, new Uint8Array([1, 0, 5])).body).toBe(5)
    expect(decodeRecord(Tagged, new Uint8Array([2, 0, 0, 0, 6])).body).toBe(6)
  })

  test("text needs an encoding it can read", () => {
    expect(() => kaitaiLayout({ encoding: "SJIS" }).str(4)).toThrow(KaitaiUnsupportedError)
    expect(() => seq({ name: str(4) }, { meta: { encoding: "SJIS" } })).toThrow(
      KaitaiUnsupportedError,
    )
    class Ascii extends seq({ name: str(4) }, { meta: { encoding: "ascii" } }) {}
    const a = Ascii.alloc()
    a.name = "ab"
    expect(a.name).toBe("ab")
  })
})
